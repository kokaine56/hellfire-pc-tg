import os from 'node:os';
import {
  getMemoryMetrics,
  getNetworkMetrics,
  getStorageMetrics,
  formatRate,
} from '../telemetry/serverMetrics.js';
import { discoverProcesses } from '../control/liveAppManager.js';
import {
  checkCrashEvents,
  checkRamPressure,
  checkStorageAlerts,
  checkSuspiciousNetwork,
  checkSustainedCpu,
  checkUnexpectedBehavior,
  checkWatchdogHealth,
} from '../notifications/monitors.js';

/**
 * Formats system resource metrics for diagnostics.
 */
export function getSystemMetrics() {
  const mem = getMemoryMetrics();
  return {
    freeMemMb: mem.freeMb,
    totalMemMb: mem.totalMb,
    usedMemPercent: mem.usedPercent,
    processRssMb: mem.processRssMb,
    uptimeSec: Math.round(process.uptime()),
    cpuCount: os.cpus().length,
    platform: `${os.platform()} ${os.release()}`,
    nodeVersion: process.version,
  };
}

/**
 * Registers built-in autonomous critical tasks on the TaskManager.
 * All alerts route through NotificationEngine (fixed safe intervals).
 */
export function registerCriticalTasks(
  taskManager,
  config,
  notificationEngine = null,
  wifiManager = null,
  mediaDownloadManager = null
) {
  const endpointIntervalMs = Math.max(30_000, (config.healthcheckIntervalSec ?? 60) * 1000);

  taskManager.register({
    name: 'system_watchdog',
    description: 'Monitor RAM pressure and sustained CPU utilization',
    intervalMs: 15_000,
    run: async () => {
      if (notificationEngine) {
        const [ramRes, cpuRes] = await Promise.all([
          checkRamPressure(notificationEngine),
          checkSustainedCpu(notificationEngine),
        ]);
        const isAlert = ramRes.status === 'alert' || cpuRes.status === 'alert';
        return {
          status: isAlert ? 'alert' : 'ok',
          summary: `${ramRes.summary} | ${cpuRes.summary}`,
        };
      }
      const mem = getMemoryMetrics();
      const summary = `Free RAM: ${mem.freeMb}/${mem.totalMb} MB (${mem.usedPercent}% used)`;
      return {
        status: mem.freeMb < config.minFreeMemMb ? 'alert' : 'ok',
        summary,
      };
    },
  });

  taskManager.register({
    name: 'storage_watchdog',
    description: 'Monitor drive free space (<15% warn, <10% critical)',
    intervalMs: 60_000,
    run: async () => {
      if (notificationEngine) {
        return checkStorageAlerts(notificationEngine);
      }
      const drives = await getStorageMetrics();
      const alerts = drives.filter(
        (d) => d.freeGb < config.minFreeDiskGb || d.usedPercent >= config.maxDiskPercent
      );
      const summary = drives
        .map((d) => `${d.mount} ${d.freeGb} GB free (${d.usedPercent}% used)`)
        .join(' | ');
      return {
        status: alerts.length > 0 ? 'alert' : 'ok',
        summary: summary || 'No drives detected',
      };
    },
  });

  taskManager.register({
    name: 'network_watchdog',
    description: 'Monitor network adapters and process outbound connections',
    intervalMs: 30_000,
    run: async () => {
      const adapters = await getNetworkMetrics();
      const active = adapters.filter((a) => a.rxMb > 0 || a.txMb > 0);
      if (notificationEngine) {
        const netSec = await checkSuspiciousNetwork(notificationEngine);
        const totalRx = active.reduce((sum, a) => sum + (a.rxBytesPerSec ?? 0), 0);
        const totalTx = active.reduce((sum, a) => sum + (a.txBytesPerSec ?? 0), 0);
        return {
          status: active.length === 0 ? 'alert' : 'ok',
          summary: `RX ${formatRate(totalRx)} / TX ${formatRate(totalTx)} | ${netSec.summary}`,
        };
      }
      return {
        status: active.length === 0 ? 'alert' : 'ok',
        summary: active.length === 0 ? 'No active network traffic' : `${active.length} active adapter(s)`,
      };
    },
  });

  taskManager.register({
    name: 'security_monitor',
    description: 'Detect application crashes and unusual process behavior',
    intervalMs: 15_000,
    run: async () => {
      if (!notificationEngine) {
        return { status: 'ok', summary: 'NotificationEngine not attached' };
      }
      const [crashRes, behaviorRes] = await Promise.all([
        checkCrashEvents(notificationEngine),
        checkUnexpectedBehavior(notificationEngine),
      ]);
      return { status: 'ok', summary: `${crashRes.summary} | ${behaviorRes.summary}` };
    },
  });

  taskManager.register({
    name: 'watchdog_health',
    description: 'Monitor health of core system, storage, and network watchdogs',
    intervalMs: 30_000,
    run: async () => {
      if (!notificationEngine) {
        return { status: 'ok', summary: 'NotificationEngine not attached' };
      }
      return checkWatchdogHealth(notificationEngine, taskManager);
    },
  });

  taskManager.register({
    name: 'app_watchdog',
    description:
      config.watchProcesses?.length > 0
        ? `Monitor watched apps: ${config.watchProcesses.join(', ')}`
        : 'Monitor watched apps (set WATCH_PROCESSES in .env to enable)',
    intervalMs: endpointIntervalMs,
    enabled: Boolean(config.watchProcesses?.length),
    run: async () => {
      if (!config.watchProcesses?.length) {
        return { status: 'ok', summary: 'Skipped (WATCH_PROCESSES not set)' };
      }
      const { apps } = await discoverProcesses();
      const runningNames = new Set(apps.map((a) => a.exeName.toLowerCase()));
      const missing = config.watchProcesses.filter((p) => !runningNames.has(p.toLowerCase()));

      if (missing.length > 0) {
        const msg = `Watched app(s) down: ${missing.join(', ')}`;
        await notificationEngine?.notify({
          category: 'watchdog',
          severity: 'CRITICAL',
          incidentKey: 'app_watchdog:missing',
          title: 'Watched Application Down',
          message: msg,
          actionPreset: 'watchdog',
          meta: { taskName: 'app_watchdog' },
        });
        return { status: 'alert', summary: msg };
      }

      await notificationEngine?.resolve('app_watchdog:missing', 'All watched applications are running.');
      return {
        status: 'ok',
        summary: `All ${config.watchProcesses.length} watched app(s) running`,
      };
    },
  });

  taskManager.register({
    name: 'endpoint_monitor',
    description: config.healthcheckUrl
      ? `Check HTTP health of ${config.healthcheckUrl}`
      : 'Check HTTP health (set HEALTHCHECK_URL in .env to enable)',
    intervalMs: endpointIntervalMs,
    enabled: Boolean(config.healthcheckUrl),
    run: async () => {
      if (!config.healthcheckUrl) {
        return { status: 'ok', summary: 'Skipped (HEALTHCHECK_URL not set)' };
      }
      const started = Date.now();
      try {
        const res = await fetch(config.healthcheckUrl, {
          signal: AbortSignal.timeout(5000),
        });
        const elapsedMs = Date.now() - started;
        if (!res.ok) {
          const msg = `${config.healthcheckUrl} returned HTTP ${res.status} (${elapsedMs}ms)`;
          await notificationEngine?.notify({
            category: 'watchdog',
            severity: 'CRITICAL',
            incidentKey: 'endpoint_monitor:down',
            title: 'Endpoint Healthcheck Failed',
            message: msg,
            actionPreset: 'watchdog',
            meta: { taskName: 'endpoint_monitor' },
          });
          return { status: 'alert', summary: msg };
        }
        await notificationEngine?.resolve(
          'endpoint_monitor:down',
          `${config.healthcheckUrl} recovered (HTTP ${res.status}).`
        );
        return {
          status: 'ok',
          summary: `${config.healthcheckUrl} HTTP ${res.status} (${elapsedMs}ms)`,
        };
      } catch (err) {
        const msg = `${config.healthcheckUrl} unreachable: ${err.message}`;
        await notificationEngine?.notify({
          category: 'watchdog',
          severity: 'CRITICAL',
          incidentKey: 'endpoint_monitor:down',
          title: 'Endpoint Unreachable',
          message: msg,
          actionPreset: 'watchdog',
          meta: { taskName: 'endpoint_monitor' },
        });
        return { status: 'alert', summary: msg };
      }
    },
  });

  if (wifiManager) {
    taskManager.register({
      name: 'wifi_watchdog',
      description: 'Check Wi-Fi connectivity (HTTP 204) and auto-login to portal',
      intervalMs: 30_000,
      run: async () => wifiManager.checkAndAutoReconnect(),
    });
  }

  if (mediaDownloadManager) {
    taskManager.register({
      name: 'media_download_worker',
      description: 'Process queued Telegram video downloads in background',
      intervalMs: 3000,
      run: async () => mediaDownloadManager.processQueueTick(),
    });
  }
}
