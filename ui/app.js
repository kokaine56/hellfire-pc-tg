const invoke = window.__TAURI__?.core?.invoke;
const listen = window.__TAURI__?.event?.listen;
const getCurrentWindow = window.__TAURI__?.window?.getCurrentWindow;

const SECRET_KEYS = ['BOT_TOKEN', 'TELEGRAM_API_HASH', 'WIFI_PASSWORD'];
const SETTINGS_TEXT_KEYS = [
  'BOT_TOKEN', 'ADMIN_IDS', 'TELEGRAM_API_ID', 'TELEGRAM_API_HASH',
  'WIFI_SSID', 'WIFI_PORTAL_URL', 'WIFI_USERNAME', 'WIFI_PASSWORD',
  'MEDIA_INBOX_DIR',
  'MIN_FREE_MEM_MB', 'MAX_CPU_PERCENT', 'MIN_FREE_DISK_GB', 'MEDIA_SERVER_TTL_MIN',
  'FFMPEG_PATH', 'FFPROBE_PATH', 'CLOUDFLARED_PATH', 'PROXY_URL',
];

const TAB_META = {
  dashboard: { title: 'Dashboard', sub: 'Monitor and manage your media server' },
  library: { title: 'Library', sub: 'Browse, host, and manage downloaded media' },
  storage: { title: 'Storage', sub: 'Drive capacity and largest media folders' },
  settings: { title: 'Settings', sub: 'Configure credentials, Wi-Fi, and thresholds' },
  logs: { title: 'Logs', sub: 'Live sidecar logs and network diagnostics' },
};

let botState = 'stopped';
let allLogLines = [];
let logLevelFilter = 'all';
let lastMetrics = null;
let lastHostedUrl = '';
const secretMode = { BOT_TOKEN: 'empty', TELEGRAM_API_HASH: 'empty', WIFI_PASSWORD: 'empty' };

