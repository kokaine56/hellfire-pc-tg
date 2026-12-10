import { InlineKeyboard } from 'grammy';
import { formatDuration, formatRate } from '../telemetry/serverMetrics.js';
import { CATEGORY_LABELS } from '../notifications/notificationEngine.js';
import { formatBytes, isProtectedDeletePath } from '../control/fileManager.js';
import {
  bold,
  clampMessage,
  code,
  escapeHtml,
  formatIST,
  italic,
  panelHeader,
  pre,
  progressBar,
  truncateList,
} from './format.js';

/**
 * Renders the main HELLFIRE CONTROL CENTER dashboard (HTML).
 */
export function renderDashboardPanel(snap, { autoRefresh = true, activeAlerts = 0 } = {}) {
  const diskLines =
    snap.storage.length > 0
      ? snap.storage.map((d) => `${d.mount} ${progressBar(d.usedPercent, 8)} (${d.freeGb} GB free)`)
      : ['No drives detected'];

  const netText = snap.network.hasRate
    ? `↓ ${formatRate(snap.network.rxBytesPerSec)}  ↑ ${formatRate(snap.network.txBytesPerSec)}`
    : 'Sampling...';

  const alertLine =
    activeAlerts > 0
      ? `🚨 Alerts: ${code(`${activeAlerts} active`)} · `
      : '🟢 Alerts: <code>0</code> · ';

  const text = clampMessage(
    [
      panelHeader('🔥', 'HELLFIRE CONTROL CENTER'),
      `🟢 ${bold('SYSTEM ONLINE')} · ${code(snap.hostname)}`,
      `🪟 ${escapeHtml(snap.osVersion)}`,
      '',
      bold('Resources'),
      `⚡ CPU: ${code(`${snap.cpuPercent}%`)} (${code(`${snap.cpuCount} cores`)})`,
      `🧠 RAM: ${code(`${snap.memory.usedGb}/${snap.memory.totalGb} GB (${snap.memory.usedPercent}%)`)} · ${code(`${snap.memory.freeGb} GB free`)}`,
      `🌐 NET: ${code(netText)}`,
      `⏱ Uptime: ${code(formatDuration(snap.osUptimeSec))}`,
      '',
      bold('Storage'),
      pre(diskLines.join('\n')),
      `${alertLine}⚙️ Procs: ${code(snap.processCount)} · 📋 Tasks: ${code(`${snap.activeTaskCount}`)}`,
    ].join('\n')
  );

  const alertsLabel = activeAlerts > 0 ? `🚨 Alerts (${activeAlerts})` : '🔔 Alerts';
  const kb = new InlineKeyboard()
    .text('🔄 Refresh', 'hf:refresh')
    .text(autoRefresh ? '⏸ Auto: ON' : '▶ Auto: OFF', 'hf:auto')
    .text(alertsLabel, 'hf:notifactive')
    .row()
    .text('⚙️ Processes', 'hf:procs:ram:0')
    .text('🖥 Applications', 'hf:live:all:ram:0')
    .text('📋 Tasks', 'hf:tasks')
    .row()
    .text('📶 Wi-Fi', 'hf:wifi')
    .text('🌐 Network', 'hf:net')
    .row()
    .text('💾 Storage', 'hf:storage')
    .text('ℹ️ Info', 'hf:sysinfo')
    .text('🧰 More', 'hf:more')
    .row()
    .text('🔔 Notify Settings', 'hf:notif')
    .text('🚀 RAM Boost', 'hf:ram')
    .text('📜 Audit Log', 'hf:audit:0');

  return { text, reply_markup: kb };
}

/**
 * Renders the RAM Boost overview panel (HTML, IST times).
 */
