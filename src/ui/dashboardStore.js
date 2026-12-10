import { Store } from '../store/store.js';

/**
 * Persists the single dashboard message ID per admin chat via the unified Store.
 */
export class DashboardStore {
  /**
   * @param {Store | string} [storeOrPath]
   */
  constructor(storeOrPath) {
    if (storeOrPath instanceof Store) {
      this.store = storeOrPath;
    } else {
      this.store = new Store({
        filePath: typeof storeOrPath === 'string' ? storeOrPath : undefined,
        migrateLegacy: false,
      });
    }
  }

  getMessageId(chatId) {
    const map = this.store.get('dashboard', {});
    const entry = map?.[String(chatId)];
    if (Number.isInteger(entry) && entry > 0) return entry;
    const id = entry?.messageId;
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  setMessageId(chatId, messageId) {
    this.store.update('dashboard', (prev) => ({
      ...(prev && typeof prev === 'object' ? prev : {}),
      [String(chatId)]: { chatId, messageId },
    }));
  }

  clearMessageId(chatId) {
    this.store.update('dashboard', (prev) => {
      if (!prev || typeof prev !== 'object') return {};
      const next = { ...prev };
      delete next[String(chatId)];
      return next;
    });
  }
}
