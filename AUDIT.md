# HELLFIRE Bot — Complete Functional & Notification Audit

This document provides a complete technical audit of every module, function, Telegram message flow, background task, alert trigger, and security control in `e:\Projects\telegram-bot`.

---

## 1. System Lifecycle & Startup Flow

**Entry point:** `src/index.js` (`main()`)

1. **Load Configuration (`src/config.js` → `loadConfig`)**
   - Reads `.env` via `dotenv.config({ quiet: true })`.
   - Validates `BOT_TOKEN` (exits immediately if missing or equal to `your_telegram_bot_token_here`).
   - Parses `ADMIN_IDS`, monitoring thresholds (`HEALTHCHECK_URL`, `HEALTHCHECK_INTERVAL_SEC`, `MIN_FREE_MEM_MB`, `MAX_CPU_PERCENT`, `MIN_FREE_DISK_GB`, `MAX_DISK_PERCENT`, `WATCH_PROCESSES`), Ollama settings (`OLLAMA_URL`, `OLLAMA_MODEL`, `OLLAMA_TIMEOUT_MS`, `OLLAMA_NUM_CTX`), Wi-Fi captive portal settings (`WIFI_PORTAL_URL`, `WIFI_USERNAME`, `WIFI_PASSWORD`, `WIFI_AUTO_LOGIN`), binary overrides (`FFMPEG_PATH`, `FFMPEG_CAMERA`, `CLOUDFLARED_PATH`), and Media Server / Inbox settings (`MEDIA_SERVER_TTL_MIN`, `MEDIA_INBOX_DIR` defaulting to `data/media-inbox`, `TELEGRAM_API_ROOT` defaulting to `https://api.telegram.org`).
2. **Initialize Core Services**
   - `Store` (`src/store/store.js`) — unified persistent JSON store at `data/hellfire.db.json` with atomic temp-file + rename writes, ~500 ms debounced saves, `flush()` on shutdown, `schemaVersion: 1`, corrupt-file `.bad` backup, and legacy migration. Stores keys including `ai`, `notifications`, `wifi`, `dashboard`, `tasks`, `media`, `mediaHistory`, `mediaQueue`, and `mediaInboxDir`.
   - `TaskManager` (`src/tasks/taskManager.js`) — schedules background watchdogs and workers with overlap protection and maintains a 50-entry in-memory audit log.
   - `AISettingsStore` (`src/ai/aiSettings.js`) — loads/persists AI settings via `Store` (`ai` key).
   - `OllamaClient` (`src/ai/ollamaClient.js`) — shared local HTTP client targeting `http://127.0.0.1:11434`.
   - `NotificationEngine` (`src/notifications/notificationEngine.js`) — centralized alert router with `dispatcher: notifyAdmins`, persistent category/silence settings, and a non-blocking `aiEnhancer`.
   - `SystemIntelligenceEngine` (`src/ai/intelligenceEngine.js`) — builds bounded telemetry snapshots and runs local Ollama analysis/chat.
   - `WifiManager` (`src/control/wifiManager.js`) — captive portal connectivity check and auto-login manager.
   - `SafeFileManager` (`src/control/fileManager.js`) — all-drive filesystem browser, Recycle Bin deletion, and path validation.
   - `MediaServer` (`src/control/mediaServer.js`) — token-gated read-only HTTP media server with `ffprobe` caching, HLS transcoding, and Cloudflare Quick Tunnel.
   - `DashboardStore` (`src/ui/dashboardStore.js`) — persists active dashboard sessions across restarts.
   - `MediaDownloadManager` (`src/control/mediaDownloadManager.js`) — persistent Telegram video download queue (`mediaQueue` in `Store`), recovering any interrupted `'downloading'` jobs back to `'queued'` and cleaning up `.part` files on startup.
