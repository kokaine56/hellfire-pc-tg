use keyring::Entry;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::VecDeque;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::menu::{CheckMenuItem, Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_dialog::DialogExt;

#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(windows)]
struct JobHandle(windows_sys::Win32::Foundation::HANDLE);
#[cfg(windows)]
unsafe impl Send for JobHandle {}
#[cfg(windows)]
unsafe impl Sync for JobHandle {}
#[cfg(windows)]
impl Drop for JobHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.0);
            }
        }
    }
}

#[cfg(windows)]
fn create_kill_on_close_job() -> Option<JobHandle> {
    use windows_sys::Win32::System::JobObjects::{
        CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return None;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 {
            windows_sys::Win32::Foundation::CloseHandle(job);
            return None;
        }
        Some(JobHandle(job))
    }
}

#[cfg(windows)]
fn assign_child_to_job(job: &JobHandle, child: &Child) {
    use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
    unsafe {
        let _ = AssignProcessToJobObject(job.0, child.as_raw_handle() as _);
    }
}

const SECRET_KEYS: [&str; 3] = ["BOT_TOKEN", "TELEGRAM_API_HASH", "WIFI_PASSWORD"];

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AppConfig {
    #[serde(default)]
    install_id: String,
    #[serde(default)]
    auto_start_initialized: bool,
    #[serde(default = "default_true")]
    auto_start_bot: bool,
    #[serde(default = "default_true")]
    close_to_tray: bool,
    #[serde(default)]
    plain: serde_json::Map<String, Value>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct BotStatus {
    state: String,
    username: Option<String>,
    error: Option<String>,
}

struct SharedState {
    data_dir: PathBuf,
    control_token: String,
    control_port: Option<u16>,
    sidecar: Option<Child>,
    sidecar_stdin: Option<ChildStdin>,
    #[cfg(windows)]
    job_handle: Option<JobHandle>,
    spawning_sidecar: bool,
    status: BotStatus,
    logs: VecDeque<String>,
    shutting_down: bool,
    quick_restarts: u32,
    last_start_at: Option<Instant>,
    last_error_line: Option<String>,
}

type ManagedState = Arc<Mutex<SharedState>>;

fn get_data_dir() -> PathBuf {
    let base = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("HELLFIRE")
}

fn default_media_dir() -> String {
    dirs::video_dir()
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")))
        .join("HELLFIRE Media")
        .to_string_lossy()
        .to_string()
}

fn generate_install_id() -> String {
    rand::thread_rng()
        .sample_iter(&rand::distributions::Alphanumeric)
        .take(16)
        .map(char::from)
        .collect()
}

fn config_exists(data_dir: &PathBuf) -> bool {
    data_dir.join("config.json").exists()
}

fn load_config_file(data_dir: &PathBuf) -> AppConfig {
    let path = data_dir.join("config.json");
    if let Ok(raw) = fs::read_to_string(path) {
        if let Ok(mut cfg) = serde_json::from_str::<AppConfig>(&raw) {
            if cfg.install_id.trim().is_empty() {
                cfg.install_id = generate_install_id();
            }
            return cfg;
        }
    }
    AppConfig {
        install_id: generate_install_id(),
        auto_start_initialized: false,
        auto_start_bot: true,
        close_to_tray: true,
        plain: serde_json::Map::new(),
    }
}

fn save_config_file(data_dir: &PathBuf, cfg: &AppConfig) {
    let _ = fs::create_dir_all(data_dir);
    let path = data_dir.join("config.json");
    if let Ok(json) = serde_json::to_string_pretty(cfg) {
        let _ = fs::write(path, json);
    }
}

const KEYRING_SERVICE: &str = "HELLFIRE";

fn sanitize_secret(key: &str, val: &str) -> String {
    let cleaned = val.replace(['\r', '\n'], "");
    let trimmed = cleaned.trim();
    if key == "BOT_TOKEN" {
        trimmed.trim_matches(|c| c == '"' || c == '\'').trim().to_string()
    } else {
        trimmed.to_string()
    }
}

fn get_secret(install_id: &str, key: &str) -> String {
    if let Ok(raw) = Entry::new(KEYRING_SERVICE, key).and_then(|e| e.get_password()) {
        let clean = sanitize_secret(key, &raw);
        if !clean.is_empty() {
            return clean;
        }
    }
    if !install_id.trim().is_empty() {
        let legacy_svc = format!("HELLFIRE/{install_id}");
        if let Ok(raw) = Entry::new(&legacy_svc, key).and_then(|e| e.get_password()) {
            let clean = sanitize_secret(key, &raw);
            if !clean.is_empty() {
                if let Ok(entry) = Entry::new(KEYRING_SERVICE, key) {
                    let _ = entry.set_password(&clean);
                }
                return clean;
            }
        }
    }
    String::new()
}

fn set_secret(install_id: &str, key: &str, val: &str) {
    let clean = sanitize_secret(key, val);
    if let Ok(entry) = Entry::new(KEYRING_SERVICE, key) {
        if clean.is_empty() {
            let _ = entry.delete_credential();
        } else {
            let _ = entry.set_password(&clean);
        }
    }
    if clean.is_empty() && !install_id.trim().is_empty() {
        let legacy_svc = format!("HELLFIRE/{install_id}");
        if let Ok(entry) = Entry::new(&legacy_svc, key) {
            let _ = entry.delete_credential();
        }
    }
}

fn is_first_run_state(data_dir: &PathBuf) -> bool {
    if !config_exists(data_dir) {
        return true;
    }
    let cfg = load_config_file(data_dir);
    let has_token = !get_secret(&cfg.install_id, "BOT_TOKEN").is_empty();
    let has_admins = cfg
        .plain
        .get("ADMIN_IDS")
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    !has_token || !has_admins
}

fn build_full_settings(app: &AppHandle, data_dir: &PathBuf) -> Value {
    let cfg = load_config_file(data_dir);
    let mut map = cfg.plain.clone();
    for k in SECRET_KEYS {
        let val = get_secret(&cfg.install_id, k);
        map.insert(k.to_string(), Value::String(val));
    }
    if let Some(v) = map.get("TELEGRAM_API_ID").cloned() {
        let s = match v {
            Value::String(s) => s.chars().filter(|c| c.is_ascii_digit()).collect(),
            Value::Number(n) => n.to_string(),
            _ => String::new(),
        };
        map.insert("TELEGRAM_API_ID".to_string(), Value::String(s));
    }
    map.entry("MEDIA_INBOX_DIR")
        .or_insert_with(|| Value::String(default_media_dir()));
    map.entry("WIFI_PORTAL_URL")
        .or_insert_with(|| Value::String("https://192.168.28.1:8090".to_string()));
    map.entry("WIFI_AUTO_LOGIN").or_insert(Value::Bool(true));
    map.entry("MIN_FREE_MEM_MB")
        .or_insert_with(|| Value::String("256".to_string()));
    map.entry("MAX_CPU_PERCENT")
        .or_insert_with(|| Value::String("90".to_string()));
    map.entry("MIN_FREE_DISK_GB")
        .or_insert_with(|| Value::String("5".to_string()));
    map.entry("MEDIA_SERVER_TTL_MIN")
        .or_insert_with(|| Value::String("120".to_string()));

    let auto_launch = app.autolaunch().is_enabled().unwrap_or(false);
    map.insert("autoLaunchWindows".to_string(), Value::Bool(auto_launch));
    map.insert("autoStartBot".to_string(), Value::Bool(cfg.auto_start_bot));
    map.insert("closeToTray".to_string(), Value::Bool(cfg.close_to_tray));
    Value::Object(map)
}

fn resolve_sidecar_path(app: &AppHandle) -> PathBuf {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."));
    let installed = exe_dir.join("hellfire-core.exe");
    if installed.exists() {
        return installed;
    }
    if let Ok(res) = app.path().resource_dir() {
        let cand = res.join("binaries").join("hellfire-core-x86_64-pc-windows-msvc.exe");
        if cand.exists() {
            return cand;
        }
    }
    PathBuf::from("src-tauri/binaries/hellfire-core-x86_64-pc-windows-msvc.exe")
}

fn is_port_alive(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

fn spawn_sidecar(app: AppHandle, state: ManagedState) {
    let (data_dir, token, settings) = {
        let mut guard = state.lock().unwrap();
        if guard.shutting_down || guard.spawning_sidecar {
            return;
        }
        if let Some(child) = guard.sidecar.as_mut() {
            if child.try_wait().ok().flatten().is_none() {
                return;
            }
        }
        if let Some(port) = guard.control_port {
            if is_port_alive(port) {
                return;
            }
        }
        guard.spawning_sidecar = true;
        let s = build_full_settings(&app, &guard.data_dir);
        (guard.data_dir.clone(), guard.control_token.clone(), s)
    };

    let cfg = load_config_file(&data_dir);
    let sidecar_path = resolve_sidecar_path(&app);
    let res_dir = app
        .path()
        .resource_dir()
        .unwrap_or_else(|_| PathBuf::from("src-tauri/resources"));
    let bundled_bin = res_dir.join("bin");
    let bundled_assets = res_dir.join("assets");

    let mut payload = serde_json::Map::new();
    if let Value::Object(m) = settings {
        for (k, v) in m {
            let as_str = match v {
                Value::String(s) => s.trim().to_string(),
                Value::Bool(b) => if b { "true" } else { "false" }.to_string(),
                Value::Number(n) => n.to_string(),
                Value::Null => String::new(),
                other => other.to_string(),
            };
            if !as_str.is_empty() {
                payload.insert(k, Value::String(as_str));
            }
        }
    }
    payload.insert(
        "HELLFIRE_DATA_DIR".to_string(),
        Value::String(data_dir.to_string_lossy().to_string()),
    );
    payload.insert("HELLFIRE_CONTROL_TOKEN".to_string(), Value::String(token));
    payload.insert(
        "HELLFIRE_BUNDLED_BIN_DIR".to_string(),
        Value::String(bundled_bin.to_string_lossy().to_string()),
    );
    payload.insert(
        "HELLFIRE_ASSETS_DIR".to_string(),
        Value::String(bundled_assets.to_string_lossy().to_string()),
    );
    let auto_start_flag = cfg.auto_start_bot && !is_first_run_state(&data_dir);
    payload.insert(
        "AUTO_START_BOT".to_string(),
        Value::String(if auto_start_flag { "true" } else { "false" }.to_string()),
    );
    payload.insert(
        "HELLFIRE_PARENT_PID".to_string(),
        Value::String(std::process::id().to_string()),
    );

    let mut cmd = Command::new(&sidecar_path);
    cmd.args(["--sidecar", "--stdin-config"])
        .env("NODE_NO_WARNINGS", "1")
        .env("NODE_USE_SYSTEM_CA", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        if std::env::var_os("SystemRoot").is_none() {
            cmd.env("SystemRoot", r"C:\Windows");
        }
        if std::env::var_os("windir").is_none() {
            cmd.env("windir", r"C:\Windows");
        }
        if std::env::var_os("ComSpec").is_none() {
            cmd.env("ComSpec", r"C:\Windows\System32\cmd.exe");
        }
        for k in ["PATH", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"] {
            if let Some(v) = std::env::var_os(k) {
                cmd.env(k, v);
            }
        }
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let mut g = state.lock().unwrap();
            g.spawning_sidecar = false;
            g.status = BotStatus {
                state: "error".into(),
                username: None,
                error: Some(format!("Sidecar failed to start: {e}")),
            };
            let _ = app.emit("hf:status", g.status.clone());
            return;
        }
    };

    #[cfg(windows)]
    {
        let mut g = state.lock().unwrap();
        if g.job_handle.is_none() {
            g.job_handle = create_kill_on_close_job();
        }
        if let Some(ref job) = g.job_handle {
            assign_child_to_job(job, &child);
        }
    }

    let mut kept_stdin = child.stdin.take();
    if let Some(ref mut stdin) = kept_stdin {
        let json = serde_json::to_string(&Value::Object(payload)).unwrap_or_else(|_| "{}".into());
        let _ = stdin.write_all(format!("{json}\n").as_bytes());
        let _ = stdin.flush();
    }

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    {
        let mut g = state.lock().unwrap();
        g.sidecar = Some(child);
        g.sidecar_stdin = kept_stdin;
        g.spawning_sidecar = false;
        g.last_start_at = Some(Instant::now());
        g.last_error_line = None;
    }

    if let Some(out) = stdout {
        let app_c = app.clone();
        let st_c = state.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(out);
            for line in reader.lines().map_while(Result::ok) {
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    if v.get("type").and_then(|t| t.as_str()) == Some("control_api") {
                        if let Some(p) = v.get("port").and_then(|x| x.as_u64()) {
                            let port = p as u16;
                            {
                                let mut g = st_c.lock().unwrap();
                                g.control_port = Some(port);
                            }
                            start_sse_log_reader(app_c.clone(), st_c.clone(), port);
                            continue;
                        }
                    }
                }
                push_log_line(&app_c, &st_c, line);
            }
        });
    }

    if let Some(err) = stderr {
        let app_c = app.clone();
        let st_c = state.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(err);
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if trimmed.contains("DeprecationWarning") || trimmed.contains("--trace-deprecation") {
                    continue;
                }
                push_log_line(&app_c, &st_c, classify_stderr_line(trimmed));
            }
        });
    }

    // Watch sidecar exit and auto-restart (max 5 quick restarts with increasing delay)
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(2));
        let should_restart = {
            let mut g = state.lock().unwrap();
            if g.shutting_down {
                return;
            }
            let exit_status = g
                .sidecar
                .as_mut()
                .and_then(|c| c.try_wait().ok().flatten());
            if let Some(code_status) = exit_status {
                g.sidecar = None;
                g.control_port = None;
                let code_str = code_status
                    .code()
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "signal".into());
                let detail = g
                    .last_error_line
                    .clone()
                    .unwrap_or_else(|| "Unexpected exit".into());
                let reason = format!("Sidecar exited (code {code_str}): {detail}");
                g.logs.push_back(format!("[ERROR] {reason}"));
                if g.logs.len() > 300 {
                    g.logs.pop_front();
                }
                let _ = app.emit("hf:log", format!("[ERROR] {reason}"));

                let elapsed = g.last_start_at.map(|t| t.elapsed()).unwrap_or_default();
                if elapsed > Duration::from_secs(60) {
                    g.quick_restarts = 0;
                }
                g.quick_restarts += 1;
                let delay = match g.quick_restarts {
                    1 => 2,
                    2 => 5,
                    3 => 10,
                    4 => 30,
                    _ => 60,
                };
                let log_line = format!("[WARN] Sidecar crashed ({reason}); auto-restarting in {delay}s (attempt #{})", g.quick_restarts);
                g.logs.push_back(log_line.clone());
                if g.logs.len() > 300 {
                    g.logs.pop_front();
                }
                let _ = app.emit("hf:log", log_line);
                g.status = BotStatus {
                    state: "error".into(),
                    username: None,
                    error: Some(format!("{reason} (restarting in {delay}s)")),
                };
                let _ = app.emit("hf:status", g.status.clone());
                Some(delay)
            } else {
                None
            }
        };

        if let Some(delay) = should_restart {
            std::thread::sleep(Duration::from_secs(delay));
            spawn_sidecar(app.clone(), state.clone());
            return;
        }
    });
}

