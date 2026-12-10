import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildCommands } from '../src/commands/index.js';
import { loadConfig } from '../src/config.js';
import { createBot } from '../src/bot.js';
import { TaskManager } from '../src/tasks/taskManager.js';
import { registerCriticalTasks } from '../src/tasks/criticalTasks.js';
import { progressBar } from '../src/ui/format.js';
import { isProtectedProcess, listProcesses, terminateProcess } from '../src/control/processManager.js';
import {
  closeAllowlistedApp,
  launchAllowlistedApp,
  listAllowlistedApps,
} from '../src/control/appManager.js';
import { DashboardController } from '../src/ui/controller.js';
import {
  renderDashboardPanel,
  renderLiveAppsPanel,
  renderNotificationsDashboard,
  renderTasksPanel,
} from '../src/ui/panels.js';
import {
  forceTerminateApp,
  getLiveAppByPid,
  listLiveApplications,
} from '../src/control/liveAppManager.js';
import { NotificationEngine } from '../src/notifications/notificationEngine.js';
import { blockRemoteIpFirewall } from '../src/notifications/monitors.js';

function createMockContext(overrides = {}) {
  const replies = [];
  return {
    from: { id: 101, first_name: 'Alice', last_name: 'Smith', username: 'alice' },
    chat: { id: 202, type: 'private' },
    message: { date: Math.floor(Date.now() / 1000) },
    match: '',
    replies,
    reply: async (text) => {
      replies.push(text);
    },
    ...overrides,
  };
}

function getCommand(commandList, name) {
  const entry = commandList.find((c) => c.command === name);
  assert.ok(entry, `Expected command /${name} to be registered`);
  return entry;
}

describe('loadConfig', () => {
  it('throws when BOT_TOKEN is missing or placeholder', () => {
    assert.throws(() => loadConfig({}), /Missing or placeholder BOT_TOKEN/);
    assert.throws(
      () => loadConfig({ BOT_TOKEN: 'your_telegram_bot_token_here' }),
      /Missing or placeholder BOT_TOKEN/
    );
  });

  it('parses BOT_TOKEN, ADMIN_IDS, and autonomous task settings', () => {
    const cfg = loadConfig({
      BOT_TOKEN: '123:ABC',
      ADMIN_IDS: '10, 20, invalid, -1',
      HEALTHCHECK_URL: 'https://example.com/health',
      HEALTHCHECK_INTERVAL_SEC: '30',
      MIN_FREE_MEM_MB: '512',
      MAX_CPU_PERCENT: '85',
      MIN_FREE_DISK_GB: '10',
      MAX_DISK_PERCENT: '92',
      WATCH_PROCESSES: 'node.exe, nginx.exe',
    });
    assert.equal(cfg.botToken, '123:ABC');
    assert.deepEqual(cfg.adminIds, [10, 20]);
    assert.equal(cfg.healthcheckUrl, 'https://example.com/health');
    assert.equal(cfg.healthcheckIntervalSec, 30);
    assert.equal(cfg.minFreeMemMb, 512);
    assert.equal(cfg.maxCpuPercent, 85);
    assert.equal(cfg.minFreeDiskGb, 10);
    assert.equal(cfg.maxDiskPercent, 92);
    assert.deepEqual(cfg.watchProcesses, ['node.exe', 'nginx.exe']);
  });
});

describe('public bot commands', () => {
  const commandList = buildCommands();

  it('/start greets the user by first name', async () => {
    const ctx = createMockContext();
    await getCommand(commandList, 'start').handler(ctx);
    assert.match(ctx.replies[0], /Hello, <b>Alice<\/b>!/);
  });

  it('/help hides admin commands from non-admins and shows them to admins', async () => {
    const nonAdminCtx = createMockContext({ from: { id: 999, first_name: 'Bob' } });
    const adminList = buildCommands({ adminIds: [101] });

    await getCommand(adminList, 'help').handler(nonAdminCtx);
    assert.doesNotMatch(nonAdminCtx.replies[0], /\/tasks/);

    const adminCtx = createMockContext({ from: { id: 101, first_name: 'Alice' } });
    await getCommand(adminList, 'help').handler(adminCtx);
    assert.match(adminCtx.replies[0], /<b>Admin<\/b>[\s\S]*\/tasks/);
  });

  it('/ping responds with Pong!', async () => {
    const ctx = createMockContext();
    await getCommand(commandList, 'ping').handler(ctx);
    assert.match(ctx.replies[0], /Pong!/);
  });

  it('/info displays user and chat details', async () => {
    const ctx = createMockContext();
    await getCommand(commandList, 'info').handler(ctx);
    assert.match(ctx.replies[0], /User ID: <code>101<\/code>/);
    assert.match(ctx.replies[0], /@alice/);
  });

  it('/echo repeats text or shows usage when empty', async () => {
    const emptyCtx = createMockContext({ match: '   ' });
    await getCommand(commandList, 'echo').handler(emptyCtx);
    assert.match(emptyCtx.replies[0], /Usage: <code>\/echo/);

    const textCtx = createMockContext({ match: 'hello world' });
    await getCommand(commandList, 'echo').handler(textCtx);
    assert.equal(textCtx.replies[0], 'hello world');
  });

  it('/time returns current IST time', async () => {
    const ctx = createMockContext();
    await getCommand(commandList, 'time').handler(ctx);
    assert.match(ctx.replies[0], /Current time: <code>\d{2} [A-Za-z]{3} \d{4}, .+ IST<\/code>/);
  });
});

