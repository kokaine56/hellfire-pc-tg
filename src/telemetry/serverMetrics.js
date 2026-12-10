import os from 'node:os';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { discoverProcesses } from '../control/liveAppManager.js';

const execFileAsync = promisify(execFile);
const BYTES_PER_MB = 1024 * 1024;
const BYTES_PER_GB = 1024 * 1024 * 1024;

let prevCpuSnapshot = null;
let prevNetSnapshot = null;
let storageCache = { timestamp: 0, data: null };
let networkCache = { timestamp: 0, data: null };

const CACHE_TTL_MS = 2500;

/**
 * Runs a command asynchronously with a timeout and returns trimmed stdout.
 * @param {string} file
 * @param {string[]} args
 * @param {number} [timeout=15000]
 */
export async function runSystemCommand(file, args, timeout = 15000) {
  const { stdout } = await execFileAsync(file, args, {
    timeout,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout.trim();
}

/**
 * Formats a byte/sec rate into a human-readable string.
 * @param {number} bytesPerSec
 * @returns {string}
 */
export function formatRate(bytesPerSec) {
  if (bytesPerSec >= BYTES_PER_MB) {
    return `${(bytesPerSec / BYTES_PER_MB).toFixed(2)} MB/s`;
  }
  return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
}

/**
 * Formats seconds into compact `07h 24m` uptime string.
 * @param {number} totalSeconds
 * @returns {string}
 */
export function formatDuration(totalSeconds) {
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const pad = (n) => String(n).padStart(2, '0');
  if (days > 0) return `${days}d ${pad(hours)}h ${pad(mins)}m`;
  return `${pad(hours)}h ${pad(mins)}m`;
}

function takeCpuTotals() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    for (const type of Object.keys(cpu.times)) {
      total += cpu.times[type];
    }
    idle += cpu.times.idle;
  }
  return { idle, total };
}

/**
 * Returns real-time CPU utilization percentage across all cores.
 * @returns {Promise<number>}
 */
export async function getCpuUsagePercent() {
  if (!prevCpuSnapshot) {
    prevCpuSnapshot = takeCpuTotals();
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const current = takeCpuTotals();
  const totalDiff = current.total - prevCpuSnapshot.total;
  const idleDiff = current.idle - prevCpuSnapshot.idle;
  prevCpuSnapshot = current;

  if (totalDiff <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(((totalDiff - idleDiff) / totalDiff) * 100)));
}

/**
 * Returns real-time system and process memory metrics.
 */
export function getMemoryMetrics() {
  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const usedBytes = totalBytes - freeBytes;

  return {
    totalMb: Math.round(totalBytes / BYTES_PER_MB),
    freeMb: Math.round(freeBytes / BYTES_PER_MB),
    usedMb: Math.round(usedBytes / BYTES_PER_MB),
    totalGb: Number((totalBytes / BYTES_PER_GB).toFixed(1)),
    freeGb: Number((freeBytes / BYTES_PER_GB).toFixed(1)),
    usedGb: Number((usedBytes / BYTES_PER_GB).toFixed(1)),
    usedPercent: Math.round((usedBytes / totalBytes) * 100),
    processRssMb: Math.round(process.memoryUsage().rss / BYTES_PER_MB),
  };
}

/**
 * Returns disk/storage usage per mounted drive.
 * @param {boolean} [force=false]
 */
export async function getStorageMetrics(force = false) {
  const now = Date.now();
  if (!force && storageCache.data && now - storageCache.timestamp < CACHE_TTL_MS) {
    return storageCache.data;
  }

  let drives = null;
  if (process.platform === 'win32') {
    try {
      const raw = await runSystemCommand('powershell', [
        '-NoProfile',
        '-Command',
        "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,VolumeName,Size,FreeSpace | ConvertTo-Json -Compress",
      ]);
      if (raw) {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        drives = list
          .filter((d) => Number(d.Size) > 0)
          .map((d) => {
            const total = Number(d.Size);
            const free = Number(d.FreeSpace);
            const used = total - free;
            return {
              mount: d.DeviceID,
              label: d.VolumeName || 'Local Disk',
              totalGb: Number((total / BYTES_PER_GB).toFixed(1)),
              freeGb: Number((free / BYTES_PER_GB).toFixed(1)),
              usedGb: Number((used / BYTES_PER_GB).toFixed(1)),
              usedPercent: Math.round((used / total) * 100),
            };
          });
      }
    } catch {
      // Fall back to fs.statfsSync below
    }
  }

  if (!drives) {
    const stat = fs.statfsSync(process.cwd());
    const total = stat.blocks * stat.bsize;
    const free = stat.bavail * stat.bsize;
    const used = total - free;
    drives = [
      {
        mount: process.cwd().slice(0, 2) || '/',
        label: 'Primary',
        totalGb: Number((total / BYTES_PER_GB).toFixed(1)),
        freeGb: Number((free / BYTES_PER_GB).toFixed(1)),
        usedGb: Number((used / BYTES_PER_GB).toFixed(1)),
        usedPercent: total > 0 ? Math.round((used / total) * 100) : 0,
      },
    ];
  }

  storageCache = { timestamp: now, data: drives };
  return drives;
}