3. **Register Watchdogs, Background Workers & Bot Handlers**
   - Non-blockingly runs `ollamaClient.checkHealth()` and `ensureFfmpegReady()` (which catches synchronous Windows Security `spawn UNKNOWN`/`EPERM` blocks without crashing).
   - Calls `registerCriticalTasks(taskManager, config, notificationEngine, wifiManager, mediaDownloadManager)` to register all autonomous monitors plus `wifi_watchdog` and `media_download_worker`.
   - Calls `createBot(config.botToken, ...)` (`src/bot.js`) — configures `client: { apiRoot: telegramApiRoot }` when a non-default Bot API root is set, instantiates `DashboardController` and `MediaDownloadManager`, registers all 21 slash commands, wires `callback_query:data` (`hf:dl_*`, `hf:inbox_*`, `hf:*`), `['message:video', 'message:document']` media ingestion, `message:text` (search/AI chat + unknown `/` fallback), and `bot.catch`.
   - Syncs public commands (`/start`, `/help`, `/ping`, `/info`, `/echo`, `/time`) via `bot.api.setMyCommands(...)`.
   - Starts `taskManager.startAll()`, begins `bot.start()`, and syncs persisted dashboard panels via `dashboardController.syncOnStartup(bot.api)`.
4. **Graceful Shutdown (`SIGINT` / `SIGTERM`)**
   - Calls `mediaDownloadManager.abortAll()` to abort active HTTP download streams and remove `.part` files.
   - Stops `mediaServer.stop({ actor: 'shutdown' })`, `wifiManager.stop()`, `notificationEngine.stopAll()`, `bot.dashboardController.stopAll()`, `taskManager.stopAll()`, flushes `store.flush()`, and stops grammY polling (`bot.stop()`).

---

## 2. When & How the Bot Sends Telegram Messages

The bot interacts with Telegram users in five distinct ways:

| Mechanism | Method | When It Happens |
|---|---|---|
| **Direct Command Reply** | `ctx.reply()` | Whenever a user sends any of the 21 slash commands, an unknown `/command`, or a text reply during **Process Search**, **Live App Search**, or **AI Chat**. |
| **In-Place Dashboard Edits** | `bot.api.editMessageText()` | 1. **Auto-Refresh Loop**: Every **4 seconds** while an admin's session is on the Main Dashboard (`currentView === 'dashboard'` and `autoRefresh === true`).<br>2. **Navigation**: Clicking any `hf:*` button across Dashboard, Processes, Applications, Task Control, Network, Storage, System Info, Audit Log, Notifications, HELLFIRE AI, and More Controls (Camera, Files, Media Server, Diagnostics, Power, Volume, Wi-Fi).<br>3. **Deduplication & Backoff**: Skips edits when rendered text/keyboard hash is unchanged; backs off on `429 retry_after`; pauses auto-refresh after **5 minutes** of inactivity. |
| **Callback Popups / Toasts** | `ctx.answerCallbackQuery()` | On every inline button tap via `safeAnswer()` (guaranteed at most once per callback). Unauthorized users receive `Unauthorized access.` as an alert popup. |
| **Proactive Admin Alerts** | `bot.api.sendMessage(adminId, ...)` | Sent to every numeric ID in `ADMIN_IDS` when `NotificationEngine.notify()` or `NotificationEngine.resolve()` fires, followed asynchronously (non-blocking) by an `🤖 [AI Insight]` message if `aiNotificationSummaries` is enabled and Ollama is online. |
| **Media Inbox Batch & Stream Cards** | `api.sendMessage()` / `api.editMessageText()` | When an admin forwards/sends video files (`message:video` / video `message:document`), creates/updates **one** live status card per active series batch every `4.5s` (with `lastTextHash` deduplication and `429 retry_after` backoff) showing file progress, EMA speed (`MB/s`), batch ETA, and IST ready time. On batch completion, edits the card to `✅ All Episodes Saved — Ready to Stream` with **Open Anywhere (Cloudflare)**, **Open Local**, `⏱ Extend +2h`, and `🛑 Stop Server` buttons. |

---

## 3. Notification & Alert Triggers + Background Tasks

All watchdogs and workers are scheduled by `TaskManager` (`src/tasks/taskManager.js`) with built-in overlap protection (`isRunning` guard) and persisted pause state (`tasks.paused` in `Store`). Alerts route through `NotificationEngine` (`src/notifications/notificationEngine.js`).