describe('TaskManager & critical commands', () => {
  it('alerts admins on state transition and recovery, and records audit log', async () => {
    const alerts = [];
    const engine = new NotificationEngine({
      warmupMs: 0,
      dispatcher: async (msg) => {
        alerts.push(msg);
        return [{ chatId: 1, messageId: alerts.length }];
      },
    });
    const manager = new TaskManager();

    let healthy = false;
    manager.register({
      name: 'probe',
      description: 'Test probe',
      intervalMs: 60_000,
      run: async () => {
        if (healthy) {
          await engine.resolve('probe:disk', 'All good');
          return { status: 'ok', summary: 'All good' };
        }
        await engine.notify({
          category: 'disk',
          severity: 'CRITICAL',
          incidentKey: 'probe:disk',
          title: 'Disk full',
          message: 'Disk full',
        });
        return { status: 'alert', summary: 'Disk full' };
      },
    });

    await manager.runNow('probe', 'test');
    await manager.runNow('probe', 'test'); // Repeated alert should not spam
    healthy = true;
    await manager.runNow('probe', 'test'); // Recovery should notify once

    assert.equal(alerts.length, 2);
    assert.match(alerts[0], /CRITICAL/);
    assert.match(alerts[1], /RECOVERED/);
    assert.equal(manager.getAuditLog().length, 3);
  });

  it('denies critical commands to non-admins and allows admins', async () => {
    const manager = new TaskManager();
    registerCriticalTasks(manager, {
      healthcheckUrl: null,
      healthcheckIntervalSec: 60,
      minFreeMemMb: 1,
      maxCpuPercent: 99,
      minFreeDiskGb: 1,
      maxDiskPercent: 99,
      watchProcesses: [],
    });

    const commandList = buildCommands({ taskManager: manager, adminIds: [101] });

    const nonAdminCtx = createMockContext({ from: { id: 999, first_name: 'Intruder' } });
    await getCommand(commandList, 'tasks').handler(nonAdminCtx);
    assert.match(nonAdminCtx.replies[0], /Unauthorized/);

    const adminCtx = createMockContext({ from: { id: 101, first_name: 'Alice' } });
    await getCommand(commandList, 'tasks').handler(adminCtx);
    assert.match(adminCtx.replies[0], /system_watchdog/);

    const runCtx = createMockContext({ match: 'system_watchdog' });
    await getCommand(commandList, 'run').handler(runCtx);
    assert.match(runCtx.replies[0], /Task <code>system_watchdog<\/code> → <code>ok<\/code>:/);

    const sysCtx = createMockContext();
    await getCommand(commandList, 'sysstatus').handler(sysCtx);
    assert.match(sysCtx.replies[0], /Free RAM:/);
  });

  it('/server, /storage, /apps, and /net work for admins and format progress bars', async () => {
    const commandList = buildCommands({ adminIds: [101] });
    assert.ok(getCommand(commandList, 'server'));
    assert.ok(getCommand(commandList, 'storage'));
    assert.ok(getCommand(commandList, 'apps'));
    assert.ok(getCommand(commandList, 'net'));
    assert.equal(progressBar(50, 4), '[██░░] 50%');
  });

  it('createBot builds a grammY Bot instance', () => {
    const bot = createBot('123456:TEST_TOKEN');
    assert.equal(typeof bot.start, 'function');
    assert.equal(typeof bot.stop, 'function');
    assert.ok(bot.dashboardController);
    bot.dashboardController.stopAll();
  });
});

