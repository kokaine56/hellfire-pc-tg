process.noDeprecation = true;
import dns from 'node:dns';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import HttpsProxyAgentPkg from 'https-proxy-agent';

dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamily(true);
import { loadConfig } from './config.js';
import { createLogBuffer, startControlApi } from './controlApi.js';
import { runNetworkSelfTest, unwrapTelegramError } from './networkSelfTest.js';
import { getLogFilePath, rotateLogAndAppend } from './paths.js';
import { createBot } from './bot.js';
import { buildCommands } from './commands/index.js';
import { Store } from './store/store.js';
import { TaskManager } from './tasks/taskManager.js';
import { registerCriticalTasks } from './tasks/criticalTasks.js';
import { NotificationEngine } from './notifications/notificationEngine.js';
import { WifiManager } from './control/wifiManager.js';
import { SafeFileManager } from './control/fileManager.js';
import { MediaServer } from './control/mediaServer.js';
import { MediaDownloadManager } from './control/mediaDownloadManager.js';
import { ensureFfmpegReady } from './control/ffmpegSetup.js';
import { DashboardStore } from './ui/dashboardStore.js';

function logProcessError(kind, err) {
  const msg = err instanceof Error ? err.stack || err.message : String(err);
  rotateLogAndAppend(getLogFilePath('bot-errors.log'), `[${kind}] ${msg}`);
}

process.on('unhandledRejection', (reason) => {
  logProcessError('unhandledRejection', reason);
});

process.on('uncaughtException', (err) => {
  logProcessError('uncaughtException', err);
});

process.on('warning', (warning) => {
  const msg = warning instanceof Error ? warning.stack || warning.message : String(warning);
  rotateLogAndAppend(getLogFilePath('bot-errors.log'), `[DEBUG] [warning] ${msg}`);
});

const NETWORK_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ECONNRESET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
]);

function classifyTelegramError(err, defaultHost = '', token = '', elapsedMs = Infinity) {
  const unwrapped = unwrapTelegramError(err, defaultHost, token);
  const status = unwrapped.status;
  const code = unwrapped.code;
  const raw = unwrapped.message;
  const hasNetCode = NETWORK_CODES.has(code) || code.startsWith('CERT_');
  const isInternalBug =
    err instanceof TypeError ||
    /TypeError|instanceof|AbortSignal|ERR_INVALID_URL/i.test(raw) ||
    (elapsedMs < 50 && !hasNetCode && status !== 401 && status !== 409);

  if (isInternalBug) {
    return { isNetwork: false, isInternal: true, reason: `Internal error: ${raw}`, detail: raw };
  }

  const isTelegramNetwork =
    hasNetCode ||
    err?.name === 'HttpError' ||
    err?.name === 'FetchError' ||
    Boolean(unwrapped.method);
  const where = isTelegramNetwork ? [unwrapped.method, unwrapped.host].filter(Boolean).join(' @ ') : '';
  const detail = [code, raw].filter(Boolean).join(': ');
  const tech = where ? `${where} -> ${detail}` : detail;

  if (status === 401 || /401|Unauthorized|Missing or placeholder BOT_TOKEN/i.test(raw)) {
    return { isNetwork: false, isInternal: false, reason: 'Bot token is invalid', detail: tech };
  }
  if (status === 409 || /409|Conflict/i.test(raw)) {
    return { isNetwork: false, isInternal: false, reason: 'Another copy of the bot is running with this token', detail: tech };
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return { isNetwork: true, isInternal: false, reason: `DNS lookup failed (${tech})`, detail: tech };
  }
  if (['ETIMEDOUT', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) {
    return { isNetwork: true, isInternal: false, reason: `Can't reach Telegram (${tech})`, detail: tech };
  }
  if (code === 'ECONNRESET') {
    return { isNetwork: true, isInternal: false, reason: `Connection was reset (${tech})`, detail: tech };
  }
  if (code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || code === 'SELF_SIGNED_CERT_IN_CHAIN' || code.startsWith('CERT_')) {
    return { isNetwork: true, isInternal: false, reason: `Certificate problem (${tech})`, detail: tech };
  }
  if (/EADDRINUSE/i.test(raw)) {
    return { isNetwork: false, isInternal: false, reason: `Port already in use (${raw})`, detail: tech };
  }
  return { isNetwork: false, isInternal: false, reason: raw, detail: tech };
}

function probeTelegramReachable(apiRoot = 'https://api.telegram.org', proxyUrl = '') {
  return new Promise((resolve) => {
    let settled = false;
    const done = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    try {
      const target = new URL(apiRoot || 'https://api.telegram.org');
      const AgentCtor = HttpsProxyAgentPkg.HttpsProxyAgent || HttpsProxyAgentPkg;
      const agent = proxyUrl ? new AgentCtor(proxyUrl) : undefined;
      const req = https.request(
        target,
        { method: 'HEAD', timeout: 4500, agent },
        () => done({ ok: true })
      );
      req.on('timeout', () => {
        req.destroy(Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }));
      });
      req.on('error', (err) => {
        const { reason } = classifyTelegramError(err);
        done({ ok: false, reason });
      });
      req.end();
    } catch (err) {
      const { reason } = classifyTelegramError(err);
      done({ ok: false, reason });
    }
  });
}