export function renderRamBoostPanel({ overview, note = null } = {}) {
  const mem = overview?.memory || { usedGb: 0, totalGb: 0, usedPercent: 0, freeMb: 0 };
  const lines = [
    panelHeader('🚀', 'RAM BOOST'),
    `🧠 Used: ${code(`${mem.usedGb} / ${mem.totalGb} GB`)} (${code(`${mem.usedPercent}%`)})`,
    `${progressBar(mem.usedPercent, 12)} · Free: ${code(`${Math.round(mem.freeMb)} MB`)}`,
    `🕒 ${code(overview?.refreshedAtIst || formatIST())}`,
  ];
  if (note) lines.push(`⚠️ ${escapeHtml(note)}`);

  lines.push('', bold('Top memory users'));
  for (const app of overview?.topApps || []) {
    const lock = app.isProtected ? '🔒 ' : '';
    const count = app.count > 1 ? ` ×${app.count}` : '';
    lines.push(
      `• ${lock}${bold(escapeHtml(app.displayName || app.name))}${count} — ${code(`${app.totalMb.toFixed(0)} MB`)} (${escapeHtml(app.tag)})`
    );
  }

  const kb = new InlineKeyboard()
    .text('⚡ Quick Boost', 'hf:ram_quick')
    .text('🧹 Clean Background', 'hf:ram_clean')
    .text('📋 Top Apps', 'hf:ram_top:0')
    .row();

  if (overview?.elevated) {
    kb.text('🧽 Deep Clean', 'hf:ram_deep').row();
  }

  kb.text('🔄 Refresh', 'hf:ram').text('🏠 Home', 'hf:dash');
  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the result of Quick Boost or Deep Clean.
 */
export function renderRamBoostResultPanel(res) {
  const title = res.mode === 'deep' ? 'DEEP CLEAN COMPLETE' : 'QUICK BOOST COMPLETE';
  const freedStr =
    res.freedMb >= 1024
      ? `${(res.freedMb / 1024).toFixed(2)} GB`
      : `${Math.max(0, res.freedMb)} MB`;
  const lines = [
    panelHeader(res.mode === 'deep' ? '🧽' : '⚡', title),
    res.littleToFree
      ? 'ℹ️ Little to free right now.'
      : `✅ Freed ${bold(freedStr)} · ${code(`${res.beforeFreeGb} → ${res.afterFreeGb} GB free`)}`,
  ];
  if (res.trimmedCount !== undefined) {
    lines.push(`⚙️ Processes trimmed: ${code(res.trimmedCount)}`);
  }
  lines.push(`🕒 ${code(res.timestampIst || formatIST())}`, '');
  if (res.mode === 'deep') {
    lines.push('⚠️ <i>Standby disk caches will refill; apps may feel briefly slower while reloading.</i>');
  } else {
    lines.push('ℹ️ <i>Windows may reload some of this memory as apps need it.</i>');
  }

  const kb = new InlineKeyboard()
    .text('⬅️ Back', 'hf:ram')
    .text('🔄 Refresh', 'hf:ram')
    .text('🏠 Home', 'hf:dash');
  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the paged Clean Background suggestions panel (6 per page).
 */
export function renderCleanBgPanel({
  items = [],
  selectedKeys = new Set(),
  page = 0,
  totalPages = 1,
  keepCount = 0,
  note = null,
} = {}) {
  const lines = [
    panelHeader('🧹', 'CLEAN BACKGROUND'),
    `Safe non-window processes >100 MB (Page ${code(`${page + 1}/${totalPages}`)})`,
  ];
  if (note) lines.push(`💬 ${escapeHtml(note)}`);

  const kb = new InlineKeyboard();
  if (items.length === 0) {
    lines.push('', '✅ No heavy background processes suggested right now.');
  } else {
    lines.push('');
    for (let i = 0; i < items.length; i++) {
      const p = items[i];
      const key = `${p.pid}:${p.startTime || ''}`;
      const checked = selectedKeys.has(key);
      lines.push(
        `${checked ? '☑' : '☐'} ${bold(escapeHtml(p.displayName || p.name))} — ${code(`${p.memoryMb.toFixed(0)} MB`)} (PID ${code(p.pid)})`
      );
      kb.text(`${checked ? '☑' : '☐'} ${p.name.slice(0, 14)}`, `hf:ram_tog:${i}`)
        .text('🛡 Keep', `hf:ram_keep:${i}`)
        .row();
    }
  }

  const nav = [];
  if (page > 0) nav.push({ text: '◀️ Prev', data: `hf:ram_page:${page - 1}` });
  if (page + 1 < totalPages) nav.push({ text: 'Next ▶️', data: `hf:ram_page:${page + 1}` });
  if (nav.length > 0) {
    for (const b of nav) kb.text(b.text, b.data);
    kb.row();
  }

  if (items.length > 0) {
    kb.text('☑️ Select all', 'hf:ram_all')
      .text(`🗑 Close (${selectedKeys.size})`, 'hf:ram_closeask')
      .row();
  }
  kb.text(`🛡 Keep List (${keepCount})`, 'hf:ram_keeplist')
    .text('⬅️ Back', 'hf:ram')
    .text('🏠 Home', 'hf:dash');

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders confirmation before closing selected background processes.
 */
export function renderCleanConfirmPanel({ selected = [] } = {}) {
  const totalMb = selected.reduce((s, p) => s + (p.memoryMb || 0), 0);
  const lines = [
    panelHeader('⚠️', 'CONFIRM CLOSE SELECTED'),
    `Close ${code(selected.length)} background process(es) totaling ${code(`${totalMb.toFixed(0)} MB`)}?`,
    '',
    ...selected.slice(0, 8).map((p) => `• ${escapeHtml(p.displayName || p.name)} (${code(`${p.memoryMb.toFixed(0)} MB`)})`),
  ];

  const kb = new InlineKeyboard()
    .text('✅ Confirm Close', 'hf:ram_closego')
    .text('❌ Cancel', 'hf:ram_clean');
  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the result after closing background processes.
 */
export function renderCleanResultPanel(res) {
  const lines = [
    panelHeader('🧹', 'CLEAN BACKGROUND COMPLETE'),
    `✅ Closed: ${code(res.closed)} · ❌ Failed: ${code(res.failed)}`,
    `💾 Freed: ${code(`${res.freedMb} MB`)} · ${code(`${res.beforeFreeGb} → ${res.afterFreeGb} GB free`)}`,
    `🕒 ${code(res.timestampIst || formatIST())}`,
  ];
  const kb = new InlineKeyboard()
    .text('⬅️ Back', 'hf:ram')
    .text('🏠 Home', 'hf:dash');
  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the persistent "Never close" Keep list.
 */
export function renderKeepListPanel({ keepList = [] } = {}) {
  const lines = [
    panelHeader('🛡', 'NEVER CLOSE LIST'),
    keepList.length === 0
      ? 'No processes in your Keep list yet.'
      : `Protected from Clean Background (${code(keepList.length)}):`,
  ];
  const kb = new InlineKeyboard();
  for (let i = 0; i < keepList.length; i++) {
    lines.push(`• ${code(keepList[i])}`);
    kb.text(`🗑 Remove ${keepList[i].slice(0, 16)}`, `hf:ram_keepdel:${i}`).row();
  }
  kb.text('⬅️ Back', 'hf:ram_clean').text('🏠 Home', 'hf:dash');
  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders GUI apps with a visible window and individual [Close] buttons.
 */
export function renderTopAppsPanel({ apps = [], page = 0, totalPages = 1 } = {}) {
  const lines = [
    panelHeader('📋', 'TOP GUI APPS'),
    `Apps with visible windows (Page ${code(`${page + 1}/${totalPages}`)})`,
    '',
  ];
  const kb = new InlineKeyboard();
  if (apps.length === 0) {
    lines.push('No GUI applications found.');
  } else {
    for (let i = 0; i < apps.length; i++) {
      const a = apps[i];
      lines.push(`• ${bold(escapeHtml(a.displayName || a.name))} — ${code(`${a.memoryMb.toFixed(0)} MB`)}`);
      kb.text(`❌ Close ${a.name.slice(0, 18)}`, `hf:ram_topask:${i}`).row();
    }
  }
  const nav = [];
  if (page > 0) nav.push({ text: '◀️ Prev', data: `hf:ram_top:${page - 1}` });
  if (page + 1 < totalPages) nav.push({ text: 'Next ▶️', data: `hf:ram_top:${page + 1}` });
  if (nav.length > 0) {
    for (const b of nav) kb.text(b.text, b.data);
    kb.row();
  }
  kb.text('⬅️ Back', 'hf:ram').text('🏠 Home', 'hf:dash');
  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders confirmation before closing a GUI app (warns about unsaved work).
 */
export function renderTopAppCloseConfirmPanel({ app, idx }) {
  const lines = [
    panelHeader('⚠️', 'CLOSE APPLICATION?'),
    `App: ${bold(escapeHtml(app.displayName || app.name))} (${code(`${app.memoryMb.toFixed(0)} MB`)})`,
    `⚠️ <i>Any unsaved work in this application may be lost.</i>`,
  ];
  const kb = new InlineKeyboard()
    .text('✅ Confirm Close', `hf:ram_topgo:${idx}`)
    .text('❌ Cancel', 'hf:ram_top:0');
  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the Process Manager panel (HTML).
 */
export function renderProcessesPanel(data) {
  const { items, page, totalPages, total, sortBy, query } = data;
  const subtitle = query
    ? `Filter: ${code(query)} (${code(total)} found)`
    : `Total: ${code(total)} · Sort: ${code(sortBy.toUpperCase())} · Page ${code(`${page + 1}/${totalPages}`)}`;

  const rows = items.map((p, idx) => {
    const lock = p.protected ? '🔒' : ' ';
    return `${String(idx + 1).padStart(2, ' ')}.${lock} ${p.name.slice(0, 18).padEnd(18, ' ')} PID ${String(p.pid).padEnd(6, ' ')} ${String(p.memoryMb).padStart(4, ' ')}MB ${p.cpuPercent}%`;
  });

  const text = clampMessage(
    [
      panelHeader('⚙️', 'PROCESS MANAGER'),
      subtitle,
      '',
      rows.length ? pre(rows.join('\n')) : italic('No matching processes found.'),
      italic('Select a process below to inspect or terminate.'),
    ].join('\n')
  );

  const kb = new InlineKeyboard()
    .text(sortBy === 'cpu' ? '• Top CPU' : 'Top CPU', 'hf:procs:cpu:0')
    .text(sortBy === 'ram' ? '• Top RAM' : 'Top RAM', 'hf:procs:ram:0')
    .text('🔍 Search', 'hf:procsearch');

  if (query) {
    kb.row().text('✖ Clear Search', `hf:procs:${sortBy}:0`);
  }

  if (items.length > 0) {
    kb.row();
    items.forEach((p, idx) => {
      kb.text(`${idx + 1}. ${p.name.slice(0, 12)}`, `hf:proc:${p.pid}`);
      if (idx % 2 === 1 && idx < items.length - 1) kb.row();
    });
  }

  if (totalPages > 1) {
    kb.row();
    if (page > 0) kb.text('◀ Prev', `hf:procs:${sortBy}:${page - 1}`);
    if (page < totalPages - 1) kb.text('Next ▶', `hf:procs:${sortBy}:${page + 1}`);
  }

  kb.row()
    .text('🔄 Refresh', `hf:procs:${sortBy}:${page}`)
    .text('🏠 Home', 'hf:dash');

  return { text, reply_markup: kb };
}

/**
 * Renders details for a single selected process (HTML).
 */
export function renderProcessDetailPanel(proc, { confirmKill = false } = {}) {
  const lines = [
    panelHeader('🔍', 'PROCESS DETAILS'),
    `📦 Name: ${code(proc.name)}`,
    `🆔 PID: ${code(proc.pid)}`,
    `⚡ CPU: ${code(`${proc.cpuPercent}%`)} (${code(`${proc.cpuSec.toFixed(1)}s total`)})`,
    `🧠 RAM: ${code(`${proc.memoryMb} MB`)}`,
    `🛡 Protected: ${code(proc.protected ? 'Yes (critical system process)' : 'No')}`,
  ];
  if (confirmKill) {
    lines.push('', `⚠️ ${bold('Confirm termination?')} Unsaved work will be lost.`);
  }

  const kb = new InlineKeyboard();
  if (!proc.protected) {
    if (confirmKill) {
      kb.text('✅ Confirm Terminate', `hf:killconfirm:${proc.pid}`)
        .text('❌ Cancel', `hf:proc:${proc.pid}`)
        .row();
    } else {
      kb.text('🛑 Terminate Process', `hf:killask:${proc.pid}`).row();
    }
  }
  kb.text('⬅ Back', 'hf:procs:ram:0')
    .text('🔄 Refresh', `hf:proc:${proc.pid}`)
    .text('🏠 Home', 'hf:dash');

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the Allowlist Application Launcher panel (HTML).
 */
export function renderAppsPanel(apps, { runningOnly = false } = {}) {
  const visible = runningOnly ? apps.filter((a) => a.running) : apps;
  const rows = visible.map((a) => {
    const icon = a.running ? '●' : '○';
    const state = a.running
      ? `Running (${a.instances}x, ${a.memoryMb} MB)`
      : a.installed
        ? 'Stopped'
        : 'Not Installed';
    return `${icon} ${a.name.padEnd(18, ' ')} ${state}`;
  });

  const text = clampMessage(
    [
      panelHeader('🚀', runningOnly ? 'RUNNING ALLOWLIST APPS' : 'ALLOWLIST LAUNCHER'),
      rows.length ? pre(rows.join('\n')) : italic('No allowlisted applications running.'),
    ].join('\n')
  );

  const kb = new InlineKeyboard();
  visible.forEach((a, idx) => {
    kb.text(`${a.running ? '●' : '○'} ${a.name}`, `hf:app:${a.id}`);
    if (idx % 2 === 1 && idx < visible.length - 1) kb.row();
  });

  kb.row()
    .text(runningOnly ? '📋 All Allowlisted' : '🟢 Running Only', runningOnly ? 'hf:apps' : 'hf:apps:run')
    .row()
    .text('⬅ Back', 'hf:live:all:ram:0')
    .text('🔄 Refresh', runningOnly ? 'hf:apps:run' : 'hf:apps')
    .text('🏠 Home', 'hf:dash');

  return { text, reply_markup: kb };
}

/**
 * Renders the control panel for a single allowlisted application (HTML).
 */
export function renderAppDetailPanel(app, { confirmClose = false } = {}) {
  const lines = [
    panelHeader('🚀', `APPLICATION: ${app.name}`),
    `📄 Process: ${code(app.processName)}`,
    `💿 Installed: ${code(app.installed ? 'Yes' : 'No')}`,
    `📊 Status: ${code(app.running ? `Running (${app.instances}x, ${app.memoryMb} MB)` : 'Stopped')}`,
  ];
  if (confirmClose) {
    lines.push('', `⚠️ ${bold('Confirm closing this app?')} Unsaved work may be lost.`);
  }

  const kb = new InlineKeyboard();
  if (confirmClose) {
    kb.text('✅ Confirm Close', `hf:closeconfirm:${app.id}`)
      .text('❌ Cancel', `hf:app:${app.id}`)
      .row();
  } else {
    if (!app.running && app.installed) kb.text('▶ Launch', `hf:launch:${app.id}`);
    if (app.running) kb.text('🛑 Close App', `hf:closeask:${app.id}`);
    if (kb.inline_keyboard[0]?.length) kb.row();
  }

  kb.text('⬅ Back', 'hf:apps')
    .text('🔄 Refresh', `hf:app:${app.id}`)
    .text('🏠 Home', 'hf:dash');

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the Background Task Controller list (HTML).
 */
export function renderTasksPanel(tasks) {
  const rows = tasks.map((t) => {
    const state = t.paused ? 'PAUSED' : t.lastStatus === 'error' ? 'ERROR' : 'RUNNING';
    const icon = t.paused ? '○' : t.lastStatus === 'error' ? '⚠' : '●';
    return `${icon} ${t.name.padEnd(18, ' ')} ${state.padEnd(8, ' ')} (${t.intervalSec}s)`;
  });

  const text = clampMessage(
    [
      panelHeader('📋', 'BACKGROUND TASKS'),
      rows.length ? pre(rows.join('\n')) : italic('No tasks registered.'),
      italic('Select a task to start, stop, restart, or inspect.'),
    ].join('\n')
  );

  const kb = new InlineKeyboard();
  tasks.forEach((t, idx) => {
    const icon = t.paused ? '○' : t.lastStatus === 'error' ? '⚠' : '●';
    kb.text(`${icon} ${t.name}`, `hf:task:${t.name}`);
    if (idx % 2 === 1 && idx < tasks.length - 1) kb.row();
  });

  kb.row().text('🔄 Refresh', 'hf:tasks').text('🏠 Home', 'hf:dash');
  return { text, reply_markup: kb };
}

/**
 * Renders the individual control panel for a background task (HTML).
 */
export function renderTaskDetailPanel(task) {
  const state = task.paused
    ? 'PAUSED'
    : task.isRunning
      ? 'EXECUTING'
      : task.lastStatus === 'error'
        ? 'ERROR'
        : 'RUNNING';
  const lastRun = task.lastRunAt ? formatIST(task.lastRunAt, { seconds: true }) : 'never';
  const nextRun = task.nextRunAt ? formatIST(task.nextRunAt, { seconds: true }) : 'stopped';

  const text = clampMessage(
    [
      panelHeader('📋', `TASK: ${task.name}`),
      `📊 State: ${code(state)}`,
      `📝 Info: ${escapeHtml(task.description)}`,
      `⏱ Interval: ${code(`${task.intervalSec}s`)} · Runs: ${code(task.runCount)}`,
      `🕒 Last Run: ${code(lastRun)} (${code(task.lastStatus)})`,
      `⏭ Next Run: ${code(nextRun)}`,
      `💬 Summary: ${escapeHtml(task.lastSummary)}`,
    ].join('\n')
  );

  const kb = new InlineKeyboard()
    .text('▶ Start', `hf:taskact:start:${task.name}`)
    .text('⏹ Stop', `hf:taskact:stop:${task.name}`)
    .row()
    .text('🔄 Restart', `hf:taskact:restart:${task.name}`)
    .text('⚡ Run Now', `hf:taskact:run:${task.name}`)
    .row()
    .text('⬅ Back', 'hf:tasks')
    .text('🔄 Refresh', `hf:task:${task.name}`)
    .text('🏠 Home', 'hf:dash');

  return { text, reply_markup: kb };
}

/**
 * Renders the Network Monitor panel (HTML).
 */
export function renderNetworkPanel(adapters) {
  const lines = adapters.map((a) => {
    const icon = a.status === 'Up' ? '🟢' : '⚪';
    const rate =
      a.rxBytesPerSec !== null
        ? `↓ ${formatRate(a.rxBytesPerSec)}  ↑ ${formatRate(a.txBytesPerSec)}`
        : 'Sampling...';
    return `${icon} ${bold(a.name)} [${code(a.status)}]\n   Speed: ${code(rate)} · Total: ${code(`${a.rxMb}↓ / ${a.txMb}↑ MB`)}`;
  });

  const text = clampMessage(
    [
      panelHeader('🌐', 'NETWORK MONITOR'),
      ...(lines.length ? truncateList(lines, 10) : [italic('No adapters detected.')]),
    ].join('\n')
  );

  const kb = new InlineKeyboard()
    .text('🔄 Refresh', 'hf:net')
    .text('🏠 Home', 'hf:dash');
  return { text, reply_markup: kb };
}

/**
 * Renders the Storage Monitor panel (HTML).
 */
export function renderStoragePanel(drives) {
  const lines = drives.map(
    (d) =>
      `💾 ${bold(`${d.mount} (${d.label})`)}\n   ${code(progressBar(d.usedPercent))} · Free ${code(`${d.freeGb}/${d.totalGb} GB`)}`
  );

  const text = clampMessage(
    [
      panelHeader('💾', 'STORAGE MONITOR'),
      ...(lines.length ? lines : [italic('No drives detected.')]),
    ].join('\n')
  );

  const kb = new InlineKeyboard()
    .text('🔄 Refresh', 'hf:storage')
    .text('🏠 Home', 'hf:dash');
  return { text, reply_markup: kb };
}

/**
 * Renders the System Information panel (HTML).
 */
export function renderSystemInfoPanel(snap) {
  const text = clampMessage(
    [
      panelHeader('ℹ️', 'SYSTEM INFORMATION'),
      `🖥 Hostname: ${code(snap.hostname)}`,
      `🪟 OS: ${escapeHtml(snap.osVersion)}`,
      `📦 Node.js: ${code(snap.nodeVersion)}`,
      `⚡ CPUs: ${code(`${snap.cpuCount} cores`)} (${code(`${snap.cpuPercent}% used`)})`,
      `🧠 RAM: ${code(`${snap.memory.totalGb} GB`)} (${code(`${snap.memory.freeGb} GB free`)})`,
      `🤖 Bot RSS: ${code(`${snap.memory.processRssMb} MB`)}`,
      `⏱ OS Uptime: ${code(formatDuration(snap.osUptimeSec))}`,
      `🕒 Bot Uptime: ${code(formatDuration(snap.botUptimeSec))}`,
    ].join('\n')
  );

  const kb = new InlineKeyboard()
    .text('🔄 Refresh', 'hf:sysinfo')
    .text('🏠 Home', 'hf:dash');
  return { text, reply_markup: kb };
}

/**
 * Renders the paginated Audit Log panel (HTML).
 */
export function renderAuditPanel(entries, { page = 0, pageSize = 8 } = {}) {
  const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = entries.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const lines = slice.map(
    (e) =>
      `• ${code(formatIST(e.timestamp, { seconds: true }))} ${bold(e.action)} (${escapeHtml(e.actor)})\n  ${escapeHtml(e.detail)}`
  );

  const text = clampMessage(
    [
      panelHeader('📜', `AUDIT LOG (${safePage + 1}/${totalPages})`),
      ...(lines.length ? lines : [italic('No audit events recorded yet.')]),
    ].join('\n')
  );

  const kb = new InlineKeyboard();
  if (totalPages > 1) {
    if (safePage > 0) kb.text('◀ Prev', `hf:audit:${safePage - 1}`);
    if (safePage < totalPages - 1) kb.text('Next ▶', `hf:audit:${safePage + 1}`);
    kb.row();
  }
  kb.text('🔄 Refresh', `hf:audit:${safePage}`).text('🏠 Home', 'hf:dash');
  return { text, reply_markup: kb };
}

/**
 * Renders the dynamic LIVE APPLICATIONS panel (HTML).
 */
export function renderLiveAppsPanel(data) {
  const { view, sortBy, query, refreshedAt, total, page, totalPages, items } = data;
  const viewLabels = {
    all: 'All Applications',
    gui: 'GUI Applications',
    background: 'Background Processes',
    services: 'Windows Services',
  };
  const updated = refreshedAt instanceof Date ? formatIST(refreshedAt, { seconds: true }) : 'now';

  const rows =
    view === 'services'
      ? items.map((s, i) => {
          const icon = s.status === 'Running' ? '●' : '○';
          return `${i + 1}. ${icon} ${s.displayName.slice(0, 24).padEnd(24, ' ')} [${s.status}]`;
        })
      : items.map((a, i) => {
          const icon = a.hasWindow ? 'D' : 'B';
          const lock = a.protected ? '*' : ' ';
          return `${i + 1}. [${icon}${lock}] ${a.displayName.slice(0, 18).padEnd(18, ' ')} ${String(a.memoryMb).padStart(4, ' ')}MB ${a.cpuPercent}%`;
        });

  const filterLine = query ? ` · Filter: ${code(query)}` : '';
  const text = clampMessage(
    [
      panelHeader('🖥', `LIVE APPLICATIONS — ${viewLabels[view]}`),
      `Total: ${code(total)} · Page ${code(`${page + 1}/${totalPages}`)} · ${code(updated)}${filterLine}`,
      '',
      rows.length ? pre(rows.join('\n')) : italic('No matching entries found.'),
    ].join('\n')
  );

  const kb = new InlineKeyboard()
    .text(view === 'all' ? '• All Apps' : 'All Apps', `hf:live:all:${sortBy}:0`)
    .text(view === 'gui' ? '• GUI Apps' : 'GUI Apps', `hf:live:gui:${sortBy}:0`)
    .row()
    .text(view === 'background' ? '• Background' : 'Background', `hf:live:background:${sortBy}:0`)
    .text(view === 'services' ? '• Services' : 'Services', `hf:live:services:${sortBy}:0`)
    .row()
    .text('🔍 Search', 'hf:livesearch')
    .text(sortBy === 'ram' ? '• Top RAM' : 'Top RAM', `hf:live:${view}:ram:0`)
    .text(sortBy === 'cpu' ? '• Top CPU' : 'Top CPU', `hf:live:${view}:cpu:0`);

  if (query) {
    kb.row().text('✖ Clear Search', `hf:live:${view}:${sortBy}:0`);
  }

  if (view !== 'services' && items.length > 0) {
    kb.row();
    items.forEach((a, idx) => {
      kb.text(`${idx + 1}. ${a.name.slice(0, 12)}`, `hf:liveapp:${a.pid}`);
      if (idx % 2 === 1 && idx < items.length - 1) kb.row();
    });
  }

  if (totalPages > 1) {
    kb.row();
    if (page > 0) kb.text('◀ Prev', `hf:live:${view}:${sortBy}:${page - 1}`);
    if (page < totalPages - 1) kb.text('Next ▶', `hf:live:${view}:${sortBy}:${page + 1}`);
  }

  kb.row()
    .text('🚀 Launcher', 'hf:apps')
    .text('🔄 Refresh', `hf:live:${view}:${sortBy}:${page}`)
    .text('🏠 Home', 'hf:dash');

  return { text, reply_markup: kb };
}

/**
 * Renders the individual Live Application control panel (HTML).
 */
export function renderLiveAppDetailPanel(app, { confirmForce = false, extraSection = null } = {}) {
  const lines = [
    panelHeader('🖥', `APP: ${app.displayName}`),
    `📦 Executable: ${code(app.exeName)}`,
    `🆔 PID: ${code(app.pid)} · Status: ${code(app.status)}`,
    `🧠 RAM: ${code(`${app.memoryMb} MB`)} · ⚡ CPU: ${code(`${app.cpuPercent}%`)}`,
    `🕒 Started: ${code(app.startTime ? formatIST(app.startTime, { seconds: true }) : 'N/A')}`,
    `🪟 Window: ${escapeHtml(app.windowTitle || 'None (background)')}`,
    `📂 Path: ${code(app.path ?? 'Restricted')}`,
    `🌐 TCP Connections: ${code(app.netConnections)}`,
    `🛡 Protected: ${code(app.protected ? 'Yes' : 'No')}`,
  ];

  if (extraSection) lines.push('', extraSection);
  if (confirmForce) lines.push('', `⚠️ ${bold('Confirm FORCE TERMINATION?')} Unsaved work will be lost.`);

  const kb = new InlineKeyboard();
  if (confirmForce && !app.protected) {
    kb.text('✅ Confirm Force Kill', `hf:livekill:${app.pid}`)
      .text('❌ Cancel', `hf:liveapp:${app.pid}`)
      .row();
  } else {
    kb.text('🌐 Connections', `hf:liveconns:${app.pid}`);
    if (!app.protected) {
      if (app.hasWindow) kb.text('🟡 Graceful Close', `hf:livegrace:${app.pid}`);
      kb.text('🛑 Force Kill', `hf:livekillask:${app.pid}`);
    }
    kb.row();
  }

  kb.text('⬅ Back', 'hf:live:all:ram:0')
    .text('🔄 Refresh', `hf:liveapp:${app.pid}`)
    .text('🏠 Home', 'hf:dash');

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the SEND NOTIFICATION VIA BOT central dashboard (HTML).
 */
export function renderNotificationsDashboard(engine) {
  const activeCount = engine.getActiveAlerts().length;
  const text = clampMessage(
    [
      panelHeader('🔔', 'SEND NOTIFICATION VIA BOT'),
      `📡 System Monitoring: ${code(engine.globalEnabled ? 'ENABLED' : 'DISABLED')}`,
      `🚨 Active Alerts: ${code(activeCount)}`,
      `📜 History Events: ${code(engine.getHistory(100).length)}`,
    ].join('\n')
  );

  const kb = new InlineKeyboard()
    .text('RAM Monitoring', 'hf:notifcat:ram')
    .text('CPU Monitoring', 'hf:notifcat:cpu')
    .row()
    .text('App Crashes', 'hf:notifcat:crashes')
    .text('Network Security', 'hf:notifcat:network')
    .row()
    .text('Disk Monitoring', 'hf:notifcat:disk')
    .text('Unexpected Apps', 'hf:notifcat:unexpected')
    .row()
    .text('Watchdog Health', 'hf:notifcat:watchdog')
    .text('History', 'hf:notifhist:0')
    .row()
    .text(`Active Alerts (${activeCount})`, 'hf:notifactive')
    .text('Thresholds', 'hf:notifthresh')
    .row()
    .text(engine.globalEnabled ? '🔴 Disable Global' : '🟢 Enable Global', 'hf:notifglobal')
    .text('♻️ Reset Settings', 'hf:resetask')
    .text('🏠 Home', 'hf:dash');

  return { text, reply_markup: kb };
}

/**
 * Renders the configuration screen for a single notification category (HTML).
 */
export function renderNotificationCategoryPanel(engine, category) {
  const cfg = engine.categories[category];
  const label = CATEGORY_LABELS[category] ?? category;
  const extras = [];
  if (category === 'ram') {
    extras.push(`🎯 Thresholds: Warn ${code(`${cfg.warnPct}%`)} / Crit ${code(`${cfg.critPct}%`)} / Emerg ${code(`${cfg.emergPct}%`)}`);
  } else if (category === 'cpu') {
    extras.push(`🎯 Threshold: ${code(`>= ${cfg.thresholdPct}%`)} for ${code(`${cfg.sustainedSec}s`)}`);
  } else if (category === 'disk') {
    extras.push(`🎯 Thresholds: Warn <${code(`${cfg.warnFreePct}%`)} / Crit <${code(`${cfg.critFreePct}%`)} free`);
  }

  const text = clampMessage(
    [
      panelHeader('🔔', label),
      `📊 Status: ${code(cfg.enabled ? 'ENABLED' : 'DISABLED')}`,
      `⚡ Min Severity: ${code(cfg.minSeverity)}`,
      `⏱ Cooldown: ${code(`${cfg.cooldownSec}s`)}`,
      ...extras,
    ].join('\n')
  );

  const kb = new InlineKeyboard()
    .text(cfg.enabled ? 'Disable' : 'Enable', `hf:notiftog:${category}`)
    .text(`Severity: ${cfg.minSeverity}`, `hf:notifsev:${category}`)
    .row()
    .text('30s', `hf:notifcd:${category}:30`)
    .text('120s', `hf:notifcd:${category}:120`)
    .text('300s', `hf:notifcd:${category}:300`)
    .row();

  if (category === 'ram' || category === 'cpu' || category === 'disk') {
    kb.text('Threshold -5%', `hf:notifadj:${category}:-5`)
      .text('Threshold +5%', `hf:notifadj:${category}:5`)
      .row();
  }

  kb.text('⬅ Back', 'hf:notif').text('🏠 Home', 'hf:dash');
  return { text, reply_markup: kb };
}

/**
 * Renders active unresolved alerts or notification history (HTML).
 */
export function renderNotificationAlertsPanel(alerts, { isHistory = false, page = 0 } = {}) {
  const pageSize = 6;
  const totalPages = Math.max(1, Math.ceil(alerts.length / pageSize));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = alerts.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const lines = slice.map(
    (a) =>
      `• [${code(a.severity)}] ${bold(a.title)} (${code(formatIST(a.createdAt, { seconds: true }))})\n  ${escapeHtml(a.message.split('\n')[0])}`
  );

  const title = isHistory
    ? `NOTIFICATION HISTORY (${safePage + 1}/${totalPages})`
    : `ACTIVE ALERTS (${alerts.length})`;

  const text = clampMessage(
    [panelHeader('🔔', title), ...(lines.length ? lines : [italic('None.')])].join('\n')
  );

  const kb = new InlineKeyboard();
  if (!isHistory && slice.length > 0) {
    slice.forEach((a, idx) => {
      kb.text(`🔍 #${idx + 1}`, `hf:alertview:${a.id}`);
      if (idx % 3 === 2 && idx < slice.length - 1) kb.row();
    });
    kb.row();
  }

  if (isHistory && totalPages > 1) {
    if (safePage > 0) kb.text('◀ Prev', `hf:notifhist:${safePage - 1}`);
    if (safePage < totalPages - 1) kb.text('Next ▶', `hf:notifhist:${safePage + 1}`);
    kb.row();
  }

  kb.text('⬅ Back', 'hf:notif')
    .text('🔄 Refresh', isHistory ? `hf:notifhist:${safePage}` : 'hf:notifactive')
    .text('🏠 Home', 'hf:dash');
  return { text, reply_markup: kb };
}

/**
 * Renders a single alert detail view inside the dashboard message (HTML).
 */
export function renderAlertDetailPanel(engine, alert) {
  const baseHtml = engine.formatAlertHtml(alert);
  const extraLines = [`📊 Occurrences: ${code(alert.occurrences)}`];
  if (alert.meta?.observedIps?.length > 1) {
    extraLines.push(
      `🌐 Destinations: ${alert.meta.observedIps.slice(0, 5).map((ip) => code(ip)).join(', ')}`
    );
  }
  const text = clampMessage(`${baseHtml}\n\n${extraLines.join('\n')}`);
  const kb = engine.buildAlertKeyboard(alert);
  kb.row().text('⬅ Back', 'hf:notifactive').text('🏠 Home', 'hf:dash');
  return { text, reply_markup: kb };
}

/**
 * Renders summary of all notification thresholds (HTML).
 */
export function renderThresholdSettingsPanel(engine) {
  const c = engine.categories;
  const text = clampMessage(
    [
      panelHeader('🎯', 'THRESHOLD SETTINGS'),
      `🧠 RAM: Warn ${code(`${c.ram.warnPct}%`)} | Crit ${code(`${c.ram.critPct}%`)} | Emerg ${code(`${c.ram.emergPct}%`)}`,
      `⚡ CPU: ${code(`>= ${c.cpu.thresholdPct}%`)} for ${code(`${c.cpu.sustainedSec}s`)}`,
      `💾 Disk: Warn <${code(`${c.disk.warnFreePct}%`)} | Crit <${code(`${c.disk.critFreePct}%`)} free`,
      `🛡 Trusted Apps: ${code(engine.trustedApps.size)} | Trusted IPs: ${code(engine.trustedDestinations.size)}`,
    ].join('\n')
  );

  const kb = new InlineKeyboard()
    .text('RAM', 'hf:notifcat:ram')
    .text('CPU', 'hf:notifcat:cpu')
    .text('Disk', 'hf:notifcat:disk')
    .row()
    .text('⬅ Back', 'hf:notif')
    .text('🏠 Home', 'hf:dash');

  return { text, reply_markup: kb };
}

/**
 * Renders confirmation screen before resetting persisted settings to defaults.
 */
export function renderResetConfirmPanel({ done = false } = {}) {
  const kb = new InlineKeyboard();
  if (done) {
    kb.text('🏠 Home', 'hf:dash');
    return {
      text: clampMessage(
        [panelHeader('♻️', 'SETTINGS RESET'), '✅ All settings restored to defaults.'].join('\n')
      ),
      reply_markup: kb,
    };
  }
  kb.text('✅ Confirm Reset', 'hf:resetconfirm')
    .text('❌ Cancel', 'hf:notif')
    .row()
    .text('🏠 Home', 'hf:dash');

  return {
    text: clampMessage(
      [
        panelHeader('♻️', 'RESET SETTINGS'),
        `⚠️ ${bold('Restore all Notification and Wi-Fi Auto-Login settings to defaults?')}`,
        italic('Credentials in .env are never touched.'),
      ].join('\n')
    ),
    reply_markup: kb,
  };
}

/**
 * Renders the Wi-Fi Auto-Login status and control panel (HTML).
 */
export function renderWifiPanel(status) {
  let stateBadge = '🔴 Offline';
  if (status.displayState === 'online' || status.state === 'logged_in' || status.state === 'online') {
    stateBadge = '🟢 Online';
  } else if (status.displayState === 'logging_in' || status.loggingIn) {
    stateBadge = '🟡 Logging in…';
  } else if (status.nextRetryInSec > 0) {
    stateBadge = `🔴 Offline · retry in ${status.nextRetryInSec}s`;
  }

  const lastLogin = status.lastLoginAt
    ? `${formatIST(status.lastLoginAt, { seconds: true })} IST`
    : 'Never';

  const lines = [
    `📶 <b>Wi-Fi</b> · ${stateBadge}`,
    '──────────',
    `Last login: ${code(lastLogin)}`,
  ];

  if (status.ssid) {
    lines.push(`Network: ${code(status.ssid)}`);
  }
  const reason = status.lastReason || status.lastError;
  if (reason) {
    lines.push(`Reason: <i>${escapeHtml(reason)}</i>`);
  }
  if (!status.credentialsConfigured && !status.usernameSet) {
    lines.push('⚠️ Set Wi-Fi username &amp; password in Settings.');
  }

  const kb = new InlineKeyboard()
    .text('🔐 Login now', 'hf:wifilogin')
    .text(`🔄 Auto-login: ${status.autoLogin ? 'ON' : 'OFF'}`, 'hf:wifiauto')
    .row()
    .text('🔄 Refresh', 'hf:wifi')
    .text('🏠 Home', 'hf:dash');

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the "More" tools panel (HTML).
 */
export function renderMorePanel({ pendingPower = null, note = null, mediaSessionCount = 0 } = {}) {
  const lines = [
    panelHeader('🧰', 'MORE CONTROLS'),
    'Quick PC capture, lock, power, volume, and file manager.',
  ];
  if (pendingPower) lines.push(`⏳ Pending: ${code(`${pendingPower} in 30s`)}`);
  if (note) lines.push(`💬 ${escapeHtml(note)}`);

  const mediaLabel =
    mediaSessionCount > 0 ? `🎬 Media Server (${mediaSessionCount} running)` : '🎬 Media Server';

  const kb = new InlineKeyboard()
    .text('📸 Screenshot', 'hf:shot')
    .text('📷 Camera', 'hf:cam')
    .row()
    .text('🔒 Lock PC', 'hf:lock')
    .text('⚡ Power', 'hf:power')
    .row()
    .text('🔊 Volume', 'hf:vol')
    .text('📁 Files', 'hf:files:root')
    .row()
    .text(mediaLabel, 'hf:media')
    .text('📥 Downloads', 'hf:downloads')
    .row()
    .text('🩺 Diagnose', 'hf:dlm_diag')
    .text('🔄 Refresh', 'hf:more')
    .row()
    .text('🏠 Home', 'hf:dash');

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the Downloads & Library Manager panel (HTML, IST times).
 */
function cleanDisplayTitle(rawName) {
  let s = String(rawName || '').replace(/\.(mkv|mp4|avi|mov|webm|m4v|ts|flv|wmv|mp3|m4a|flac|aac|ogg)$/i, '');
  s = s.replace(/[._]+/g, ' ');
  s = s.replace(/\b(2160p|1080p|720p|480p|x264|x265|h264|h265|hevc|web-dl|webrip|bluray|brrip|hdrip|dvdrip|aac|ddp5|atmos|10bit|hdr|yify|rarbg|moviesmod|vegamovies|mkvcinemas|katmoviehd|filmyzilla|hdhub4u)\b.*/i, '');
  s = s.replace(/(?:\s+(?:org|com|net|in|to|cc|me|info|biz|xyz|club|site|online|live|stream|lol|ws))+$/gi, '');
  return s.replace(/\s+/g, ' ').trim() || String(rawName || 'Media');
}

function formatTimeOnlyIST(dateInput) {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })
      .format(new Date(dateInput))
      .toUpperCase();
  } catch {
    return formatIST(dateInput);
  }
}

export function renderDownloadsPanel({
  overview,
  library,
  relDir = '',
  selectedJobIdx = 0,
  note = null,
  assignRef,
} = {}) {
  const freeStr = overview?.freeBytes != null ? formatBytes(overview.freeBytes) : 'N/A';
  const lines = [
    panelHeader('📥', 'DOWNLOADS & LIBRARY'),
    `Active: ${code(overview?.activeCount ?? 0)} · Queued: ${code(overview?.queuedCount ?? 0)} · Free: ${code(freeStr)}`,
  ];
  if (note) lines.push(`💬 ${escapeHtml(note)}`);

  const kb = new InlineKeyboard();
  const activeItems = overview?.activeItems || [];

  if (activeItems.length > 0) {
    lines.push('');
    const shownJobs = activeItems.slice(0, 5);
    shownJobs.forEach((item, idx) => {
      const pct = item.fileSize > 0 ? Math.min(100, Math.round((item.bytesDownloaded / item.fileSize) * 100)) : 0;
      const doneStr = formatBytes(item.bytesDownloaded || 0);
      const totStr = formatBytes(item.fileSize || 0);
      const rate = item.bytesPerSec || 0;
      const speedStr = formatBytes(rate) + '/s';
      const rem = Math.max(0, (item.fileSize || 0) - (item.bytesDownloaded || 0));
      const eta = rate > 0 ? `${Math.max(1, Math.ceil(rem / rate / 60))}m left` : 'calculating…';
      const title = cleanDisplayTitle(item.fileName);
      const prefix = shownJobs.length > 1 ? `${idx + 1}. ` : '';

      if (item.status === 'paused') {
        lines.push(`⏸ ${prefix}${bold(title)} · ${progressBar(pct, 8)} · ${code(`${doneStr} of ${totStr}`)} · Paused`);
      } else if (item.waitingReason) {
        const waitText = /connection/i.test(item.waitingReason) ? 'Waiting for connection' : item.waitingReason;
        lines.push(`⏳ ${prefix}${bold(title)} · ${progressBar(pct, 8)} · ${code(`${doneStr} of ${totStr}`)} · ${escapeHtml(waitText)}`);
      } else {
        lines.push(`📥 ${prefix}${bold(title)} · ${progressBar(pct, 8)} · ${code(`${doneStr} of ${totStr}`)} · ${code(speedStr)} · ${code(eta)}`);
      }
    });

    const safeIdx = Math.max(0, Math.min(selectedJobIdx, shownJobs.length - 1));
    if (shownJobs.length > 1) {
      shownJobs.forEach((item, idx) => {
        const lbl = `${idx === safeIdx ? '● ' : ''}${idx + 1}. ${cleanDisplayTitle(item.fileName).slice(0, 12)}`;
        kb.text(lbl, `hf:dlm_sel:${idx}`);
        if (idx % 2 === 1 && idx < shownJobs.length - 1) kb.row();
      });
      kb.row();
    }

    const sel = shownJobs[safeIdx];
    if (sel) {
      if (sel.status === 'paused') {
        kb.text('▶ Resume', `hf:dlm_item:resume:${sel.batchId}:${sel.itemId}`);
      } else {
        kb.text('⏸ Pause', `hf:dlm_item:pause:${sel.batchId}:${sel.itemId}`);
      }
      kb.text('✕ Cancel', `hf:dlm_item:cancel:${sel.batchId}:${sel.itemId}`).row();
    }
  }

  const failedItems = overview?.failedItems || [];
  if (failedItems.length > 0) {
    lines.push('');
    const fi = failedItems[0];
    const shortErr = String(fi.error || 'Download failed').split('\n')[0].slice(0, 60);
    lines.push(`❌ ${bold(cleanDisplayTitle(fi.fileName))} (${escapeHtml(shortErr)})`);
    kb.text('🔁 Retry', `hf:dlm_item:retry:${fi.batchId}:${fi.itemId}`)
      .text('✕ Cancel', `hf:dlm_item:cancel:${fi.batchId}:${fi.itemId}`)
      .row();
  }

  const breadcrumb = relDir
    ? ['Library', ...relDir.split(/[\\/]+/).filter(Boolean).map(cleanDisplayTitle)].join(' › ')
    : 'Library';
  lines.push('', bold(escapeHtml(breadcrumb)));

  const entries = library?.entries || [];
  const listEntries = relDir ? entries : entries.filter((e) => e.isDir);
  if (listEntries.length === 0) {
    lines.push(italic(relDir ? 'Folder is empty.' : 'No folders in Library.'));
  } else {
    const navButtons = [];
    for (const entry of listEntries) {
      const idx = assignRef(entry.relPath);
      const cleanName = cleanDisplayTitle(entry.name);
      if (entry.isDir) {
        lines.push(`📁 ${escapeHtml(cleanName)} · ${code(`${entry.fileCount} ${entry.fileCount === 1 ? 'file' : 'files'} · ${formatBytes(entry.size)}`)}`);
        navButtons.push({ text: `📂 ${cleanName.slice(0, 20)}`, data: `hf:dlm_nav:${idx}` });
      } else {
        lines.push(`🎞 ${escapeHtml(cleanName)} · ${code(formatBytes(entry.size))}`);
        navButtons.push({ text: `🎞 ${cleanName.slice(0, 20)}`, data: `hf:dlm_file:${idx}` });
      }
    }
    for (let i = 0; i < navButtons.length; i += 2) {
      kb.text(navButtons[i].text, navButtons[i].data);
      if (navButtons[i + 1]) kb.text(navButtons[i + 1].text, navButtons[i + 1].data);
      kb.row();
    }
  }

  const pageNav = [];
  if ((library?.page || 0) > 0) pageNav.push({ text: '◀ Prev', data: `hf:dlm_page:${library.page - 1}` });
  if ((library?.page || 0) + 1 < (library?.totalPages || 1)) {
    pageNav.push({ text: '▶ Next', data: `hf:dlm_page:${library.page + 1}` });
  }
  if (pageNav.length > 0) {
    pageNav.forEach((b) => kb.text(b.text, b.data));
    kb.row();
  }

  if (relDir) {
    kb.text('🎬 Host this folder', 'hf:dlm_hostcur')
      .text('🗑 Delete', 'hf:dlm_delcur')
      .row();
    kb.text('⬆ Up', 'hf:dlm_up')
      .text('🏠 Home', 'hf:dash');
  } else {
    kb.text('⬅ Back', 'hf:more')
      .text('🔄 Refresh', 'hf:downloads')
      .row();
    kb.text('🏠 Home', 'hf:dash');
  }

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the detail view for a single Library file with Host and Delete options.
 */
export function renderLibraryFileDetailPanel({ target, refIdx }) {
  const lines = [
    panelHeader('🎞', cleanDisplayTitle(target.name)),
    `Size: ${code(formatBytes(target.totalBytes))}`,
    `Path: ${escapeHtml(target.relPath || target.fullPath || target.name)}`,
  ];
  const kb = new InlineKeyboard()
    .text('🎬 Host', `hf:dlm_host:${refIdx}`)
    .text('🗑 Delete', `hf:dlm_del:${refIdx}`)
    .row()
    .text('⬅ Back', 'hf:downloads')
    .text('🏠 Home', 'hf:dash');
  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

function buildNowHostingCard({
  status,
  folderName,
  fileCount = 0,
  totalBytes = 0,
  backText = '⬅ Servers',
  backData = 'hf:mservers:0',
} = {}) {
  const cleanName = cleanDisplayTitle(folderName || status?.folderName || 'Media');
  const count = fileCount || status?.fileCount || 0;
  const bytes = totalBytes || status?.totalBytes || 0;
  const lines = [
    panelHeader('🎬', cleanName),
    `${code(`${count} ${count === 1 ? 'file' : 'files'} · ${formatBytes(bytes)}`)}`,
  ];

  const kb = new InlineKeyboard();
  if (status?.running) {
    if (status.noExpiry) {
      lines.push('🟢 Live · no expiry', '');
    } else {
      const expStr = status.expiresAt ? `${code(formatTimeOnlyIST(status.expiresAt))} IST` : code('—');
      lines.push(`🟢 Live until ${expStr}`, '');
    }

    if (status.publicUrl) {
      lines.push(`🌍 ${code(status.publicUrl)}`);
    } else if (status.tunnelError) {
      lines.push(`⚠️ ${escapeHtml(status.tunnelError)}`);
      if (status.localUrl) lines.push(`🏠 ${code(status.localUrl)}`);
    } else {
      lines.push('⏳ Creating public link…');
      if (status.localUrl) lines.push(`🏠 ${code(status.localUrl)}`);
    }

    if (status.publicUrl && status.localUrl) {
      kb.url('🌍 Open Anywhere', status.publicUrl).url('🏠 Open Local', status.localUrl).row();
    } else if (status.localUrl) {
      kb.url('🏠 Open Local', status.localUrl).row();
    }

    const sid = status.id || status.sessionId || '';
    const backTag = backData === 'hf:downloads' ? 'dl' : 'srv';
    kb.text('⏱ Extend', `hf:msext_menu:${sid}:${backTag}`)
      .text('🛑 Stop', backData === 'hf:downloads' ? 'hf:dlm_host_stop' : `hf:mstop_d:${sid}`)
      .row();
  } else {
    lines.push('🛑 Stopped');
  }

  kb.text(backText, backData).text('🏠 Home', 'hf:dash');
  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the "Now hosting" view after tapping Host on a Library folder.
 */
export function renderLibraryHostingPanel({ status, folderName, fileCount = 0, totalBytes = 0 }) {
  return buildNowHostingCard({
    status,
    folderName,
    fileCount,
    totalBytes,
    backText: '⬅ Back',
    backData: 'hf:downloads',
  });
}

/**
 * Renders MTProto connectivity diagnostics inside the Downloads panel.
 */
export function renderDownloadsDiagnosticsPanel(diag) {
  const mark = (ok) => (ok ? '✅' : '❌');
  const fmtReach = (r) => (r?.ok ? `${r.ms}ms` : r?.error || 'unreachable');
  const lines = [
    panelHeader('🩺', 'MTPROTO CONNECTION DIAGNOSTICS'),
    `${mark(diag.credsOk)} Credentials: ${code(diag.credsOk ? 'API ID & Hash configured' : 'Missing or invalid')}`,
    `${mark(diag.sessionPresent)} Session file: ${code(diag.sessionPresent ? 'Present' : 'Not saved yet')}`,
    `${mark(diag.apiReach?.ok)} api.telegram.org:443: ${code(fmtReach(diag.apiReach))}`,
    `${mark(diag.dc443?.ok)} DC 149.154.167.51:443: ${code(fmtReach(diag.dc443))}`,
    `${mark(diag.dc80?.ok)} DC 149.154.167.51:80: ${code(fmtReach(diag.dc80))}`,
    `${mark(diag.connected)} MTProto: ${code(diag.connected ? `connected (${diag.mode})` : 'disconnected')}`,
    `• Last error: ${code(diag.lastError || 'None')}`,
    `• Last connected (IST): ${code(diag.lastConnectedIst || 'Never')}`,
    '',
    `💡 ${bold('Summary:')} ${escapeHtml(diag.summary)}`,
  ];

  const kb = new InlineKeyboard()
    .text('🔄 Re-run', 'hf:dlm_diag')
    .text('🔁 Retry Connect', 'hf:dlm_reconnect')
    .row()
    .text('⬅️ Back', 'hf:more')
    .text('🏠 Home', 'hf:dash');

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the permanent-delete confirmation screen for a media-inbox item.
 */
export function renderDeleteConfirmPanel({ target, refIdx }) {
  const lines = [
    panelHeader('🗑', 'CONFIRM PERMANENT DELETE'),
    `⚠️ This permanently deletes from disk (no Recycle Bin):`,
    `• Name: ${bold(target.name)}`,
    `• Type: ${code(target.isDir ? 'Folder' : 'File')}`,
    `• Files: ${code(target.fileCount)} · Size: ${code(formatBytes(target.totalBytes))}`,
  ];

  const kb = new InlineKeyboard()
    .text('✅ Confirm Delete', `hf:dlm_delgo:${refIdx}`)
    .text('❌ Cancel', 'hf:downloads');

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the Power options & confirmation panel (HTML).
 */
export function renderPowerPanel({ confirmMode = null, pendingPower = null, note = null } = {}) {
  const lines = [panelHeader('⚡', 'POWER CONTROL')];
  if (pendingPower) lines.push(`⏳ Scheduled: ${code(`${pendingPower} (30s)`)}.`);
  if (confirmMode) {
    lines.push(`⚠️ ${bold(`Confirm ${confirmMode.toUpperCase()}?`)}`);
  } else if (note) {
    lines.push(`💬 ${escapeHtml(note)}`);
  } else {
    lines.push(italic('Choose a power action (confirmation required).'));
  }

  const kb = new InlineKeyboard();
  if (confirmMode) {
    kb.text(`✅ Confirm ${confirmMode}`, `hf:powergo:${confirmMode}`)
      .text('❌ Cancel', 'hf:power')
      .row();
  } else {
    kb.text('😴 Sleep', 'hf:powerask:sleep')
      .text('🔄 Restart (30s)', 'hf:powerask:restart')
      .text('⏻ Shutdown (30s)', 'hf:powerask:shutdown')
      .row();
    if (pendingPower) {
      kb.text('🛑 Cancel Pending', 'hf:powergo:cancel').row();
    }
  }

  kb.text('⬅ Back', 'hf:more')
    .text('🔄 Refresh', 'hf:power')
    .text('🏠 Home', 'hf:dash');

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the Volume control panel (HTML).
 */
export function renderVolumePanel({ note = null } = {}) {
  const lines = [
    panelHeader('🔊', 'VOLUME CONTROL'),
    note ? `💬 ${escapeHtml(note)}` : italic('Adjust Windows master audio.'),
  ];

  const kb = new InlineKeyboard()
    .text('🔉 Vol Down', 'hf:volact:down')
    .text('🔇 Mute', 'hf:volact:mute')
    .text('🔊 Vol Up', 'hf:volact:up')
    .row()
    .text('⬅ Back', 'hf:more')
    .text('🏠 Home', 'hf:dash');

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the File Manager directory listing (8 items per page, short IDs).
 */
export function renderFilesPanel(listing, itemIds, { isRoot = false } = {}) {
  const lines = isRoot
    ? [
        panelHeader('📁', 'FILE MANAGER'),
        italic('Select a drive or quick shortcut:'),
      ]
    : [
        panelHeader('📁', 'FILE MANAGER'),
        `📂 ${code(listing.currentDir)}`,
        `Page ${code(`${listing.page + 1}/${listing.totalPages}`)} · Items: ${code(listing.total)}`,
      ];

  const rows = listing.items.map((item, idx) => {
    const icon = item.isDir ? (item.accessible === false ? '🔒' : '📁') : '📄';
    const size = item.isDir
      ? item.accessible === false
        ? 'Access denied'
        : '<DIR>'
      : formatBytes(item.sizeBytes);
    return `${idx + 1}. ${icon} ${item.name.slice(0, 24).padEnd(24, ' ')} ${size}`;
  });

  lines.push('', rows.length ? pre(rows.join('\n')) : italic('Empty folder.'));

  const kb = new InlineKeyboard();
  listing.items.forEach((item, idx) => {
    const sid = itemIds[idx];
    const icon = item.isDir ? (item.accessible === false ? '🔒' : '📁') : '📄';
    const btnLabel = item.shortName || item.name;
    kb.text(`${icon} ${btnLabel.slice(0, 14)}`, `hf:fitem:${sid}`);
    if (idx % 2 === 1 && idx < listing.items.length - 1) kb.row();
  });

  if (!isRoot && listing.totalPages > 1) {
    kb.row();
    if (listing.page > 0) kb.text('◀ Prev', `hf:fpage:${listing.page - 1}`);
    if (listing.page < listing.totalPages - 1) kb.text('Next ▶', `hf:fpage:${listing.page + 1}`);
  }

  kb.row();
  if (!isRoot) {
    kb.text('⬅ Up', listing.parentDir ? 'hf:fup' : 'hf:files:roots');
    kb.text('💾 Drives', 'hf:files:roots');
  } else {
    kb.text('⬅ Back', 'hf:more');
  }
  kb.text('🔄 Refresh', isRoot ? 'hf:files:roots' : `hf:fpage:${listing.page}`)
    .text('🏠 Home', 'hf:dash');

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders details and actions for a single selected file (HTML).
 */
export function renderFileDetailPanel(fileItem, sid, { confirmDelete = false, note = null } = {}) {
  const protectedDel = isProtectedDeletePath(fileItem.path);
  const lines = [
    panelHeader('📄', 'FILE DETAILS'),
    `📄 Name: ${code(fileItem.name)}`,
    `📏 Size: ${code(formatBytes(fileItem.sizeBytes))}`,
    `📂 Path: ${code(fileItem.path)}`,
  ];
  if (protectedDel) lines.push(`🛡 ${italic('Protected system folder (delete disabled).')}`);
  if (note) lines.push('', `⚠️ ${escapeHtml(note)}`);
  if (confirmDelete) {
    lines.push(
      '',
      `⚠️ ${bold('Move to Recycle Bin?')} ${code(fileItem.name)} (${code(formatBytes(fileItem.sizeBytes))})`
    );
  }

  const kb = new InlineKeyboard();
  if (confirmDelete && !protectedDel) {
    kb.text('✅ Confirm Recycle', `hf:fdelgo:${sid}`)
      .text('❌ Cancel', `hf:fitem:${sid}`)
      .row();
  } else {
    kb.text('📤 Send to Telegram', `hf:fsend:${sid}`);
    if (!protectedDel) {
      kb.text('🗑 Delete', `hf:fdelask:${sid}`);
    }
    kb.row();
  }

  kb.text('⬅ Back', 'hf:fback').text('🏠 Home', 'hf:dash');
  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the Media Server status / links panel (HTML).
 */
function formatBinaryDiagLine(label, bin) {
  const icon = bin?.ok ? '✅' : '❌';
  const pathStr = bin?.path ? code(bin.path) : code('not found');
  const detail = bin?.ok
    ? bin.version
      ? escapeHtml(bin.version)
      : 'OK'
    : escapeHtml(bin?.reason || 'not found');
  return `${icon} <b>${escapeHtml(label)}:</b> ${pathStr}\n   ${detail}`;
}

function formatDiagnosticLines(report) {
  if (!report) return [];
  const mark = (ok) => (ok ? '✅' : '❌');
  const lines = [
    formatBinaryDiagLine('cloudflared', report.cloudflared),
    formatBinaryDiagLine('ffmpeg', report.ffmpeg),
    `${mark(report.tcp?.api443)} api.trycloudflare.com:443`,
    `${mark(report.tcp?.edge7844)} region1.v2.argotunnel.com:7844`,
  ];
  if (report.summary) {
    lines.push('', `📋 ${escapeHtml(report.summary)}`);
  }
  return lines;
}

export function renderMediaServerPanel(status, { note = null } = {}) {
  const kb = new InlineKeyboard();
  const count = Number(status?.runningCount) || (status?.running ? 1 : 0);
  const serversLabel = count > 0 ? `🖥 Running (${count})` : '🖥 Running';

  if (!status.running) {
    const lines = [
      panelHeader('🎬', 'MEDIA SERVER'),
      `Status: ${code('Stopped')}`,
      note ? `⚠️ ${escapeHtml(note)}` : italic('Pick a folder to stream media.'),
    ];
    kb.text('📁 Pick Folder', 'hf:mfiles:root')
      .text(serversLabel, 'hf:mservers:0')
      .row()
      .text('🩺 Diagnose', 'hf:mdiag')
      .row()
      .text('⬅ Back', 'hf:more')
      .text('🔄 Refresh', 'hf:media')
      .text('🏠 Home', 'hf:dash');
    return { text: clampMessage(lines.join('\n')), reply_markup: kb };
  }

  return buildNowHostingCard({
    status,
    folderName: status.folderName,
    fileCount: status.fileCount,
    totalBytes: status.totalBytes,
    backText: '⬅ Servers',
    backData: 'hf:mservers:0',
  });
}

export function renderRunningServersPanel(sessions = [], { page = 0, confirmStopAll = false, note = null } = {}) {
  const kb = new InlineKeyboard();
  const total = sessions.length;
  const pageSize = 5;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));

  const lines = [panelHeader('🎬', total > 0 ? `Media Servers · ${total} live` : 'Media Servers')];
  if (note) lines.push(`💬 ${escapeHtml(note)}`);

  if (total === 0) {
    lines.push('No media servers running.');
    kb.text('📁 Host a folder', 'hf:mfiles:root')
      .row()
      .text('⬅ Back', 'hf:media')
      .text('🔄 Refresh', 'hf:mservers:0')
      .text('🏠 Home', 'hf:dash');
    return { text: clampMessage(lines.join('\n')), reply_markup: kb };
  }

  if (confirmStopAll) {
    lines.push(`⚠️ ${bold(`Stop all ${total} running servers?`)}`);
    kb.text('✅ Yes, stop all', 'hf:mstopall_yes')
      .text('❌ Cancel', `hf:mservers:${safePage}`)
      .row()
      .text('⬅ Back', 'hf:media')
      .text('🏠 Home', 'hf:dash');
    return { text: clampMessage(lines.join('\n')), reply_markup: kb };
  }

  const start = safePage * pageSize;
  const slice = sessions.slice(start, start + pageSize);
  slice.forEach((s) => {
    const name = cleanDisplayTitle(s.displayName || s.folderName || 'Media');
    const expText = s.noExpiry || !s.expiresAt ? 'no expiry' : `until ${code(formatTimeOnlyIST(s.expiresAt))}`;
    lines.push(`🟢 ${escapeHtml(name)} · ${code(`${s.fileCount ?? 0} ${(s.fileCount ?? 0) === 1 ? 'file' : 'files'}`)} · ${expText}`);
    kb.text(`🎬 ${name.slice(0, 18)}`, `hf:mslink:${s.id}`)
      .text('⏱ Extend', `hf:msext_menu:${s.id}:list`)
      .row()
      .text('🛑 Stop', `hf:mstop1:${s.id}:${safePage}`)
      .row();
  });

  if (totalPages > 1) {
    if (safePage > 0) kb.text('⬅ Prev', `hf:mservers:${safePage - 1}`);
    if (safePage < totalPages - 1) kb.text('Next ➡', `hf:mservers:${safePage + 1}`);
    kb.row();
  }

  kb.text('🛑 Stop All', 'hf:mstopall')
    .row()
    .text('⬅ Back', 'hf:media')
    .text('🔄 Refresh', `hf:mservers:${safePage}`)
    .text('🏠 Home', 'hf:dash');

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

export function renderRunningServerLinksPanel(status) {
  return buildNowHostingCard({
    status,
    folderName: status?.displayName || status?.folderName,
    fileCount: status?.fileCount,
    totalBytes: status?.totalBytes,
    backText: '⬅ Servers',
    backData: 'hf:mservers:0',
  });
}

export function renderMediaExtendPanel(status, { backTag = 'srv', awaitingCustom = false, note = null } = {}) {
  const kb = new InlineKeyboard();
  const sid = status?.id || status?.sessionId || '';
  const backData = backTag === 'dl' ? 'hf:downloads' : backTag === 'list' ? 'hf:mservers:0' : `hf:mslink:${sid}`;
  if (!status?.running) {
    const lines = [panelHeader('⏱', 'EXTEND'), italic('This server session has stopped.')];
    kb.text('⬅ Back', backData).text('🏠 Home', 'hf:dash');
    return { text: clampMessage(lines.join('\n')), reply_markup: kb };
  }

  const name = cleanDisplayTitle(status.displayName || status.folderName || 'Media');
  const expLine = status.noExpiry || !status.expiresAt
    ? '🟢 Live · no expiry'
    : `🟢 Live until ${code(formatTimeOnlyIST(status.expiresAt))} IST`;

  if (awaitingCustom) {
    const lines = [
      panelHeader('⏱', `EXTEND · ${name}`),
      expLine,
      note ? `⚠️ ${escapeHtml(note)}` : 'Send a duration like <code>45m</code> or <code>3h</code> (max 72h).',
    ];
    kb.text('❌ Cancel', `hf:msext_cancel:${sid}:${backTag}`);
    return { text: clampMessage(lines.join('\n')), reply_markup: kb };
  }

  const lines = [
    panelHeader('⏱', `EXTEND · ${name}`),
    expLine,
    'Choose how much time to add:',
  ];
  if (note) lines.push(`💬 ${escapeHtml(note)}`);

  kb.text('+30 min', `hf:msext_add:${sid}:30:${backTag}`)
    .text('+1 h', `hf:msext_add:${sid}:60:${backTag}`)
    .row()
    .text('+2 h', `hf:msext_add:${sid}:120:${backTag}`)
    .text('+4 h', `hf:msext_add:${sid}:240:${backTag}`)
    .row()
    .text('+8 h', `hf:msext_add:${sid}:480:${backTag}`)
    .text('Custom', `hf:msext_custom:${sid}:${backTag}`)
    .row()
    .text('Until I stop it', `hf:msext_add:${sid}:forever:${backTag}`)
    .row()
    .text('⬅ Back', backData)
    .text('🏠 Home', 'hf:dash');

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

export function renderTunnelDiagnosticsPanel(report = null, { loading = false } = {}) {
  const kb = new InlineKeyboard();
  const lines = [panelHeader('🩺', 'TUNNEL DIAGNOSTICS')];
  if (loading || !report) {
    lines.push('⏳ Running tunnel diagnostics...');
  } else {
    lines.push(...formatDiagnosticLines(report));
  }
  kb.text('🔄 Re-check', 'hf:mdiag')
    .text('⬅ Back', 'hf:media')
    .text('🏠 Home', 'hf:dash');
  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}

/**
 * Renders the folders-only browser for selecting a Media Server root folder (HTML).
 */
export function renderMediaFolderPickerPanel(listing, itemIds, { isRoot = false } = {}) {
  const lines = isRoot
    ? [panelHeader('🎬', 'PICK MEDIA FOLDER'), italic('Select a drive or shortcut:')]
    : [
        panelHeader('🎬', 'PICK MEDIA FOLDER'),
        `📂 ${code(listing.currentDir)}`,
        `Page ${code(`${listing.page + 1}/${listing.totalPages}`)}`,
      ];

  const rows = listing.items.map((item, idx) => {
    const icon = item.accessible === false ? '🔒' : '📁';
    const suffix = item.accessible === false ? ' (Access denied)' : '';
    return `${idx + 1}. ${icon} ${item.name}${suffix}`;
  });
  lines.push('', rows.length ? pre(rows.join('\n')) : italic('No subfolders here.'));

  const kb = new InlineKeyboard();
  if (!isRoot) {
    kb.text('▶ Host This Folder', 'hf:mhost').row();
  }

  listing.items.forEach((item, idx) => {
    const icon = item.accessible === false ? '🔒' : '📁';
    const btnLabel = item.shortName || item.name;
    kb.text(`${icon} ${btnLabel.slice(0, 14)}`, `hf:mfitem:${itemIds[idx]}`);
    if (idx % 2 === 1 && idx < listing.items.length - 1) kb.row();
  });

  if (!isRoot && listing.totalPages > 1) {
    kb.row();
    if (listing.page > 0) kb.text('◀ Prev', `hf:mfpage:${listing.page - 1}`);
    if (listing.page < listing.totalPages - 1) kb.text('Next ▶', `hf:mfpage:${listing.page + 1}`);
  }

  kb.row();
  if (!isRoot) {
    kb.text('⬅ Up', listing.parentDir ? 'hf:mfup' : 'hf:mfiles:roots');
    kb.text('💾 Drives', 'hf:mfiles:roots');
  }
  kb.text('⬅ Back', 'hf:media').text('🏠 Home', 'hf:dash');

  return { text: clampMessage(lines.join('\n')), reply_markup: kb };
}
