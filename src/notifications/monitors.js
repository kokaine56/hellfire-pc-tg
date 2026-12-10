import {
  getCpuUsagePercent,
  getMemoryMetrics,
  getStorageMetrics,
  runSystemCommand,
} from '../telemetry/serverMetrics.js';
import { discoverProcesses } from '../control/liveAppManager.js';
import { APP_ALLOWLIST } from '../control/appManager.js';
import { formatIST } from '../ui/format.js';

let highCpuSince = null;
let crashBaselineInitialized = false;
let lastCrashCheckIso = new Date().toISOString();
const seenCrashRecordIds = new Set();

let networkBaselineInitialized = false;
const baselineNetPairs = new Set();
const observedNetKeys = new Set();

let unexpectedBaselineInitialized = false;
const baselineProcessPaths = new Set();
const alertedUnusualPaths = new Set();

const consecutiveWatchdogBadChecks = new Map();
const UNUSUAL_DIR_PATTERNS = ['\\temp\\', '\\tmp\\', '\\downloads\\', '\\appdata\\local\\temp\\'];

/**
 * Evaluates RAM pressure (80% Warning, 90% Critical, 95% Emergency).
 */
export async function checkRamPressure(engine) {
  const cfg = engine.categories.ram;
  const mem = getMemoryMetrics();

  let severity = null;
  if (mem.usedPercent >= cfg.emergPct) severity = 'EMERGENCY';
  else if (mem.usedPercent >= cfg.critPct) severity = 'CRITICAL';
  else if (mem.usedPercent >= cfg.warnPct || mem.freeMb < cfg.minFreeMb) severity = 'WARNING';

  if (!severity) {
    await engine.resolve(
      'ram:pressure',
      `RAM returned to healthy level: ${mem.usedPercent}% used (${mem.freeMb}/${mem.totalMb} MB free).`
    );
    return { status: 'ok', summary: `RAM ${mem.usedPercent}% (${mem.freeMb} MB free)` };
  }

  const { apps } = await discoverProcesses();
  const top3 = [...apps].sort((a, b) => b.memoryMb - a.memoryMb).slice(0, 3);
  const topNonProtected = top3.find((a) => !a.protected);

  const message = [
    `RAM: ${mem.usedPercent}% (${mem.freeMb}/${mem.totalMb} MB free)`,
    ...top3.map((a, i) => `${i + 1}. ${a.name} (${a.pid}) — ${a.memoryMb} MB`),
    'Action: Close unused heavy apps.',
  ].join('\n');

  await engine.notify({
    category: 'ram',
    severity,
    incidentKey: 'ram:pressure',
    title: 'High RAM Utilization',
    message,
    actionPreset: 'ram',
    meta: topNonProtected
      ? {
          pid: topNonProtected.pid,
          startTime: topNonProtected.startTime,
          appName: topNonProtected.name,
        }
      : {},
  });

  return { status: 'alert', summary: `RAM ${mem.usedPercent}% (${mem.freeMb} MB free)` };
}

/**
 * Monitors sustained CPU utilization (>90% for sustainedSec), ignoring short spikes.
 */
export async function checkSustainedCpu(engine) {
  const cfg = engine.categories.cpu;
  const cpuPercent = await getCpuUsagePercent();
  const now = Date.now();

  if (cpuPercent < cfg.thresholdPct) {
    highCpuSince = null;
    await engine.resolve('cpu:sustained', `CPU usage normalized to ${cpuPercent}%.`);
    return { status: 'ok', summary: `CPU ${cpuPercent}%` };
  }

  if (!highCpuSince) {
    highCpuSince = now;
    return { status: 'ok', summary: `CPU spike ${cpuPercent}% (monitoring)` };
  }

  const sustainedForSec = Math.round((now - highCpuSince) / 1000);
  if (sustainedForSec < cfg.sustainedSec) {
    return { status: 'ok', summary: `CPU ${cpuPercent}% for ${sustainedForSec}s` };
  }

  const { apps } = await discoverProcesses();
  const topCpu = [...apps].sort((a, b) => b.cpuPercent - a.cpuPercent).slice(0, 3);

  await engine.notify({
    category: 'cpu',
    severity: cpuPercent >= 97 ? 'CRITICAL' : 'WARNING',
    incidentKey: 'cpu:sustained',
    title: 'Sustained High CPU',
    message: [
      `CPU: ${cpuPercent}% for ${sustainedForSec}s`,
      ...topCpu.map((a, i) => `${i + 1}. ${a.name} (${a.pid}) — ${a.cpuPercent}%`),
    ].join('\n'),
    actionPreset: 'cpu',
  });

  return { status: 'alert', summary: `CPU ${cpuPercent}% for ${sustainedForSec}s` };
}