let activeCleanup = null;
let activeWifiManager = null;
let activeMediaServer = null;
let botRunning = false;
let retryWakeup = null;

export function triggerRetry() {
  if (retryWakeup) {
    const fn = retryWakeup;
    retryWakeup = null;
    fn();
  }
}

export function isBotRunning() {
  return botRunning;
}

export async function stop() {
  if (!activeCleanup) return;
  const fn = activeCleanup;
  activeCleanup = null;
  botRunning = false;
  await fn();
}

export async function start({ env = process.env, onStatus = null } = {}) {
  if (activeCleanup) {
    await stop();
  }

  for (const k of ['FFMPEG_PATH', 'FFPROBE_PATH', 'CLOUDFLARED_PATH']) {
    if (env[k] !== undefined) process.env[k] = String(env[k] || '');
  }
  const proxyUrl = String(env.PROXY_URL ?? process.env.HTTPS_PROXY ?? process.env.HTTP_PROXY ?? '').trim();
  if (proxyUrl) {
    process.env.HTTPS_PROXY = proxyUrl;
    process.env.HTTP_PROXY = proxyUrl;
  }

  const tConfig = Date.now();
  console.log('Step 1/10 Config: loading...');
  let config;
  try {
    config = loadConfig(env);
  } catch (err) {
    throw new Error(`Step 1/10 Config failed: ${err?.message || err}`);
  }
  console.log(`Step 1/10 Config: loaded (${Date.now() - tConfig}ms)`);
  const rawApiId = env.TELEGRAM_API_ID;
  const apiIdDesc = config.telegramApiId
    ? 'found'
    : rawApiId === undefined || rawApiId === null || String(rawApiId).trim() === ''
      ? 'missing (empty)'
      : 'invalid (not a number)';
  console.log(
    `Credentials: bot token ${config.botToken ? 'found' : 'missing'}, API ID ${apiIdDesc}, API hash ${config.telegramApiHash ? 'found' : 'missing'}`
  );

  const tStore = Date.now();
  console.log('Step 2/10 Store: loading...');
  let store;
  try {
    store = new Store();
  } catch (err) {
    throw new Error(`Step 2/10 Store failed: ${err?.message || err}`);
  }
  console.log(`Step 2/10 Store: loaded (${Date.now() - tStore}ms)`);
  let bot = null;

  const notifyAdmins = async (message, extra = {}) => {
    if (!bot || config.adminIds.length === 0) {
      console.log(`[Admin Notice] ${message}`);
      return [];
    }
    const sentTargets = [];
    for (const adminId of config.adminIds) {
      try {
        const sent = await bot.api.sendMessage(adminId, message, {
          parse_mode: 'HTML',
          ...extra,
        });
        if (sent?.message_id) {
          sentTargets.push({ chatId: adminId, messageId: sent.message_id });
        }
      } catch (err) {
        console.error(`Failed to notify admin ${adminId}:`, err.message);
      }
    }
    return sentTargets;
  };

  const editAlertMessage = async (chatId, messageId, text, extra = {}) => {
    if (!bot) return;
    await bot.api.editMessageText(chatId, messageId, text, {
      parse_mode: 'HTML',
      ...extra,
    });
  };

  const deleteAlertMessage = async (chatId, messageId) => {
    if (!bot) return;
    await bot.api.deleteMessage(chatId, messageId);
  };

  const taskManager = new TaskManager({ store });
  const notificationEngine = new NotificationEngine({
    dispatcher: notifyAdmins,
    editor: editAlertMessage,
    deleter: deleteAlertMessage,
    taskManager,
    config,
    store,
  });

  const wifiManager = activeWifiManager || new WifiManager({
    portalUrl: config.wifiPortalUrl,
    username: config.wifiUsername,
    password: config.wifiPassword,
    ssid: config.wifiSsid,
    autoLogin: config.wifiAutoLogin,
    notificationEngine,
    taskManager,
    store,
  });
  wifiManager.notificationEngine = notificationEngine;
  wifiManager.taskManager = taskManager;
  wifiManager.updateConfig({
    portalUrl: config.wifiPortalUrl,
    username: config.wifiUsername,
    password: config.wifiPassword,
    ssid: config.wifiSsid,
  });
  activeWifiManager = wifiManager;

  const fileManager = new SafeFileManager();
  const mediaServer = new MediaServer({
    ttlMin: config.mediaServerTtlMin,
    cloudflaredPath: config.cloudflaredPath,
    fileManager,
    taskManager,
    store,
  });
  activeMediaServer = mediaServer;
  const dashboardStore = new DashboardStore(store);
  const mediaDownloadManager = new MediaDownloadManager({
    botToken: config.botToken,
    adminIds: config.adminIds,
    mediaServer,
    store,
    fileManager,
    taskManager,
    mediaInboxDir: config.mediaInboxDir,
    telegramApiRoot: config.telegramApiRoot,
    telegramApiId: config.telegramApiId,
    telegramApiHash: config.telegramApiHash,
  });

  void ensureFfmpegReady();
  registerCriticalTasks(taskManager, config, notificationEngine, wifiManager, mediaDownloadManager);

  // Start Wi-Fi manager loop (non-blocking) so captive portal login & recovery run automatically
  wifiManager.startLoop();

  bot = createBot(config.botToken, {
    taskManager,
    adminIds: config.adminIds,
    notificationEngine,
    wifiManager,
    fileManager,
    mediaServer,
    dashboardStore,
    store,
    mediaDownloadManager,
    mediaInboxDir: config.mediaInboxDir,
    telegramApiRoot: config.telegramApiRoot,
    telegramApiId: config.telegramApiId,
    telegramApiHash: config.telegramApiHash,
    proxyUrl,
  });

  const registry = buildCommands({
    taskManager,
    adminIds: config.adminIds,
    dashboardController: bot.dashboardController,
    mediaInbox: bot.mediaDownloadManager,
  });

  let aborted = false;
  let sleepTimer = null;
  const interruptibleSleep = (ms) =>
    new Promise((resolve) => {
      if (aborted) return resolve();
      const finish = () => {
        if (sleepTimer) {
          clearTimeout(sleepTimer);
          sleepTimer = null;
        }
        retryWakeup = null;
        resolve();
      };
      retryWakeup = finish;
      sleepTimer = setTimeout(finish, ms);
    });

  const shutdown = async () => {
    console.log('Shutting down HELLFIRE Control Center...');
    aborted = true;
    triggerRetry();
    onStatus?.({ state: 'stopped', error: null, reason: null });
    mediaDownloadManager.abortAll();
    await mediaDownloadManager.disconnect();
    await mediaServer.stop({ actor: 'shutdown' });
    if (activeMediaServer === mediaServer) activeMediaServer = null;
    wifiManager.stop();
    if (activeWifiManager === wifiManager) activeWifiManager = null;
    notificationEngine.stopAll();
    bot.dashboardController?.stopAll();
    taskManager.stopAll();
    store.flush();
    try {
      await bot.stop();
    } catch {
      // Ignore stop errors
    }
  };

  activeCleanup = shutdown;

  const BACKOFF_SEC = [5, 10, 20, 40, 60];
  let apiHost = 'api.telegram.org';
  try {
    apiHost = new URL(config.telegramApiRoot).host;
  } catch {}
  let selfTestRan = false;
  let lastErrorMsg = null;
  let stepLabel = 'starting…';
  let stepStartedAt = Date.now();
  let getMeSucceeded = false;

  const emitProgress = (stateOverride = null) => {
    const elapsedSec = Math.floor((Date.now() - stepStartedAt) / 1000);
    const stepText = `${stepLabel} ${elapsedSec}s`;
    if (stateOverride === 'running' || stateOverride === 'stopped') return;
    onStatus?.({
      state: stateOverride || 'starting',
      step: stepText,
      reason: lastErrorMsg || stepText,
      error: lastErrorMsg,
    });
  };

  const maybeRunAutoSelfTest = async () => {
    if (selfTestRan || aborted) return;
    selfTestRan = true;
    console.log('Running automatic network self-test...');
    const res = await runNetworkSelfTest({
      botToken: config.botToken,
      apiRoot: config.telegramApiRoot,
      proxyUrl,
    });
    for (const line of res.lines) console.log(line);
  };

  const withStepTimeout = (label, fn, timeoutMs = 20000) =>
    new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        reject(Object.assign(new Error(`${label} timed out after ${timeoutMs / 1000}s`), { code: 'ETIMEDOUT' }));
      }, timeoutMs);
      const hb = setInterval(() => {
        if (!done && !aborted) {
          console.log(`${label} still waiting…`);
        }
      }, 15000);
      Promise.resolve()
        .then(fn)
        .then(
          (val) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            clearInterval(hb);
            resolve(val);
          },
          (err) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            clearInterval(hb);
            reject(err);
          }
        );
    });

  const retryForeverOnNetwork = async (label, fn, { timeoutMs = 20000, stepText = null } = {}) => {
    let attempt = 0;
    let identicalInternal = 0;
    let lastInternalReason = '';
    while (!aborted) {
      attempt += 1;
      const t0 = Date.now();
      if (stepText) {
        stepLabel = stepText;
        stepStartedAt = Date.now();
        emitProgress('starting');
      }
      console.log(`${label}: starting (attempt ${attempt})...`);
      try {
        const res = await withStepTimeout(label, fn, timeoutMs);
        console.log(`${label}: ok (${Date.now() - t0}ms)`);
        return res;
      } catch (err) {
        const elapsedMs = Date.now() - t0;
        const { isNetwork, isInternal, reason } = classifyTelegramError(err, apiHost, config.botToken, elapsedMs);
        lastErrorMsg = reason;
        console.warn(`${label} attempt ${attempt} failed: ${reason} (${elapsedMs}ms)`);
        if (aborted) return null;
        if (isInternal) {
          identicalInternal = reason === lastInternalReason ? identicalInternal + 1 : 1;
          lastInternalReason = reason;
          if (identicalInternal >= 3) {
            throw Object.assign(new Error(reason), { isNetwork: false, isInternal: true, original: err });
          }
          await interruptibleSleep(2000);
          continue;
        }
        if (!isNetwork) {
          throw Object.assign(new Error(reason), { isNetwork, original: err });
        }
        const delaySec = BACKOFF_SEC[Math.min(attempt - 1, BACKOFF_SEC.length - 1)];
        emitProgress('waiting');
        await interruptibleSleep(delaySec * 1000);
      }
    }
    return null;
  };

  const waitForInternetMax20s = async () => {
    const t0 = Date.now();
    stepLabel = 'checking network…';
    stepStartedAt = t0;
    console.log('Step 3/10 Network reachability: probing api.telegram.org (max 20s)...');
    emitProgress('starting');
    const deadline = t0 + 20_000;
    while (!aborted && Date.now() < deadline) {
      const probe = await probeTelegramReachable(config.telegramApiRoot, proxyUrl);
      if (probe.ok) {
        console.log(`Step 3/10 Network reachability: ok (${Date.now() - t0}ms)`);
        return;
      }
      lastErrorMsg = probe.reason;
      emitProgress('waiting');
      await interruptibleSleep(5000);
    }
    if (!aborted) {
      console.log(`Step 3/10 Network reachability: timed out after ${Date.now() - t0}ms, proceeding to Telegram anyway`);
    }
  };

  console.log('HELLFIRE Control Center is starting...');
  const runConnectionLoop = async () => {
    const progressTicker = setInterval(() => {
      if (aborted || botRunning) {
        clearInterval(progressTicker);
        return;
      }
      emitProgress();
    }, 1000);

    const autoTestTimer = setTimeout(() => {
      if (!getMeSucceeded && !aborted) {
        void maybeRunAutoSelfTest();
      }
    }, 30_000);

    try {
      await waitForInternetMax20s();
      if (aborted) return;

      const tGetMe = Date.now();
      const me = await retryForeverOnNetwork(
        'Step 4/10 Telegram Bot API getMe',
        () => bot.api.getMe(),
        { timeoutMs: 20000, stepText: 'connecting to Telegram…' }
      );
      if (aborted) return;
      getMeSucceeded = true;
      lastErrorMsg = null;
      clearTimeout(autoTestTimer);
      console.log(`Telegram bot connected as @${me.username} (${Date.now() - tGetMe}ms)`);

      // Launch non-critical steps & everything else in parallel
      const tMedia = Date.now();
      console.log('Step 9/10 Media server: ready (' + (Date.now() - tMedia) + 'ms)');

      const tWatch = Date.now();
      taskManager.startAll();
      console.log(`Step 10/10 Watchdogs: started (${Date.now() - tWatch}ms)`);

      const tMtproto = Date.now();
      console.log('Step 8/10 MTProto: starting in background...');
      void mediaDownloadManager.initMtproto().then((client) => {
        if (client) {
          console.log(`Step 8/10 MTProto: connected (${mediaDownloadManager.mtprotoMode || 'TCP'}) (${Date.now() - tMtproto}ms)`);
        } else if (mediaDownloadManager.mtprotoLastError) {
          console.warn(`Step 8/10 MTProto: skipped (${mediaDownloadManager.mtprotoLastError})`);
        }
      });

      void retryForeverOnNetwork(
        'Step 5/10 setMyCommands',
        () =>
          bot.api.setMyCommands(
            registry
              .filter((c) => !c.adminOnly)
              .map(({ command, description }) => ({ command, description }))
          ),
        { timeoutMs: 20000 }
      ).catch((err) => {
        console.warn(`Step 5/10 setMyCommands skipped: ${err?.message || err}`);
      });

      await retryForeverOnNetwork(
        'deleteWebhook',
        () => bot.api.deleteWebhook({ drop_pending_updates: false }),
        { timeoutMs: 20000, stepText: 'starting polling…' }
      );
      if (aborted) return;

      let pollAttempt = 0;
      while (!aborted) {
        const tPoll = Date.now();
        console.log('Step 7/10 Start long polling: starting...');
        try {
          await bot.start({
            onStart: (botInfo) => {
              pollAttempt = 0;
              botRunning = true;
              lastErrorMsg = null;
              clearInterval(progressTicker);
              console.log(`Bot is online as @${botInfo.username} (${Date.now() - tPoll}ms)`);
              onStatus?.({
                state: 'running',
                username: botInfo.username,
                step: null,
                error: null,
                reason: null,
              });
              void retryForeverOnNetwork(
                'Step 6/10 Dashboard sync',
                () => bot.dashboardController.syncOnStartup(bot.api),
                { timeoutMs: 20000 }
              ).catch(() => {});
            },
          });
          if (aborted) break;
        } catch (err) {
          botRunning = false;
          if (aborted) break;
          const { isNetwork, reason } = classifyTelegramError(err, apiHost, config.botToken);
          lastErrorMsg = reason;
          if (!isNetwork) {
            console.error(`Telegram bot stopped: ${reason}`);
            onStatus?.({ state: 'error', error: reason, step: null, reason: null });
            return;
          }
          const delaySec = BACKOFF_SEC[Math.min(pollAttempt, BACKOFF_SEC.length - 1)];
          pollAttempt += 1;
          console.warn(`Step 7/10 Start long polling attempt ${pollAttempt} failed: ${reason}; retrying in ${delaySec}s`);
          emitProgress('waiting');
          await interruptibleSleep(delaySec * 1000);
        }
      }
    } finally {
      clearInterval(progressTicker);
      clearTimeout(autoTestTimer);
    }
  };

  void runConnectionLoop().catch((err) => {
    botRunning = false;
    const { reason } = classifyTelegramError(err, apiHost, config.botToken);
    console.error(`Startup failed: ${reason}`);
    onStatus?.({ state: 'error', error: reason, step: null, reason: null });
  });
}