function fmtBytes(bytes) {
  const b = Math.max(0, Number(bytes) || 0);
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = b;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(1)} ${units[idx]}`;
}

function fmtRate(bps) {
  return fmtBytes(bps) + '/s';
}

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function switchTab(target) {
  const meta = TAB_META[target] || TAB_META.dashboard;
  document.getElementById('page-title').textContent = meta.title;
  document.getElementById('page-subtitle').textContent = meta.sub;
  for (const b of document.querySelectorAll('.side-item[data-tab]')) {
    b.classList.toggle('active', b.getAttribute('data-tab') === target);
  }
  for (const p of document.querySelectorAll('.tab-panel')) {
    p.classList.toggle('active', p.id === 'tab-' + target);
  }
  if (target === 'logs') void syncLogsFromBackend();
  if (target === 'library') void refreshLibrary();
  if (target === 'storage') void refreshStorageView();
  if (target === 'settings' && invoke) {
    void invoke('get_autostart').then((enabled) => {
      const el = document.getElementById('autoLaunchWindows');
      if (el) el.checked = Boolean(enabled);
    }).catch(() => {});
  }
}

for (const btn of document.querySelectorAll('[data-tab]')) {
  btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
}

for (const btn of document.querySelectorAll('[data-mask]')) {
  btn.addEventListener('click', () => {
    const input = document.getElementById(btn.getAttribute('data-mask'));
    if (!input) return;
    input.type = input.type === 'password' ? 'text' : 'password';
    btn.textContent = input.type === 'password' ? 'Show' : 'Hide';
  });
}

function renderStatus(st) {
  botState = st?.state || 'stopped';
  const pill = document.getElementById('status-pill');
  const pillTxt = document.getElementById('status-pill-txt');
  const btn = document.getElementById('btn-toggle-bot');
  const waitCard = document.getElementById('waiting-card');
  const waitReason = document.getElementById('waiting-reason');
  const errCard = document.getElementById('last-error-card');
  const errEl = document.getElementById('status-error');
  const sideDot = document.getElementById('side-status-dot');
  const sideTitle = document.getElementById('side-status-title');
  const sideSub = document.getElementById('side-status-sub');

  const isRunning = botState === 'running';
  const isBusy = isRunning || botState === 'starting' || botState === 'waiting';
  const wifi = st?.wifi || null;
  const canStart = Boolean(wifi?.wifiConnected && wifi?.internetReachable);

  pill.className = 'conn-pill ' + (isRunning ? '' : botState === 'waiting' || botState === 'starting' ? 'waiting' : botState === 'error' ? 'error' : 'offline');
  pillTxt.textContent = isRunning ? 'Running'
    : botState === 'waiting' ? 'Waiting'
      : botState === 'error' ? 'Error'
        : botState === 'starting' ? 'Starting…'
          : 'Stopped';

  if (isBusy) {
    btn.disabled = false;
    btn.textContent = '■ Stop Server';
  } else if (!canStart) {
    btn.disabled = true;
    btn.textContent = 'Waiting for Wi-Fi';
  } else {
    btn.disabled = false;
    btn.textContent = '▶ Start Server';
  }

  if (sideDot && sideTitle && sideSub) {
    sideDot.className = 'status-dot ' + (isRunning ? '' : botState === 'error' ? 'error' : isBusy ? 'starting' : 'stopped');
    sideTitle.textContent = isRunning ? 'Server Running' : isBusy ? 'Starting…' : botState === 'error' ? 'Server Error' : 'Server Stopped';
    sideSub.textContent = isRunning
      ? (wifi && !canStart ? 'Connection lost, reconnecting' : 'Running Smoothly')
      : (st?.reason || st?.step || 'Ready to start');
  }

  if (botState === 'waiting') {
    waitReason.textContent = st?.reason || st?.step || 'Waiting for internet…';
    waitCard.style.display = 'flex';
  } else {
    waitCard.style.display = 'none';
  }

  if (st?.error && (botState === 'error' || botState === 'waiting' || botState === 'starting')) {
    errEl.textContent = st.error;
    errCard.style.display = 'flex';
  } else {
    errEl.textContent = '';
    errCard.style.display = 'none';
  }
  renderWifiStatus(wifi);
  renderBotActivity(st || null);
  renderMediaSessions(Array.isArray(st?.mediaSessions) ? st.mediaSessions : []);
}

function fmtDurationSec(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const parts = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0 || d > 0) parts.push(`${h}h`);
  if (m > 0 || h > 0 || d > 0) parts.push(`${m}m`);
  parts.push(`${rem}s`);
  return parts.join(' ');
}

function renderBotActivity(st) {
  const badge = document.getElementById('bot-activity-badge');
  const upEl = document.getElementById('bot-uptime-val');
  const upTotalEl = document.getElementById('bot-uptime-total');
  const downEl = document.getElementById('bot-downtime-val');
  const downTotalEl = document.getElementById('bot-downtime-total');
  const restartMetaEl = document.getElementById('bot-restart-meta');
  if (!badge || !upEl || !downEl) return;

  const stateName = st?.state || 'stopped';
  const isRunning = stateName === 'running';
  badge.className = 'badge ' + (isRunning ? 'green' : stateName === 'error' ? 'red' : (stateName === 'starting' || stateName === 'waiting') ? 'orange' : 'teal');
  badge.innerHTML = isRunning
    ? '<span class="dot-inline"></span> Live'
    : stateName === 'starting' ? 'Starting'
      : stateName === 'waiting' ? 'Waiting'
        : stateName === 'error' ? 'Error'
          : 'Idle';

  if (upTotalEl) upTotalEl.textContent = fmtDurationSec(st?.botTotalUptimeSec || 0);
  upEl.textContent = `Streak: ${fmtDurationSec(st?.botUptimeSec || 0)}`;
  if (downTotalEl) downTotalEl.textContent = fmtDurationSec(st?.botTotalDowntimeSec || 0);
  downEl.textContent = `Streak: ${fmtDurationSec(st?.botDowntimeSec || 0)}`;

  if (restartMetaEl) {
    const restarts = Number(st?.restartCount) || 0;
    const crash = st?.lastCrashReason ? ` · Last crash: ${st.lastCrashReason}` : '';
    if (restarts > 0 || st?.lastCrashReason) {
      restartMetaEl.style.display = 'block';
      restartMetaEl.textContent = `Restarts: ${restarts}${crash}`;
    } else {
      restartMetaEl.style.display = 'none';
    }
  }
}

let lastHostedSessionId = null;

function formatSessionTimeLeft(s) {
  if (s.noExpiry) return 'No expiry';
  if (!s.expiresAt) return '';
  const ms = new Date(s.expiresAt).getTime() - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return 'Expiring';
  return `${fmtDurationSec(Math.floor(ms / 1000))} left`;
}

function renderMediaSessions(sessions) {
  const listEl = document.getElementById('media-sessions-list');
  const countEl = document.getElementById('media-sessions-count');
  const stopAllBtn = document.getElementById('btn-stop-all-media');
  if (!listEl || !countEl || !stopAllBtn) return;

  countEl.textContent = String(sessions.length);
  countEl.className = 'badge ' + (sessions.length > 0 ? 'green' : 'muted');
  stopAllBtn.style.display = sessions.length > 0 ? 'inline-flex' : 'none';

  if (lastHostedSessionId && !sessions.some((s) => s.id === lastHostedSessionId)) {
    lastHostedSessionId = null;
    lastHostedUrl = '';
    const banner = document.getElementById('hosted-banner');
    if (banner) banner.style.display = 'none';
  }

  listEl.innerHTML = '';
  if (sessions.length === 0) {
    listEl.innerHTML = `
      <div class="media-empty">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" opacity="0.35"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/></svg>
        <div class="sub-text">No active media server sessions.</div>
      </div>
    `;
    return;
  }

  for (const s of sessions) {
    const row = document.createElement('div');
    row.className = 'media-session-row';

    const info = document.createElement('div');
    info.className = 'media-session-info';

    const nameEl = document.createElement('div');
    nameEl.className = 'media-session-name';
    nameEl.textContent = s.displayName || s.folderName || 'Media Session';

    const metaEl = document.createElement('div');
    metaEl.className = 'media-session-meta mono';
    const url = s.publicUrl || s.localUrl || '';
    const filesLabel = `${s.fileCount ?? 0} file${(s.fileCount ?? 0) === 1 ? '' : 's'}`;
    const ttlLabel = formatSessionTimeLeft(s);
    metaEl.textContent = [filesLabel, ttlLabel, url].filter(Boolean).join(' • ');

    info.appendChild(nameEl);
    info.appendChild(metaEl);

    const actions = document.createElement('div');
    actions.className = 'media-session-actions';

    if (url) {
      const openBtn = document.createElement('button');
      openBtn.className = 'btn glass sm';
      openBtn.textContent = 'Open';
      openBtn.setAttribute('data-open-session', url);
      actions.appendChild(openBtn);

      const copyBtn = document.createElement('button');
      copyBtn.className = 'btn glass sm';
      copyBtn.textContent = 'Copy';
      copyBtn.setAttribute('data-copy-session', url);
      actions.appendChild(copyBtn);
    }

    const stopBtn = document.createElement('button');
    stopBtn.className = 'btn sm danger';
    stopBtn.textContent = 'Stop';
    stopBtn.setAttribute('data-stop-session', s.id);
    actions.appendChild(stopBtn);

    row.appendChild(info);
    row.appendChild(actions);
    listEl.appendChild(row);
  }
}

function formatWifiIst(iso) {
  if (!iso) return 'Never';
  try {
    return new Date(iso).toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }) + ' IST';
  } catch {
    return iso;
  }
}

function setChkPill(id, label, stateClass, valueText) {
  const el = document.getElementById(id);
  if (!el) return;
  el.className = `chk-pill ${stateClass}`.trim();
  el.textContent = `${label}: ${valueText}`;
}

function renderWifiStatus(wifi) {
  const badge = document.getElementById('wifi-badge');
  const metaEl = document.getElementById('wifi-status-meta');
  const autoBtn = document.getElementById('btn-wifi-auto');
  if (!badge || !metaEl || !autoBtn) return;

  if (!wifi) {
    badge.className = 'badge teal';
    badge.textContent = 'Idle';
    metaEl.textContent = 'Start the server to monitor Wi-Fi.';
    setChkPill('chk-wifi', 'Wi-Fi', '', '—');
    setChkPill('chk-portal', 'Portal', '', '—');
    setChkPill('chk-internet', 'Internet', '', '—');
    setChkPill('chk-telegram', 'Telegram', '', '—');
    return;
  }

  setChkPill('chk-wifi', 'Wi-Fi', wifi.wifiConnected ? 'ok' : 'bad', wifi.wifiConnected ? (wifi.connectedSsid || 'Connected') : 'Disconnected');
  setChkPill('chk-portal', 'Portal', wifi.portalLoginNeeded ? 'warn' : 'ok', wifi.portalLoginNeeded ? 'Login needed' : 'Clear');
  setChkPill('chk-internet', 'Internet', wifi.internetReachable ? 'ok' : 'bad', wifi.internetReachable ? 'Reachable' : 'Unreachable');
  setChkPill('chk-telegram', 'Telegram', wifi.telegramReachable ? 'ok' : 'bad', wifi.telegramReachable ? 'Reachable' : 'Unreachable');

  if (wifi.wifiConnected && wifi.internetReachable) {
    badge.className = 'badge green';
    badge.textContent = 'Online';
  } else if (wifi.state === 'connecting' || wifi.state === 'logging_in') {
    const netName = wifi.connectingSsid || wifi.ssid || 'Wi-Fi';
    const progress = wifi.totalNetworks > 0 ? ` ${wifi.attemptIndex || 1}/${wifi.totalNetworks}` : '';
    badge.className = 'badge orange';
    badge.textContent = `Trying ${netName}${progress}`;
  } else if (wifi.portalLoginNeeded || wifi.state === 'login_required') {
    badge.className = 'badge orange';
    badge.textContent = 'Login needed';
  } else if (wifi.state === 'unstable') {
    badge.className = 'badge orange';
    badge.textContent = 'Unstable';
  } else if (wifi.state === 'unknown') {
    badge.className = 'badge teal';
    badge.textContent = 'Idle';
  } else {
    badge.className = 'badge red';
    badge.textContent = wifi.nextRetryInSec > 0 ? `Offline · retry in ${wifi.nextRetryInSec}s` : 'Offline';
  }

  if (botState === 'running' && !(wifi.wifiConnected && wifi.internetReachable)) {
    metaEl.textContent = 'Connection lost, reconnecting';
  } else {
    metaEl.textContent = wifi.lastReason || `Last login: ${formatWifiIst(wifi.lastLoginAt)}`;
  }
  autoBtn.textContent = `Auto-login: ${wifi.autoLogin ? 'On' : 'Off'}`;
}

function renderDrivesHtml(drives) {
  return drives.map((d) => {
    const used = d.usedGb ?? Math.max(0, Number(d.totalGb) - Number(d.freeGb)).toFixed(1);
    const freePct = d.totalGb > 0 ? Math.max(0, 100 - (Number(d.usedPercent) || 0)).toFixed(1) : '0.0';
    return `
      <div class="drive-card">
        <div class="drive-top">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="#6b7280"><rect x="3" y="6" width="18" height="12" rx="2"/><rect x="5" y="13" width="14" height="2" fill="#15151b"/></svg>
          <div class="drive-meta">
            <div class="drive-name">${escHtml(d.mount)}</div>
            <div class="drive-nums">
              <span>${used} <span class="muted">/ ${d.totalGb} GB</span></span>
              <span class="drive-free">(${freePct}% free)</span>
            </div>
          </div>
        </div>
        <div class="bar"><div class="bar-fill" style="width:${Math.min(100, d.usedPercent || 0)}%"></div></div>
      </div>
    `;
  }).join('');
}

function renderMetrics(m) {
  if (!m) return;
  lastMetrics = m;
  if (m.memory) {
    document.getElementById('ram-val').innerHTML = `${m.memory.usedGb} <span class="den">/ ${m.memory.totalGb} GB</span>`;
    document.getElementById('ram-fill').style.width = `${Math.min(100, m.memory.usedPercent || 0)}%`;
    const freeGb = (Number(m.memory.freeMb || 0) / 1024).toFixed(2);
    document.getElementById('ram-pct').textContent = `${m.memory.usedPercent}% used • ${freeGb} GB free`;
  }
  if (m.network) {
    document.getElementById('net-live').innerHTML =
      `${fmtBytes(m.network.rxBytesPerSec)} <span class="den">/ ${fmtRate(m.network.txBytesPerSec)}</span>`;
    document.getElementById('net-today-rx').textContent = fmtBytes(m.network.todayRxBytes);
    document.getElementById('net-today-tx').textContent = fmtBytes(m.network.todayTxBytes);
    const allRx = document.getElementById('net-alltime-rx');
    const allTx = document.getElementById('net-alltime-tx');
    if (allRx) allRx.textContent = `All time: ${fmtBytes(m.network.allTimeRxBytes || 0)}`;
    if (allTx) allTx.textContent = `All time: ${fmtBytes(m.network.allTimeTxBytes || 0)}`;
  }
  if (Array.isArray(m.storage)) {
    const html = renderDrivesHtml(m.storage);
    document.getElementById('storage-list').innerHTML = html;
    const detail = document.getElementById('storage-detail-drives');
    if (detail) detail.innerHTML = html;
  }
}

async function refreshLibrary() {
  if (!invoke) return;
  const grid = document.getElementById('lib-grid');
  const inboxEl = document.getElementById('lib-inbox-path');
  try {
    const res = await invoke('list_media_library');
    if (inboxEl) inboxEl.textContent = res.inboxDir || '';
    const items = Array.isArray(res.items) ? res.items : [];
    if (items.length === 0) {
      grid.innerHTML = '<div class="card sub-text">No downloaded series or movies found in Media Inbox.</div>';
      return;
    }
    grid.innerHTML = items.map((it) => {
      const seasonsText = Array.isArray(it.seasons) && it.seasons.length > 0 ? ` · ${it.seasons.length} season(s)` : '';
      return `
        <div class="lib-card">
          <div class="lib-title">${escHtml(it.name)}</div>
          <div class="lib-meta">${it.episodeCount} video${it.episodeCount === 1 ? '' : 's'} · ${fmtBytes(it.sizeBytes)}${escHtml(seasonsText)}</div>
          <div class="lib-actions">
            <button class="btn sm primary" data-lib-host="${escHtml(it.path)}" data-lib-name="${escHtml(it.name)}">▶ Host</button>
            <button class="btn sm" data-lib-open="${escHtml(it.path)}">Open folder</button>
            <button class="btn sm danger" data-lib-del="${escHtml(it.path)}" data-lib-name="${escHtml(it.name)}" data-lib-size="${Number(it.sizeBytes) || 0}">Delete</button>
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    grid.innerHTML = `<div class="card sub-text">Failed to load library: ${escHtml(err)}</div>`;
  }
}

