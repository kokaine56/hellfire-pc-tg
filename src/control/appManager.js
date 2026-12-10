import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { runSystemCommand } from '../telemetry/serverMetrics.js';
import { discoverProcesses } from './liveAppManager.js';
import { isProtectedProcess } from './processManager.js';

function envPath(...segments) {
  return path.join(...segments.filter(Boolean));
}

const LOCAL_APP_DATA = process.env.LOCALAPPDATA || '';
const APP_DATA = process.env.APPDATA || '';
const PROGRAM_FILES = process.env.ProgramFiles || 'C:\\Program Files';
const PROGRAM_FILES_X86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const SYSTEM_ROOT = process.env.SystemRoot || 'C:\\Windows';

/**
 * Predefined allowlist of safe applications that can be launched or closed.
 * No arbitrary shell commands are ever permitted.
 */
export const APP_ALLOWLIST = [
  {
    id: 'antigravity',
    name: 'Antigravity IDE',
    processName: 'Antigravity.exe',
    altProcessNames: ['agy.exe'],
    candidates: [
      envPath(LOCAL_APP_DATA, 'Programs', 'Antigravity', 'Antigravity.exe'),
      envPath(PROGRAM_FILES, 'Antigravity', 'Antigravity.exe'),
    ],
    args: [],
  },
  {
    id: 'vscode',
    name: 'VS Code',
    processName: 'Code.exe',
    candidates: [
      envPath(LOCAL_APP_DATA, 'Programs', 'Microsoft VS Code', 'Code.exe'),
      envPath(PROGRAM_FILES, 'Microsoft VS Code', 'Code.exe'),
    ],
    args: [],
  },
  {
    id: 'chrome',
    name: 'Chrome',
    processName: 'chrome.exe',
    candidates: [
      envPath(PROGRAM_FILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      envPath(PROGRAM_FILES_X86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      envPath(LOCAL_APP_DATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ],
    args: [],
  },
  {
    id: 'spotify',
    name: 'Spotify',
    processName: 'Spotify.exe',
    candidates: [
      envPath(APP_DATA, 'Spotify', 'Spotify.exe'),
      envPath(LOCAL_APP_DATA, 'Microsoft', 'WindowsApps', 'Spotify.exe'),
    ],
    args: [],
  },
  {
    id: 'discord',
    name: 'Discord',
    processName: 'Discord.exe',
    candidates: [envPath(LOCAL_APP_DATA, 'Discord', 'Update.exe')],
    args: ['--processStart', 'Discord.exe'],
  },
  {
    id: 'telegram',
    name: 'Telegram Desktop',
    processName: 'Telegram.exe',
    candidates: [
      envPath(APP_DATA, 'Telegram Desktop', 'Telegram.exe'),
      envPath(PROGRAM_FILES, 'Telegram Desktop', 'Telegram.exe'),
    ],
    args: [],
  },
  {
    id: 'notepad',
    name: 'Notepad',
    processName: 'notepad.exe',
    candidates: [envPath(SYSTEM_ROOT, 'System32', 'notepad.exe')],
    args: [],
  },
  {
    id: 'calc',
    name: 'Calculator',
    processName: 'CalculatorApp.exe',
    candidates: [envPath(SYSTEM_ROOT, 'System32', 'calc.exe')],
    args: [],
  },
];

/**
 * Resolves the executable path for an allowlisted app if installed.
 * @param {typeof APP_ALLOWLIST[number]} app
 * @returns {string | null}
 */
export function resolveAppExecutable(app) {
  for (const candidate of app.candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Returns status for all allowlisted applications (installed, running, instances, RAM).
 */
export async function listAllowlistedApps() {
  const { apps } = await discoverProcesses();
  const byExe = new Map();
  for (const proc of apps) {
    const key = proc.exeName.toLowerCase();
    const prev = byExe.get(key) ?? { name: proc.exeName, instances: 0, memoryMb: 0 };
    prev.instances += 1;
    prev.memoryMb += proc.memoryMb;
    byExe.set(key, prev);
  }

  return APP_ALLOWLIST.map((app) => {
    const exePath = resolveAppExecutable(app);
    const names = [app.processName, ...(app.altProcessNames ?? [])];
    const match = names.map((n) => byExe.get(n.toLowerCase())).find(Boolean);

    return {
      id: app.id,
      name: app.name,
      processName: match?.name ?? app.processName,
      installed: Boolean(exePath),
      exePath,
      running: Boolean(match),
      instances: match?.instances ?? 0,
      memoryMb: match?.memoryMb ?? 0,
    };
  });
}

/**
 * Returns status for a single allowlisted application.
 * @param {string} appId
 */
export async function getAllowlistedApp(appId) {
  const all = await listAllowlistedApps();
  return all.find((a) => a.id === appId) ?? null;
}

/**
 * Safely launches an allowlisted application without shell invocation.
 * @param {string} appId
 * @param {object} [options]
 * @param {string} [options.actor='admin']
 * @param {import('../tasks/taskManager.js').TaskManager} [options.taskManager]
 */
export async function launchAllowlistedApp(appId, { actor = 'admin', taskManager } = {}) {
  const def = APP_ALLOWLIST.find((a) => a.id === appId);
  if (!def) {
    throw new Error(`Application "${appId}" is not in the allowlist.`);
  }
  const exePath = resolveAppExecutable(def);
  if (!exePath) {
    throw new Error(`${def.name} is not installed on this PC.`);
  }

  const child = spawn(exePath, def.args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();

  taskManager?.recordAudit(actor, 'app:launch', `Launched ${def.name}`);
  return def;
}

/**
 * Safely closes all processes for an allowlisted application.
 * @param {string} appId
 * @param {object} [options]
 * @param {string} [options.actor='admin']
 * @param {import('../tasks/taskManager.js').TaskManager} [options.taskManager]
 */
export async function closeAllowlistedApp(appId, { actor = 'admin', taskManager } = {}) {
  const status = await getAllowlistedApp(appId);
  if (!status) {
    throw new Error(`Application "${appId}" is not in the allowlist.`);
  }
  if (!status.running) {
    throw new Error(`${status.name} is not currently running.`);
  }
  if (isProtectedProcess(status.processName, 99999)) {
    throw new Error(`Refused: ${status.processName} is protected.`);
  }

  if (process.platform === 'win32') {
    await runSystemCommand('taskkill', ['/IM', status.processName, '/T', '/F']);
  } else {
    await runSystemCommand('pkill', ['-f', status.processName]);
  }

  taskManager?.recordAudit(actor, 'app:close', `Closed ${status.name} (${status.processName})`);
  return status;
}
