import crypto from 'node:crypto';
import http from 'node:http';
import { getMemoryMetrics, getNetworkMetrics, getStorageMetrics } from './telemetry/serverMetrics.js';

const MAX_LOG_LINES = 300;

function getLocalDateKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function createLogBuffer(secrets = []) {
  const lines = [];
  const listeners = new Set();
  const cleanSecrets = secrets.map((s) => String(s ?? '').trim()).filter((s) => s.length >= 4);

  const redact = (text) => {
    let out = String(text ?? '');
    for (const s of cleanSecrets) {
      out = out.split(s).join('***');
    }
    return out;
  };

  const push = (level, msg) => {
    const line = `[${new Date().toLocaleTimeString('en-IN', { hour12: false })}] [${level}] ${redact(msg)}`;
    lines.push(line);
    if (lines.length > MAX_LOG_LINES) lines.shift();
    for (const fn of listeners) {
      try { fn(line); } catch {}
    }
    return line;
  };

  return {
    push,
    getLines: () => [...lines],
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/**
 * Starts the 127.0.0.1-only token-protected local control API for the Tauri shell.
 */
export async function startControlApi({
  token = crypto.randomBytes(24).toString('hex'),
  getStatus,
  onStart,
  onStop,
  onRestart,
  onRetry,
  onNetworkTest,
  onWifiLogin,
  onWifiToggleAuto,
  onWifiConfig,
  onMediaHost,
  onMediaStop,
  onMediaStopAll,
  logBuffer,
  store = null,
  initialAllTimeNetwork = null,
} = {}) {
  let lastSampleAt = Date.now();
  let usageState = store?.get('dailyNetworkUsage', null) || {
    dateKey: getLocalDateKey(),
    rxBytes: 0,
    txBytes: 0,
  };
  const storedAllTime = store?.get('allTimeNetworkUsage', null);
  let allTimeState = {
    rxBytes: Math.max(Number(initialAllTimeNetwork?.rxBytes) || 0, Number(storedAllTime?.rxBytes) || 0),
    txBytes: Math.max(Number(initialAllTimeNetwork?.txBytes) || 0, Number(storedAllTime?.txBytes) || 0),
  };

  let lastMetricsCache = null;
  let samplingPromise = null;

  const sampleMetrics = async () => {
    if (samplingPromise) return samplingPromise;
    samplingPromise = (async () => {
      try {
        const [memory, adapters, storage] = await Promise.all([
          Promise.resolve(getMemoryMetrics()),
          getNetworkMetrics(false),
          getStorageMetrics(false),
        ]);

        const now = Date.now();
        const dtSec = Math.max(0, Math.min(10, (now - lastSampleAt) / 1000));
        lastSampleAt = now;

        const rxBytesPerSec = adapters.reduce((sum, a) => sum + (a.rxBytesPerSec || 0), 0);
        const txBytesPerSec = adapters.reduce((sum, a) => sum + (a.txBytesPerSec || 0), 0);

        const todayKey = getLocalDateKey();
        if (usageState.dateKey !== todayKey) {
          usageState = { dateKey: todayKey, rxBytes: 0, txBytes: 0 };
        }
        const deltaRx = Math.round(rxBytesPerSec * dtSec);
        const deltaTx = Math.round(txBytesPerSec * dtSec);
        usageState.rxBytes += deltaRx;
        usageState.txBytes += deltaTx;
        allTimeState.rxBytes += deltaRx;
        allTimeState.txBytes += deltaTx;
        store?.set('dailyNetworkUsage', usageState);
        store?.set('allTimeNetworkUsage', allTimeState);

        lastMetricsCache = {
          memory,
          network: {
            rxBytesPerSec,
            txBytesPerSec,
            todayRxBytes: usageState.rxBytes,
            todayTxBytes: usageState.txBytes,
            allTimeRxBytes: allTimeState.rxBytes,
            allTimeTxBytes: allTimeState.txBytes,
            dateKey: usageState.dateKey,
          },
          storage,
        };
        return lastMetricsCache;
      } finally {
        samplingPromise = null;
      }
    })();
    return samplingPromise;
  };

  const samplerTimer = setInterval(() => {
    void sampleMetrics().catch(() => {});
  }, 5000);
  samplerTimer.unref?.();

  const server = http.createServer(async (req, res) => {
    try {
      const auth = String(req.headers.authorization || '');
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const queryTok = url.searchParams.get('token') || '';
      if (auth !== `Bearer ${token}` && queryTok !== token) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/status') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(getStatus()));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/metrics') {
        const metrics = await sampleMetrics();
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(metrics));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/logs') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
        });
        res.write(': connected\n\n');
        for (const line of logBuffer.getLines()) {
          res.write(`data: ${JSON.stringify(line)}\n\n`);
        }
        const unsub = logBuffer.subscribe((line) => {
          res.write(`data: ${JSON.stringify(line)}\n\n`);
        });
        const heartbeat = setInterval(() => {
          try { res.write(': ping\n\n'); } catch {}
        }, 15000);
        heartbeat.unref?.();
        req.on('close', () => {
          clearInterval(heartbeat);
          unsub();
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/start') {
        const result = await onStart();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/stop') {
        const result = await onStop();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/restart') {
        const result = await onRestart();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/retry') {
        const result = onRetry ? await onRetry() : { ok: true };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/wifi/login') {
        const result = onWifiLogin ? await onWifiLogin() : { ok: false, error: 'Wi-Fi manager unavailable' };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/wifi/toggle-auto') {
        const result = onWifiToggleAuto ? await onWifiToggleAuto() : { ok: false, error: 'Wi-Fi manager unavailable' };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/wifi/config') {
        let body = '';
        for await (const c of req) {
          body += c;
          if (body.length > 8192) break;
        }
        let cfg = {};
        try { cfg = JSON.parse(body || '{}') || {}; } catch {}
        const result = onWifiConfig ? await onWifiConfig(cfg) : { ok: false, error: 'Wi-Fi manager unavailable' };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/media/host') {
        let body = '';
        for await (const c of req) {
          body += c;
          if (body.length > 8192) break;
        }
        let folder = '';
        try { folder = String(JSON.parse(body || '{}')?.folder || ''); } catch {}
        const result = onMediaHost ? await onMediaHost(folder) : { ok: false, error: 'Media Server unavailable' };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/media/stop') {
        let body = '';
        for await (const c of req) {
          body += c;
          if (body.length > 4096) break;
        }
        let sessionId = '';
        try { sessionId = String(JSON.parse(body || '{}')?.sessionId || ''); } catch {}
        const result = onMediaStop ? await onMediaStop(sessionId) : { ok: false, error: 'Media Server unavailable' };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/media/stop-all') {
        const result = onMediaStopAll ? await onMediaStopAll() : { ok: false, error: 'Media Server unavailable' };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/network-test') {
        const result = onNetworkTest ? await onNetworkTest() : { ok: false, lines: ['Not supported'], summary: '' };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Not found' }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err?.message || 'Internal error' }));
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    port,
    token,
    close: () =>
      new Promise((resolve) => {
        clearInterval(samplerTimer);
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
