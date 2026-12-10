import { InlineKeyboard } from 'grammy';
import { bold, clampMessage, code, escapeHtml, formatIST, italic, severityBadge } from '../ui/format.js';
import { isProtectedProcess } from '../control/processManager.js';
import { APP_ALLOWLIST } from '../control/appManager.js';

export const SEVERITY_RANK = {
  INFO: 0,
  WARNING: 1,
  CRITICAL: 2,
  EMERGENCY: 3,
};

export const CATEGORY_LABELS = {
  ram: 'RAM Monitoring',
  cpu: 'CPU Monitoring',
  crashes: 'Application Crashes',
  network: 'Network Security',
  disk: 'Disk Monitoring',
  unexpected: 'Unexpected Processes',
  watchdog: 'Watchdog Health',
};

const MAX_HISTORY = 100;
const DEFAULT_WARMUP_MS = 60_000;
const MIN_SEND_SPACING_MS = 3000;
const MAX_ALERTS_PER_MIN = 5;
const MAX_ACTIVE_CHAT_ALERTS = 3;
const ALERT_AUTO_DELETE_MS = 30 * 60 * 1000;

/**
 * Centralized intelligent notification manager:
 * - INFO / WARNING stay inside the dashboard Alerts section (no separate chat messages).
 * - CRITICAL / EMERGENCY are sent as separate messages (max 3 in chat; auto-deleted after 30m, resolve, or dismiss).
 */
export class NotificationEngine {
  constructor({
    dispatcher = async () => [],
    editor = async () => {},
    deleter = async () => {},
    taskManager = null,
    config = {},
    aiEnhancer = null,
    warmupMs = DEFAULT_WARMUP_MS,
    store = null,
  } = {}) {
    this.dispatcher = dispatcher;
    this.editor = editor;
    this.deleter = deleter;
    this.taskManager = taskManager;
    this.aiEnhancer = aiEnhancer;
    this.startedAt = Date.now();
    this.warmupMs = warmupMs;
    this.store = store;
    this.config = config;
    this.globalEnabled = true;

    this.categories = this.#defaultCategories(config);

    this.activeAlerts = new Map();
    this.alertsById = new Map();
    this.cooldowns = new Map();
    this.history = [];
    this.nextAlertSeq = 1;

    // Tracks separate CRITICAL/EMERGENCY messages in chat (max 3)
    this.liveAlertMessages = [];

    // Global rate-limit queue state
    this.sendQueue = [];
    this.isDrainingQueue = false;
    this.lastSendAt = 0;
    this.recentSendTimestamps = [];
    this.suppressedCount = 0;

    this.trustedApps = new Set([
      'svchost',
      'svchost.exe',
      'system',
      'chrome',
      'chrome.exe',
      'code',
      'code.exe',
      'node',
      'node.exe',
      'telegram',
      'telegram.exe',
    ]);
    this.trustedDestinations = new Set(['127.0.0.1', '::1', 'localhost']);
    this.suspiciousDestinations = new Set();
    this.blockedIps = new Set();

    this.#restoreFromStore();
  }

