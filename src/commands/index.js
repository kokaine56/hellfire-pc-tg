import { getSystemMetrics } from '../tasks/criticalTasks.js';
import { bold, clampMessage, code, escapeHtml, formatIST, italic, panelHeader } from '../ui/format.js';

export function isAdmin(ctx, adminIds) {
  const userId = ctx.from?.id;
  return Boolean(userId && adminIds.includes(userId));
}

function deleteAdminCommand(ctx, adminIds) {
  if (isAdmin(ctx, adminIds)) {
    void ctx.deleteMessage?.().catch(() => {});
  }
}

function requireAdmin(adminIds, handler) {
  return async (ctx) => {
    if (!isAdmin(ctx, adminIds)) {
      const hint =
        adminIds.length === 0
          ? '⚠️ No <code>ADMIN_IDS</code> configured in <code>.env</code>. Use /info to find your User ID.'
          : '⛔ Unauthorized: this critical command is restricted to configured admins.';
      await ctx.reply(hint, { parse_mode: 'HTML' });
      return;
    }
    try {
      await handler(ctx);
    } finally {
      deleteAdminCommand(ctx, adminIds);
    }
  };
}

function formatActor(ctx) {
  const id = ctx.from?.id ?? 'unknown';
  const username = ctx.from?.username ? `@${ctx.from.username}` : '';
  return username ? `${username} (${id})` : String(id);
}

/**
 * Builds the list of all public and admin-only bot commands.
 */
