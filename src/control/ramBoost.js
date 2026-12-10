import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getMemoryMetrics } from '../telemetry/serverMetrics.js';
import { getLogFilePath, rotateLogAndAppend } from '../paths.js';
import { formatIST } from '../ui/format.js';
import {
  discoverProcesses,
  forceTerminateApp,
  getLiveAppByPid,
  gracefulCloseApp,
  listLiveApplications,
} from './liveAppManager.js';
import { isProtectedProcess } from './processManager.js';

const BOOST_COOLDOWN_MS = 10_000;
const POST_BOOST_WAIT_MS = 3_000;

const SYSTEM_DRIVER_KEYWORDS = [
  'windows',
  'defender',
  'nvidia',
  'intel',
  'amd',
  'realtek',
  'asus',
  'lenovo',
  'dell',
  'hp',
  'razer',
  'logitech',
  'corsair',
  'nahimic',
  'dolby',
  'microsoft',
  'edgewebview',
  'runtimebroker',
  'searchhost',
  'shellexperiencehost',
  'startmenuexperiencehost',
  'textinputhost',
  'widgetservice',
  'audiodg',
  'wmi',
  'dllhost',
  'taskhostw',
  'spoolsv',
  'wlanext',
  'dashost',
];

const QUICK_BOOST_PS = [
  'param([string]$PidList)',
  '$sig = @\'',
  '[DllImport("psapi.dll", SetLastError=true)]',
  'public static extern bool EmptyWorkingSet(IntPtr hProcess);',
  '\'@',
  '$api = Add-Type -MemberDefinition $sig -Name "Win32Psapi" -Namespace "Hellfire" -PassThru;',
  '$trimmed = 0;',
  'foreach ($s in ($PidList -split ",")) {',
  '  $id = 0;',
  '  if ([int]::TryParse($s, [ref]$id) -and $id -gt 4) {',
  '    try {',
  '      $p = Get-Process -Id $id -ErrorAction Stop;',
  '      if ($p.Handle -ne [IntPtr]::Zero -and $api::EmptyWorkingSet($p.Handle)) { $trimmed++ }',
  '    } catch {}',
  '  }',
  '}',
  'Write-Output $trimmed',
].join(' ');

const DEEP_CLEAN_PS = [
  '$sig = @\'',
  '[DllImport("ntdll.dll")]',
  'public static extern int NtSetSystemInformation(int SystemInformationClass, ref int SystemInformation, int SystemInformationLength);',
  '\'@',
  '$nt = Add-Type -MemberDefinition $sig -Name "Win32Nt" -Namespace "Hellfire" -PassThru;',
  '$cmd = 4;',
  '$status = $nt::NtSetSystemInformation(80, [ref]$cmd, 4);',
  'Write-Output $status',
].join(' ');

let boostInFlight = false;
let lastBoostAt = 0;
let cachedElevation = null;

function writeBoostLog(message) {
  rotateLogAndAppend(getLogFilePath('ram-boost.log'), message);
}

function execFilePromise(cmd, args, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve(String(stdout || '').trim());
    });
  });
}

/**
 * Checks whether the bot process is running with Windows Administrator privileges.
 */
export async function isElevatedAdmin() {
  if (cachedElevation !== null) return cachedElevation;
  if (process.platform !== 'win32') {
    cachedElevation = false;
    return false;
  }
  try {
    const out = await execFilePromise(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
      ],
      5000
    );
    cachedElevation = out.toLowerCase() === 'true';
  } catch {
    cachedElevation = false;
  }
  return cachedElevation;
}

function isBotOrActiveHelper(name, pid, { mediaServer = null } = {}) {
  if (!Number.isInteger(pid) || pid <= 4 || pid === process.pid) return true;
  const norm = String(name || '').toLowerCase().replace(/\.exe$/, '');
  if (norm === 'node') return true;
  if (norm === 'cloudflared' && mediaServer?.isRunning?.()) return true;
  if (norm === 'ffmpeg' && mediaServer?.activeHlsJobs?.size > 0) return true;
  return false;
}

function isSystemOrDriverProcess(name) {
  const norm = String(name || '').toLowerCase().replace(/\.exe$/, '');
  return SYSTEM_DRIVER_KEYWORDS.some((kw) => norm.includes(kw));
}

export function getKeepList(store) {
  const list = store?.get('ramKeepList', []);
  return Array.isArray(list) ? list : [];
}

export function addToKeepList(store, procName) {
  const norm = String(procName || '').trim().toLowerCase().replace(/\.exe$/, '');
  if (!norm || !store) return getKeepList(store);
  const next = store.update('ramKeepList', (prev) => {
    const arr = Array.isArray(prev) ? prev : [];
    if (arr.includes(norm)) return arr;
    return [...arr, norm].sort();
  });
  return next;
}

