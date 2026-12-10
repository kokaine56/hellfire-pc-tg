import fs from 'node:fs';
import { InlineKeyboard, InputFile } from 'grammy';
import { isAdmin } from '../commands/index.js';
import {
  getDashboardSnapshot,
  getNetworkMetrics,
  getStorageMetrics,
} from '../telemetry/serverMetrics.js';
import {
  getProcessByPid,
  listProcesses,
  terminateProcess,
} from '../control/processManager.js';
import {
  closeAllowlistedApp,
  getAllowlistedApp,
  launchAllowlistedApp,
  listAllowlistedApps,
} from '../control/appManager.js';
import {
  forceTerminateApp,
  getAppConnections,
  getLiveAppByPid,
  gracefulCloseApp,
  listLiveApplications,
} from '../control/liveAppManager.js';
import { NotificationEngine } from '../notifications/notificationEngine.js';
import { blockRemoteIpFirewall } from '../notifications/monitors.js';
import { WifiManager } from '../control/wifiManager.js';
import {
  adjustVolume,
  captureCamera,
  captureScreenshot,
  executePowerAction,
  getPendingPowerAction,
  lockWorkstation,
} from '../control/pcActions.js';
import { SafeFileManager } from '../control/fileManager.js';
import { MediaServer } from '../control/mediaServer.js';
import {
  addToKeepList,
  closeSelectedProcesses,
  getCleanSuggestions,
  getKeepList,
  getRamBoostOverview,
  getTopGuiApps,
  removeFromKeepList,
  runDeepClean,
  runQuickBoost,
} from '../control/ramBoost.js';
import { DashboardStore } from './dashboardStore.js';
import { bold, clampMessage, code, escapeHtml } from './format.js';
import {
  renderAlertDetailPanel,
  renderAppDetailPanel,
  renderAppsPanel,
  renderAuditPanel,
  renderCleanBgPanel,
  renderCleanConfirmPanel,
  renderCleanResultPanel,
  renderDashboardPanel,
  renderDeleteConfirmPanel,
  renderDownloadsDiagnosticsPanel,
  renderDownloadsPanel,
  renderFileDetailPanel,
  renderFilesPanel,
  renderKeepListPanel,
  renderLibraryFileDetailPanel,
  renderLibraryHostingPanel,
  renderLiveAppDetailPanel,
  renderLiveAppsPanel,
  renderMediaExtendPanel,
  renderMediaFolderPickerPanel,
  renderMediaServerPanel,
  renderMorePanel,
  renderRunningServerLinksPanel,
  renderRunningServersPanel,
  renderNetworkPanel,
  renderNotificationAlertsPanel,
  renderNotificationCategoryPanel,
  renderNotificationsDashboard,
  renderPowerPanel,
  renderProcessDetailPanel,
  renderProcessesPanel,
  renderRamBoostPanel,
  renderRamBoostResultPanel,
  renderResetConfirmPanel,
  renderStoragePanel,
  renderSystemInfoPanel,
  renderTaskDetailPanel,
  renderTasksPanel,
  renderThresholdSettingsPanel,
  renderTopAppCloseConfirmPanel,
  renderTopAppsPanel,
  renderTunnelDiagnosticsPanel,
  renderVolumePanel,
  renderWifiPanel,
} from './panels.js';

const AUTO_REFRESH_INTERVAL_MS = 4000;
const DASHBOARD_INACTIVITY_MS = 5 * 60 * 1000;
const DETAIL_INACTIVITY_MS = 2 * 60 * 1000;
const TEMP_MESSAGE_DELETE_MS = 2 * 60 * 1000;

export function formatActor(ctx) {
  const id = ctx.from?.id ?? 'unknown';
  const username = ctx.from?.username ? `@${ctx.from.username}` : '';
  return username ? `${username} (${id})` : String(id);
}

/**
 * Manages a single persistent HELLFIRE dashboard message per admin chat,
 * real-time auto-refresh, temporary message cleanup, and callback routing.
 */
export class DashboardController {
  constructor({
    taskManager,
    adminIds = [],
    notificationEngine,
    wifiManager,
    fileManager,
    mediaServer,
    dashboardStore,
    store = null,
    mediaDownloadManager = null,
  } = {}) {
    this.store = store;
    this.taskManager = taskManager;
    this.adminIds = adminIds;
    this.notificationEngine = notificationEngine ?? new NotificationEngine({ taskManager, store });
    this.wifiManager =
      wifiManager ??
      new WifiManager({ taskManager, notificationEngine: this.notificationEngine, store });
    this.fileManager = fileManager ?? new SafeFileManager();
    this.mediaServer =
      mediaServer ?? new MediaServer({ fileManager: this.fileManager, taskManager, store });
    this.dashboardStore = dashboardStore ?? new DashboardStore(store);
    this.mediaDownloadManager = mediaDownloadManager;
    /** @type {Map<number, object>} */
    this.sessions = new Map();
    this.tempTimers = new Set();
    this.isShuttingDown = false;
  }

  /**
   * Silently syncs existing stored dashboards on bot startup without
   * sending new startup clutter if a dashboard message was deleted.
   */
  async syncOnStartup(api) {
    if (this.adminIds.length === 0) return;
    const panel = await this.#renderViewPanel('dashboard');

    for (const adminId of this.adminIds) {
      const storedId = this.dashboardStore.getMessageId(adminId);
      if (!storedId) continue;

      const session = this.#getOrCreateSession(adminId, storedId, api);
      try {
        await api.editMessageText(adminId, storedId, panel.text, {
          parse_mode: 'HTML',
          reply_markup: panel.reply_markup,
        });
        session.lastHash = this.#hashPanel(panel);
      } catch (err) {
        if (this.#isNotModifiedError(err)) {
          session.lastHash = this.#hashPanel(panel);
          continue;
        }
        // Message is gone or uneditable: remove stale entry without creating startup spam
        session.messageId = null;
        session.lastHash = '';
        this.dashboardStore.clearMessageId(adminId);
      }
    }
  }

  /**
   * Opens a fresh single persistent panel message for an admin chat,
   * removing any previous dashboard message first.
   * @returns {Promise<boolean>} True if the new dashboard message was sent.
   */
  async openPanel(ctx, view = 'dashboard') {
    const chatId = ctx.chat?.id;
    if (!chatId) return false;

    this.#stopSessionTimer(chatId);
    const panel = await this.#renderViewPanel(view);
    const storedId = this.dashboardStore.getMessageId(chatId);
    const session = this.#getOrCreateSession(chatId, storedId, ctx.api);

    const oldIds = new Set([storedId, session.messageId].filter((id) => Number.isInteger(id) && id > 0));
    for (const oldId of oldIds) {
      await ctx.api?.deleteMessage?.(chatId, oldId).catch(() => { });
    }

    session.api = ctx.api;
    session.messageId = null;
    session.currentView = view;
    session.autoRefresh = view === 'dashboard';
    session.awaitingSearch = false;
    session.awaitingLiveSearch = false;
    session.awaitingAIChat = false;
    session.lastInteractionAt = Date.now();

    const sent = ctx.reply
      ? await ctx.reply(panel.text, { parse_mode: 'HTML', reply_markup: panel.reply_markup })
      : await ctx.api.sendMessage(chatId, panel.text, { parse_mode: 'HTML', reply_markup: panel.reply_markup });

    if (!sent?.message_id) return false;

    session.messageId = sent.message_id;
    session.lastHash = this.#hashPanel(panel);
    this.dashboardStore.setMessageId(chatId, sent.message_id);

    if (session.autoRefresh) {
      this.#startSessionTimer(session);
    } else {
      this.#scheduleDetailReturn(session);
    }
    return true;
  }

  async openDashboard(ctx) {
    return this.openPanel(ctx, 'dashboard');
  }