### Deduplication, Cooldowns & Recovery Rules
- **Deduplication**: Active unresolved alerts are stored in `activeAlerts` keyed by `incidentKey`. Repeated triggers with the **same or lower severity** increment `occurrences` and are **suppressed**.
- **Escalation**: If an unresolved incident escalates (`INFO` → `WARNING` → `CRITICAL` → `EMERGENCY`), a new alert is sent immediately.
- **Cooldown**: Resolved incidents cannot re-alert for the same `incidentKey` until the category's `cooldownSec` expires.
- **Recovery**: When a monitor returns to a healthy state, `engine.resolve(incidentKey, msg)` removes the alert from `activeAlerts`, logs it in `history`, and sends `✅ [RECOVERED] ...` to `ADMIN_IDS`.
- **Non-Blocking AI**: Deterministic alerts are dispatched **immediately**; Ollama never delays `CRITICAL` or `EMERGENCY` alerts.

### Per-Monitor & Background Task Matrix

| Task Name | Interval | Monitor / Worker | Trigger Condition & Severity | Recovery / Completion | Inline Action Buttons |
|---|---|---|---|---|---|
| `system_watchdog` | `15s` | `checkRamPressure`, `checkSustainedCpu` | • RAM `>= 95%` → `EMERGENCY`; `>= 90%` → `CRITICAL`; `>= 80%` or free `< MIN_FREE_MEM_MB` → `WARNING`<br>• CPU `>= 90%` continuously for `>= 15s` → `WARNING`/`CRITICAL` | RAM/CPU drops below thresholds | `View Top Processes`, `Close Selected App`, `View Dashboard`, `Dismiss` |
| `storage_watchdog` | `60s` | `checkStorageAlerts` | Per drive: Free `< 10%` → `CRITICAL`; `< 15%` → `WARNING` | Drive free space `>= 15%` | `View Dashboard`, `Dismiss` |
| `network_watchdog` | `30s` | `getNetworkMetrics`, `checkSuspiciousNetwork` | Established outbound TCP connection (`Get-NetTCPConnection`) classified as `New / Unrecognized` (`WARNING`) or `Suspicious` (`CRITICAL`) | Manual dismiss or `Trust App` | `Connection Details`, `Trust App`, `Block Destination`, `Terminate App`, `Dismiss` |
| `security_monitor` | `10s` | `checkCrashEvents`, `checkUnexpectedBehavior` | Windows Event Log ID `1000`/`1001` (`CRITICAL`) or newly launched process in `\temp\`, `\tmp\`, `\downloads\`, `\appdata\local\temp\` (`WARNING`) | Manual dismiss | `Application Details`, `Restart App`, `View Dashboard`, `Dismiss` |
| `watchdog_health` | `30s` | `checkWatchdogHealth` | `system_watchdog`, `storage_watchdog`, or `network_watchdog` is `paused` or `lastStatus === 'error'` → `CRITICAL` | Watchdog resumed/operational | `Restart Watchdog`, `View Logs`, `Dismiss` |
| `app_watchdog` | `HEALTHCHECK_INTERVAL_SEC` (when `WATCH_PROCESSES` set) | Inline in `criticalTasks.js` | Any watched process not running | Process detected running again | *(Via TaskManager `notifyAdmins`)* |
| `endpoint_monitor` | `max(30s, HEALTHCHECK_INTERVAL_SEC)` (when `HEALTHCHECK_URL` set) | Inline in `criticalTasks.js` | `fetch(HEALTHCHECK_URL)` fails, times out (5s), or returns non-2xx | Endpoint returns 2xx | *(Via TaskManager `notifyAdmins`)* |
| `heartbeat` | `6 hours` | Inline in `criticalTasks.js` | Periodic status check (`ok` only) | N/A | N/A |
| `wifi_watchdog` | `30s` (when `wifiManager` passed) | `wifiManager.checkAndAutoReconnect()` | Checks HTTP 204 connectivity; runs captive portal login if enabled | Connectivity restored | *(Controlled via Wi-Fi panel)* |
| `media_download_worker` | `3s` (when `mediaDownloadManager` passed) | `mediaDownloadManager.processQueueTick()` | Processes queued Telegram video downloads sequentially (`fetch` / local Bot API copy) with overlap guard | Auto-starts `MediaServer` (`ttlMinutes: 180`) when batch completes | Progress: `⏸ Pause`, `▶️ Resume`, `❌ Cancel`<br>Ready: `🌍 Open Anywhere`, `🏠 Open Local`, `⏱ Extend +2h`, `🛑 Stop Server` |

---

## 4. Complete Module & Function Audit

### A. Configuration, Store & Entry (`src/config.js`, `src/store/store.js`, `src/bot.js`, `src/index.js`)
- `config.js`: `parsePositiveInt`, `loadConfig(env)` (includes `mediaInboxDir`, `telegramApiRoot`, `mediaServerTtlMin`, `cloudflaredPath`, `ffmpegPath`, `ffmpegCamera`).
- `store.js`: `Store` (`get`, `set`, `update`, `getAll`, `reset`, `flush`) with atomic write-temp + rename, 500ms debounce, `SCHEMA_VERSION = 1`, and `.bad` corrupt recovery.
- `bot.js`: `createBot(token, options)` — configures local `apiRoot` when customized, wires `DashboardController`, `MediaDownloadManager`, `registerCommands`, `hf:dl_*`/`hf:inbox_*`/`hf:*` callbacks, `['message:video', 'message:document']` ingestion, `message:text`, and `bot.catch`.

### B. Slash Commands (`src/commands/index.js`)
- **Guards**: `isAdmin(ctx, adminIds)`, `requireAdmin(adminIds, handler)`, `deleteAdminCommand(ctx, adminIds)`, `formatActor(ctx)`.
- **Public Commands (6)**: `/start`, `/help`, `/ping`, `/info`, `/echo`, `/time`.
- **Admin Commands (15)**: `/tasks`, `/run <name>`, `/pause <name>`, `/resume <name>`, `/sysstatus`, `/server`, `/storage`, `/apps [filter]`, `/net`, `/ai [mode|question]`, `/notifications`, `/wifi`, `/mediadir [path]`, `/series [name|auto]`, `/audit`.

### C. Telemetry (`src/telemetry/serverMetrics.js`)
- `runSystemCommand(file, args, timeout)`, `formatProgressBar`, `formatRate`, `formatDuration`, `getCpuUsagePercent`, `getMemoryMetrics`, `getStorageMetrics`, `parseWindowsTasklist`, `getRunningApps`, `getNetworkMetrics`, `getFullServerSnapshot`, `getDashboardSnapshot`.

### D. Control, Media Server, Player & Download Queue (`src/control/`)
- `processManager.js`: `PROTECTED_PROCESSES`, `isProtectedProcess`, `listProcesses`, `getProcessByPid`, `terminateProcess`.
- `appManager.js`: `APP_ALLOWLIST`, `resolveAppExecutable`, `listAllowlistedApps`, `getAllowlistedApp`, `launchAllowlistedApp`, `closeAllowlistedApp`.
- `liveAppManager.js`: `discoverProcesses`, `discoverServices`, `listLiveApplications`, `getLiveAppByPid`, `getAppConnections`, `gracefulCloseApp`, `forceTerminateApp`.
- `fileManager.js` (`SafeFileManager`): `listRoots` (all drives via `Win32_LogicalDisk` + Desktop/Documents/Downloads shortcuts), `listDirectory`, `validatePath`, `isProtectedDeletePath`, `deleteFileToRecycleBin`.
- `wifiManager.js` (`WifiManager`): `checkAndAutoReconnect`, captive portal login, persistent auto-login toggle.
- `pcActions.js`: `captureScreenshot`, `captureCamera` (DirectShow via `ffmpeg`), `lockWorkstation`, `executePowerAction` (`sleep`, 30s `restart`/`shutdown`, `cancel`), `adjustVolume`.
- `ffmpegSetup.js`:
  - `resolveFfmpegBinary`, `resolveFfprobeBinary`, `ensureFfmpegReady`, `diagnoseFfmpeg`, `isFfmpegBlocked`.
  - `verifyBinaryWithDetails`, `formatBinaryError`, `isWindowsSecurityBlockError`, `getShortBinaryErrorCode` — wraps `execFile` in `try/catch` + `.on('error')` to catch Node v24 synchronous `spawn UNKNOWN` / `EPERM` / `EACCES` / `0xC0E90002` / `-1073741510` blocks, stops re-downloading when blocked, and logs full errors to `data/ffmpeg-setup.log`.
- `mediaServer.js` (`MediaServer`):
  - Plain `node:http` server on `0.0.0.0`, random 24-byte `base64url` token gate (`/<token>/...`), `#resolveSafePath` traversal/symlink check, `isHiddenOrSystem` (ignores `.part` files).
  - `#probeFile(absPath)`: `this.probeCache` keyed by `absPath|mtimeMs|size`; extracts finite float `totalDuration` (`format.duration` → `streams[0].duration`), `videoCodec`, and all `audioTracks[]` (`index`, `audioIndex`, `codec_name`, `channels`, `channel_layout`, `tags.language`, `tags.title`, formatted `label`).
  - Endpoints: `/<token>/api/files` (folder media list with `duration` & `audioTracks[]`), `/<token>/api/probe` (`totalDuration`, `audioTracks[]`, smart `directPlay` check for AAC/MP3/Opus/Vorbis/FLAC + H.264/VP8/VP9/AV1), `/<token>/api/hls/start` (`?audio=<index>&start=<seconds>` with `-ss` before `-i`, `-avoid_negative_ts make_zero`, `-c:v copy` for H.264/HEVC or `h264_nvenc`/`libx264`, `-c:a aac -ac 2 -b:a 192k`), `/<token>/api/hls/files/*`, `/<token>/api/progress`, `/<token>/api/history/clear`.
  - `#serveFile()`: `Accept-Ranges: bytes`, `206 Partial Content`, and `X-Media-Duration` response header.
  - Cloudflare-only tunnel: `#resolveCloudflaredBin` (`CLOUDFLARED_PATH` → `where.exe cloudflared`; deletes legacy `data/bin/cloudflared.exe` on startup), spawns by full path with `windowsHide: true`, reveals `publicUrl` only after `"Registered tunnel connection"`, 40s timeout + 1 retry, `extendTtl(minutes)`, `diagnoseTunnels()` (`cloudflared`, `ffmpeg`, `api.trycloudflare.com:443`, `region1.v2.argotunnel.com:7844`).