async function refreshStorageView() {
  if (lastMetrics?.storage) {
    document.getElementById('storage-detail-drives').innerHTML = renderDrivesHtml(lastMetrics.storage);
  }
  if (!invoke) return;
  const box = document.getElementById('storage-folders');
  try {
    const res = await invoke('list_media_library');
    const items = Array.isArray(res.items) ? res.items.slice(0, 12) : [];
    if (items.length === 0) {
      box.innerHTML = '<div class="sub-text">Media Inbox is empty.</div>';
      return;
    }
    box.innerHTML = items.map((it) => `
      <div class="lib-card">
        <div class="lib-title">${escHtml(it.name)}</div>
        <div class="lib-meta">${fmtBytes(it.sizeBytes)} · ${it.episodeCount} file(s)</div>
        <div class="lib-actions">
          <button class="btn sm" data-lib-open="${escHtml(it.path)}">Open folder</button>
          <button class="btn sm danger" data-lib-del="${escHtml(it.path)}" data-lib-name="${escHtml(it.name)}" data-lib-size="${Number(it.sizeBytes) || 0}">Delete</button>
        </div>
      </div>
    `).join('');
  } catch {}
}

function classifyLogLevel(line) {
  if (/\[(ERROR|ERR)\]/.test(line)) return 'error';
  if (/\[WARN\]/.test(line)) return 'warn';
  return 'info';
}

