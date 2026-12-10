import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { execFile, spawn } from 'node:child_process';
import { formatBytes } from './fileManager.js';
import { formatIST } from '../ui/format.js';
import {
  diagnoseFfmpeg,
  diagnoseFfprobe,
  ensureFfmpegReady,
  formatBinaryError,
  getShortBinaryErrorCode,
  isFfmpegBlocked,
  isFfprobeBlocked,
  isWindowsSecurityBlockError,
  resolveFfmpegBinary,
  resolveFfprobeBinary,
  verifyBinaryWithDetails,
} from './ffmpegSetup.js';
import { getMediaPlayerAppJs, renderMediaDirectoryPage } from './mediaPlayerHtml.js';
import { getBinDir, getBundledAssetPath, getBundledBinDir, getHlsTempDir, getLogFilePath, getThumbsDir, rotateLogAndAppend } from '../paths.js';

const TUNNEL_LOG_PATH = getLogFilePath('media-tunnel.log');
const HLS_LOG_PATH = getLogFilePath('media-hls.log');
const HLS_ROOT_DIR = getHlsTempDir();
const THUMBS_DIR = getThumbsDir();
const THUMBS_MAX_BYTES = 200 * 1024 * 1024;
const HLS_MIN_JS_PATH = getBundledAssetPath(['hls.js', 'dist', 'hls.min.js'], 'hls.min.js');
const INTER_FONT_PATH = getBundledAssetPath(
  ['@fontsource-variable', 'inter', 'files', 'inter-latin-wght-normal.woff2'],
  'inter-latin.woff2'
);
const LEGACY_CLOUDFLARED_PATH = path.join(getBinDir(), 'cloudflared.exe');
const MAX_HISTORY_ENTRIES = 200;

const SYSTEM_FILENAMES = new Set([
  'desktop.ini',
  'thumbs.db',
  '$recycle.bin',
  'ntuser.dat',
  'pagefile.sys',
  'hiberfil.sys',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
};

const LANG_NAMES = {
  eng: 'English',
  en: 'English',
  jpn: 'Japanese',
  ja: 'Japanese',
  hin: 'Hindi',
  hi: 'Hindi',
  spa: 'Spanish',
  es: 'Spanish',
  fre: 'French',
  fra: 'French',
  fr: 'French',
  ger: 'German',
  deu: 'German',
  de: 'German',
  kor: 'Korean',
  ko: 'Korean',
  chi: 'Chinese',
  zho: 'Chinese',
  zh: 'Chinese',
  ita: 'Italian',
  rus: 'Russian',
  por: 'Portuguese',
  ara: 'Arabic',
  tam: 'Tamil',
  tel: 'Telugu',
  mal: 'Malayalam',
};

const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.webm', '.mkv', '.mov', '.avi']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac']);
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg']);
const DIRECT_EXTS = new Set(['.mp4', '.m4v', '.webm', '.mp3', '.wav', '.ogg', '.m4a', '.aac']);

function escapeWebHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getLanIpv4() {
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const info of entries ?? []) {
      if (info.family === 'IPv4' && !info.internal && !info.address.startsWith('169.254.')) {
        return info.address;
      }
    }
  }
  return '127.0.0.1';
}

function appendLog(logPath, text) {
  rotateLogAndAppend(logPath, text);
}

function isHiddenOrSystem(name) {
  const low = name.toLowerCase();
  return name.startsWith('.') || low.endsWith('.part') || SYSTEM_FILENAMES.has(low);
}

function hashFilePath(absPath) {
  return crypto.createHash('sha256').update(absPath.toLowerCase()).digest('hex').slice(0, 16);
}

/**
 * Strips release tags, resolution, codec, and dots/underscores for clean display titles.
 */