fn classify_stderr_line(raw: &str) -> String {
    if raw.starts_with('[') && (raw.contains("] [INFO]") || raw.contains("] [WARN]") || raw.contains("] [ERROR]")) {
        return raw.to_string();
    }
    let lower = raw.to_lowercase();
    let level = if raw.contains("Error:")
        || raw.starts_with("at ")
        || lower.contains("uncaught")
        || lower.contains("unhandled")
        || lower.contains("failed")
        || lower.contains("eaddrinuse")
        || lower.contains("enotfound")
        || lower.contains("etimedout")
    {
        "ERROR"
    } else if lower.contains("warn") || lower.contains("deprecated") {
        "WARN"
    } else {
        "INFO"
    };
    format!("[{level}] {raw}")
}

fn push_log_line(app: &AppHandle, state: &ManagedState, line: String) {
    let mut g = state.lock().unwrap();
    if line.contains("[ERROR]") || line.contains("[ERR]") {
        g.last_error_line = Some(line.clone());
    }
    g.logs.push_back(line.clone());
    if g.logs.len() > 300 {
        g.logs.pop_front();
    }
    let _ = app.emit("hf:log", line);
}

fn start_sse_log_reader(app: AppHandle, state: ManagedState, port: u16) {
    let token = state.lock().unwrap().control_token.clone();
    std::thread::spawn(move || {
        let Ok(client) = reqwest::blocking::Client::builder().timeout(None).build() else {
            return;
        };
        let url = format!("http://127.0.0.1:{port}/logs?token={token}");
        loop {
            {
                let g = state.lock().unwrap();
                if g.shutting_down || g.control_port != Some(port) {
                    return;
                }
            }
            if let Ok(resp) = client.get(&url).send() {
                let reader = BufReader::new(resp);
                for line in reader.lines().map_while(Result::ok) {
                    if let Some(raw) = line.strip_prefix("data: ") {
                        if let Ok(msg) = serde_json::from_str::<String>(raw) {
                            let is_dup = {
                                let g = state.lock().unwrap();
                                g.logs.iter().rev().take(50).any(|x| x == &msg)
                            };
                            if !is_dup {
                                push_log_line(&app, &state, msg);
                            }
                        }
                    }
                }
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    });
}

fn stop_sidecar(state: &ManagedState) {
    let (port, token, child_opt) = {
        let mut g = state.lock().unwrap();
        g.spawning_sidecar = false;
        g.sidecar_stdin.take();
        (g.control_port.take(), g.control_token.clone(), g.sidecar.take())
    };

    if let Some(p) = port {
        if let Ok(client) = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(3))
            .build()
        {
            let _ = client
                .post(format!("http://127.0.0.1:{p}/stop"))
                .bearer_auth(token)
                .send();
        }
    }

    if let Some(mut child) = child_opt {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(200));
                }
                _ => break,
            }
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

