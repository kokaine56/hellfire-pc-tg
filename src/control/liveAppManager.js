import os from 'node:os';
import { runSystemCommand } from '../telemetry/serverMetrics.js';
import { isProtectedProcess } from './processManager.js';

const BYTES_PER_MB = 1024 * 1024;
const PROCESS_CACHE_TTL_MS = 3000;
const SERVICE_CACHE_TTL_MS = 10000;

let processCache = { timestamp: 0, data: null };
let serviceCache = { timestamp: 0, data: null };
let prevCpuByInstance = new Map();
let prevCpuTimestamp = 0;
let prevInstanceKeys = new Set();

/**
 * Queries Windows processes with window handles, titles, start times, paths, CPU, and RAM.
 * @param {boolean} [force=false]
 */
export async function discoverProcesses(force = false) {
  const now = Date.now();
  if (!force && processCache.data && now - processCache.timestamp < PROCESS_CACHE_TTL_MS) {
    return processCache.data;
  }

  let rawProcesses = [];
  let tcpCountByPid = new Map();

  if (process.platform === 'win32') {
    const psScript = [
      '$c = @{};',
      'try { Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue | Group-Object OwningProcess | ForEach-Object { $c[[int]$_.Name] = $_.Count } } catch {};',
      'Get-Process | ForEach-Object {',
      '  $st = $null; $p = $null;',
      '  try { $st = $_.StartTime.ToString("o") } catch {};',
      '  try { $p = $_.Path } catch {};',
      '  [PSCustomObject]@{',
      '    Id = $_.Id;',
      '    Name = $_.ProcessName;',
      '    Title = $_.MainWindowTitle;',
      '    Handle = [int64]$_.MainWindowHandle;',
      '    CPU = $_.CPU;',
      '    RAM = $_.WorkingSet64;',
      '    Start = $st;',
      '    Path = $p;',
      '    Net = if ($c.ContainsKey($_.Id)) { $c[$_.Id] } else { 0 }',
      '  }',
      '} | ConvertTo-Json -Compress',
    ].join(' ');

    const raw = await runSystemCommand('powershell', ['-NoProfile', '-Command', psScript], 15000);
    if (raw) {
      const parsed = JSON.parse(raw);
      rawProcesses = Array.isArray(parsed) ? parsed : [parsed];
    }
  } else {
    const raw = await runSystemCommand('ps', ['-eo', 'pid,comm,rss,cputimes', '--no-headers']);
    rawProcesses = raw
      .split(/\r?\n/)
      .map((l) => l.trim().split(/\s+/))
      .filter((cols) => cols.length >= 4)
      .map((cols) => ({
        Id: Number(cols[0]),
        Name: cols[1],
        Title: '',
        Handle: 0,
        CPU: Number(cols[3]) || 0,
        RAM: (Number(cols[2]) || 0) * 1024,
        Start: null,
        Path: null,
        Net: 0,
      }));
  }

  const cpuCores = Math.max(1, os.cpus().length);
  const elapsedSec = prevCpuTimestamp > 0 ? Math.max(0.2, (now - prevCpuTimestamp) / 1000) : null;
  const nextCpuMap = new Map();
  const nextInstanceKeys = new Set();

  const apps = rawProcesses.map((p) => {
    const pid = Number(p.Id);
    const name = String(p.Name || 'unknown');
    const exeName = process.platform === 'win32' && !name.toLowerCase().endsWith('.exe')
      ? `${name}.exe`
      : name;
    const startTime = p.Start ? String(p.Start) : null;
    const instanceKey = `${pid}:${startTime ?? 'na'}`;
    const cpuSec = Number(p.CPU) || 0;
    const prevCpu = prevCpuByInstance.get(instanceKey);

    let cpuPercent = 0;
    if (elapsedSec && prevCpu !== undefined && cpuSec >= prevCpu) {
      cpuPercent = Math.min(100, Math.round(((cpuSec - prevCpu) / (elapsedSec * cpuCores)) * 100));
    }

    nextCpuMap.set(instanceKey, cpuSec);
    nextInstanceKeys.add(instanceKey);

    const windowTitle = String(p.Title || '').trim();
    const hasWindow = Number(p.Handle) !== 0 && windowTitle.length > 0;
    const isPackaged =
      typeof p.Path === 'string' && p.Path.toLowerCase().includes('\\windowsapps\\');

    return {
      pid,
      instanceKey,
      name,
      exeName,
      displayName: windowTitle || name,
      windowTitle,
      hasWindow,
      isPackaged,
      category: hasWindow ? 'gui' : 'background',
      memoryMb: Math.round((Number(p.RAM) || 0) / BYTES_PER_MB),
      cpuSec,
      cpuPercent,
      startTime,
      path: p.Path ? String(p.Path) : null,
      netConnections: Number(p.Net) || tcpCountByPid.get(pid) || 0,
      protected: isProtectedProcess(name, pid),
      status: hasWindow ? 'GUI Active' : 'Running',
    };
  });

  const newlyLaunched = prevInstanceKeys.size > 0
    ? apps.filter((a) => !prevInstanceKeys.has(a.instanceKey))
    : [];
  const exitedCount = prevInstanceKeys.size > 0
    ? Array.from(prevInstanceKeys).filter((k) => !nextInstanceKeys.has(k)).length
    : 0;

  prevCpuByInstance = nextCpuMap;
  prevCpuTimestamp = now;
  prevInstanceKeys = nextInstanceKeys;

  const result = {
    refreshedAt: new Date(now),
    apps,
    newlyLaunched,
    exitedCount,
  };
  processCache = { timestamp: now, data: result };
  return result;
}