  #defaultCategories(config = {}) {
    return {
      ram: {
        enabled: true,
        cooldownSec: 120,
        minSeverity: 'WARNING',
        warnPct: 80,
        critPct: 90,
        emergPct: 95,
        minFreeMb: config.minFreeMemMb ?? 256,
      },
      cpu: {
        enabled: true,
        cooldownSec: 120,
        minSeverity: 'WARNING',
        thresholdPct: config.maxCpuPercent ?? 90,
        sustainedSec: 15,
      },
      crashes: { enabled: true, cooldownSec: 60, minSeverity: 'WARNING' },
      network: { enabled: true, cooldownSec: 120, minSeverity: 'WARNING' },
      disk: {
        enabled: true,
        cooldownSec: 300,
        minSeverity: 'WARNING',
        warnFreePct: 15,
        critFreePct: 10,
      },
      unexpected: { enabled: true, cooldownSec: 180, minSeverity: 'WARNING' },
      watchdog: { enabled: true, cooldownSec: 120, minSeverity: 'WARNING' },
    };
  }

  #restoreFromStore() {
    const saved = this.store?.get('notifications');
    if (!saved || typeof saved !== 'object') {
      this.saveSettings();
      return;
    }
    if (typeof saved.globalEnabled === 'boolean') {
      this.globalEnabled = saved.globalEnabled;
    }
    if (saved.categories && typeof saved.categories === 'object') {
      for (const [k, v] of Object.entries(saved.categories)) {
        if (this.categories[k] && v && typeof v === 'object') {
          this.categories[k] = { ...this.categories[k], ...v };
        }
      }
    }
    if (Array.isArray(saved.trustedApps)) {
      for (const app of saved.trustedApps) this.trustedApps.add(String(app));
    }
    if (Array.isArray(saved.blockedIps)) {
      for (const ip of saved.blockedIps) this.blockedIps.add(String(ip));
    }
  }

  saveSettings() {
    if (!this.store) return;
    this.store.set('notifications', {
      globalEnabled: this.globalEnabled,
      categories: this.categories,
      trustedApps: Array.from(this.trustedApps),
      blockedIps: Array.from(this.blockedIps),
    });
  }

  recordBlockedIp(ip) {
    if (!ip) return;
    this.blockedIps.add(String(ip).trim());
    this.saveSettings();
  }

  resetSettings() {
    this.globalEnabled = true;
    this.categories = this.#defaultCategories(this.config);
    this.saveSettings();
  }

  isInWarmup() {
    return Date.now() - this.startedAt < this.warmupMs;
  }

  async notify(event) {
    const cat = this.categories[event.category];
    if (!cat) return { sent: false, reason: 'unknown_category' };
    if (this.isInWarmup()) return { sent: false, reason: 'warmup' };

    const now = Date.now();
    const existing = this.activeAlerts.get(event.incidentKey);

    if (existing) {
      existing.occurrences += 1;
      existing.lastSeenAt = new Date(now).toISOString();
      if (event.meta?.remoteIp) {
        existing.meta.observedIps ??= [];
        const dest = `${event.meta.remoteIp}:${event.meta.remotePort}`;
        if (!existing.meta.observedIps.includes(dest)) {
          existing.meta.observedIps.push(dest);
        }
      }
      const prevRank = SEVERITY_RANK[existing.severity] ?? 0;
      const nextRank = SEVERITY_RANK[event.severity] ?? 0;
      if (nextRank <= prevRank) {
        return { sent: false, reason: 'deduplicated', alertId: existing.id };
      }
    }

    const lastSent = this.cooldowns.get(event.incidentKey) ?? 0;
    if (now - lastSent < cat.cooldownSec * 1000 && !existing) {
      return { sent: false, reason: 'cooldown' };
    }

    const alertId = existing?.id ?? `a${this.nextAlertSeq++}`;
    const observedIps = existing?.meta?.observedIps ?? [];
    if (event.meta?.remoteIp) {
      const dest = `${event.meta.remoteIp}:${event.meta.remotePort}`;
      if (!observedIps.includes(dest)) observedIps.push(dest);
    }

    const alert = {
      id: alertId,
      category: event.category,
      severity: event.severity,
      incidentKey: event.incidentKey,
      title: event.title,
      message: event.message,
      meta: { ...(event.meta ?? {}), observedIps },
      actionPreset: event.actionPreset ?? event.category,
      aiVerdict: existing?.aiVerdict ?? null,
      aiInsight: existing?.aiInsight ?? null,
      createdAt: existing?.createdAt ?? new Date(now).toISOString(),
      lastSeenAt: new Date(now).toISOString(),
      occurrences: existing?.occurrences ?? 1,
      resolved: false,
      delivered: existing?.delivered ?? false,
      sentMessages: existing?.sentMessages ?? [],
      deleteTimer: existing?.deleteTimer ?? null,
    };

    this.activeAlerts.set(event.incidentKey, alert);
    this.alertsById.set(alertId, alert);
    this.#recordHistory(alert);

    const minRank = SEVERITY_RANK[cat.minSeverity] ?? 0;
    const eventRank = SEVERITY_RANK[event.severity] ?? 0;
    if (!this.globalEnabled || !cat.enabled || eventRank < minRank) {
      return { sent: false, reason: 'filtered', alertId };
    }

    this.cooldowns.set(event.incidentKey, now);

    // WARNING and INFO alerts live on the dashboard Alerts section (no separate chat messages)
    if (event.severity === 'INFO' || event.severity === 'WARNING') {
      if (this.aiEnhancer && event.category === 'network') {
        void this.#attachAiInsight(alert, null, null);
      }
      return { sent: false, reason: 'dashboard_only', alertId };
    }

    // CRITICAL and EMERGENCY alerts are sent as separate chat notifications
    const html = this.formatAlertHtml(alert);
    const reply_markup = this.buildAlertKeyboard(alert);

    const delivered = await this.#enqueueSend(html, { parse_mode: 'HTML', reply_markup }, alert);
    if (delivered && this.aiEnhancer) {
      void this.#attachAiInsight(alert, html, reply_markup);
    }

    return { sent: delivered, reason: delivered ? undefined : 'rate_limited', alertId };
  }

  async resolve(incidentKey, recoveryMessage) {
    const existing = this.activeAlerts.get(incidentKey);
    if (!existing) return false;

    existing.resolved = true;
    existing.resolvedAt = new Date().toISOString();
    this.activeAlerts.delete(incidentKey);
    await this.#cleanupAlertMessages(existing);

    this.#recordHistory({
      id: `r${this.nextAlertSeq++}`,
      category: existing.category,
      severity: 'INFO',
      incidentKey,
      title: `Recovered: ${existing.title}`,
      message: recoveryMessage,
      createdAt: existing.resolvedAt,
      resolved: true,
    });

    const cat = this.categories[existing.category];
    if (existing.delivered && this.globalEnabled && cat?.enabled && !this.isInWarmup()) {
      const html = clampMessage(
        `✅ ${bold(`RECOVERED: ${existing.title}`)}\n${escapeHtml(recoveryMessage)}`
      );
      await this.#enqueueSend(html, { parse_mode: 'HTML' });
    }
    return true;
  }

  async dismiss(alertId, actor = 'admin') {
    const alert = this.alertsById.get(alertId);
    if (!alert) return false;
    alert.resolved = true;
    alert.resolvedAt = new Date().toISOString();
    this.activeAlerts.delete(alert.incidentKey);
    await this.#cleanupAlertMessages(alert);
    this.taskManager?.recordAudit(actor, 'alert:dismiss', `Dismissed ${alert.title} (${alertId})`);
    return true;
  }

  getAlertById(alertId) {
    return this.alertsById.get(alertId) ?? null;
  }

  getActiveAlerts() {
    return Array.from(this.activeAlerts.values());
  }

  getHistory(limit = 50) {
    return this.history.slice(0, limit);
  }

  toggleGlobal() {
    this.globalEnabled = !this.globalEnabled;
    this.saveSettings();
    return this.globalEnabled;
  }

  toggleCategory(category) {
    if (!this.categories[category]) return null;
    this.categories[category].enabled = !this.categories[category].enabled;
    this.saveSettings();
    return this.categories[category].enabled;
  }

  trustApp(appName) {
    if (!appName) return;
    this.trustedApps.add(appName.toLowerCase().replace(/\.exe$/, ''));
    this.trustedApps.add(appName.toLowerCase());
    this.saveSettings();
  }

  trustDestination(dest) {
    if (!dest) return;
    this.trustedDestinations.add(dest.trim());
    this.saveSettings();
  }

  classifyConnection(appName, remoteIp) {
    if (this.suspiciousDestinations.has(remoteIp)) {
      return 'Suspicious';
    }
    const normApp = String(appName ?? '').toLowerCase();
    const baseApp = normApp.replace(/\.exe$/, '');
    if (
      this.trustedDestinations.has(remoteIp) ||
      this.trustedApps.has(normApp) ||
      this.trustedApps.has(baseApp) ||
      this.#isPrivateIp(remoteIp)
    ) {
      return 'Known / Trusted';
    }
    return 'New / Unrecognized';
  }

  formatAlertHtml(alert) {
    if (alert.category === 'network' && alert.meta?.remoteIp) {
      const icon = alert.severity === 'CRITICAL' ? '🚨' : '⚠️';
      const statusLabel =
        alert.meta.classification ||
        (alert.severity === 'CRITICAL' ? 'Suspicious' : 'New / Unrecognized');
      const firstSeen = alert.meta.firstSeen || formatIST(alert.createdAt);

      const base = [
        `${icon} ${bold(alert.title)}`,
        '━━━━━━━━━━━━━━',
        `📦 <b>App:</b> ${code(alert.meta.appName)} (PID ${code(alert.meta.pid)})`,
        `🌐 <b>Remote:</b> ${code(`${alert.meta.remoteIp}:${alert.meta.remotePort}`)} (${escapeHtml(alert.meta.protocol || 'TCP')})`,
        `🔎 <b>Status:</b> ${escapeHtml(statusLabel)}`,
        `🕐 <b>First seen:</b> ${code(firstSeen)}`,
      ].join('\n');

      if (alert.aiInsight?.summary) {
        return clampMessage(
          `${base}\n\n🤖 <b>AI Insight</b> <i>(${escapeHtml(alert.aiInsight.model)})</i>\n<blockquote>${escapeHtml(alert.aiInsight.summary)}</blockquote>`
        );
      }
      return clampMessage(base);
    }

    const badge = severityBadge(alert.severity);
    const lines = alert.message
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 5)
      .map((l) => escapeHtml(l));

    const base = `${badge} ${bold(alert.title)}\n${lines.join('\n')}`;
    if (alert.aiInsight?.summary) {
      return clampMessage(
        `${base}\n\n🤖 <b>AI Insight</b> <i>(${escapeHtml(alert.aiInsight.model)})</i>\n<blockquote>${escapeHtml(alert.aiInsight.summary)}</blockquote>`
      );
    }
    return clampMessage(base);
  }

  buildAlertKeyboard(alert) {
    const kb = new InlineKeyboard();
    const id = alert.id;

    if (alert.actionPreset === 'network') {
      const isSuspicious = alert.severity === 'CRITICAL' || alert.aiVerdict === 'risky';
      if (isSuspicious) {
        const appNameLower = String(alert.meta?.appName ?? '').toLowerCase();
        const isAllowlisted = APP_ALLOWLIST.some(
          (a) =>
            a.processName.toLowerCase() === appNameLower ||
            (a.altProcessNames ?? []).some((alt) => alt.toLowerCase() === appNameLower)
        );
        const canStop =
          !isProtectedProcess(alert.meta?.appName, Number(alert.meta?.pid)) && !isAllowlisted;

        kb.text('Details', `hf:n:details:${id}`)
          .text('Trust App', `hf:n:trust:${id}`)
          .row();

        if (canStop) {
          kb.text('🛑 Stop App', `hf:n:killask:${id}`).text('🚫 Block IP', `hf:n:blockask:${id}`);
        } else {
          kb.text('🚫 Block IP', `hf:n:blockask:${id}`);
        }

        kb.row().text('Dismiss', `hf:n:dismiss:${id}`);
      } else {
        kb.text('Details', `hf:n:details:${id}`)
          .text('Trust App', `hf:n:trust:${id}`)
          .text('Dismiss', `hf:n:dismiss:${id}`);
      }
    } else if (alert.actionPreset === 'ram') {
      kb.text('⚙️ Top Processes', 'hf:procs:ram:0')
        .text('🛑 Stop App', `hf:n:closeapp:${id}`)
        .row()
        .text('🏠 Home', 'hf:dash')
        .text('Dismiss', `hf:n:dismiss:${id}`);
    } else if (alert.actionPreset === 'crashes') {
      kb.text('Details', `hf:n:details:${id}`);
      if (alert.meta.allowlistedAppId) {
        kb.text('▶ Restart App', `hf:n:restartapp:${id}`);
      }
      kb.text('Dismiss', `hf:n:dismiss:${id}`);
    } else if (alert.actionPreset === 'watchdog') {
      kb.text('🔄 Restart', `hf:n:restartwd:${id}`)
        .text('📜 Audit Log', 'hf:audit:0')
        .text('Dismiss', `hf:n:dismiss:${id}`);
    } else {
      kb.text('🏠 Home', 'hf:dash').text('Dismiss', `hf:n:dismiss:${id}`);
    }

    return kb;
  }

  stopAll() {
    for (const alert of this.alertsById.values()) {
      if (alert.deleteTimer) {
        clearTimeout(alert.deleteTimer);
        alert.deleteTimer = null;
      }
    }
  }

  async #attachAiInsight(alert) {
    try {
      const timeout = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('AI insight timeout')), 10_000)
      );
      const insight = await Promise.race([this.aiEnhancer(alert), timeout]);
      if (!insight?.summary) return;

      alert.aiVerdict = insight.verdict ?? alert.aiVerdict;
      alert.aiInsight = { model: insight.model, summary: insight.summary };

      if (!alert.sentMessages?.length) return;

      const updatedHtml = this.formatAlertHtml(alert);
      const updatedMarkup = this.buildAlertKeyboard(alert);

      for (const target of alert.sentMessages) {
        await this.editor(target.chatId, target.messageId, updatedHtml, {
          parse_mode: 'HTML',
          reply_markup: updatedMarkup,
        }).catch(() => {});
      }
    } catch {
      // Skip silently if Ollama is offline or slower than 10s
    }
  }

  async #cleanupAlertMessages(alert) {
    if (alert.deleteTimer) {
      clearTimeout(alert.deleteTimer);
      alert.deleteTimer = null;
    }
    if (!alert.sentMessages?.length) return;
    for (const target of alert.sentMessages) {
      await this.deleter(target.chatId, target.messageId).catch(() => {});
    }
    alert.sentMessages = [];
    this.liveAlertMessages = this.liveAlertMessages.filter((entry) => entry.alertId !== alert.id);
  }

  async #enqueueSend(html, extra, alert = null) {
    const now = Date.now();
    this.recentSendTimestamps = this.recentSendTimestamps.filter((ts) => now - ts < 60_000);

    if (this.recentSendTimestamps.length >= MAX_ALERTS_PER_MIN) {
      this.suppressedCount += 1;
      return false;
    }

    const suffix =
      this.suppressedCount > 0 ? `\n${italic(`+${this.suppressedCount} more alerts suppressed`)}` : '';
    const finalHtml = clampMessage(`${html}${suffix}`);
    this.suppressedCount = 0;

    return new Promise((resolve) => {
      this.sendQueue.push({ html: finalHtml, extra, alert, resolve });
      void this.#drainSendQueue();
    });
  }

  async #drainSendQueue() {
    if (this.isDrainingQueue) return;
    this.isDrainingQueue = true;

    try {
      while (this.sendQueue.length > 0) {
        const waitMs = Math.max(0, MIN_SEND_SPACING_MS - (Date.now() - this.lastSendAt));
        if (waitMs > 0) {
          await new Promise((r) => setTimeout(r, waitMs));
        }

        const item = this.sendQueue.shift();
        const now = Date.now();
        this.recentSendTimestamps = this.recentSendTimestamps.filter((ts) => now - ts < 60_000);
        if (this.recentSendTimestamps.length >= MAX_ALERTS_PER_MIN) {
          this.suppressedCount += 1;
          item.resolve(false);
          continue;
        }

        try {
          const sent = await this.dispatcher(item.html, item.extra);
          this.lastSendAt = Date.now();
          this.recentSendTimestamps.push(this.lastSendAt);
          if (item.alert) {
            item.alert.delivered = true;
            if (Array.isArray(sent) && sent.length > 0) {
              item.alert.sentMessages = sent;
              this.liveAlertMessages.push({ alertId: item.alert.id, targets: sent });
              while (this.liveAlertMessages.length > MAX_ACTIVE_CHAT_ALERTS) {
                const oldest = this.liveAlertMessages.shift();
                if (oldest) {
                  for (const t of oldest.targets) {
                    await this.deleter(t.chatId, t.messageId).catch(() => {});
                  }
                }
              }
              item.alert.deleteTimer = setTimeout(() => {
                void this.#cleanupAlertMessages(item.alert);
              }, ALERT_AUTO_DELETE_MS);
              item.alert.deleteTimer.unref?.();
            }
          }
          item.resolve(true);
        } catch {
          item.resolve(false);
        }
      }
    } finally {
      this.isDrainingQueue = false;
    }
  }

  #isPrivateIp(ip) {
    return (
      ip.startsWith('10.') ||
      ip.startsWith('192.168.') ||
      ip.startsWith('127.') ||
      ip === '::1' ||
      ip === '0.0.0.0' ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)
    );
  }

  #recordHistory(entry) {
    this.history.unshift(entry);
    if (this.history.length > MAX_HISTORY) {
      this.history.length = MAX_HISTORY;
    }
  }
}
