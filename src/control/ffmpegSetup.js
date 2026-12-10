import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { getBinDir, getBundledBinDir, getLogFilePath, rotateLogAndAppend, unpackAsarPath } from '../paths.js';

const BIN_DIR = getBinDir();
const LOCAL_FFMPEG_PATH = path.join(BIN_DIR, 'ffmpeg.exe');
const LOCAL_FFPROBE_PATH = path.join(BIN_DIR, 'ffprobe.exe');
const FFMPEG_LOG_PATH = getLogFilePath('ffmpeg-setup.log');
const FFMPEG_ZIP_URL =
  'https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip';

let setupPromise = null;
let ffmpegBlocked = false;
let ffprobeBlocked = false;
let lastFfmpegCheck = null;
let lastFfprobeCheck = null;

export function isFfmpegBlocked() {
  return ffmpegBlocked;
}

export function isFfprobeBlocked() {
  return ffprobeBlocked;
}

export function getLastBinaryChecks() {
  return { ffmpeg: lastFfmpegCheck, ffprobe: lastFfprobeCheck };
}

export function isWindowsSecurityBlockError(errOrCode) {
  const code = typeof errOrCode === 'object' && errOrCode !== null ? errOrCode.code : errOrCode;
  const upper = String(code ?? '').toUpperCase();
  if (upper === 'EPERM' || upper === 'EACCES' || upper === 'UNKNOWN') return true;
  const num = Number(code);
  return (
    num === 0xc0e90002 ||
    num === -1058471934 ||
    num === -1073741510 ||
    num === 0xc000013a ||
    upper === '0XC0E90002'
  );
}

export function getShortBinaryErrorCode(errOrCode) {
  const isObj = typeof errOrCode === 'object' && errOrCode !== null;
  const code = isObj ? errOrCode.code : errOrCode;
  if (isObj && errOrCode.killed && (errOrCode.signal === 'SIGTERM' || errOrCode.signal === 'SIGKILL')) {
    return 'TIMEOUT';
  }
  const num = Number(code);
  if (num === 0xc0e90002 || num === -1058471934 || String(code ?? '').toUpperCase() === '0XC0E90002') {
    return '0xC0E90002';
  }
  if (num === -1073741510 || num === 0xc000013a) {
    return '-1073741510';
  }
  if (code !== undefined && code !== null && String(code).trim() !== '') {
    return String(code).trim();
  }
  return 'UNKNOWN';
}

export function formatBinaryError(name, errOrCode) {
  const shortCode = getShortBinaryErrorCode(errOrCode);
  const exeName = name.endsWith('.exe') ? name : `${name}.exe`;
  if (shortCode === 'ENOENT') {
    if (name === 'ffmpeg' || name === 'ffprobe') {
      return `${name} not found. Install with: winget install --id Gyan.FFmpeg -e`;
    }
    return `${name} not found (${shortCode})`;
  }
  if (isWindowsSecurityBlockError(errOrCode)) {
    return `Windows Security is blocking ${exeName} (Smart App Control or antivirus). Allow it in Windows Security → Protection history.`;
  }
  if (shortCode === 'TIMEOUT' || shortCode === 'ETIMEDOUT') {
    return `${name} took too long`;
  }
  return `${name} failed (${shortCode})`;
}

function logFfmpegSetup(msg) {
  rotateLogAndAppend(FFMPEG_LOG_PATH, msg);
}

function findInPath(exeName) {
  if (process.platform !== 'win32') return null;
  // Synchronous check is avoided; callers use async resolve helpers
  return exeName;
}

function whereExe(name) {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const proc = execFile('where.exe', [name], { windowsHide: true, timeout: 4000 }, (err, stdout) => {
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
      proc?.on('error', () => resolve(null));
    } catch {
      resolve(null);
    }
  });
}

export function verifyBinaryWithDetails(binPath, args = ['-version'], name = 'binary') {
  return new Promise((resolve) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      const reason = formatBinaryError(name, err);
      const blocked = isWindowsSecurityBlockError(err);
      if (blocked && name === 'ffmpeg') {
        ffmpegBlocked = true;
      }
      if (blocked && name === 'ffprobe') {
        ffprobeBlocked = true;
      }
      resolve({
        ok: false,
        path: binPath,
        version: null,
        reason,
        blocked,
        rawError: `${err?.code ?? ''} ${err?.message || String(err)}`.trim(),
      });
    };

    try {
      const child = execFile(
        binPath,
        args,
        { timeout: 5000, windowsHide: true },
        (err, stdout, stderr) => {
          if (settled) return;
          if (err) {
            fail(err);
            return;
          }
          settled = true;
          const line = String(stdout || stderr || '').split(/\r?\n/)[0]?.trim() || 'OK';
          resolve({
            ok: true,
            path: binPath,
            version: line.slice(0, 64),
            reason: null,
            blocked: false,
          });
        }
      );
      child?.on('error', fail);
    } catch (err) {
      fail(err);
    }
  });
}

