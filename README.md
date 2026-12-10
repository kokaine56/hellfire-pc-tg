# HELLFIRE — Interactive Windows PC Control Center, Notification Engine & Local Ollama AI

A modular Node.js Telegram bot built with [grammY](https://grammy.dev/) featuring:
- **Interactive PC Control Center (`/start`)**: Real-time 4-second dashboard with CPU, RAM, disk, network, processes, and task control.
- **Live Application Manager**: Dynamic discovery of GUI applications, background processes, and Windows Services (`Get-Process` + `Get-Service` + `Get-NetTCPConnection`), with graceful close and confirmation-gated force termination.
- **Send Notification Via Bot**: Centralized intelligent alerting (`RAM`, `CPU`, `Application Crashes`, `Network Security`, `Disk`, `Unexpected Processes`, `Watchdog Health`) with deduplication, cooldowns, recovery alerts, and contextual inline buttons.
- **HELLFIRE Local AI (`/ai`)**: Connects to your local [Ollama](https://ollama.com/) (`http://127.0.0.1:11434`) with dynamic model discovery (`/api/tags`, `/api/ps`), natural language PC diagnostics (`/ai chat`), structured JSON analysis (`/ai system`, `/ai ram`, `/ai cpu`, `/ai network`, `/ai apps`, `/ai security`, `/ai diagnose`), and non-blocking alert summaries. All telemetry stays 100% local.

## Setup & Testing

1. Set `BOT_TOKEN` and `ADMIN_IDS` in `.env` (see `.env.example`; send `/info` to get your User ID).
2. Ensure Ollama is running locally (`http://127.0.0.1:11434`).
3. Run tests: `npm test`
4. Start bot: `npm start`