/**
 * Returns real-time network adapter statistics with RX/TX throughput and connection status.
 * @param {boolean} [force=false]
 */
export async function getNetworkMetrics(force = false) {
  const now = Date.now();
  if (!force && networkCache.data && now - networkCache.timestamp < CACHE_TTL_MS) {
    return networkCache.data;
  }

  let adapters = [];

  if (process.platform === 'win32') {
    try {
      const raw = await runSystemCommand('powershell', [
        '-NoProfile',
        '-Command',
        '$s = @{}; Get-NetAdapterStatistics | ForEach-Object { $s[$_.Name] = $_ }; Get-NetAdapter | ForEach-Object { $st = $s[$_.Name]; [PSCustomObject]@{ Name = $_.Name; Status = $_.Status.ToString(); ReceivedBytes = if ($st) { $st.ReceivedBytes } else { 0 }; SentBytes = if ($st) { $st.SentBytes } else { 0 } } } | ConvertTo-Json -Compress',
      ]);
      if (raw) {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        adapters = list.map((a) => ({
          name: a.Name,
          status: a.Status || 'Unknown',
          rxBytes: Number(a.ReceivedBytes) || 0,
          txBytes: Number(a.SentBytes) || 0,
        }));
      }
    } catch {
      adapters = [];
    }
  } else if (fs.existsSync('/proc/net/dev')) {
    const lines = fs.readFileSync('/proc/net/dev', 'utf8').split(/\r?\n/).slice(2);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.includes(':')) continue;
      const [iface, rest] = trimmed.split(':');
      const cols = rest.trim().split(/\s+/);
      const rxBytes = Number(cols[0]) || 0;
      const txBytes = Number(cols[8]) || 0;
      adapters.push({
        name: iface.trim(),
        status: rxBytes > 0 || txBytes > 0 ? 'Up' : 'Disconnected',
        rxBytes,
        txBytes,
      });
    }
  }

  const elapsedSec = prevNetSnapshot ? Math.max(0.1, (now - prevNetSnapshot.timestamp) / 1000) : null;
  const results = adapters.map((adapter) => {
    const prev = prevNetSnapshot?.byName.get(adapter.name);
    const rxBytesPerSec =
      elapsedSec && prev ? Math.max(0, (adapter.rxBytes - prev.rxBytes) / elapsedSec) : null;
    const txBytesPerSec =
      elapsedSec && prev ? Math.max(0, (adapter.txBytes - prev.txBytes) / elapsedSec) : null;

    return {
      name: adapter.name,
      status: adapter.status,
      rxMb: Number((adapter.rxBytes / BYTES_PER_MB).toFixed(1)),
      txMb: Number((adapter.txBytes / BYTES_PER_MB).toFixed(1)),
      rxBytesPerSec,
      txBytesPerSec,
    };
  });

  prevNetSnapshot = {
    timestamp: now,
    byName: new Map(adapters.map((a) => [a.name, a])),
  };
  networkCache = { timestamp: now, data: results };

  return results;
}

/**
 * Collects a compact snapshot tailored for the HELLFIRE Main Dashboard & System Info.
 * Uses the single shared process collector (`discoverProcesses`).
 * @param {import('../tasks/taskManager.js').TaskManager} [taskManager]
 */
export async function getDashboardSnapshot(taskManager) {
  const [cpuPercent, storage, procResult, network] = await Promise.all([
    getCpuUsagePercent(),
    getStorageMetrics(),
    discoverProcesses(),
    getNetworkMetrics(),
  ]);

  const activeAdapters = network.filter((a) => a.status === 'Up' || a.rxMb > 0 || a.txMb > 0);
  const rxBytesPerSec = activeAdapters.reduce((sum, a) => sum + (a.rxBytesPerSec ?? 0), 0);
  const txBytesPerSec = activeAdapters.reduce((sum, a) => sum + (a.txBytesPerSec ?? 0), 0);
  const tasks = taskManager?.list() ?? [];
  const activeTaskCount = tasks.filter((t) => !t.paused).length;

  return {
    online: true,
    hostname: os.hostname(),
    osVersion: os.version?.() || `${os.platform()} ${os.release()}`,
    platform: `${os.platform()} ${os.release()}`,
    nodeVersion: process.version,
    cpuCount: os.cpus().length,
    cpuPercent,
    memory: getMemoryMetrics(),
    storage,
    network: {
      adapters: network,
      rxBytesPerSec,
      txBytesPerSec,
      hasRate: activeAdapters.some((a) => a.rxBytesPerSec !== null),
    },
    osUptimeSec: Math.round(os.uptime()),
    botUptimeSec: Math.round(process.uptime()),
    processCount: procResult.apps.length,
    activeTaskCount,
    totalTaskCount: tasks.length,
  };
}