/**
 * Monitors every drive for <15% free (Warning) and <10% free (Critical).
 */
export async function checkStorageAlerts(engine) {
  const cfg = engine.categories.disk;
  const drives = await getStorageMetrics(true);
  const issues = [];

  for (const d of drives) {
    const freePct = Math.max(0, 100 - d.usedPercent);
    const key = `disk:${d.mount}`;

    if (freePct < cfg.critFreePct || freePct < cfg.warnFreePct) {
      const severity = freePct < cfg.critFreePct ? 'CRITICAL' : 'WARNING';
      issues.push(`${d.mount} (${freePct}% free)`);
      await engine.notify({
        category: 'disk',
        severity,
        incidentKey: key,
        title: `Low Disk Space: ${d.mount}`,
        message: [
          `Drive: ${d.mount} (${d.label})`,
          `Used: ${d.usedGb}/${d.totalGb} GB (${d.usedPercent}%)`,
          `Free: ${d.freeGb} GB (${freePct}%)`,
        ].join('\n'),
        actionPreset: 'disk',
      });
    } else {
      await engine.resolve(key, `Drive ${d.mount} free space recovered (${d.freeGb} GB / ${freePct}% free).`);
    }
  }

  const summary = drives.map((d) => `${d.mount} ${d.freeGb}GB free`).join(' | ');
  return issues.length > 0
    ? { status: 'alert', summary: `Low disk: ${issues.join(', ')}` }
    : { status: 'ok', summary };
}

/**
 * Checks Windows Event Log (1000/1001). On first run, only records baseline timestamp.
 */
export async function checkCrashEvents(engine) {
  if (process.platform !== 'win32') {
    return { status: 'ok', summary: 'Crash monitoring (Windows only)' };
  }

  if (!crashBaselineInitialized) {
    crashBaselineInitialized = true;
    lastCrashCheckIso = new Date().toISOString();
    return { status: 'ok', summary: 'Crash baseline recorded' };
  }

  try {
    const ps = [
      `$since = [DateTime]::Parse('${lastCrashCheckIso}');`,
      'Get-WinEvent -FilterHashtable @{LogName="Application"; Id=1000,1001; StartTime=$since} -MaxEvents 5 -ErrorAction SilentlyContinue |',
      'Select-Object RecordId,Id,TimeCreated,Message | ConvertTo-Json -Compress',
    ].join(' ');

    const raw = await runSystemCommand('powershell', ['-NoProfile', '-Command', ps], 6000);
    lastCrashCheckIso = new Date().toISOString();
    if (!raw) return { status: 'ok', summary: 'No new crash events' };

    const parsed = JSON.parse(raw);
    const events = Array.isArray(parsed) ? parsed : [parsed];

    for (const ev of events) {
      const recId = Number(ev.RecordId);
      if (seenCrashRecordIds.has(recId)) continue;
      seenCrashRecordIds.add(recId);
      if (seenCrashRecordIds.size > 200) {
        seenCrashRecordIds.delete(seenCrashRecordIds.values().next().value);
      }

      const msg = String(ev.Message || '');
      const appMatch = msg.match(/Faulting application name:\s*([^\r\n,]+)/i);
      const codeMatch = msg.match(/Exception code:\s*(0x[0-9a-fA-F]+)/i);
      const pidMatch = msg.match(/Faulting process id:\s*(0x[0-9a-fA-F]+|\d+)/i);

      const exeName = appMatch ? appMatch[1].trim() : 'Unknown Application';
      const exitCode = codeMatch ? codeMatch[1] : 'N/A';
      const pid = pidMatch ? Number(pidMatch[1]) : null;
      const allowlisted = APP_ALLOWLIST.find(
        (a) =>
          a.processName.toLowerCase() === exeName.toLowerCase() ||
          (a.altProcessNames ?? []).some((alt) => alt.toLowerCase() === exeName.toLowerCase())
      );

      await engine.notify({
        category: 'crashes',
        severity: 'CRITICAL',
        incidentKey: `crash:${exeName.toLowerCase()}:${recId}`,
        title: `App Crash: ${exeName}`,
        message: [
          `App: ${allowlisted?.name ?? exeName} (${exeName})`,
          `PID: ${pid ?? 'N/A'} | Code: ${exitCode}`,
          `Time: ${ev.TimeCreated || new Date().toISOString()}`,
          `Details: ${msg.slice(0, 140)}`,
        ].join('\n'),
        actionPreset: 'crashes',
        meta: { exeName, pid, allowlistedAppId: allowlisted?.id ?? null },
      });
    }

    return { status: 'ok', summary: `Checked crashes (${events.length} processed)` };
  } catch {
    return { status: 'ok', summary: 'No crash events available' };
  }
}

