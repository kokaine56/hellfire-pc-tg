import {
  forceTerminateApp,
  getLiveAppByPid,
  listLiveApplications,
} from './liveAppManager.js';

export const PROTECTED_PROCESSES = new Set([
  'system',
  'system idle process',
  'idle',
  'registry',
  'secure system',
  'memory compression',
  'smss',
  'csrss',
  'wininit',
  'services',
  'lsass',
  'svchost',
  'winlogon',
  'dwm',
  'fontdrvhost',
  'explorer',
  'taskmgr',
  'audiodg',
  'conhost',
  'sihost',
  'ctfmon',
  'msmpeng',
  'nissrv',
  'securityhealthservice',
  'securityhealthsystray',
  'smartscreen',
  'mpdefendercoreservice',
]);

/**
 * Checks whether a process is critical/protected and must not be terminated.
 * @param {string} name
 * @param {number} pid
 * @returns {boolean}
 */
export function isProtectedProcess(name, pid) {
  if (!Number.isInteger(pid) || pid <= 4 || pid === process.pid) {
    return true;
  }
  const normalized = String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.exe$/, '');
  return PROTECTED_PROCESSES.has(normalized);
}

/**
 * Lists running processes via the unified live process collector.
 */
export async function listProcesses({
  sortBy = 'ram',
  query = '',
  page = 0,
  pageSize = 10,
} = {}) {
  return listLiveApplications({ view: 'all', sortBy, query, page, pageSize });
}

/**
 * Fetches details for a single process by PID.
 * @param {number} pid
 */
export async function getProcessByPid(pid) {
  return getLiveAppByPid(pid);
}

/**
 * Safely terminates a non-protected process by PID and logs the action.
 * @param {number} pid
 * @param {object} [options]
 */
export async function terminateProcess(pid, { actor = 'admin', taskManager } = {}) {
  return forceTerminateApp(pid, { actor, taskManager });
}
