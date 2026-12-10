import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { runSystemCommand } from '../telemetry/serverMetrics.js';
import { getLogFilePath, rotateLogAndAppend } from '../paths.js';
import { resolveFfmpegBinary } from './ffmpegSetup.js';

let pendingPowerAction = null; // 'restart' | 'shutdown' | null
let isCapturingCamera = false;

function writeCameraLog(text) {
  rotateLogAndAppend(getLogFilePath('camera.log'), text);
}

function execFfmpeg(bin, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    );
  });
}

function parseDshowVideoDevices(stderr) {
  const devices = [];
  let inVideoSection = false;
  for (const line of String(stderr || '').split(/\r?\n/)) {
    if (/DirectShow video devices/i.test(line)) {
      inVideoSection = true;
      continue;
    }
    if (/DirectShow audio devices/i.test(line)) {
      inVideoSection = false;
      continue;
    }
    if (/Alternative name/i.test(line)) continue;

    // Matches either `"Name" (video)` or `"Name"` inside DirectShow video devices section
    const explicitVideo = line.match(/"([^"]+)"\s*\(video\)/i);
    if (explicitVideo) {
      devices.push(explicitVideo[1]);
      continue;
    }
    if (inVideoSection) {
      const quoted = line.match(/"([^"]+)"/);
      if (quoted) devices.push(quoted[1]);
    }
  }
  return devices;
}

function mapCameraError(error, stderr) {
  const combined = `${stderr}\n${error?.message || ''}`.toLowerCase();
  if (error?.killed || error?.signal === 'SIGKILL' || error?.code === 'ETIMEDOUT' || combined.includes('timed out')) {
    return 'Camera capture timed out after 15 seconds.';
  }
  if (
    combined.includes('access is denied') ||
    combined.includes('permission') ||
    combined.includes('privacy') ||
    combined.includes('0x80070005')
  ) {
    return 'Camera blocked. Turn on Windows Settings → Privacy → Camera → "Let desktop apps access your camera".';
  }
  if (
    combined.includes('in use') ||
    combined.includes('busy') ||
    combined.includes('0x80070020') ||
    combined.includes('could not run') ||
    combined.includes('cannot open')
  ) {
    return 'Camera is in use by another app.';
  }
  if (
    combined.includes('no video') ||
    combined.includes('could not find') ||
    combined.includes('no such') ||
    combined.includes('0x80070490')
  ) {
    return 'No camera found.';
  }
  return 'Camera capture failed. Check camera connection or permissions.';
}

export function getPendingPowerAction() {
  return pendingPowerAction;
}

/**
 * Captures the Windows desktop screen to a temporary PNG file.
 * @returns {Promise<string>} Path to the temporary PNG file.
 */
export async function captureScreenshot() {
  if (process.platform !== 'win32') {
    throw new Error('Screenshot capture is only supported on Windows.');
  }
  const outPath = path.join(os.tmpdir(), `hellfire-screen-${Date.now()}.png`);
  const ps = [
    'Add-Type -AssemblyName System.Windows.Forms;',
    'Add-Type -AssemblyName System.Drawing;',
    '$b = [System.Windows.Forms.SystemInformation]::VirtualScreen;',
    '$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height;',
    '$g = [System.Drawing.Graphics]::FromImage($bmp);',
    '$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size);',
    `$bmp.Save('${outPath.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png);`,
    '$g.Dispose(); $bmp.Dispose();',
  ].join(' ');

  await runSystemCommand('powershell', ['-NoProfile', '-Command', ps], 10_000);
  if (!fs.existsSync(outPath)) {
    throw new Error('Failed to capture screenshot.');
  }
  return outPath;
}

/**
 * Captures a webcam photo using ffmpeg-static (or FFMPEG_PATH) via DirectShow.
 * Prevents concurrent captures and maps errors to clean user-facing messages.
 */