/**
 * Discovers Windows Services dynamically via Get-Service.
 * @param {boolean} [force=false]
 */
export async function discoverServices(force = false) {
  const now = Date.now();
  if (!force && serviceCache.data && now - serviceCache.timestamp < SERVICE_CACHE_TTL_MS) {
    return serviceCache.data;
  }

  let services = [];
  if (process.platform === 'win32') {
    const raw = await runSystemCommand(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        'Get-Service | Select-Object Name,DisplayName,@{N="Status";E={$_.Status.ToString()}},@{N="StartType";E={$_.StartType.ToString()}} | ConvertTo-Json -Compress',
      ],
      8000
    );
    if (raw) {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      services = list.map((s) => ({
        name: String(s.Name),
        displayName: String(s.DisplayName || s.Name),
        status: String(s.Status),
        startType: String(s.StartType),
      }));
    }
  }

  services.sort((a, b) => {
    if (a.status === 'Running' && b.status !== 'Running') return -1;
    if (a.status !== 'Running' && b.status === 'Running') return 1;
    return a.displayName.localeCompare(b.displayName);
  });

  const result = { refreshedAt: new Date(now), services };
  serviceCache = { timestamp: now, data: result };
  return result;
}

/**
 * Returns paginated, filtered, and sorted live applications or services.
 * @param {object} [options]
 * @param {'all' | 'gui' | 'background' | 'services'} [options.view='all']
 * @param {'ram' | 'cpu'} [options.sortBy='ram']
 * @param {string} [options.query='']
 * @param {number} [options.page=0]
 * @param {number} [options.pageSize=8]
 * @param {boolean} [options.force=false]
 */
