import fs from 'node:fs';
import path from 'node:path';
import { getDataFilePath, getLogFilePath, rotateLogAndAppend } from '../paths.js';

export const SCHEMA_VERSION = 1;

const DEBOUNCE_MS = 500;

function writeStoreLog(message) {
  rotateLogAndAppend(getLogFilePath('store.log'), message);
}

/**
 * Atomic, debounced JSON settings store (`data/hellfire.db.json`) with
 * schema versioning, corrupt-file recovery (.bad), and legacy migration.
 */
export class Store {
  /**
   * @param {object} [options]
   * @param {string} [options.filePath]
   * @param {object} [options.defaults]
   * @param {boolean} [options.migrateLegacy=true]
   */
  constructor({ filePath = getDataFilePath('hellfire.db.json'), defaults = {}, migrateLegacy = true } = {}) {
    this.filePath = filePath;
    this.defaults = structuredClone(defaults);
    this.migrateLegacy = migrateLegacy;
    this.flushTimer = null;
    this.dirty = false;
    this.data = this.#load();
  }

  get(key, defaultValue = undefined) {
    if (Object.prototype.hasOwnProperty.call(this.data, key)) {
      return this.data[key];
    }
    return defaultValue;
  }

  set(key, value) {
    if (key === 'schemaVersion') return value;
    this.data[key] = value;
    this.#scheduleWrite();
    return value;
  }

  update(key, fn) {
    const current = this.get(key);
    const next = fn(current === undefined ? undefined : structuredClone(current));
    return this.set(key, next);
  }

  getAll() {
    return structuredClone(this.data);
  }

  /**
   * Resets all persisted settings back to defaults (preserving schemaVersion).
   */
  reset(newDefaults = this.defaults) {
    this.data = {
      schemaVersion: SCHEMA_VERSION,
      ...structuredClone(newDefaults),
    };
    this.flush();
    return this.getAll();
  }

  /**
   * Immediately writes pending changes atomically (write temp + rename).
   */
  flush() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.#writeAtomic();
    this.dirty = false;
  }

  #scheduleWrite() {
    this.dirty = true;
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.#writeAtomic();
      this.dirty = false;
    }, DEBOUNCE_MS);
    this.flushTimer.unref?.();
  }

  #writeAtomic() {
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${this.filePath}.tmp.${process.pid}`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      writeStoreLog(`Failed to write store: ${err.message}`);
    }
  }

  #load() {
    if (!fs.existsSync(this.filePath)) {
      const initial = {
        schemaVersion: SCHEMA_VERSION,
        ...structuredClone(this.defaults),
      };
      if (this.migrateLegacy) {
        this.#applyLegacyMigration(initial);
      }
      this.data = initial;
      this.#writeAtomic();
      return initial;
    }

    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Root JSON value is not an object');
      }
      return {
        schemaVersion: parsed.schemaVersion ?? SCHEMA_VERSION,
        ...structuredClone(this.defaults),
        ...parsed,
      };
    } catch (err) {
      const badPath = `${this.filePath}.bad`;
      try {
        if (fs.existsSync(badPath)) fs.unlinkSync(badPath);
        fs.renameSync(this.filePath, badPath);
      } catch {
        // Ignore rename failure
      }
      writeStoreLog(`Corrupt store moved to ${path.basename(badPath)}: ${err.message}`);
      const recovered = {
        schemaVersion: SCHEMA_VERSION,
        ...structuredClone(this.defaults),
      };
      this.data = recovered;
      this.#writeAtomic();
      return recovered;
    }
  }

  #applyLegacyMigration(target) {
    const dataDir = path.dirname(this.filePath);
    const legacyAi = path.join(dataDir, 'ai-settings.json');
    const legacyDash = path.join(dataDir, 'dashboard.json');

    try {
      if (fs.existsSync(legacyAi)) {
        const parsed = JSON.parse(fs.readFileSync(legacyAi, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          target.ai = { ...(target.ai ?? {}), ...parsed };
          writeStoreLog('Migrated legacy data/ai-settings.json into hellfire.db.json');
        }
      }
    } catch (err) {
      writeStoreLog(`Legacy ai-settings.json migration skipped: ${err.message}`);
    }

    try {
      if (fs.existsSync(legacyDash)) {
        const parsed = JSON.parse(fs.readFileSync(legacyDash, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          target.dashboard = { ...(target.dashboard ?? {}), ...parsed };
          writeStoreLog('Migrated legacy data/dashboard.json into hellfire.db.json');
        }
      }
    } catch (err) {
      writeStoreLog(`Legacy dashboard.json migration skipped: ${err.message}`);
    }
  }
}