/**
 * Monitors outbound TCP connections. First run captures baseline; afterwards alerts
 * once per unique process + destination (not per connection or port).
 */
export async function checkSuspiciousNetwork(engine) {
  if (process.platform !== 'win32') {
    return { status: 'ok', summary: 'Network security (Windows)' };
  }

  const [{ apps }, rawConns] = await Promise.all([
    discoverProcesses(),
    runSystemCommand(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        'Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue | Select-Object LocalAddress,LocalPort,RemoteAddress,RemotePort,OwningProcess | ConvertTo-Json -Compress',
      ],
      8000
    ).catch(() => ''),
  ]);

  if (!rawConns) {
    networkBaselineInitialized = true;
    return { status: 'ok', summary: 'No established outbound connections' };
  }

  const parsed = JSON.parse(rawConns);
  const conns = Array.isArray(parsed) ? parsed : [parsed];
  const procByPid = new Map(apps.map((a) => [a.pid, a]));

  if (!networkBaselineInitialized) {
    for (const c of conns) {
      const pid = Number(c.OwningProcess);
      const remoteIp = String(c.RemoteAddress || '');
      if (!remoteIp || remoteIp === '::' || remoteIp === '0.0.0.0') continue;
      const appName = (procByPid.get(pid)?.exeName ?? `PID_${pid}`).toLowerCase();
      baselineNetPairs.add(`${appName}:${remoteIp}`);
    }
    networkBaselineInitialized = true;
    return { status: 'ok', summary: `Network baseline (${baselineNetPairs.size} pairs)` };
  }

  let unrecognizedCount = 0;
  for (const c of conns) {
    const pid = Number(c.OwningProcess);
    const remoteIp = String(c.RemoteAddress || '');
    const remotePort = Number(c.RemotePort);
    if (!remoteIp || remoteIp === '::' || remoteIp === '0.0.0.0') continue;

    const proc = procByPid.get(pid);
    const appName = proc?.exeName ?? `PID_${pid}`;
    const pairKey = `${appName.toLowerCase()}:${remoteIp}`;

    if (baselineNetPairs.has(pairKey)) continue;
    const classification = engine.classifyConnection(appName, remoteIp);
    if (classification === 'Known / Trusted') continue;

    unrecognizedCount += 1;
    // Dedupe per process name, not per remote IP
    const incidentKey = `net:${appName.toLowerCase()}`;
    const alertTitle =
      classification === 'Suspicious' ? 'Suspicious Network Activity' : 'New Network Connection';
    const severity = classification === 'Suspicious' ? 'CRITICAL' : 'WARNING';
    const firstSeen = formatIST(new Date());

    observedNetKeys.add(incidentKey);
    if (observedNetKeys.size > 500) {
      observedNetKeys.delete(observedNetKeys.values().next().value);
    }

    await engine.notify({
      category: 'network',
      severity,
      incidentKey,
      title: alertTitle,
      message: `${appName} -> ${remoteIp}:${remotePort}`,
      actionPreset: 'network',
      meta: {
        pid,
        startTime: proc?.startTime ?? null,
        appName,
        remoteIp,
        remotePort,
        protocol: 'TCP',
        classification,
        firstSeen,
      },
    });
  }

  return {
    status: 'ok',
    summary: `${conns.length} TCP connections (${unrecognizedCount} new unrecognized)`,
  };
}

/**
 * Checks for processes launched from unusual directories. First run captures baseline;
 * afterwards alerts once per processName + path (not per PID).
 */