export async function listLiveApplications({
  view = 'all',
  sortBy = 'ram',
  query = '',
  page = 0,
  pageSize = 8,
  force = false,
} = {}) {
  const q = query.trim().toLowerCase();

  if (view === 'services') {
    const { refreshedAt, services } = await discoverServices(force);
    const filtered = q
      ? services.filter(
          (s) => s.name.toLowerCase().includes(q) || s.displayName.toLowerCase().includes(q)
        )
      : services;
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    return {
      view,
      sortBy,
      query,
      refreshedAt,
      total,
      page: safePage,
      totalPages,
      items: filtered.slice(safePage * pageSize, (safePage + 1) * pageSize),
    };
  }

  const { refreshedAt, apps } = await discoverProcesses(force);
  let filtered = apps;
  if (view === 'gui') filtered = apps.filter((a) => a.hasWindow);
  else if (view === 'background') filtered = apps.filter((a) => !a.hasWindow);

  if (q) {
    filtered = filtered.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.displayName.toLowerCase().includes(q) ||
        a.windowTitle.toLowerCase().includes(q) ||
        String(a.pid) === q
    );
  }

  const sorted = [...filtered].sort((a, b) => {
    if (sortBy === 'cpu') {
      return b.cpuPercent - a.cpuPercent || b.cpuSec - a.cpuSec || b.memoryMb - a.memoryMb;
    }
    return b.memoryMb - a.memoryMb || b.cpuPercent - a.cpuPercent;
  });

  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));

  return {
    view,
    sortBy,
    query,
    refreshedAt,
    total,
    page: safePage,
    totalPages,
    items: sorted.slice(safePage * pageSize, (safePage + 1) * pageSize),
  };
}

/**
 * Finds a live application by PID (and optional startTime check for PID-reuse safety).
 * @param {number} pid
 * @param {string | null} [expectedStartTime=null]
 */
export async function getLiveAppByPid(pid, expectedStartTime = null) {
  const { apps } = await discoverProcesses(true);
  const app = apps.find((a) => a.pid === pid) ?? null;
  if (!app) return null;
  if (expectedStartTime && app.startTime && app.startTime !== expectedStartTime) {
    return null;
  }
  return app;
}

/**
 * Returns active TCP connections for a specific PID.
 * @param {number} pid
 */
export async function getAppConnections(pid) {
  if (process.platform !== 'win32') return [];
  const raw = await runSystemCommand(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Get-NetTCPConnection -OwningProcess ${Number(pid)} -ErrorAction SilentlyContinue | Select-Object LocalAddress,LocalPort,RemoteAddress,RemotePort,@{N="State";E={$_.State.ToString()}} | ConvertTo-Json -Compress`,
    ],
    5000
  );
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [parsed];
}

/**
 * Attempts graceful shutdown of a GUI application via Windows CloseMainWindow(),
 * waiting up to `timeoutMs` and verifying exit.
 * @param {number} pid
 * @param {object} [options]
 */
export async function gracefulCloseApp(
  pid,
  { expectedStartTime = null, timeoutMs = 3000, actor = 'admin', taskManager } = {}
) {
  const app = await getLiveAppByPid(pid, expectedStartTime);
  if (!app) {
    throw new Error(`Application PID ${pid} is no longer running (or PID was reused).`);
  }
  if (app.protected) {
    throw new Error(`Refused: "${app.name}" (PID ${pid}) is a protected system process.`);
  }

  if (process.platform === 'win32') {
    await runSystemCommand(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `$p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; if ($p) { [void]$p.CloseMainWindow() }`,
      ],
      5000
    );
  } else {
    process.kill(pid, 'SIGTERM');
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 400));
    const stillAlive = await getLiveAppByPid(pid, expectedStartTime);
    if (!stillAlive) {
      taskManager?.recordAudit(actor, 'app:graceful_close', `Gracefully closed ${app.name} (PID ${pid})`);
      return { closed: true, app };
    }
  }

  return { closed: false, app };
}

/**
 * Force-terminates a non-protected application after PID + StartTime verification.
 * @param {number} pid
 * @param {object} [options]
 */
export async function forceTerminateApp(
  pid,
  { expectedStartTime = null, actor = 'admin', taskManager } = {}
) {
  const app = await getLiveAppByPid(pid, expectedStartTime);
  if (!app) {
    throw new Error(`Application PID ${pid} is no longer running (or PID was reused).`);
  }
  if (app.protected) {
    throw new Error(`Refused: "${app.name}" (PID ${pid}) is a protected system process.`);
  }

  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    if (process.platform === 'win32') {
      await runSystemCommand('taskkill', ['/PID', String(pid), '/F']);
    } else {
      throw new Error(`Failed to terminate PID ${pid}.`);
    }
  }

  taskManager?.recordAudit(actor, 'app:force_kill', `Force-terminated ${app.name} (PID ${pid})`);
  return app;
}
