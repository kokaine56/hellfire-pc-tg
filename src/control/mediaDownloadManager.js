import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import bigInt from 'big-integer';
import { InlineKeyboard } from 'grammy';
import { TelegramClient, Api, utils as tgUtils } from 'telegram';
import { NewMessage } from 'telegram/events/index.js';
import { Logger, LogLevel } from 'telegram/extensions/Logger.js';
import { StringSession } from 'telegram/sessions/index.js';
import { formatDuration } from '../telemetry/serverMetrics.js';
import { getDataFilePath, getDefaultMediaInboxDir, getLogFilePath, rotateLogAndAppend } from '../paths.js';
import { bold, clampMessage, code, escapeHtml, formatIST, panelHeader, progressBar } from '../ui/format.js';
import { formatBytes } from './fileManager.js';

const getSessionFilePath = () => getDataFilePath('telegram-session.txt');

const CHUNK_SIZE = 512 * 1024;
const WRITE_BUFFER_TARGET = 4 * 1024 * 1024; // 4 MB coalescing buffer
const MAX_PENDING_WRITE_BYTES = 24 * 1024 * 1024; // Cap unwritten RAM well below a few dozen MB
const DISK_MARGIN_BYTES = 1024 * 1024 * 1024; // 1 GB safety margin
const STALL_TIMEOUT_MS = 60_000;
const STATUS_EDIT_INTERVAL_MS = 4000;
const PROGRESS_THROTTLE_MS = 1000;
const EMA_ALPHA = 0.25;
const TCP_PROBE_INTERVAL_MS = 5 * 60 * 1000;
const TUNE_WINDOW_MS = 10_000;
const MIN_WORKERS = 2;
const DEFAULT_WORKERS = 8;
const MAX_WORKERS = 16;
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 120_000];
const MAX_RETRIES = RETRY_DELAYS_MS.length;
const RECENT_MSG_CACHE_MAX = 200;
const RECENT_MSG_TTL_MS = 30 * 60 * 1000;
const MTPROTO_ATTEMPT_TIMEOUT_MS = 30_000;
const MTPROTO_HEALTH_INTERVAL_MS = 60_000;
const MTPROTO_RETRY_DELAYS_MS = [5_000, 10_000, 20_000, 40_000, 60_000];