export async function captureCamera() {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'Camera capture is only supported on Windows.' };
  }
  if (isCapturingCamera) {
    return { ok: false, error: 'Camera capture already in progress.' };
  }

  const bin = await resolveFfmpegBinary();
  if (!bin) {
    return {
      ok: false,
      error: 'ffmpeg binary not found. Run npm rebuild ffmpeg-static or set FFMPEG_PATH in .env.',
    };
  }

  isCapturingCamera = true;
  const jpgPath = path.join(os.tmpdir(), `hellfire-cam-${Date.now()}.jpg`);

  try {
    let deviceName = (process.env.FFMPEG_CAMERA ?? '').trim();
    if (!deviceName) {
      const listRes = await execFfmpeg(
        bin,
        ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'],
        10_000
      );
      const devices = parseDshowVideoDevices(listRes.stderr);
      if (devices.length === 0) {
        writeCameraLog(listRes.stderr || listRes.error?.message || 'No DirectShow video devices');
        return { ok: false, error: 'No camera found.' };
      }
      deviceName = devices[0];
    }

    const capRes = await execFfmpeg(
      bin,
      ['-hide_banner', '-f', 'dshow', '-i', `video=${deviceName}`, '-ss', '1', '-frames:v', '1', '-y', jpgPath],
      15_000
    );

    if (capRes.error || !fs.existsSync(jpgPath)) {
      writeCameraLog(capRes.stderr || capRes.error?.message || 'Unknown ffmpeg capture error');
      fs.unlink(jpgPath, () => {});
      return { ok: false, error: mapCameraError(capRes.error, capRes.stderr) };
    }

    return { ok: true, filePath: jpgPath };
  } finally {
    isCapturingCamera = false;
  }
}

/**
 * Locks the Windows workstation via execFile.
 */
export async function lockWorkstation({ actor = 'admin', taskManager } = {}) {
  if (process.platform !== 'win32') {
    throw new Error('Lock workstation is only supported on Windows.');
  }
  await runSystemCommand('rundll32.exe', ['user32.dll,LockWorkStation'], 5000);
  taskManager?.recordAudit(actor, 'pc:lock', 'Locked workstation');
}

/**
 * Executes a confirmed power action (sleep, 30s restart, 30s shutdown, or cancel).
 * @param {'sleep' | 'restart' | 'shutdown' | 'cancel'} mode
 */
export async function executePowerAction(mode, { actor = 'admin', taskManager } = {}) {
  if (process.platform !== 'win32') {
    throw new Error('Power actions are only supported on Windows.');
  }
  if (mode === 'sleep') {
    await runSystemCommand('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], 5000);
    taskManager?.recordAudit(actor, 'pc:sleep', 'Put PC to sleep');
    return 'PC is going to sleep.';
  }
  if (mode === 'restart') {
    await runSystemCommand('shutdown.exe', ['/r', '/t', '30'], 5000);
    pendingPowerAction = 'restart';
    taskManager?.recordAudit(actor, 'pc:restart', 'Scheduled restart in 30s');
    return 'Restart scheduled in 30 seconds.';
  }
  if (mode === 'shutdown') {
    await runSystemCommand('shutdown.exe', ['/s', '/t', '30'], 5000);
    pendingPowerAction = 'shutdown';
    taskManager?.recordAudit(actor, 'pc:shutdown', 'Scheduled shutdown in 30s');
    return 'Shutdown scheduled in 30 seconds.';
  }
  if (mode === 'cancel') {
    await runSystemCommand('shutdown.exe', ['/a'], 5000);
    pendingPowerAction = null;
    taskManager?.recordAudit(actor, 'pc:power_cancel', 'Cancelled pending shutdown/restart');
    return 'Pending restart/shutdown cancelled.';
  }
  throw new Error(`Unknown power action: ${mode}`);
}

/**
 * Adjusts Windows master volume via WScript.Shell media keys.
 * @param {'up' | 'down' | 'mute'} action
 */
export async function adjustVolume(action, { actor = 'admin', taskManager } = {}) {
  if (process.platform !== 'win32') {
    throw new Error('Volume control is only supported on Windows.');
  }
  const keyMap = { up: 175, down: 174, mute: 173 };
  const code = keyMap[action];
  if (!code) throw new Error(`Invalid volume action: ${action}`);

  const repeat = action === 'mute' ? 1 : 2;
  const ps = `$w = New-Object -ComObject WScript.Shell; 1..${repeat} | ForEach-Object { $w.SendKeys([char]${code}) }`;
  await runSystemCommand('powershell', ['-NoProfile', '-Command', ps], 5000);
  taskManager?.recordAudit(actor, `pc:volume_${action}`, `Volume ${action}`);
}