  async handleSearchInput(ctx) {
    const chatId = ctx.chat?.id;
    const session = chatId ? this.sessions.get(chatId) : null;
    if (
      !session ||
      (!session.awaitingSearch && !session.awaitingLiveSearch && !session.awaitingExtendSession) ||
      !isAdmin(ctx, this.adminIds)
    ) {
      return false;
    }

    const query = (ctx.message?.text ?? '').trim();
    if (query.startsWith('/')) {
      session.awaitingSearch = false;
      session.awaitingLiveSearch = false;
      session.awaitingExtendSession = null;
      return false;
    }

    // Delete user input message to keep chat clean
    void ctx.deleteMessage?.().catch(() => { });
    session.lastInteractionAt = Date.now();

    if (session.awaitingExtendSession) {
      const { sessionId, backTag } = session.awaitingExtendSession;
      const m = query.match(/^(\d+)\s*(m|min|mins|h|hr|hrs)$/i);
      const val = m ? Number(m[1]) : 0;
      const unit = m ? m[2].toLowerCase() : '';
      const minutes = unit.startsWith('h') ? val * 60 : val;
      if (!m || !Number.isFinite(minutes) || minutes < 1 || minutes > 4320) {
        await this.#editSessionMessage(
          session,
          renderMediaExtendPanel(this.mediaServer.getStatus(sessionId), {
            backTag,
            awaitingCustom: true,
            note: 'Invalid duration. Send e.g. 45m or 3h (max 72h).',
          })
        );
        return true;
      }
      session.awaitingExtendSession = null;
      const st = this.mediaServer.extendTtl(minutes, { actor, sessionId });
      if (backTag === 'dl') {
        session.currentView = 'dl_hosting';
        await this.#editSessionMessage(
          session,
          renderLibraryHostingPanel({
            status: st || { running: false },
            ...(session.dlHostingMeta || { folderName: st?.folderName, fileCount: st?.fileCount, totalBytes: st?.totalBytes }),
          })
        );
      } else {
        session.currentView = 'media_server_links';
        await this.#editSessionMessage(session, renderRunningServerLinksPanel(st || { running: false }));
      }
      return true;
    }

    if (session.awaitingLiveSearch) {
      session.awaitingLiveSearch = false;
      session.liveQuery = query;
      session.currentView = 'liveapps';
      const data = await listLiveApplications({
        view: session.liveView ?? 'all',
        sortBy: session.liveSort ?? 'ram',
        query,
        page: 0,
      });
      await this.#editSessionMessage(session, renderLiveAppsPanel(data));
      this.#scheduleDetailReturn(session);
      return true;
    }

    session.awaitingSearch = false;
    session.procQuery = query;
    session.currentView = 'processes';
    const data = await listProcesses({ sortBy: 'ram', query, page: 0 });
    await this.#editSessionMessage(session, renderProcessesPanel(data));
    this.#scheduleDetailReturn(session);
    return true;
  }

  async handleCallback(ctx) {
    const data = ctx.callbackQuery?.data ?? '';
    if (!data.startsWith('hf:')) return;

    let answered = false;
    const safeAnswer = async (opts) => {
      if (answered) return;
      answered = true;
      await ctx.answerCallbackQuery(opts).catch(() => { });
    };

    if (!isAdmin(ctx, this.adminIds)) {
      await safeAnswer({ text: 'Unauthorized access.', show_alert: true });
      return;
    }

    const chatId = ctx.chat?.id;
    const messageId = ctx.callbackQuery?.message?.message_id;
    if (!chatId || !messageId) {
      await safeAnswer();
      return;
    }

    const actor = formatActor(ctx);
    const parts = data.split(':');
    const action = parts[1];

    // Ephemeral Delete button on temp messages
    if (action === 'delmsg') {
      await safeAnswer();
      await ctx.deleteMessage().catch(() => { });
      return;
    }

    // Alert inline button actions (may come from separate CRITICAL alert messages)
    if (action === 'n') {
      await this.#handleAlertCallback(ctx, parts, actor, safeAnswer);
      return;
    }

    const storedId = this.dashboardStore.getMessageId(chatId);
    if (!storedId || messageId !== storedId) {
      await safeAnswer({ text: 'This panel expired' });
      await ctx.deleteMessage?.().catch(() => { });
      if (!storedId) {
        await this.openDashboard(ctx);
        return;
      }
      const session = this.#getOrCreateSession(chatId, storedId, ctx.api);
      session.api = ctx.api;
      session.currentView = 'dashboard';
      session.autoRefresh = true;
      session.lastHash = '';
      session.lastInteractionAt = Date.now();
      session.awaitingSearch = false;
      session.awaitingLiveSearch = false;
      const panel = await this.#renderViewPanel('dashboard', { autoRefresh: true });
      await this.#editSessionMessage(session, panel);
      if (session.autoRefresh) this.#startSessionTimer(session);
      return;
    }

    const session = this.#getOrCreateSession(chatId, storedId, ctx.api);
    session.messageId = storedId;
    session.api = ctx.api;

    const nowMs = Date.now();
    if (session._lastCbData === data && nowMs - (session._lastCbAt || 0) < 400) {
      await safeAnswer();
      return;
    }
    session._lastCbData = data;
    session._lastCbAt = nowMs;

    session.lastInteractionAt = nowMs;
    session.awaitingSearch = false;
    session.awaitingLiveSearch = false;

    try {
      if (action === 'dash' || action === 'refresh') {
        session.currentView = 'dashboard';
        this.#clearDetailTimer(session);
        if (session.autoRefresh) this.#startSessionTimer(session);
        const panel = await this.#renderViewPanel('dashboard');
        await this.#editSessionMessage(session, panel);
        await safeAnswer({ text: action === 'refresh' ? 'Refreshed' : undefined });
        return;
      }

      if (action === 'auto') {
        session.autoRefresh = !session.autoRefresh;
        session.currentView = 'dashboard';
        this.#clearDetailTimer(session);
        if (session.autoRefresh) {
          this.#startSessionTimer(session);
        } else {
          this.#stopSessionTimer(chatId);
        }
        const panel = await this.#renderViewPanel('dashboard', { autoRefresh: session.autoRefresh });
        await this.#editSessionMessage(session, panel);
        await safeAnswer({ text: `Auto-refresh ${session.autoRefresh ? 'ON' : 'OFF'}` });
        return;
      }

      // Leaving dashboard stops auto-refresh and starts 2-minute detail return timer
      this.#stopSessionTimer(chatId);
      this.#scheduleDetailReturn(session);

      if (action === 'procs') {
        const sortBy = parts[2] === 'cpu' ? 'cpu' : 'ram';
        const page = Number(parts[3]) || 0;
        if (page === 0 && session.currentView === 'processes' && data === `hf:procs:${sortBy}:0`) {
          session.procQuery = '';
        } else if (session.currentView !== 'processes') {
          session.procQuery = '';
        }
        session.currentView = 'processes';
        const procData = await listProcesses({ sortBy, query: session.procQuery, page });
        await this.#editSessionMessage(session, renderProcessesPanel(procData));
        await safeAnswer();
        return;
      }

      if (action === 'procsearch') {
        session.awaitingSearch = true;
        await safeAnswer({ text: 'Send process name or PID in chat.' });
        await this.#sendTempMessage(ctx, '🔍 Send the process name (or PID) to search:');
        return;
      }

      if (action === 'proc') {
        const pid = Number(parts[2]);
        const proc = await getProcessByPid(pid);
        if (!proc) {
          await safeAnswer({ text: 'Process no longer running.', show_alert: true });
          return;
        }
        session.currentView = 'proc_detail';
        await this.#editSessionMessage(session, renderProcessDetailPanel(proc));
        await safeAnswer();
        return;
      }

      if (action === 'killask') {
        const pid = Number(parts[2]);
        const proc = await getProcessByPid(pid);
        if (!proc) {
          await safeAnswer({ text: 'Process no longer running.', show_alert: true });
          return;
        }
        await this.#editSessionMessage(session, renderProcessDetailPanel(proc, { confirmKill: true }));
        await safeAnswer();
        return;
      }

      if (action === 'killconfirm') {
        const pid = Number(parts[2]);
        const proc = await terminateProcess(pid, { actor, taskManager: this.taskManager });
        await safeAnswer({ text: `Terminated ${proc.name} (${pid})` });
        session.currentView = 'processes';
        const procData = await listProcesses({ sortBy: 'ram', query: session.procQuery, page: 0 });
        await this.#editSessionMessage(session, renderProcessesPanel(procData));
        return;
      }

      if (action === 'apps') {
        const runningOnly = parts[2] === 'run';
        session.currentView = 'apps';
        await this.#editSessionMessage(
          session,
          renderAppsPanel(await listAllowlistedApps(), { runningOnly })
        );
        await safeAnswer();
        return;
      }

      if (action === 'app') {
        const app = await getAllowlistedApp(parts[2]);
        if (!app) {
          await safeAnswer({ text: 'Unknown application.', show_alert: true });
          return;
        }
        session.currentView = 'app_detail';
        await this.#editSessionMessage(session, renderAppDetailPanel(app));
        await safeAnswer();
        return;
      }

      if (action === 'launch') {
        const def = await launchAllowlistedApp(parts[2], { actor, taskManager: this.taskManager });
        await safeAnswer({ text: `Launched ${def.name}` });
        const updated = await getAllowlistedApp(parts[2]);
        if (updated) await this.#editSessionMessage(session, renderAppDetailPanel(updated));
        return;
      }

      if (action === 'closeask') {
        const app = await getAllowlistedApp(parts[2]);
        if (!app) {
          await safeAnswer({ text: 'Unknown application.', show_alert: true });
          return;
        }
        await this.#editSessionMessage(session, renderAppDetailPanel(app, { confirmClose: true }));
        await safeAnswer();
        return;
      }

      if (action === 'closeconfirm') {
        const closed = await closeAllowlistedApp(parts[2], { actor, taskManager: this.taskManager });
        await safeAnswer({ text: `Closed ${closed.name}` });
        const updated = await getAllowlistedApp(parts[2]);
        if (updated) await this.#editSessionMessage(session, renderAppDetailPanel(updated));
        return;
      }

      if (action === 'tasks') {
        session.currentView = 'tasks';
        await this.#editSessionMessage(session, renderTasksPanel(this.taskManager.list()));
        await safeAnswer();
        return;
      }

      if (action === 'task') {
        const task = this.taskManager.getTask(parts[2]);
        if (!task) {
          await safeAnswer({ text: 'Task not found.', show_alert: true });
          return;
        }
        session.currentView = 'task_detail';
        await this.#editSessionMessage(session, renderTaskDetailPanel(task));
        await safeAnswer();
        return;
      }

      if (action === 'taskact') {
        const op = parts[2];
        const taskName = parts[3];
        if (op === 'start') this.taskManager.resume(taskName, actor);
        else if (op === 'stop') this.taskManager.pause(taskName, actor);
        else if (op === 'restart') this.taskManager.restart(taskName, actor);
        else if (op === 'run') await this.taskManager.runNow(taskName, actor);

        const task = this.taskManager.getTask(taskName);
        if (task) await this.#editSessionMessage(session, renderTaskDetailPanel(task));
        await safeAnswer({ text: `Task ${taskName}: ${op}` });
        return;
      }

      if (action === 'net') {
        session.currentView = 'net';
        await this.#editSessionMessage(session, renderNetworkPanel(await getNetworkMetrics(true)));
        await safeAnswer();
        return;
      }

      if (action === 'storage') {
        session.currentView = 'storage';
        await this.#editSessionMessage(session, renderStoragePanel(await getStorageMetrics(true)));
        await safeAnswer();
        return;
      }

      if (action === 'sysinfo') {
        session.currentView = 'sysinfo';
        await this.#editSessionMessage(
          session,
          renderSystemInfoPanel(await getDashboardSnapshot(this.taskManager))
        );
        await safeAnswer();
        return;
      }

      if (action === 'audit') {
        const page = Number(parts[2]) || 0;
        session.currentView = 'audit';
        await this.#editSessionMessage(
          session,
          renderAuditPanel(this.taskManager.getAuditLog(50), { page })
        );
        await safeAnswer();
        return;
      }

      if (action === 'live') {
        const view = parts[2] || 'all';
        const sortBy = parts[3] === 'cpu' ? 'cpu' : 'ram';
        const page = Number(parts[4]) || 0;
        session.liveView = view;
        session.liveSort = sortBy;
        if (page === 0 && session.currentView !== 'liveapps') session.liveQuery = '';
        session.currentView = 'liveapps';
        const liveData = await listLiveApplications({
          view,
          sortBy,
          query: session.liveQuery,
          page,
          force: true,
        });
        await this.#editSessionMessage(session, renderLiveAppsPanel(liveData));
        await safeAnswer();
        return;
      }

      if (action === 'livesearch') {
        session.awaitingLiveSearch = true;
        await safeAnswer({ text: 'Send application name or PID in chat.' });
        await this.#sendTempMessage(ctx, '🔍 Send the application name or PID to search:');
        return;
      }

      if (action === 'liveapp') {
        const pid = Number(parts[2]);
        const app = await getLiveAppByPid(pid);
        if (!app) {
          await safeAnswer({ text: 'Application has exited.', show_alert: true });
          return;
        }
        session.currentView = 'live_detail';
        await this.#editSessionMessage(session, renderLiveAppDetailPanel(app));
        await safeAnswer();
        return;
      }

      if (action === 'liveconns') {
        const pid = Number(parts[2]);
        const app = await getLiveAppByPid(pid);
        if (!app) {
          await safeAnswer({ text: 'Application has exited.', show_alert: true });
          return;
        }
        const conns = await getAppConnections(pid);
        const connLines =
          conns.length > 0
            ? conns
              .slice(0, 8)
              .map(
                (c) =>
                  `• ${code(`${c.LocalAddress}:${c.LocalPort}`)} → ${code(`${c.RemoteAddress}:${c.RemotePort}`)} [${code(c.State)}]`
              )
            : ['• No active TCP connections'];
        await this.#editSessionMessage(
          session,
          renderLiveAppDetailPanel(app, {
            extraSection: `${bold(`Network Connections (${conns.length})`)}\n${connLines.join('\n')}`,
          })
        );
        await safeAnswer();
        return;
      }

      if (action === 'livegrace') {
        const pid = Number(parts[2]);
        const res = await gracefulCloseApp(pid, { actor, taskManager: this.taskManager });
        if (res.closed) {
          await safeAnswer({ text: `Closed ${res.app.name} gracefully.` });
          session.currentView = 'liveapps';
          const liveData = await listLiveApplications({
            view: session.liveView ?? 'all',
            sortBy: session.liveSort ?? 'ram',
            page: 0,
            force: true,
          });
          await this.#editSessionMessage(session, renderLiveAppsPanel(liveData));
        } else {
          await safeAnswer({ text: `${res.app.name} did not exit. Confirm force kill?`, show_alert: true });
          await this.#editSessionMessage(
            session,
            renderLiveAppDetailPanel(res.app, { confirmForce: true })
          );
        }
        return;
      }

      if (action === 'livekillask') {
        const pid = Number(parts[2]);
        const app = await getLiveAppByPid(pid);
        if (!app) {
          await safeAnswer({ text: 'Application has exited.', show_alert: true });
          return;
        }
        await this.#editSessionMessage(
          session,
          renderLiveAppDetailPanel(app, { confirmForce: true })
        );
        await safeAnswer();
        return;
      }

      if (action === 'livekill') {
        const pid = Number(parts[2]);
        const killed = await forceTerminateApp(pid, { actor, taskManager: this.taskManager });
        await safeAnswer({ text: `Stopped ${killed.name} (${pid}).` });
        session.currentView = 'liveapps';
        const liveData = await listLiveApplications({
          view: session.liveView ?? 'all',
          sortBy: session.liveSort ?? 'ram',
          page: 0,
          force: true,
        });
        await this.#editSessionMessage(session, renderLiveAppsPanel(liveData));
        return;
      }

      if (action === 'notif') {
        session.currentView = 'notif';
        await this.#editSessionMessage(session, renderNotificationsDashboard(this.notificationEngine));
        await safeAnswer();
        return;
      }

      if (action === 'notifglobal') {
        const enabled = this.notificationEngine.toggleGlobal();
        this.taskManager.recordAudit(actor, 'notif:global', `Global notifications ${enabled ? 'ON' : 'OFF'}`);
        await this.#editSessionMessage(session, renderNotificationsDashboard(this.notificationEngine));
        await safeAnswer({ text: `Notifications ${enabled ? 'ENABLED' : 'DISABLED'}` });
        return;
      }

      if (action === 'notifcat') {
        await this.#editSessionMessage(
          session,
          renderNotificationCategoryPanel(this.notificationEngine, parts[2])
        );
        await safeAnswer();
        return;
      }

      if (action === 'notiftog') {
        const enabled = this.notificationEngine.toggleCategory(parts[2]);
        this.taskManager.recordAudit(actor, `notif:toggle:${parts[2]}`, `Enabled=${enabled}`);
        await this.#editSessionMessage(
          session,
          renderNotificationCategoryPanel(this.notificationEngine, parts[2])
        );
        await safeAnswer({ text: `${parts[2]}: ${enabled ? 'ON' : 'OFF'}` });
        return;
      }

      if (action === 'notifcd') {
        const cat = this.notificationEngine.categories[parts[2]];
        if (cat) {
          cat.cooldownSec = Number(parts[3]) || 120;
          this.notificationEngine.saveSettings();
        }
        await this.#editSessionMessage(
          session,
          renderNotificationCategoryPanel(this.notificationEngine, parts[2])
        );
        await safeAnswer({ text: `Cooldown: ${cat?.cooldownSec}s` });
        return;
      }

      if (action === 'notifsev') {
        const order = ['INFO', 'WARNING', 'CRITICAL', 'EMERGENCY'];
        const cat = this.notificationEngine.categories[parts[2]];
        if (cat) {
          cat.minSeverity = order[(order.indexOf(cat.minSeverity) + 1) % order.length];
          this.notificationEngine.saveSettings();
        }
        await this.#editSessionMessage(
          session,
          renderNotificationCategoryPanel(this.notificationEngine, parts[2])
        );
        await safeAnswer({ text: `Min severity: ${cat?.minSeverity}` });
        return;
      }

      if (action === 'notifadj') {
        const catName = parts[2];
        const delta = Number(parts[3]) || 0;
        const cat = this.notificationEngine.categories[catName];
        if (cat) {
          if (catName === 'ram') cat.warnPct = Math.max(50, Math.min(90, cat.warnPct + delta));
          if (catName === 'cpu') cat.thresholdPct = Math.max(50, Math.min(99, cat.thresholdPct + delta));
          if (catName === 'disk') cat.warnFreePct = Math.max(5, Math.min(40, cat.warnFreePct + delta));
          this.notificationEngine.saveSettings();
        }
        await this.#editSessionMessage(
          session,
          renderNotificationCategoryPanel(this.notificationEngine, catName)
        );
        await safeAnswer();
        return;
      }

      if (action === 'resetask') {
        await this.#editSessionMessage(session, renderResetConfirmPanel());
        await safeAnswer();
        return;
      }

      if (action === 'resetconfirm') {
        this.notificationEngine.resetSettings();
        this.wifiManager.autoLogin = true;
        this.store?.set('wifi', { autoLogin: true });
        this.taskManager.recordAudit(actor, 'settings:reset', 'Reset settings to defaults');
        await this.#editSessionMessage(session, renderResetConfirmPanel({ done: true }));
        await safeAnswer({ text: 'Settings reset to defaults.' });
        return;
      }

      if (action === 'notifactive') {
        session.currentView = 'alerts';
        await this.#editSessionMessage(
          session,
          renderNotificationAlertsPanel(this.notificationEngine.getActiveAlerts(), { isHistory: false })
        );
        await safeAnswer();
        return;
      }

      if (action === 'alertview') {
        const alert = this.notificationEngine.getAlertById(parts[2]);
        if (!alert) {
          await safeAnswer({ text: 'Alert already resolved.', show_alert: true });
          await this.#editSessionMessage(
            session,
            renderNotificationAlertsPanel(this.notificationEngine.getActiveAlerts(), { isHistory: false })
          );
          return;
        }
        session.currentView = 'alert_detail';
        await this.#editSessionMessage(session, renderAlertDetailPanel(this.notificationEngine, alert));
        await safeAnswer();
        return;
      }

      if (action === 'notifhist') {
        const page = Number(parts[2]) || 0;
        await this.#editSessionMessage(
          session,
          renderNotificationAlertsPanel(this.notificationEngine.getHistory(100), {
            isHistory: true,
            page,
          })
        );
        await safeAnswer();
        return;
      }

      if (action === 'notifthresh') {
        await this.#editSessionMessage(session, renderThresholdSettingsPanel(this.notificationEngine));
        await safeAnswer();
        return;
      }

      if (action === 'wifi') {
        session.currentView = 'wifi';
        await this.wifiManager.checkConnectivity();
        await this.#editSessionMessage(session, renderWifiPanel(this.wifiManager.getStatus()));
        await safeAnswer();
        return;
      }

      if (action === 'wifilogin') {
        await safeAnswer({ text: 'Logging in...' });
        const res = await this.wifiManager.triggerNow();
        this.taskManager.recordAudit(
          actor,
          'wifi:login',
          res.success ? 'Logged in' : `Failed: ${res.message || res.reason || 'unknown'}`
        );
        await this.#editSessionMessage(session, renderWifiPanel(this.wifiManager.getStatus()));
        return;
      }

      if (action === 'wifilogout') {
        const res = await this.wifiManager.wifiLogout();
        this.taskManager.recordAudit(actor, 'wifi:logout', res.message);
        await this.#editSessionMessage(session, renderWifiPanel(this.wifiManager.getStatus()));
        await safeAnswer({ text: 'Logged out' });
        return;
      }

      if (action === 'wifiauto') {
        const enabled = this.wifiManager.toggleAutoLogin();
        this.taskManager.recordAudit(actor, 'wifi:autologin', `Auto-Login=${enabled}`);
        await this.#editSessionMessage(session, renderWifiPanel(this.wifiManager.getStatus()));
        await safeAnswer({ text: `Auto-Login ${enabled ? 'ON' : 'OFF'}` });
        return;
      }

      // ─── MORE PANEL & TOOLS ───────────────────────────────────────
      if (action === 'more') {
        session.currentView = 'more';
        await this.#editSessionMessage(
          session,
          renderMorePanel({
            pendingPower: getPendingPowerAction(),
            mediaSessionCount: this.mediaServer?.getSessionCount?.() || 0,
          })
        );
        await safeAnswer();
        return;
      }

      if (action === 'downloads') {
        if (!this.mediaDownloadManager) {
          await safeAnswer({ text: 'Downloads manager unavailable.', show_alert: true });
          return;
        }
        session.currentView = 'downloads';
        session.autoRefresh = true;
        this.#clearDetailTimer(session);
        this.#startSessionTimer(session);
        await this.#editSessionMessage(session, this.#buildDownloadsPanelForSession(session));
        await safeAnswer();
        return;
      }

      if (action === 'dlm_up') {
        session.currentView = 'downloads';
        session.autoRefresh = true;
        this.#clearDetailTimer(session);
        this.#startSessionTimer(session);
        const partsDir = (session.dlDir || '').split('/').filter(Boolean);
        partsDir.pop();
        session.dlDir = partsDir.join('/');
        session.dlPage = 0;
        await this.#editSessionMessage(session, this.#buildDownloadsPanelForSession(session));
        await safeAnswer();
        return;
      }

      if (action === 'dlm_page') {
        session.currentView = 'downloads';
        session.autoRefresh = true;
        this.#clearDetailTimer(session);
        this.#startSessionTimer(session);
        session.dlPage = Math.max(0, Number(parts[2]) || 0);
        await this.#editSessionMessage(session, this.#buildDownloadsPanelForSession(session));
        await safeAnswer();
        return;
      }

      if (action === 'dlm_sel') {
        session.dlSelectedJob = Math.max(0, Number(parts[2]) || 0);
        await this.#editSessionMessage(session, this.#buildDownloadsPanelForSession(session));
        await safeAnswer();
        return;
      }

      if (action === 'dlm_delcur') {
        const rel = session.dlDir || '';
        const target = rel && this.mediaDownloadManager ? this.mediaDownloadManager.inspectDeleteTarget(rel) : null;
        if (!target?.ok) {
          await safeAnswer({ text: target?.error || 'Folder not found.', show_alert: true });
          return;
        }
        const idx = (session.dlMap?.size || 0) + 1;
        session.dlMap?.set(idx, rel);
        session.currentView = 'dl_confirm';
        session.autoRefresh = false;
        this.#stopSessionTimer(chatId);
        await this.#editSessionMessage(session, renderDeleteConfirmPanel({ target, refIdx: idx }));
        await safeAnswer();
        return;
      }

      if (action === 'dlm_nav') {
        session.currentView = 'downloads';
        session.autoRefresh = true;
        this.#clearDetailTimer(session);
        this.#startSessionTimer(session);
        const rel = session.dlMap?.get(Number(parts[2]));
        if (rel !== undefined) {
          session.dlDir = rel;
          session.dlPage = 0;
        }
        await this.#editSessionMessage(session, this.#buildDownloadsPanelForSession(session));
        await safeAnswer();
        return;
      }

      if (action === 'dlm_file') {
        const idx = Number(parts[2]);
        const rel = session.dlMap?.get(idx);
        const target = rel && this.mediaDownloadManager ? this.mediaDownloadManager.inspectDeleteTarget(rel) : null;
        if (!target?.ok) {
          await safeAnswer({ text: target?.error || 'File not found.', show_alert: true });
          return;
        }
        session.currentView = 'dl_file';
        session.autoRefresh = false;
        this.#stopSessionTimer(chatId);
        await this.#editSessionMessage(session, renderLibraryFileDetailPanel({ target, refIdx: idx }));
        await safeAnswer();
        return;
      }

      if (action === 'dlm_host' || action === 'dlm_hostcur') {
        if (!this.mediaDownloadManager) {
          await safeAnswer({ text: 'Downloads manager unavailable.', show_alert: true });
          return;
        }
        const rel =
          action === 'dlm_hostcur' ? session.dlDir || '' : session.dlMap?.get(Number(parts[2]));
        const hostTarget = this.mediaDownloadManager.resolveHostFolder(rel);
        if (!hostTarget.ok) {
          await safeAnswer({ text: hostTarget.error, show_alert: true });
          return;
        }
        this.#stopSessionTimer(chatId);
        session.currentView = 'dl_hosting';
        session.autoRefresh = false;
        session.dlHostingMeta = {
          folderName: hostTarget.folderName,
          fileCount: hostTarget.fileCount,
          totalBytes: hostTarget.totalBytes,
        };
        const status = await this.mediaServer.start({
          folder: hostTarget.absPath,
          actor,
          onStatusUpdate: async (st) => {
            if (session.currentView !== 'dl_hosting') return;
            if (session.dlHostSessionId && st?.sessionId && st.sessionId !== session.dlHostSessionId) return;
            await this.#editSessionMessage(
              session,
              renderLibraryHostingPanel({
                status: st,
                ...session.dlHostingMeta,
              })
            ).catch(() => {});
          },
        });
        session.dlHostSessionId = status.sessionId || null;
        await this.#editSessionMessage(
          session,
          renderLibraryHostingPanel({
            status,
            ...session.dlHostingMeta,
          })
        );
        await safeAnswer({ text: `Hosting ${hostTarget.folderName}` });
        return;
      }

      if (action === 'dlm_host_stop') {
        await this.mediaServer.stop({ actor, sessionId: session.dlHostSessionId || null });
        session.dlHostSessionId = null;
        await this.#editSessionMessage(
          session,
          renderLibraryHostingPanel({
            status: { running: false },
            ...(session.dlHostingMeta || { folderName: 'Media', fileCount: 0, totalBytes: 0 }),
          })
        );
        await safeAnswer({ text: 'Media Server stopped.' });
        return;
      }

      if (action === 'dlm_del') {
        const idx = Number(parts[2]);
        const rel = session.dlMap?.get(idx);
        const target = rel && this.mediaDownloadManager ? this.mediaDownloadManager.inspectDeleteTarget(rel) : null;
        if (!target?.ok) {
          await safeAnswer({ text: target?.error || 'Item not found.', show_alert: true });
          return;
        }
        session.currentView = 'dl_confirm';
        session.autoRefresh = false;
        this.#stopSessionTimer(chatId);
        await this.#editSessionMessage(session, renderDeleteConfirmPanel({ target, refIdx: idx }));
        await safeAnswer();
        return;
      }

      if (action === 'dlm_delgo') {
        const idx = Number(parts[2]);
        const rel = session.dlMap?.get(idx);
        if (!rel || !this.mediaDownloadManager) {
          await safeAnswer({ text: 'Item no longer exists.', show_alert: true });
          return;
        }
        const res = await this.mediaDownloadManager.deleteLibraryTarget(rel, { actor });
        session.currentView = 'downloads';
        session.autoRefresh = true;
        session.dlPage = 0;
        this.#clearDetailTimer(session);
        this.#startSessionTimer(session);
        const note = res.ok ? `Deleted ${res.name}` : res.error;
        await this.#editSessionMessage(session, this.#buildDownloadsPanelForSession(session, note));
        await safeAnswer({ text: res.ok ? 'Deleted permanently.' : res.error });
        return;
      }

      if (action === 'dlm_item') {
        const sub = parts[2];
        const batchId = parts[3];
        const itemId = parts[4];
        if (this.mediaDownloadManager) {
          await this.mediaDownloadManager.handleDashboardItemAction(sub, batchId, itemId);
        }
        session.currentView = 'downloads';
        session.autoRefresh = true;
        this.#clearDetailTimer(session);
        this.#startSessionTimer(session);
        await this.#editSessionMessage(session, this.#buildDownloadsPanelForSession(session));
        await safeAnswer({ text: 'Updated.' });
        return;
      }

      if (action === 'dlm_diag') {
        if (!this.mediaDownloadManager) {
          await safeAnswer({ text: 'Downloads manager unavailable.', show_alert: true });
          return;
        }
        this.#stopSessionTimer(chatId);
        session.currentView = 'dl_diag';
        session.autoRefresh = false;
        await safeAnswer({ text: 'Running diagnostics…' });
        const diag = await this.mediaDownloadManager.runMtprotoDiagnostics();
        await this.#editSessionMessage(session, renderDownloadsDiagnosticsPanel(diag));
        return;
      }

      if (action === 'dlm_reconnect') {
        if (!this.mediaDownloadManager) {
          await safeAnswer({ text: 'Downloads manager unavailable.', show_alert: true });
          return;
        }
        this.#stopSessionTimer(chatId);
        session.currentView = 'dl_diag';
        session.autoRefresh = false;
        await safeAnswer({ text: 'Reconnecting MTProto…' });
        await this.mediaDownloadManager.initMtproto({ forceReconnect: true });
        const diag = await this.mediaDownloadManager.runMtprotoDiagnostics();
        await this.#editSessionMessage(session, renderDownloadsDiagnosticsPanel(diag));
        return;
      }

      // ─── RAM BOOST ────────────────────────────────────────────────
      if (action === 'ram') {
        session.currentView = 'ram';
        const overview = await getRamBoostOverview({ store: this.store, mediaServer: this.mediaServer });
        await this.#editSessionMessage(session, renderRamBoostPanel({ overview }));
        await safeAnswer();
        return;
      }

      if (action === 'ram_quick' || action === 'ram_deep') {
        await safeAnswer({ text: action === 'ram_deep' ? 'Running Deep Clean…' : 'Running Quick Boost…' });
        const res =
          action === 'ram_deep'
            ? await runDeepClean({ actor, taskManager: this.taskManager })
            : await runQuickBoost({ actor, taskManager: this.taskManager, mediaServer: this.mediaServer });
        if (!res.ok) {
          const overview = await getRamBoostOverview({ store: this.store, mediaServer: this.mediaServer });
          await this.#editSessionMessage(session, renderRamBoostPanel({ overview, note: res.error }));
          return;
        }
        await this.#editSessionMessage(session, renderRamBoostResultPanel(res));
        return;
      }

      if (action === 'ram_clean' || action === 'ram_page') {
        session.currentView = 'ram_clean';
        if (action === 'ram_clean') {
          session.ramCleanPage = 0;
          session.ramSelected = new Set();
        } else {
          session.ramCleanPage = Math.max(0, Number(parts[2]) || 0);
        }
        const all = await getCleanSuggestions({
          store: this.store,
          mediaServer: this.mediaServer,
        });
        session.ramCleanAll = all;
        const pageSize = 6;
        const totalPages = Math.max(1, Math.ceil(all.length / pageSize));
        const page = Math.min(session.ramCleanPage, totalPages - 1);
        const slice = all.slice(page * pageSize, (page + 1) * pageSize);
        session.ramCleanSlice = slice;
        await this.#editSessionMessage(
          session,
          renderCleanBgPanel({
            items: slice,
            selectedKeys: session.ramSelected,
            page,
            totalPages,
            keepCount: getKeepList(this.store).length,
          })
        );
        await safeAnswer();
        return;
      }

      if (action === 'ram_tog') {
        const idx = Number(parts[2]);
        const p = session.ramCleanSlice?.[idx];
        if (p) {
          const key = `${p.pid}:${p.startTime || ''}`;
          if (session.ramSelected.has(key)) session.ramSelected.delete(key);
          else session.ramSelected.add(key);
        }
        const all = session.ramCleanAll || [];
        const totalPages = Math.max(1, Math.ceil(all.length / 6));
        await this.#editSessionMessage(
          session,
          renderCleanBgPanel({
            items: session.ramCleanSlice || [],
            selectedKeys: session.ramSelected,
            page: session.ramCleanPage || 0,
            totalPages,
            keepCount: getKeepList(this.store).length,
          })
        );
        await safeAnswer();
        return;
      }

      if (action === 'ram_all') {
        const slice = session.ramCleanSlice || [];
        const allSelected = slice.length > 0 && slice.every((p) => session.ramSelected.has(`${p.pid}:${p.startTime || ''}`));
        for (const p of slice) {
          const key = `${p.pid}:${p.startTime || ''}`;
          if (allSelected) session.ramSelected.delete(key);
          else session.ramSelected.add(key);
        }
        const all = session.ramCleanAll || [];
        const totalPages = Math.max(1, Math.ceil(all.length / 6));
        await this.#editSessionMessage(
          session,
          renderCleanBgPanel({
            items: slice,
            selectedKeys: session.ramSelected,
            page: session.ramCleanPage || 0,
            totalPages,
            keepCount: getKeepList(this.store).length,
          })
        );
        await safeAnswer();
        return;
      }

      if (action === 'ram_keep') {
        const idx = Number(parts[2]);
        const p = session.ramCleanSlice?.[idx];
        if (p) addToKeepList(this.store, p.name);
        const all = await getCleanSuggestions({
          store: this.store,
          mediaServer: this.mediaServer,
        });
        session.ramCleanAll = all;
        const totalPages = Math.max(1, Math.ceil(all.length / 6));
        const page = Math.min(session.ramCleanPage || 0, totalPages - 1);
        const slice = all.slice(page * 6, (page + 1) * 6);
        session.ramCleanSlice = slice;
        await this.#editSessionMessage(
          session,
          renderCleanBgPanel({
            items: slice,
            selectedKeys: session.ramSelected,
            page,
            totalPages,
            keepCount: getKeepList(this.store).length,
            note: p ? `Added ${p.name} to Keep list` : null,
          })
        );
        await safeAnswer({ text: 'Added to Keep list.' });
        return;
      }

      if (action === 'ram_keeplist') {
        session.currentView = 'ram_keeplist';
        await this.#editSessionMessage(
          session,
          renderKeepListPanel({ keepList: getKeepList(this.store) })
        );
        await safeAnswer();
        return;
      }

      if (action === 'ram_keepdel') {
        const idx = Number(parts[2]);
        const list = getKeepList(this.store);
        if (list[idx]) removeFromKeepList(this.store, list[idx]);
        await this.#editSessionMessage(
          session,
          renderKeepListPanel({ keepList: getKeepList(this.store) })
        );
        await safeAnswer({ text: 'Removed from Keep list.' });
        return;
      }

      if (action === 'ram_closeask') {
        const selected = (session.ramCleanAll || []).filter((p) =>
          session.ramSelected?.has(`${p.pid}:${p.startTime || ''}`)
        );
        if (selected.length === 0) {
          await safeAnswer({ text: 'Select at least one process first.', show_alert: true });
          return;
        }
        await this.#editSessionMessage(session, renderCleanConfirmPanel({ selected }));
        await safeAnswer();
        return;
      }

      if (action === 'ram_closego') {
        const selected = (session.ramCleanAll || []).filter((p) =>
          session.ramSelected?.has(`${p.pid}:${p.startTime || ''}`)
        );
        await safeAnswer({ text: 'Closing selected processes…' });
        const res = await closeSelectedProcesses(selected, { actor, taskManager: this.taskManager });
        session.ramSelected = new Set();
        await this.#editSessionMessage(session, renderCleanResultPanel(res));
        return;
      }

      if (action === 'ram_top') {
        session.currentView = 'ram_top';
        const page = Math.max(0, Number(parts[2]) || 0);
        const all = await getTopGuiApps();
        const totalPages = Math.max(1, Math.ceil(all.length / 6));
        const safePage = Math.min(page, totalPages - 1);
        const slice = all.slice(safePage * 6, (safePage + 1) * 6);
        session.ramTopSlice = slice;
        await this.#editSessionMessage(
          session,
          renderTopAppsPanel({ apps: slice, page: safePage, totalPages })
        );
        await safeAnswer();
        return;
      }

      if (action === 'ram_topask') {
        const idx = Number(parts[2]);
        const app = session.ramTopSlice?.[idx];
        if (!app) {
          await safeAnswer({ text: 'App no longer running.', show_alert: true });
          return;
        }
        await this.#editSessionMessage(session, renderTopAppCloseConfirmPanel({ app, idx }));
        await safeAnswer();
        return;
      }

      if (action === 'ram_topgo') {
        const idx = Number(parts[2]);
        const app = session.ramTopSlice?.[idx];
        if (!app) {
          await safeAnswer({ text: 'App no longer running.', show_alert: true });
          return;
        }
        await safeAnswer({ text: `Closing ${app.name}…` });
        const res = await closeSelectedProcesses([app], { actor, taskManager: this.taskManager });
        await this.#editSessionMessage(session, renderCleanResultPanel(res));
        return;
      }

      if (action === 'shot') {
        await safeAnswer({ text: 'Capturing screen...' });
        const imgPath = await captureScreenshot();
        try {
          this.taskManager.recordAudit(actor, 'pc:screenshot', 'Captured screenshot');
          await this.#sendTempPhoto(ctx, imgPath, '📸 Screenshot');
        } finally {
          fs.unlink(imgPath, () => { });
        }
        return;
      }

      if (action === 'cam') {
        await safeAnswer({ text: 'Capturing camera...' });
        const res = await captureCamera();
        if (!res.ok) {
          await this.#editSessionMessage(
            session,
            renderMorePanel({
              pendingPower: getPendingPowerAction(),
              note: res.error,
              mediaSessionCount: this.mediaServer?.getSessionCount?.() || 0,
            })
          );
          return;
        }
        try {
          this.taskManager.recordAudit(actor, 'pc:camera', 'Captured camera photo');
          await this.#sendTempPhoto(ctx, res.filePath, '📷 Camera');
        } finally {
          fs.unlink(res.filePath, () => { });
        }
        return;
      }

      if (action === 'lock') {
        await lockWorkstation({ actor, taskManager: this.taskManager });
        await safeAnswer({ text: 'PC Locked' });
        await this.#editSessionMessage(
          session,
          renderMorePanel({
            pendingPower: getPendingPowerAction(),
            note: 'Workstation locked.',
            mediaSessionCount: this.mediaServer?.getSessionCount?.() || 0,
          })
        );
        return;
      }

      if (action === 'power') {
        session.currentView = 'power';
        await this.#editSessionMessage(
          session,
          renderPowerPanel({ pendingPower: getPendingPowerAction() })
        );
        await safeAnswer();
        return;
      }

      if (action === 'powerask') {
        await this.#editSessionMessage(
          session,
          renderPowerPanel({ confirmMode: parts[2], pendingPower: getPendingPowerAction() })
        );
        await safeAnswer();
        return;
      }

      if (action === 'powergo') {
        const msg = await executePowerAction(parts[2], { actor, taskManager: this.taskManager });
        await safeAnswer({ text: msg });
        await this.#editSessionMessage(
          session,
          renderPowerPanel({ pendingPower: getPendingPowerAction(), note: msg })
        );
        return;
      }

      if (action === 'vol') {
        session.currentView = 'volume';
        await this.#editSessionMessage(session, renderVolumePanel());
        await safeAnswer();
        return;
      }

      if (action === 'volact') {
        await adjustVolume(parts[2], { actor, taskManager: this.taskManager });
        await safeAnswer({ text: `Volume: ${parts[2]}` });
        await this.#editSessionMessage(session, renderVolumePanel({ note: `Applied: ${parts[2]}` }));
        return;
      }

      // ─── FILE MANAGER ─────────────────────────────────────────────
      if (action === 'files') {
        session.currentView = 'files';
        const savedDir =
          parts[2] === 'root' ? this.store?.get('files')?.lastDirByChat?.[String(chatId)] : null;
        if (savedDir) {
          try {
            const listing = this.fileManager.listDirectory(savedDir, { page: 0 });
            session.fileDir = listing.currentDir;
            session.filePage = 0;
            const ids = this.#storeFileItems(session, listing.items);
            await this.#editSessionMessage(session, renderFilesPanel(listing, ids));
            await safeAnswer();
            return;
          } catch {
            // Fall through to root list
          }
        }
        session.fileDir = null;
        session.filePage = 0;
        const roots = await this.fileManager.listRoots();
        const ids = this.#storeFileItems(session, roots);
        await this.#editSessionMessage(
          session,
          renderFilesPanel({ items: roots, page: 0, totalPages: 1, total: roots.length }, ids, {
            isRoot: true,
          })
        );
        await safeAnswer();
        return;
      }

      if (action === 'fpage' && session.fileDir) {
        const page = Number(parts[2]) || 0;
        session.filePage = page;
        const listing = this.fileManager.listDirectory(session.fileDir, { page });
        const ids = this.#storeFileItems(session, listing.items);
        await this.#editSessionMessage(session, renderFilesPanel(listing, ids));
        await safeAnswer();
        return;
      }

      if (action === 'fup' && session.fileDir) {
        const listing = this.fileManager.listDirectory(session.fileDir, { page: 0 });
        if (listing.parentDir) {
          session.fileDir = listing.parentDir;
          session.filePage = 0;
          const upListing = this.fileManager.listDirectory(listing.parentDir, { page: 0 });
          const ids = this.#storeFileItems(session, upListing.items);
          await this.#editSessionMessage(session, renderFilesPanel(upListing, ids));
        }
        await safeAnswer();
        return;
      }

      if (action === 'fback') {
        if (session.fileDir) {
          const listing = this.fileManager.listDirectory(session.fileDir, {
            page: session.filePage ?? 0,
          });
          const ids = this.#storeFileItems(session, listing.items);
          await this.#editSessionMessage(session, renderFilesPanel(listing, ids));
        } else {
          const roots = await this.fileManager.listRoots();
          const ids = this.#storeFileItems(session, roots);
          await this.#editSessionMessage(
            session,
            renderFilesPanel({ items: roots, page: 0, totalPages: 1, total: roots.length }, ids, {
              isRoot: true,
            })
          );
        }
        await safeAnswer();
        return;
      }

      if (action === 'fitem') {
        const sid = parts[2];
        const item = session.fileMap?.get(sid);
        if (!item) {
          await safeAnswer({ text: 'Selection expired. Refresh folder.', show_alert: true });
          return;
        }
        if (item.isDir) {
          if (item.accessible === false) {
            await safeAnswer({ text: '🔒 Access denied', show_alert: true });
            return;
          }
          try {
            const listing = this.fileManager.listDirectory(item.path, { page: 0 });
            session.fileDir = listing.currentDir;
            session.filePage = 0;
            this.#persistLastFolder('files', chatId, listing.currentDir);
            const ids = this.#storeFileItems(session, listing.items);
            await this.#editSessionMessage(session, renderFilesPanel(listing, ids));
            await safeAnswer();
          } catch (err) {
            await safeAnswer({ text: err.message, show_alert: true });
          }
          return;
        }
        await this.#editSessionMessage(session, renderFileDetailPanel(item, sid));
        await safeAnswer();
        return;
      }

      if (action === 'fsend') {
        const sid = parts[2];
        const item = session.fileMap?.get(sid);
        if (!item) {
          await safeAnswer({ text: 'Selection expired.', show_alert: true });
          return;
        }
        try {
          const fileInfo = this.fileManager.prepareFileSend(item.path, {
            actor,
            taskManager: this.taskManager,
          });
          await safeAnswer({ text: `Sending ${fileInfo.name}...` });
          await this.#sendTempDocument(ctx, fileInfo.path, `📄 ${code(fileInfo.name)}`);
        } catch (err) {
          await safeAnswer({ text: err.message.slice(0, 150), show_alert: true });
          await this.#editSessionMessage(
            session,
            renderFileDetailPanel(item, sid, { note: err.message })
          );
        }
        return;
      }

      if (action === 'fdelask') {
        const sid = parts[2];
        const item = session.fileMap?.get(sid);
        if (!item) {
          await safeAnswer({ text: 'Selection expired.', show_alert: true });
          return;
        }
        await this.#editSessionMessage(
          session,
          renderFileDetailPanel(item, sid, { confirmDelete: true })
        );
        await safeAnswer();
        return;
      }

      if (action === 'fdelgo') {
        const sid = parts[2];
        const item = session.fileMap?.get(sid);
        if (!item) {
          await safeAnswer({ text: 'Selection expired.', show_alert: true });
          return;
        }
        const recycled = await this.fileManager.moveToRecycleBin(item.path, {
          actor,
          taskManager: this.taskManager,
        });
        await safeAnswer({ text: `Moved ${recycled.name} to Recycle Bin.` });
        if (session.fileDir) {
          const listing = this.fileManager.listDirectory(session.fileDir, {
            page: session.filePage ?? 0,
          });
          const ids = this.#storeFileItems(session, listing.items);
          await this.#editSessionMessage(session, renderFilesPanel(listing, ids));
        }
        return;
      }

      // ─── MEDIA SERVER ─────────────────────────────────────────────
      if (action === 'media') {
        session.currentView = 'media';
        await this.#editSessionMessage(session, renderMediaServerPanel(this.mediaServer.getStatus()));
        await safeAnswer();
        return;
      }

      if (action === 'mstop') {
        const targetId = parts[2] || null;
        await safeAnswer({ text: 'Stopping media server...' });
        await this.mediaServer.stop({ actor, sessionId: targetId });
        await this.#editSessionMessage(session, renderMediaServerPanel(this.mediaServer.getStatus()));
        return;
      }

      if (action === 'mservers') {
        const page = Number(parts[2]) || 0;
        session.currentView = 'media_servers';
        await this.#editSessionMessage(
          session,
          renderRunningServersPanel(this.mediaServer.listSessions(), { page })
        );
        await safeAnswer();
        return;
      }

      if (action === 'mslink') {
        const id = parts[2];
        session.currentView = 'media_server_links';
        await this.#editSessionMessage(
          session,
          renderRunningServerLinksPanel(this.mediaServer.getStatus(id))
        );
        await safeAnswer();
        return;
      }

      if (action === 'mstop1') {
        const id = parts[2];
        const page = Number(parts[3]) || 0;
        await this.mediaServer.stopSession(id, { actor });
        await this.#editSessionMessage(
          session,
          renderRunningServersPanel(this.mediaServer.listSessions(), { page })
        );
        await safeAnswer({ text: 'Server stopped.' });
        return;
      }

      if (action === 'mstop_d') {
        const id = parts[2];
        await this.mediaServer.stopSession(id, { actor });
        session.currentView = 'media_servers';
        await this.#editSessionMessage(
          session,
          renderRunningServersPanel(this.mediaServer.listSessions(), { page: 0 })
        );
        await safeAnswer({ text: 'Server stopped.' });
        return;
      }

      if (action === 'msext_menu') {
        const id = parts[2];
        const backTag = parts[3] || 'srv';
        session.awaitingExtendSession = null;
        session.currentView = 'media_extend';
        await this.#editSessionMessage(
          session,
          renderMediaExtendPanel(this.mediaServer.getStatus(id), { backTag })
        );
        await safeAnswer();
        return;
      }

      if (action === 'msext_add') {
        const id = parts[2];
        const rawDur = parts[3];
        const backTag = parts[4] || 'srv';
        session.awaitingExtendSession = null;
        const mins = rawDur === 'forever' ? 'forever' : Number(rawDur) || 120;
        const st = this.mediaServer.extendTtl(mins, { actor, sessionId: id });
        if (backTag === 'dl') {
          session.currentView = 'dl_hosting';
          await this.#editSessionMessage(
            session,
            renderLibraryHostingPanel({
              status: st || { running: false },
              ...(session.dlHostingMeta || { folderName: st?.folderName, fileCount: st?.fileCount, totalBytes: st?.totalBytes }),
            })
          );
        } else if (backTag === 'list') {
          session.currentView = 'media_servers';
          await this.#editSessionMessage(
            session,
            renderRunningServersPanel(this.mediaServer.listSessions(), { page: 0 })
          );
        } else {
          session.currentView = 'media_server_links';
          await this.#editSessionMessage(session, renderRunningServerLinksPanel(st || { running: false }));
        }
        await safeAnswer({ text: st ? (rawDur === 'forever' ? 'Set to no expiry.' : 'Expiry extended.') : 'Session ended.' });
        return;
      }

      if (action === 'msext_custom') {
        const id = parts[2];
        const backTag = parts[3] || 'srv';
        session.awaitingExtendSession = { sessionId: id, backTag };
        session.currentView = 'media_extend_custom';
        await this.#editSessionMessage(
          session,
          renderMediaExtendPanel(this.mediaServer.getStatus(id), { backTag, awaitingCustom: true })
        );
        await safeAnswer({ text: 'Send duration like 45m or 3h' });
        return;
      }

      if (action === 'msext_cancel') {
        const id = parts[2];
        const backTag = parts[3] || 'srv';
        session.awaitingExtendSession = null;
        session.currentView = 'media_extend';
        await this.#editSessionMessage(
          session,
          renderMediaExtendPanel(this.mediaServer.getStatus(id), { backTag })
        );
        await safeAnswer({ text: 'Cancelled' });
        return;
      }

      if (action === 'mstopall') {
        session.currentView = 'media_servers';
        await this.#editSessionMessage(
          session,
          renderRunningServersPanel(this.mediaServer.listSessions(), { page: 0, confirmStopAll: true })
        );
        await safeAnswer();
        return;
      }

      if (action === 'mstopall_yes') {
        await this.mediaServer.stopAll({ actor });
        session.currentView = 'media_servers';
        await this.#editSessionMessage(
          session,
          renderRunningServersPanel([], { page: 0, note: 'All servers stopped.' })
        );
        await safeAnswer({ text: 'All servers stopped.' });
        return;
      }

      if (action === 'mdiag') {
        session.currentView = 'media_diag';
        await safeAnswer({ text: 'Running tunnel diagnostics...' });
        await this.#editSessionMessage(session, renderTunnelDiagnosticsPanel(null, { loading: true }));
        const report = await this.mediaServer.diagnoseTunnels();
        if (session.currentView === 'media_diag') {
          await this.#editSessionMessage(session, renderTunnelDiagnosticsPanel(report));
        }
        return;
      }

      if (action === 'mfiles') {
        session.currentView = 'media_pick';
        const savedMediaDir =
          parts[2] === 'root' ? this.store?.get('media')?.lastDirByChat?.[String(chatId)] : null;
        if (savedMediaDir) {
          try {
            const listing = this.#listFoldersOnly(savedMediaDir, 0);
            session.mediaDir = listing.currentDir;
            session.mediaPage = 0;
            const ids = this.#storeMediaDirs(session, listing.items);
            await this.#editSessionMessage(session, renderMediaFolderPickerPanel(listing, ids));
            await safeAnswer();
            return;
          } catch {
            // Fall through to root list
          }
        }
        session.mediaDir = null;
        session.mediaPage = 0;
        const roots = await this.fileManager.listRoots();
        const ids = this.#storeMediaDirs(session, roots);
        await this.#editSessionMessage(
          session,
          renderMediaFolderPickerPanel(
            { items: roots, page: 0, totalPages: 1, total: roots.length },
            ids,
            { isRoot: true }
          )
        );
        await safeAnswer();
        return;
      }

      if (action === 'mfitem') {
        const dirItem = session.mediaDirMap?.get(parts[2]);
        if (!dirItem) {
          await safeAnswer({ text: 'Selection expired. Refresh.', show_alert: true });
          return;
        }
        if (dirItem.accessible === false) {
          await safeAnswer({ text: '🔒 Access denied', show_alert: true });
          return;
        }
        try {
          const listing = this.#listFoldersOnly(dirItem.path, 0);
          session.mediaDir = listing.currentDir;
          session.mediaPage = 0;
          this.#persistLastFolder('media', chatId, listing.currentDir);
          const ids = this.#storeMediaDirs(session, listing.items);
          await this.#editSessionMessage(session, renderMediaFolderPickerPanel(listing, ids));
          await safeAnswer();
        } catch (err) {
          await safeAnswer({ text: err.message, show_alert: true });
        }
        return;
      }

      if (action === 'mfpage' && session.mediaDir) {
        const page = Number(parts[2]) || 0;
        session.mediaPage = page;
        const listing = this.#listFoldersOnly(session.mediaDir, page);
        const ids = this.#storeMediaDirs(session, listing.items);
        await this.#editSessionMessage(session, renderMediaFolderPickerPanel(listing, ids));
        await safeAnswer();
        return;
      }

      if (action === 'mfup' && session.mediaDir) {
        const cur = this.fileManager.listDirectory(session.mediaDir, { page: 0 });
        if (cur.parentDir) {
          session.mediaDir = cur.parentDir;
          session.mediaPage = 0;
          const listing = this.#listFoldersOnly(cur.parentDir, 0);
          const ids = this.#storeMediaDirs(session, listing.items);
          await this.#editSessionMessage(session, renderMediaFolderPickerPanel(listing, ids));
        }
        await safeAnswer();
        return;
      }

      if (action === 'mhost' && session.mediaDir) {
        await safeAnswer({ text: 'Starting media server...' });
        try {
          session.currentView = 'media';
          const status = await this.mediaServer.start(session.mediaDir, {
            actor,
            onStatusUpdate: async (st) => {
              if (session.currentView === 'media') {
                await this.#editSessionMessage(session, renderMediaServerPanel(st)).catch(() => { });
              }
            },
          });
          await this.#editSessionMessage(session, renderMediaServerPanel(status));
        } catch (err) {
          await this.#editSessionMessage(
            session,
            renderMediaServerPanel(this.mediaServer.getStatus(), { note: err.message })
          );
        }
        return;
      }

      await safeAnswer();
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      this.taskManager.recordAudit(actor, `ui_error:${action}`, rawMsg);
      const safeMsg = rawMsg.includes('Command failed:')
        ? 'Operation failed. Check server logs for details.'
        : rawMsg;
      await safeAnswer({ text: safeMsg.slice(0, 180), show_alert: true });
    }
  }

  stopAll() {
    this.isShuttingDown = true;
    for (const chatId of this.sessions.keys()) {
      this.#stopSessionTimer(chatId);
      const session = this.sessions.get(chatId);
      this.#clearDetailTimer(session);
    }
    for (const t of this.tempTimers) {
      clearTimeout(t);
    }
    this.tempTimers.clear();
  }

  async #handleAlertCallback(ctx, parts, actor, safeAnswer) {
    const op = parts[2];
    const alertId = parts[3];
    const alert = this.notificationEngine.getAlertById(alertId);
    if (!alert) {
      await safeAnswer({ text: 'Alert expired or already resolved.', show_alert: true });
      return;
    }

    const session = ctx.chat?.id ? this.sessions.get(ctx.chat.id) : null;
    const isInsideDashboard = session && ctx.callbackQuery?.message?.message_id === session.messageId;

    if (op === 'dismiss') {
      await this.notificationEngine.dismiss(alertId, actor);
      await safeAnswer({ text: 'Alert dismissed.' });
      if (isInsideDashboard) {
        await this.#editSessionMessage(
          session,
          renderNotificationAlertsPanel(this.notificationEngine.getActiveAlerts(), { isHistory: false })
        );
      }
      return;
    }

    if (op === 'details') {
      await safeAnswer();
      if (isInsideDashboard) {
        await this.#editSessionMessage(session, renderAlertDetailPanel(this.notificationEngine, alert));
      } else {
        const panel = renderAlertDetailPanel(this.notificationEngine, alert);
        await this.#sendTempMessage(ctx, panel.text);
      }
      return;
    }

    if (op === 'trust') {
      this.notificationEngine.trustApp(alert.meta.appName);
      await this.notificationEngine.dismiss(alertId, actor);
      this.taskManager.recordAudit(actor, 'net:trust_app', `Trusted ${alert.meta.appName}`);
      await safeAnswer({ text: `Trusted ${alert.meta.appName}` });
      if (isInsideDashboard) {
        await this.#editSessionMessage(
          session,
          renderNotificationAlertsPanel(this.notificationEngine.getActiveAlerts(), { isHistory: false })
        );
      }
      return;
    }

    if (op === 'restartapp' && alert.meta.allowlistedAppId) {
      const def = await launchAllowlistedApp(alert.meta.allowlistedAppId, {
        actor,
        taskManager: this.taskManager,
      });
      await this.notificationEngine.dismiss(alertId, actor);
      await safeAnswer({ text: `Restarted ${def.name}` });
      return;
    }

    if (op === 'restartwd' && alert.meta.taskName) {
      this.taskManager.restart(alert.meta.taskName, actor);
      await this.notificationEngine.dismiss(alertId, actor);
      await safeAnswer({ text: `Restarted ${alert.meta.taskName}` });
      return;
    }

    if (op === 'closeapp' || op === 'killask') {
      const pid = Number(alert.meta.pid);
      const app = await getLiveAppByPid(pid, alert.meta.startTime ?? null);
      if (!app) {
        await safeAnswer({ text: 'Process no longer running.', show_alert: true });
        return;
      }
      await safeAnswer();
      const panel = renderLiveAppDetailPanel(app, { confirmForce: true });
      if (isInsideDashboard) {
        await this.#editSessionMessage(session, panel);
      } else if (session?.messageId) {
        session.currentView = 'live_detail';
        await this.#editSessionMessage(session, panel);
      }
      return;
    }

    if (op === 'blockask' && alert.meta.remoteIp) {
      await safeAnswer();
      const confirmPanel = {
        text: `🛡 Confirm blocking outbound IP ${code(alert.meta.remoteIp)} in Windows Firewall?`,
        reply_markup: new InlineKeyboard()
          .text('✅ Confirm Block IP', `hf:n:blockconfirm:${alertId}`)
          .text('❌ Cancel', `hf:n:dismiss:${alertId}`),
      };
      if (isInsideDashboard) {
        await this.#editSessionMessage(session, confirmPanel);
      } else {
        await ctx.editMessageText(confirmPanel.text, {
          parse_mode: 'HTML',
          reply_markup: confirmPanel.reply_markup,
        }).catch(() => { });
      }
      return;
    }

    if (op === 'blockconfirm' && alert.meta.remoteIp) {
      const rule = await blockRemoteIpFirewall(alert.meta.remoteIp, {
        actor,
        taskManager: this.taskManager,
      });
      this.notificationEngine.recordBlockedIp(alert.meta.remoteIp);
      await this.notificationEngine.dismiss(alertId, actor);
      await safeAnswer({ text: `Firewall rule added: ${rule}` });
      return;
    }

    await safeAnswer();
  }

  #persistLastFolder(section, chatId, dirPath) {
    if (!this.store) return;
    this.store.update(section, (prev) => ({
      ...(prev && typeof prev === 'object' ? prev : {}),
      lastDirByChat: {
        ...((prev && prev.lastDirByChat) || {}),
        [String(chatId)]: dirPath,
      },
    }));
  }

  #storeFileItems(session, items) {
    session.fileMap = new Map();
    return items.map((item, idx) => {
      const sid = `f${idx}`;
      session.fileMap.set(sid, item);
      return sid;
    });
  }

  #listFoldersOnly(dirPath, page = 0) {
    const full = this.fileManager.listDirectory(dirPath, { page: 0, pageSize: 500 });
    const folders = full.items.filter((i) => i.isDir);
    const pageSize = 8;
    const total = folders.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    return {
      currentDir: full.currentDir,
      parentDir: full.parentDir,
      total,
      page: safePage,
      totalPages,
      items: folders.slice(safePage * pageSize, (safePage + 1) * pageSize),
    };
  }

  #storeMediaDirs(session, items) {
    session.mediaDirMap = new Map();
    return items.map((item, idx) => {
      const sid = `d${idx}`;
      session.mediaDirMap.set(sid, item);
      return sid;
    });
  }

  async #sendTempMessage(ctx, htmlText) {
    const kb = new InlineKeyboard().text('🗑 Delete', 'hf:delmsg');
    const sent = await ctx.reply(clampMessage(htmlText), { parse_mode: 'HTML', reply_markup: kb });
    this.#scheduleTempDelete(ctx.api, ctx.chat.id, sent?.message_id);
  }

  async #sendTempPhoto(ctx, filePath, captionHtml) {
    const kb = new InlineKeyboard().text('🗑 Delete', 'hf:delmsg');
    const sent = await ctx.replyWithPhoto(new InputFile(filePath), {
      caption: captionHtml,
      parse_mode: 'HTML',
      reply_markup: kb,
    });
    this.#scheduleTempDelete(ctx.api, ctx.chat.id, sent?.message_id);
  }

  async #sendTempDocument(ctx, filePath, captionHtml) {
    const kb = new InlineKeyboard().text('🗑 Delete', 'hf:delmsg');
    const sent = await ctx.replyWithDocument(new InputFile(filePath), {
      caption: captionHtml,
      parse_mode: 'HTML',
      reply_markup: kb,
    });
    this.#scheduleTempDelete(ctx.api, ctx.chat.id, sent?.message_id);
  }

  #scheduleTempDelete(api, chatId, messageId) {
    if (!messageId || !chatId) return;
    const timer = setTimeout(() => {
      this.tempTimers.delete(timer);
      void api.deleteMessage(chatId, messageId).catch(() => { });
    }, TEMP_MESSAGE_DELETE_MS);
    timer.unref?.();
    this.tempTimers.add(timer);
  }

  #getOrCreateSession(chatId, messageId, api) {
    let session = this.sessions.get(chatId);
    if (!session) {
      session = {
        chatId,
        messageId,
        api,
        currentView: 'dashboard',
        autoRefresh: true,
        isRefreshing: false,
        awaitingSearch: false,
        awaitingLiveSearch: false,
        procQuery: '',
        liveQuery: '',
        liveView: 'all',
        liveSort: 'ram',
        fileDir: null,
        filePage: 0,
        fileMap: new Map(),
        dlDir: '',
        dlPage: 0,
        dlMap: new Map(),
        lastHash: '',
        lastInteractionAt: Date.now(),
        backoffUntil: 0,
        timer: null,
        detailTimer: null,
      };
      this.sessions.set(chatId, session);
    }
    return session;
  }

  async #renderViewPanel(view, { autoRefresh = true } = {}) {
    switch (view) {
      case 'storage':
        return renderStoragePanel(await getStorageMetrics(true));
      case 'net':
        return renderNetworkPanel(await getNetworkMetrics(true));
      case 'sysinfo':
        return renderSystemInfoPanel(await getDashboardSnapshot(this.taskManager));
      case 'live':
        return renderLiveAppsPanel(
          await listLiveApplications({ view: 'all', sortBy: 'ram', page: 0, force: true })
        );
      case 'notif':
        return renderNotificationsDashboard(this.notificationEngine);
      case 'tasks':
        return renderTasksPanel(this.taskManager.list());
      case 'audit':
        return renderAuditPanel(this.taskManager.getAuditLog(50), { page: 0 });
      case 'wifi':
        await this.wifiManager.checkConnectivity();
        return renderWifiPanel(this.wifiManager.getStatus());
      default:
        return renderDashboardPanel(await getDashboardSnapshot(this.taskManager), {
          autoRefresh,
          activeAlerts: this.notificationEngine.getActiveAlerts().length,
        });
    }
  }

  #isNotModifiedError(err) {
    return String(err?.description || err?.message || '').toLowerCase().includes('message is not modified');
  }

  #isUneditableError(err) {
    const desc = String(err?.description || err?.message || '').toLowerCase();
    return (
      desc.includes('message to edit not found') ||
      desc.includes("message can't be edited") ||
      desc.includes('chat not found') ||
      desc.includes('message_id_invalid')
    );
  }

  async #sendFreshSessionMessage(session, panel) {
    this.#stopSessionTimer(session.chatId);
    const oldId = session.messageId || this.dashboardStore.getMessageId(session.chatId);
    if (oldId) {
      await session.api?.deleteMessage?.(session.chatId, oldId).catch(() => { });
    }
    session.messageId = null;
    this.dashboardStore.clearMessageId(session.chatId);

    const sent = await session.api.sendMessage(session.chatId, panel.text, {
      parse_mode: 'HTML',
      reply_markup: panel.reply_markup,
    });
    if (sent?.message_id) {
      session.messageId = sent.message_id;
      session.lastHash = this.#hashPanel(panel);
      this.dashboardStore.setMessageId(session.chatId, sent.message_id);
      if (session.autoRefresh && (session.currentView === 'dashboard' || session.currentView === 'downloads')) {
        this.#startSessionTimer(session);
      }
    }
  }

  #scheduleDetailReturn(session) {
    this.#clearDetailTimer(session);
    session.detailTimer = setTimeout(async () => {
      if (this.isShuttingDown || session.currentView === 'dashboard') return;
      session.currentView = 'dashboard';
      session.autoRefresh = true;
      try {
        const panel = await this.#renderViewPanel('dashboard', { autoRefresh: true });
        await this.#editSessionMessage(session, panel);
        this.#startSessionTimer(session);
      } catch {
        // Ignore if message missing
      }
    }, DETAIL_INACTIVITY_MS);
    session.detailTimer.unref?.();
  }

  #clearDetailTimer(session) {
    if (session?.detailTimer) {
      clearTimeout(session.detailTimer);
      session.detailTimer = null;
    }
  }

  #buildDownloadsPanelForSession(session, note = null) {
    session.dlMap = new Map();
    let seq = 0;
    const assignRef = (relPath) => {
      const idx = seq++;
      session.dlMap.set(idx, relPath);
      return idx;
    };
    const overview = this.mediaDownloadManager.getDownloadsOverview();
    const library = this.mediaDownloadManager.listLibraryEntries(session.dlDir || '', session.dlPage || 0, 8);
    if (!library.ok && session.dlDir) {
      session.dlDir = '';
      session.dlPage = 0;
    }
    return renderDownloadsPanel({
      overview,
      library,
      relDir: session.dlDir || '',
      selectedJobIdx: session.dlSelectedJob || 0,
      note,
      assignRef,
    });
  }

  #startSessionTimer(session) {
    if (this.isShuttingDown || session.timer) return;
    session.timer = setInterval(() => {
      void this.#tickDashboard(session);
    }, AUTO_REFRESH_INTERVAL_MS);
    session.timer.unref?.();
  }

  #stopSessionTimer(chatId) {
    const session = this.sessions.get(chatId);
    if (session?.timer) {
      clearInterval(session.timer);
      session.timer = null;
    }
  }

  async #tickDashboard(session) {
    if (
      this.isShuttingDown ||
      !session.autoRefresh ||
      (session.currentView !== 'dashboard' && session.currentView !== 'downloads') ||
      session.isRefreshing ||
      !session.messageId
    ) {
      return;
    }

    if (Date.now() < session.backoffUntil) return;

    if (Date.now() - session.lastInteractionAt > DASHBOARD_INACTIVITY_MS) {
      session.autoRefresh = false;
      this.#stopSessionTimer(session.chatId);
      return;
    }

    session.isRefreshing = true;
    try {
      const panel =
        session.currentView === 'downloads' && this.mediaDownloadManager
          ? this.#buildDownloadsPanelForSession(session)
          : await this.#renderViewPanel('dashboard', { autoRefresh: session.autoRefresh });
      await this.#editSessionMessage(session, panel);
    } catch (err) {
      const retryAfter = err?.parameters?.retry_after;
      if (retryAfter) {
        session.backoffUntil = Date.now() + retryAfter * 1000;
      } else if (this.#isUneditableError(err)) {
        this.#stopSessionTimer(session.chatId);
      }
    } finally {
      session.isRefreshing = false;
    }
  }

  async #editSessionMessage(session, panel) {
    const hash = this.#hashPanel(panel);
    if (!session.messageId) {
      await this.#sendFreshSessionMessage(session, panel);
      return;
    }
    if (hash === session.lastHash) return;

    try {
      await session.api.editMessageText(session.chatId, session.messageId, panel.text, {
        parse_mode: 'HTML',
        reply_markup: panel.reply_markup,
      });
      session.lastHash = hash;
    } catch (err) {
      if (this.#isNotModifiedError(err)) {
        session.lastHash = hash;
        return;
      }
      if (this.#isUneditableError(err)) {
        await this.#sendFreshSessionMessage(session, panel);
        return;
      }
      throw err;
    }
  }

  #hashPanel(panel) {
    return `${panel.text}::${JSON.stringify(panel.reply_markup?.inline_keyboard ?? [])}`;
  }
}