- `mediaPlayerHtml.js` (`renderMediaDirectoryPage`):
  - Dark theater UI with `getEffectiveDuration()` (`el.duration` fallback to `probedDuration`), `actualTime = seekOffset + el.currentTime`, three-layer pointer-captured scrubber (`isScrubbing` lock, `.scrub-buf`, `.scrub-fill`, `.scrub-thumb`, floating `.scrub-tip`), center tap/double-tap overlay (`-10s` / Play-Pause / `+10s` + buffering spinner on `waiting`/`seeking`), consolidated two-row bottom bar (`🔊 Audio`, `Speed`, `Auto-Next`, `Next`, `Fullscreen`), release-tag pill badges, active episode highlight, and `localStorage` + server Continue Watching sync.
- `mediaDownloadManager.js` (`MediaDownloadManager`):
  - Pure grammY Bot API (`getFile()` + `fetch` / local `file_path` copy for local `TELEGRAM_API_ROOT`), persistent `mediaQueue` + `mediaInboxDir` in `Store`, `sanitizeFolderSlug`, `extractSeriesFolderName`, `fileUniqueId` deduplication, `.part` atomic writes, EMA `bytesPerSec` + batch ETA + IST ready time, rate-limited card updates (`4.5s`, `lastTextHash`, `429 retry_after`), `handleQueueCallback` (`Pause`/`Resume`/`Cancel`/`Extend +2h`/`Stop Server`), auto-starting `MediaServer` (`ttlMinutes: 180`), and `abortAll()` on shutdown.