async fn call_control_api(state: &ManagedState, method: &str, path: &str) -> Result<Value, String> {
    let (port, token) = {
        let g = state.lock().unwrap();
        (g.control_port, g.control_token.clone())
    };
    let port = port.ok_or_else(|| "Sidecar not ready".to_string())?;
    let url = format!("http://127.0.0.1:{port}{path}");
    let client = reqwest::Client::new();
    let req = if method == "POST" {
        client.post(url)
    } else {
        client.get(url)
    };
    let resp = req
        .bearer_auth(token)
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

fn build_ui_settings(app: &AppHandle, data_dir: &PathBuf) -> Value {
    let mut val = build_full_settings(app, data_dir);
    if let Some(obj) = val.as_object_mut() {
        let mut saved = serde_json::Map::new();
        for k in SECRET_KEYS {
            let has = obj
                .remove(k)
                .and_then(|v| v.as_str().map(|s| !s.trim().is_empty()))
                .unwrap_or(false);
            saved.insert(k.to_string(), Value::Bool(has));
            obj.insert(format!("{k}_SAVED"), Value::Bool(has));
        }
        obj.insert("secretSaved".to_string(), Value::Object(saved));
    }
    val
}

#[tauri::command]
fn get_app_state(app: AppHandle, state: State<ManagedState>) -> Value {
    let g = state.lock().unwrap();
    let settings = build_ui_settings(&app, &g.data_dir);
    let is_first_run = is_first_run_state(&g.data_dir);
    serde_json::json!({
        "settings": settings,
        "isFirstRun": is_first_run,
        "status": g.status,
        "logs": g.logs.iter().cloned().collect::<Vec<_>>(),
    })
}

#[tauri::command]
async fn get_status(state: State<'_, ManagedState>) -> Result<Value, String> {
    call_control_api(&state, "GET", "/status").await
}

#[tauri::command]
async fn get_metrics(state: State<'_, ManagedState>) -> Result<Value, String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static LAST_NET_SAVE_MS: AtomicU64 = AtomicU64::new(0);

    let val = call_control_api(&state, "GET", "/metrics").await?;
    if let Some(net) = val.get("network") {
        let all_rx = net.get("allTimeRxBytes").and_then(|v| v.as_u64());
        let all_tx = net.get("allTimeTxBytes").and_then(|v| v.as_u64());
        if let (Some(rx), Some(tx)) = (all_rx, all_tx) {
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let prev = LAST_NET_SAVE_MS.load(Ordering::Relaxed);
            if now_ms.saturating_sub(prev) >= 5000 {
                LAST_NET_SAVE_MS.store(now_ms, Ordering::Relaxed);
                let data_dir = state.lock().unwrap().data_dir.clone();
                let mut cfg = load_config_file(&data_dir);
                cfg.plain.insert("ALL_TIME_RX_BYTES".to_string(), Value::Number(rx.into()));
                cfg.plain.insert("ALL_TIME_TX_BYTES".to_string(), Value::Number(tx.into()));
                save_config_file(&data_dir, &cfg);
            }
        }
    }
    Ok(val)
}

#[tauri::command]
async fn start_bot(state: State<'_, ManagedState>) -> Result<Value, String> {
    call_control_api(&state, "POST", "/start").await
}

#[tauri::command]
async fn stop_bot(state: State<'_, ManagedState>) -> Result<Value, String> {
    call_control_api(&state, "POST", "/stop").await
}

#[tauri::command]
async fn retry_connect(state: State<'_, ManagedState>) -> Result<Value, String> {
    call_control_api(&state, "POST", "/retry").await
}

#[tauri::command]
async fn wifi_login(state: State<'_, ManagedState>) -> Result<Value, String> {
    call_control_api(&state, "POST", "/wifi/login").await
}

#[tauri::command]
async fn wifi_toggle_auto(state: State<'_, ManagedState>) -> Result<Value, String> {
    call_control_api(&state, "POST", "/wifi/toggle-auto").await
}

fn resolve_media_inbox_dir(data_dir: &PathBuf) -> PathBuf {
    let cfg = load_config_file(data_dir);
    if let Some(s) = cfg.plain.get("MEDIA_INBOX_DIR").and_then(|v| v.as_str()) {
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    PathBuf::from(default_media_dir())
}

fn scan_dir_stats(dir: &PathBuf) -> (u64, usize, Vec<String>) {
    let mut total_bytes: u64 = 0;
    let mut episodes: usize = 0;
    let mut seasons: Vec<String> = Vec::new();
    let video_exts = ["mkv", "mp4", "webm", "avi", "mov", "m4v", "ts"];
    let mut stack = vec![(dir.clone(), 0usize)];
    while let Some((cur, depth)) = stack.pop() {
        if let Ok(entries) = fs::read_dir(&cur) {
            for entry in entries.flatten() {
                let p = entry.path();
                if let Ok(ft) = entry.file_type() {
                    if ft.is_dir() {
                        if depth == 0 {
                            if let Some(name) = entry.file_name().to_str() {
                                if name.to_lowercase().contains("season") || name.to_lowercase().starts_with('s') {
                                    seasons.push(name.to_string());
                                }
                            }
                        }
                        stack.push((p, depth + 1));
                    } else if ft.is_file() {
                        if let Ok(meta) = entry.metadata() {
                            total_bytes += meta.len();
                        }
                        if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                            if video_exts.contains(&ext.to_lowercase().as_str()) {
                                episodes += 1;
                            }
                        }
                    }
                }
            }
        }
    }
    seasons.sort();
    (total_bytes, episodes, seasons)
}

#[tauri::command]
fn list_media_library(state: State<'_, ManagedState>) -> Result<Value, String> {
    let data_dir = state.lock().unwrap().data_dir.clone();
    let inbox = resolve_media_inbox_dir(&data_dir);
    let mut items: Vec<Value> = Vec::new();
    if let Ok(entries) = fs::read_dir(&inbox) {
        for entry in entries.flatten() {
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            if let Ok(ft) = entry.file_type() {
                if ft.is_dir() {
                    let (size_bytes, episode_count, seasons) = scan_dir_stats(&p);
                    items.push(serde_json::json!({
                        "name": name,
                        "path": p.to_string_lossy().to_string(),
                        "isDir": true,
                        "sizeBytes": size_bytes,
                        "episodeCount": episode_count,
                        "seasons": seasons
                    }));
                } else if ft.is_file() {
                    let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
                    items.push(serde_json::json!({
                        "name": name,
                        "path": p.to_string_lossy().to_string(),
                        "isDir": false,
                        "sizeBytes": size_bytes,
                        "episodeCount": 1,
                        "seasons": []
                    }));
                }
            }
        }
    }
    items.sort_by(|a, b| {
        let sa = a.get("sizeBytes").and_then(|v| v.as_u64()).unwrap_or(0);
        let sb = b.get("sizeBytes").and_then(|v| v.as_u64()).unwrap_or(0);
        sb.cmp(&sa)
    });
    Ok(serde_json::json!({
        "inboxDir": inbox.to_string_lossy().to_string(),
        "items": items
    }))
}

#[tauri::command]
fn open_media_folder(state: State<'_, ManagedState>, path: String) -> Result<(), String> {
    let data_dir = state.lock().unwrap().data_dir.clone();
    let inbox = fs::canonicalize(resolve_media_inbox_dir(&data_dir)).map_err(|e| e.to_string())?;
    let target = fs::canonicalize(&path).map_err(|e| e.to_string())?;
    if !target.starts_with(&inbox) {
        return Err("Path is outside Media Inbox".to_string());
    }
    #[cfg(windows)]
    {
        let open_target = if target.is_file() {
            target.parent().map(|p| p.to_path_buf()).unwrap_or(target)
        } else {
            target
        };
        Command::new("explorer")
            .arg(&open_target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn delete_media_folder(state: State<'_, ManagedState>, path: String) -> Result<(), String> {
    let data_dir = state.lock().unwrap().data_dir.clone();
    let inbox = fs::canonicalize(resolve_media_inbox_dir(&data_dir)).map_err(|e| e.to_string())?;
    let target = fs::canonicalize(&path).map_err(|e| e.to_string())?;
    if !target.starts_with(&inbox) || target == inbox {
        return Err("Refusing to delete outside Media Inbox".to_string());
    }
    if target.is_dir() {
        fs::remove_dir_all(&target).map_err(|e| e.to_string())
    } else {
        fs::remove_file(&target).map_err(|e| e.to_string())
    }
}

#[tauri::command]
async fn host_media_folder(state: State<'_, ManagedState>, folder: String) -> Result<Value, String> {
    let (port, token) = {
        let g = state.lock().unwrap();
        (g.control_port, g.control_token.clone())
    };
    let port = port.ok_or_else(|| "Sidecar not ready".to_string())?;
    let url = format!("http://127.0.0.1:{port}/media/host");
    let resp = reqwest::Client::new()
        .post(url)
        .bearer_auth(token)
        .json(&serde_json::json!({ "folder": folder }))
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn stop_media_session(state: State<'_, ManagedState>, session_id: String) -> Result<Value, String> {
    let (port, token) = {
        let g = state.lock().unwrap();
        (g.control_port, g.control_token.clone())
    };
    let port = port.ok_or_else(|| "Sidecar not ready".to_string())?;
    let url = format!("http://127.0.0.1:{port}/media/stop");
    let resp = reqwest::Client::new()
        .post(url)
        .bearer_auth(token)
        .json(&serde_json::json!({ "sessionId": session_id }))
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn stop_all_media_sessions(state: State<'_, ManagedState>) -> Result<Value, String> {
    let (port, token) = {
        let g = state.lock().unwrap();
        (g.control_port, g.control_token.clone())
    };
    let port = port.ok_or_else(|| "Sidecar not ready".to_string())?;
    let url = format!("http://127.0.0.1:{port}/media/stop-all");
    let resp = reqwest::Client::new()
        .post(url)
        .bearer_auth(token)
        .json(&serde_json::json!({}))
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command]
fn open_data_folder(state: State<'_, ManagedState>) -> Result<(), String> {
    let data_dir = state.lock().unwrap().data_dir.clone();
    let _ = fs::create_dir_all(&data_dir);
    #[cfg(windows)]
    let _ = Command::new("explorer").arg(&data_dir).spawn();
    Ok(())
}

#[tauri::command]
async fn run_network_test(state: State<'_, ManagedState>) -> Result<Value, String> {
    let (port, token) = {
        let g = state.lock().unwrap();
        (g.control_port, g.control_token.clone())
    };
    let port = port.ok_or_else(|| "Sidecar not ready".to_string())?;
    let url = format!("http://127.0.0.1:{port}/network-test");
    let resp = reqwest::Client::new()
        .post(url)
        .bearer_auth(token)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    let mgr = app.autolaunch();
    if enabled {
        let _ = mgr.enable();
    } else {
        let _ = mgr.disable();
    }
    let _ = app.emit("hf:autostart", enabled);
    Ok(())
}

fn apply_settings_to_storage(data_dir: &PathBuf, settings: &Value) {
    let mut cfg = load_config_file(data_dir);
    if let Some(obj) = settings.as_object() {
        for (k, v) in obj {
            if SECRET_KEYS.contains(&k.as_str()) {
                if let Some(s) = v.as_str() {
                    let clean = sanitize_secret(k, s);
                    if !clean.is_empty() {
                        set_secret(&cfg.install_id, k, &clean);
                    }
                }
            } else if k == "autoStartBot" {
                cfg.auto_start_bot = v.as_bool().unwrap_or(true);
            } else if k == "closeToTray" {
                cfg.close_to_tray = v.as_bool().unwrap_or(true);
            } else if k == "autoLaunchWindows" {
                // Autostart is only changed via explicit set_autostart toggle; never touch it during settings save.
                continue;
            } else if k == "TELEGRAM_API_ID" {
                let digits: String = match v {
                    Value::String(s) => s.chars().filter(|c| c.is_ascii_digit()).collect(),
                    Value::Number(n) => n.to_string(),
                    _ => String::new(),
                };
                cfg.plain.insert(k.clone(), Value::String(digits));
            } else {
                cfg.plain.insert(k.clone(), v.clone());
            }
        }
    }
    save_config_file(data_dir, &cfg);
}

#[tauri::command]
async fn save_settings(
    app: AppHandle,
    state: State<'_, ManagedState>,
    settings: Value,
) -> Result<Value, String> {
    let (data_dir, port, token) = {
        let g = state.lock().unwrap();
        (g.data_dir.clone(), g.control_port, g.control_token.clone())
    };
    apply_settings_to_storage(&data_dir, &settings);

    if let Some(p) = port {
        let full = build_full_settings(&app, &data_dir);
        let wifi_payload = serde_json::json!({
            "portalUrl": full.get("WIFI_PORTAL_URL").and_then(|v| v.as_str()).unwrap_or(""),
            "ssid": full.get("WIFI_SSID").and_then(|v| v.as_str()).unwrap_or(""),
            "username": full.get("WIFI_USERNAME").and_then(|v| v.as_str()).unwrap_or(""),
            "password": full.get("WIFI_PASSWORD").and_then(|v| v.as_str()).unwrap_or(""),
            "autoLogin": full.get("WIFI_AUTO_LOGIN").and_then(|v| v.as_bool()).unwrap_or(true),
        });
        let url = format!("http://127.0.0.1:{p}/wifi/config");
        let _ = reqwest::Client::new()
            .post(url)
            .bearer_auth(token)
            .json(&wifi_payload)
            .timeout(Duration::from_secs(3))
            .send()
            .await;
    }

    Ok(build_ui_settings(&app, &data_dir))
}

#[tauri::command]
async fn save_and_restart(
    app: AppHandle,
    state: State<'_, ManagedState>,
    settings: Value,
) -> Result<(), String> {
    let data_dir = state.lock().unwrap().data_dir.clone();
    apply_settings_to_storage(&data_dir, &settings);
    stop_sidecar(&state);
    spawn_sidecar(app, state.inner().clone());
    Ok(())
}

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .blocking_pick_folder()
        .map(|p| p.to_string())
}

#[tauri::command]
async fn import_env_file(app: AppHandle) -> Option<Value> {
    let file_path = app
        .dialog()
        .file()
        .add_filter("Env file", &["env"])
        .blocking_pick_file()?;
    let raw = fs::read_to_string(file_path.to_string()).ok()?;
    let mut map = serde_json::Map::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let clean = v.trim().trim_matches('"').trim_matches('\'');
            map.insert(k.trim().to_string(), Value::String(clean.to_string()));
        }
    }
    Some(Value::Object(map))
}

#[tauri::command]
fn remove_secret(state: State<ManagedState>, key: String) -> Result<(), String> {
    if !SECRET_KEYS.contains(&key.as_str()) {
        return Err("Unsupported secret key".to_string());
    }
    let data_dir = state.lock().unwrap().data_dir.clone();
    let install_id = if config_exists(&data_dir) {
        load_config_file(&data_dir).install_id
    } else {
        String::new()
    };
    set_secret(&install_id, &key, "");
    Ok(())
}

#[tauri::command]
async fn reset_all_settings(app: AppHandle, state: State<'_, ManagedState>) -> Result<Value, String> {
    stop_sidecar(&state);
    let data_dir = state.lock().unwrap().data_dir.clone();
    if config_exists(&data_dir) {
        let cfg = load_config_file(&data_dir);
        for k in SECRET_KEYS {
            set_secret(&cfg.install_id, k, "");
        }
    }
    let _ = fs::remove_dir_all(&data_dir);
    {
        let mut g = state.lock().unwrap();
        g.logs.clear();
        g.last_error_line = None;
        g.status = BotStatus {
            state: "stopped".into(),
            username: None,
            error: None,
        };
        let _ = app.emit("hf:status", g.status.clone());
    }
    spawn_sidecar(app.clone(), state.inner().clone());
    Ok(get_app_state(app, state))
}

#[tauri::command]
fn get_logs(state: State<ManagedState>) -> Vec<String> {
    state.lock().unwrap().logs.iter().cloned().collect()
}

#[tauri::command]
fn clear_logs(state: State<ManagedState>) {
    state.lock().unwrap().logs.clear();
}

#[tauri::command]
fn get_diagnostics(state: State<ManagedState>) -> Value {
    let win_ver = {
        let mut cmd = Command::new("cmd");
        cmd.args(["/c", "ver"]);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Windows".to_string())
    };
    let g = state.lock().unwrap();
    let cfg = load_config_file(&g.data_dir);
    let mut secrets: Vec<String> = SECRET_KEYS
        .iter()
        .map(|k| get_secret(&cfg.install_id, k))
        .filter(|s| s.trim().len() >= 4)
        .collect();
    if let Some(sess) = cfg.plain.get("TELEGRAM_SESSION").and_then(|v| v.as_str()) {
        if sess.trim().len() >= 4 {
            secrets.push(sess.trim().to_string());
        }
    }
    let redact = |s: &str| -> String {
        let mut out = s.to_string();
        for sec in &secrets {
            out = out.replace(sec, "***");
        }
        out
    };
    let logs: Vec<String> = g
        .logs
        .iter()
        .rev()
        .take(100)
        .cloned()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(|l| redact(&l))
        .collect();
    serde_json::json!({
        "appVersion": env!("CARGO_PKG_VERSION"),
        "windowsVersion": win_ver,
        "status": g.status,
        "logs": logs,
    })
}

#[tauri::command]
fn open_logs_folder(state: State<ManagedState>) {
    let logs_dir = state.lock().unwrap().data_dir.join("logs");
    let _ = fs::create_dir_all(&logs_dir);
    #[cfg(windows)]
    let _ = Command::new("explorer").arg(&logs_dir).spawn();
}

pub fn run() {
    let token: String = rand::thread_rng()
        .sample_iter(&rand::distributions::Alphanumeric)
        .take(32)
        .map(char::from)
        .collect();

    let shared: ManagedState = Arc::new(Mutex::new(SharedState {
        data_dir: get_data_dir(),
        control_token: token,
        control_port: None,
        sidecar: None,
        sidecar_stdin: None,
        #[cfg(windows)]
        job_handle: create_kill_on_close_job(),
        spawning_sidecar: false,
        status: BotStatus {
            state: "stopped".into(),
            username: None,
            error: None,
        },
        logs: VecDeque::with_capacity(300),
        shutting_down: false,
        quick_restarts: 0,
        last_start_at: None,
        last_error_line: None,
    }));

    let hidden = std::env::args().any(|a| a == "--hidden");
    let quit_mode = std::env::args().any(|a| a == "--quit");
    let shared_for_setup = shared.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if args.iter().any(|a| a == "--quit") {
                let st: State<ManagedState> = app.state();
                st.lock().unwrap().shutting_down = true;
                stop_sidecar(&st);
                app.exit(0);
                return;
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .manage(shared.clone())
        .setup(move |app| {
            if quit_mode {
                app.handle().exit(0);
                return Ok(());
            }
            let autostart_checked = app.autolaunch().is_enabled().unwrap_or(false);
            let open_i = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
            let toggle_i = MenuItem::with_id(app, "toggle", "Start / Stop bot", true, None::<&str>)?;
            let auto_i = CheckMenuItem::with_id(
                app,
                "autostart",
                "Launch at startup",
                true,
                autostart_checked,
                None::<&str>,
            )?;
            let logs_i = MenuItem::with_id(app, "logs", "Open logs folder", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;

            let menu = Menu::with_items(app, &[&open_i, &toggle_i, &auto_i, &logs_i, &quit_i])?;
            let state_tray = shared_for_setup.clone();
            let auto_item_clone = auto_i.clone();

            let app_icon = app.default_window_icon().cloned();
            let mut tray_builder = TrayIconBuilder::new();
            if let Some(ref ic) = app_icon {
                tray_builder = tray_builder.icon(ic.clone());
            }
            let _tray = tray_builder
                .menu(&menu)
                .tooltip("HELLFIRE")
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "open" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "toggle" => {
                        let st = state_tray.clone();
                        tauri::async_runtime::spawn(async move {
                            let cur = call_control_api(&st, "GET", "/status").await.ok();
                            let running = cur
                                .and_then(|v| v.get("state").and_then(|s| s.as_str()).map(|s| s == "running"))
                                .unwrap_or(false);
                            let _ = call_control_api(&st, "POST", if running { "/stop" } else { "/start" }).await;
                        });
                    }
                    "autostart" => {
                        let next = auto_item_clone.is_checked().unwrap_or(false);
                        let _ = set_autostart(app.clone(), next);
                    }
                    "logs" => {
                        let logs_dir = state_tray.lock().unwrap().data_dir.join("logs");
                        let _ = fs::create_dir_all(&logs_dir);
                        #[cfg(windows)]
                        let _ = Command::new("explorer").arg(&logs_dir).spawn();
                    }
                    "quit" => {
                        state_tray.lock().unwrap().shutting_down = true;
                        stop_sidecar(&state_tray);
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;

            if let Some(w) = app.get_webview_window("main") {
                if let Some(ref ic) = app_icon {
                    let _ = w.set_icon(ic.clone());
                }
                if !hidden {
                    let _ = w.show();
                }
            }

            spawn_sidecar(app.handle().clone(), shared_for_setup.clone());
            Ok(())
        })
        .on_window_event(move |window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state: State<ManagedState> = window.state();
                let data_dir = state.lock().unwrap().data_dir.clone();
                let cfg = load_config_file(&data_dir);
                if cfg.close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    state.lock().unwrap().shutting_down = true;
                    stop_sidecar(&state);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_app_state,
            get_status,
            get_metrics,
            start_bot,
            stop_bot,
            retry_connect,
            wifi_login,
            wifi_toggle_auto,
            list_media_library,
            open_media_folder,
            delete_media_folder,
            host_media_folder,
            stop_media_session,
            stop_all_media_sessions,
            open_data_folder,
            run_network_test,
            get_autostart,
            set_autostart,
            save_settings,
            save_and_restart,
            pick_folder,
            import_env_file,
            remove_secret,
            reset_all_settings,
            open_logs_folder,
            get_logs,
            clear_logs,
            get_diagnostics
        ])
        .run(tauri::generate_context!())
        .expect("error while running HELLFIRE Tauri application");
}