function findWingetBinary(exeName) {
  const localAppData = process.env.LOCALAPPDATA || '';
  if (!localAppData) return null;
  const wingetRoot = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
  try {
    if (!fs.existsSync(wingetRoot)) return null;
    for (const entry of fs.readdirSync(wingetRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.toLowerCase().includes('ffmpeg')) continue;
      const hit = findFileRecursive(path.join(wingetRoot, entry.name), exeName);
      if (hit) return hit;
    }
  } catch {
    // Ignore WinGet scan error
  }
  return null;
}

async function findRawFfmpegPath() {
  const envPath = (process.env.FFMPEG_PATH ?? '').trim();
  if (envPath && fs.existsSync(envPath)) return envPath;
  const bundledDir = getBundledBinDir();
  if (bundledDir) {
    const bundled = path.join(bundledDir, 'ffmpeg.exe');
    if (fs.existsSync(bundled)) return bundled;
  }
  const fromPath = await whereExe('ffmpeg');
  if (fromPath) return fromPath;
  const fromWinget = findWingetBinary('ffmpeg.exe');
  if (fromWinget) return fromWinget;
  if (fs.existsSync(LOCAL_FFMPEG_PATH)) return LOCAL_FFMPEG_PATH;
  const unpackedFfmpeg = unpackAsarPath(ffmpegStatic);
  if (unpackedFfmpeg && fs.existsSync(unpackedFfmpeg)) return unpackedFfmpeg;
  return null;
}

async function findRawFfprobePath() {
  const envPath = (process.env.FFPROBE_PATH ?? '').trim();
  if (envPath && fs.existsSync(envPath)) return envPath;
  const bundledDir = getBundledBinDir();
  if (bundledDir) {
    const bundled = path.join(bundledDir, 'ffprobe.exe');
    if (fs.existsSync(bundled)) return bundled;
  }
  const fromPath = await whereExe('ffprobe');
  if (fromPath) return fromPath;
  const fromWinget = findWingetBinary('ffprobe.exe');
  if (fromWinget) return fromWinget;
  if (fs.existsSync(LOCAL_FFPROBE_PATH)) return LOCAL_FFPROBE_PATH;
  const unpackedFfprobe = unpackAsarPath(ffprobeStatic?.path);
  if (unpackedFfprobe && fs.existsSync(unpackedFfprobe)) return unpackedFfprobe;
  return null;
}

export async function diagnoseFfmpeg() {
  const resolved = await findRawFfmpegPath();
  if (!resolved) {
    lastFfmpegCheck = {
      ok: false,
      path: null,
      version: null,
      reason: 'ffmpeg not found. Install with: winget install --id Gyan.FFmpeg -e',
      blocked: ffmpegBlocked,
    };
    return lastFfmpegCheck;
  }
  const res = await verifyBinaryWithDetails(resolved, ['-version'], 'ffmpeg');
  if (!res.ok) {
    logFfmpegSetup(`[Diagnostics] ffmpeg failed at "${resolved}": ${res.rawError}`);
  }
  lastFfmpegCheck = res;
  return res;
}

export async function diagnoseFfprobe() {
  const resolved = await findRawFfprobePath();
  if (!resolved) {
    lastFfprobeCheck = {
      ok: false,
      path: null,
      version: null,
      reason: 'ffprobe not found. Install with: winget install --id Gyan.FFmpeg -e',
      blocked: ffprobeBlocked,
    };
    return lastFfprobeCheck;
  }
  const res = await verifyBinaryWithDetails(resolved, ['-version'], 'ffprobe');
  if (!res.ok) {
    logFfmpegSetup(`[Diagnostics] ffprobe failed at "${resolved}": ${res.rawError}`);
  }
  lastFfprobeCheck = res;
  return res;
}

/**
 * Resolves ffmpeg.exe in order: FFMPEG_PATH -> PATH -> winget -> data/bin -> ffmpeg-static.
 * Returns null if Windows Security has blocked ffmpeg so callers fall back to direct playback.
 */
export async function resolveFfmpegBinary() {
  if (ffmpegBlocked) return null;
  return findRawFfmpegPath();
}

/**
 * Resolves ffprobe.exe in order: FFPROBE_PATH -> PATH -> winget -> data/bin -> ffprobe-static.
 * Returns null if Windows Security has blocked ffprobe so callers fall back to direct playback.
 */
export async function resolveFfprobeBinary() {
  if (ffprobeBlocked) return null;
  return findRawFfprobePath();
}

/**
 * Ensures both ffmpeg.exe and ffprobe.exe are checked/available at startup and Media Server start.
 */
