import path from 'node:path';
import dotenv from 'dotenv';
import { getDefaultMediaInboxDir } from './paths.js';

const PLACEHOLDER_TOKEN = 'your_telegram_bot_token_here';

export function str(v, def = '') {
  if (v === undefined || v === null) return def;
  const cleaned = String(v)
    .replace(/[\r\n]/g, '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim();
  return cleaned || def;
}

export function bool(v, def = false, key = null) {
  if (v === undefined || v === null || v === '') return def;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') {
    if (v === 1) return true;
    if (v === 0) return false;
    if (key) console.warn(`Invalid ${key}: expected boolean, using default ${def}`);
    return def;
  }
  const s = str(v, '').toLowerCase();
  if (!s) return def;
  if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return true;
  if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false;
  if (key) console.warn(`Invalid ${key}: expected boolean, using default ${def}`);
  return def;
}

export function int(v, def = null, key = null) {
  if (v === undefined || v === null || v === '') return def;
  const raw = typeof v === 'number' ? v : Number(str(v, ''));
  if (Number.isInteger(raw) && raw > 0) return raw;
  if (key) console.warn(`Invalid ${key}: expected positive integer, using default ${def}`);
  return def;
}

export function list(v) {
  if (Array.isArray(v)) {
    return v.map((item) => str(item, '')).filter(Boolean);
  }
  const s = str(v, '');
  if (!s) return [];
  return s
    .split(',')
    .map((item) => str(item, ''))
    .filter(Boolean);
}

function validateUrl(raw, fallback, { requireHttps = false, label = 'URL' } = {}) {
  const cleaned = str(raw, '').replace(/\/+$/, '');
  if (!cleaned) return fallback;
  try {
    const parsed = new URL(cleaned);
    if (requireHttps && parsed.protocol !== 'https:') {
      console.warn(`Invalid ${label}: must use https://, using default ${fallback}`);
      return fallback;
    }
    if (!requireHttps && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      console.warn(`Invalid ${label}: must use http:// or https://, using default ${fallback}`);
      return fallback;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    console.warn(`Invalid ${label}: malformed URL, using default ${fallback}`);
    return fallback;
  }
}

/**
 * Loads and validates configuration from environment variables.
 * Never crashes on formatting errors for optional/numeric/boolean fields.
 * @param {Record<string, unknown>} [env=process.env]
 */
export function loadConfig(env = process.env) {
  if (!process.argv.includes('--sidecar')) {
    dotenv.config({ quiet: true });
  }

  const botToken = str(env.BOT_TOKEN, '');
  if (!botToken || botToken === PLACEHOLDER_TOKEN) {
    throw new Error(
      'Missing or placeholder BOT_TOKEN. Set a valid token in .env (from @BotFather).'
    );
  }

  const adminRaw = list(env.ADMIN_IDS);
  const adminIds = adminRaw
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0);
  if (adminRaw.length > 0 && adminIds.length === 0) {
    console.warn('Invalid ADMIN_IDS: no valid numeric Telegram user IDs found, using empty list');
  }

  const healthcheckUrl = validateUrl(env.HEALTHCHECK_URL, null, { label: 'HEALTHCHECK_URL' });
  const healthcheckIntervalSec = int(env.HEALTHCHECK_INTERVAL_SEC, 60, 'HEALTHCHECK_INTERVAL_SEC');
  const minFreeMemMb = int(env.MIN_FREE_MEM_MB, 256, 'MIN_FREE_MEM_MB');
  const maxCpuPercent = Math.min(100, int(env.MAX_CPU_PERCENT, 90, 'MAX_CPU_PERCENT'));
  const minFreeDiskGb = int(env.MIN_FREE_DISK_GB, 5, 'MIN_FREE_DISK_GB');
  const maxDiskPercent = Math.min(100, int(env.MAX_DISK_PERCENT, 90, 'MAX_DISK_PERCENT'));
  const watchProcesses = list(env.WATCH_PROCESSES);

  const wifiPortalUrl = validateUrl(env.WIFI_PORTAL_URL, 'https://192.168.28.1:8090', { label: 'WIFI_PORTAL_URL' });
  const wifiSsid = str(env.WIFI_SSID, '').replace(/[\x00-\x1f\x7f"']/g, '').trim();
  const wifiUsername = str(env.WIFI_USERNAME, '');
  const wifiPassword = env.WIFI_PASSWORD === undefined || env.WIFI_PASSWORD === null ? '' : String(env.WIFI_PASSWORD);
  const wifiAutoLogin = bool(env.WIFI_AUTO_LOGIN, true, 'WIFI_AUTO_LOGIN');

  return {
    botToken,
    adminIds,
    healthcheckUrl,
    healthcheckIntervalSec,
    minFreeMemMb,
    maxCpuPercent,
    minFreeDiskGb,
    maxDiskPercent,
    watchProcesses,
    wifiPortalUrl,
    wifiSsid,
    wifiUsername,
    wifiPassword,
    wifiAutoLogin,
    ffmpegPath: str(env.FFMPEG_PATH, '') || null,
    ffmpegCamera: str(env.FFMPEG_CAMERA, '') || null,
    mediaServerTtlMin: int(env.MEDIA_SERVER_TTL_MIN, 120, 'MEDIA_SERVER_TTL_MIN'),
    mediaInboxDir: path.resolve(str(env.MEDIA_INBOX_DIR, '') || getDefaultMediaInboxDir()),
    cloudflaredPath: str(env.CLOUDFLARED_PATH, '') || null,
    telegramApiRoot: validateUrl(env.TELEGRAM_API_ROOT, 'https://api.telegram.org', {
      requireHttps: true,
      label: 'TELEGRAM_API_ROOT',
    }),
    telegramApiId: int(env.TELEGRAM_API_ID, null, 'TELEGRAM_API_ID'),
    telegramApiHash: str(env.TELEGRAM_API_HASH, '') || null,
  };
}