export async function checkUnexpectedBehavior(engine) {
  const { apps } = await discoverProcesses();

  if (!unexpectedBaselineInitialized) {
    for (const app of apps) {
      if (app.path) {
        baselineProcessPaths.add(`${app.exeName.toLowerCase()}:${app.path.toLowerCase()}`);
      }
    }
    unexpectedBaselineInitialized = true;
    return { status: 'ok', summary: `Process baseline (${baselineProcessPaths.size})` };
  }

  let flagged = 0;
  for (const app of apps) {
    if (!app.path || app.protected) continue;
    const lowerPath = app.path.toLowerCase();
    const pathKey = `${app.exeName.toLowerCase()}:${lowerPath}`;
    if (baselineProcessPaths.has(pathKey) || alertedUnusualPaths.has(pathKey)) continue;

    const isUnusual = UNUSUAL_DIR_PATTERNS.some((pat) => lowerPath.includes(pat));
    if (!isUnusual) continue;

    alertedUnusualPaths.add(pathKey);
    flagged += 1;

    await engine.notify({
      category: 'unexpected',
      severity: 'WARNING',
      incidentKey: `unexpected:${pathKey}`,
      title: `Unusual Process Path: ${app.exeName}`,
      message: [
        `App: ${app.exeName} (PID ${app.pid})`,
        `Path: ${app.path}`,
        `Detection: Launched from Temp/Downloads directory`,
      ].join('\n'),
      actionPreset: 'unexpected',
      meta: { pid: app.pid, startTime: app.startTime, appName: app.exeName },
    });
  }

  return { status: 'ok', summary: `Checked launches (${flagged} flagged)` };
}

/**
 * Monitors core watchdog health. Ignores tasks with runCount === 0 and alerts
 * only after 2 consecutive unhealthy checks.
 */
export async function checkWatchdogHealth(engine, taskManager) {
  if (!taskManager) return { status: 'ok', summary: 'No task manager' };
  const coreNames = ['system_watchdog', 'storage_watchdog', 'network_watchdog'];
  const problems = [];

  for (const name of coreNames) {
    const task = taskManager.getTask(name);
    if (!task || task.runCount === 0) continue;

    const key = `watchdog:${name}`;
    if (task.paused || task.lastStatus === 'error') {
      const count = (consecutiveWatchdogBadChecks.get(name) ?? 0) + 1;
      consecutiveWatchdogBadChecks.set(name, count);
      if (count >= 2) {
        const reason = task.paused ? 'Watchdog stopped' : `Error: ${task.lastSummary}`;
        problems.push(`${name} (${reason})`);
        await engine.notify({
          category: 'watchdog',
          severity: 'CRITICAL',
          incidentKey: key,
          title: `Watchdog Issue: ${name}`,
          message: `Task: ${name}\nReason: ${reason}`,
          actionPreset: 'watchdog',
          meta: { taskName: name },
        });
      }
    } else {
      consecutiveWatchdogBadChecks.set(name, 0);
      await engine.resolve(key, `Watchdog "${name}" is operational again.`);
    }
  }

  return problems.length > 0
    ? { status: 'alert', summary: problems.join('; ') }
    : { status: 'ok', summary: 'All core watchdogs operational' };
}

/**
 * Safely blocks a remote IP via Windows Firewall outbound rule after validation.
 */
export async function blockRemoteIpFirewall(remoteIp, { actor = 'admin', taskManager } = {}) {
  const ip = String(remoteIp ?? '').trim();
  const validIpv4 = /^(\d{1,3}\.){3}\d{1,3}$/.test(ip);
  const validIpv6 = /^[0-9a-fA-F:]+$/.test(ip) && ip.includes(':');
  if (!validIpv4 && !validIpv6) {
    throw new Error(`Invalid IP address: "${ip}"`);
  }
  if (ip === '127.0.0.1' || ip === '::1') {
    throw new Error('Refused: cannot block loopback address.');
  }

  const ruleName = `HELLFIRE_BLOCK_${ip.replace(/:/g, '_')}`;
  if (process.platform === 'win32') {
    await runSystemCommand('netsh', [
      'advfirewall',
      'firewall',
      'add',
      'rule',
      `name=${ruleName}`,
      'dir=out',
      'action=block',
      `remoteip=${ip}`,
    ]);
  }

  taskManager?.recordAudit(actor, 'firewall:block', `Blocked outbound IP ${ip} (${ruleName})`);
  return ruleName;
}