function getFilteredLogs() {
  const hideWarnings = document.getElementById('logs-hide-warnings')?.checked !== false;
  return allLogLines.filter((line) => {
    const lvl = classifyLogLevel(line);
    if (logLevelFilter === 'error') return lvl === 'error';
    if (logLevelFilter === 'warn') return lvl === 'warn';
    if (hideWarnings && lvl === 'warn') return false;
    return true;
  });
}

function renderLogs() {
  const box = document.getElementById('logs-view');
  const countEl = document.getElementById('logs-count');
  const visible = getFilteredLogs();
  const frag = document.createDocumentFragment();
  for (const line of visible) {
    const div = document.createElement('div');
    const lvl = classifyLogLevel(line);
    div.className = lvl === 'error' ? 'log-line log-error' : lvl === 'warn' ? 'log-line log-warn' : 'log-line';
    div.textContent = line;
    frag.appendChild(div);
  }
  box.replaceChildren(frag);
  if (countEl) countEl.textContent = `${visible.length} line${visible.length === 1 ? '' : 's'}`;
  if (document.getElementById('logs-autoscroll')?.checked !== false) {
    box.scrollTop = box.scrollHeight;
  }
}

function setLogs(lines) {
  allLogLines = Array.isArray(lines) ? lines.slice(-300) : [];
  renderLogs();
}