export function removeFromKeepList(store, procName) {
  const norm = String(procName || '').trim().toLowerCase().replace(/\.exe$/, '');
  if (!norm || !store) return getKeepList(store);
  return store.update('ramKeepList', (prev) =>
    Array.isArray(prev) ? prev.filter((n) => n !== norm) : []
  );
}

/**
 * Gathers current RAM stats and top 8 grouped memory consumers.
 */
export async function getRamBoostOverview({ store = null, mediaServer = null } = {}) {
  const mem = getMemoryMetrics();
  const [{ apps }, svcData, elevated] = await Promise.all([
    discoverProcesses(true),
    listLiveApplications({ view: 'services', pageSize: 200 }).catch(() => ({ items: [] })),
    isElevatedAdmin(),
  ]);

  const serviceNames = new Set(
    (svcData?.items || []).map((s) => String(s.name || '').toLowerCase().replace(/\.exe$/, ''))
  );

  const grouped = new Map();
  for (const app of apps) {
    const key = String(app.name || 'unknown').toLowerCase().replace(/\.exe$/, '');
    const existing = grouped.get(key);
    const prot = isProtectedProcess(app.name, app.pid) || isBotOrActiveHelper(app.name, app.pid, { mediaServer });
    const tag = app.hasWindow ? 'App' : serviceNames.has(key) ? 'Service' : 'Background';

    if (!existing) {
      grouped.set(key, {
        name: app.name,
        displayName: app.displayName || app.name,
        totalMb: app.memoryMb || 0,
        count: 1,
        tag,
        isProtected: prot,
      });
    } else {
      existing.totalMb = Number((existing.totalMb + (app.memoryMb || 0)).toFixed(1));
      existing.count += 1;
      if (app.hasWindow) existing.tag = 'App';
      if (prot) existing.isProtected = true;
    }
  }

  const topApps = Array.from(grouped.values())
    .sort((a, b) => b.totalMb - a.totalMb)
    .slice(0, 8);

  return {
    memory: mem,
    topApps,
    elevated,
    keepCount: getKeepList(store).length,
    refreshedAtIst: formatIST(),
  };
}

/**
 * Safely trims working sets of non-protected processes via EmptyWorkingSet (psapi.dll).
 */
export async function runQuickBoost({ actor = 'admin', taskManager = null, mediaServer = null } = {}) {
  if (boostInFlight) {
    return { ok: false, error: 'A boost is already running. Please wait.' };
  }
  const waitLeft = BOOST_COOLDOWN_MS - (Date.now() - lastBoostAt);
  if (waitLeft > 0) {
    return { ok: false, error: `Cooldown active. Try again in ${Math.ceil(waitLeft / 1000)}s.` };
  }
  if (process.platform !== 'win32') {
    return { ok: false, error: 'RAM Boost is only supported on Windows.' };
  }

  boostInFlight = true;
  try {
    const beforeMem = getMemoryMetrics();
    const { apps } = await discoverProcesses(true);
    const targetPids = apps
      .filter(
        (p) =>
          Number.isInteger(p.pid) &&
          p.pid > 4 &&
          p.pid !== process.pid &&
          !isProtectedProcess(p.name, p.pid) &&
          !isBotOrActiveHelper(p.name, p.pid, { mediaServer })
      )
      .map((p) => p.pid);

    if (targetPids.length === 0) {
      return { ok: false, error: 'No eligible processes found to trim.' };
    }

    const pidCsv = targetPids.join(',');
    if (!/^\d+(,\d+)*$/.test(pidCsv)) {
      return { ok: false, error: 'Invalid PID list.' };
    }

    const out = await execFilePromise(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', `& { ${QUICK_BOOST_PS} }`, pidCsv],
      20_000
    );
    const trimmedCount = Number.parseInt(out, 10) || 0;

    await new Promise((r) => setTimeout(r, POST_BOOST_WAIT_MS));
    const afterMem = getMemoryMetrics();
    const freedMb = Math.round(afterMem.freeMb - beforeMem.freeMb);
    lastBoostAt = Date.now();

    taskManager?.recordAudit(
      actor,
      'ram:quick_boost',
      `Trimmed ${trimmedCount} processes, freed ${Math.max(0, freedMb)} MB`
    );

    return {
      ok: true,
      mode: 'quick',
      trimmedCount,
      freedMb,
      beforeFreeGb: beforeMem.freeGb,
      afterFreeGb: afterMem.freeGb,
      littleToFree: freedMb < 100,
      timestampIst: formatIST(),
    };
  } catch (err) {
    writeBoostLog(`QuickBoost error: ${err?.stack || err?.message || err}`);
    return { ok: false, error: 'Quick Boost failed while trimming processes.' };
  } finally {
    boostInFlight = false;
  }
}

/**
 * Purges standby memory list (Administrator required) via NtSetSystemInformation.
 */