export async function ensureFfmpegReady() {
  if (ffmpegBlocked && ffprobeBlocked) {
    return { ffmpeg: null, ffprobe: null };
  }

  const [ffmpegDiag, ffprobeDiag] = await Promise.all([
    diagnoseFfmpeg(),
    diagnoseFfprobe(),
  ]);

  if (ffmpegDiag.ok && ffprobeDiag.ok) {
    return { ffmpeg: ffmpegDiag.path, ffprobe: ffprobeDiag.path };
  }
  if (ffmpegDiag.blocked || ffprobeDiag.blocked) {
    return {
      ffmpeg: ffmpegDiag.ok ? ffmpegDiag.path : null,
      ffprobe: ffprobeDiag.ok ? ffprobeDiag.path : null,
    };
  }

  if (!setupPromise) {
    setupPromise = downloadAndExtractFfmpeg().finally(() => {
      setupPromise = null;
    });
  }
  return setupPromise;
}

async function downloadAndExtractFfmpeg() {
  if (process.platform !== 'win32') {
    return { ffmpeg: await resolveFfmpegBinary(), ffprobe: await resolveFfprobeBinary() };
  }

  const delays = [0, 2000, 5000];
  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (delays[attempt] > 0) {
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }

    const tmpZip = path.join(BIN_DIR, `ffmpeg.zip.tmp.${process.pid}`);
    const finalZip = path.join(BIN_DIR, `ffmpeg-build.${process.pid}.zip`);
    const extractDir = path.join(os.tmpdir(), `hellfire-ffmpeg-ext-${process.pid}-${Date.now()}`);

    try {
      fs.mkdirSync(BIN_DIR, { recursive: true });
      const res = await fetch(FFMPEG_ZIP_URL, {
        redirect: 'follow',
        signal: AbortSignal.timeout(180_000),
      });
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}`);
      }

      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmpZip));
      const stat = fs.statSync(tmpZip);
      if (stat.size < 10 * 1024 * 1024) {
        throw new Error(`Zip too small (${stat.size} bytes)`);
      }

      fs.renameSync(tmpZip, finalZip);
      fs.mkdirSync(extractDir, { recursive: true });

      await new Promise((resolve, reject) => {
        const ps = `Expand-Archive -LiteralPath '${finalZip.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`;
        execFile('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true, timeout: 120_000 }, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });

      const foundFfmpeg = findFileRecursive(extractDir, 'ffmpeg.exe');
      const foundFfprobe = findFileRecursive(extractDir, 'ffprobe.exe');
      if (!foundFfmpeg || !foundFfprobe) {
        throw new Error('ffmpeg.exe or ffprobe.exe missing from archive');
      }

      fs.copyFileSync(foundFfmpeg, `${LOCAL_FFMPEG_PATH}.tmp`);
      fs.renameSync(`${LOCAL_FFMPEG_PATH}.tmp`, LOCAL_FFMPEG_PATH);
      fs.copyFileSync(foundFfprobe, `${LOCAL_FFPROBE_PATH}.tmp`);
      fs.renameSync(`${LOCAL_FFPROBE_PATH}.tmp`, LOCAL_FFPROBE_PATH);

      // Wait 3 seconds to detect if Windows Security / antivirus quarantines the binary
      await new Promise((r) => setTimeout(r, 3000));
      if (!fs.existsSync(LOCAL_FFMPEG_PATH) || !fs.existsSync(LOCAL_FFPROBE_PATH)) {
        ffmpegBlocked = true;
        logFfmpegSetup('Antivirus removed downloaded ffmpeg/ffprobe binaries');
        return { ffmpeg: null, ffprobe: null };
      }

      const [res1, res2] = await Promise.all([
        verifyBinaryWithDetails(LOCAL_FFMPEG_PATH, ['-version'], 'ffmpeg'),
        verifyBinaryWithDetails(LOCAL_FFPROBE_PATH, ['-version'], 'ffprobe'),
      ]);
      if (!res1.ok || !res2.ok) {
        ffmpegBlocked = true;
        logFfmpegSetup(
          `Blocked downloaded ffmpeg/ffprobe: ffmpeg="${res1.rawError || 'ok'}" ffprobe="${res2.rawError || 'ok'}"`
        );
        return { ffmpeg: null, ffprobe: null };
      }

      logFfmpegSetup('Downloaded and verified ffmpeg.exe + ffprobe.exe into data/bin/');
      return { ffmpeg: LOCAL_FFMPEG_PATH, ffprobe: LOCAL_FFPROBE_PATH };
    } catch (err) {
      logFfmpegSetup(
        `Attempt ${attempt + 1} failed: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      for (const p of [tmpZip, finalZip]) {
        try {
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {
          // Ignore
        }
      }
      try {
        if (fs.existsSync(extractDir)) fs.rmSync(extractDir, { recursive: true, force: true });
      } catch {
        // Ignore
      }
    }
  }

  return {
    ffmpeg: await resolveFfmpegBinary(),
    ffprobe: await resolveFfprobeBinary(),
  };
}

function findFileRecursive(dir, targetName) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = findFileRecursive(full, targetName);
      if (hit) return hit;
    } else if (entry.name.toLowerCase() === targetName.toLowerCase()) {
      return full;
    }
  }
  return null;
}