const VIDEO_EXTS = new Set(['.mkv', '.mp4', '.webm', '.avi', '.mov', '.m4v', '.ts']);
const AUDIO_EXTS = new Set(['.mp3', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.wav']);
const VIDEO_MIMES = new Set([
  'video/mp4',
  'video/x-matroska',
  'video/webm',
  'video/quicktime',
  'video/x-msvideo',
  'video/mpeg',
]);
const AUDIO_MIMES = new Set([
  'audio/mpeg',
  'audio/mp4',
  'audio/flac',
  'audio/aac',
  'audio/ogg',
  'audio/opus',
  'audio/wav',
  'audio/x-matroska',
]);

const RELEASE_TAG_RE =
  /\b(?:2160p|4K|1080p|720p|480p|360p|x264|x265|HEVC|H\.?264|H\.?265|AV1|10bit|8bit|WEB-?DL|WEBRip|BluRay|BDRip|HDR|HDR10|DV|AAC|EAC3|AC3|DTS|FLAC|Dual[\s._-]*Audio|Multi[\s._-]*Audio|Hindi|English|Tamil|Telugu|Japanese|Esubs?|ESub|YIFY|RARBG|PSA|TGx|SubsPlease|Erai[\s._-]*raws|EMBER|Judas|REPACK|PROPER|EXTENDED|UNCUT|1TamilMV|Vegamovies|KatMovieHD|MKVCinemas|MoviesMod)\b/i;

function writeDownloadLog(message) {
  rotateLogAndAppend(getLogFilePath('media-download.log'), message);
}

export function sanitizeFolderSlug(raw) {
  const cleaned = String(raw ?? '')
    .replace(/[\\/:*?"<>|\0]/g, ' ')
    .replace(/\.\.+/g, ' ')
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 80) || 'Inbox Videos';
}

function normalizeTitleKey(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function extractTitleAndMeta(rawSource) {
  const withoutExt = String(rawSource || '').replace(/\.[^.]+$/, '');
  const spaced = withoutExt
    .replace(/[\[\(][^\]\)]*[\]\)]/g, ' ')
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Check season/episode markers: S01E01, Season 1, 1x05
  let seasonNum = null;
  let cutIndex = spaced.length;

  const sxxeyy = spaced.match(/\bS(\d{1,2})\s*E\d{1,3}\b/i);
  const seasonWord = spaced.match(/\bSeason\s*(\d{1,2})\b/i);
  const nxm = spaced.match(/\b(\d{1,2})x\d{1,3}\b/i);

  for (const m of [sxxeyy, seasonWord, nxm]) {
    if (m && typeof m.index === 'number') {
      if (seasonNum === null) seasonNum = Number(m[1]);
      if (m.index < cutIndex) cutIndex = m.index;
    }
  }

  // Check year (1900-2099)
  let year = null;
  const yearMatch = spaced.match(/\b(19\d{2}|20\d{2})\b/);
  if (yearMatch && typeof yearMatch.index === 'number') {
    year = yearMatch[1];
    if (yearMatch.index > 0 && yearMatch.index < cutIndex) {
      cutIndex = yearMatch.index;
    }
  }

  // Check release tags
  const tagMatch = spaced.match(RELEASE_TAG_RE);
  if (tagMatch && typeof tagMatch.index === 'number' && tagMatch.index > 0 && tagMatch.index < cutIndex) {
    cutIndex = tagMatch.index;
  }

  const rawTitle = spaced.slice(0, cutIndex).trim() || spaced;
  const title = sanitizeFolderSlug(rawTitle);
  return { title, seasonNum, year };
}

export function extractSeriesFolderName(caption, filename) {
  const source = (caption && String(caption).trim()) || String(filename || '');
  return extractTitleAndMeta(source).title;
}

function findMatchingSubdir(parentDir, targetName) {
  if (!fs.existsSync(parentDir)) return null;
  const targetKey = normalizeTitleKey(targetName);
  try {
    for (const entry of fs.readdirSync(parentDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (normalizeTitleKey(entry.name) === targetKey) {
        return entry.name;
      }
    }
  } catch {
    // Ignore readdir error
  }
  return null;
}

function sanitizeFileName(rawName, fallbackExt = '.mp4') {
  const base = path
    .basename(String(rawName || ''))
    .replace(/[\\/:*?"<>|\0]/g, '_')
    .trim();
  if (!base) return `video-${Date.now()}${fallbackExt}`;
  const ext = path.extname(base).toLowerCase();
  if (!ext || (!VIDEO_EXTS.has(ext) && !AUDIO_EXTS.has(ext))) {
    return `${base}${fallbackExt}`;
  }
  return base;
}

function hashText(str) {
  return crypto.createHash('sha1').update(String(str)).digest('hex').slice(0, 12);
}

function formatMbPair(downloaded, total) {
  const dlMb = ((Number(downloaded) || 0) / (1024 * 1024)).toFixed(1);
  const totMb = ((Number(total) || 0) / (1024 * 1024)).toFixed(1);
  return `${dlMb} MB / ${totMb} MB`;
}

function formatEta(seconds) {
  const s = Math.max(0, Math.ceil(Number(seconds) || 0));
  if (s <= 0) return 'calculating…';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `~${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `~${m}m ${String(rem).padStart(2, '0')}s`;
  return `~${rem}s`;
}

function getFolderMediaStats(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return { count: 0, totalBytes: 0 };
  let count = 0;
  let totalBytes = 0;
  const walk = (dir) => {
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.isFile() || entry.name.toLowerCase().endsWith('.part')) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!VIDEO_EXTS.has(ext) && !AUDIO_EXTS.has(ext)) continue;
        try {
          totalBytes += fs.statSync(full).size;
          count += 1;
        } catch {
          // Ignore stat race
        }
      }
    } catch {
      // Ignore read error
    }
  };
  walk(dirPath);
  return { count, totalBytes };
}

function getFreeDiskBytes(dirPath) {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    const stats = fs.statfsSync(dirPath);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

function parseFloodWaitSeconds(err) {
  if (!err) return 0;
  if (typeof err.seconds === 'number' && err.seconds > 0) return err.seconds;
  const msg = String(err.message || err.errorMessage || '');
  const m = msg.match(/FLOOD_WAIT[_\s]*(\d+)/i);
  return m ? Number(m[1]) || 0 : 0;
}

function isConnectionError(err) {
  const msg = String(err?.message || '').toLowerCase();
  return (
    msg.includes('not connected') ||
    msg.includes('connection') ||
    msg.includes('disconnected') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('epipe')
  );
}

function shortErrorReason(err) {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown error');
  return raw.replace(/\s+/g, ' ').trim().slice(0, 100);
}

function parseApiId(raw) {
  const cleaned = String(raw ?? '').trim().replace(/^['"]|['"]$/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseApiHash(raw) {
  const cleaned = String(raw ?? '').trim().replace(/^['"]|['"]$/g, '');
  return cleaned.length > 0 ? cleaned : null;
}

function withTimeout(promise, ms, label = 'Timed out') {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label)), ms);
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function isSessionInvalidError(err) {
  const msg = String(err?.message || err?.errorMessage || '').toUpperCase();
  return (
    msg.includes('AUTH_KEY_UNREGISTERED') ||
    msg.includes('AUTH_KEY_INVALID') ||
    msg.includes('SESSION_REVOKED')
  );
}

function mapMtprotoError(err) {
  const msg = String(err?.message || err?.errorMessage || '');
  const upper = msg.toUpperCase();
  const floodSec = parseFloodWaitSeconds(err);
  if (floodSec > 0) {
    return `Telegram asked to wait ${floodSec} seconds`;
  }
  if (upper.includes('API_ID_INVALID') || upper.includes('API_HASH_INVALID')) {
    return 'TELEGRAM_API_ID/HASH are wrong';
  }
  if (
    upper.includes('ETIMEDOUT') ||
    upper.includes('ECONNREFUSED') ||
    upper.includes('ENETUNREACH') ||
    upper.includes('EHOSTUNREACH') ||
    upper.includes('CONNECTION CLOSED') ||
    upper.includes('TIMED OUT') ||
    upper.includes('TIMEOUT') ||
    upper.includes('NOT CONNECTED')
  ) {
    return "Network is blocking Telegram's servers";
  }
  return 'Unexpected error';
}

function testTcpReach(host, port, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (ok, errMsg = null) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch {}
      resolve({ ok, ms: Date.now() - start, error: errMsg });
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false, 'Timed out'));
    socket.once('error', (err) => finish(false, err?.code || err?.message || 'Error'));
  });
}

class NonRetriableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NonRetriableError';
    this.nonRetriable = true;
  }
}

/**
 * Reliable Telegram Media Download Queue & Library Manager.
 * grammY handles incoming messages instantly; MTProto (GramJS) downloads files of any size.
 */
export class MediaDownloadManager {
  constructor({
    botToken,
    adminIds = [],
    mediaServer,
    store = null,
    fileManager = null,
    taskManager = null,
    mediaInboxDir = getDefaultMediaInboxDir(),
    telegramApiRoot = 'https://api.telegram.org',
    telegramApiId = null,
    telegramApiHash = null,
    maxConcurrentDownloads = 2,
  }) {
    this.botToken = botToken;
    this.adminIds = adminIds.map((id) => Number(id)).filter(Number.isFinite);
    this.mediaServer = mediaServer;
    this.store = store;
    this.fileManager = fileManager;
    this.taskManager = taskManager;
    this.defaultInboxDir = path.resolve(mediaInboxDir);
    this.telegramApiRoot = telegramApiRoot.replace(/\/+$/, '');
    this.telegramApiId = parseApiId(telegramApiId);
    this.telegramApiHash = parseApiHash(telegramApiHash);
    this.maxConcurrentDownloads = Math.min(2, Math.max(1, Number(maxConcurrentDownloads) || 2));

    this.api = null;
    this.mtprotoClient = null;
    this.mtprotoPromise = null;
    this.mtprotoHandlerAttached = false;
    this.mtprotoMode = 'TCP';
    this.mtprotoLastError = null;
    this.mtprotoLastConnectedAt = 0;
    this.mtprotoRetryAttempt = 0;
    this.mtprotoNextRetryAt = 0;
    this.mtprotoHealthTimer = null;
    this.lastTcpProbeAt = Date.now();

    const savedWorkers = Number(this.store?.get('mtprotoBestWorkers', DEFAULT_WORKERS));
    this.currentWorkers =
      Number.isInteger(savedWorkers) && savedWorkers >= MIN_WORKERS && savedWorkers <= MAX_WORKERS
        ? savedWorkers
        : DEFAULT_WORKERS;

    this.activeSeriesByChat = new Map();
    this.activeDownloads = new Map(); // itemKey -> { batchId, itemId, controller, partPath }
    this.recentMessages = new Map(); // `${chatId}:${messageId}` -> { msg, cachedAt }
    this.recentDedupe = new Set();

    this.#recoverInterruptedJobs();
    this.#startMtprotoHealthLoop();
  }

  setBotApi(api) {
    this.api = api;
  }

  hasMtprotoCredentials() {
    return Boolean(this.telegramApiId && this.telegramApiHash);
  }

  getMtprotoStatusText() {
    if (!this.hasMtprotoCredentials()) return 'not configured';
    if (this.mtprotoClient?.connected) {
      return this.mtprotoMode === 'WebSocket' ? 'connected (WebSocket)' : 'connected (TCP)';
    }
    if (this.mtprotoPromise) return 'connecting…';
    if (this.mtprotoLastError) return `failed (${this.mtprotoLastError})`;
    return 'disconnected';
  }

  #getConnectionCardNote() {
    if (!this.hasMtprotoCredentials()) {
      return 'Large files need TELEGRAM_API_ID and TELEGRAM_API_HASH in .env (free from my.telegram.org)';
    }
    if (this.mtprotoPromise) return 'Connecting to Telegram…';
    if (this.mtprotoClient?.connected) {
      return this.mtprotoMode === 'WebSocket' ? 'Using WebSocket mode' : null;
    }
    if (this.mtprotoLastError) {
      const waitSec = this.mtprotoNextRetryAt > Date.now()
        ? Math.max(1, Math.ceil((this.mtprotoNextRetryAt - Date.now()) / 1000))
        : 30;
      return `Telegram connection failed: ${this.mtprotoLastError} · retrying in ${waitSec}s`;
    }
    return 'Connecting to Telegram…';
  }

  #startMtprotoHealthLoop() {
    if (!this.hasMtprotoCredentials() || this.mtprotoHealthTimer) return;
    this.mtprotoHealthTimer = setInterval(() => {
      void this.#checkMtprotoHealth();
    }, MTPROTO_HEALTH_INTERVAL_MS);
    this.mtprotoHealthTimer.unref?.();
  }

  async #disposeClient(client) {
    if (!client) return;
    try {
      await client.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    try {
      await client.destroy();
    } catch {
      // Ignore destroy errors
    }
  }

  async #checkMtprotoHealth() {
    if (!this.hasMtprotoCredentials()) return;
    if (this.mtprotoPromise) return;
    if (this.mtprotoClient?.connected) {
      // If running in WebSocket mode, retry TCP every 5 minutes when no download is active
      if (
        this.mtprotoMode === 'WebSocket' &&
        this.activeDownloads.size === 0 &&
        Date.now() - this.lastTcpProbeAt >= TCP_PROBE_INTERVAL_MS
      ) {
        this.lastTcpProbeAt = Date.now();
        await this.initMtproto({ forceReconnect: true });
        return;
      }

      try {
        await withTimeout(this.mtprotoClient.getMe(), 10_000, 'getMe timeout');
        this.mtprotoLastConnectedAt = Date.now();
        this.mtprotoLastError = null;
        return;
      } catch (err) {
        console.log('MTProto disconnected, reconnecting…');
        writeDownloadLog(`MTProto health check failed: ${err?.stack || err?.message || err}`);
        this.mtprotoLastError = mapMtprotoError(err);
      }
    } else if (this.mtprotoClient && !this.mtprotoClient.connected) {
      console.log('MTProto disconnected, reconnecting…');
      writeDownloadLog('MTProto disconnected, reconnecting…');
    }
    if (!this.mtprotoPromise && Date.now() >= this.mtprotoNextRetryAt) {
      await this.initMtproto({ forceReconnect: true });
    }
  }

  async #connectOnce(useWss, allowSessionReset = true) {
    let savedSession = '';
    try {
      if (fs.existsSync(getSessionFilePath())) {
        savedSession = fs.readFileSync(getSessionFilePath(), 'utf8').trim();
      }
    } catch {
      savedSession = '';
    }

    const client = new TelegramClient(
      new StringSession(savedSession),
      Number(this.telegramApiId),
      String(this.telegramApiHash),
      {
        connectionRetries: useWss ? 10 : 2,
        retryDelay: 2000,
        autoReconnect: false,
        useWSS: Boolean(useWss),
        baseLogger: new Logger(LogLevel.ERROR),
      }
    );
    try {
      client.setLogLevel('error');
    } catch {}
    client._errorHandler = (err) => {
      writeDownloadLog(`MTProto client error: ${err?.stack || err?.message || err}`);
    };

    const attemptTimeoutMs = useWss ? MTPROTO_ATTEMPT_TIMEOUT_MS : 8_000;
    try {
      await withTimeout(
        (async () => {
          await client.start({ botAuthToken: this.botToken });
          await client.getMe();
        })(),
        attemptTimeoutMs,
        'Connection timed out'
      );

      const nextSession = client.session.save();
      if (nextSession && nextSession !== savedSession) {
        fs.mkdirSync(path.dirname(getSessionFilePath()), { recursive: true });
        fs.writeFileSync(getSessionFilePath(), nextSession, 'utf8');
      }
      return client;
    } catch (err) {
      await this.#disposeClient(client);
      if (allowSessionReset && isSessionInvalidError(err)) {
        try {
          if (fs.existsSync(getSessionFilePath())) fs.unlinkSync(getSessionFilePath());
        } catch {}
        writeDownloadLog('Deleted invalid MTProto session and retrying login once.');
        return this.#connectOnce(useWss, false);
      }
      throw err;
    }
  }

  async initMtproto({ forceReconnect = false } = {}) {
    if (!this.hasMtprotoCredentials()) {
      this.mtprotoLastError = 'TELEGRAM_API_ID/HASH are missing or invalid';
      return null;
    }
    if (!forceReconnect && this.mtprotoClient?.connected) {
      return this.mtprotoClient;
    }
    if (this.mtprotoPromise) return this.mtprotoPromise;

    this.mtprotoPromise = (async () => {
      try {
        if (forceReconnect && this.mtprotoClient) {
          console.log('MTProto disconnected, reconnecting…');
        }
        if (this.mtprotoClient && (forceReconnect || !this.mtprotoClient.connected)) {
          const old = this.mtprotoClient;
          this.mtprotoClient = null;
          this.mtprotoHandlerAttached = false;
          await this.#disposeClient(old);
        }

        // Always prefer normal TCP first (8s); fall back to WebSocket (port 443) when TCP fails
        const modes = [false, true];
        let lastErr = null;
        for (const useWss of modes) {
          try {
            const client = await this.#connectOnce(useWss, true);
            this.mtprotoClient = client;
            this.mtprotoMode = useWss ? 'WebSocket' : 'TCP';
            if (forceReconnect) {
              console.log(`MTProto reconnected (${this.mtprotoMode})`);
              writeDownloadLog(`MTProto reconnected (${this.mtprotoMode})`);
            }
            if (useWss) this.lastTcpProbeAt = Date.now();
            this.mtprotoLastConnectedAt = Date.now();
            this.mtprotoLastError = null;
            this.mtprotoRetryAttempt = 0;
            this.mtprotoNextRetryAt = 0;

            if (!this.mtprotoHandlerAttached) {
              client.addEventHandler((event) => {
                this.#cacheMtprotoMessage(event);
              }, new NewMessage({}));
              this.mtprotoHandlerAttached = true;
            }

            // Clear stale waiting state and start queued downloads immediately
            const queue = this.#getQueue();
            let changed = false;
            for (const b of queue) {
              for (const i of b.items || []) {
                if (i.status === 'queued' && i.waitingReason === 'Waiting for connection') {
                  i.waitingReason = null;
                  i.retryAt = 0;
                  changed = true;
                }
              }
            }
            if (changed) this.#saveQueue(queue);
            void this.#drainQueue();
            return client;
          } catch (err) {
            lastErr = err;
            writeDownloadLog(`MTProto ${useWss ? 'WebSocket' : 'TCP'} attempt failed: ${err?.stack || err?.message || err}`);
          }
        }

        this.mtprotoLastError = mapMtprotoError(lastErr);
        const delayMs =
          MTPROTO_RETRY_DELAYS_MS[Math.min(this.mtprotoRetryAttempt, MTPROTO_RETRY_DELAYS_MS.length - 1)];
        this.mtprotoRetryAttempt += 1;
        this.mtprotoNextRetryAt = Date.now() + delayMs;
        this.mtprotoClient = null;
        this.mtprotoHandlerAttached = false;
        return null;
      } finally {
        this.mtprotoPromise = null;
      }
    })();

    return this.mtprotoPromise;
  }

  #cacheMtprotoMessage(event) {
    try {
      const msg = event?.message;
      if (!msg || !msg.media) return;
      const chatId = Number(msg.senderId?.toString?.() ?? msg.chatId?.toString?.() ?? 0);
      const messageId = Number(msg.id || 0);
      if (!chatId || !messageId) return;

      const key = `${chatId}:${messageId}`;
      this.recentMessages.delete(key);
      this.recentMessages.set(key, { msg, cachedAt: Date.now() });

      if (this.recentMessages.size > RECENT_MSG_CACHE_MAX) {
        const oldestKey = this.recentMessages.keys().next().value;
        this.recentMessages.delete(oldestKey);
      }
    } catch {
      // Ignore cache error
    }
  }

  #getCachedMtprotoMessage(chatId, messageId) {
    const key = `${chatId}:${messageId}`;
    const entry = this.recentMessages.get(key);
    if (!entry) return null;
    if (Date.now() - entry.cachedAt > RECENT_MSG_TTL_MS) {
      this.recentMessages.delete(key);
      return null;
    }
    return entry.msg;
  }

  async disconnect() {
    if (this.mtprotoHealthTimer) {
      clearInterval(this.mtprotoHealthTimer);
      this.mtprotoHealthTimer = null;
    }
    if (this.mtprotoClient) {
      const old = this.mtprotoClient;
      this.mtprotoClient = null;
      this.mtprotoHandlerAttached = false;
      await this.#disposeClient(old);
    }
  }

  isLocalApiRoot() {
    return !this.telegramApiRoot.startsWith('https://api.telegram.org');
  }

  getInboxDir() {
    const saved = this.store?.get('mediaInboxDir');
    return saved ? path.resolve(saved) : this.defaultInboxDir;
  }

  setInboxDir(rawPath) {
    const trimmed = String(rawPath ?? '').trim();
    if (!trimmed) return this.getInboxDir();
    const resolved = path.resolve(trimmed);
    fs.mkdirSync(resolved, { recursive: true });
    this.store?.set('mediaInboxDir', resolved);
    return resolved;
  }

  setSeriesFolder(chatId, rawName) {
    const key = String(chatId);
    const trimmed = String(rawName ?? '').trim();
    if (!trimmed || /^(clear|auto|reset)$/i.test(trimmed)) {
      this.activeSeriesByChat.delete(key);
      return null;
    }
    const slug = sanitizeFolderSlug(trimmed);
    this.activeSeriesByChat.set(key, slug);
    return slug;
  }

  getSeriesFolder(chatId) {
    return this.activeSeriesByChat.get(String(chatId)) || null;
  }

  resolveMediaDestination(caption, fileName, chatId = null) {
    const inboxBase = this.getInboxDir();
    fs.mkdirSync(inboxBase, { recursive: true });

    const customSeries = chatId !== null ? this.activeSeriesByChat.get(String(chatId)) : null;
    const metaFromFile = extractTitleAndMeta(fileName);
    const metaFromCaption = caption ? extractTitleAndMeta(caption) : { title: '', seasonNum: null, year: null };

    const seasonNum = metaFromFile.seasonNum ?? metaFromCaption.seasonNum;
    const year = metaFromFile.year ?? metaFromCaption.year;
    const baseTitle = customSeries || metaFromFile.title || metaFromCaption.title || 'Inbox Videos';

    if (seasonNum !== null) {
      const existingSeries = findMatchingSubdir(inboxBase, baseTitle);
      const seriesName = existingSeries || baseTitle;
      const seriesRootPath = path.join(inboxBase, seriesName);
      fs.mkdirSync(seriesRootPath, { recursive: true });

      const seasonLabel = `Season ${seasonNum}`;
      const existingSeason = findMatchingSubdir(seriesRootPath, seasonLabel);
      const seasonDirName = existingSeason || seasonLabel;
      const folderPath = path.join(seriesRootPath, seasonDirName);
      fs.mkdirSync(folderPath, { recursive: true });

      return {
        kind: 'series',
        seriesName,
        folderPath,
        streamRootPath: seriesRootPath,
      };
    }

    // Movie (no season/episode marker)
    const moviesRoot = path.join(inboxBase, 'Movies');
    fs.mkdirSync(moviesRoot, { recursive: true });
    const movieTitle = year ? `${baseTitle} (${year})` : baseTitle;
    const existingMovie =
      findMatchingSubdir(moviesRoot, movieTitle) || findMatchingSubdir(moviesRoot, baseTitle);
    const finalMovieDir = existingMovie || movieTitle;
    const folderPath = path.join(moviesRoot, finalMovieDir);
    fs.mkdirSync(folderPath, { recursive: true });

    return {
      kind: 'movie',
      seriesName: finalMovieDir,
      folderPath,
      streamRootPath: folderPath,
    };
  }

  #getQueue() {
    const list = this.store?.get('mediaQueue', []);
    return Array.isArray(list) ? list : [];
  }

  #saveQueue(queue) {
    const active = queue.filter((b) => ['queued', 'downloading', 'paused'].includes(b.status));
    const finished = queue.filter((b) => !['queued', 'downloading', 'paused'].includes(b.status));
    const trimmed = [...active, ...finished.slice(0, Math.max(0, 25 - active.length))];
    this.store?.set('mediaQueue', trimmed);
  }

  #recoverInterruptedJobs() {
    const queue = this.#getQueue();
    let changed = false;
    for (const batch of queue) {
      if (batch.status === 'downloading') {
        batch.status = 'queued';
        changed = true;
      }
      for (const item of batch.items || []) {
        if (item.status === 'downloading') {
          item.status = 'queued';
          item.retryAt = 0;
          item.waitingReason = null;
          const partPath = path.join(batch.folderPath, `${item.fileName}.part`);
          try {
            item.bytesDownloaded = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
          } catch {
            item.bytesDownloaded = 0;
          }
          changed = true;
        }
      }
    }
    if (changed) this.#saveQueue(queue);
  }

  #extractGrammyMediaInfo(msg) {
    if (!msg) return null;
    if (msg.video) {
      return {
        fileId: msg.video.file_id,
        fileUniqueId: msg.video.file_unique_id || msg.video.file_id,
        messageId: msg.message_id,
        fileSize: msg.video.file_size || 0,
        fileName: sanitizeFileName(msg.video.file_name || `video_${msg.message_id}.mp4`, '.mp4'),
        caption: msg.caption || '',
      };
    }
    if (msg.document) {
      const name = msg.document.file_name || '';
      const ext = path.extname(name).toLowerCase();
      const mime = String(msg.document.mime_type || '').toLowerCase();
      if (
        !VIDEO_EXTS.has(ext) &&
        !AUDIO_EXTS.has(ext) &&
        !VIDEO_MIMES.has(mime) &&
        !mime.startsWith('video/') &&
        !AUDIO_MIMES.has(mime) &&
        !mime.startsWith('audio/')
      ) {
        return null;
      }
      const fallbackExt = AUDIO_EXTS.has(ext) || mime.startsWith('audio/') ? '.mp3' : '.mkv';
      return {
        fileId: msg.document.file_id,
        fileUniqueId: msg.document.file_unique_id || msg.document.file_id,
        messageId: msg.message_id,
        fileSize: msg.document.file_size || 0,
        fileName: sanitizeFileName(name || `video_${msg.message_id}${fallbackExt}`, fallbackExt),
        caption: msg.caption || '',
      };
    }
    return null;
  }

  /**
   * Primary grammY entry point for incoming videos & documents.
   * Responds instantly (<1s) with the queue card; never ignores files silently.
   */
  async handleIncomingMedia(ctx) {
    this.setBotApi(ctx.api);

    const userId = Number(ctx.from?.id || 0);
    if (!userId || !this.adminIds.includes(userId)) {
      await ctx.reply('⛔ Unauthorized: Media Inbox is restricted to configured admins.', {
        parse_mode: 'HTML',
      });
      return true;
    }

    const media = this.#extractGrammyMediaInfo(ctx.message);
    if (!media) {
      await ctx.reply(
        '⚠️ Unsupported file type. Send a video or audio file (mkv, mp4, avi, mov, webm).',
        { parse_mode: 'HTML' }
      );
      return true;
    }

    const missingMtproto = !this.hasMtprotoCredentials();
    await this.#enqueueMedia({
      chatId: ctx.chat.id,
      media,
      missingMtproto,
    });
    return true;
  }

  async #enqueueMedia({ chatId, media, missingMtproto }) {
    const dedupeKey = `${chatId}:${media.messageId}:${media.fileUniqueId}`;
    if (this.recentDedupe.has(dedupeKey)) return;

    const dest = this.resolveMediaDestination(media.caption, media.fileName, chatId);

    const queue = this.#getQueue();
    const alreadyInQueue = queue.some((b) =>
      b.items?.some(
        (i) =>
          String(b.chatId) === String(chatId) &&
          i.messageId === media.messageId &&
          i.fileUniqueId === media.fileUniqueId &&
          ['queued', 'downloading', 'paused'].includes(i.status)
      )
    );
    if (alreadyInQueue) return;

    this.recentDedupe.add(dedupeKey);
    if (this.recentDedupe.size > 500) {
      const first = this.recentDedupe.values().next().value;
      this.recentDedupe.delete(first);
    }

    let batch = queue.find(
      (b) =>
        String(b.chatId) === String(chatId) &&
        (b.streamRootPath || b.folderPath) === dest.streamRootPath &&
        ['queued', 'downloading', 'paused'].includes(b.status)
    );

    if (!batch) {
      batch = {
        batchId: crypto.randomBytes(4).toString('hex'),
        seriesName: dest.seriesName,
        folderPath: dest.folderPath,
        streamRootPath: dest.streamRootPath,
        chatId,
        statusMessageId: null,
        items: [],
        startedAt: Date.now(),
        bytesPerSec: 0,
        status: missingMtproto ? 'partial_error' : 'queued',
        lastTextHash: null,
        lastEditAt: 0,
        retryAfterUntil: 0,
      };
      queue.unshift(batch);
    }

    const mtprotoDisconnected = !missingMtproto && !this.mtprotoClient?.connected;
    batch.items.push({
      itemId: crypto.randomBytes(4).toString('hex'),
      fileId: media.fileId || null,
      fileUniqueId: media.fileUniqueId,
      messageId: media.messageId,
      fileName: media.fileName,
      fileSize: media.fileSize,
      folderPath: dest.folderPath,
      bytesDownloaded: 0,
      status: missingMtproto ? 'failed' : 'queued',
      attempts: 0,
      retryAt: 0,
      waitingReason: mtprotoDisconnected ? 'Waiting for connection' : null,
      alreadySaved: false,
      error: missingMtproto
        ? 'Large files need TELEGRAM_API_ID and TELEGRAM_API_HASH in .env (free from my.telegram.org)'
        : null,
    });

    if (missingMtproto && batch.items.every((i) => i.status === 'failed')) {
      batch.status = 'partial_error';
      batch.completedAt = Date.now();
    }

    this.#saveQueue(queue);
    await this.#syncBatchStatusCard(batch, { force: true });

    if (!missingMtproto) {
      if (this.mtprotoClient?.connected) {
        void this.#drainQueue();
      } else {
        void this.initMtproto();
      }
    }
  }

  async #drainQueue() {
    return this.processQueueTick();
  }

  /**
   * Background worker tick invoked by TaskManager (`media_download_worker`, every 3000ms).
   */
  async processQueueTick() {
    try {
      // Auto-retry MTProto connection according to backoff schedule
      if (
        this.hasMtprotoCredentials() &&
        !this.mtprotoClient?.connected &&
        !this.mtprotoPromise &&
        Date.now() >= this.mtprotoNextRetryAt
      ) {
        void this.initMtproto({ forceReconnect: true });
      }

      const queue = this.#getQueue();
      const activeBatches = queue.filter((b) => b.status === 'queued' || b.status === 'downloading');
      if (activeBatches.length === 0) {
        return { status: 'ok', summary: 'Queue idle' };
      }

      const now = Date.now();
      for (const batch of activeBatches) {
        const hasWaiting = batch.items.some((i) => i.status === 'queued' && (i.retryAt > now || i.waitingReason));
        if (hasWaiting) {
          await this.#syncBatchStatusCard(batch, { force: false });
        }
      }

      if (this.activeDownloads.size >= this.maxConcurrentDownloads) {
        return { status: 'ok', summary: `${this.activeDownloads.size} download(s) active` };
      }

      for (const batch of activeBatches) {
        const pending = batch.items.some((i) => i.status === 'queued' || i.status === 'downloading');
        if (!pending) {
          await this.#finalizeBatch(queue, batch);
          return { status: 'ok', summary: `Batch "${batch.seriesName}" finished` };
        }
      }

      for (const batch of activeBatches) {
        if (this.activeDownloads.size >= this.maxConcurrentDownloads) break;
        const nextItem = batch.items.find(
          (i) =>
            i.status === 'queued' &&
            (!i.retryAt || i.retryAt <= now) &&
            !this.activeDownloads.has(`${batch.batchId}:${i.fileUniqueId}`)
        );
        if (!nextItem) continue;

        void this.#runItemDownload(batch.batchId, nextItem.fileUniqueId);
      }

      return { status: 'ok', summary: `${this.activeDownloads.size} active download(s)` };
    } catch (err) {
      writeDownloadLog(`processQueueTick error: ${err?.stack || err?.message || err}`);
      return { status: 'ok', summary: 'Worker recovered from error' };
    }
  }

  async #runItemDownload(batchId, fileUniqueId) {
    const key = `${batchId}:${fileUniqueId}`;
    if (this.activeDownloads.has(key)) return;

    const queue = this.#getQueue();
    const batch = queue.find((b) => b.batchId === batchId);
    const item = batch?.items.find((i) => i.fileUniqueId === fileUniqueId);
    if (!batch || !item || batch.status === 'paused' || batch.status === 'cancelled') return;

    const itemFolder = item.folderPath || batch.folderPath;
    const partPath = path.join(itemFolder, `${item.fileName}.part`);

    // If MTProto is disconnected and credentials exist, mark Waiting for connection without failing
    if (this.hasMtprotoCredentials() && !this.mtprotoClient?.connected) {
      const client = await this.initMtproto();
      if (!client || !client.connected) {
        item.status = 'queued';
        item.waitingReason = 'Waiting for connection';
        item.retryAt = Date.now() + 15_000;
        this.#saveQueue(queue);
        await this.#syncBatchStatusCard(batch, { force: true });
        return;
      }
    }

    const controller = new AbortController();
    this.activeDownloads.set(key, { batchId, itemId: item.itemId, controller, partPath });

    batch.status = 'downloading';
    if (!batch.startedAt) batch.startedAt = Date.now();
    item.status = 'downloading';
    item.waitingReason = null;
    item.retryAt = 0;
    item.error = null;
    this.#saveQueue(queue);
    await this.#syncBatchStatusCard(batch, { force: true });

    try {
      await this.#downloadEpisode(batch, item, controller.signal, itemFolder, partPath);
      item.status = 'completed';
      item.bytesDownloaded = item.fileSize || item.bytesDownloaded;
      item.waitingReason = null;
      item.error = null;
    } catch (err) {
      const latestQ = this.#getQueue();
      const latestB = latestQ.find((b) => b.batchId === batchId);
      const isPaused = latestB?.status === 'paused' || item.status === 'paused';
      const isCancelled = latestB?.status === 'cancelled' || item.status === 'cancelled';

      if (isCancelled) {
        item.status = 'cancelled';
        item.bytesDownloaded = 0;
        try {
          if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
        } catch {
          // Ignore
        }
      } else if (isPaused || err?.name === 'AbortError') {
        if (isPaused) {
          item.status = 'queued';
          item.waitingReason = null;
        } else {
          this.#scheduleRetry(item, err);
        }
      } else if (err?.nonRetriable) {
        item.status = 'failed';
        item.error = shortErrorReason(err);
        item.waitingReason = null;
      } else {
        this.#scheduleRetry(item, err);
      }

      if (item.status === 'failed') {
        writeDownloadLog(`Failed ${item.fileName}: ${err?.stack || err?.message || err}`);
        this.taskManager?.recordAudit('media_worker', 'media:download_error', `${item.fileName}: ${item.error}`);
      }
    } finally {
      this.activeDownloads.delete(key);
    }

    const latestQueue = this.#getQueue();
    const latestBatch = latestQueue.find((b) => b.batchId === batchId);
    if (!latestBatch) return;

    const targetItem = latestBatch.items.find((i) => i.fileUniqueId === fileUniqueId);
    if (targetItem) {
      if (latestBatch.status === 'cancelled') {
        targetItem.status = 'cancelled';
      } else if (targetItem.status !== 'cancelled' && targetItem.status !== 'paused') {
        Object.assign(targetItem, item);
      }
    }
    latestBatch.bytesPerSec = batch.bytesPerSec;

    if (latestBatch.status === 'cancelled') {
      this.#saveQueue(latestQueue);
      await this.#syncBatchStatusCard(latestBatch, { force: true });
      return;
    }

    const anyPending = latestBatch.items.some((i) => i.status === 'queued' || i.status === 'downloading');
    if (!anyPending) {
      await this.#finalizeBatch(latestQueue, latestBatch);
    } else {
      if (latestBatch.status !== 'paused' && this.activeDownloads.size === 0) {
        latestBatch.status = 'queued';
      }
      this.#saveQueue(latestQueue);
      await this.#syncBatchStatusCard(latestBatch, { force: true });
    }
  }

  #scheduleRetry(item, err) {
    const floodSec = parseFloodWaitSeconds(err);
    if (floodSec > 0) {
      item.status = 'queued';
      item.retryAt = Date.now() + floodSec * 1000;
      item.waitingReason = `Waiting for Telegram (${floodSec}s)`;
      item.error = null;
      return;
    }

    if (isConnectionError(err)) {
      item.status = 'queued';
      item.retryAt = Date.now() + 15_000;
      item.waitingReason = 'Waiting for connection';
      item.error = null;
      return;
    }

    const nextAttempt = (item.attempts || 0) + 1;
    item.attempts = nextAttempt;
    if (nextAttempt > MAX_RETRIES) {
      item.status = 'failed';
      item.waitingReason = null;
      item.error = shortErrorReason(err);
      return;
    }

    const delayMs = RETRY_DELAYS_MS[nextAttempt - 1] ?? 120_000;
    item.status = 'queued';
    item.retryAt = Date.now() + delayMs;
    item.waitingReason = `Waiting to retry (attempt ${nextAttempt}/${MAX_RETRIES})`;
    item.error = shortErrorReason(err);
  }

  #checkDiskSpace(folderPath, expectedSize) {
    const freeBytes = getFreeDiskBytes(folderPath);
    if (freeBytes === null) return;
    const neededBytes = (Number(expectedSize) || 0) + DISK_MARGIN_BYTES;
    if (freeBytes < neededBytes) {
      const needGb = (neededBytes / (1024 * 1024 * 1024)).toFixed(2);
      const freeGb = (freeBytes / (1024 * 1024 * 1024)).toFixed(2);
      throw new NonRetriableError(`Insufficient disk space (${freeGb} GB free, need ${needGb} GB)`);
    }
  }

  async #prewarmNextSender(client, currentBatchId, currentItemUniqueId) {
    try {
      const queue = this.#getQueue();
      for (const b of queue) {
        for (const i of b.items || []) {
          if (i.status === 'queued' && !(b.batchId === currentBatchId && i.fileUniqueId === currentItemUniqueId)) {
            const msgs = await client.getMessages(b.chatId, { ids: [i.messageId] });
            const nextMsg = msgs?.[0];
            if (nextMsg?.media) {
              const info = tgUtils.getFileInfo(nextMsg.media);
              if (info?.dcId != null) {
                await client.getSender(info.dcId);
              }
            }
            return;
          }
        }
      }
    } catch {
      // Best-effort prewarm
    }
  }

  async #downloadEpisode(batch, item, signal, itemFolder, partPath) {
    if (!this.hasMtprotoCredentials()) {
      throw new NonRetriableError(
        'Large files need TELEGRAM_API_ID and TELEGRAM_API_HASH in .env (free from my.telegram.org)'
      );
    }

    fs.mkdirSync(itemFolder, { recursive: true });
    const targetPath = path.join(itemFolder, item.fileName);

    if (fs.existsSync(targetPath)) {
      const st = fs.statSync(targetPath);
      if ((item.fileSize > 0 && st.size === item.fileSize) || (item.fileSize === 0 && st.size > 0)) {
        item.bytesDownloaded = st.size;
        item.fileSize = st.size;
        item.alreadySaved = true;
        return;
      }
    }

    this.#checkDiskSpace(itemFolder, item.fileSize);

    let client = await this.initMtproto();
    if (!client || !client.connected) {
      throw new Error('MTProto client not connected');
    }

    let msg = null;
    try {
      const msgs = await client.getMessages(batch.chatId, { ids: [item.messageId] });
      msg = msgs?.[0] || null;
    } catch (err) {
      if (isConnectionError(err)) {
        client = await this.initMtproto({ forceReconnect: true });
        if (client?.connected) {
          const msgs = await client.getMessages(batch.chatId, { ids: [item.messageId] });
          msg = msgs?.[0] || null;
        }
      } else {
        writeDownloadLog(`getMessages failed for ${batch.chatId}:${item.messageId}: ${err?.message || err}`);
      }
    }

    if (!msg || !msg.media) {
      msg = this.#getCachedMtprotoMessage(batch.chatId, item.messageId);
    }
    if (!msg || !msg.media) {
      throw new NonRetriableError('Media message no longer available on Telegram');
    }

    const fileInfo = tgUtils.getFileInfo(msg.media);
    const docSize = Number(msg.media.document?.size?.toString?.() ?? msg.media.document?.size ?? fileInfo?.size ?? 0) || 0;
    const expectedSize = item.fileSize || docSize;
    if (expectedSize > 0) item.fileSize = expectedSize;

    // Resume from last contiguous completed offset aligned to 512 KB
    let resumeOffset = 0;
    if (fs.existsSync(partPath)) {
      const existingSize = fs.statSync(partPath).size;
      const savedContig = Number(item.contiguousOffset) || existingSize;
      const aligned = Math.floor(Math.min(existingSize, savedContig) / CHUNK_SIZE) * CHUNK_SIZE;
      if (aligned > 0 && (expectedSize === 0 || aligned < expectedSize)) {
        fs.truncateSync(partPath, aligned);
        resumeOffset = aligned;
      } else if (existingSize > 0) {
        fs.unlinkSync(partPath);
      }
    }
    item.bytesDownloaded = resumeOffset;
    item.contiguousOffset = resumeOffset;

    if (!fileInfo?.location || fileInfo.dcId == null || expectedSize <= 0) {
      await this.#downloadSequentialFallback(client, msg, batch, item, signal, targetPath, partPath, resumeOffset, expectedSize);
      return;
    }

    // Keep DC sender open for the entire file
    let sender = await client.getSender(fileInfo.dcId);
    const fh = await fs.promises.open(partPath, resumeOffset > 0 ? 'r+' : 'w');

    let nextOffset = resumeOffset;
    let contiguousOffset = resumeOffset;
    const completedOffsets = new Set();
    const pendingChunks = new Map(); // offset -> Buffer (bounded in memory)
    let pendingBytes = 0;
    let totalReceivedSession = 0;
    const sessionStartAt = Date.now();
    let lastChunkAt = Date.now();
    let lastProgressAt = 0;
    let bytesSinceWindow = 0;
    let lastWindowAt = Date.now();
    let windowErrors = 0;
    let stalled = false;
    let prewarmed = false;
    let fatalError = null;
    let cdnFallback = false;

    const stallTimer = setInterval(() => {
      if (Date.now() - lastChunkAt > STALL_TIMEOUT_MS) {
        stalled = true;
        writeDownloadLog(`Stall watchdog triggered after 60s for ${item.fileName}`);
      }
    }, 5000);
    stallTimer.unref?.();

    const flushBuffer = async (forceAll = false) => {
      // Coalesce contiguous chunks starting from contiguousOffset up to WRITE_BUFFER_TARGET (4 MB)
      while (pendingChunks.has(contiguousOffset)) {
        const bufs = [];
        let batchStart = contiguousOffset;
        let batchLen = 0;
        while (pendingChunks.has(contiguousOffset) && (forceAll || batchLen < WRITE_BUFFER_TARGET)) {
          const b = pendingChunks.get(contiguousOffset);
          pendingChunks.delete(contiguousOffset);
          pendingBytes -= b.length;
          bufs.push(b);
          batchLen += b.length;
          contiguousOffset += b.length;
        }
        if (!forceAll && batchLen < WRITE_BUFFER_TARGET && pendingBytes < MAX_PENDING_WRITE_BYTES) {
          // Put back if we haven't reached 4 MB and aren't near memory limit
          let pos = batchStart;
          for (const b of bufs) {
            pendingChunks.set(pos, b);
            pendingBytes += b.length;
            pos += b.length;
          }
          contiguousOffset = batchStart;
          break;
        }
        const combined = bufs.length === 1 ? bufs[0] : Buffer.concat(bufs);
        await fh.write(combined, 0, combined.length, batchStart);
        item.contiguousOffset = contiguousOffset;
      }

      // If memory limit approached with out-of-order chunks, flush any non-contiguous chunks positionally
      if (forceAll || pendingBytes >= MAX_PENDING_WRITE_BYTES) {
        const entries = Array.from(pendingChunks.entries()).sort((a, b) => a[0] - b[0]);
        for (const [off, buf] of entries) {
          pendingChunks.delete(off);
          pendingBytes -= buf.length;
          await fh.write(buf, 0, buf.length, off);
        }
      }
    };

    const reportProgress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastProgressAt < PROGRESS_THROTTLE_MS) return;
      const dtSec = Math.max(0.1, (now - (lastProgressAt || sessionStartAt)) / 1000);
      const totalElapsed = Math.max(0.1, (now - sessionStartAt) / 1000);
      const instRate = bytesSinceWindow / Math.max(0.1, (now - lastWindowAt) / 1000);
      if (now - lastProgressAt >= PROGRESS_THROTTLE_MS || force) {
        batch.bytesPerSec =
          batch.bytesPerSec > 0 ? EMA_ALPHA * instRate + (1 - EMA_ALPHA) * batch.bytesPerSec : instRate;
        batch.avgBytesPerSec = totalReceivedSession / totalElapsed;
        lastProgressAt = now;
      }
      if (now - lastWindowAt >= TUNE_WINDOW_MS) {
        const winRateMb = (bytesSinceWindow / ((now - lastWindowAt) / 1000)) / (1024 * 1024);
        if (windowErrors === 0 && this.currentWorkers < MAX_WORKERS) {
          this.currentWorkers = Math.min(MAX_WORKERS, this.currentWorkers + 2);
          this.store?.set('mtprotoBestWorkers', this.currentWorkers);
          writeDownloadLog(
            `Adaptive tune UP -> ${this.currentWorkers} workers (${winRateMb.toFixed(2)} MB/s, ${this.mtprotoMode})`
          );
        } else {
          writeDownloadLog(
            `Window speed: ${winRateMb.toFixed(2)} MB/s · ${this.currentWorkers} workers · ${this.mtprotoMode}`
          );
        }
        bytesSinceWindow = 0;
        lastWindowAt = now;
        windowErrors = 0;
      }
      void this.#syncBatchStatusCard(batch, { force: false });
    };

    try {
      const activeCount = Math.max(1, this.activeDownloads.size);
      const workerQuota =
        activeCount >= 2 ? Math.max(MIN_WORKERS, Math.floor(this.currentWorkers / 2)) : this.currentWorkers;

      const workerLoop = async () => {
        while (!fatalError && !cdnFallback) {
          if (signal.aborted || stalled) {
            const abortErr = new Error(stalled ? 'Download stalled (no data for 60s)' : 'Download aborted');
            abortErr.name = 'AbortError';
            throw abortErr;
          }

          // Backpressure: pause fetching if unwritten memory approaches limit
          while (pendingBytes >= MAX_PENDING_WRITE_BYTES && !signal.aborted && !stalled && !fatalError) {
            await flushBuffer(false);
            if (pendingBytes >= MAX_PENDING_WRITE_BYTES) {
              await new Promise((r) => setTimeout(r, 25));
            }
          }

          if (nextOffset >= expectedSize) break;
          const myOffset = nextOffset;
          nextOffset += CHUNK_SIZE;

          // Prewarm next queued file's DC sender when >=85% done
          if (!prewarmed && myOffset >= expectedSize * 0.85) {
            prewarmed = true;
            void this.#prewarmNextSender(client, batch.batchId, item.fileUniqueId);
          }

          let chunkRetries = 0;
          while (true) {
            if (signal.aborted || stalled) {
              const abortErr = new Error(stalled ? 'Download stalled (no data for 60s)' : 'Download aborted');
              abortErr.name = 'AbortError';
              throw abortErr;
            }
            try {
              const res = await client.invokeWithSender(
                new Api.upload.GetFile({
                  location: fileInfo.location,
                  offset: bigInt(myOffset),
                  limit: CHUNK_SIZE,
                }),
                sender
              );
              if (res instanceof Api.upload.FileCdnRedirect) {
                cdnFallback = true;
                return;
              }
              const bytes = res?.bytes;
              if (!bytes || bytes.length === 0) break;

              lastChunkAt = Date.now();
              pendingChunks.set(myOffset, Buffer.from(bytes));
              pendingBytes += bytes.length;
              completedOffsets.add(myOffset);
              totalReceivedSession += bytes.length;
              bytesSinceWindow += bytes.length;
              item.bytesDownloaded = resumeOffset + totalReceivedSession;

              await flushBuffer(false);
              reportProgress(false);
              break;
            } catch (err) {
              windowErrors += 1;
              const floodSec = parseFloodWaitSeconds(err);
              if (floodSec > 0) {
                this.currentWorkers = Math.max(MIN_WORKERS, this.currentWorkers - 4);
                this.store?.set('mtprotoBestWorkers', this.currentWorkers);
                writeDownloadLog(`FLOOD_WAIT ${floodSec}s -> reduced to ${this.currentWorkers} workers`);
                await new Promise((r) => setTimeout(r, floodSec * 1000));
                continue;
              }
              chunkRetries += 1;
              if (isConnectionError(err) && chunkRetries <= 3) {
                this.currentWorkers = Math.max(MIN_WORKERS, this.currentWorkers - 4);
                writeDownloadLog(`Chunk timeout/error -> reduced to ${this.currentWorkers} workers`);
                sender = await client.getSender(fileInfo.dcId);
                await new Promise((r) => setTimeout(r, 1000 * chunkRetries));
                continue;
              }
              if (chunkRetries <= 2) {
                await new Promise((r) => setTimeout(r, 500 * chunkRetries));
                continue;
              }
              throw err;
            }
          }
        }
      };

      const workers = Array.from({ length: workerQuota }, () =>
        workerLoop().catch((err) => {
          if (!fatalError) fatalError = err;
        })
      );
      await Promise.all(workers);

      if (cdnFallback) {
        await fh.close();
        await this.#downloadSequentialFallback(
          client,
          msg,
          batch,
          item,
          signal,
          targetPath,
          partPath,
          resumeOffset,
          expectedSize
        );
        return;
      }

      if (fatalError) throw fatalError;

      await flushBuffer(true);
      await fh.sync();
      await fh.close();

      if (!fs.existsSync(partPath)) {
        throw new Error('Download did not produce .part file');
      }

      const finalSize = fs.statSync(partPath).size;
      if (expectedSize > 0 && finalSize !== expectedSize) {
        try { fs.unlinkSync(partPath); } catch {}
        throw new Error(`Size mismatch (got ${finalSize}, expected ${expectedSize})`);
      }

      fs.renameSync(partPath, targetPath);
      item.fileSize = finalSize;
      item.bytesDownloaded = finalSize;
      item.contiguousOffset = finalSize;
    } catch (err) {
      try { await flushBuffer(false); } catch {}
      try { await fh.close(); } catch {}
      if (isConnectionError(err) && !signal?.aborted) {
        const nextAttempt = (item._reconnectResumeCount || 0) + 1;
        if (nextAttempt <= 3) {
          item._reconnectResumeCount = nextAttempt;
          item.waitingReason = 'Reconnecting…';
          console.log('MTProto disconnected, reconnecting…');
          writeDownloadLog(`Active download paused for reconnect (${item.fileName}, attempt ${nextAttempt}/3)`);
          const reconnected = await this.initMtproto({ forceReconnect: true });
          if (reconnected?.connected && !signal?.aborted) {
            return this.#downloadEpisode(batch, item, signal, itemFolder, partPath);
          }
        }
      }
      throw err;
    } finally {
      clearInterval(stallTimer);
    }
  }

  async #downloadSequentialFallback(client, msg, batch, item, signal, targetPath, partPath, resumeOffset, expectedSize) {
    const writeStream = fs.createWriteStream(partPath, {
      flags: resumeOffset > 0 ? 'a' : 'w',
      highWaterMark: WRITE_BUFFER_TARGET,
    });
    let lastChunkAt = Date.now();
    let lastProgressAt = Date.now();
    let bytesSince = 0;
    let stalled = false;
    const stallTimer = setInterval(() => {
      if (Date.now() - lastChunkAt > STALL_TIMEOUT_MS) stalled = true;
    }, 5000);
    stallTimer.unref?.();

    try {
      const iter = client.iterDownload({
        file: msg.media,
        offset: bigInt(resumeOffset),
        requestSize: CHUNK_SIZE,
        fileSize: expectedSize > 0 ? bigInt(expectedSize) : undefined,
      });
      for await (const chunk of iter) {
        if (signal.aborted || stalled) {
          const abortErr = new Error(stalled ? 'Download stalled (no data for 60s)' : 'Download aborted');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        if (!chunk || chunk.length === 0) continue;
        lastChunkAt = Date.now();
        if (!writeStream.write(chunk)) {
          await new Promise((resolve, reject) => {
            writeStream.once('drain', resolve);
            writeStream.once('error', reject);
          });
        }
        item.bytesDownloaded += chunk.length;
        bytesSince += chunk.length;
        const now = Date.now();
        if (now - lastProgressAt >= PROGRESS_THROTTLE_MS) {
          const rate = bytesSince / ((now - lastProgressAt) / 1000);
          batch.bytesPerSec = batch.bytesPerSec > 0 ? EMA_ALPHA * rate + (1 - EMA_ALPHA) * batch.bytesPerSec : rate;
          lastProgressAt = now;
          bytesSince = 0;
          void this.#syncBatchStatusCard(batch, { force: false });
        }
      }
      await new Promise((resolve, reject) => {
        writeStream.on('error', reject);
        writeStream.end(resolve);
      });
      const finalSize = fs.statSync(partPath).size;
      if (expectedSize > 0 && finalSize !== expectedSize) {
        try { fs.unlinkSync(partPath); } catch {}
        throw new Error(`Size mismatch (got ${finalSize}, expected ${expectedSize})`);
      }
      fs.renameSync(partPath, targetPath);
      item.fileSize = finalSize;
      item.bytesDownloaded = finalSize;
      item.contiguousOffset = finalSize;
    } catch (err) {
      try { writeStream.destroy(); } catch {}
      throw err;
    } finally {
      clearInterval(stallTimer);
    }
  }

  async #finalizeBatch(queue, batch) {
    const failedCount = batch.items.filter((i) => i.status === 'failed').length;
    const completedCount = batch.items.filter((i) => i.status === 'completed').length;
    batch.status = failedCount > 0 ? 'partial_error' : 'completed';
    batch.completedAt = Date.now();
    this.#saveQueue(queue);

    const streamFolder = batch.streamRootPath || batch.folderPath;
    if (completedCount > 0 && this.mediaServer) {
      await this.mediaServer.start({
        folder: streamFolder,
        ttlMinutes: 180,
        actor: 'media_queue',
        onStatusUpdate: async () => {
          await this.#syncBatchStatusCard(batch, { force: true });
        },
      });
    }

    await this.#syncBatchStatusCard(batch, { force: true });
  }

  #buildBatchView(batch) {
    const kb = new InlineKeyboard();
    const totalCount = batch.items.length;
    const doneCount = batch.items.filter((i) => i.status === 'completed').length;
    const failCount = batch.items.filter((i) => i.status === 'failed').length;
    const alreadySavedCount = batch.items.filter((i) => i.alreadySaved).length;
    const activeItem = batch.items.find((i) => i.status === 'downloading') || null;
    const waitingItem = !activeItem
      ? batch.items.find((i) => i.status === 'queued' && i.waitingReason) || null
      : null;

    const targetFolder = batch.streamRootPath || batch.folderPath;

    if (batch.status === 'completed' || batch.status === 'partial_error') {
      const status = this.mediaServer?.getStatus();
      const stats = getFolderMediaStats(targetFolder);
      const cleanName = String(batch.seriesName || path.basename(targetFolder) || 'Media').replace(/[._]+/g, ' ').trim();
      const lines = [
        panelHeader(failCount > 0 ? '⚠️' : '🎬', cleanName),
        `${code(`${doneCount} ${doneCount === 1 ? 'file' : 'files'} · ${formatBytes(stats.totalBytes)}`)}`,
      ];

      if (status?.running) {
        const expStr = status.expiresAt
          ? new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(status.expiresAt)).toUpperCase()
          : '—';
        lines.push(`🟢 Live until ${code(expStr)} IST`, '');
        if (status.publicUrl) {
          lines.push(`🌍 ${code(status.publicUrl)}`);
        } else if (status.tunnelError) {
          lines.push(`⚠️ ${escapeHtml(status.tunnelError)}`);
          if (status.localUrl) lines.push(`🏠 ${code(status.localUrl)}`);
        } else {
          lines.push('⏳ Creating public link…');
          if (status.localUrl) lines.push(`🏠 ${code(status.localUrl)}`);
        }

        if (status.publicUrl && status.localUrl) {
          kb.url('🌍 Open Anywhere', status.publicUrl).url('🏠 Open Local', status.localUrl).row();
        } else if (status.localUrl) {
          kb.url('🏠 Open Local', status.localUrl).row();
        }
        kb.text('🛑 Stop', 'hf:inbox_stop');
      }

      if (failCount > 0) {
        const firstFail = batch.items.find((i) => i.status === 'failed');
        lines.push(`❌ Failed (${escapeHtml(String(firstFail?.error || 'Download failed').split('\n')[0].slice(0, 120))})`);
        kb.row().text('🔁 Retry', `hf:dl_retry:${batch.batchId}`);
      }

      return { text: clampMessage(lines.join('\n')), reply_markup: kb };
    }

    if (batch.status === 'cancelled') {
      const text = clampMessage(
        [
          panelHeader('🛑', String(batch.seriesName || 'Media').replace(/[._]+/g, ' ').trim()),
          `Cancelled · ${code(`${doneCount}/${totalCount}`)} saved`,
        ].join('\n')
      );
      return { text, reply_markup: kb };
    }

    const focusItem = activeItem || waitingItem || batch.items.find((i) => i.status === 'queued') || null;
    const fileTotal = focusItem?.fileSize || 0;
    const fileDone = focusItem?.bytesDownloaded || 0;
    const filePct = fileTotal > 0 ? Math.min(100, Math.round((fileDone / fileTotal) * 100)) : 0;
    const rate = batch.bytesPerSec || 0;
    const remBytes = Math.max(0, fileTotal - fileDone);
    const etaMin = rate > 0 ? Math.max(1, Math.ceil(remBytes / rate / 60)) : 0;
    const speedMb = (rate / (1024 * 1024)).toFixed(1);
    const epIndex = Math.min(totalCount, doneCount + (activeItem || waitingItem ? 1 : 0));

    let cleanTitle = String(focusItem?.fileName || batch.seriesName || 'Media')
      .replace(/\.(mkv|mp4|avi|mov|webm|m4v|ts|flv|wmv|mp3|m4a|flac|aac|ogg)$/i, '')
      .replace(/[._]+/g, ' ')
      .replace(/\b(2160p|1080p|720p|480p|x264|x265|h264|h265|hevc|web-dl|webrip|bluray|brrip|hdrip|dvdrip|aac|ddp5|atmos|10bit|hdr|yify|rarbg)\b.*/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleanTitle) cleanTitle = batch.seriesName || 'Media';

    const lines = [panelHeader(batch.status === 'paused' ? '⏸' : '📥', cleanTitle)];
    if (totalCount > 1) {
      lines.push(`${code(`${epIndex} of ${totalCount} episodes`)}`);
    }
    lines.push(`${progressBar(filePct, 10)}`);

    if (batch.status === 'paused') {
      lines.push(`⏸ Paused · ${code(`${formatBytes(fileDone)} of ${formatBytes(fileTotal)}`)}`);
    } else if (waitingItem) {
      const waitText = /connection/i.test(waitingItem.waitingReason || '')
        ? '⏳ Waiting for connection'
        : `⏳ ${waitingItem.waitingReason}`;
      lines.push(`${escapeHtml(waitText)} · ${code(`${formatBytes(fileDone)} of ${formatBytes(fileTotal)}`)}`);
    } else {
      const etaText = etaMin > 0 ? `${etaMin} min left` : 'calculating…';
      lines.push(`${code(`${formatBytes(fileDone)} of ${formatBytes(fileTotal)}`)} · ${code(`${speedMb} MB/s`)} · ${code(etaText)}`);
    }

    if (batch.confirmCancel) {
      lines.push(`⚠️ ${bold('Cancel this download?')}`);
      kb.text('✅ Yes, cancel', `hf:dl_cancel:${batch.batchId}`)
        .text('⬅ Back', `hf:dl_cancel_no:${batch.batchId}`);
      return { text: clampMessage(lines.join('\n')), reply_markup: kb };
    }

    if (failCount > 0) {
      const firstFail = batch.items.find((i) => i.status === 'failed');
      lines.push(`❌ Failed (${escapeHtml(String(firstFail?.error || 'error').split('\n')[0].slice(0, 60))})`);
    }

    if (batch.status === 'paused') {
      kb.text('▶️ Resume', `hf:dl_resume:${batch.batchId}`);
    } else {
      kb.text('⏸ Pause', `hf:dl_pause:${batch.batchId}`);
    }
    kb.text('❌ Cancel', `hf:dl_cancel_ask:${batch.batchId}`);
    if (waitingItem?.waitingReason === 'Waiting for connection' || (!this.mtprotoClient?.connected && this.hasMtprotoCredentials())) {
      kb.row().text('🔁 Retry now', `hf:dl_retry_conn:${batch.batchId}`);
    } else if (failCount > 0) {
      kb.row().text('🔁 Retry', `hf:dl_retry:${batch.batchId}`);
    }

    return { text: clampMessage(lines.join('\n')), reply_markup: kb };
  }

  async #syncBatchStatusCard(batch, { force = false } = {}) {
    if (!this.api || !batch?.chatId) return;
    const now = Date.now();
    if (batch.retryAfterUntil && now < batch.retryAfterUntil) return;
    if (!force && now - (batch.lastEditAt || 0) < STATUS_EDIT_INTERVAL_MS) return;

    const view = this.#buildBatchView(batch);
    const nextHash = hashText(view.text + JSON.stringify(view.reply_markup?.inline_keyboard || []));
    if (batch.lastTextHash === nextHash) return;

    batch.lastEditAt = now;
    batch.lastTextHash = nextHash;

    try {
      if (!batch.statusMessageId) {
        const sent = await this.api.sendMessage(batch.chatId, view.text, {
          parse_mode: 'HTML',
          reply_markup: view.reply_markup,
        });
        batch.statusMessageId = sent.message_id;
        this.#saveQueue(this.#getQueue());
      } else {
        await this.api.editMessageText(batch.chatId, batch.statusMessageId, view.text, {
          parse_mode: 'HTML',
          reply_markup: view.reply_markup,
        });
      }
    } catch (err) {
      const msg = String(err?.description || err?.message || '').toLowerCase();
      const retrySec = err?.parameters?.retry_after;
      if (retrySec) {
        batch.retryAfterUntil = Date.now() + Number(retrySec) * 1000;
        return;
      }
      if (msg.includes('message is not modified')) {
        return;
      }
      if (msg.includes('message to edit not found') || msg.includes('message_id_invalid')) {
        batch.statusMessageId = null;
        try {
          const sent = await this.api.sendMessage(batch.chatId, view.text, {
            parse_mode: 'HTML',
            reply_markup: view.reply_markup,
          });
          batch.statusMessageId = sent.message_id;
          this.#saveQueue(this.#getQueue());
        } catch {
          // Ignore resend failure
        }
      }
    }
  }

  async handleQueueCallback(ctx, data) {
    this.setBotApi(ctx.api);

    if (data === 'hf:inbox_stop') {
      await this.mediaServer?.stop({ actor: 'media_queue_btn' });
      await ctx.answerCallbackQuery({ text: 'Media server stopped.' }).catch(() => {});
      return;
    }

    const parts = data.split(':');
    const action = parts[1];
    const batchId = parts[2];
    const queue = this.#getQueue();
    const batch = queue.find((b) => b.batchId === batchId);
    if (!batch) {
      await ctx.answerCallbackQuery({ text: 'Batch not found.' }).catch(() => {});
      return;
    }

    if (action === 'dl_pause') {
      batch.status = 'paused';
      for (const item of batch.items) {
        if (item.status === 'queued') {
          item.retryAt = 0;
          item.waitingReason = null;
        }
      }
      this.#saveQueue(queue);
      for (const active of this.activeDownloads.values()) {
        if (active.batchId === batchId) {
          try {
            active.controller.abort();
          } catch {
            // Ignore
          }
        }
      }
      await this.#syncBatchStatusCard(batch, { force: true });
      await ctx.answerCallbackQuery({ text: 'Queue paused.' }).catch(() => {});
      return;
    }

    if (action === 'dl_resume') {
      batch.status = 'queued';
      for (const item of batch.items) {
        if (item.status === 'queued') {
          item.retryAt = 0;
          item.waitingReason = null;
        }
      }
      this.#saveQueue(queue);
      await this.#syncBatchStatusCard(batch, { force: true });
      await ctx.answerCallbackQuery({ text: 'Queue resumed.' }).catch(() => {});
      return;
    }

    if (action === 'dl_retry_conn') {
      await ctx.answerCallbackQuery({ text: 'Reconnecting to Telegram…' }).catch(() => {});
      this.mtprotoNextRetryAt = 0;
      for (const item of batch.items) {
        if (item.status === 'queued') {
          item.retryAt = 0;
          item.waitingReason = 'Waiting for connection';
        }
      }
      this.#saveQueue(queue);
      await this.#syncBatchStatusCard(batch, { force: true });
      await this.initMtproto({ forceReconnect: true });
      await this.#syncBatchStatusCard(batch, { force: true });
      return;
    }

    if (action === 'dl_retry') {
      batch.status = 'queued';
      for (const item of batch.items) {
        if (item.status === 'failed') {
          item.status = 'queued';
          item.attempts = 0;
          item.retryAt = 0;
          item.waitingReason = null;
          item.error = null;
        }
      }
      this.#saveQueue(queue);
      await this.#syncBatchStatusCard(batch, { force: true });
      await ctx.answerCallbackQuery({ text: 'Retrying failed episodes.' }).catch(() => {});
      return;
    }

    if (action === 'dl_cancel_ask') {
      batch.confirmCancel = true;
      await this.#syncBatchStatusCard(batch, { force: true });
      await ctx.answerCallbackQuery().catch(() => {});
      return;
    }

    if (action === 'dl_cancel_no') {
      batch.confirmCancel = false;
      await this.#syncBatchStatusCard(batch, { force: true });
      await ctx.answerCallbackQuery().catch(() => {});
      return;
    }

    if (action === 'dl_cancel') {
      batch.confirmCancel = false;
      batch.status = 'cancelled';
      for (const item of batch.items) {
        if (item.status === 'queued' || item.status === 'downloading') {
          item.status = 'cancelled';
          item.retryAt = 0;
          item.waitingReason = null;
        }
        const itemFolder = item.folderPath || batch.folderPath;
        const partPath = path.join(itemFolder, `${item.fileName}.part`);
        try {
          if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
        } catch {
          // Ignore
        }
      }
      this.#saveQueue(queue);
      for (const active of this.activeDownloads.values()) {
        if (active.batchId === batchId) {
          try {
            active.controller.abort();
          } catch {
            // Ignore
          }
        }
      }
      await this.#syncBatchStatusCard(batch, { force: true });
      await ctx.answerCallbackQuery({ text: 'Batch cancelled.' }).catch(() => {});
    }
  }

  async runMtprotoDiagnostics() {
    const credsOk = this.hasMtprotoCredentials();
    const sessionPresent = fs.existsSync(getSessionFilePath());
    const [apiReach, dc443, dc80] = await Promise.all([
      testTcpReach('api.telegram.org', 443, 5000),
      testTcpReach('149.154.167.51', 443, 5000),
      testTcpReach('149.154.167.51', 80, 5000),
    ]);

    const connected = Boolean(this.mtprotoClient?.connected);
    let summary = 'All checks passed — MTProto is healthy.';
    if (!credsOk) {
      summary = 'TELEGRAM_API_ID or TELEGRAM_API_HASH is missing or invalid in .env.';
    } else if (!dc443.ok && !dc80.ok) {
      summary = 'Telegram data-center ports 443 and 80 are blocked by firewall or ISP.';
    } else if (!connected) {
      summary = this.mtprotoLastError
        ? `MTProto failed: ${this.mtprotoLastError}`
        : 'MTProto client is disconnected — tap Retry Connect.';
    }

    return {
      credsOk,
      sessionPresent,
      apiReach,
      dc443,
      dc80,
      connected,
      mode: this.mtprotoMode,
      lastError: this.mtprotoLastError,
      lastConnectedIst: this.mtprotoLastConnectedAt
        ? formatIST(new Date(this.mtprotoLastConnectedAt))
        : 'Never',
      summary,
    };
  }

  // ─── DOWNLOADS DASHBOARD & LIBRARY MANAGEMENT APIs ───────────────────

  getDownloadsOverview() {
    const queue = this.#getQueue();
    const activeItems = [];
    const failedItems = [];
    let queuedCount = 0;
    let activeCount = 0;

    for (const batch of queue) {
      for (const item of batch.items || []) {
        if (item.status === 'downloading') {
          activeCount += 1;
          activeItems.push({
            batchId: batch.batchId,
            itemId: item.itemId || item.fileUniqueId,
            fileName: item.fileName,
            fileSize: item.fileSize || 0,
            bytesDownloaded: item.bytesDownloaded || 0,
            bytesPerSec: batch.bytesPerSec || 0,
            avgBytesPerSec: batch.avgBytesPerSec || batch.bytesPerSec || 0,
            workers: this.currentWorkers,
            mode: this.mtprotoMode,
            status: batch.status === 'paused' ? 'paused' : 'downloading',
            waitingReason: null,
          });
        } else if (item.status === 'queued') {
          queuedCount += 1;
          activeItems.push({
            batchId: batch.batchId,
            itemId: item.itemId || item.fileUniqueId,
            fileName: item.fileName,
            fileSize: item.fileSize || 0,
            bytesDownloaded: item.bytesDownloaded || 0,
            bytesPerSec: batch.bytesPerSec || 0,
            status: batch.status === 'paused' ? 'paused' : 'queued',
            waitingReason:
              item.waitingReason === 'Waiting for connection'
                ? (this.#getConnectionCardNote() || 'Connecting to Telegram…')
                : (item.waitingReason || null),
          });
        } else if (item.status === 'failed') {
          failedItems.push({
            batchId: batch.batchId,
            itemId: item.itemId || item.fileUniqueId,
            fileName: item.fileName,
            error: item.error || 'Failed',
          });
        }
      }
    }

    return {
      mtprotoStatus: this.getMtprotoStatusText(),
      activeItems,
      failedItems,
      queuedCount,
      activeCount,
      failedCount: failedItems.length,
      freeBytes: getFreeDiskBytes(this.getInboxDir()),
    };
  }

  async handleDashboardItemAction(action, batchId, itemId) {
    const queue = this.#getQueue();
    const batch = queue.find((b) => b.batchId === batchId);
    if (!batch) return false;
    const item = batch.items.find((i) => (i.itemId || i.fileUniqueId) === itemId);
    if (!item) return false;

    const itemFolder = item.folderPath || batch.folderPath;
    const partPath = path.join(itemFolder, `${item.fileName}.part`);

    if (action === 'pause') {
      batch.status = 'paused';
      this.#saveQueue(queue);
      for (const active of this.activeDownloads.values()) {
        if (active.batchId === batchId) {
          try { active.controller.abort(); } catch {}
        }
      }
      await this.#syncBatchStatusCard(batch, { force: true });
      return true;
    }

    if (action === 'resume') {
      batch.status = 'queued';
      item.retryAt = 0;
      item.waitingReason = null;
      this.#saveQueue(queue);
      await this.#syncBatchStatusCard(batch, { force: true });
      return true;
    }

    if (action === 'retry') {
      batch.status = 'queued';
      item.status = 'queued';
      item.attempts = 0;
      item.retryAt = 0;
      item.waitingReason = null;
      item.error = null;
      this.#saveQueue(queue);
      await this.#syncBatchStatusCard(batch, { force: true });
      return true;
    }

    if (action === 'cancel') {
      item.status = 'cancelled';
      item.retryAt = 0;
      item.waitingReason = null;
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      } catch {}
      const key = `${batchId}:${item.fileUniqueId}`;
      const active = this.activeDownloads.get(key);
      if (active) {
        try { active.controller.abort(); } catch {}
      }
      if (batch.items.every((i) => !['queued', 'downloading'].includes(i.status))) {
        batch.status = batch.items.some((i) => i.status === 'completed') ? 'completed' : 'cancelled';
      }
      this.#saveQueue(queue);
      await this.#syncBatchStatusCard(batch, { force: true });
      return true;
    }

    return false;
  }

  #resolveSafeInboxPath(relPath = '') {
    const inboxBase = this.getInboxDir();
    fs.mkdirSync(inboxBase, { recursive: true });
    const inboxReal = fs.realpathSync(inboxBase);
    const cleaned = String(relPath || '').replace(/^\/+|\/+$/g, '');
    if (!cleaned) {
      return { ok: true, isRoot: true, inboxReal, targetReal: inboxReal, relPath: '' };
    }
    const candidate = path.resolve(inboxReal, cleaned);
    const rel = path.relative(inboxReal.toLowerCase(), candidate.toLowerCase());
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return { ok: false, error: 'Path must stay inside media-inbox.' };
    }
    if (!fs.existsSync(candidate)) {
      return { ok: false, error: 'File or folder no longer exists.' };
    }
    const targetReal = fs.realpathSync(candidate);
    const relReal = path.relative(inboxReal.toLowerCase(), targetReal.toLowerCase());
    if (!relReal || relReal.startsWith('..') || path.isAbsolute(relReal)) {
      return { ok: false, error: 'Path must stay inside media-inbox.' };
    }
    return {
      ok: true,
      isRoot: false,
      inboxReal,
      targetReal,
      relPath: path.relative(inboxReal, targetReal).replace(/\\/g, '/'),
    };
  }

  listLibraryEntries(relDir = '', page = 0, pageSize = 8) {
    const resolved = this.#resolveSafeInboxPath(relDir);
    if (!resolved.ok) {
      return { ok: false, error: resolved.error, entries: [], total: 0, page: 0, totalPages: 1, relDir: '' };
    }
    const targetDir = resolved.targetReal;
    const items = [];
    try {
      for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name.toLowerCase().endsWith('.part')) continue;
        const full = path.join(targetDir, entry.name);
        const itemRel = resolved.relPath ? `${resolved.relPath}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          const stats = getFolderMediaStats(full);
          items.push({
            name: entry.name,
            relPath: itemRel,
            isDir: true,
            size: stats.totalBytes,
            fileCount: stats.count,
          });
        } else if (entry.isFile()) {
          let sz = 0;
          try { sz = fs.statSync(full).size; } catch {}
          items.push({
            name: entry.name,
            relPath: itemRel,
            isDir: false,
            size: sz,
            fileCount: 1,
          });
        }
      }
    } catch {
      // Ignore read errors
    }

    items.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
    const total = items.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const entries = items.slice(safePage * pageSize, (safePage + 1) * pageSize);

    return {
      ok: true,
      relDir: resolved.relPath,
      entries,
      total,
      page: safePage,
      totalPages,
    };
  }

  resolveHostFolder(relPath) {
    const resolved = this.#resolveSafeInboxPath(relPath);
    if (!resolved.ok || resolved.isRoot) {
      return { ok: false, error: resolved.error || 'Select a series, season, or movie folder inside media-inbox.' };
    }
    try {
      if (!fs.statSync(resolved.targetReal).isDirectory()) {
        return { ok: false, error: 'Selected item is not a folder.' };
      }
    } catch {
      return { ok: false, error: 'Folder no longer exists.' };
    }
    const stats = getFolderMediaStats(resolved.targetReal);
    return {
      ok: true,
      absPath: resolved.targetReal,
      relPath: resolved.relPath,
      folderName: path.basename(resolved.targetReal),
      fileCount: stats.count,
      totalBytes: stats.totalBytes,
    };
  }

  inspectDeleteTarget(relPath) {
    const resolved = this.#resolveSafeInboxPath(relPath);
    if (!resolved.ok || resolved.isRoot) {
      return { ok: false, error: resolved.error || 'Cannot delete the media-inbox root folder.' };
    }
    const st = fs.statSync(resolved.targetReal);
    const isDir = st.isDirectory();
    const stats = isDir ? getFolderMediaStats(resolved.targetReal) : { count: 1, totalBytes: st.size };
    return {
      ok: true,
      name: path.basename(resolved.targetReal),
      relPath: resolved.relPath,
      absPath: resolved.targetReal,
      isDir,
      fileCount: stats.count,
      totalBytes: stats.totalBytes,
    };
  }

  async deleteLibraryTarget(relPath, { actor = 'admin' } = {}) {
    const resolved = this.#resolveSafeInboxPath(relPath);
    if (!resolved.ok || resolved.isRoot) {
      return { ok: false, error: resolved.error || 'Refused: cannot delete media-inbox root.' };
    }

    const { inboxReal, targetReal } = resolved;
    const targetName = path.basename(targetReal);

    // Stop any MediaServer session serving this path or an ancestor/descendant of it
    if (this.mediaServer?.isRunning()) {
      const tgt = targetReal.toLowerCase();
      for (const s of this.mediaServer.listSessions()) {
        const srv = String(s.rootPath || '').toLowerCase();
        if (srv && (srv === tgt || srv.startsWith(`${tgt}${path.sep}`) || tgt.startsWith(`${srv}${path.sep}`))) {
          await this.mediaServer.stop({ actor: 'media_delete', sessionId: s.id });
        }
      }
    }

    // Abort any active download targeting this file/folder
    for (const [key, active] of this.activeDownloads.entries()) {
      if (active.partPath.toLowerCase().startsWith(targetReal.toLowerCase())) {
        try { active.controller.abort(); } catch {}
        this.activeDownloads.delete(key);
      }
    }

    fs.rmSync(targetReal, { recursive: true, force: true });

    // Remove empty parent Season/Series folders up to inboxReal
    let parent = path.dirname(targetReal);
    while (parent.toLowerCase().startsWith(`${inboxReal.toLowerCase()}${path.sep}`)) {
      try {
        const remaining = fs.readdirSync(parent);
        if (remaining.length === 0) {
          fs.rmdirSync(parent);
          parent = path.dirname(parent);
        } else {
          break;
        }
      } catch {
        break;
      }
    }

    // Clean up watch history entries inside targetReal
    if (this.store) {
      const tgtLower = targetReal.toLowerCase();
      this.store.update('mediaHistory', (prev) => {
        if (!Array.isArray(prev)) return [];
        return prev.filter((h) => {
          const abs = path.resolve(h.rootPath || '', h.relPath || '').toLowerCase();
          return abs !== tgtLower && !abs.startsWith(`${tgtLower}${path.sep}`);
        });
      });

      // Remove pending download jobs pointing inside targetReal
      const queue = this.#getQueue();
      let qChanged = false;
      for (const batch of queue) {
        const before = batch.items.length;
        batch.items = batch.items.filter((i) => {
          const itemAbs = path.resolve(i.folderPath || batch.folderPath || '', i.fileName || '').toLowerCase();
          return itemAbs !== tgtLower && !itemAbs.startsWith(`${tgtLower}${path.sep}`);
        });
        if (batch.items.length !== before) qChanged = true;
      }
      if (qChanged) this.#saveQueue(queue);
    }

    this.taskManager?.recordAudit(actor, 'media:delete', targetReal);
    return { ok: true, name: targetName, absPath: targetReal };
  }

  /**
   * Aborts active downloads on shutdown while keeping `.part` files intact for resume.
   */
  abortAll() {
    for (const active of this.activeDownloads.values()) {
      try {
        active.controller.abort();
      } catch {
        // Ignore
      }
    }
    this.activeDownloads.clear();
  }
}