export async function runDeepClean({ actor = 'admin', taskManager = null } = {}) {
  if (boostInFlight) {
    return { ok: false, error: 'A boost is already running. Please wait.' };
  }
  const waitLeft = BOOST_COOLDOWN_MS - (Date.now() - lastBoostAt);
  if (waitLeft > 0) {
    return { ok: false, error: `Cooldown active. Try again in ${Math.ceil(waitLeft / 1000)}s.` };
  }
  const elevated = await isElevatedAdmin();
  if (!elevated) {
    return { ok: false, error: 'Deep Clean requires running the bot as Administrator.' };
  }

  boostInFlight = true;
  try {
    const beforeMem = getMemoryMetrics();
    const out = await execFilePromise(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', `& { ${DEEP_CLEAN_PS} }`],
      15_000
    );
    const ntStatus = Number.parseInt(out, 10);
    if (Number.isNaN(ntStatus) || ntStatus !== 0) {
      writeBoostLog(`DeepClean NtSetSystemInformation returned status=${out}`);
      return { ok: false, error: 'Standby list purge denied by Windows.' };
    }

    await new Promise((r) => setTimeout(r, POST_BOOST_WAIT_MS));
    const afterMem = getMemoryMetrics();
    const freedMb = Math.round(afterMem.freeMb - beforeMem.freeMb);
    lastBoostAt = Date.now();

    taskManager?.recordAudit(
      actor,
      'ram:deep_clean',
      `Purged standby list, freed ${Math.max(0, freedMb)} MB`
    );

    return {
      ok: true,
      mode: 'deep',
      freedMb,
      beforeFreeGb: beforeMem.freeGb,
      afterFreeGb: afterMem.freeGb,
      littleToFree: freedMb < 100,
      timestampIst: formatIST(),
    };
  } catch (err) {
    writeBoostLog(`DeepClean error: ${err?.stack || err?.message || err}`);
    return { ok: false, error: 'Deep Clean failed.' };
  } finally {
    boostInFlight = false;
  }
}

/**
 * Returns suggested safe-to-close background processes (>100 MB, no visible window).
 */
export async function getCleanSuggestions({ store = null, mediaServer = null } = {}) {
  const { apps } = await discoverProcesses(true);
  const keepSet = new Set(getKeepList(store));

  return apps
    .filter((p) => {
      if (p.hasWindow) return false;
      if ((p.memoryMb || 0) <= 100) return false;
      if (isProtectedProcess(p.name, p.pid)) return false;
      if (isBotOrActiveHelper(p.name, p.pid, { mediaServer })) return false;
      if (isSystemOrDriverProcess(p.name)) return false;
      const norm = String(p.name || '').toLowerCase().replace(/\.exe$/, '');
      if (keepSet.has(norm)) return false;
      return true;
    })
    .sort((a, b) => b.memoryMb - a.memoryMb);
}

/**
 * Returns GUI apps with a visible window sorted by RAM for the "Top Apps" view.
 */
export async function getTopGuiApps() {
  const { apps } = await discoverProcesses(true);
  return apps
    .filter((p) => p.hasWindow && !isProtectedProcess(p.name, p.pid))
    .sort((a, b) => b.memoryMb - a.memoryMb);
}

/**
 * Closes selected processes gracefully first (CloseMainWindow, 3s), then forcefully if still alive.
 * Validates PID + StartTime and protected list before every close.
 */
export async function closeSelectedProcesses(targets, { actor = 'admin', taskManager = null } = {}) {
  const beforeMem = getMemoryMetrics();
  let closed = 0;
  let failed = 0;

  for (const t of targets) {
    if (!t || !Number.isInteger(t.pid) || t.pid <= 4 || t.pid === process.pid) {
      failed += 1;
      continue;
    }
    if (isProtectedProcess(t.name, t.pid)) {
      failed += 1;
      continue;
    }

    const live = await getLiveAppByPid(t.pid, t.startTime);
    if (!live) {
      failed += 1;
      continue;
    }

    let ok = false;
    if (live.hasWindow) {
      const grace = await gracefulCloseApp(t.pid, {
        expectedStartTime: t.startTime,
        timeoutMs: 3000,
        actor,
        taskManager,
      });
      ok = grace.ok;
    }

    if (!ok) {
      const term = await forceTerminateApp(t.pid, {
        expectedStartTime: t.startTime,
        actor,
        taskManager,
      });
      ok = term.ok;
    }

    if (ok) closed += 1;
    else failed += 1;
  }

  await new Promise((r) => setTimeout(r, 800));
  const afterMem = getMemoryMetrics();
  const freedMb = Math.max(0, Math.round(afterMem.freeMb - beforeMem.freeMb));

  taskManager?.recordAudit(
    actor,
    'ram:clean_bg',
    `Closed ${closed} processes (${failed} failed), freed ${freedMb} MB`
  );

  return {
    closed,
    failed,
    freedMb,
    beforeFreeGb: beforeMem.freeGb,
    afterFreeGb: afterMem.freeGb,
    timestampIst: formatIST(),
  };
}