### E. Task Scheduler & Monitors (`src/tasks/`, `src/notifications/`)
- `TaskManager`: `register`, `startAll`, `stopAll`, `runNow`, `pause`, `resume`, `restart`, `getTask`, `list`, `recordAudit`, `getAuditLog`.
- `monitors.js`: `checkRamPressure`, `checkSustainedCpu`, `checkStorageAlerts`, `checkCrashEvents`, `checkSuspiciousNetwork`, `checkUnexpectedBehavior`, `checkWatchdogHealth`, `blockRemoteIpFirewall` (strict IPv4/IPv6 validation via `netsh`).

### F. Local Ollama AI (`src/ai/`)
- `AISettingsStore` (`aiSettings.js`), `OllamaClient` (`ollamaClient.js`), `SystemIntelligenceEngine` (`intelligenceEngine.js`).

### G. Telegram UI (`src/ui/panels.js`, `src/ui/controller.js`, `src/ui/dashboardStore.js`)
- `panels.js`: Pure HTML-safe renderers (`escapeHtml`, `clampMessage`, max 3 buttons/row) for Dashboard, Processes, Apps, Live Apps, Tasks, Network, Storage, System Info, Audit, Notifications, AI, and More Controls (`renderMorePanel`, `renderFilesPanel`, `renderFileDetailPanel`, `renderMediaServerPanel`, `renderMediaFolderPickerPanel`, `renderTunnelDiagnosticsPanel`, `renderPowerPanel`, `renderVolumePanel`, `renderWifiPanel`).
- `controller.js` (`DashboardController`): `openDashboard`, `openPanel`, `openAI`, `openNotifications`, `startAIChat`, `handleSearchInput`, `handleCallback` (`hf:*` admin-gated + `safeAnswer`), `syncOnStartup`, `stopAll`.