const isSidecar = process.argv.includes('--sidecar');
const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

async function readStdinConfig() {
  if (!process.argv.includes('--stdin-config')) return null;
  return await new Promise((resolve) => {
    const chunks = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      process.stdin.removeListener('data', onData);
      process.stdin.removeListener('end', onEnd);
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(null);
      }
    };
    const onData = (chunk) => {
      chunks.push(chunk);
      const nl = chunk.indexOf(10); // '\n'
      if (nl !== -1) finish();
    };
    const onEnd = () => finish();
    process.stdin.on('data', onData);
    process.stdin.once('end', onEnd);
  });
}

if (isSidecar) {
  (async () => {
    const stdinCfg = await readStdinConfig().catch(() => null);
    const runtimeEnv = stdinCfg ? { ...process.env, ...stdinCfg } : process.env;
    if (runtimeEnv.HELLFIRE_DATA_DIR) process.env.HELLFIRE_DATA_DIR = runtimeEnv.HELLFIRE_DATA_DIR;

    const logBuffer = createLogBuffer([
      runtimeEnv.BOT_TOKEN,
      runtimeEnv.TELEGRAM_API_HASH,
      runtimeEnv.WIFI_PASSWORD,
    ]);
    const origLog = console.log.bind(console);
    const origErr = console.error.bind(console);
    const origWarn = console.warn.bind(console);
    console.log = (...a) => { origLog(...a); logBuffer.push('INFO', a.map(String).join(' ')); };
    console.error = (...a) => { origErr(...a); logBuffer.push('ERROR', a.map((x) => x instanceof Error ? x.message : String(x)).join(' ')); };
    console.warn = (...a) => { origWarn(...a); logBuffer.push('WARN', a.map(String).join(' ')); };

    const store = new Store();
    activeWifiManager = new WifiManager({
      portalUrl: runtimeEnv.WIFI_PORTAL_URL || 'https://192.168.28.1:8090',
      username: runtimeEnv.WIFI_USERNAME || '',
      password: runtimeEnv.WIFI_PASSWORD || '',
      ssid: runtimeEnv.WIFI_SSID || '',
      autoLogin: runtimeEnv.WIFI_AUTO_LOGIN !== 'false',
      store,
    });
    activeWifiManager.startLoop();

    let status = { state: 'stopped', username: null, error: null, pid: process.pid };
    const startedAt = Date.now();
    const currentBootAtMs = Date.now() - Math.floor(os.uptime() * 1000);
    const savedBoot = store.get('botActivityBoot', null);
    const isSameBoot =
      savedBoot &&
      Number.isFinite(savedBoot.bootAtMs) &&
      Math.abs(savedBoot.bootAtMs - currentBootAtMs) <= 120_000;

    let totalBotUptimeMs = isSameBoot ? Math.max(0, Number(savedBoot.totalUptimeMs) || 0) : 0;
    let totalBotDowntimeMs = isSameBoot
      ? Math.max(0, Number(savedBoot.totalDowntimeMs) || 0) + Math.max(0, Date.now() - (Number(savedBoot.lastSavedAt) || Date.now()))
      : Math.max(0, Date.now() - currentBootAtMs);

    let botActiveSince = null;
    let botDownSince = startedAt;
    let wantRunning = false;
    let manualStop = false;
    let restartCount = 0;
    let lastCrashReason = null;
    let autoRestartTimer = null;
    let waitingForWifiTimer = null;
    const BOT_RESTART_DELAYS_SEC = [2, 5, 10, 30, 60];

    const persistBootActivity = () => {
      const now = Date.now();
      const isUp = status.state === 'running';
      const curUpMs = isUp && botActiveSince ? Math.max(0, now - botActiveSince) : 0;
      const curDownMs = !isUp && botDownSince ? Math.max(0, now - botDownSince) : 0;
      store.set('botActivityBoot', {
        bootAtMs: currentBootAtMs,
        totalUptimeMs: totalBotUptimeMs + curUpMs,
        totalDowntimeMs: totalBotDowntimeMs + curDownMs,
        lastSavedAt: now,
      });
    };

    const bootSaveTimer = setInterval(persistBootActivity, 5000);
    bootSaveTimer.unref?.();

    const updateStatus = (next) => {
      const prevState = status.state;
      status = { ...status, ...next, pid: process.pid };
      const now = Date.now();
      if (prevState !== 'running' && status.state === 'running') {
        if (botDownSince) {
          totalBotDowntimeMs += Math.max(0, now - botDownSince);
          botDownSince = null;
        }
        botActiveSince = now;
      } else if (prevState === 'running' && status.state !== 'running') {
        if (botActiveSince) {
          totalBotUptimeMs += Math.max(0, now - botActiveSince);
          botActiveSince = null;
        }
        botDownSince = now;
      }
      persistBootActivity();
    };

    const scheduleBotRestart = (reason) => {
      if (manualStop || !wantRunning) return;
      if (autoRestartTimer) return;
      restartCount += 1;
      lastCrashReason = String(reason || 'Bot stopped unexpectedly');
      const delaySec = BOT_RESTART_DELAYS_SEC[Math.min(restartCount - 1, BOT_RESTART_DELAYS_SEC.length - 1)];
      console.warn(`Bot stopped (${lastCrashReason}); auto-restarting in ${delaySec}s (restart #${restartCount})`);
      updateStatus({ state: 'error', username: null, error: `${lastCrashReason} (restarting in ${delaySec}s)` });
      autoRestartTimer = setTimeout(() => {
        autoRestartTimer = null;
        if (!manualStop && wantRunning) {
          void doStart({ fromAutoRestart: true });
        }
      }, delaySec * 1000);
      autoRestartTimer.unref?.();
    };

    const doStart = async ({ fromAutoRestart = false } = {}) => {
      if (autoRestartTimer) {
        clearTimeout(autoRestartTimer);
        autoRestartTimer = null;
      }
      if (waitingForWifiTimer) {
        clearTimeout(waitingForWifiTimer);
        waitingForWifiTimer = null;
      }
      manualStop = false;
      wantRunning = true;

      const wifiSt = activeWifiManager?.getStatus();
      if (activeWifiManager && !(wifiSt?.wifiConnected && wifiSt?.internetReachable)) {
        updateStatus({ state: 'waiting', username: null, error: null, reason: 'Waiting for Wi-Fi' });
        waitingForWifiTimer = setTimeout(() => {
          waitingForWifiTimer = null;
          if (!manualStop && wantRunning) {
            void doStart({ fromAutoRestart: true });
          }
        }, 2000);
        waitingForWifiTimer.unref?.();
        return { ok: true, status };
      }

      try {
        updateStatus({ state: 'starting', username: null, error: null, reason: fromAutoRestart ? 'Auto-restarting…' : null });
        await start({
          env: runtimeEnv,
          onStatus: (st) => {
            updateStatus(st);
            if (st?.state === 'error' && wantRunning && !manualStop) {
              scheduleBotRestart(st.error || 'Unexpected error');
            }
          },
        });
        return { ok: true, status };
      } catch (err) {
        const { reason } = classifyTelegramError(err, '', runtimeEnv.BOT_TOKEN);
        console.error(reason);
        updateStatus({ state: 'error', username: null, error: reason, reason: null });
        if (wantRunning && !manualStop) {
          scheduleBotRestart(reason);
        }
        return { ok: false, error: status.error, status };
      }
    };

    const doStop = async () => {
      manualStop = true;
      wantRunning = false;
      if (autoRestartTimer) {
        clearTimeout(autoRestartTimer);
        autoRestartTimer = null;
      }
      if (waitingForWifiTimer) {
        clearTimeout(waitingForWifiTimer);
        waitingForWifiTimer = null;
      }
      await stop();
      updateStatus({ state: 'stopped', username: null, error: null, reason: null });
      return { ok: true, status };
    };

    const api = await startControlApi({
      token: runtimeEnv.HELLFIRE_CONTROL_TOKEN || undefined,
      initialAllTimeNetwork: {
        rxBytes: Number(runtimeEnv.ALL_TIME_RX_BYTES) || 0,
        txBytes: Number(runtimeEnv.ALL_TIME_TX_BYTES) || 0,
      },
      getStatus: () => {
        const now = Date.now();
        const isUp = status.state === 'running';
        const curUpMs = isUp && botActiveSince ? Math.max(0, now - botActiveSince) : 0;
        const curDownMs = !isUp && botDownSince ? Math.max(0, now - botDownSince) : 0;
        return {
          ...status,
          wantRunning,
          restartCount,
          lastCrashReason,
          uptimeSec: Math.floor((now - startedAt) / 1000),
          botUptimeSec: Math.floor(curUpMs / 1000),
          botDowntimeSec: Math.floor(curDownMs / 1000),
          botTotalUptimeSec: Math.floor((totalBotUptimeMs + curUpMs) / 1000),
          botTotalDowntimeSec: Math.floor((totalBotDowntimeMs + curDownMs) / 1000),
          wifi: activeWifiManager?.getStatus() || null,
          mediaSessions: activeMediaServer ? activeMediaServer.listSessions() : [],
        };
      },
      onStart: doStart,
      onStop: doStop,
      onRestart: async () => {
        await doStop();
        return doStart();
      },
      onRetry: async () => {
        triggerRetry();
        return { ok: true, status };
      },
      onWifiLogin: async () => {
        if (!activeWifiManager) return { ok: false, error: 'Wi-Fi manager unavailable' };
        return activeWifiManager.triggerNow();
      },
      onWifiToggleAuto: async () => {
        if (!activeWifiManager) return { ok: false, error: 'Wi-Fi manager unavailable' };
        const autoLogin = activeWifiManager.toggleAutoLogin();
        return { ok: true, autoLogin, wifi: activeWifiManager.getStatus() };
      },
      onWifiConfig: async (cfg) => {
        if (cfg.portalUrl !== undefined) runtimeEnv.WIFI_PORTAL_URL = String(cfg.portalUrl || '');
        if (cfg.ssid !== undefined) runtimeEnv.WIFI_SSID = String(cfg.ssid || '');
        if (cfg.username !== undefined) runtimeEnv.WIFI_USERNAME = String(cfg.username || '');
        if (cfg.password !== undefined) runtimeEnv.WIFI_PASSWORD = String(cfg.password || '');
        if (typeof cfg.autoLogin === 'boolean') runtimeEnv.WIFI_AUTO_LOGIN = cfg.autoLogin ? 'true' : 'false';
        if (activeWifiManager) {
          activeWifiManager.updateConfig(cfg);
          return { ok: true, wifi: activeWifiManager.getStatus() };
        }
        return { ok: true };
      },
      onMediaHost: async (folder) => {
        if (!activeMediaServer) return { ok: false, error: 'Media Server unavailable' };
        const session = await activeMediaServer.start({ folder, actor: 'desktop' });
        return { ok: true, session };
      },
      onMediaStop: async (sessionId) => {
        if (!activeMediaServer) return { ok: false, error: 'Media Server unavailable' };
        await activeMediaServer.stopSession(sessionId, { actor: 'desktop' });
        return { ok: true, mediaSessions: activeMediaServer.listSessions() };
      },
      onMediaStopAll: async () => {
        if (!activeMediaServer) return { ok: false, error: 'Media Server unavailable' };
        await activeMediaServer.stopAll({ actor: 'desktop' });
        return { ok: true, mediaSessions: [] };
      },
      onNetworkTest: async () => {
        const res = await runNetworkSelfTest({
          botToken: runtimeEnv.BOT_TOKEN || '',
          apiRoot: runtimeEnv.TELEGRAM_API_ROOT || 'https://api.telegram.org',
          proxyUrl: runtimeEnv.PROXY_URL || '',
        });
        for (const line of res.lines) console.log(line);
        return res;
      },
      logBuffer,
      store,
    });

    origLog(JSON.stringify({ type: 'control_api', port: api.port }));

    if (runtimeEnv.BOT_TOKEN && String(runtimeEnv.AUTO_START_BOT ?? 'true') !== 'false') {
      void doStart();
    }

    let exiting = false;
    const onExit = async () => {
      if (exiting) return;
      exiting = true;
      clearInterval(bootSaveTimer);
      persistBootActivity();
      await doStop();
      await api.close();
      process.exit(0);
    };
    process.once('SIGINT', onExit);
    process.once('SIGTERM', onExit);

    const parentPid = Number(runtimeEnv.HELLFIRE_PARENT_PID);
    if (Number.isInteger(parentPid) && parentPid > 0) {
      process.stdin.resume();
      process.stdin.once('end', () => void onExit());
      process.stdin.once('close', () => void onExit());
      const parentWatch = setInterval(() => {
        try {
          process.kill(parentPid, 0);
        } catch {
          clearInterval(parentWatch);
          void onExit();
        }
      }, 2000);
      parentWatch.unref?.();
    }
  })().catch((err) => {
    console.error('Sidecar fatal:', err?.message || err);
    process.exit(1);
  });
} else if (isDirectRun) {
  const onSig = () => {
    void stop().finally(() => process.exit(0));
  };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);

  start().catch((err) => {
    console.error('Failed to start bot:', err.message);
    process.exit(1);
  });
}