async function syncLogsFromBackend() {
  if (!invoke) return;
  try {
    const lines = await invoke('get_logs');
    if (Array.isArray(lines)) setLogs(lines);
  } catch {}
}

function appendLog(line) {
  allLogLines.push(String(line));
  if (allLogLines.length > 300) allLogLines = allLogLines.slice(-300);
  renderLogs();
}

function setSecretUiMode(key, mode) {
  secretMode[key] = mode;
  const savedRow = document.getElementById(`saved-${key}`);
  const wrap = document.getElementById(`input-wrap-${key}`);
  const inp = document.getElementById(key);
  if (!savedRow || !wrap || !inp) return;
  if (mode === 'saved') {
    savedRow.style.display = 'flex';
    wrap.style.display = 'none';
  } else {
    savedRow.style.display = 'none';
    wrap.style.display = 'flex';
    if (mode === 'remove') inp.value = '';
  }
}

function populateSettings(s) {
  if (!s) return;
  for (const k of SETTINGS_TEXT_KEYS) {
    const el = document.getElementById(k);
    if (!el) continue;
    if (SECRET_KEYS.includes(k)) {
      const flag = Boolean(s.secretSaved?.[k] ?? s[`${k}_SAVED`]);
      if (flag) {
        el.value = '';
        setSecretUiMode(k, 'saved');
      } else {
        el.value = '';
        setSecretUiMode(k, 'empty');
      }
    } else {
      el.value = s[k] ?? '';
    }
  }
  document.getElementById('WIFI_AUTO_LOGIN').checked = Boolean(s.WIFI_AUTO_LOGIN);
  document.getElementById('autoLaunchWindows').checked = Boolean(s.autoLaunchWindows);
  document.getElementById('autoStartBot').checked = s.autoStartBot !== false;
  document.getElementById('closeToTray').checked = s.closeToTray !== false;
}