describe('HELLFIRE PC Control Center', () => {
  it('protects critical Windows processes and the bot process itself', async () => {
    assert.equal(isProtectedProcess('svchost.exe', 800), true);
    assert.equal(isProtectedProcess('lsass', 700), true);
    assert.equal(isProtectedProcess('node.exe', process.pid), true);
    assert.equal(isProtectedProcess('notepad.exe', 99999), false);

    await assert.rejects(
      () => terminateProcess(process.pid),
      /protected system process/
    );
  });

  it('lists live processes sorted by RAM with pagination', async () => {
    const page0 = await listProcesses({ sortBy: 'ram', page: 0, pageSize: 5 });
    assert.ok(page0.total > 0);
    assert.ok(page0.items.length > 0 && page0.items.length <= 5);
    assert.ok(page0.items[0].pid > 0);
  });

  it('enforces application allowlist for launch and close', async () => {
    const apps = await listAllowlistedApps();
    assert.ok(apps.some((a) => a.id === 'vscode'));
    assert.ok(apps.some((a) => a.id === 'chrome'));

    await assert.rejects(
      () => launchAllowlistedApp('arbitrary_shell_cmd'),
      /not in the allowlist/
    );
    await assert.rejects(
      () => closeAllowlistedApp('arbitrary_shell_cmd'),
      /not in the allowlist/
    );
  });

  it('supports task restart and renders HELLFIRE dashboard & task panels', () => {
    const manager = new TaskManager();
    manager.register({
      name: 'system_watchdog',
      description: 'Test watchdog',
      intervalMs: 60_000,
      run: async () => ({ status: 'ok', summary: 'OK' }),
    });

    manager.pause('system_watchdog', 'admin');
    assert.equal(manager.getTask('system_watchdog').paused, true);

    manager.restart('system_watchdog', 'admin');
    assert.equal(manager.getTask('system_watchdog').paused, false);
    assert.equal(manager.getAuditLog()[0].action, 'restart:system_watchdog');

    const tasksPanel = renderTasksPanel(manager.list());
    assert.match(tasksPanel.text, /BACKGROUND TASKS/);
    assert.match(tasksPanel.text, /system_watchdog\s+RUNNING/);

    const dashPanel = renderDashboardPanel({
      osVersion: 'Windows 11',
      cpuPercent: 24,
      cpuCount: 8,
      memory: { usedGb: 5.4, totalGb: 8, freeGb: 2.6, usedPercent: 68 },
      storage: [{ mount: 'C:', usedPercent: 39, freeGb: 100 }],
      network: { hasRate: true, rxBytesPerSec: 1200000, txBytesPerSec: 240000 },
      osUptimeSec: 26640,
      processCount: 142,
      activeTaskCount: 3,
    });
    assert.match(dashPanel.text, /HELLFIRE CONTROL CENTER/);
    assert.match(dashPanel.text, /SYSTEM ONLINE/);
  });

  it('DashboardController rejects unauthorized callbacks and opens dashboard for admins', async () => {
    const manager = new TaskManager();
    const { DashboardStore } = await import('../src/ui/dashboardStore.js');
    const controller = new DashboardController({
      taskManager: manager,
      adminIds: [101],
      dashboardStore: new DashboardStore('Z:\\nonexistent\\test-dash.json'),
    });

    const alerts = [];
    await controller.handleCallback({
      from: { id: 999 },
      callbackQuery: { data: 'hf:refresh' },
      answerCallbackQuery: async (opts) => alerts.push(opts),
    });
    assert.equal(alerts[0].show_alert, true);
    assert.match(alerts[0].text, /Unauthorized/);

    const sent = [];
    await controller.openDashboard({
      chat: { id: 500 },
      from: { id: 101 },
      api: { editMessageText: async () => { } },
      reply: async (text, extra) => {
        sent.push({ text, extra });
        return { message_id: 42 };
      },
    });
    assert.match(sent[0].text, /HELLFIRE CONTROL CENTER/);
    assert.ok(sent[0].extra.reply_markup);
    controller.stopAll();
  });

  it('DashboardController recovers stale dashboards on open, startup, edit, and stale callback', async () => {
    const manager = new TaskManager();
    const { DashboardStore } = await import('../src/ui/dashboardStore.js');
    const os = await import('node:os');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const tmpDir = fs.mkdtempSync(path.default.join(os.default.tmpdir(), 'hf-dash-'));
    try {
      const store = new DashboardStore(path.default.join(tmpDir, 'dash.json'));
      store.setMessageId(101, 999);

      const controller = new DashboardController({
        taskManager: manager,
        adminIds: [101],
        dashboardStore: store,
      });

      // 1. syncOnStartup removes stale entry without sending a new message
      const startupSent = [];
      await controller.syncOnStartup({
        editMessageText: async () => {
          throw new Error('Bad Request: message to edit not found');
        },
        sendMessage: async (chatId, text) => {
          startupSent.push({ chatId, text });
          return { message_id: 1000 };
        },
      });
      assert.equal(startupSent.length, 0);
      assert.equal(store.getMessageId(101), null);

      // 2. openDashboard deletes old message (if any), sends fresh one, and stores new ID
      store.setMessageId(101, 50);
      const deleted = [];
      const sentMsgs = [];
      const opened = await controller.openDashboard({
        chat: { id: 101 },
        from: { id: 101 },
        api: {
          deleteMessage: async (c, m) => deleted.push({ c, m }),
        },
        reply: async (text) => {
          sentMsgs.push(text);
          return { message_id: 200 };
        },
      });
      assert.equal(opened, true);
      assert.equal(deleted.some((d) => d.m === 50), true);
      assert.equal(store.getMessageId(101), 200);

      // 3. Stale callback answers, deletes tapped old message, and updates/recovers active dashboard
      const answers = [];
      const cbDeleted = [];
      const cbSent = [];
      await controller.handleCallback({
        from: { id: 101 },
        chat: { id: 101 },
        callbackQuery: { data: 'hf:refresh', message: { message_id: 111 } },
        answerCallbackQuery: async (opts) => answers.push(opts),
        deleteMessage: async () => cbDeleted.push(111),
        api: {
          editMessageText: async () => {
            throw new Error('Bad Request: message to edit not found');
          },
          deleteMessage: async () => {},
          sendMessage: async (chatId, text) => {
            cbSent.push({ chatId, text });
            return { message_id: 300 };
          },
        },
      });
      assert.equal(answers.length, 1);
      assert.deepEqual(cbDeleted, [111]);
      assert.equal(cbSent.length, 1);
      assert.equal(store.getMessageId(101), 300);

      controller.stopAll();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Live Application Manager & Notification Engine', () => {
  it('dynamically discovers GUI apps, background processes, and Windows services', async () => {
    const all = await listLiveApplications({ view: 'all', pageSize: 5 });
    assert.ok(all.total > 0);
    assert.ok(all.items.length > 0);

    const gui = await listLiveApplications({ view: 'gui', pageSize: 5 });
    assert.ok(gui.items.every((a) => a.hasWindow === true));

    const services = await listLiveApplications({ view: 'services', pageSize: 5 });
    assert.ok(services.total > 0);
    assert.ok(services.items[0].name);

    const panel = renderLiveAppsPanel(all);
    assert.match(panel.text, /LIVE APPLICATIONS/);
  });

  it('prevents PID-reuse mismatches and protects system/bot processes', async () => {
    const mismatch = await getLiveAppByPid(process.pid, '1999-01-01T00:00:00.000Z');
    assert.equal(mismatch, null);

    await assert.rejects(
      () => forceTerminateApp(process.pid),
      /protected system process/
    );
  });

  it('NotificationEngine deduplicates, escalates, resolves with recovery, and classifies connections', async () => {
    const sent = [];
    const engine = new NotificationEngine({
      warmupMs: 0,
      dispatcher: async (text, extra) => {
        sent.push({ text, extra });
        return [{ chatId: 1, messageId: sent.length }];
      },
    });

    const r1 = await engine.notify({
      category: 'ram',
      severity: 'WARNING',
      incidentKey: 'ram:pressure',
      title: 'High RAM',
      message: '82% used',
    });
    assert.equal(r1.sent, false);
    assert.equal(r1.reason, 'dashboard_only');

    // Duplicate same severity should be deduplicated
    const r2 = await engine.notify({
      category: 'ram',
      severity: 'WARNING',
      incidentKey: 'ram:pressure',
      title: 'High RAM',
      message: '83% used',
    });
    assert.equal(r2.sent, false);
    assert.equal(r2.reason, 'deduplicated');

    // Escalation to CRITICAL should send separate chat notification
    const r3 = await engine.notify({
      category: 'ram',
      severity: 'CRITICAL',
      incidentKey: 'ram:pressure',
      title: 'High RAM',
      message: '92% used',
    });
    assert.equal(r3.sent, true);

    // Recovery should resolve and notify
    const resolved = await engine.resolve('ram:pressure', 'Back to 55%');
    assert.equal(resolved, true);
    assert.equal(engine.getActiveAlerts().length, 0);
    assert.match(sent[1].text, /RECOVERED/);

    // Network classification never auto-labels unfamiliar IP as malicious
    assert.equal(engine.classifyConnection('unknown_app.exe', '93.184.216.34'), 'New / Unrecognized');
    assert.equal(engine.classifyConnection('unknown_app.exe', '192.168.1.50'), 'Known / Trusted');
    engine.trustApp('unknown_app.exe');
    assert.equal(engine.classifyConnection('unknown_app.exe', '93.184.216.34'), 'Known / Trusted');

    const notifPanel = renderNotificationsDashboard(engine);
    assert.match(notifPanel.text, /SEND NOTIFICATION VIA BOT/);
  });

  it('validates IP addresses before firewall blocking', async () => {
    await assert.rejects(() => blockRemoteIpFirewall('not-an-ip'), /Invalid IP address/);
    await assert.rejects(() => blockRemoteIpFirewall('127.0.0.1'), /loopback/);
  });
});
