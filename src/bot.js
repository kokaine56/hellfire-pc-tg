import { Bot } from 'grammy';
import HttpsProxyAgentPkg from 'https-proxy-agent';
import { isAdmin, registerCommands } from './commands/index.js';
import { MediaDownloadManager } from './control/mediaDownloadManager.js';
import { TaskManager } from './tasks/taskManager.js';
import { DashboardController } from './ui/controller.js';

/**
 * Creates and configures a grammY Bot instance with HELLFIRE dashboard,
 * commands, callback routing, media download queue, and error handling.
 * @param {string} token - Telegram Bot API token.
 * @param {object} [options]
 * @returns {Bot & { dashboardController: DashboardController, mediaDownloadManager: MediaDownloadManager | null }} Configured bot instance.
 */
export function createBot(
  token,
  {
    taskManager = new TaskManager(),
    adminIds = [],
    notificationEngine,
    wifiManager,
    fileManager,
    mediaServer,
    dashboardStore,
    store,
    mediaDownloadManager = null,
    mediaInboxDir,
    telegramApiRoot = 'https://api.telegram.org',
    telegramApiId = null,
    telegramApiHash = null,
    proxyUrl = '',
  } = {}
) {
  const effectiveProxy = String(proxyUrl || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '').trim();
  const clientOpts = { timeoutSeconds: 60 };
  if (telegramApiRoot && telegramApiRoot !== 'https://api.telegram.org') {
    clientOpts.apiRoot = telegramApiRoot;
  }
  if (effectiveProxy) {
    const AgentCtor = HttpsProxyAgentPkg.HttpsProxyAgent || HttpsProxyAgentPkg;
    clientOpts.baseFetchConfig = { agent: new AgentCtor(effectiveProxy) };
  }
  const bot = new Bot(token, { client: clientOpts });

  const downloadManager =
    mediaDownloadManager ||
    (mediaServer
      ? new MediaDownloadManager({
        botToken: token,
        adminIds,
        mediaServer,
        store,
        fileManager,
        taskManager,
        mediaInboxDir,
        telegramApiRoot,
        telegramApiId,
        telegramApiHash,
      })
      : null);

  const dashboardController = new DashboardController({
    taskManager,
    adminIds,
    notificationEngine,
    wifiManager,
    fileManager,
    mediaServer,
    dashboardStore,
    store,
    mediaDownloadManager: downloadManager,
  });

  downloadManager?.setBotApi(bot.api);
  registerCommands(bot, { taskManager, adminIds, dashboardController, mediaInbox: downloadManager });

  bot.on('callback_query:data', async (ctx) => {
    const data = ctx.callbackQuery?.data || '';
    if (downloadManager && (data.startsWith('hf:dl_') || data.startsWith('hf:inbox_'))) {
      if (!isAdmin(ctx, adminIds)) {
        await ctx.answerCallbackQuery({ text: 'Unauthorized access.', show_alert: true }).catch(() => { });
        return;
      }
      await downloadManager.handleQueueCallback(ctx, data);
      return;
    }
    await dashboardController.handleCallback(ctx);
  });

  if (downloadManager) {
    bot.on(['message:video', 'message:document'], async (ctx) => {
      await downloadManager.handleIncomingMedia(ctx);
    });
  }

  bot.on('message:text', async (ctx) => {
    const handled = await dashboardController.handleSearchInput(ctx);
    if (handled) return;

    const text = ctx.message.text.trim();
    if (text.startsWith('/')) {
      await ctx.reply('Unknown command. Use /help to see the list of available commands.', {
        parse_mode: 'HTML',
      });
    }
  });

  bot.catch((err) => {
    console.error(`Bot error while handling update ${err.ctx.update.update_id}:`, err.error);
  });

  bot.dashboardController = dashboardController;
  bot.mediaDownloadManager = downloadManager;
  return bot;
}