function sanitizeTokenInput(val) {
  return String(val ?? '').replace(/[\r\n]/g, '').trim().replace(/^['"]+|['"]+$/g, '').trim();
}

function collectSettings() {
  const out = {};
  for (const k of SETTINGS_TEXT_KEYS) {
    const el = document.getElementById(k);
    if (!el) continue;
    if (SECRET_KEYS.includes(k)) {
      if (secretMode[k] === 'saved') out[k] = null;
      else if (secretMode[k] === 'remove') out[k] = '';
      else out[k] = k === 'BOT_TOKEN' ? sanitizeTokenInput(el.value) : el.value.trim();
    } else if (k === 'TELEGRAM_API_ID') {
      out[k] = el.value.replace(/\D+/g, '');
    } else {
      out[k] = el.value.trim();
    }
  }
  out.WIFI_AUTO_LOGIN = document.getElementById('WIFI_AUTO_LOGIN').checked;
  out.autoLaunchWindows = document.getElementById('autoLaunchWindows').checked;
  out.autoStartBot = document.getElementById('autoStartBot').checked;
  out.closeToTray = document.getElementById('closeToTray').checked;
  return out;
}

function validateSettings(s) {
  if (s.BOT_TOKEN !== null && !/^\d{6,}:[A-Za-z0-9_-]{30,}$/.test(s.BOT_TOKEN)) {
    return 'Bot token format is invalid';
  }
  const admins = s.ADMIN_IDS.split(',').map((x) => x.trim()).filter(Boolean);
  if (admins.length === 0 || admins.some((x) => !/^\d+$/.test(x))) {
    return 'Admin IDs must be comma-separated numeric Telegram user IDs';
  }
  if (s.TELEGRAM_API_ID && !/^\d+$/.test(s.TELEGRAM_API_ID)) {
    return 'Telegram API ID must be a positive number';
  }
  if (s.WIFI_SSID && /["'\r\n\x00-\x1f]/.test(s.WIFI_SSID)) {
    return 'Wi-Fi SSID cannot contain quotes or control characters';
  }
  return null;
}

async function copyDiagnostics() {
  const diag = await invoke('get_diagnostics');
  const summary = [
    `HELLFIRE v${diag.appVersion}`,
    `Windows: ${diag.windowsVersion}`,
    `Bot State: ${diag.status?.state || 'unknown'}${diag.status?.username ? ` (@${diag.status.username})` : ''}`,
    diag.status?.error ? `Last Error: ${diag.status.error}` : null,
    '',
    '--- Last 100 Logs (redacted) ---',
    ...(diag.logs || []),
  ].filter((x) => x !== null).join('\n');
  await navigator.clipboard.writeText(summary);
}

async function init() {
  // Titlebar window controls
  const appWin = getCurrentWindow ? getCurrentWindow() : null;
  document.getElementById('win-min')?.addEventListener('click', () => void appWin?.minimize());
  document.getElementById('win-max')?.addEventListener('click', () => void appWin?.toggleMaximize());
  document.getElementById('win-close')?.addEventListener('click', () => void appWin?.close());

  if (!invoke) return;

  const state = await invoke('get_app_state');
  populateSettings(state.settings);
  renderStatus(state.status);

  const saveBtn = document.getElementById('btn-save-restart');
  if (state.isFirstRun) {
    document.getElementById('first-run-card').style.display = 'flex';
    if (saveBtn) saveBtn.textContent = 'Start bot';
    switchTab('settings');
  } else {
    document.getElementById('first-run-card').style.display = 'none';
    if (saveBtn) saveBtn.textContent = 'Restart bot';
  }
  if (Array.isArray(state.logs)) setLogs(state.logs);

  document.getElementById('hero-open-library')?.addEventListener('click', () => switchTab('library'));
  document.getElementById('btn-manage-storage')?.addEventListener('click', () => switchTab('storage'));
  document.getElementById('btn-storage-back')?.addEventListener('click', () => switchTab('dashboard'));
  document.getElementById('btn-lib-refresh')?.addEventListener('click', () => void refreshLibrary());

  const handleLibAction = async (e) => {
    const hostBtn = e.target.closest('[data-lib-host]');
    if (hostBtn) {
      const folder = hostBtn.getAttribute('data-lib-host');
      const name = hostBtn.getAttribute('data-lib-name') || 'Media';
      const prev = hostBtn.textContent;
      hostBtn.disabled = true;
      hostBtn.textContent = 'Hosting…';
      try {
        const res = await invoke('host_media_folder', { folder });
        const url = res?.session?.publicUrl || res?.session?.localUrl || '';
        lastHostedSessionId = res?.session?.id || null;
        if (url) {
          lastHostedUrl = url;
          document.getElementById('hosted-title').textContent = `Hosting: ${name}`;
          document.getElementById('hosted-url').textContent = url;
          document.getElementById('hosted-banner').style.display = 'flex';
        }
        const st = await invoke('get_status').catch(() => null);
        if (st) renderStatus(st);
      } catch (err) {
        window.alert(`Could not host folder: ${err}`);
      } finally {
        hostBtn.disabled = false;
        hostBtn.textContent = prev;
      }
      return;
    }
    const openBtn = e.target.closest('[data-lib-open]');
    if (openBtn) {
      await invoke('open_media_folder', { path: openBtn.getAttribute('data-lib-open') });
      return;
    }
    const delBtn = e.target.closest('[data-lib-del]');
    if (delBtn) {
      const p = delBtn.getAttribute('data-lib-del');
      const name = delBtn.getAttribute('data-lib-name') || p;
      const sizeBytes = Number(delBtn.getAttribute('data-lib-size') || 0);
      openDeleteConfirmModal({ path: p, name, sizeBytes });
    }
  };
  document.getElementById('lib-grid')?.addEventListener('click', (e) => void handleLibAction(e));
  document.getElementById('storage-folders')?.addEventListener('click', (e) => void handleLibAction(e));
  document.getElementById('btn-copy-hosted')?.addEventListener('click', async () => {
    if (lastHostedUrl) await navigator.clipboard.writeText(lastHostedUrl);
  });
  document.getElementById('btn-open-hosted')?.addEventListener('click', () => {
    if (lastHostedUrl) window.open(lastHostedUrl, '_blank');
  });
  document.getElementById('btn-stop-hosted')?.addEventListener('click', async () => {
    try {
      if (lastHostedSessionId) await invoke('stop_media_session', { sessionId: lastHostedSessionId });
      else await invoke('stop_all_media_sessions');
      lastHostedSessionId = null;
      lastHostedUrl = '';
      document.getElementById('hosted-banner').style.display = 'none';
      const st = await invoke('get_status').catch(() => null);
      if (st) renderStatus(st);
    } catch (err) {
      window.alert(`Could not stop media server: ${err}`);
    }
  });
  document.getElementById('btn-stop-all-media')?.addEventListener('click', async () => {
    try {
      await invoke('stop_all_media_sessions');
      const st = await invoke('get_status').catch(() => null);
      if (st) renderStatus(st);
    } catch (err) {
      window.alert(`Could not stop media servers: ${err}`);
    }
  });
  document.getElementById('media-sessions-list')?.addEventListener('click', async (e) => {
    const openBtn = e.target.closest('[data-open-session]');
    if (openBtn) {
      const url = openBtn.getAttribute('data-open-session');
      if (url) window.open(url, '_blank');
      return;
    }
    const copyBtn = e.target.closest('[data-copy-session]');
    if (copyBtn) {
      const url = copyBtn.getAttribute('data-copy-session');
      if (url) await navigator.clipboard.writeText(url);
      return;
    }
    const stopBtn = e.target.closest('[data-stop-session]');
    if (stopBtn) {
      const sessionId = stopBtn.getAttribute('data-stop-session');
      if (!sessionId) return;
      stopBtn.disabled = true;
      stopBtn.textContent = 'Stopping…';
      try {
        await invoke('stop_media_session', { sessionId });
        const st = await invoke('get_status').catch(() => null);
        if (st) renderStatus(st);
      } catch (err) {
        window.alert(`Could not stop session: ${err}`);
        stopBtn.disabled = false;
        stopBtn.textContent = 'Stop';
      }
    }
  });

  let pendingDeleteTarget = null;
  const delModal = document.getElementById('delete-confirm-modal');
  const delModalName = document.getElementById('del-modal-name');
  const delModalSize = document.getElementById('del-modal-size');
  const delModalCancel = document.getElementById('del-modal-cancel');
  const delModalConfirm = document.getElementById('del-modal-confirm');

  function openDeleteConfirmModal({ path, name, sizeBytes }) {
    pendingDeleteTarget = { path, name, sizeBytes };
    if (delModalName) delModalName.textContent = name || path;
    if (delModalSize) delModalSize.textContent = fmtBytes(sizeBytes || 0);
    if (delModal) delModal.style.display = 'flex';
  }

  function closeDeleteConfirmModal() {
    pendingDeleteTarget = null;
    if (delModal) delModal.style.display = 'none';
  }

  delModalCancel?.addEventListener('click', closeDeleteConfirmModal);
  delModal?.addEventListener('click', (e) => {
    if (e.target === delModal) closeDeleteConfirmModal();
  });
  delModalConfirm?.addEventListener('click', async () => {
    if (!pendingDeleteTarget) return;
    const { path } = pendingDeleteTarget;
    delModalConfirm.disabled = true;
    delModalConfirm.textContent = 'Deleting…';
    try {
      await invoke('delete_media_folder', { path });
      closeDeleteConfirmModal();
      await refreshLibrary();
      await refreshStorageView();
    } catch (err) {
      window.alert(`Could not delete item: ${err}`);
    } finally {
      delModalConfirm.disabled = false;
      delModalConfirm.textContent = 'Delete';
    }
  });

  let autoSaveTimer = null;
  let autoSaveFadeTimer = null;
  const saveStatusEl = document.getElementById('settings-save-status');

  function showSaveStatus(text, isError = false) {
    if (!saveStatusEl) return;
    clearTimeout(autoSaveFadeTimer);
    saveStatusEl.textContent = text;
    saveStatusEl.style.color = isError ? '#f87171' : 'var(--green)';
    if (!isError) {
      autoSaveFadeTimer = setTimeout(() => {
        if (saveStatusEl.textContent === text) saveStatusEl.textContent = '';
      }, 2500);
    }
  }

  function scheduleAutoSave() {
    clearTimeout(autoSaveTimer);
    if (saveStatusEl) {
      saveStatusEl.textContent = 'Saving…';
      saveStatusEl.style.color = 'var(--muted)';
    }
    autoSaveTimer = setTimeout(async () => {
      try {
        const collected = collectSettings();
        delete collected.autoLaunchWindows;
        await invoke('save_settings', { settings: collected });
        showSaveStatus('Saved ✓');
      } catch (err) {
        showSaveStatus(`Save failed: ${err}`, true);
      }
    }, 500);
  }

  const settingsTab = document.getElementById('tab-settings');
  settingsTab?.addEventListener('input', (e) => {
    if (e.target?.id === 'autoLaunchWindows') return;
    scheduleAutoSave();
  });
  settingsTab?.addEventListener('change', (e) => {
    if (e.target?.id === 'autoLaunchWindows') return;
    scheduleAutoSave();
  });

  document.getElementById('btn-toggle-bot').addEventListener('click', async () => {
    if (botState === 'running' || botState === 'starting' || botState === 'waiting') await invoke('stop_bot');
    else await invoke('start_bot');
  });
  document.getElementById('btn-retry-connect').addEventListener('click', async () => { await invoke('retry_connect'); });
  document.getElementById('autoLaunchWindows').addEventListener('change', async (e) => {
    await invoke('set_autostart', { enabled: e.target.checked });
  });
  document.getElementById('btn-pick-media').addEventListener('click', async () => {
    const dir = await invoke('pick_folder', { defaultPath: document.getElementById('MEDIA_INBOX_DIR').value });
    if (dir) {
      document.getElementById('MEDIA_INBOX_DIR').value = dir;
      scheduleAutoSave();
    }
  });
  document.getElementById('btn-import-env').addEventListener('click', async () => {
    const imported = await invoke('import_env_file');
    if (imported) {
      populateSettings(imported);
      scheduleAutoSave();
    }
  });
  document.getElementById('btn-reset-all').addEventListener('click', async () => {
    if (!window.confirm('Delete all settings, data, and saved credentials for this installation?')) return;
    const nextState = await invoke('reset_all_settings');
    populateSettings(nextState.settings);
    renderStatus(nextState.status);
    setLogs(nextState.logs || []);
    document.getElementById('first-run-card').style.display = 'flex';
    document.getElementById('btn-save-restart').textContent = 'Start bot';
    switchTab('settings');
  });

  const runNetTest = async (btn, outEl) => {
    const prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Testing…';
    if (outEl) { outEl.style.display = 'block'; outEl.textContent = 'Running network self-test…'; }
    try {
      const res = await invoke('run_network_test');
      if (outEl) outEl.textContent = Array.isArray(res?.lines) ? res.lines.join('\n') : String(res?.summary || 'Done');
      await syncLogsFromBackend();
    } catch (err) {
      if (outEl) outEl.textContent = `Network test failed: ${err}`;
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  };
  document.getElementById('btn-network-test-settings')?.addEventListener('click', (e) => {
    void runNetTest(e.currentTarget, document.getElementById('network-test-out'));
  });
  document.getElementById('btn-network-test-logs')?.addEventListener('click', (e) => {
    void runNetTest(e.currentTarget, null);
  });

  for (const btn of document.querySelectorAll('[data-secret-replace]')) {
    btn.addEventListener('click', () => setSecretUiMode(btn.getAttribute('data-secret-replace'), 'edit'));
  }
  for (const btn of document.querySelectorAll('[data-secret-remove]')) {
    btn.addEventListener('click', async () => {
      const k = btn.getAttribute('data-secret-remove');
      await invoke('remove_secret', { key: k });
      setSecretUiMode(k, 'remove');
    });
  }

  document.getElementById('btn-save-restart').addEventListener('click', async () => {
    const errBox = document.getElementById('settings-err');
    errBox.classList.remove('show');
    const collected = collectSettings();
    delete collected.autoLaunchWindows;
    const err = validateSettings(collected);
    if (err) {
      errBox.textContent = err;
      errBox.classList.add('show');
      return;
    }
    await invoke('save_and_restart', { settings: collected });
    const next = await invoke('get_app_state');
    populateSettings(next.settings);
    document.getElementById('first-run-card').style.display = 'none';
    document.getElementById('btn-save-restart').textContent = 'Restart bot';
    switchTab('dashboard');
  });

  document.getElementById('btn-copy-last-error').addEventListener('click', async () => {
    const text = document.getElementById('status-error').textContent || '';
    if (text) await navigator.clipboard.writeText(text);
  });

  for (const chip of document.querySelectorAll('.chip[data-level]')) {
    chip.addEventListener('click', () => {
      logLevelFilter = chip.getAttribute('data-level') || 'all';
      for (const c of document.querySelectorAll('.chip[data-level]')) c.classList.toggle('active', c === chip);
      renderLogs();
    });
  }
  document.getElementById('logs-hide-warnings').addEventListener('change', () => renderLogs());
  document.getElementById('btn-clear-logs').addEventListener('click', async () => { await invoke('clear_logs'); setLogs([]); });
  document.getElementById('btn-copy-logs').addEventListener('click', async () => { await navigator.clipboard.writeText(getFilteredLogs().join('\n')); });
  document.getElementById('btn-copy-diagnostics').addEventListener('click', () => void copyDiagnostics());
  document.getElementById('btn-open-logs').addEventListener('click', async () => { await invoke('open_logs_folder'); });

  document.getElementById('btn-wifi-login')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-wifi-login');
    btn.disabled = true;
    btn.textContent = 'Logging in…';
    try {
      await invoke('wifi_login');
      const st = await invoke('get_status');
      if (st) renderStatus(st);
    } catch {} finally {
      btn.disabled = false;
      btn.textContent = '↻ Login now';
    }
  });
  document.getElementById('btn-wifi-auto')?.addEventListener('click', async () => {
    try {
      const res = await invoke('wifi_toggle_auto');
      if (res?.wifi) renderWifiStatus(res.wifi);
    } catch {}
  });

  if (listen) {
    await listen('hf:status', (e) => renderStatus(e.payload));
    await listen('hf:log', (e) => appendLog(e.payload));
    await listen('hf:autostart', (e) => { document.getElementById('autoLaunchWindows').checked = Boolean(e.payload); });
  }

  setInterval(async () => {
    try {
      const m = await invoke('get_metrics');
      if (m) renderMetrics(m);
      const st = await invoke('get_status');
      if (st) renderStatus(st);
    } catch {}
  }, 2000);
}

void init();
