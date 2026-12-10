import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runSystemCommand } from '../telemetry/serverMetrics.js';

const MAX_TELEGRAM_FILE_BYTES = 50 * 1024 * 1024; // 50 MB

const PROTECTED_DELETE_PREFIXES = [
  'c:\\windows',
  'c:\\program files',
  'c:\\program files (x86)',
  'c:\\programdata',
];

const PROTECTED_DRIVE_SEGMENTS = ['\\system volume information', '\\$recycle.bin'];

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function isFolderReadable(dirPath) {
  try {
    fs.accessSync(dirPath, fs.constants.R_OK);
    fs.readdirSync(dirPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks whether a path is inside a Windows system folder or Program Files
 * that must be protected from Delete (browsing/sending remain allowed).
 */
export function isProtectedDeletePath(targetPath) {
  const lower = path.resolve(targetPath).toLowerCase();
  for (const prefix of PROTECTED_DELETE_PREFIXES) {
    if (lower === prefix || lower.startsWith(`${prefix}\\`)) {
      return true;
    }
  }
  for (const seg of PROTECTED_DRIVE_SEGMENTS) {
    if (lower.includes(seg)) {
      return true;
    }
  }
  return false;
}

/**
 * Cross-drive PC File Manager with safe canonical path resolution,
 * unreadable-folder detection, 50 MB Telegram send limit, and Recycle Bin delete protection.
 */
export class SafeFileManager {
  /**
   * Lists all available Windows drives (via Get-CimInstance Win32_LogicalDisk)
   * plus quick shortcuts to Desktop, Documents, and Downloads.
   */
  async listRoots() {
    const items = [];

    if (process.platform === 'win32') {
      try {
        const raw = await runSystemCommand(
          'powershell',
          [
            '-NoProfile',
            '-Command',
            "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=2 OR DriveType=3 OR DriveType=4' | Select-Object DeviceID,VolumeName,FreeSpace,Size | ConvertTo-Json -Compress",
          ],
          8000
        );
        if (raw) {
          const parsed = JSON.parse(raw);
          const list = Array.isArray(parsed) ? parsed : [parsed];
          for (const d of list) {
            const driveRoot = `${d.DeviceID}\\`;
            const label = d.VolumeName ? `${d.DeviceID} (${d.VolumeName})` : `${d.DeviceID} Local Disk`;
            const free = Number(d.FreeSpace) > 0 ? `${formatBytes(Number(d.FreeSpace))} free` : '';
            items.push({
              name: free ? `${label} · ${free}` : label,
              shortName: d.DeviceID,
              path: driveRoot,
              isDir: true,
              accessible: isFolderReadable(driveRoot),
              sizeBytes: 0,
              isShortcut: false,
            });
          }
        }
      } catch {
        // Fallback below
      }
    }

    if (items.length === 0) {
      const fallbackRoot = process.platform === 'win32' ? 'C:\\' : '/';
      items.push({
        name: fallbackRoot,
        shortName: fallbackRoot,
        path: fallbackRoot,
        isDir: true,
        accessible: isFolderReadable(fallbackRoot),
        sizeBytes: 0,
        isShortcut: false,
      });
    }

    const home = os.homedir();
    for (const folder of ['Desktop', 'Documents', 'Downloads']) {
      const p = path.join(home, folder);
      if (fs.existsSync(p)) {
        items.push({
          name: `⭐ ${folder}`,
          shortName: folder,
          path: fs.realpathSync(p),
          isDir: true,
          accessible: isFolderReadable(p),
          sizeBytes: 0,
          isShortcut: true,
        });
      }
    }

    return items;
  }

  /**
   * Normalizes and resolves a path cleanly.
   * @param {string} targetPath
   * @returns {string}
   */
  validatePath(targetPath) {
    if (!targetPath || typeof targetPath !== 'string' || targetPath.includes('\0')) {
      throw new Error('Invalid path.');
    }
    return fs.realpathSync(path.resolve(targetPath));
  }

  /**
   * Lists a directory (folders first, then files), paginated at 8 items per page.
   * Rejects unreadable folders with "🔒 Access denied".
   */
  listDirectory(dirPath, { page = 0, pageSize = 8 } = {}) {
    const safeDir = this.validatePath(dirPath);
    let entries;
    try {
      entries = fs.readdirSync(safeDir, { withFileTypes: true });
    } catch {
      throw new Error('🔒 Access denied');
    }

    const items = [];
    for (const entry of entries) {
      const full = path.join(safeDir, entry.name);
      try {
        const real = fs.realpathSync(full);
        const stat = fs.statSync(real);
        const isDir = stat.isDirectory();
        items.push({
          name: entry.name,
          shortName: entry.name,
          path: real,
          isDir,
          accessible: isDir ? isFolderReadable(real) : true,
          sizeBytes: isDir ? 0 : stat.size,
        });
      } catch {
        if (entry.isDirectory()) {
          items.push({
            name: entry.name,
            shortName: entry.name,
            path: full,
            isDir: true,
            accessible: false,
            sizeBytes: 0,
          });
        }
      }
    }

    items.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const total = items.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const parentDir = path.dirname(safeDir);

    return {
      currentDir: safeDir,
      parentDir: parentDir !== safeDir ? parentDir : null,
      total,
      page: safePage,
      totalPages,
      items: items.slice(safePage * pageSize, (safePage + 1) * pageSize),
    };
  }

  /**
   * Validates a file for sending to Telegram (<= 50 MB, non-directory) and logs audit.
   */
  prepareFileSend(filePath, { actor = 'admin', taskManager } = {}) {
    const safePath = this.validatePath(filePath);
    const stat = fs.statSync(safePath);
    if (stat.isDirectory()) {
      throw new Error('Cannot send a folder. Select a file.');
    }
    if (stat.size > MAX_TELEGRAM_FILE_BYTES) {
      throw new Error(`File too large (${formatBytes(stat.size)}). Telegram limit is 50 MB.`);
    }
    taskManager?.recordAudit(
      actor,
      'file:send',
      `Sent ${path.basename(safePath)} (${formatBytes(stat.size)})`
    );
    return { path: safePath, name: path.basename(safePath), sizeBytes: stat.size };
  }

  /**
   * Moves a non-system file (never folders) to the Windows Recycle Bin and logs audit.
   */
  async moveToRecycleBin(filePath, { actor = 'admin', taskManager } = {}) {
    const safePath = this.validatePath(filePath);
    if (isProtectedDeletePath(safePath)) {
      throw new Error('Protected system folder: files here cannot be deleted.');
    }
    const stat = fs.statSync(safePath);
    if (stat.isDirectory()) {
      throw new Error('Folders cannot be deleted. Files only.');
    }

    if (process.platform === 'win32') {
      const escaped = safePath.replace(/'/g, "''");
      const ps = `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('${escaped}', 'OnlyErrorDialogs', 'SendToRecycleBin')`;
      await runSystemCommand('powershell', ['-NoProfile', '-Command', ps], 8000);
    } else {
      fs.unlinkSync(safePath);
    }

    taskManager?.recordAudit(
      actor,
      'file:delete',
      `Recycled ${path.basename(safePath)} (${formatBytes(stat.size)})`
    );
    return { name: path.basename(safePath), sizeBytes: stat.size };
  }
}