export function buildCommands({ taskManager, adminIds = [], dashboardController, mediaInbox } = {}) {
  const commandList = [
    {
      command: 'start',
      description: 'Open HELLFIRE PC Control Center',
      adminOnly: false,
      handler: async (ctx) => {
        if (dashboardController && isAdmin(ctx, adminIds)) {
          const opened = await dashboardController.openDashboard(ctx);
          if (opened) deleteAdminCommand(ctx, adminIds);
          return;
        }
        const name = escapeHtml(ctx.from?.first_name ?? 'there');
        const adminHint =
          adminIds.length === 0
            ? '\n\n<i>Tip: Set ADMIN_IDS in .env (use /info to get your ID) to unlock HELLFIRE Control Center.</i>'
            : '';
        await ctx.reply(
          `Hello, ${bold(name)}! Welcome to the bot.\n\nUse /help to see all available commands.${adminHint}`,
          { parse_mode: 'HTML' }
        );
      },
    },
    {
      command: 'help',
      description: 'Show all available commands',
      adminOnly: false,
      handler: async (ctx) => {
        const callerIsAdmin = isAdmin(ctx, adminIds);
        const publicCmds = commandList.filter((c) => !c.adminOnly);
        const adminCmds = commandList.filter((c) => c.adminOnly);

        const sections = [
          panelHeader('📖', 'AVAILABLE COMMANDS'),
          bold('Public'),
          ...publicCmds.map((c) => `/${c.command} — ${escapeHtml(c.description)}`),
        ];
        if (callerIsAdmin && adminCmds.length > 0) {
          sections.push(
            '',
            bold('Admin'),
            ...adminCmds.map((c) => `/${c.command} — ${escapeHtml(c.description)}`)
          );
        }

        await ctx.reply(clampMessage(sections.join('\n')), { parse_mode: 'HTML' });
        deleteAdminCommand(ctx, adminIds);
      },
    },
    {
      command: 'ping',
      description: 'Check if the bot is responsive',
      adminOnly: false,
      handler: async (ctx) => {
        const msgDateMs = (ctx.message?.date ?? 0) * 1000;
        const latencyMs = msgDateMs > 0 ? Math.max(0, Date.now() - msgDateMs) : null;
        const suffix = latencyMs !== null ? ` (${code(`${latencyMs}ms`)})` : '';
        await ctx.reply(`🏓 Pong!${suffix}`, { parse_mode: 'HTML' });
      },
    },
    {
      command: 'info',
      description: 'Display your Telegram user and chat info',
      adminOnly: false,
      handler: async (ctx) => {
        const user = ctx.from;
        const chat = ctx.chat;
        const username = user?.username ? `@${user.username}` : 'N/A';
        const fullName = [user?.first_name, user?.last_name].filter(Boolean).join(' ') || 'N/A';

        await ctx.reply(
          [
            panelHeader('ℹ️', 'YOUR TELEGRAM INFO'),
            `🆔 User ID: ${code(user?.id ?? 'N/A')}`,
            `👤 Name: ${escapeHtml(fullName)}`,
            `🔗 Username: ${code(username)}`,
            `💬 Chat ID: ${code(chat?.id ?? 'N/A')}`,
            `📌 Chat Type: ${code(chat?.type ?? 'N/A')}`,
          ].join('\n'),
          { parse_mode: 'HTML' }
        );
      },
    },
    {
      command: 'echo',
      description: 'Repeat the message you send after /echo',
      adminOnly: false,
      handler: async (ctx) => {
        const text = (ctx.match ?? '').trim();
        if (!text) {
          await ctx.reply('Usage: <code>/echo &lt;message&gt;</code>', { parse_mode: 'HTML' });
          return;
        }
        await ctx.reply(escapeHtml(text), { parse_mode: 'HTML' });
      },
    },
    {
      command: 'time',
      description: 'Get the current IST time',
      adminOnly: false,
      handler: async (ctx) => {
        await ctx.reply(`🕒 Current time: ${code(formatIST(new Date(), { seconds: true }))}`, {
          parse_mode: 'HTML',
        });
      },
    },
    {
      command: 'tasks',
      description: 'Open Background Tasks panel',
      adminOnly: true,
      handler: requireAdmin(adminIds, async (ctx) => {
        if (dashboardController && ctx.chat?.id) {
          await dashboardController.openPanel(ctx, 'tasks');
          return;
        }
        const tasks = taskManager?.list() ?? [];
        if (tasks.length === 0) {
          await ctx.reply(italic('No autonomous tasks registered.'), { parse_mode: 'HTML' });
          return;
        }
        const lines = tasks.map((t) => {
          const state = t.paused ? 'PAUSED' : t.lastStatus === 'error' ? 'ERROR' : 'RUNNING';
          return `• ${bold(t.name)} [${code(state)}] (${code(`${t.intervalSec}s`)})\n  ${escapeHtml(t.lastSummary)}`;
        });
        await ctx.reply(
          clampMessage(`${panelHeader('📋', 'BACKGROUND TASKS')}\n${lines.join('\n')}`),
          { parse_mode: 'HTML' }
        );
      }),
    },
    {
      command: 'run',
      description: 'Run a critical task immediately (/run <name>)',
      adminOnly: true,
      handler: requireAdmin(adminIds, async (ctx) => {
        const name = (ctx.match ?? '').trim();
        if (!name) {
          await ctx.reply('Usage: <code>/run &lt;task_name&gt;</code>', { parse_mode: 'HTML' });
          return;
        }
        try {
          const result = await taskManager.runNow(name, formatActor(ctx));
          await ctx.reply(
            `⚡ Task ${code(name)} → ${code(result.status)}: ${escapeHtml(result.summary)}`,
            { parse_mode: 'HTML' }
          );
        } catch (err) {
          await ctx.reply(`⚠️ ${escapeHtml(err.message)}`, { parse_mode: 'HTML' });
        }
      }),
    },
    {
      command: 'pause',
      description: 'Pause an autonomous task (/pause <name>)',
      adminOnly: true,
      handler: requireAdmin(adminIds, async (ctx) => {
        const name = (ctx.match ?? '').trim();
        if (!name) {
          await ctx.reply('Usage: <code>/pause &lt;task_name&gt;</code>', { parse_mode: 'HTML' });
          return;
        }
        try {
          taskManager.pause(name, formatActor(ctx));
          await ctx.reply(`⏸ Paused task ${code(name)}.`, { parse_mode: 'HTML' });
        } catch (err) {
          await ctx.reply(`⚠️ ${escapeHtml(err.message)}`, { parse_mode: 'HTML' });
        }
      }),
    },
    {
      command: 'resume',
      description: 'Resume a paused autonomous task (/resume <name>)',
      adminOnly: true,
      handler: requireAdmin(adminIds, async (ctx) => {
        const name = (ctx.match ?? '').trim();
        if (!name) {
          await ctx.reply('Usage: <code>/resume &lt;task_name&gt;</code>', { parse_mode: 'HTML' });
          return;
        }
        try {
          taskManager.resume(name, formatActor(ctx));
          await ctx.reply(`▶ Resumed task ${code(name)}.`, { parse_mode: 'HTML' });
        } catch (err) {
          await ctx.reply(`⚠️ ${escapeHtml(err.message)}`, { parse_mode: 'HTML' });
        }
      }),
    },
    {
      command: 'sysstatus',
      description: 'Open System Information panel',
      adminOnly: true,
      handler: requireAdmin(adminIds, async (ctx) => {
        if (dashboardController && ctx.chat?.id) {
          await dashboardController.openPanel(ctx, 'sysinfo');
          return;
        }
        const m = getSystemMetrics();
        await ctx.reply(
          [
            panelHeader('ℹ️', 'SYSTEM STATUS'),
            `📦 Node: ${code(m.nodeVersion)} · CPUs: ${code(m.cpuCount)}`,
            `🧠 Free RAM: ${code(`${m.freeMemMb}/${m.totalMemMb} MB`)} (${code(`${m.usedMemPercent}%`)})`,
            `⏱ Uptime: ${code(`${m.uptimeSec}s`)}`,
          ].join('\n'),
          { parse_mode: 'HTML' }
        );
      }),
    },
    {
      command: 'server',
      description: 'Open main HELLFIRE Control Center dashboard',
      adminOnly: true,
      handler: requireAdmin(adminIds, async (ctx) => {
        if (dashboardController) {
          await dashboardController.openPanel(ctx, 'dashboard');
        }
      }),
    },
    {
      command: 'storage',
      description: 'Open Storage Monitor panel',
      adminOnly: true,
      handler: requireAdmin(adminIds, async (ctx) => {
        if (dashboardController) {
          await dashboardController.openPanel(ctx, 'storage');
        }
      }),
    },
    {
      command: 'apps',
      description: 'Open Live Applications panel',
      adminOnly: true,
      handler: requireAdmin(adminIds, async (ctx) => {
        if (dashboardController) {
          await dashboardController.openPanel(ctx, 'live');
        }
      }),
    },
    {
      command: 'net',
      description: 'Open Network Monitor panel',
      adminOnly: true,
      handler: requireAdmin(adminIds, async (ctx) => {
        if (dashboardController) {
          await dashboardController.openPanel(ctx, 'net');
        }
      }),
    },
    {
      command: 'notifications',
      description: 'Open SEND NOTIFICATION VIA BOT panel',
      adminOnly: true,
      handler: requireAdmin(adminIds, async (ctx) => {
        if (dashboardController) {
          await dashboardController.openPanel(ctx, 'notif');
        }
      }),
    },
    {
      command: 'wifi',
      description: 'Open Wi-Fi Auto-Login panel',
      adminOnly: true,
      handler: requireAdmin(adminIds, async (ctx) => {
        if (dashboardController) {
          await dashboardController.openPanel(ctx, 'wifi');
        }
      }),
    },
    {
      command: 'mediadir',
      description: 'View or set Media Inbox base folder path',
      adminOnly: true,
      handler: requireAdmin(adminIds, async (ctx) => {
        if (!mediaInbox) {
          await ctx.reply('⚠️ Media Download Manager is not initialized.', { parse_mode: 'HTML' });
          return;
        }
        const arg = String(ctx.match ?? '').trim();
        if (!arg) {
          await ctx.reply(
            [
              panelHeader('📂', 'MEDIA INBOX DIRECTORY'),
              `Current path: ${code(mediaInbox.getInboxDir())}`,
              '',
              `Usage: ${code('/mediadir <full path>')}`,
            ].join('\n'),
            { parse_mode: 'HTML' }
          );
          return;
        }
        try {
          const next = mediaInbox.setInboxDir(arg);
          await ctx.reply(`✅ Media Inbox directory updated to ${code(next)}`, {
            parse_mode: 'HTML',
          });
        } catch (err) {
          await ctx.reply(
            `❌ Invalid directory: ${escapeHtml(err instanceof Error ? err.message : String(err))}`,
            { parse_mode: 'HTML' }
          );
        }
      }),
    },
    {
      command: 'series',
      description: 'Set active Media Inbox series folder (or "auto")',
      adminOnly: true,
      handler: requireAdmin(adminIds, async (ctx) => {
        if (!mediaInbox) {
          await ctx.reply('⚠️ Media Inbox is not initialized.', { parse_mode: 'HTML' });
          return;
        }
        const arg = String(ctx.match ?? '').trim();
        if (!arg) {
          const current = mediaInbox.getSeriesFolder(ctx.chat.id);
          await ctx.reply(
            [
              panelHeader('📥', 'MEDIA INBOX SERIES'),
              `Active folder: ${code(current || 'Auto-detect from filename')}`,
              '',
              `Usage: ${code('/series <Folder Name>')} or ${code('/series auto')}`,
            ].join('\n'),
            { parse_mode: 'HTML' }
          );
          return;
        }
        const set = mediaInbox.setSeriesFolder(ctx.chat.id, arg);
        await ctx.reply(
          set
            ? `📁 Active Media Inbox folder set to ${code(set)}. Forward your episodes now.`
            : '🔄 Media Inbox folder reset to auto-detect from filename/caption.',
          { parse_mode: 'HTML' }
        );
      }),
    },
    {
      command: 'audit',
      description: 'Open Audit Log panel',
      adminOnly: true,
      handler: requireAdmin(adminIds, async (ctx) => {
        if (dashboardController && ctx.chat?.id) {
          await dashboardController.openPanel(ctx, 'audit');
          return;
        }
        const entries = taskManager?.getAuditLog(10) ?? [];
        if (entries.length === 0) {
          await ctx.reply(italic('Audit log is empty.'), { parse_mode: 'HTML' });
          return;
        }
        const lines = entries.map(
          (e) => `• ${code(formatIST(e.timestamp, { seconds: true }))} ${bold(e.action)} (${escapeHtml(e.actor)})\n  ${escapeHtml(e.detail)}`
        );
        await ctx.reply(
          clampMessage(`${panelHeader('📜', 'RECENT AUDIT LOG')}\n${lines.join('\n')}`),
          { parse_mode: 'HTML' }
        );
      }),
    },
  ];

  return commandList;
}

/**
 * Registers all defined commands on a grammY Bot instance.
 */
export function registerCommands(bot, deps = {}) {
  const commandList = buildCommands(deps);
  for (const { command, handler } of commandList) {
    bot.command(command, handler);
  }
  return commandList;
}