---

## 5. Security & Reliability Summary

1. **Strict Admin Gate**: All control commands, `hf:*` / `hf:dl_*` / `hf:inbox_*` callbacks, and forwarded media ingestion (`MediaDownloadManager.handleIncomingMedia`) validate `ADMIN_IDS` from `.env`.
2. **Zero Arbitrary Shell Execution**: All OS queries and child processes use `execFile` or `spawn` with fixed arguments (no shell interpolation); AI `recommended_actions` are filtered to allowlisted action types.
3. **Path Sanitization & Atomic Media Writes**: `extractSeriesFolderName` / `sanitizeFolderSlug` strip Windows-invalid characters (`<>:"/\|?*`) and `..` sequences; incoming episodes stream to `<fileName>.part` (hidden from `MediaServer`) and rename atomically on completion, cleaning up `.part` files on error, cancel, or shutdown.
4. **20 MB Public Bot API vs. Local `TELEGRAM_API_ROOT`**: Files `> 20 MB` on `https://api.telegram.org` are cleanly marked `failed` with setup instructions for a local Bot API server (`TELEGRAM_API_ROOT`) without crashing the queue.
5. **Token-Gated Media Server & Secret Hygiene**: All `MediaServer` routes require the random 24-byte `base64url` token and `#resolveSafePath()` symlink/traversal checks; `.gitignore` excludes `.env`, `*.log`, and `data/` (including `data/media-inbox/` and `data/hellfire.db.json`).

---

## 6. Current Audit Findings & Verification (2026-12-04)

- **Test Suite (`npm test` / `node --test`)**: **24/24 tests passing** across **6 suites** (`0` failures, `0` skipped, `0` cancelled).
- **Previously Logged Findings Status**:
  - *Resolved in `ffmpegSetup.js` & `mediaServer.js`*: Node v24 synchronous `spawn UNKNOWN` / Windows Security block handling is guarded with `try/catch` and `.on('error')` in `verifyBinaryWithDetails`, `#probeFile`, `#spawnHlsJob`, and `#runTunnelAttempt`.
- **Remaining Open Findings**:
  1. **Medium — Unguarded `execFile` in Camera Capture (`src/control/pcActions.js:22-33`):** `execFfmpeg` does not wrap `execFile(...)` in `try/catch` or attach an `'error'` listener; if `ffmpeg.exe` is blocked by Windows Security / Smart App Control (`spawn UNKNOWN`), it can reject `captureCamera()` instead of returning `{ ok: false, error }`.
  2. **Low — Dead `#getBinaryVersion` Helper (`src/control/mediaServer.js:1480`):** Unused after migrating `diagnoseTunnels()` to `verifyBinaryWithDetails()`.
  3. **Low — Unwrapped `where.exe` Calls (`src/control/ffmpegSetup.js:86`, `src/control/mediaServer.js:1463`):** `execFile('where.exe', ...)` lacks a `try/catch` guard if `where.exe` is ever unavailable.
  4. **Info — Test Coverage Gap (`test/`):** No automated tests currently cover `MediaServer` token gating/probing/range serving, `MediaDownloadManager` queue persistence/ETA, `ffmpegSetup` Windows Security error mapping, or `captureCamera()` error paths.