export function formatDurationShort(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  if (s <= 0) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(r)}` : `${m}:${p(r)}`;
}

function extractMediaTags(filename) {
  const withoutExt = filename.replace(/\.[^.]+$/, '');
  const tags = [];
  const seen = new Set();
  const pushTag = (t) => {
    const clean = t.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tags.push(clean);
    }
  };

  // Bracketed site/group tags like [SubsPlease], (1080p), [HEVC]
  for (const m of withoutExt.matchAll(/[\[\(]([^\]\)]{2,24})[\]\)]/g)) {
    pushTag(m[1]);
  }
  const knownRe =
    /\b(2160p|4K|1080p|720p|480p|x264|x265|HEVC|H\.?264|H\.?265|AV1|10bit|8bit|WEB-?DL|WEBRip|BluRay|BDRip|HDR|DV|AAC|EAC3|AC3|DTS|FLAC|Dual[\s._-]*Audio|Multi[\s._-]*Audio|Esubs?|ESub)\b/gi;
  for (const m of withoutExt.matchAll(knownRe)) {
    pushTag(m[1].replace(/[._]/g, ' '));
  }
  return tags.slice(0, 6);
}

function formatChannelLayout(channels, layout) {
  if (layout) {
    const low = String(layout).toLowerCase();
    if (low === 'stereo') return '2.0';
    if (low === 'mono') return '1.0';
    if (low.includes('5.1')) return '5.1';
    if (low.includes('7.1')) return '7.1';
  }
  if (channels === 2) return '2.0';
  if (channels === 1) return '1.0';
  if (channels === 6) return '5.1';
  if (channels === 8) return '7.1';
  return channels ? `${channels}ch` : '';
}

const TEXT_SUB_CODECS = new Set([
  'subrip',
  'srt',
  'ass',
  'ssa',
  'mov_text',
  'webvtt',
  'vtt',
  'text',
]);

function parseVttTimestamp(ts) {
  const parts = String(ts).trim().split(':');
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return 0;
}

function formatVttTimestamp(sec) {
  const safe = Math.max(0, Number(sec) || 0);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  const p2 = (n) => String(n).padStart(2, '0');
  const p3 = (n) => String(Math.min(999, Math.max(0, n))).padStart(3, '0');
  return `${p2(h)}:${p2(m)}:${p2(s)}.${p3(ms)}`;
}

function shiftWebVttTimestamps(vttText, offsetSec) {
  if (!offsetSec || offsetSec <= 0) return vttText;
  const blocks = String(vttText).replace(/\r\n/g, '\n').split(/\n{2,}/);
  const out = ['WEBVTT'];
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed || trimmed.startsWith('WEBVTT')) continue;
    const lines = trimmed.split('\n');
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx === -1) continue;
    const m = lines[timeIdx].match(/(\d{1,2}:?\d{2}:\d{2}[.,]\d{3})\s*-->\s*(\d{1,2}:?\d{2}:\d{2}[.,]\d{3})(.*)/);
    if (!m) continue;
    const start = parseVttTimestamp(m[1].replace(',', '.')) - offsetSec;
    const end = parseVttTimestamp(m[2].replace(',', '.')) - offsetSec;
    if (end <= 0) continue;
    const shiftedStart = formatVttTimestamp(Math.max(0, start));
    const shiftedEnd = formatVttTimestamp(end);
    const cueLines = [...lines.slice(0, timeIdx), `${shiftedStart} --> ${shiftedEnd}${m[3] || ''}`, ...lines.slice(timeIdx + 1)];
    out.push(cueLines.join('\n'));
  }
  return out.join('\n\n') + '\n';
}

function formatCleanMediaTitle(filename) {
  const withoutExt = filename.replace(/\.[^.]+$/, '');
  let clean = withoutExt
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/[._]+/g, ' ');

  const tagRegex =
    /\b(2160p|1080p|720p|480p|360p|4k|8k|hdr10\+?|dv|dolby|vision|atmos|x264|x265|h\.?264|h\.?265|hevc|av1|vp9|10bit|8bit|web-?dl|webrip|bluray|bdrip|hdrip|dvdrip|remux|aac|ddp?5\.?1|ac3|dts|flac|msubs?|esubs?|subs?|subbed|dubbed|dual\s*audio|multi|hindi|english|japanese|korean|tamil|telugu|malayalam|(?:moviesmod|mkvcinemas|vegamovies|katmoviehd|filmyzilla|hdhub4u|yts|yify|rarbg|psa|galaxy|pahe|mkvcage|1337x|bolly4u|pagalworld|filmywap|worldfree4u|9xmovies|extramovies|skymovieshd|tamilrockers|isaimini|khatrimaza|fzmovies|todaypk|ssrmovies|uhdmovies|olamovies)(?:\s+(?:org|com|net|in|to|cc|me|info|biz|xyz|club|site|online|live|stream|lol|ws))?)\b/gi;
  clean = clean.replace(tagRegex, ' ').replace(/\s{2,}/g, ' ').trim();
  clean = clean.replace(/(?:\s+(?:org|com|net|in|to|cc|me|info|biz|xyz|club|site|online|live|stream|lol|ws))+$/gi, '').trim();

  // Format S01E01 nicely with a middle dot, preserving episode title after it
  clean = clean.replace(/\s+(S\d{1,2}E\d{1,3})\b/i, (_, ep) => ` · ${ep.toUpperCase()}`);
  clean = clean.replace(/(?:\s+(?:org|com|net|in|to|cc|me|info|biz|xyz|club|site|online|live|stream|lol|ws))+$/gi, '');
  clean = clean.replace(/[-–—\s]+$/g, '').trim();
  return clean || withoutExt;
}

function classifyCloudflareFailure(lines) {
  const joined = lines.join('\n').toLowerCase();
  if (joined.includes('enoent')) {
    return 'cloudflared binary not found';
  }
  if (joined.includes('eacces') || joined.includes('eperm') || joined.includes('access is denied')) {
    return 'cloudflared blocked by permissions or antivirus';
  }
  if (
    joined.includes('timed out') ||
    joined.includes('timeout') ||
    joined.includes('etimedout') ||
    joined.includes('context deadline exceeded')
  ) {
    return 'Tunnel timed out (network may block Cloudflare)';
  }
  if (joined.includes('connection refused') || joined.includes('econnrefused')) {
    return 'Connection refused by Cloudflare';
  }
  if (
    joined.includes('no such host') ||
    joined.includes('enotfound') ||
    joined.includes('getaddrinfo') ||
    joined.includes('lookup ')
  ) {
    return 'Host not reachable (DNS)';
  }
  if (joined.includes('429') || joined.includes('too many requests') || joined.includes('rate limit')) {
    return 'Rate limited by Cloudflare (try again shortly)';
  }
  return 'Tunnel stopped unexpectedly';
}

function checkTcpPort(host, port, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const sock = net.createConnection({ host, port });
    const done = (ok, errMsg = null) => {
      sock.destroy();
      resolve({ ok, ms: Date.now() - started, error: errMsg });
    };
    sock.setTimeout(timeoutMs);
    sock.on('connect', () => done(true));
    sock.on('timeout', () => done(false, 'timeout'));
    sock.on('error', (err) => done(false, err.code || err.message));
  });
}

function cleanupHlsRoot() {
  try {
    if (fs.existsSync(HLS_ROOT_DIR)) {
      fs.rmSync(HLS_ROOT_DIR, { recursive: true, force: true });
    }
  } catch {
    // Ignore cleanup errors
  }
}

const HLS_STORAGE_CAP_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB

function enforceHlsStorageCap(maxBytes = HLS_STORAGE_CAP_BYTES) {
  try {
    if (!fs.existsSync(HLS_ROOT_DIR)) return;
    const dirs = [];
    let total = 0;
    for (const entry of fs.readdirSync(HLS_ROOT_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dirPath = path.join(HLS_ROOT_DIR, entry.name);
      let dirSize = 0;
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(dirPath).mtimeMs;
        for (const f of fs.readdirSync(dirPath, { withFileTypes: true })) {
          if (f.isFile()) {
            try {
              dirSize += fs.statSync(path.join(dirPath, f.name)).size;
            } catch {
              // Ignore
            }
          }
        }
      } catch {
        // Ignore
      }
      total += dirSize;
      if (entry.name !== 'subs') {
        dirs.push({ dirPath, dirSize, mtimeMs });
      }
    }
    if (total <= maxBytes) return;
    dirs.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const d of dirs) {
      if (total <= maxBytes) break;
      try {
        fs.rmSync(d.dirPath, { recursive: true, force: true });
        total -= d.dirSize;
      } catch {
        // Ignore
      }
    }
  } catch {
    // Ignore cap errors
  }
}

function isValidThumbFile(filePath) {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).size > 1024;
  } catch {
    return false;
  }
}

function cleanInvalidThumbsDir() {
  if (!fs.existsSync(THUMBS_DIR)) return;
  try {
    for (const entry of fs.readdirSync(THUMBS_DIR, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = path.join(THUMBS_DIR, entry.name);
      try {
        const st = fs.statSync(full);
        if (entry.name.includes('.tmp.') || st.size <= 1024) {
          fs.unlinkSync(full);
        }
      } catch {}
    }
  } catch {}
}

function enforceThumbsCacheCap(maxBytes = THUMBS_MAX_BYTES) {
  if (!fs.existsSync(THUMBS_DIR)) return;
  try {
    const files = [];
    let total = 0;
    for (const entry of fs.readdirSync(THUMBS_DIR, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = path.join(THUMBS_DIR, entry.name);
      try {
        const st = fs.statSync(full);
        total += st.size;
        files.push({ full, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        // Ignore stat race
      }
    }
    if (total <= maxBytes) return;
    files.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const f of files) {
      if (total <= maxBytes) break;
      try {
        fs.unlinkSync(f.full);
        total -= f.size;
      } catch {
        // Ignore
      }
    }
  } catch {
    // Ignore cap errors
  }
}

function extractEpisodeAndSeason(fileName, segments = []) {
  const sxxeyy = String(fileName || '').match(/\bS(\d{1,2})\s*E(\d{1,3})\b/i);
  if (sxxeyy) {
    const sNum = Number(sxxeyy[1]);
    const eNum = Number(sxxeyy[2]);
    return {
      epLabel: `S${String(sNum).padStart(2, '0')}E${String(eNum).padStart(2, '0')}`,
      seasonLabel: `Season ${sNum}`,
    };
  }
  const ep = String(fileName || '').match(/\b(?:Ep|Episode)[\s._-]*(\d{1,3})\b/i);
  const segSeason = segments.find((s) => /^Season\s+\d+$/i.test(s));
  return {
    epLabel: ep ? `E${String(Number(ep[1])).padStart(2, '0')}` : '',
    seasonLabel: segSeason || '',
  };
}

function findFirstVideoInFolder(dirPath, relBase) {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    let count = 0;
    let totalBytes = 0;
    let firstVideoRel = '';
    for (const entry of entries) {
      if (isHiddenOrSystem(entry.name)) continue;
      const full = path.join(dirPath, entry.name);
      if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext)) {
          count += 1;
          try { totalBytes += fs.statSync(full).size || 0; } catch {}
          if (!firstVideoRel && VIDEO_EXTS.has(ext)) {
            firstVideoRel = `${relBase}/${entry.name}`;
          }
        }
      } else if (entry.isDirectory()) {
        const sub = findFirstVideoInFolder(full, `${relBase}/${entry.name}`);
        count += sub.count;
        totalBytes += sub.totalBytes;
        if (!firstVideoRel && sub.firstVideoRel) {
          firstVideoRel = sub.firstVideoRel;
        }
      }
    }
    return { count, totalBytes, firstVideoRel };
  } catch {
    return { count: 0, totalBytes: 0, firstVideoRel: '' };
  }
}

function readEbmlVintId(buf, pos) {
  if (pos >= buf.length) return null;
  const first = buf[pos];
  let len = 1;
  let mask = 0x80;
  while (len <= 4 && (first & mask) === 0) {
    mask >>= 1;
    len += 1;
  }
  if (len > 4 || pos + len > buf.length) return null;
  let val = 0;
  for (let i = 0; i < len; i++) {
    val = val * 256 + buf[pos + i];
  }
  return { id: val, len };
}

function readEbmlVintSize(buf, pos) {
  if (pos >= buf.length) return null;
  const first = buf[pos];
  let len = 1;
  let mask = 0x80;
  while (len <= 8 && (first & mask) === 0) {
    mask >>= 1;
    len += 1;
  }
  if (len > 8 || pos + len > buf.length) return null;
  let val = first & (mask - 1);
  let allOnes = val === mask - 1;
  for (let i = 1; i < len; i++) {
    val = val * 256 + buf[pos + i];
    if (buf[pos + i] !== 0xff) allOnes = false;
  }
  return { size: allOnes ? -1 : val, len };
}

function parseEbmlDurationFromBuffer(buf) {
  let pos = 0;
  let segmentEnd = buf.length;
  let foundSegment = false;

  while (pos < segmentEnd) {
    const idRes = readEbmlVintId(buf, pos);
    if (!idRes) break;
    const sizeRes = readEbmlVintSize(buf, pos + idRes.len);
    if (!sizeRes) break;
    const dataStart = pos + idRes.len + sizeRes.len;
    const dataEnd = sizeRes.size < 0 ? segmentEnd : Math.min(segmentEnd, dataStart + sizeRes.size);

    if (idRes.id === 0x18538067) {
      // Segment
      foundSegment = true;
      segmentEnd = dataEnd;
      pos = dataStart;
      continue;
    }
    if (idRes.id === 0x1549a966) {
      // Segment -> Info
      let infoPos = dataStart;
      let timecodeScale = 1_000_000;
      let rawDuration = 0;
      while (infoPos < dataEnd) {
        const subId = readEbmlVintId(buf, infoPos);
        if (!subId) break;
        const subSz = readEbmlVintSize(buf, infoPos + subId.len);
        if (!subSz || subSz.size < 0) break;
        const valStart = infoPos + subId.len + subSz.len;
        const valEnd = Math.min(dataEnd, valStart + subSz.size);
        if (valEnd > buf.length) break;

        if (subId.id === 0x2ad7b1 && subSz.size >= 1 && subSz.size <= 8) {
          let sc = 0;
          for (let i = 0; i < subSz.size; i++) sc = sc * 256 + buf[valStart + i];
          if (sc > 0) timecodeScale = sc;
        } else if (subId.id === 0x4489) {
          if (subSz.size === 4) rawDuration = buf.readFloatBE(valStart);
          else if (subSz.size === 8) rawDuration = buf.readDoubleBE(valStart);
        }
        infoPos = valEnd;
      }
      if (Number.isFinite(rawDuration) && rawDuration > 0) {
        return (rawDuration * timecodeScale) / 1_000_000_000;
      }
      return 0;
    }

    if (!foundSegment && idRes.id === 0x1a45dfa3) {
      pos = dataEnd;
      continue;
    }
    if (sizeRes.size < 0) break;
    pos = dataEnd;
  }
  return 0;
}

function parseMp4MvhdDuration(moovBuf) {
  let pos = 0;
  while (pos + 8 <= moovBuf.length) {
    const size = moovBuf.readUInt32BE(pos);
    const type = moovBuf.toString('ascii', pos + 4, pos + 8);
    if (size < 8) break;
    if (type === 'mvhd') {
      const payload = pos + 8;
      if (payload + 20 > moovBuf.length) break;
      const version = moovBuf[payload];
      if (version === 0 && payload + 20 <= moovBuf.length) {
        const timescale = moovBuf.readUInt32BE(payload + 12);
        const duration = moovBuf.readUInt32BE(payload + 16);
        return timescale > 0 ? duration / timescale : 0;
      }
      if (version === 1 && payload + 32 <= moovBuf.length) {
        const timescale = moovBuf.readUInt32BE(payload + 20);
        const duration = Number(moovBuf.readBigUInt64BE(payload + 24));
        return timescale > 0 ? duration / timescale : 0;
      }
      break;
    }
    pos += size;
  }
  return 0;
}

function readMediaDurationNode(absPath) {
  let fd = null;
  try {
    const st = fs.statSync(absPath);
    const ext = path.extname(absPath).toLowerCase();
    fd = fs.openSync(absPath, 'r');

    if (ext === '.mkv' || ext === '.webm') {
      const readLen = Math.min(st.size, 4 * 1024 * 1024);
      const buf = Buffer.allocUnsafe(readLen);
      const bytesRead = fs.readSync(fd, buf, 0, readLen, 0);
      return parseEbmlDurationFromBuffer(buf.subarray(0, bytesRead));
    }

    if (ext === '.mp4' || ext === '.m4v' || ext === '.mov') {
      const hdr = Buffer.allocUnsafe(16);
      let offset = 0;
      while (offset + 8 <= st.size) {
        const r = fs.readSync(fd, hdr, 0, 16, offset);
        if (r < 8) break;
        let boxSize = hdr.readUInt32BE(0);
        const boxType = hdr.toString('ascii', 4, 8);
        let headerLen = 8;
        if (boxSize === 1 && r === 16) {
          boxSize = Number(hdr.readBigUInt64BE(8));
          headerLen = 16;
        } else if (boxSize === 0) {
          boxSize = st.size - offset;
        }
        if (boxSize < headerLen) break;
        if (boxType === 'moov') {
          const payloadSize = Math.min(boxSize - headerLen, 8 * 1024 * 1024);
          const moovBuf = Buffer.allocUnsafe(payloadSize);
          const got = fs.readSync(fd, moovBuf, 0, payloadSize, offset + headerLen);
          return parseMp4MvhdDuration(moovBuf.subarray(0, got));
        }
        offset += boxSize;
      }
    }
  } catch {
    // Ignore parse failure
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore
      }
    }
  }
  return 0;
}

function logAudioEvent(msg) {
  const line = `[audio] ${msg}`;
  console.log(line);
  appendLog(HLS_LOG_PATH, line);
}

function extractLastStderrLines(errBuf = '', maxLines = 40) {
  const lines = String(errBuf || '')
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter(Boolean);
  return lines.slice(-maxLines);
}

function extractFirstErrorLine(errBuf = '') {
  const lines = extractLastStderrLines(errBuf, 40);
  const errLine = lines.find((l) =>
    /error|failed|invalid|unable|cannot|not found|denied|no such|mismatch|conversion|unsupported|corrupt/i.test(l)
  );
  return (errLine || lines[0] || '').trim().slice(0, 160);
}

function classifyFfmpegAudioError(errBuf = '', err = null, timedOut = false) {
  if (timedOut) {
    return { code: 'STREAM_TIMEOUT', message: 'Stream took too long' };
  }
  const msg = String(err?.message || '') + '\n' + String(errBuf || '');
  if (isFfmpegBlocked() || /EACCES|EPERM|access is denied|blocked/i.test(msg)) {
    return { code: 'FFMPEG_BLOCKED', message: 'ffmpeg is blocked by Windows Security' };
  }
  if (/ENOENT|not found|not available/i.test(msg)) {
    return { code: 'FFMPEG_MISSING', message: 'ffmpeg is not installed' };
  }
  const firstErr = extractFirstErrorLine(errBuf) || (err?.message ? String(err.message).slice(0, 160) : '');
  if (/Invalid data|Decoder|Could not find codec|Unsupported codec|Stream map|matches no streams|Error while decoding/i.test(msg)) {
    return {
      code: 'AUDIO_DECODE_FAILED',
      message: firstErr ? `Audio decode failed: ${firstErr}` : "This audio track can't be decoded",
    };
  }
  return {
    code: 'HLS_FAILED',
    message: firstErr ? `ffmpeg error: ${firstErr}` : 'Could not start audio stream',
  };
}

/**
 * Read-only, token-gated LAN + Cloudflare Quick Tunnel Media Server
 * with ffprobe audio discovery, single-job HLS transcoding, and server-side watch history.
 */
export class MediaServer {
  constructor({
    ttlMin = 120,
    cloudflaredPath = null,
    fileManager = null,
    taskManager = null,
    store = null,
  } = {}) {
    this.ttlMin = ttlMin;
    this.cloudflaredPath = cloudflaredPath;
    this.fileManager = fileManager;
    this.taskManager = taskManager;
    this.store = store;

    this.server = null;
    this.tunnelProc = null;
    this.activeHlsJob = null;
    this.prepareHlsJob = null;
    this._fileIdMap = new Map();
    this._loggedApiErrors = new Set();
    this._appJs = getMediaPlayerAppJs();
    try {
      new vm.Script(this._appJs);
    } catch (err) {
      const msg = `[media-server] Client script syntax error: ${err?.message || err}`;
      console.error(msg);
      appendLog(HLS_LOG_PATH, msg);
    }
    this.stopping = false;
    this.tunnelStatusCallback = null;

    this.sessions = new Map();
    this.sessionsByToken = new Map();
    this.lastSessionId = null;

    this.lanIp = null;
    this.port = null;
    this.tunnelOrigin = null;
    this.tunnelProvider = null;
    this.tunnelError = null;
    this.tunnelStatus = null;
    this.lastDiagnostics = null;
    this.probeCache = new Map();
    this.detectedEncoders = null;
    this.supportsReadrate = true;
    this._thumbStates = new Map();
    this._thumbHighQueue = [];
    this._thumbLowQueue = [];
    this._thumbRunning = 0;
    this._hlsStartingCount = 0;
    cleanInvalidThumbsDir();
    this.hlsIdleTimer = null;

    cleanupHlsRoot();
    this.#cleanupLegacyCloudflared();
    void this.#cleanupLeftoverCloudflared();
  }

  get rootReal() {
    return this.#getPrimarySession()?.rootReal || null;
  }

  #getPrimarySession() {
    if (this.lastSessionId && this.sessions.has(this.lastSessionId)) {
      return this.sessions.get(this.lastSessionId);
    }
    let latest = null;
    for (const s of this.sessions.values()) {
      latest = s;
    }
    return latest;
  }

  #countFolderStats(dirPath) {
    let fileCount = 0;
    let totalBytes = 0;
    const stack = [dirPath];
    while (stack.length > 0) {
      const cur = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (isHiddenOrSystem(entry.name)) continue;
        const full = path.join(cur, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else {
          fileCount += 1;
          try {
            totalBytes += fs.statSync(full).size || 0;
          } catch {}
        }
      }
    }
    return { fileCount, totalBytes };
  }

  isRunning() {
    return Boolean(this.server && this.sessions.size > 0);
  }

  getSessionCount() {
    return this.sessions.size;
  }

  #formatSessionStatus(session) {
    if (!session || !this.server) {
      return { running: false, runningCount: this.sessions.size };
    }
    const localUrl = `http://${this.lanIp}:${this.port}/${session.token}/`;
    const publicUrl = this.tunnelOrigin ? `${this.tunnelOrigin}/${session.token}/` : null;
    return {
      running: true,
      id: session.id,
      sessionId: session.id,
      folderName: session.folderName,
      displayName: session.displayName,
      rootPath: session.rootReal,
      fileCount: session.fileCount,
      totalBytes: session.totalBytes || 0,
      localUrl,
      publicUrl,
      tunnelProvider: this.tunnelProvider,
      tunnelError: this.tunnelError,
      tunnelStatus: this.tunnelStatus,
      ffmpegBlocked: isFfmpegBlocked(),
      lastDiagnostics: this.lastDiagnostics,
      startedAt: session.startedAt,
      expiresAt: session.expiresAt,
      noExpiry: Boolean(session.noExpiry),
      actor: session.actor,
      runningCount: this.sessions.size,
    };
  }

  listSessions() {
    if (!this.server) return [];
    const list = Array.from(this.sessions.values()).map((s) => this.#formatSessionStatus(s));
    list.sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
    return list;
  }

  getStatus(sessionId = null) {
    if (!this.server || this.sessions.size === 0) {
      return { running: false, runningCount: 0 };
    }
    if (sessionId) {
      const target = this.sessions.get(sessionId);
      return target ? this.#formatSessionStatus(target) : { running: false, runningCount: this.sessions.size };
    }
    return this.#formatSessionStatus(this.#getPrimarySession());
  }

  async start(folderOrOpts, maybeOpts = {}) {
    const opts =
      typeof folderOrOpts === 'object' && folderOrOpts !== null
        ? folderOrOpts
        : { folder: folderOrOpts, ...maybeOpts };
    const folderPath = opts.folder;
    const ttlMinutes = Number.isInteger(opts.ttlMinutes) && opts.ttlMinutes > 0
      ? opts.ttlMinutes
      : this.ttlMin;
    const actor = opts.actor ?? 'admin';
    const onStatusUpdate = opts.onStatusUpdate ?? null;

    const safeRoot = this.fileManager
      ? this.fileManager.validatePath(folderPath)
      : fs.realpathSync(path.resolve(folderPath));
    if (!fs.statSync(safeRoot).isDirectory()) {
      throw new Error('Selected path is not a folder.');
    }

    // Reuse existing session if this exact folder is already hosted
    for (const existing of this.sessions.values()) {
      if (existing.rootReal === safeRoot) {
        if (onStatusUpdate) existing.onStatusUpdate = onStatusUpdate;
        this.lastSessionId = existing.id;
        return this.#formatSessionStatus(existing);
      }
    }

    const needBoot = !this.server;
    if (needBoot) {
      this.lanIp = getLanIpv4();
      this.tunnelOrigin = null;
      this.tunnelProvider = null;
      this.tunnelError = null;
      this.tunnelStatus = '🔗 Starting Cloudflare tunnel…';
      this.lastDiagnostics = null;
      this.stopping = false;

      const server = http.createServer((req, res) => {
        void this.#handleRequest(req, res);
      });

      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '0.0.0.0', () => {
          server.removeListener('error', reject);
          resolve();
        });
      });

      this.server = server;
      const addr = server.address();
      this.port = typeof addr === 'object' && addr ? addr.port : 0;
    }

    const id = crypto.randomBytes(6).toString('hex');
    const folderName = path.basename(safeRoot) || safeRoot;
    const displayName = folderName.replace(/[._]+/g, ' ').trim() || folderName;
    const token = crypto.randomBytes(24).toString('base64url');
    const startedAt = new Date();
    const expiresAt = new Date(startedAt.getTime() + ttlMinutes * 60_000);
    const ttlTimer = setTimeout(() => {
      void this.stopSession(id, { actor: 'ttl_expiry' });
    }, ttlMinutes * 60_000);
    ttlTimer.unref?.();

    const folderStats = this.#countFolderStats(safeRoot);
    const session = {
      id,
      rootReal: safeRoot,
      folderName,
      displayName,
      fileCount: folderStats.fileCount,
      totalBytes: folderStats.totalBytes,
      token,
      startedAt,
      expiresAt,
      noExpiry: false,
      ttlTimer,
      actor,
      onStatusUpdate,
      hlsJobIds: new Set(),
    };

    this.sessions.set(id, session);
    this.sessionsByToken.set(token, session);
    this.lastSessionId = id;
    if (onStatusUpdate) this.tunnelStatusCallback = onStatusUpdate;

    this.taskManager?.recordAudit(actor, 'media:start', `Started hosting "${folderName}"`);
    if (needBoot) {
      void ensureFfmpegReady();
      void this.#startCloudflareTunnel(onStatusUpdate);
    }
    void this.#pregenerateSessionThumbs(session);
    return this.#formatSessionStatus(session);
  }

  extendTtl(minutes = 120, { actor = 'admin', sessionId = null } = {}) {
    if (!this.server || this.sessions.size === 0) return null;
    const session = sessionId ? this.sessions.get(sessionId) : this.#getPrimarySession();
    if (!session) return null;

    if (minutes === null || minutes === 'forever' || Number(minutes) <= 0) {
      if (session.ttlTimer) {
        clearTimeout(session.ttlTimer);
        session.ttlTimer = null;
      }
      session.expiresAt = null;
      session.noExpiry = true;
      this.taskManager?.recordAudit(actor, 'media:extend', `Set "${session.folderName}" to no expiry`);
      return this.#formatSessionStatus(session);
    }

    const clampedMin = Math.max(1, Math.min(4320, Math.round(Number(minutes) || 120)));
    const addMs = clampedMin * 60_000;
    const baseMs = Math.max(Date.now(), session.expiresAt ? session.expiresAt.getTime() : Date.now());
    const nextExpiry = new Date(baseMs + addMs);
    session.expiresAt = nextExpiry;
    session.noExpiry = false;

    if (session.ttlTimer) {
      clearTimeout(session.ttlTimer);
    }
    const remainingMs = Math.max(1000, nextExpiry.getTime() - Date.now());
    session.ttlTimer = setTimeout(() => {
      void this.stopSession(session.id, { actor: 'ttl_expiry' });
    }, remainingMs);
    session.ttlTimer.unref?.();

    this.taskManager?.recordAudit(
      actor,
      'media:extend',
      `Extended "${session.folderName}" +${clampedMin}m (until ${nextExpiry.toISOString()})`
    );
    return this.#formatSessionStatus(session);
  }

  async #shutdownSharedInfra() {
    this.stopping = true;
    this.#stopHlsJob();
    cleanupHlsRoot();

    if (this.tunnelProc) {
      try {
        this.tunnelProc.kill('SIGKILL');
      } catch {
        // Ignore
      }
      this.tunnelProc = null;
    }
    this.#saveCloudflaredPid(null);
    this.tunnelStatusCallback = null;

    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise((resolve) => {
        srv.close(() => resolve());
        srv.closeAllConnections?.();
      });
    }

    this.port = null;
    this.tunnelOrigin = null;
    this.tunnelProvider = null;
    this.tunnelError = null;
    this.tunnelStatus = null;
    this.antivirusBlocked = false;
    this.lastDiagnostics = null;
    this.probeCache = new Map();
    this.detectedEncoders = null;
    this.supportsReadrate = true;
    this._thumbStates = new Map();
    this._thumbHighQueue = [];
    this._thumbLowQueue = [];
    this._thumbRunning = 0;
    this._hlsStartingCount = 0;
    cleanInvalidThumbsDir();
    this.hlsIdleTimer = null;
    this.lastSessionId = null;
  }

  async stopSession(sessionId, { actor = 'admin' } = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) return false;

    if (session.ttlTimer) {
      clearTimeout(session.ttlTimer);
      session.ttlTimer = null;
    }
    if (this.activeHlsJob && session.hlsJobIds.has(this.activeHlsJob.jobId)) {
      this.#stopHlsJob();
    }
    for (const jobId of session.hlsJobIds) {
      try {
        fs.rmSync(path.join(HLS_ROOT_DIR, jobId), { recursive: true, force: true });
      } catch {}
    }

    this.sessions.delete(session.id);
    this.sessionsByToken.delete(session.token);
    if (this.lastSessionId === session.id) {
      this.lastSessionId = this.#getPrimarySession()?.id || null;
    }

    this.taskManager?.recordAudit(actor, 'media:stop', `Stopped hosting "${session.folderName}"`);

    if (this.sessions.size === 0) {
      await this.#shutdownSharedInfra();
    }
    return true;
  }

  async stopAll({ actor = 'admin' } = {}) {
    const names = Array.from(this.sessions.values()).map((s) => s.folderName);
    for (const s of this.sessions.values()) {
      if (s.ttlTimer) {
        clearTimeout(s.ttlTimer);
        s.ttlTimer = null;
      }
    }
    this.sessions.clear();
    this.sessionsByToken.clear();
    await this.#shutdownSharedInfra();
    if (names.length > 0) {
      this.taskManager?.recordAudit(
        actor,
        'media:stop_all',
        `Stopped all (${names.length}): ${names.map((n) => `"${n}"`).join(', ')}`
      );
    }
  }

  async stop({ actor = 'admin', sessionId = null } = {}) {
    if (sessionId) {
      return this.stopSession(sessionId, { actor });
    }
    return this.stopAll({ actor });
  }

  async #handleRequest(req, res) {
    let reqUrl;
    try {
      reqUrl = new URL(req.url, 'http://localhost');
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    const firstSeg = reqUrl.pathname.split('/')[1] || '';
    const session = firstSeg ? this.sessionsByToken.get(firstSeg) : null;
    if (!session) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    const prefix = `/${session.token}`;
    if (reqUrl.pathname === prefix) {
      res.writeHead(302, { Location: `${prefix}/` });
      res.end();
      return;
    }
    if (!reqUrl.pathname.startsWith(`${prefix}/`)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    const subPath = reqUrl.pathname.slice(prefix.length);

    // Local hls.js bundle
    if (subPath === '/assets/hls.min.js') {
      if (!fs.existsSync(HLS_MIN_JS_PATH)) {
        res.writeHead(404);
        res.end('hls.min.js not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
      fs.createReadStream(HLS_MIN_JS_PATH).pipe(res);
      return;
    }

    // Local Inter variable font
    if (subPath === '/assets/inter-latin.woff2') {
      if (!fs.existsSync(INTER_FONT_PATH)) {
        res.writeHead(404);
        res.end('Font not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'font/woff2',
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
      fs.createReadStream(INTER_FONT_PATH).pipe(res);
      return;
    }

    // Client application script
    if (subPath === '/app.js' && (req.method === 'GET' || req.method === 'HEAD')) {
      const js = this._appJs || getMediaPlayerAppJs();
      this.#sendCompressed(
        req,
        res,
        200,
        {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache',
        },
        js
      );
      return;
    }

    // API routes (always return JSON on error, never HTML)
    if (subPath.startsWith('/api/')) {
      try {
        if (subPath === '/api/thumb' && req.method === 'GET') {
          await this.#handleThumbApi(session, reqUrl, res, req);
          return;
        }
        if (subPath === '/api/play' && req.method === 'GET') {
          await this.#handlePlayApi(session, reqUrl, res, req);
          return;
        }
        if (subPath === '/api/files' && req.method === 'GET') {
          await this.#handleFilesApi(session, reqUrl, res, req);
          return;
        }
        if (subPath === '/api/probe' && req.method === 'GET') {
          await this.#handleProbeApi(session, reqUrl, res, req);
          return;
        }
        if (subPath === '/api/subtitle' && req.method === 'GET') {
          await this.#handleSubtitleApi(session, reqUrl, res);
          return;
        }
        if (subPath === '/api/timing' && req.method === 'POST') {
          let body = '';
          for await (const c of req) {
            body += c;
            if (body.length > 2048) break;
          }
          const trimmed = body.trim();
          appendLog(HLS_LOG_PATH, `[client-timing] ${trimmed}`);
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed && parsed.event === 'audio_switch') {
              logAudioEvent(
                `switch fileId=${parsed.fileId || 'n/a'} requested=${parsed.requestedIndex} server=${parsed.serverIndex ?? 'n/a'} result=${parsed.result || 'unknown'}`
              );
            }
          } catch {}
          this.#sendJson(res, 200, { ok: true }, req);
          return;
        }
        if (subPath === '/api/hls/start' && req.method === 'GET') {
          await this.#handleHlsStartApi(session, reqUrl, res, req);
          return;
        }
        if (subPath === '/api/audio/prepare' && req.method === 'POST') {
          await this.#handleAudioPrepareApi(session, reqUrl, res, req);
          return;
        }
        if (subPath === '/api/audio/prepare/status' && req.method === 'GET') {
          this.#handleAudioPrepareStatusApi(reqUrl, res, req);
          return;
        }
        if (subPath === '/api/hls/stop' && req.method === 'POST') {
          await this.#stopHlsJob();
          this.#sendJson(res, 200, { ok: true }, req);
          return;
        }
        if (subPath.startsWith('/api/hls/files/') && (req.method === 'GET' || req.method === 'HEAD')) {
          this.#handleHlsFileServe(subPath.slice('/api/hls/files/'.length), req, res);
          return;
        }
        if (subPath === '/api/progress') {
          if (req.method === 'GET') {
            this.#handleGetProgress(session, reqUrl, res);
            return;
          }
          if (req.method === 'POST') {
            await this.#handlePostProgress(session, req, res);
            return;
          }
        }
        if (subPath === '/api/history' && req.method === 'GET') {
          this.#handleGetHistory(session, reqUrl, res);
          return;
        }
        if (subPath === '/api/history/remove' && req.method === 'POST') {
          await this.#handleRemoveHistory(session, req, res);
          return;
        }
        if (subPath === '/api/history/clear' && req.method === 'POST') {
          this.store?.set('mediaHistory', []);
          this.#sendJson(res, 200, { ok: true });
          return;
        }
        this.#sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'Unknown API endpoint' } }, req);
        return;
      } catch (err) {
        const msg = err?.message || 'Internal server error';
        const errKey = `${subPath}:${msg}`;
        if (!this._loggedApiErrors.has(errKey)) {
          this._loggedApiErrors.add(errKey);
          console.error(`[media-api] ${subPath} failed: ${msg}`);
          appendLog(HLS_LOG_PATH, `[media-api] ${subPath} stack=${err?.stack || msg}`);
        }
        if (!res.headersSent) {
          this.#sendJson(res, 500, { ok: false, error: { code: 'INTERNAL_ERROR', message: msg } }, req);
        }
        return;
      }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain' });
      res.end('Method Not Allowed');
      return;
    }

    const resolved = this.#resolveSafePath(session, subPath.slice(1));
    if (!resolved.ok) {
      res.writeHead(resolved.code, { 'Content-Type': 'text/plain' });
      res.end(resolved.msg);
      return;
    }

    const stat = fs.statSync(resolved.realPath);
    if (stat.isDirectory()) {
      this.#serveDirectory(session, resolved.realPath, resolved.segments, res, req);
      return;
    }

    const download = reqUrl.searchParams.get('download') === '1';
    let mediaDuration = 0;
    if (!download) {
      const ext = path.extname(resolved.realPath).toLowerCase();
      if (VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext)) {
        const meta = await this.#probeFile(resolved.realPath);
        mediaDuration = meta.totalDuration || meta.duration || 0;
      }
    }
    this.#serveFile(resolved.realPath, stat, req, res, download, mediaDuration);
  }

  #resolveSafePath(session, relEncoded) {
    let relDecoded;
    try {
      relDecoded = decodeURIComponent(relEncoded);
    } catch {
      return { ok: false, code: 400, msg: 'Invalid path' };
    }

    if (relDecoded.includes('\0') || relDecoded.includes('..')) {
      return { ok: false, code: 403, msg: 'Forbidden' };
    }

    const segments = relDecoded.split('/').filter(Boolean);
    if (segments.some((s) => isHiddenOrSystem(s))) {
      return { ok: false, code: 404, msg: 'Not Found' };
    }

    const candidate = path.resolve(session.rootReal, ...segments);
    let realTarget;
    try {
      realTarget = fs.realpathSync(candidate);
    } catch {
      return { ok: false, code: 404, msg: 'Not Found' };
    }

    const relCheck = path.relative(session.rootReal.toLowerCase(), realTarget.toLowerCase());
    if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      return { ok: false, code: 403, msg: 'Forbidden' };
    }

    return { ok: true, realPath: realTarget, segments };
  }

  #sanitizeSavedProgress(saved, knownDur = 0) {
    if (!saved || saved.finished) return null;
    const dur = knownDur > 0 ? knownDur : Number(saved.duration) || 0;
    const pos = Number(saved.position) || 0;
    if (pos <= 5 || (dur > 0 && (pos > dur || pos >= dur * 0.95))) {
      return null;
    }
    return {
      position: pos,
      duration: dur,
      audioTrack: Number(saved.audioTrack) || 0,
      subtitleTrack: saved.subtitleTrack !== undefined ? Number(saved.subtitleTrack) : -1,
    };
  }

  #canDirectPlay(realPath, meta, audioIdx = 0, ffmpegAvailable = true) {
    if (!ffmpegAvailable) return true;
    if (meta.audioTracks.length >= 2) return false;
    const defaultTrack = meta.audioTracks.find((t) => t.isDefault) || meta.audioTracks[0];
    const defaultIdx = defaultTrack ? defaultTrack.audioIndex : 0;
    if (audioIdx !== defaultIdx) return false;
    const ext = path.extname(realPath).toLowerCase();
    if (!DIRECT_EXTS.has(ext)) return false;
    const audioCodec = meta.audioTracks[0]?.codec_name || null;
    const audioOk = !audioCodec || ['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(audioCodec);
    const is8BitH264 =
      meta.videoCodec === 'h264' &&
      (!meta.videoPixFmt || meta.videoPixFmt === 'yuv420p') &&
      !String(meta.videoProfile || '').includes('10');
    const videoOk =
      !meta.videoCodec || is8BitH264 || ['vp8', 'vp9', 'av1'].includes(meta.videoCodec);
    return videoOk && audioOk && meta.audioTracks.length <= 1;
  }

  #validateAudioIndex(meta, rawVal) {
    const tracks = Array.isArray(meta?.audioTracks) ? meta.audioTracks : [];
    const num = Number(rawVal);
    if (tracks.length === 0 || !Number.isInteger(num) || num < 0 || num >= tracks.length) {
      const displayNum = Number.isInteger(num) ? num + 1 : String(rawVal ?? '');
      return {
        ok: false,
        error: { code: 'INVALID_AUDIO_INDEX', message: `Audio track ${displayNum} doesn't exist in this file` },
      };
    }
    return { ok: true, audioIndex: num };
  }

  #resolveAudioSelection(meta, requestedAudio) {
    const tracks = Array.isArray(meta?.audioTracks) ? meta.audioTracks : [];
    if (tracks.length === 0) {
      return { audioIndex: 0, track: { audioIndex: 0, language: 'und', title: null, codec: null } };
    }
    const num = Number(requestedAudio);
    let chosen = Number.isInteger(num) && num >= 0 && num < tracks.length ? tracks[num] : null;
    if (!chosen) {
      chosen = tracks.find((t) => t.isDefault) || tracks[0];
    }
    return {
      audioIndex: chosen.audioIndex,
      track: chosen,
    };
  }

  #resolveFileParam(session, fileParam) {
    const raw = String(fileParam || '');
    const mappedRel = this._fileIdMap.get(`${session.id}:${raw}`);
    const resolved = this.#resolveSafePath(session, mappedRel || raw);
    if (resolved.ok) {
      const fid = hashFilePath(resolved.realPath);
      const rel = path.relative(session.rootReal, resolved.realPath).split(path.sep).join('/');
      this._fileIdMap.set(`${session.id}:${fid}`, rel);
      resolved.fileId = fid;
      resolved.relPath = rel;
    }
    return resolved;
  }

  async #handlePlayApi(session, reqUrl, res, req = null) {
    const rel = reqUrl.searchParams.get('file') || '';
    const resolved = this.#resolveFileParam(session, rel);
    if (!resolved.ok) {
      this.#sendJson(res, resolved.code, { ok: false, error: resolved.msg }, req);
      return;
    }

    const [meta, ffmpegBin] = await Promise.all([
      this.#probeFile(resolved.realPath),
      resolveFfmpegBinary(),
    ]);
    const ffmpegBlocked = isFfmpegBlocked();
    const ffmpegAvailable = Boolean(ffmpegBin) && !ffmpegBlocked;
    const ffmpegError = ffmpegBlocked
      ? 'ffmpeg is blocked by Windows Security'
      : (!ffmpegBin ? 'ffmpeg is not installed' : null);
    const totalDuration = meta.totalDuration || meta.duration || 0;

    const fileHash = hashFilePath(resolved.realPath);
    const history = this.store?.get('mediaHistory', []) ?? [];
    const rawSaved = history.find((h) => h.fileHash === fileHash) ?? null;
    const saved = this.#sanitizeSavedProgress(rawSaved, totalDuration);

    const hasAudioParam = reqUrl.searchParams.has('audio');
    const hasStartParam = reqUrl.searchParams.has('start');
    if (hasAudioParam) {
      const check = this.#validateAudioIndex(meta, reqUrl.searchParams.get('audio'));
      if (!check.ok) {
        logAudioEvent(`play fileId=${fileHash} requestedAudio=${reqUrl.searchParams.get('audio')} error=${check.error.code}`);
        this.#sendJson(res, 400, { ok: false, fileId: fileHash, error: check.error }, req);
        return;
      }
    }
    const defaultTrack = meta.audioTracks.find((t) => t.isDefault) || meta.audioTracks[0];
    const rawRequestedAudio = hasAudioParam
      ? reqUrl.searchParams.get('audio')
      : (saved?.audioTrack ?? defaultTrack?.audioIndex ?? 0);
    const { audioIndex: audioIdx, track: chosenTrack } = this.#resolveAudioSelection(meta, rawRequestedAudio);
    const requestedStart = Math.max(
      0,
      Math.floor(Number(hasStartParam ? reqUrl.searchParams.get('start') : saved?.position ?? 0) || 0)
    );
    const safeStart =
      totalDuration > 0 && requestedStart >= totalDuration * 0.95 ? 0 : requestedStart;

    const directPlay = this.#canDirectPlay(resolved.realPath, meta, audioIdx, ffmpegAvailable);
    const audioTrackInfo = {
      audioIndex: audioIdx,
      language: chosenTrack?.language || 'und',
      title: chosenTrack?.title || null,
      codec: chosenTrack?.codec || chosenTrack?.codec_name || null,
    };
    const basePayload = {
      ok: true,
      fileId: fileHash,
      ffmpegAvailable,
      ffmpegError,
      ffprobeAvailable: meta.ffprobeAvailable !== false,
      ffprobeError: meta.ffprobeError || null,
      duration: meta.duration,
      totalDuration,
      videoCodec: meta.videoCodec,
      audioTracks: meta.audioTracks,
      audioTrack: audioTrackInfo,
      subtitleTracks: meta.subtitleTracks || [],
      directPlay,
      startOffset: directPlay ? 0 : safeStart,
      playlistUrl: null,
      progress: saved,
    };

    logAudioEvent(
      `play fileId=${fileHash} audioIndex=${audioIdx} start=${safeStart} mode=${directPlay ? 'direct' : 'HLS'} lang=${audioTrackInfo.language} codec=${audioTrackInfo.codec || 'unknown'}`
    );

    if (directPlay || !ffmpegAvailable) {
      await this.#stopHlsJob();
      if (!directPlay && !ffmpegAvailable) {
        this.#sendJson(res, 200, {
          ...basePayload,
          ok: false,
          error: { code: ffmpegBlocked ? 'FFMPEG_BLOCKED' : 'FFMPEG_MISSING', message: ffmpegError },
        }, req);
        return;
      }
      this.#sendJson(res, 200, basePayload, req);
      return;
    }

    const hlsRes = await this.#ensureHlsJob(session, ffmpegBin, resolved.realPath, meta, audioIdx, safeStart);
    if (!hlsRes.ok) {
      logAudioEvent(`play-failed fileId=${fileHash} audioIndex=${audioIdx} error=${hlsRes.error?.code || 'HLS_FAILED'}`);
      if (meta.audioTracks.length >= 2) {
        this.#sendJson(res, 500, {
          ...basePayload,
          ok: false,
          directPlay: false,
          error: hlsRes.error || { code: 'HLS_FAILED', message: 'Could not start HLS stream' },
        }, req);
        return;
      }
      this.#sendJson(res, 200, { ...basePayload, directPlay: true, startOffset: 0 }, req);
      return;
    }

    this.#sendJson(
      res,
      200,
      {
        ...basePayload,
        directPlay: false,
        playlistUrl: hlsRes.playlistUrl,
        startOffset: safeStart,
      },
      req
    );
  }

  async #handleProbeApi(session, reqUrl, res, req = null) {
    const rel = reqUrl.searchParams.get('file') || '';
    const resolved = this.#resolveFileParam(session, rel);
    if (!resolved.ok) {
      this.#sendJson(res, resolved.code, { ok: false, error: resolved.msg }, req);
      return;
    }

    const [meta, ffmpegBin] = await Promise.all([
      this.#probeFile(resolved.realPath),
      resolveFfmpegBinary(),
    ]);
    const ffmpegBlocked = isFfmpegBlocked();
    const ffmpegAvailable = Boolean(ffmpegBin) && !ffmpegBlocked;
    const ffmpegError = ffmpegBlocked
      ? 'ffmpeg is blocked by Windows Security'
      : (!ffmpegBin ? 'ffmpeg is not installed' : null);
    const totalDuration = meta.totalDuration || meta.duration || 0;
    const directPlay = this.#canDirectPlay(resolved.realPath, meta, 0, ffmpegAvailable);

    const fileHash = hashFilePath(resolved.realPath);
    const history = this.store?.get('mediaHistory', []) ?? [];
    const saved = this.#sanitizeSavedProgress(
      history.find((h) => h.fileHash === fileHash) ?? null,
      totalDuration
    );

    this.#sendJson(res, 200, {
      ok: true,
      fileId: fileHash,
      ffmpegAvailable,
      ffmpegError,
      ffprobeAvailable: meta.ffprobeAvailable !== false,
      ffprobeError: meta.ffprobeError || null,
      duration: meta.duration,
      totalDuration,
      videoCodec: meta.videoCodec,
      audioTracks: meta.audioTracks,
      subtitleTracks: meta.subtitleTracks || [],
      directPlay,
      progress: saved,
    }, req);
  }

  async #probeFile(absPath) {
    let cacheKey = null;
    try {
      const st = fs.statSync(absPath);
      cacheKey = `${absPath}|${st.mtimeMs}|${st.size}`;
      const cached = this.probeCache.get(cacheKey);
      if (cached) return cached;
    } catch {
      // Ignore stat error
    }

    const ffprobeBin = await resolveFfprobeBinary();
    if (!ffprobeBin) {
      const reason = isFfprobeBlocked() || isFfmpegBlocked()
        ? 'Windows Security is blocking ffprobe.exe (Smart App Control or antivirus). Allow it in Windows Security → Protection history.'
        : 'ffprobe not found. Install with: winget install --id Gyan.FFmpeg -e';
      appendLog(HLS_LOG_PATH, `[ffprobe] unavailable: ${reason}`);
      const nodeDur = readMediaDurationNode(absPath);
      const fallback = {
        duration: Math.round(nodeDur),
        totalDuration: nodeDur,
        videoCodec: null,
        videoPixFmt: null,
        videoProfile: null,
        audioTracks: [],
        subtitleTracks: [],
        ffprobeAvailable: false,
        ffprobeError: reason,
      };
      if (cacheKey && nodeDur > 0) {
        if (this.probeCache.size >= 500) this.probeCache.clear();
        this.probeCache.set(cacheKey, fallback);
      }
      return fallback;
    }

    const probeStarted = Date.now();
    return new Promise((resolve) => {
      const makeFallback = (reason) => {
        const nodeDur = readMediaDurationNode(absPath);
        return {
          duration: Math.round(nodeDur),
          totalDuration: nodeDur,
          videoCodec: null,
          videoPixFmt: null,
          videoProfile: null,
          audioTracks: [],
          subtitleTracks: [],
          ffprobeAvailable: false,
          ffprobeError: reason,
        };
      };
      try {
        const proc = execFile(
          ffprobeBin,
          ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', absPath],
          { windowsHide: true, timeout: 15_000, maxBuffer: 10 * 1024 * 1024 },
          (err, stdout, stderr) => {
            if (err) {
              const code = getShortBinaryErrorCode(err);
              appendLog(
                HLS_LOG_PATH,
                `[ffprobe] failed code=${code} file="${path.basename(absPath)}" stderr=${String(stderr || err.message || '').trim()}`
              );
              let reason;
              if (code === 'ENOENT' || isWindowsSecurityBlockError(err) || code === 'TIMEOUT' || code === 'ETIMEDOUT') {
                reason = formatBinaryError('ffprobe', err);
              } else {
                reason = "Couldn't read this file";
              }
              const fb = makeFallback(reason);
              if (cacheKey && fb.totalDuration > 0) {
                if (this.probeCache.size >= 500) this.probeCache.clear();
                this.probeCache.set(cacheKey, fb);
              }
              resolve(fb);
              return;
            }
            if (!stdout) {
              appendLog(HLS_LOG_PATH, `[ffprobe] empty stdout for "${path.basename(absPath)}" stderr=${String(stderr || '').trim()}`);
              resolve(makeFallback("Couldn't read this file"));
              return;
            }
            try {
              const parsed = JSON.parse(stdout);
              const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
              const vStream = streams.find((s) => s.codec_type === 'video');
              const aStreams = streams.filter((s) => s.codec_type === 'audio');
              const sStreams = streams.filter((s) => s.codec_type === 'subtitle');
              const audioTracks = aStreams.map((s, idx) => {
                const langCode = String(s.tags?.language || '').toLowerCase() || 'und';
                const langName =
                  LANG_NAMES[langCode] ||
                  (langCode !== 'und' ? langCode.toUpperCase() : '');
                const title = s.tags?.title ? String(s.tags.title).trim() : '';
                const codecName = s.codec_name ? String(s.codec_name).toLowerCase() : null;
                const channels = Number(s.channels) || null;
                const channelLayout = s.channel_layout ? String(s.channel_layout) : null;
                const chStr = formatChannelLayout(channels, channelLayout);
                const tech = [codecName ? codecName.toUpperCase() : '', chStr]
                  .filter(Boolean)
                  .join(' ');
                const baseName =
                  langName && title
                    ? `${langName} (${title})`
                    : langName || title || `Track ${idx + 1} (${langCode})`;
                const label = tech ? `${baseName} · ${tech}` : baseName;
                return {
                  audioIndex: idx,
                  codec_name: codecName,
                  codec: codecName,
                  channels,
                  channel_layout: channelLayout,
                  tags: {
                    language: langCode,
                    title: title || null,
                  },
                  language: langCode,
                  title: title || null,
                  isDefault: Boolean(s.disposition?.default),
                  label,
                };
              });

              const subtitleTracks = [];
              sStreams.forEach((s, idx) => {
                const codecName = String(s.codec_name || '').toLowerCase();
                if (!TEXT_SUB_CODECS.has(codecName)) return;
                const langCode = String(s.tags?.language || '').toLowerCase() || 'und';
                const langName =
                  LANG_NAMES[langCode] ||
                  (langCode !== 'und' ? langCode.toUpperCase() : '');
                const title = s.tags?.title ? String(s.tags.title).trim() : '';
                const label =
                  langName && title
                    ? `${langName} (${title})`
                    : langName || title || `Subtitle ${idx + 1} (${langCode})`;
                subtitleTracks.push({
                  index: s.index,
                  subIndex: idx,
                  codec_name: codecName,
                  language: langCode,
                  title: title || null,
                  isDefault: Boolean(s.disposition?.default),
                  label,
                });
              });

              const fmtDur = Number(parsed.format?.duration);
              const streamDur = Number(streams[0]?.duration ?? vStream?.duration ?? aStreams[0]?.duration);
              let rawDur =
                Number.isFinite(fmtDur) && fmtDur > 0
                  ? fmtDur
                  : Number.isFinite(streamDur) && streamDur > 0
                    ? streamDur
                    : 0;
              if (rawDur <= 0) {
                rawDur = readMediaDurationNode(absPath);
              }
              const result = {
                duration: Math.round(rawDur),
                totalDuration: rawDur,
                videoCodec: vStream?.codec_name ? String(vStream.codec_name).toLowerCase() : null,
                videoPixFmt: vStream?.pix_fmt ? String(vStream.pix_fmt).toLowerCase() : null,
                videoProfile: vStream?.profile ? String(vStream.profile).toLowerCase() : null,
                audioTracks,
                subtitleTracks,
                ffprobeAvailable: true,
                ffprobeError: null,
              };
              appendLog(
                HLS_LOG_PATH,
                `[timing] probeMs=${Date.now() - probeStarted} file="${path.basename(absPath)}" dur=${rawDur.toFixed(1)}s audio=${audioTracks.length} subs=${subtitleTracks.length}`
              );
              if (cacheKey) {
                if (this.probeCache.size >= 500) this.probeCache.clear();
                this.probeCache.set(cacheKey, result);
              }
              resolve(result);
            } catch (parseErr) {
              appendLog(HLS_LOG_PATH, `[ffprobe] JSON parse error: ${parseErr?.message || String(parseErr)}`);
              resolve(makeFallback("Couldn't read this file"));
            }
          }
        );
        proc?.on('error', (err) => {
          appendLog(HLS_LOG_PATH, `[ffprobe] error event: ${err?.code || ''} ${err?.message || String(err)}`);
          resolve(makeFallback(formatBinaryError('ffprobe', err)));
        });
      } catch (err) {
        appendLog(
          HLS_LOG_PATH,
          `[ffprobe] spawn failed code=${err?.code || 'UNKNOWN'} msg=${err?.message || String(err)}`
        );
        resolve(makeFallback(formatBinaryError('ffprobe', err)));
      }
    });
  }

  async #handleSubtitleApi(session, reqUrl, res) {
    const rel = reqUrl.searchParams.get('file') || '';
    const subIdx = Math.max(0, Math.floor(Number(reqUrl.searchParams.get('sub')) || 0));
    const offsetSec = Math.max(0, Number(reqUrl.searchParams.get('offset')) || 0);

    const resolved = this.#resolveSafePath(session, rel);
    if (!resolved.ok) {
      res.writeHead(resolved.code, { 'Content-Type': 'text/plain' });
      res.end(resolved.msg);
      return;
    }

    const subsDir = path.join(HLS_ROOT_DIR, 'subs');
    fs.mkdirSync(subsDir, { recursive: true });
    const cacheVttPath = path.join(subsDir, `${hashFilePath(resolved.realPath)}_${subIdx}.vtt`);

    if (!fs.existsSync(cacheVttPath)) {
      const ffmpegBin = await resolveFfmpegBinary();
      if (!ffmpegBin) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('ffmpeg unavailable');
        return;
      }
      const ok = await new Promise((resolve) => {
        try {
          const proc = execFile(
            ffmpegBin,
            ['-y', '-hide_banner', '-loglevel', 'error', '-i', resolved.realPath, '-map', `0:s:${subIdx}?`, '-f', 'webvtt', cacheVttPath],
            { windowsHide: true, timeout: 30_000 },
            (err) => resolve(!err && fs.existsSync(cacheVttPath))
          );
          proc?.on('error', () => resolve(false));
        } catch {
          resolve(false);
        }
      });
      if (!ok) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Subtitle extraction failed');
        return;
      }
    }

    try {
      const rawVtt = fs.readFileSync(cacheVttPath, 'utf8');
      const finalVtt = offsetSec > 0 ? shiftWebVttTimestamps(rawVtt, offsetSec) : rawVtt;
      res.writeHead(200, {
        'Content-Type': 'text/vtt; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(finalVtt);
    } catch {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Error reading subtitle');
    }
  }

  async #handleFilesApi(session, reqUrl, res, req = null) {
    const dirRel = reqUrl.searchParams.get('dir') || '';
    const resolved = this.#resolveSafePath(session, dirRel);
    if (!resolved.ok) {
      this.#sendJson(res, resolved.code, { ok: false, error: resolved.msg }, req);
      return;
    }

    let entries = [];
    try {
      entries = fs.readdirSync(resolved.realPath, { withFileTypes: true });
    } catch {
      this.#sendJson(res, 500, { ok: false, error: 'Error reading directory' }, req);
      return;
    }

    const relPrefix = resolved.segments.join('/');
    const allHistory = this.store?.get('mediaHistory', []) ?? [];
    const progByHash = new Map(allHistory.map((h) => [h.fileHash, h]));
    const items = [];

    for (const entry of entries) {
      if (isHiddenOrSystem(entry.name)) continue;
      try {
        const real = fs.realpathSync(path.join(resolved.realPath, entry.name));
        const relCheck = path.relative(session.rootReal.toLowerCase(), real.toLowerCase());
        if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) continue;
        const st = fs.statSync(real);
        const isDir = st.isDirectory();
        const ext = path.extname(entry.name).toLowerCase();
        const kind = isDir
          ? 'dir'
          : VIDEO_EXTS.has(ext)
            ? 'video'
            : AUDIO_EXTS.has(ext)
              ? 'audio'
              : IMAGE_EXTS.has(ext)
                ? 'image'
                : 'file';
        const cached = !isDir
          ? this.probeCache.get(`${real}|${st.mtimeMs}|${st.size}`)
          : null;
        const prog = !isDir ? progByHash.get(hashFilePath(real)) : null;
        const duration = cached?.totalDuration || cached?.duration || prog?.duration || 0;
        items.push({
          isDir,
          name: entry.name,
          cleanTitle: isDir ? entry.name : formatCleanMediaTitle(entry.name),
          tags: isDir ? [] : extractMediaTags(entry.name),
          relPath: relPrefix ? `${relPrefix}/${entry.name}` : entry.name,
          kind,
          size: st.size,
          duration,
          audioTracks: cached?.audioTracks || null,
          position: prog && !prog.finished ? prog.position : 0,
        });
      } catch {
        // Skip inaccessible
      }
    }

    items.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
    this.#sendJson(res, 200, { ok: true, files: items.filter((i) => !i.isDir), items }, req);
  }

  async #detectEncoders(ffmpegBin) {
    if (this.detectedEncoders) return this.detectedEncoders;
    const found = new Set();
    await new Promise((resolve) => {
      try {
        const proc = execFile(
          ffmpegBin,
          ['-hide_banner', '-encoders'],
          { windowsHide: true, timeout: 5000 },
          (err, stdout) => {
            if (!err && stdout) {
              const txt = String(stdout);
              for (const name of ['h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264']) {
                if (txt.includes(name)) found.add(name);
              }
            }
            resolve();
          }
        );
        proc?.on('error', () => resolve());
      } catch {
        resolve();
      }
    });
    if (found.size === 0) found.add('libx264');
    this.detectedEncoders = found;
    return found;
  }

  async #getVideoEncoderOrder(ffmpegBin, meta) {
    const is8BitH264 =
      meta.videoCodec === 'h264' &&
      (!meta.videoPixFmt || meta.videoPixFmt === 'yuv420p') &&
      !String(meta.videoProfile || '').includes('10');
    if (is8BitH264) {
      return [{ name: 'copy', hwaccel: false, args: ['copy'] }];
    }
    const encoders = await this.#detectEncoders(ffmpegBin);
    const order = [];
    if (encoders.has('h264_nvenc')) {
      order.push({
        name: 'h264_nvenc',
        hwaccel: false,
        args: ['h264_nvenc', '-preset', 'p4', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-b:v', '5M', '-maxrate', '6M', '-bufsize', '10M'],
      });
    }
    if (encoders.has('h264_qsv')) {
      order.push({
        name: 'h264_qsv',
        hwaccel: false,
        args: ['h264_qsv', '-preset', 'veryfast', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-b:v', '5M', '-maxrate', '6M', '-bufsize', '10M'],
      });
    }
    if (encoders.has('h264_amf')) {
      order.push({
        name: 'h264_amf',
        hwaccel: false,
        args: ['h264_amf', '-quality', 'speed', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-b:v', '5M', '-maxrate', '6M', '-bufsize', '10M'],
      });
    }
    order.push({
      name: 'libx264',
      hwaccel: false,
      args: ['libx264', '-preset', 'veryfast', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-b:v', '5M', '-maxrate', '6M', '-bufsize', '10M', '-threads', '0'],
    });
    return order;
  }

  async #ensureHlsJob(session, ffmpegBin, realPath, meta, audioIdx, startSec) {
    const { audioIndex: safeAudioIdx, track: chosenTrack } = this.#resolveAudioSelection(meta, audioIdx);
    const fileKey = hashFilePath(realPath).slice(0, 12);
    const hlsKey = `${realPath}|${safeAudioIdx}|${startSec}`;
    const jobId = `${fileKey}/a${safeAudioIdx}/s${startSec}`;

    if (
      this.activeHlsJob &&
      this.activeHlsJob.key === hlsKey &&
      fs.existsSync(path.join(this.activeHlsJob.outDir, 'index.m3u8'))
    ) {
      this.activeHlsJob.lastReqAt = Date.now();
      return {
        ok: true,
        reused: true,
        audioTrack: {
          audioIndex: safeAudioIdx,
          language: chosenTrack?.language || 'und',
          title: chosenTrack?.title || null,
        },
        playlistUrl: `/${session.token}/api/hls/files/${this.activeHlsJob.jobId}/index.m3u8`,
      };
    }

    await this.#stopHlsJob();
    enforceHlsStorageCap();
    session.hlsJobIds?.add(jobId);
    const outDir = path.join(HLS_ROOT_DIR, fileKey, `a${safeAudioIdx}`, `s${startSec}`);
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });

    const encoderOrder = await this.#getVideoEncoderOrder(ffmpegBin, meta);

    for (const enc of encoderOrder) {
      if (!this.server) break;
      const res = await this.#spawnHlsJob(ffmpegBin, realPath, outDir, jobId, {
        hlsKey,
        audioIdx: safeAudioIdx,
        chosenTrack,
        hasVideo: Boolean(meta.videoCodec),
        startSec,
        hwaccel: enc.hwaccel,
        vCodecArgs: enc.args,
      });
      if (res.ok) {
        const segCheck = await this.#verifyFirstHlsSegment(outDir, Boolean(meta.videoCodec), safeAudioIdx, fileKey);
        if (!segCheck.ok) {
          await this.#stopHlsJob();
          fs.mkdirSync(outDir, { recursive: true });
          const retrySegRes = await this.#spawnHlsJob(ffmpegBin, realPath, outDir, jobId, {
            hlsKey,
            audioIdx: safeAudioIdx,
            chosenTrack,
            hasVideo: Boolean(meta.videoCodec),
            startSec,
            hwaccel: enc.hwaccel,
            vCodecArgs: enc.args,
          });
          if (!retrySegRes.ok) {
            await this.#stopHlsJob();
            continue;
          }
        }
        return {
          ok: true,
          reused: false,
          audioTrack: {
            audioIndex: safeAudioIdx,
            language: chosenTrack?.language || 'und',
            title: chosenTrack?.title || null,
            codec: chosenTrack?.codec || chosenTrack?.codec_name || null,
          },
          playlistUrl: `/${session.token}/api/hls/files/${jobId}/index.m3u8`,
        };
      }
      if (res.readrateUnsupported && this.supportsReadrate) {
        this.supportsReadrate = false;
        await this.#stopHlsJob();
        fs.mkdirSync(outDir, { recursive: true });
        const retryRes = await this.#spawnHlsJob(ffmpegBin, realPath, outDir, jobId, {
          hlsKey,
          audioIdx: safeAudioIdx,
          chosenTrack,
          hasVideo: Boolean(meta.videoCodec),
          startSec,
          hwaccel: enc.hwaccel,
          vCodecArgs: enc.args,
        });
        if (retryRes.ok) {
          return {
            ok: true,
            reused: false,
            audioTrack: {
              audioIndex: safeAudioIdx,
              language: chosenTrack?.language || 'und',
              title: chosenTrack?.title || null,
            },
            playlistUrl: `/${session.token}/api/hls/files/${jobId}/index.m3u8`,
          };
        }
      }
      await this.#stopHlsJob();
      fs.mkdirSync(outDir, { recursive: true });
    }

    return { ok: false };
  }

  async #handleHlsStartApi(session, reqUrl, res, req = null) {
    const rel = reqUrl.searchParams.get('file') || '';
    const hasAudio = reqUrl.searchParams.has('audio');
    const rawAudio = reqUrl.searchParams.get('audio');
    const rawStart = Math.max(0, Math.floor(Number(reqUrl.searchParams.get('start')) || 0));
    const startSec = rawStart > 0 ? Math.floor(rawStart / 2) * 2 : 0;

    const resolved = this.#resolveFileParam(session, rel);
    if (!resolved.ok) {
      this.#sendJson(res, resolved.code, { ok: false, error: { code: 'NOT_FOUND', message: resolved.msg } }, req);
      return;
    }

    if (!hasAudio) {
      this.#sendJson(res, 400, {
        ok: false,
        fileId: resolved.fileId,
        error: { code: 'MISSING_AUDIO_INDEX', message: 'Missing audio track index' },
      }, req);
      return;
    }

    const ffmpegBin = await resolveFfmpegBinary();
    if (!ffmpegBin || isFfmpegBlocked()) {
      const errObj = isFfmpegBlocked()
        ? { code: 'FFMPEG_BLOCKED', message: 'ffmpeg is blocked by Windows Security' }
        : { code: 'FFMPEG_MISSING', message: 'ffmpeg is not installed' };
      this.#sendJson(res, 500, { ok: false, fileId: resolved.fileId, error: errObj }, req);
      return;
    }

    this._hlsStartingCount += 1;
    let result;
    try {
      const meta = await this.#probeFile(resolved.realPath);
      const check = this.#validateAudioIndex(meta, rawAudio);
      if (!check.ok) {
        logAudioEvent(`hls-start fileId=${resolved.fileId} requested=${rawAudio} error=${check.error.code}`);
        this.#sendJson(res, 400, { ok: false, fileId: resolved.fileId, error: check.error }, req);
        return;
      }
      result = await this.#ensureHlsJob(session, ffmpegBin, resolved.realPath, meta, check.audioIndex, startSec);
    } finally {
      this._hlsStartingCount = Math.max(0, this._hlsStartingCount - 1);
    }
    if (!result.ok) {
      this.#sendJson(res, 500, {
        ok: false,
        fileId: resolved.fileId,
        error: result.error || { code: 'HLS_FAILED', message: 'Failed to start HLS stream.' },
      }, req);
      return;
    }

    this.#sendJson(res, 200, {
      ok: true,
      fileId: resolved.fileId,
      reused: result.reused,
      audioTrack: result.audioTrack || null,
      playlistUrl: result.playlistUrl,
      startOffset: startSec,
    }, req);
  }

  async #stopPrepareJob(job = null) {
    const target = job || this.prepareHlsJob;
    if (!target) return;
    target.superseded = true;
    if (this.prepareHlsJob === target) {
      this.prepareHlsJob = null;
    }
    const { proc, outDir } = target;
    if (proc && proc.exitCode === null) {
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        proc.once('exit', finish);
        try { proc.kill('SIGKILL'); } catch { finish(); return; }
        setTimeout(finish, 2000).unref?.();
      });
    }
    if (
      (!this.activeHlsJob || this.activeHlsJob.outDir !== outDir) &&
      (!this.prepareHlsJob || this.prepareHlsJob.outDir !== outDir)
    ) {
      try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {}
    }
  }

  async #handleAudioPrepareApi(session, reqUrl, res, req = null) {
    const fileParam = reqUrl.searchParams.get('file') || '';
    const hasAudio = reqUrl.searchParams.has('audio');
    const rawAudio = reqUrl.searchParams.get('audio');
    const rawStart = Math.max(0, Math.floor(Number(reqUrl.searchParams.get('start')) || 0));
    const startSec = rawStart > 0 ? Math.floor(rawStart / 2) * 2 : 0;

    const resolved = this.#resolveFileParam(session, fileParam);
    if (!resolved.ok) {
      this.#sendJson(res, resolved.code, { ok: false, error: { code: 'NOT_FOUND', message: resolved.msg } }, req);
      return;
    }
    if (!hasAudio) {
      this.#sendJson(res, 400, {
        ok: false,
        fileId: resolved.fileId,
        error: { code: 'MISSING_AUDIO_INDEX', message: 'Missing audio track index' },
      }, req);
      return;
    }
    const ffmpegBin = await resolveFfmpegBinary();
    const ffmpegBlocked = isFfmpegBlocked();
    if (!ffmpegBin || ffmpegBlocked) {
      const errObj = ffmpegBlocked
        ? { code: 'FFMPEG_BLOCKED', message: 'ffmpeg is blocked by Windows Security' }
        : { code: 'FFMPEG_MISSING', message: 'ffmpeg is not installed' };
      logAudioEvent(`prepare fileId=${resolved.fileId} audioIndex=${rawAudio} start=${startSec} mode=HLS error=${errObj.code}`);
      this.#sendJson(res, 500, { ok: false, fileId: resolved.fileId, error: errObj }, req);
      return;
    }

    const meta = await this.#probeFile(resolved.realPath);
    const check = this.#validateAudioIndex(meta, rawAudio);
    if (!check.ok) {
      logAudioEvent(`prepare fileId=${resolved.fileId} audioIndex=${rawAudio} start=${startSec} error=${check.error.code}`);
      this.#sendJson(res, 400, { ok: false, fileId: resolved.fileId, error: check.error }, req);
      return;
    }

    const { audioIndex: safeAudioIdx, track: chosenTrack } = this.#resolveAudioSelection(meta, check.audioIndex);
    const audioTrackInfo = {
      audioIndex: safeAudioIdx,
      language: chosenTrack?.language || 'und',
      title: chosenTrack?.title || null,
      codec: chosenTrack?.codec || chosenTrack?.codec_name || null,
    };

    if (
      this.prepareHlsJob &&
      this.prepareHlsJob.realPath === resolved.realPath &&
      this.prepareHlsJob.audioIdx === safeAudioIdx &&
      Math.abs(this.prepareHlsJob.startSec - startSec) <= 3 &&
      this.prepareHlsJob.status !== 'failed' &&
      !this.prepareHlsJob.superseded
    ) {
      logAudioEvent(`prepare-reuse fileId=${resolved.fileId} audioIndex=${safeAudioIdx} start=${this.prepareHlsJob.startSec} status=${this.prepareHlsJob.status}`);
      this.#sendJson(res, 200, {
        ok: true,
        prepareId: this.prepareHlsJob.prepareId,
        status: this.prepareHlsJob.status,
        fileId: resolved.fileId,
        audioTrack: audioTrackInfo,
        playlistUrl: `/${session.token}/api/hls/files/${this.prepareHlsJob.jobId}/index.m3u8`,
        startOffset: this.prepareHlsJob.startSec,
      }, req);
      return;
    }

    const prevPrep = this.prepareHlsJob;
    enforceHlsStorageCap();

    const fileKey = hashFilePath(resolved.realPath).slice(0, 12);
    const jobId = `${fileKey}/a${safeAudioIdx}/s${startSec}`;
    const prepareId = crypto.randomBytes(6).toString('hex');
    const outDir = path.join(HLS_ROOT_DIR, fileKey, `a${safeAudioIdx}`, `s${startSec}`);

    if (prevPrep && prevPrep.outDir === outDir) {
      prevPrep.superseded = true;
      await this.#stopPrepareJob(prevPrep);
    }
    if (!this.activeHlsJob || this.activeHlsJob.outDir !== outDir) {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
    fs.mkdirSync(outDir, { recursive: true });

    const encoderOrder = await this.#getVideoEncoderOrder(ffmpegBin, meta);
    const playlistPath = path.join(outDir, 'index.m3u8');
    const segPattern = path.join(outDir, 'seg_%05d.ts');
    const hasVideo = Boolean(meta.videoCodec);
    const mapArgs = hasVideo ? ['-map', '0:v:0', '-map', `0:a:${safeAudioIdx}`, '-sn', '-dn'] : ['-map', `0:a:${safeAudioIdx}`, '-vn', '-sn', '-dn'];

    const buildArgs = (enc) => {
      const a = ['-hide_banner', '-loglevel', 'warning'];
      if (this.supportsReadrate) a.push('-readrate', '2', '-readrate_initial_burst', '60');
      if (enc.hwaccel) a.push('-hwaccel', 'auto');
      if (startSec > 0) a.push('-ss', String(startSec));
      a.push(
        '-probesize', '10M',
        '-analyzeduration', '10000000',
        '-i', resolved.realPath,
        '-avoid_negative_ts', 'make_zero',
        ...mapArgs,
        ...(hasVideo ? ['-c:v', ...enc.args] : []),
        '-disposition:a:0', 'default',
        '-c:a', 'aac',
        '-ac', '2',
        '-b:a', '192k',
        '-af', 'aresample=async=1',
        '-flush_packets', '1',
        '-f', 'hls',
        '-hls_time', '2',
        '-hls_init_time', '1',
        '-hls_list_size', '0',
        '-hls_playlist_type', 'event',
        '-hls_flags', 'independent_segments+temp_file',
        '-hls_segment_filename', segPattern,
        playlistPath
      );
      return a;
    };

    const prepEntry = {
      prepareId,
      key: `${resolved.realPath}|${safeAudioIdx}|${startSec}`,
      jobId,
      realPath: resolved.realPath,
      fileId: resolved.fileId,
      audioIdx: safeAudioIdx,
      audioTrack: audioTrackInfo,
      startSec,
      outDir,
      proc: null,
      pid: null,
      superseded: false,
      status: 'preparing',
      error: null,
      errBuf: '',
      startedAt: Date.now(),
      lastProgressAt: Date.now(),
      lastBytes: 0,
      lastSegCount: 0,
      firstSegLogged: false,
      lastReqAt: Date.now(),
      playlistUrl: `/${session.token}/api/hls/files/${jobId}/index.m3u8`,
    };
    this.prepareHlsJob = prepEntry;

    const launchAttempt = (encIdx) => {
      if (prepEntry.superseded || this.prepareHlsJob !== prepEntry) return;
      const enc = encoderOrder[encIdx];
      const args = buildArgs(enc);
      if (!args.includes(`0:a:${safeAudioIdx}`)) {
        prepEntry.status = 'failed';
        prepEntry.error = { code: 'INVALID_AUDIO_MAP', message: 'Audio stream mapping verification failed' };
        logAudioEvent(`prepare-error prepareId=${prepareId} audioIndex=${safeAudioIdx} code=INVALID_AUDIO_MAP`);
        return;
      }

      const attemptStartedAt = Date.now();
      logAudioEvent(
        `prepare-attempt prepareId=${prepareId} file="${path.basename(resolved.realPath)}" audioIndex=${safeAudioIdx} start=${startSec}s encoder=${enc.name} args=${JSON.stringify(args)}`
      );

      let proc;
      try {
        proc = spawn(ffmpegBin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch (err) {
        if (encIdx + 1 < encoderOrder.length) {
          launchAttempt(encIdx + 1);
          return;
        }
        prepEntry.status = 'failed';
        prepEntry.error = classifyFfmpegAudioError('', err, false);
        logAudioEvent(`prepare-error prepareId=${prepareId} pid=none reason="${prepEntry.error.message}"`);
        return;
      }

      prepEntry.proc = proc;
      prepEntry.pid = proc.pid || null;
      prepEntry.errBuf = '';
      if (proc.pid) {
        try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
      }

      // Stop previous prepare job only after the new ffmpeg process has started
      if (prevPrep && prevPrep !== prepEntry && !prevPrep.superseded) {
        prevPrep.superseded = true;
        void this.#stopPrepareJob(prevPrep);
      }

      proc.stderr?.on('data', (chunk) => {
        const s = String(chunk);
        prepEntry.errBuf = (prepEntry.errBuf + s).slice(-16384);
        appendLog(HLS_LOG_PATH, `[prepareId=${prepareId} pid=${proc.pid}] ${s.trim()}`);
      });

      proc.on('error', (err) => {
        if (prepEntry.superseded || prepEntry.proc !== proc || this.prepareHlsJob !== prepEntry) return;
        const elapsedMs = Date.now() - attemptStartedAt;
        if (elapsedMs < 3000 && encIdx + 1 < encoderOrder.length) {
          logAudioEvent(`encoder-fallback prepareId=${prepareId} pid=${proc.pid} failedEncoder=${enc.name} next=${encoderOrder[encIdx + 1].name}`);
          launchAttempt(encIdx + 1);
          return;
        }
        prepEntry.status = 'failed';
        prepEntry.error = classifyFfmpegAudioError(prepEntry.errBuf, err, false);
        const tail40 = extractLastStderrLines(prepEntry.errBuf, 40).join(' | ');
        logAudioEvent(`prepare-error prepareId=${prepareId} pid=${proc.pid} encoder=${enc.name} reason="${prepEntry.error.message}" stderr="${tail40}"`);
      });

      proc.on('exit', (code) => {
        if (prepEntry.superseded || prepEntry.proc !== proc || this.prepareHlsJob !== prepEntry) return;
        if (code && prepEntry.status === 'preparing') {
          const elapsedMs = Date.now() - attemptStartedAt;
          const tail40 = extractLastStderrLines(prepEntry.errBuf, 40).join(' | ');
          logAudioEvent(`prepare-early-exit prepareId=${prepareId} pid=${proc.pid} encoder=${enc.name} code=${code} elapsedMs=${elapsedMs} stderr="${tail40}"`);
          if (elapsedMs < 3000 && encIdx + 1 < encoderOrder.length) {
            try { fs.rmSync(outDir, { recursive: true, force: true }); fs.mkdirSync(outDir, { recursive: true }); } catch {}
            launchAttempt(encIdx + 1);
            return;
          }
          prepEntry.status = 'failed';
          prepEntry.error = classifyFfmpegAudioError(prepEntry.errBuf, null, false);
        }
      });
    };

    launchAttempt(0);

    const poll = setInterval(async () => {
      if (prepEntry.superseded || this.prepareHlsJob !== prepEntry || prepEntry.status !== 'preparing') {
        clearInterval(poll);
        return;
      }
      let tsCount = 0;
      let totalBytes = 0;
      try {
        const entries = fs.readdirSync(outDir);
        for (const f of entries) {
          if (f.endsWith('.ts')) tsCount += 1;
          try { totalBytes += fs.statSync(path.join(outDir, f)).size; } catch {}
        }
      } catch {}

      if (tsCount > prepEntry.lastSegCount || totalBytes > prepEntry.lastBytes) {
        prepEntry.lastSegCount = tsCount;
        prepEntry.lastBytes = totalBytes;
        prepEntry.lastProgressAt = Date.now();
        if (tsCount >= 1 && !prepEntry.firstSegLogged) {
          prepEntry.firstSegLogged = true;
          logAudioEvent(`first-seg prepareId=${prepareId} file="${path.basename(resolved.realPath)}" audioIndex=${safeAudioIdx} firstSegMs=${Date.now() - prepEntry.startedAt}`);
        }
      }

      if (fs.existsSync(playlistPath) && fs.statSync(playlistPath).size > 0) {
        const curProc = prepEntry.proc;
        if (tsCount >= 3 || (tsCount >= 1 && curProc && curProc.exitCode === 0)) {
          clearInterval(poll);
          const segCheck = await this.#verifyFirstHlsSegment(outDir, hasVideo, safeAudioIdx, resolved.fileId);
          if (this.prepareHlsJob === prepEntry && !prepEntry.superseded) {
            if (segCheck.ok) {
              prepEntry.status = 'ready';
              logAudioEvent(`prepare-ready prepareId=${prepareId} file="${path.basename(resolved.realPath)}" audioIndex=${safeAudioIdx} elapsedMs=${Date.now() - prepEntry.startedAt} segs=${tsCount} segLang=${segCheck.audioLang} segCodec=${segCheck.audioCodec}`);
            } else {
              prepEntry.status = 'failed';
              prepEntry.error = { code: 'SEGMENT_MISMATCH', message: 'Audio stream mapping failed' };
              logAudioEvent(`prepare-failed prepareId=${prepareId} file="${path.basename(resolved.realPath)}" audioIndex=${safeAudioIdx} reason="Audio stream mapping failed"`);
            }
          }
          return;
        }
      }

      if (Date.now() - prepEntry.lastProgressAt > 30_000) {
        clearInterval(poll);
        if (this.prepareHlsJob === prepEntry && prepEntry.status === 'preparing' && !prepEntry.superseded) {
          prepEntry.status = 'failed';
          prepEntry.error = { code: 'STALLED_NO_OUTPUT', message: 'ffmpeg produced no output for 30s' };
          logAudioEvent(`prepare-stalled prepareId=${prepareId} file="${path.basename(resolved.realPath)}" audioIndex=${safeAudioIdx} reason="no output for 30s"`);
          try { prepEntry.proc?.kill('SIGKILL'); } catch {}
        }
      }
    }, 150);
    poll.unref?.();

    this.#sendJson(res, 200, {
      ok: true,
      prepareId,
      status: prepEntry.status,
      elapsedSec: 0,
      fileId: resolved.fileId,
      audioTrack: audioTrackInfo,
      playlistUrl: prepEntry.playlistUrl,
      startOffset: startSec,
    }, req);
  }

  #handleAudioPrepareStatusApi(reqUrl, res, req = null) {
    const prepareId = reqUrl.searchParams.get('prepareId') || '';
    const prep = this.prepareHlsJob;
    if (!prep || prep.prepareId !== prepareId) {
      this.#sendJson(res, 404, {
        ok: false,
        status: 'failed',
        error: { code: 'PREPARE_NOT_FOUND', message: 'Prepare job not found' },
      }, req);
      return;
    }
    this.#sendJson(res, 200, {
      ok: prep.status !== 'failed',
      prepareId: prep.prepareId,
      status: prep.status,
      elapsedSec: Math.max(0, Math.floor((Date.now() - (prep.startedAt || Date.now())) / 1000)),
      fileId: prep.fileId,
      audioTrack: prep.audioTrack,
      playlistUrl: prep.playlistUrl,
      startOffset: prep.startSec,
      error: prep.error || null,
    }, req);
  }

  #spawnHlsJob(bin, inputPath, outDir, jobId, { hlsKey, audioIdx, chosenTrack = null, hasVideo = true, startSec, hwaccel, vCodecArgs }) {
    const playlistPath = path.join(outDir, 'index.m3u8');
    const segPattern = path.join(outDir, 'seg_%05d.ts');
    const startedAt = Date.now();
    const args = ['-hide_banner', '-loglevel', 'warning'];
    if (this.supportsReadrate) {
      args.push('-readrate', '2', '-readrate_initial_burst', '60');
    }
    if (hwaccel) {
      args.push('-hwaccel', 'auto');
    }
    if (startSec > 0) args.push('-ss', String(startSec));
    args.push(
      '-i',
      inputPath,
      '-avoid_negative_ts',
      'make_zero',
      ...(hasVideo ? ['-map', '0:v:0', '-map', `0:a:${audioIdx}`, '-sn', '-dn', '-c:v', ...vCodecArgs] : ['-map', `0:a:${audioIdx}`, '-vn', '-sn', '-dn']),
      '-disposition:a:0',
      'default',
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-b:a',
      '192k',
      '-af',
      'aresample=async=1',
      '-flush_packets',
      '1',
      '-f',
      'hls',
      '-hls_time',
      '2',
      '-hls_init_time',
      '1',
      '-hls_list_size',
      '0',
      '-hls_playlist_type',
      'event',
      '-hls_flags',
      'independent_segments+temp_file',
      '-hls_segment_filename',
      segPattern,
      playlistPath
    );

    return new Promise((resolve) => {
      let settled = false;
      let errBuf = '';
      appendLog(
        HLS_LOG_PATH,
        `[hls] audioIndex=${audioIdx} lang=${chosenTrack?.language || 'und'} codec=${chosenTrack?.codec || 'unknown'} args=${JSON.stringify(args)}`
      );
      if (!args.includes(`0:a:${audioIdx}`)) {
        resolve({ ok: false, error: { code: 'INVALID_AUDIO_MAP', message: 'Audio stream mapping failed' } });
        return;
      }
      let proc;
      try {
        proc = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch (err) {
        appendLog(
          HLS_LOG_PATH,
          `[ffmpeg] spawn failed code=${err?.code || 'UNKNOWN'} msg=${err?.message || String(err)}`
        );
        resolve({ ok: false });
        return;
      }

      if (proc.pid) {
        try {
          os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
        } catch {
          // Ignore priority error
        }
      }

      const ffmpegStartMs = Date.now() - startedAt;
      proc.on('error', () => {
        if (!settled) {
          settled = true;
          resolve({ ok: false });
        }
      });
      proc.on('exit', (code) => {
        if (code && !settled) {
          settled = true;
          const readrateUnsupported = /readrate|unrecognized option/i.test(errBuf);
          resolve({ ok: false, readrateUnsupported });
        }
      });

      this.activeHlsJob = { key: hlsKey, jobId, outDir, proc, lastReqAt: Date.now() };
      if (!this.hlsIdleTimer) {
        this.hlsIdleTimer = setInterval(() => {
          if (this.activeHlsJob && Date.now() - this.activeHlsJob.lastReqAt > 120_000) {
            appendLog(HLS_LOG_PATH, `[hls] Stopping idle ffmpeg job (${this.activeHlsJob.jobId}) after 2m inactivity`);
            this.#stopHlsJob();
          }
        }, 15_000);
        this.hlsIdleTimer.unref?.();
      }

      proc.stderr?.on('data', (chunk) => {
        const s = String(chunk);
        errBuf += s;
        if (errBuf.length > 4096) errBuf = errBuf.slice(-4096);
        appendLog(HLS_LOG_PATH, s.trim());
      });

      const deadline = Date.now() + 15_000;
      const poll = setInterval(() => {
        if (settled) {
          clearInterval(poll);
          return;
        }
        if (fs.existsSync(playlistPath) && fs.statSync(playlistPath).size > 0) {
          try {
            const tsCount = fs.readdirSync(outDir).filter((f) => f.endsWith('.ts')).length;
            if (tsCount >= 2 || (tsCount >= 1 && proc.exitCode === 0)) {
              settled = true;
              clearInterval(poll);
              appendLog(
                HLS_LOG_PATH,
                `[timing] ffmpegStartMs=${ffmpegStartMs} firstSegMs=${Date.now() - startedAt} segs=${tsCount} codec=${vCodecArgs[0]}`
              );
              resolve({ ok: true });
              return;
            }
          } catch {
            // Keep polling
          }
        }
        if (Date.now() > deadline) {
          settled = true;
          clearInterval(poll);
          resolve({ ok: false });
        }
      }, 50);
      poll.unref?.();
    });
  }

  async #verifyFirstHlsSegment(outDir, expectVideo, audioIdx, fileId = '') {
    try {
      const ffprobeBin = await resolveFfprobeBinary();
      if (!ffprobeBin) return { ok: true, audioCodec: 'unknown', audioLang: 'und' };
      const segs = fs.readdirSync(outDir).filter((f) => f.endsWith('.ts')).sort();
      if (segs.length === 0) return { ok: true, audioCodec: 'unknown', audioLang: 'und' };
      const firstSeg = path.join(outDir, segs[0]);
      return await new Promise((resolve) => {
        execFile(
          ffprobeBin,
          ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name:stream_tags=language', '-of', 'json', firstSeg],
          { timeout: 5_000, windowsHide: true },
          (err, stdout) => {
            if (err) {
              resolve({ ok: true, audioCodec: 'unknown', audioLang: 'und' });
              return;
            }
            try {
              const parsed = JSON.parse(String(stdout || '{}'));
              const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
              const vStreams = streams.filter((s) => s.codec_type === 'video');
              const aStreams = streams.filter((s) => s.codec_type === 'audio');
              const valid = (expectVideo ? vStreams.length === 1 : vStreams.length === 0) && aStreams.length === 1;
              const audioCodec = aStreams[0]?.codec_name || 'unknown';
              const audioLang = aStreams[0]?.tags?.language || 'und';
              logAudioEvent(
                `first-segment fileId=${fileId || 'n/a'} audioIndex=${audioIdx} valid=${valid} v=${vStreams.length} a=${aStreams.length} segCodec=${audioCodec} segLang=${audioLang}`
              );
              resolve({ ok: valid, audioCodec, audioLang });
            } catch {
              resolve({ ok: true, audioCodec: 'unknown', audioLang: 'und' });
            }
          }
        );
      });
    } catch {
      return { ok: true, audioCodec: 'unknown', audioLang: 'und' };
    }
  }

  async #stopHlsJob() {
    if (this.hlsIdleTimer) {
      clearInterval(this.hlsIdleTimer);
      this.hlsIdleTimer = null;
    }
    if (!this.activeHlsJob) return;
    const { proc, outDir } = this.activeHlsJob;
    this.activeHlsJob = null;
    if (proc && proc.exitCode === null) {
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        proc.once('exit', finish);
        try {
          proc.kill('SIGKILL');
        } catch {
          finish();
          return;
        }
        setTimeout(finish, 2000).unref?.();
      });
    }
    try {
      fs.rmSync(outDir, { recursive: true, force: true });
    } catch {
      // Ignore
    }
  }

  #handleHlsFileServe(rel, req, res) {
    const lastSlash = rel.lastIndexOf('/');
    const reqJobId = lastSlash >= 0 ? rel.slice(0, lastSlash) : '';
    const fileName = lastSlash >= 0 ? rel.slice(lastSlash + 1) : '';
    if (!/^(index\.m3u8|seg_\d+\.ts)$/.test(fileName)) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    if (this.prepareHlsJob && reqJobId === this.prepareHlsJob.jobId) {
      const promoted = this.prepareHlsJob;
      this.prepareHlsJob = null;
      const prevActive = this.activeHlsJob;
      this.activeHlsJob = {
        key: promoted.key,
        jobId: promoted.jobId,
        outDir: promoted.outDir,
        proc: promoted.proc,
        lastReqAt: Date.now(),
      };
      if (prevActive && prevActive.proc && prevActive.outDir !== promoted.outDir) {
        try { prevActive.proc.kill('SIGKILL'); } catch {}
        try { fs.rmSync(prevActive.outDir, { recursive: true, force: true }); } catch {}
      }
    }
    if (!this.activeHlsJob || reqJobId !== this.activeHlsJob.jobId) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    this.activeHlsJob.lastReqAt = Date.now();
    req.socket?.setNoDelay?.(true);

    const target = path.join(this.activeHlsJob.outDir, fileName);
    if (!fs.existsSync(target)) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    if (fileName.endsWith('.m3u8')) {
      try {
        const raw = fs.readFileSync(target, 'utf8');
        this.#sendCompressed(
          req,
          res,
          200,
          {
            'Content-Type': 'application/vnd.apple.mpegurl',
            'Cache-Control': 'no-store',
            'Connection': 'keep-alive',
          },
          raw
        );
      } catch {
        res.writeHead(500);
        res.end('Error reading playlist');
      }
      return;
    }

    const size = fs.statSync(target).size;
    res.writeHead(200, {
      'Content-Type': 'video/mp2t',
      'Cache-Control': 'public, max-age=3600, immutable',
      'Connection': 'keep-alive',
      'Content-Length': size,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(target, { highWaterMark: 256 * 1024 }).pipe(res);
  }

  #formatHistoryIstLabel(isoStr) {
    if (!isoStr) return '';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const dateKeyFmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const entryKey = dateKeyFmt.format(d);
    const todayKey = dateKeyFmt.format(now);
    const yesterdayKey = dateKeyFmt.format(new Date(now.getTime() - 86400000));
    const timeStr = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(d);
    if (entryKey === todayKey) return `Today, ${timeStr}`;
    if (entryKey === yesterdayKey) return `Yesterday, ${timeStr}`;
    const dayMon = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
    }).format(d);
    return `${dayMon}, ${timeStr}`;
  }

  #getFolderHistoryEntries(session, dirRel = '') {
    const allHistory = this.store?.get('mediaHistory', []) ?? [];
    const normalizedDir = String(dirRel || '').replace(/^\/+|\/+$/g, '');
    const items = [];
    for (const h of allHistory) {
      if (!h || h.rootPath !== session.rootReal || !h.relPath) continue;
      if (normalizedDir && h.relPath !== normalizedDir && !h.relPath.startsWith(`${normalizedDir}/`)) {
        continue;
      }
      const resolved = this.#resolveSafePath(session, h.relPath);
      if (!resolved.ok || !fs.existsSync(resolved.realPath)) continue;
      const dur = Math.max(0, Number(h.duration) || 0);
      const pos = Math.max(0, Number(h.position) || 0);
      const finished = Boolean(h.finished) || (dur > 0 && pos >= dur * 0.95);
      if (!finished && pos < 5) continue;
      items.push({
        fileHash: h.fileHash,
        relPath: h.relPath,
        name: h.name || path.basename(resolved.realPath),
        displayName: formatCleanMediaTitle(h.name || path.basename(resolved.realPath)),
        kind: h.kind || 'video',
        position: finished ? 0 : Math.round(pos),
        duration: Math.round(dur),
        audioTrack: Number(h.audioTrack) || 0,
        subtitleTrack: h.subtitleTrack !== undefined ? Number(h.subtitleTrack) : -1,
        finished,
        lastWatchedAt: h.lastWatchedAt || '',
        lastWatchedIst: this.#formatHistoryIstLabel(h.lastWatchedAt),
      });
    }
    items.sort((a, b) => {
      const ta = Date.parse(a.lastWatchedAt) || 0;
      const tb = Date.parse(b.lastWatchedAt) || 0;
      return tb - ta;
    });
    return items;
  }

  #handleGetHistory(session, reqUrl, res) {
    const dirRel = reqUrl.searchParams.get('dir') || '';
    const items = this.#getFolderHistoryEntries(session, dirRel);
    this.#sendJson(res, 200, { ok: true, items });
  }

  async #handleRemoveHistory(session, req, res) {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 16 * 1024) break;
    }
    try {
      const payload = JSON.parse(body || '{}');
      const rel = String(payload.relPath || '');
      let targetHash = String(payload.fileHash || '');
      if (!targetHash && rel) {
        const resolved = this.#resolveFileParam(session, rel);
        if (resolved.ok) {
          targetHash = hashFilePath(resolved.realPath);
        }
      }
      if (!targetHash) {
        this.#sendJson(res, 400, { ok: false });
        return;
      }
      if (this.store) {
        this.store.update('mediaHistory', (prev) =>
          Array.isArray(prev) ? prev.filter((x) => x.fileHash !== targetHash) : []
        );
      }
      this.#sendJson(res, 200, { ok: true });
    } catch {
      this.#sendJson(res, 400, { ok: false });
    }
  }

  #handleGetProgress(session, reqUrl, res) {
    const rel = reqUrl.searchParams.get('file') || '';
    const resolved = this.#resolveSafePath(session, rel);
    if (!resolved.ok) {
      this.#sendJson(res, resolved.code, { ok: false });
      return;
    }
    const fileHash = hashFilePath(resolved.realPath);
    const history = this.store?.get('mediaHistory', []) ?? [];
    const entry = history.find((h) => h.fileHash === fileHash) ?? null;
    this.#sendJson(res, 200, { ok: true, progress: entry });
  }

  async #handlePostProgress(session, req, res) {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 32 * 1024) break;
    }
    try {
      const payload = JSON.parse(body);
      const rel = String(payload.relPath || '');
      const resolved = this.#resolveFileParam(session, rel);
      if (!resolved.ok) {
        this.#sendJson(res, resolved.code, { ok: false });
        return;
      }

      const fileHash = hashFilePath(resolved.realPath);
      const duration = Math.max(0, Number(payload.duration) || 0);
      const position = Math.max(0, Number(payload.position) || 0);
      const finished = duration > 0 && position >= duration * 0.95;

      if (this.store) {
        this.store.update('mediaHistory', (prev) => {
          const list = Array.isArray(prev) ? prev.filter((x) => x.fileHash !== fileHash) : [];
          list.unshift({
            fileHash,
            rootPath: session.rootReal,
            relPath: rel,
            name: String(payload.name || path.basename(resolved.realPath)),
            kind: String(payload.kind || 'video'),
            position: finished ? 0 : Math.round(position),
            duration: Math.round(duration),
            audioTrack: Number(payload.audioTrack) || 0,
            subtitleTrack:
              payload.subtitleTrack !== undefined ? Number(payload.subtitleTrack) : -1,
            finished,
            lastWatchedAt: new Date().toISOString(),
          });
          if (list.length > MAX_HISTORY_ENTRIES) list.length = MAX_HISTORY_ENTRIES;
          return list;
        });
      }

      this.#sendJson(res, 200, { ok: true, fileId: fileHash, finished });
    } catch {
      this.#sendJson(res, 400, { ok: false });
    }
  }

  #pumpThumbQueue() {
    while (this._thumbRunning < 2) {
      const job = this._thumbHighQueue.shift() || this._thumbLowQueue.shift();
      if (!job) break;
      this._thumbRunning += 1;
      void (async () => {
        try {
          // Yield briefly while an ffmpeg HLS stream job is starting so playback stays snappy
          let waited = 0;
          while (this._hlsStartingCount > 0 && waited < 10_000) {
            await new Promise((r) => setTimeout(r, 250));
            waited += 250;
          }
          await job.run();
        } catch (err) {
          appendLog(HLS_LOG_PATH, `[thumb] queue task error: ${err?.message || err}`);
        } finally {
          this._thumbRunning = Math.max(0, this._thumbRunning - 1);
          try {
            this.#pumpThumbQueue();
          } catch (err) {
            appendLog(HLS_LOG_PATH, `[thumb] pump error: ${err?.message || err}`);
          }
        }
      })();
    }
  }

  #enqueueThumbGeneration(cacheKey, realPath, thumbPath, priority = 'low') {
    if (isValidThumbFile(thumbPath)) {
      this._thumbStates.set(cacheKey, { state: 'ready', promise: Promise.resolve(true) });
      return this._thumbStates.get(cacheKey).promise;
    }
    try { if (fs.existsSync(thumbPath)) fs.unlinkSync(thumbPath); } catch {}

    const existing = this._thumbStates.get(cacheKey);
    if (existing && (existing.state === 'queued' || existing.state === 'generating')) {
      if (priority === 'high' && existing.state === 'queued') {
        const idx = this._thumbLowQueue.findIndex((j) => j.cacheKey === cacheKey);
        if (idx >= 0) {
          const [job] = this._thumbLowQueue.splice(idx, 1);
          this._thumbHighQueue.push(job);
        }
      }
      return existing.promise;
    }

    let resolvePromise;
    const promise = new Promise((res) => { resolvePromise = res; });
    const entry = { state: 'queued', promise };
    this._thumbStates.set(cacheKey, entry);

    const job = {
      cacheKey,
      run: async () => {
        entry.state = 'generating';
        const ok = await this.#generateThumbFile(realPath, thumbPath);
        entry.state = ok ? 'ready' : 'failed';
        resolvePromise(ok);
        return ok;
      },
    };

    if (priority === 'high') this._thumbHighQueue.push(job);
    else this._thumbLowQueue.push(job);
    this.#pumpThumbQueue();
    return promise;
  }

  async #measureThumbBrightness(ffmpegPath, imgPath) {
    return new Promise((resolve) => {
      execFile(
        ffmpegPath,
        ['-v', 'error', '-i', imgPath, '-vf', 'scale=16:9,format=gray', '-f', 'rawvideo', 'pipe:1'],
        { encoding: 'buffer', timeout: 5_000, windowsHide: true },
        (err, stdout) => {
          if (err || !Buffer.isBuffer(stdout) || stdout.length === 0) {
            resolve(null);
            return;
          }
          let sum = 0;
          for (let i = 0; i < stdout.length; i += 1) sum += stdout[i];
          resolve(sum / (stdout.length * 255));
        }
      );
    });
  }

  async #runThumbAttempt(ffmpegPath, realPath, seekSec, tmpOut) {
    const t0 = Date.now();
    const args = [
      '-ss',
      String(seekSec),
      '-i',
      realPath,
      '-frames:v',
      '1',
      '-an',
      '-sn',
      '-vf',
      'scale=640:-2',
      '-q:v',
      '4',
      '-pix_fmt',
      'yuvj420p',
      '-y',
      tmpOut,
    ];

    return new Promise((resolve) => {
      const proc = execFile(
        ffmpegPath,
        args,
        { timeout: 20_000, windowsHide: true },
        async (err, _stdout, stderr) => {
          const elapsed = Date.now() - t0;
          const exitCode = err ? (err.code ?? 1) : 0;
          const size = fs.existsSync(tmpOut) ? fs.statSync(tmpOut).size : 0;
          let brightness = null;
          if (!err && size > 1024) {
            brightness = await this.#measureThumbBrightness(ffmpegPath, tmpOut);
          }
          const bStr = brightness === null ? 'n/a' : `${Math.round(brightness * 100)}%`;
          appendLog(
            HLS_LOG_PATH,
            `[thumb] file=${path.basename(realPath)} ts=${seekSec}s code=${exitCode} elapsed=${elapsed}ms size=${size} brightness=${bStr} stderr=${String(stderr || '').trim().slice(-300)}`
          );
          resolve({ ok: !err && size > 1024, brightness });
        }
      );
      if (proc?.pid) {
        try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
      }
    });
  }

  async #generateThumbFile(realPath, thumbPath) {
    if (isValidThumbFile(thumbPath)) return true;
    try { if (fs.existsSync(thumbPath)) fs.unlinkSync(thumbPath); } catch {}

    const ffmpegPath = await resolveFfmpegBinary();
    if (!ffmpegPath || isFfmpegBlocked()) return false;

    const probe = await this.#probeFile(realPath).catch(() => null);
    const dur = probe?.totalDuration || probe?.duration || 0;
    const rawCandidates = dur > 0
      ? [
          Math.max(1, Math.min(Math.floor(dur * 0.10), Math.max(1, Math.floor(dur - 1)))),
          Math.max(1, Math.min(Math.floor(dur * 0.25), Math.max(1, Math.floor(dur - 1)))),
          Math.min(5, Math.max(0, Math.floor(dur - 1))),
          0,
        ]
      : [5, 0];
    const candidates = [...new Set(rawCandidates)];

    for (let i = 0; i < candidates.length; i += 1) {
      const ts = candidates[i];
      const tmpOut = `${thumbPath}.${process.pid}.${Date.now()}.tmp.jpg`;
      const res = await this.#runThumbAttempt(ffmpegPath, realPath, ts, tmpOut);
      if (!res.ok) {
        try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
        continue;
      }
      const isLast = i === candidates.length - 1;
      if (res.brightness !== null && res.brightness < 0.08 && !isLast) {
        appendLog(HLS_LOG_PATH, `[thumb] file=${path.basename(realPath)} ts=${ts}s skipped near-black frame`);
        try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
        continue;
      }
      try {
        fs.renameSync(tmpOut, thumbPath);
        if (isValidThumbFile(thumbPath)) {
          enforceThumbsCacheCap();
          return true;
        }
        fs.unlinkSync(thumbPath);
      } catch {
        try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
      }
    }
    return false;
  }

  async #pregenerateSessionThumbs(session) {
    const stack = [session.rootReal];
    const videos = [];
    while (stack.length > 0 && this.sessions.has(session.id)) {
      const cur = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (isHiddenOrSystem(entry.name)) continue;
        const full = path.join(cur, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (VIDEO_EXTS.has(path.extname(entry.name).toLowerCase())) {
          videos.push(full);
        }
      }
    }
    fs.mkdirSync(THUMBS_DIR, { recursive: true });
    for (const vPath of videos) {
      if (!this.sessions.has(session.id)) break;
      try {
        const st = fs.statSync(vPath);
        const cacheKey = crypto.createHash('sha1').update(`${vPath}|${st.mtimeMs}|${st.size}`).digest('hex');
        const thumbPath = path.join(THUMBS_DIR, `${cacheKey}.jpg`);
        if (!isValidThumbFile(thumbPath)) {
          this.#enqueueThumbGeneration(cacheKey, vPath, thumbPath, 'low');
        }
      } catch {}
    }
  }

  async #handleThumbApi(session, reqUrl, res, req) {
    const rel = reqUrl.searchParams.get('file') || '';
    const resolved = this.#resolveFileParam(session, rel);
    if (!resolved.ok) {
      res.writeHead(resolved.code, { 'Cache-Control': 'no-store' });
      res.end('Not found');
      return;
    }

    const ext = path.extname(resolved.realPath).toLowerCase();
    if (!VIDEO_EXTS.has(ext)) {
      res.writeHead(404, { 'Cache-Control': 'no-store' });
      res.end('Not a video');
      return;
    }

    let st;
    try {
      st = fs.statSync(resolved.realPath);
    } catch {
      res.writeHead(404, { 'Cache-Control': 'no-store' });
      res.end('Not found');
      return;
    }

    const cacheKey = crypto
      .createHash('sha1')
      .update(`${resolved.realPath}|${st.mtimeMs}|${st.size}`)
      .digest('hex');
    const etag = `"${cacheKey}"`;
    fs.mkdirSync(THUMBS_DIR, { recursive: true });
    const thumbPath = path.join(THUMBS_DIR, `${cacheKey}.jpg`);

    if (!isValidThumbFile(thumbPath)) {
      try { if (fs.existsSync(thumbPath)) fs.unlinkSync(thumbPath); } catch {}
    } else {
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, {
          'Cache-Control': 'public, max-age=31536000, immutable',
          'ETag': etag,
        });
        res.end();
        return;
      }
      try {
        const buf = fs.readFileSync(thumbPath);
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': buf.length,
          'Cache-Control': 'public, max-age=31536000, immutable',
          'ETag': etag,
        });
        res.end(buf);
        return;
      } catch {
        // Fall through to re-queue
      }
    }

    const status = this._thumbStates.get(cacheKey);
    if (status?.state === 'failed') {
      res.writeHead(404, { 'Cache-Control': 'no-store' });
      res.end('Thumbnail generation failed');
      return;
    }

    this.#enqueueThumbGeneration(cacheKey, resolved.realPath, thumbPath, 'high');
    res.writeHead(202, {
      'Retry-After': '2',
      'Cache-Control': 'no-store',
    });
    res.end('Generating thumbnail');
  }

  #sendCompressed(req, res, code, headers, rawBody) {
    const acceptEnc = String(req?.headers?.['accept-encoding'] || '');
    if (acceptEnc.includes('gzip') && rawBody.length >= 256) {
      const zipped = zlib.gzipSync(rawBody);
      res.writeHead(code, {
        ...headers,
        'Content-Encoding': 'gzip',
        'Vary': 'Accept-Encoding',
        'Content-Length': zipped.length,
      });
      res.end(zipped);
      return;
    }
    res.writeHead(code, headers);
    res.end(rawBody);
  }

  #sendJson(res, code, data, req = null) {
    const raw = JSON.stringify(data);
    this.#sendCompressed(
      req,
      res,
      code,
      {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
      raw
    );
  }

  #serveDirectory(session, dirPath, segments, res, req = null) {
    let entries;
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      res.writeHead(500);
      res.end('Error reading directory');
      return;
    }

    const visible = [];
    for (const entry of entries) {
      if (isHiddenOrSystem(entry.name)) continue;
      try {
        const real = fs.realpathSync(path.join(dirPath, entry.name));
        const rel = path.relative(session.rootReal.toLowerCase(), real.toLowerCase());
        if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
        const st = fs.statSync(real);
        visible.push({ name: entry.name, isDir: st.isDirectory(), size: st.size });
      } catch {
        // Skip inaccessible entries
      }
    }

    visible.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));

    const relPrefix = segments.join('/');
    const baseHref = `/${session.token}/${segments.map(encodeURIComponent).join('/')}${segments.length ? '/' : ''}`;
    const upHref =
      segments.length > 0
        ? `/${session.token}/${segments.slice(0, -1).map(encodeURIComponent).join('/')}${segments.length > 1 ? '/' : ''}`
        : null;

    const allHistory = this.store?.get('mediaHistory', []) ?? [];
    const historyByHash = new Map(
      allHistory.filter((h) => h && h.rootPath === session.rootReal).map((h) => [h.fileHash, h])
    );

    const folders = [];
    const episodes = [];

    for (const item of visible) {
      const href = `${baseHref}${encodeURIComponent(item.name)}${item.isDir ? '/' : ''}`;
      const itemRel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
      if (item.isDir) {
        const info = findFirstVideoInFolder(path.join(dirPath, item.name), itemRel);
        folders.push({
          name: item.name,
          href,
          itemCount: info.count,
          totalBytes: info.totalBytes,
          sizeText: formatBytes(info.totalBytes),
          firstVideoRel: info.firstVideoRel,
        });
        continue;
      }

      const ext = path.extname(item.name).toLowerCase();
      const kind = VIDEO_EXTS.has(ext)
        ? 'video'
        : AUDIO_EXTS.has(ext)
          ? 'audio'
          : IMAGE_EXTS.has(ext)
            ? 'image'
            : 'file';
      const absItemPath = path.join(dirPath, item.name);
      const fileId = hashFilePath(absItemPath);
      this._fileIdMap.set(`${session.id}:${fileId}`, itemRel);
      const prog = historyByHash.get(fileId);
      const isFinished = Boolean(
        prog && (prog.finished || (prog.duration > 0 && prog.position >= prog.duration * 0.95))
      );
      const isResumable = Boolean(prog && !isFinished && prog.position >= 5);
      const pct =
        isResumable && prog.duration > 0
          ? Math.min(100, Math.round((prog.position / prog.duration) * 100))
          : 0;
      const cleanTitle = formatCleanMediaTitle(item.name);
      const { epLabel, seasonLabel } = extractEpisodeAndSeason(item.name, segments);
      let mtimeMs = 0;
      try { mtimeMs = fs.statSync(absItemPath).mtimeMs; } catch {}
      const cachedProbe = this.probeCache.get(`${absItemPath}|${mtimeMs}|${item.size}`);
      const knownDur = cachedProbe?.totalDuration || cachedProbe?.duration || prog?.duration || 0;

      episodes.push({
        fileId,
        relPath: itemRel,
        kind,
        cleanTitle,
        origName: item.name,
        epLabel,
        seasonLabel,
        size: item.size,
        sizeText: formatBytes(item.size),
        duration: knownDur,
        durationText: knownDur > 0 ? formatDurationShort(knownDur) : '',
        pct,
        finished: isFinished,
        resumePos: isResumable ? prog.position : 0,
        downloadHref: `${href}?download=1`,
      });
    }

    const historyItems = this.#getFolderHistoryEntries(session, relPrefix);

    const html = renderMediaDirectoryPage({
      token: session.token,
      folderName: session.folderName,
      segments,
      upHref,
      folders,
      episodes,
      historyItems,
    });

    this.#sendCompressed(
      req,
      res,
      200,
      { 'Content-Type': 'text/html; charset=utf-8' },
      html
    );
  }

  #serveFile(filePath, stat, req, res, download, mediaDuration = 0) {
    req.socket?.setNoDelay?.(true);
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const total = stat.size;
    const baseHeaders = {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Connection': 'keep-alive',
      ...(mediaDuration > 0 ? { 'X-Media-Duration': String(mediaDuration) } : {}),
      ...(download ? { 'Content-Disposition': `attachment; filename="${path.basename(filePath)}"` } : {}),
    };

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
      if (!match) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }

      res.writeHead(206, {
        ...baseHeaders,
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': end - start + 1,
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(filePath, { start, end, highWaterMark: 256 * 1024 }).pipe(res);
      return;
    }

    res.writeHead(200, { ...baseHeaders, 'Content-Length': total });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath, { highWaterMark: 256 * 1024 }).pipe(res);
  }

  /**
   * Runs parallel tunnel diagnostics (<= 5s each) for cloudflared and Cloudflare TCP endpoints.
   */
  async diagnoseTunnels() {
    const cfBin = await this.#resolveCloudflaredBin();
    const [cfRes, ffmpegRes, ffprobeRes, tcpApi, tcpEdge] = await Promise.all([
      cfBin
        ? verifyBinaryWithDetails(cfBin, ['--version'], 'cloudflared')
        : Promise.resolve({
            ok: false,
            path: null,
            version: null,
            reason: 'cloudflared not found (ENOENT)',
            blocked: false,
          }),
      diagnoseFfmpeg(),
      diagnoseFfprobe(),
      checkTcpPort('api.trycloudflare.com', 443, 5000),
      checkTcpPort('region1.v2.argotunnel.com', 7844, 5000),
    ]);

    if (!cfRes.ok) {
      appendLog(
        TUNNEL_LOG_PATH,
        `[Diagnostics] cloudflared check failed: reason="${cfRes.reason}" path="${cfBin || 'none'}" err="${cfRes.rawError || ''}"`
      );
    }

    const failedItems = [];
    if (!cfRes.ok) failedItems.push(`cloudflared: ${cfRes.reason}`);
    if (!ffmpegRes.ok) failedItems.push(`ffmpeg: ${ffmpegRes.reason}`);
    if (!ffprobeRes.ok) failedItems.push(`ffprobe: ${ffprobeRes.reason}`);
    if (!tcpApi.ok) failedItems.push('api.trycloudflare.com:443 unreachable');
    if (!tcpEdge.ok) failedItems.push('region1.v2.argotunnel.com:7844 unreachable');

    const summary =
      failedItems.length === 0
        ? 'All binaries and Cloudflare endpoints look healthy.'
        : failedItems.join(' | ');

    const report = {
      cloudflared: {
        ok: cfRes.ok,
        exists: Boolean(cfBin),
        path: cfBin || null,
        reason: cfRes.reason || null,
        version: cfRes.version || null,
      },
      ffmpeg: {
        ok: ffmpegRes.ok,
        exists: Boolean(ffmpegRes.path),
        path: ffmpegRes.path || null,
        reason: ffmpegRes.reason || null,
        version: ffmpegRes.version || null,
        blocked: Boolean(ffmpegRes.blocked),
      },
      ffprobe: {
        ok: ffprobeRes.ok,
        exists: Boolean(ffprobeRes.path),
        path: ffprobeRes.path || null,
        reason: ffprobeRes.reason || null,
        version: ffprobeRes.version || null,
        blocked: Boolean(ffprobeRes.blocked),
      },
      tcp: {
        api443: tcpApi.ok,
        edge7844: tcpEdge.ok,
      },
      summary,
    };

    this.lastDiagnostics = report;
    return report;
  }

  async #startCloudflareTunnel(onStatusUpdate) {
    const bin = await this.#resolveCloudflaredBin();
    if (!this.server || this.stopping) return;

    if (!bin) {
      this.tunnelStatus = null;
      this.tunnelProvider = null;
      this.tunnelError =
        'cloudflared not found. Install it with: winget install Cloudflare.cloudflared, or set CLOUDFLARED_PATH in .env';
      await onStatusUpdate?.(this.getStatus());
      return;
    }

    this.tunnelStatus = '🔗 Starting Cloudflare tunnel…';
    this.tunnelError = null;
    await onStatusUpdate?.(this.getStatus());

    let outcome = await this.#runTunnelAttempt(bin, onStatusUpdate, {
      timeoutMs: 40_000,
      allowPostConnectRetry: true,
    });
    if (outcome.connected || !this.server || this.stopping) return;

    // Retry once on initial start failure
    this.tunnelStatus = '🔄 Retrying Cloudflare tunnel…';
    await onStatusUpdate?.(this.getStatus());
    outcome = await this.#runTunnelAttempt(bin, onStatusUpdate, {
      timeoutMs: 40_000,
      allowPostConnectRetry: false,
    });
    if (outcome.connected || !this.server || this.stopping) return;

    this.tunnelStatus = null;
    this.tunnelProvider = null;
    this.tunnelError = outcome.reason;
    await onStatusUpdate?.(this.getStatus());
  }

  #runTunnelAttempt(bin, onStatusUpdate, { timeoutMs = 40_000, allowPostConnectRetry = true } = {}) {
    const targetOrigin = `http://127.0.0.1:${this.port}`;
    return new Promise((resolve) => {
      let settled = false;
      let candidateUrl = null;
      let registered = false;
      const startedAt = Date.now();
      const lastLines = [];

      const finish = (result) => {
        if (!settled) {
          settled = true;
          clearTimeout(waitTimer);
          resolve(result);
        }
      };

      const killProc = () => {
        if (this.tunnelProc) {
          try {
            this.tunnelProc.kill('SIGKILL');
          } catch {
            // Ignore
          }
          this.tunnelProc = null;
          this.#saveCloudflaredPid(null);
        }
      };

      const waitTimer = setTimeout(() => {
        if (!registered) {
          killProc();
          appendLog(
            TUNNEL_LOG_PATH,
            `[Cloudflare] TIMEOUT after ${Date.now() - startedAt}ms\n${lastLines.join('\n')}`
          );
          const reason = classifyCloudflareFailure(lastLines);
          finish({
            connected: false,
            reason:
              reason === 'Tunnel stopped unexpectedly'
                ? formatBinaryError('cloudflared', { killed: true, signal: 'SIGTERM' })
                : reason,
          });
        }
      }, timeoutMs);
      waitTimer.unref?.();

      let proc;
      try {
        proc = spawn(
          bin,
          [
            'tunnel',
            '--url',
            targetOrigin,
            '--protocol',
            'http2',
            '--edge-ip-version',
            '4',
            '--no-autoupdate',
          ],
          { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
        );
      } catch (err) {
        appendLog(
          TUNNEL_LOG_PATH,
          `[Cloudflare] spawn threw code=${err?.code || 'UNKNOWN'} msg=${err?.message || String(err)}`
        );
        finish({ connected: false, reason: formatBinaryError('cloudflared', err) });
        return;
      }

      this.tunnelProc = proc;
      if (proc.pid) this.#saveCloudflaredPid(proc.pid);

      const onOutput = (chunk) => {
        const text = String(chunk);
        for (const l of text.split(/\r?\n/)) {
          if (l.trim()) {
            lastLines.push(l.trim());
            if (lastLines.length > 30) lastLines.shift();
          }
        }

        const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (match) candidateUrl = match[0];
        if (/Registered tunnel connection/i.test(text)) registered = true;

        if (candidateUrl && registered && this.sessions.size > 0 && !settled) {
          this.tunnelOrigin = candidateUrl;
          this.tunnelProvider = 'Cloudflare';
          this.tunnelStatus = null;
          this.tunnelError = null;
          for (const s of this.sessions.values()) {
            void s.onStatusUpdate?.(this.#formatSessionStatus(s));
          }
          void (this.tunnelStatusCallback || onStatusUpdate)?.(this.getStatus());
          finish({ connected: true });
        }
      };

      proc.stdout?.on('data', onOutput);
      proc.stderr?.on('data', onOutput);
      proc.on('error', (err) => {
        appendLog(
          TUNNEL_LOG_PATH,
          `[Cloudflare] spawn error code=${err.code || 'UNKNOWN'} msg=${err.message}`
        );
        lastLines.push(err.code || err.message);
        if (this.tunnelProc === proc) this.tunnelProc = null;
        this.#saveCloudflaredPid(null);
        finish({ connected: false, reason: formatBinaryError('cloudflared', err) });
      });
      proc.on('exit', (code, signal) => {
        const elapsed = Date.now() - startedAt;
        appendLog(
          TUNNEL_LOG_PATH,
          `[Cloudflare] exit code=${code ?? 0} signal=${signal ?? 'none'} elapsed=${elapsed}ms\n${lastLines.join('\n')}`
        );
        if (this.tunnelProc === proc) this.tunnelProc = null;
        this.#saveCloudflaredPid(null);

        if (!settled) {
          const reason = isWindowsSecurityBlockError(code)
            ? formatBinaryError('cloudflared', code)
            : classifyCloudflareFailure(lastLines);
          finish({ connected: false, reason });
          return;
        }

        if (registered && this.server && !this.stopping && allowPostConnectRetry) {
          this.tunnelOrigin = null;
          this.tunnelProvider = null;
          this.tunnelError = 'Tunnel stopped unexpectedly';
          this.tunnelStatus = '🔗 Starting Cloudflare tunnel…';
          for (const s of this.sessions.values()) {
            void s.onStatusUpdate?.(this.#formatSessionStatus(s));
          }
          void onStatusUpdate?.(this.getStatus());
          void this.#runTunnelAttempt(bin, onStatusUpdate, {
            timeoutMs,
            allowPostConnectRetry: false,
          }).then((retryRes) => {
            if (!retryRes.connected && this.server && !this.stopping) {
              this.tunnelStatus = null;
              this.tunnelError = retryRes.reason;
              for (const s of this.sessions.values()) {
                void s.onStatusUpdate?.(this.#formatSessionStatus(s));
              }
              void onStatusUpdate?.(this.getStatus());
            }
          });
        }
      });
    });
  }

  async #resolveCloudflaredBin() {
    const override = (this.cloudflaredPath || process.env.CLOUDFLARED_PATH || '').trim();
    if (override && fs.existsSync(override)) return override;

    const bundledDir = getBundledBinDir();
    if (bundledDir) {
      const bundled = path.join(bundledDir, 'cloudflared.exe');
      if (fs.existsSync(bundled)) return bundled;
    }

    return this.#whereExe('cloudflared');
  }

  #whereExe(name) {
    if (process.platform !== 'win32') return Promise.resolve(name);
    return new Promise((resolve) => {
      execFile('where.exe', [name], { windowsHide: true, timeout: 4000 }, (err, stdout) => {
        if (err || !stdout) {
          resolve(null);
          return;
        }
        const first = String(stdout)
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l && fs.existsSync(l));
        resolve(first || null);
      });
    });
  }

  #getBinaryVersion(binPath, args) {
    return new Promise((resolve) => {
      execFile(binPath, args, { timeout: 5000, windowsHide: true }, (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, error: err.code || err.message });
          return;
        }
        const line = String(stdout || stderr || '').split(/\r?\n/)[0]?.trim() || 'OK';
        resolve({ ok: true, version: line.slice(0, 48) });
      });
    });
  }

  #cleanupLegacyCloudflared() {
    try {
      if (fs.existsSync(LEGACY_CLOUDFLARED_PATH)) {
        fs.unlinkSync(LEGACY_CLOUDFLARED_PATH);
      }
    } catch {
      // Ignore cleanup errors
    }
  }

  #saveCloudflaredPid(pid) {
    if (!this.store) return;
    this.store.update('media', (prev) => ({
      ...(prev && typeof prev === 'object' ? prev : {}),
      cloudflaredPid: pid,
    }));
  }

  async #cleanupLeftoverCloudflared() {
    const pid = this.store?.get('media')?.cloudflaredPid;
    if (!Number.isInteger(pid) || pid <= 0) return;

    this.#saveCloudflaredPid(null);
    if (process.platform !== 'win32') return;

    execFile(
      'tasklist',
      ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
      { windowsHide: true, timeout: 4000 },
      (err, stdout) => {
        if (err || !stdout) return;
        if (stdout.toLowerCase().includes('cloudflared')) {
          execFile('taskkill', ['/PID', String(pid), '/F'], { windowsHide: true }, () => {});
        }
      }
    );
  }
}
