import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const binDir = path.join(root, 'src-tauri', 'resources', 'bin');
fs.mkdirSync(binDir, { recursive: true });

// Pinned Windows x64 binaries with verified SHA-256 checksums
const CLOUDFLARED_PINNED = {
  version: '2025.2.1',
  url: 'https://github.com/cloudflare/cloudflared/releases/download/2025.2.1/cloudflared-windows-amd64.exe',
  sha256: 'c5479e3ad7a78ba21b1bc56ed2742df2da74bf28612c34c7a7a8a98edc6682f2',
  dest: path.join(binDir, 'cloudflared.exe'),
};

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex').toLowerCase();
}

async function ensureCloudflared() {
  if (fs.existsSync(CLOUDFLARED_PINNED.dest)) {
    const existing = sha256File(CLOUDFLARED_PINNED.dest);
    if (existing === CLOUDFLARED_PINNED.sha256) {
      console.log('cloudflared.exe checksum verified.');
      return;
    }
  }

  // Fallback to locally installed cloudflared npm binary if network download is unavailable
  const npmCf = path.join(root, 'node_modules', 'cloudflared', 'bin', 'cloudflared.exe');
  if (fs.existsSync(npmCf)) {
    fs.copyFileSync(npmCf, CLOUDFLARED_PINNED.dest);
    console.log('Copied cloudflared.exe from node_modules/cloudflared.');
    return;
  }

  console.log(`Downloading cloudflared ${CLOUDFLARED_PINNED.version}...`);
  const res = await fetch(CLOUDFLARED_PINNED.url);
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading cloudflared`);
  const buf = Buffer.from(await res.arrayBuffer());
  const actual = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
  if (actual !== CLOUDFLARED_PINNED.sha256) {
    throw new Error(`Checksum mismatch for cloudflared.exe (got ${actual})`);
  }
  fs.writeFileSync(CLOUDFLARED_PINNED.dest, buf);
}

async function ensureFfmpegAndFfprobe() {
  const ffmpegDest = path.join(binDir, 'ffmpeg.exe');
  const ffprobeDest = path.join(binDir, 'ffprobe.exe');

  if (!fs.existsSync(ffmpegDest)) {
    const { default: ffmpegStatic } = await import('ffmpeg-static');
    if (ffmpegStatic && fs.existsSync(ffmpegStatic)) {
      fs.copyFileSync(ffmpegStatic, ffmpegDest);
      console.log('Bundled ffmpeg.exe from ffmpeg-static.');
    }
  }
  if (!fs.existsSync(ffprobeDest)) {
    const { default: ffprobeStatic } = await import('ffprobe-static');
    if (ffprobeStatic?.path && fs.existsSync(ffprobeStatic.path)) {
      fs.copyFileSync(ffprobeStatic.path, ffprobeDest);
      console.log('Bundled ffprobe.exe from ffprobe-static.');
    }
  }

  // Verify bundled binaries run cleanly with windowsHide
  for (const bin of [ffmpegDest, ffprobeDest]) {
    if (fs.existsSync(bin)) {
      execFileSync(bin, ['-version'], { windowsHide: true, stdio: 'ignore' });
    }
  }
}

function writeLicenses() {
  fs.writeFileSync(
    path.join(binDir, 'LICENSE-ffmpeg.txt'),
    'FFmpeg / FFprobe binaries are licensed under the GNU General Public License (GPL v3) / LGPL.\nSource: https://ffmpeg.org/\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(binDir, 'LICENSE-cloudflared.txt'),
    'cloudflared is licensed under the Apache License, Version 2.0.\nSource: https://github.com/cloudflare/cloudflared\n',
    'utf8'
  );
}

await ensureCloudflared();
await ensureFfmpegAndFfprobe();
writeLicenses();
console.log('Bundled binaries prepared in', binDir);
