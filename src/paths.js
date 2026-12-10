import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_LOG_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_LOG_MAX_FILES = 3;

export function getDataDir() {
  const override = String(process.env.HELLFIRE_DATA_DIR ?? '').trim();
  return override ? path.resolve(override) : path.resolve(process.cwd(), 'data');
}

export function getDataFilePath(...segments) {
  return path.join(getDataDir(), ...segments);
}

export function getLogsDir() {
  return path.join(getDataDir(), 'logs');
}

export function getLogFilePath(filename) {
  return path.join(getLogsDir(), filename);
}

export function getThumbsDir() {
  return path.join(getDataDir(), 'thumbs');
}

export function getBinDir() {
  return path.join(getDataDir(), 'bin');
}

export function getBundledBinDir() {
  const override = String(process.env.HELLFIRE_BUNDLED_BIN_DIR ?? '').trim();
  if (override && fs.existsSync(override)) return override;
  const exeDir = path.dirname(process.execPath);
  for (const candidate of [
    path.join(exeDir, 'resources', 'bin'),
    path.join(exeDir, 'bin'),
    path.resolve(process.cwd(), 'src-tauri', 'resources', 'bin'),
  ]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function getBundledAssetPath(relFromNodeModules, fallbackExeRel) {
  const envAssets = String(process.env.HELLFIRE_ASSETS_DIR ?? '').trim();
  if (envAssets) {
    const p = path.join(envAssets, fallbackExeRel);
    if (fs.existsSync(p)) return p;
  }
  const exeRes = path.join(path.dirname(process.execPath), 'resources', 'assets', fallbackExeRel);
  if (fs.existsSync(exeRes)) return exeRes;
  const cwdPath = path.resolve(process.cwd(), 'node_modules', ...relFromNodeModules);
  if (fs.existsSync(cwdPath)) return cwdPath;
  return path.resolve(import.meta.dirname || process.cwd(), '..', 'node_modules', ...relFromNodeModules);
}

export function getHlsTempDir() {
  if (String(process.env.HELLFIRE_DATA_DIR ?? '').trim()) {
    return path.join(getDataDir(), 'hls-temp');
  }
  return path.join(os.tmpdir(), 'hellfire-hls');
}

export function getDefaultMediaInboxDir() {
  if (String(process.env.HELLFIRE_DATA_DIR ?? '').trim()) {
    return path.join(os.homedir(), 'Videos', 'HELLFIRE Media');
  }
  return path.resolve(process.cwd(), 'data', 'media-inbox');
}

export function unpackAsarPath(targetPath) {
  if (!targetPath) return targetPath;
  return String(targetPath).replace(/app\.asar([\\/])/g, 'app.asar.unpacked$1');
}

/**
 * Appends a log line with size-based rotation (5 MB x 3 backups).
 */
export function rotateLogAndAppend(
  filePath,
  message,
  { maxBytes = DEFAULT_LOG_MAX_BYTES, maxFiles = DEFAULT_LOG_MAX_FILES } = {}
) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (fs.existsSync(filePath)) {
      const st = fs.statSync(filePath);
      if (st.size >= maxBytes) {
        for (let i = maxFiles; i >= 1; i--) {
          const src = i === 1 ? filePath : `${filePath}.${i - 1}`;
          const dst = `${filePath}.${i}`;
          if (i === maxFiles && fs.existsSync(dst)) {
            try { fs.unlinkSync(dst); } catch {}
          }
          if (fs.existsSync(src)) {
            try { fs.renameSync(src, dst); } catch {}
          }
        }
      }
    }
    fs.appendFileSync(filePath, `[${new Date().toISOString()}] ${message}\n`, 'utf8');
  } catch {
    // Ignore log write failures
  }
}
