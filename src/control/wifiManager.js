import { execFile } from 'node:child_process';
import https from 'node:https';
import http from 'node:http';
import os from 'node:os';
import { getLogFilePath, rotateLogAndAppend } from '../paths.js';

const CONNECTIVITY_ENDPOINTS = [
  { url: 'http://connectivitycheck.gstatic.com/generate_204', expect204: true, label: 'gstatic' },
  { url: 'http://conn-service-in-04.allawnos.com/generate204', expect204: true, label: 'allawnos' },
  { url: 'https://api.telegram.org', expect204: false, label: 'telegram' },
];
const TELEGRAM_CHECK_URL = 'https://api.telegram.org';
const KEEP_ALIVE_INTERVAL_MS = 180_000; // Matches portal JS: liveReqTimeInJS = 180
const ONLINE_POLL_MS = 10_000;
const FIRST_OFFLINE_RETRY_SEC = 10;
const SUBSEQUENT_OFFLINE_RETRY_SEC = 20;
const IP_WAIT_TIMEOUT_MS = 15_000;
const CHECK_TIMEOUT_MS = 5_000;

function extractXmlTag(xml, tag) {
  const re = new RegExp(`<${tag}>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))</${tag}>`, 'i');
  const match = String(xml ?? '').match(re);
  return (match?.[1] ?? match?.[2] ?? '').trim();
}

function logWifi(msg) {
  try {
    rotateLogAndAppend(getLogFilePath('wifi.log'), `[WiFi] ${msg}`);
  } catch {}
}

function runNetsh(args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile('netsh', args, { windowsHide: true, timeout }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

function sanitizeSsid(raw) {
  return String(raw ?? '').replace(/[\x00-\x1f\x7f"']/g, '').trim();
}

function sanitizePortalResponse(raw, password = '') {
  let text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (password) {
    text = text.split(password).join('***');
  }
  return text.length > 300 ? `${text.slice(0, 300)}...` : text;
}

function classifyPortalError(err) {
  const code = String(err?.code || '').toUpperCase();
  const msg = err instanceof Error ? err.message : String(err || 'Portal error');
  if (code === 'ETIMEDOUT' || /timed out/i.test(msg)) return 'Portal request timed out';
  if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)) {
    return 'Portal unreachable';
  }
  if (code.startsWith('CERT_') || /SSL|TLS|certificate|UNABLE_TO_VERIFY/i.test(msg)) {
    return 'Portal TLS error';
  }
  return msg;
}

function hasValidIpv4() {
  const ifaces = os.networkInterfaces();
  const wifiIps = [];
  const otherIps = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!Array.isArray(addrs)) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.')) continue;
      if (/wi-?fi|wlan|wireless/i.test(name)) {
        wifiIps.push(addr.address);
      } else {
        otherIps.push(addr.address);
      }
    }
  }
  return wifiIps.length > 0 ? wifiIps[0] : otherIps[0] || null;
}

export function parseNetshNetworks(stdout) {
  const networks = new Map();
  let currentSsid = null;
  let currentAuth = '';

  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    const ssidMatch = line.match(/^SSID\s+\d+\s*:\s*(.*)$/i);
    if (ssidMatch) {
      const name = sanitizeSsid(ssidMatch[1]);
      currentSsid = name || null;
      currentAuth = '';
      if (currentSsid && !networks.has(currentSsid)) {
        networks.set(currentSsid, { ssid: currentSsid, signalPct: 0, isOpen: false });
      }
      continue;
    }
    if (!currentSsid) continue;

    const authMatch = line.match(/^Authentication\s*:\s*(.+)$/i);
    if (authMatch) {
      currentAuth = authMatch[1].trim();
      const entry = networks.get(currentSsid);
      if (entry && /^open$/i.test(currentAuth)) {
        entry.isOpen = true;
      }
      continue;
    }

    const sigMatch = line.match(/^Signal\s*:\s*(\d+)%/i);
    if (sigMatch) {
      const pct = Number(sigMatch[1]) || 0;
      const entry = networks.get(currentSsid);
      if (entry && pct > entry.signalPct) {
        entry.signalPct = pct;
      }
    }
  }

  return Array.from(networks.values()).sort((a, b) => b.signalPct - a.signalPct);
}

/**
 * Manages Sophos/Cyberoam hostel Wi-Fi captive portal login,
 * 4-part connectivity checks (wifiConnected, portalLoginNeeded, internetReachable, telegramReachable),
 * Windows WLAN scanning & reconnection, 180s keep-alive, and 10-check stability switching.
 */
export class WifiManager {
  constructor({
    portalUrl = 'https://192.168.28.1:8090',
    ssid = '',
    username = '',
    password = '',
    autoLogin = true,
    notificationEngine = null,
    taskManager = null,
    store = null,
  } = {}) {
    this.store = store;
    const savedWifi = this.store?.get('wifi');
    this.autoLogin =
      typeof savedWifi?.autoLogin === 'boolean' ? savedWifi.autoLogin : autoLogin;
    this.lastWorkingSsid = sanitizeSsid(savedWifi?.lastWorkingSsid || '');
    if (this.store && savedWifi === undefined) {
      this.store.set('wifi', { autoLogin: this.autoLogin, lastWorkingSsid: this.lastWorkingSsid });
    }

    this.notificationEngine = notificationEngine;
    this.taskManager = taskManager;
    this.portalAgent = new https.Agent({ rejectUnauthorized: false });

    this.state = 'unknown'; // 'online' | 'logged_in' | 'connecting' | 'logging_in' | 'login_required' | 'unstable' | 'offline' | 'unknown'
    this.wifiConnected = false;
    this.portalLoginNeeded = false;
    this.internetReachable = false;
    this.telegramReachable = false;
    this.stable = false;
    this.recentChecks = [];
    this.connectedSsid = null;
    this.connectingSsid = null;
    this.attemptIndex = 0;
    this.totalNetworks = 0;
    this.lastAttemptOutcome = null;
    this.lastLoginAt = null;
    this.lastKeepAliveAt = null;
    this.lastError = null;
    this.lastReason = null;
    this.keepAliveTimer = null;
    this.loopTimer = null;
    this.loopRunning = false;
    this.isReconnecting = false;
    this.credentialError = false;
    this.offlineRound = 0;
    this.nextRetryAt = 0;
    this.unstableSsidToSkip = null;

    this.updateConfig({ portalUrl, ssid, username, password });
  }

  updateConfig({ portalUrl, ssid, username, password, autoLogin } = {}) {
    if (portalUrl !== undefined) {
      const nextUrl = String(portalUrl || 'https://192.168.28.1:8090').trim().replace(/\/+$/, '');
      try {
        const parsed = new URL(nextUrl);
        this.portalUrl = parsed.toString().replace(/\/+$/, '');
        this.portalHost = parsed.host;
      } catch {
        this.portalUrl = 'https://192.168.28.1:8090';
        this.portalHost = '192.168.28.1:8090';
      }
    }
    if (ssid !== undefined) {
      this.ssid = sanitizeSsid(ssid);
    }
    if (username !== undefined) {
      this.username = String(username ?? '').trim();
    }
    if (password !== undefined) {
      this.password = String(password ?? '');
    }
    if (typeof autoLogin === 'boolean') {
      this.autoLogin = autoLogin;
      this.#persistWifiStore();
    }
    this.credentialError = false;
  }

  #persistWifiStore() {
    if (!this.store) return;
    this.store.set('wifi', {
      autoLogin: this.autoLogin,
      lastWorkingSsid: this.lastWorkingSsid || '',
    });
  }

  async #probeEndpoint(endpoint) {
    const t0 = Date.now();
    try {
      const res = await fetch(endpoint.url, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      const latencyMs = Date.now() - t0;
      const isRedirect = res.status >= 300 && res.status < 400;
      let isPortalPage = false;

      if (endpoint.expect204) {
        if (res.status === 204) {
          logWifi(`Check ${endpoint.url} -> HTTP 204 OK (${latencyMs}ms)`);
          return { ok: true, portalRedirect: false, statusCode: 204, latencyMs };
        }
        if (isRedirect) {
          logWifi(`Check ${endpoint.url} -> HTTP ${res.status} redirect (portal login needed, ${latencyMs}ms)`);
          return { ok: false, portalRedirect: true, statusCode: res.status, latencyMs };
        }
        if (res.status === 200) {
          const body = await res.text().catch(() => '');
          isPortalPage = /<html|<form|login|captive|sophos|cyberoam/i.test(body);
          logWifi(`Check ${endpoint.url} -> HTTP 200 ${isPortalPage ? '(portal login page)' : '(unexpected body)'} (${latencyMs}ms)`);
          return { ok: false, portalRedirect: isPortalPage, statusCode: 200, latencyMs };
        }
        logWifi(`Check ${endpoint.url} -> HTTP ${res.status} (${latencyMs}ms)`);
        return { ok: false, portalRedirect: false, statusCode: res.status, latencyMs };
      }

      // Non-204 endpoint (api.telegram.org)
      if (res.status >= 200 && res.status < 300) {
        logWifi(`Check ${endpoint.url} -> HTTP ${res.status} OK (${latencyMs}ms)`);
        return { ok: true, portalRedirect: false, statusCode: res.status, latencyMs };
      }
      if (isRedirect) {
        logWifi(`Check ${endpoint.url} -> HTTP ${res.status} redirect (portal login needed, ${latencyMs}ms)`);
        return { ok: false, portalRedirect: true, statusCode: res.status, latencyMs };
      }
      logWifi(`Check ${endpoint.url} -> HTTP ${res.status} (${latencyMs}ms)`);
      return { ok: false, portalRedirect: false, statusCode: res.status, latencyMs };
    } catch (err) {
      const latencyMs = Date.now() - t0;
      const code = err?.cause?.code || err?.code || err?.name || 'ERR';
      const msg = err instanceof Error ? err.message : String(err);
      logWifi(`Check ${endpoint.url} -> FAILED (${code}: ${msg}, ${latencyMs}ms)`);
      return { ok: false, portalRedirect: false, statusCode: null, latencyMs, errorCode: String(code) };
    }
  }

  /**
   * Runs the 4 separate Wi-Fi & internet checks:
   * 1) wifiConnected (valid IPv4), 2) portalLoginNeeded (redirect/login page),
   * 3) internetReachable (any of the 3 endpoints passes), 4) telegramReachable.
   */
  async checkConnectivity() {
    const iface = await this.#inspectWlanInterfaces();
    const ip = hasValidIpv4();
    this.wifiConnected = Boolean(ip && (process.platform !== 'win32' || iface.connectedSsid || ip));
    if (iface.connectedSsid) {
      this.connectedSsid = iface.connectedSsid;
    }

    if (!this.wifiConnected) {
      this.portalLoginNeeded = false;
      this.internetReachable = false;
      this.telegramReachable = false;
      this.stable = false;
      if (this.state !== 'connecting' && this.state !== 'logging_in') {
        this.state = 'offline';
        this.lastReason = iface.radioOff ? 'Wi-Fi is turned off' : 'No Wi-Fi IP address';
      }
      logWifi(`Adapter check -> wifiConnected=false (${this.lastReason})`);
      return {
        online: false,
        wifiConnected: false,
        portalLoginNeeded: false,
        internetReachable: false,
        telegramReachable: false,
        statusCode: null,
      };
    }

    // Probe connectivity endpoints; pass as soon as any one succeeds, and also track Telegram specifically
    let anyInternetOk = false;
    let portalDetected = false;
    let telegramOk = false;
    let lastStatus = null;

    const results = await Promise.all(
      CONNECTIVITY_ENDPOINTS.map(async (ep) => {
        const res = await this.#probeEndpoint(ep);
        return { ep, res };
      })
    );

    for (const { ep, res } of results) {
      if (res.statusCode) lastStatus = res.statusCode;
      if (res.ok) anyInternetOk = true;
      if (res.portalRedirect) portalDetected = true;
      if (ep.url === TELEGRAM_CHECK_URL && res.ok) telegramOk = true;
    }

    this.internetReachable = anyInternetOk;
    this.telegramReachable = telegramOk;
    this.portalLoginNeeded = !anyInternetOk && portalDetected;

    this.recentChecks.push({ ok: anyInternetOk });
    if (this.recentChecks.length > 10) this.recentChecks.shift();
    const failedCount = this.recentChecks.filter((c) => !c.ok).length;

    if (anyInternetOk) {
      this.stable = failedCount < 3;
      this.state = this.keepAliveTimer ? 'logged_in' : 'online';
      this.offlineRound = 0;
      this.nextRetryAt = 0;
      this.credentialError = false;
      this.lastError = null;
      this.lastReason = this.connectedSsid ? `Connected to ${this.connectedSsid}` : 'Internet reachable';
      if (this.connectedSsid && this.lastWorkingSsid !== this.connectedSsid) {
        this.lastWorkingSsid = this.connectedSsid;
        this.#persistWifiStore();
      }
      return {
        online: true,
        wifiConnected: true,
        portalLoginNeeded: false,
        internetReachable: true,
        telegramReachable: telegramOk,
        statusCode: lastStatus,
      };
    }

    if (this.portalLoginNeeded) {
      this.stable = false;
      if (this.state !== 'logging_in' && this.state !== 'connecting') {
        this.state = 'login_required';
        this.lastReason = 'Portal login needed';
      }
      return {
        online: false,
        wifiConnected: true,
        portalLoginNeeded: true,
        internetReachable: false,
        telegramReachable: false,
        statusCode: lastStatus,
      };
    }

    if (failedCount >= 3 && this.connectedSsid) {
      this.unstableSsidToSkip = this.connectedSsid;
    }
    this.stable = false;
    if (this.state !== 'logging_in' && this.state !== 'connecting') {
      this.state = failedCount >= 3 ? 'unstable' : 'offline';
      this.lastReason = failedCount >= 3 ? `Unstable (${failedCount}/10 failed)` : 'Internet unreachable';
    }
    return {
      online: false,
      wifiConnected: true,
      portalLoginNeeded: false,
      internetReachable: false,
      telegramReachable: false,
      statusCode: lastStatus,
    };
  }

  async #inspectWlanInterfaces() {
    if (process.platform !== 'win32') return { supported: false, radioOff: false, connectedSsid: null };
    const { ok, stdout } = await runNetsh(['wlan', 'show', 'interfaces']);
    if (!ok || !stdout) return { supported: true, radioOff: false, connectedSsid: null };
    const radioOff = /Radio status[\s\S]*?Hardware Off|Software Off|There is no wireless interface|Wi-Fi is turned off/i.test(stdout);
    const isConnected = /^\s*State\s*:\s*connected/im.test(stdout);
    const ssidMatch = stdout.match(/^\s*SSID\s*:\s*(.+)$/im);
    const connectedSsid = isConnected && ssidMatch ? sanitizeSsid(ssidMatch[1]) : null;
    return { supported: true, radioOff, connectedSsid };
  }

  async #getSavedProfiles() {
    if (process.platform !== 'win32') return [];
    const profRes = await runNetsh(['wlan', 'show', 'profiles']);
    const profiles = [];
    for (const line of profRes.stdout.split(/\r?\n/)) {
      const m = line.match(/All User Profile\s*:\s*(.+)$/i);
      if (m) profiles.push(m[1].trim());
    }
    return profiles;
  }

  async #scanVisibleNetworks() {
    if (process.platform !== 'win32') return [];
    const res = await runNetsh(['wlan', 'show', 'networks', 'mode=bssid']);
    if (!res.ok || !res.stdout) return [];
    return parseNetshNetworks(res.stdout);
  }

  async #connectToNetwork(candidate, profiles) {
    if (process.platform !== 'win32') return { ok: true, reason: null };

    const info = await this.#inspectWlanInterfaces();
    if (info.radioOff) {
      return { ok: false, reason: 'Wi-Fi is turned off' };
    }
    if (
      info.connectedSsid &&
      info.connectedSsid.toLowerCase() === candidate.ssid.toLowerCase() &&
      hasValidIpv4()
    ) {
      this.connectedSsid = info.connectedSsid;
      this.wifiConnected = true;
      return { ok: true, reason: null };
    }

    const matchedProfile = profiles.find(
      (p) => p.toLowerCase() === candidate.ssid.toLowerCase()
    );
    const args = matchedProfile
      ? ['wlan', 'connect', `name=${matchedProfile}`, `ssid=${candidate.ssid}`]
      : ['wlan', 'connect', `ssid=${candidate.ssid}`];

    logWifi(
      `Connecting to "${candidate.ssid}" (${matchedProfile ? `profile "${matchedProfile}"` : 'open network'})...`
    );
    const connCmd = await runNetsh(args);
    if (!connCmd.ok && !matchedProfile && !candidate.isOpen) {
      return { ok: false, reason: 'No saved profile' };
    }

    const deadline = Date.now() + IP_WAIT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1200));
      const cur = await this.#inspectWlanInterfaces();
      if (cur.radioOff) return { ok: false, reason: 'Wi-Fi is turned off' };
      const ip = hasValidIpv4();
      if (cur.connectedSsid && cur.connectedSsid.toLowerCase() === candidate.ssid.toLowerCase() && ip) {
        this.connectedSsid = cur.connectedSsid;
        this.wifiConnected = true;
        logWifi(`Associated with "${cur.connectedSsid}" (IP ${ip})`);
        return { ok: true, reason: null };
      }
    }
    return { ok: false, reason: 'No IP address (15s timeout)' };
  }

  async #buildCandidates() {
    const info = await this.#inspectWlanInterfaces();
    if (info.radioOff) {
      return { radioOff: true, candidates: [], profiles: [] };
    }
    const [visible, profiles] = await Promise.all([
      this.#scanVisibleNetworks(),
      this.#getSavedProfiles(),
    ]);

    const visibleMap = new Map(visible.map((v) => [v.ssid.toLowerCase(), v]));
    const profileSet = new Set(profiles.map((p) => p.toLowerCase()));
    const seen = new Set();
    const candidates = [];

    const addCandidate = (ssid, fallbackOpen = false) => {
      const clean = sanitizeSsid(ssid);
      if (!clean) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      const vis = visibleMap.get(key);
      const hasProfile = profileSet.has(key);
      const isOpen = vis?.isOpen || fallbackOpen;
      if (!hasProfile && !isOpen && clean !== this.ssid) return;
      seen.add(key);
      candidates.push({
        ssid: vis?.ssid || clean,
        signalPct: vis?.signalPct ?? 0,
        isOpen,
        hasProfile,
      });
    };

    if (this.ssid && visibleMap.has(this.ssid.toLowerCase())) {
      addCandidate(this.ssid, false);
    }
    if (this.lastWorkingSsid && this.lastWorkingSsid.toLowerCase() !== (this.unstableSsidToSkip || '').toLowerCase()) {
      addCandidate(this.lastWorkingSsid, false);
    }
    if (this.ssid) {
      addCandidate(this.ssid, false);
    }
    for (const net of visible) {
      if (this.unstableSsidToSkip && net.ssid.toLowerCase() === this.unstableSsidToSkip.toLowerCase()) {
        continue;
      }
      addCandidate(net.ssid, net.isOpen);
    }
    if (this.unstableSsidToSkip) {
      addCandidate(this.unstableSsidToSkip, false);
    }

    return { radioOff: false, candidates, profiles };
  }

  /**
   * Sends the portal login request (POST /login.xml, mode=191) and starts keep-alive on success.
   * Logs the portal URL used and the sanitized response text (never the password).
   */
  async wifiLogin() {
    if (!this.username || !this.password) {
      const reason = 'Wi-Fi username or password is not configured.';
      this.lastError = reason;
      this.lastReason = reason;
      logWifi(`Login skipped: ${reason}`);
      return { success: false, message: reason, kind: 'config' };
    }

    this.state = 'logging_in';
    const loginEndpoint = `${this.portalUrl}/login.xml`;
    const body =
      `mode=191&username=${encodeURIComponent(this.username)}` +
      `&password=${encodeURIComponent(this.password)}` +
      `&a=${Date.now()}&producttype=0`;

    logWifi(`Sending portal login to ${loginEndpoint} (username="${this.username}", password=set)`);

    try {
      const rawResponse = await this.#portalRequest('/login.xml', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: this.portalUrl,
          Referer: `${this.portalUrl}/`,
        },
        body,
      });

      const status = extractXmlTag(rawResponse, 'status').toUpperCase();
      const rawMsg = extractXmlTag(rawResponse, 'message').replace(/\{username\}/g, this.username);
      const cleanResp = sanitizePortalResponse(rawResponse, this.password);
      logWifi(`Portal response from ${loginEndpoint}: status="${status || 'none'}" message="${rawMsg || cleanResp || 'empty'}"`);

      if (status === 'LIVE' || /already\s+logged\s+in|signed\s+in|successfully\s+logged\s+in/i.test(rawMsg || cleanResp)) {
        this.lastLoginAt = new Date();
        this.lastError = null;
        this.portalLoginNeeded = false;
        this.credentialError = false;
        this.#startKeepAlive();
        return { success: true, message: 'Connected', kind: 'ok' };
      }

      if (/invalid\s*(user|password|credentials)|wrong\s*(user|password)|authentication\s*failed/i.test(rawMsg || cleanResp)) {
        const reason = 'Failed: wrong password';
        this.state = 'login_required';
        this.credentialError = true;
        this.lastError = reason;
        this.lastReason = reason;
        return { success: false, message: reason, kind: 'bad_creds' };
      }

      if (/maximum\s*login\s*limit|max.*limit\s*reached/i.test(rawMsg || cleanResp)) {
        const reason = 'Failed: login limit reached';
        this.state = 'login_required';
        this.lastError = reason;
        this.lastReason = reason;
        return { success: false, message: reason, kind: 'max_limit' };
      }

      const reason = rawMsg || cleanResp || `Portal rejected login (${status || 'unknown'})`;
      this.state = 'login_required';
      this.lastError = reason;
      this.lastReason = reason;
      return { success: false, message: reason, kind: 'portal' };
    } catch (err) {
      const reason = classifyPortalError(err);
      this.state = 'offline';
      this.lastError = reason;
      this.lastReason = reason;
      logWifi(`Portal login error (${loginEndpoint}): ${reason}`);
      return { success: false, message: reason, kind: 'network' };
    }
  }

  async wifiLogout() {
    this.stopKeepAlive();
    this.stable = false;
    this.internetReachable = false;
    this.telegramReachable = false;
    if (!this.username) {
      this.state = 'login_required';
      return { success: true, message: 'Keep-alive stopped.' };
    }

    const body =
      `mode=193&username=${encodeURIComponent(this.username)}` +
      `&a=${Date.now()}&producttype=0`;

    try {
      const xml = await this.#portalRequest('/logout.xml', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: this.portalUrl,
          Referer: `${this.portalUrl}/`,
        },
        body,
      });
      const msg = extractXmlTag(xml, 'message') || 'Logged out.';
      this.state = 'login_required';
      return { success: true, message: msg };
    } catch (err) {
      this.state = 'login_required';
      return { success: false, message: classifyPortalError(err) };
    }
  }

  /**
   * Checks connectivity; if portal login is needed, logs in immediately;
   * if offline or unstable (3+ failures in last 10 checks), scans & tries networks one by one.
   */
  async checkAndAutoReconnect({ force = false } = {}) {
    if (this.isReconnecting) {
      return { status: 'ok', summary: 'Wi-Fi reconnect in progress' };
    }

    const conn = await this.checkConnectivity();
    if (conn.online) {
      this.unstableSsidToSkip = null;
      await this.notificationEngine?.resolve(
        'wifi:disconnected',
        'Wi-Fi connection restored and online.'
      );
      await this.notificationEngine?.resolve(
        'wifi:login_failed',
        'Wi-Fi portal login recovered.'
      );
      return { status: 'ok', summary: `Online on ${this.connectedSsid || 'Wi-Fi'}` };
    }

    if (!force && (!this.autoLogin || this.credentialError)) {
      return {
        status: 'alert',
        summary: this.credentialError
          ? 'Failed: wrong password'
          : this.portalLoginNeeded
            ? 'Portal login needed (auto-login OFF)'
            : 'Offline (auto-login OFF)',
      };
    }
    if (!force && this.nextRetryAt > Date.now()) {
      const waitSec = Math.ceil((this.nextRetryAt - Date.now()) / 1000);
      return { status: 'alert', summary: `${this.lastReason || 'Offline'} · retry in ${waitSec}s` };
    }

    this.isReconnecting = true;
    try {
      // If Wi-Fi is already connected and portal login is needed, log in on current network first
      if (conn.wifiConnected && conn.portalLoginNeeded) {
        const loginRes = await this.wifiLogin();
        if (loginRes.success) {
          const verify = await this.checkConnectivity();
          if (verify.online) {
            return { status: 'ok', summary: `Online on ${this.connectedSsid || 'Wi-Fi'}` };
          }
        } else if (loginRes.kind === 'bad_creds') {
          return { status: 'alert', summary: loginRes.message };
        }
      }

      const { radioOff, candidates, profiles } = await this.#buildCandidates();
      if (radioOff) {
        this.state = 'offline';
        this.lastError = 'Wi-Fi is turned off';
        this.lastReason = 'Wi-Fi is turned off';
        this.#scheduleRetryDelay();
        return { status: 'alert', summary: this.lastReason };
      }

      if (process.platform === 'win32' && candidates.length === 0) {
        const directRes = await this.wifiLogin();
        if (directRes.success) {
          const verify = await this.checkConnectivity();
          if (verify.online) {
            return { status: 'ok', summary: 'Connected' };
          }
        }
        this.state = 'offline';
        this.lastError = directRes.message || 'No usable Wi-Fi networks found';
        this.lastReason = this.lastError;
        this.#scheduleRetryDelay();
        return { status: 'alert', summary: this.lastReason };
      }

      const listToTry = candidates.length > 0 ? candidates : [{ ssid: this.ssid || 'Current', signalPct: 0, isOpen: true }];
      this.totalNetworks = listToTry.length;
      let lastAttemptReason = 'Internet unreachable';

      for (let i = 0; i < listToTry.length; i++) {
        const candidate = listToTry[i];
        this.state = 'connecting';
        this.connectingSsid = candidate.ssid;
        this.attemptIndex = i + 1;
        this.lastAttemptOutcome = null;
        this.lastReason = `Trying ${candidate.ssid} (${i + 1} of ${listToTry.length})`;

        const wlanRes = await this.#connectToNetwork(candidate, profiles);
        if (!wlanRes.ok) {
          lastAttemptReason = wlanRes.reason || 'No IP address';
          this.lastAttemptOutcome = lastAttemptReason;
          logWifi(`${candidate.ssid}: ${lastAttemptReason}`);
          continue;
        }

        const netCheck = await this.checkConnectivity();
        if (netCheck.online) {
          this.connectingSsid = null;
          this.recentChecks = [{ ok: true }];
          this.unstableSsidToSkip = null;
          await this.notificationEngine?.resolve('wifi:disconnected', 'Wi-Fi reconnected and online.');
          await this.notificationEngine?.resolve('wifi:login_failed', 'Wi-Fi portal login recovered.');
          return { status: 'ok', summary: `Online on ${candidate.ssid}` };
        }

        if (netCheck.portalLoginNeeded || netCheck.wifiConnected) {
          const loginRes = await this.wifiLogin();
          if (loginRes.success) {
            const verify = await this.checkConnectivity();
            if (verify.online) {
              this.connectingSsid = null;
              this.recentChecks = [{ ok: true }];
              this.unstableSsidToSkip = null;
              await this.notificationEngine?.resolve('wifi:disconnected', 'Wi-Fi reconnected and online.');
              await this.notificationEngine?.resolve('wifi:login_failed', 'Wi-Fi portal login recovered.');
              return { status: 'ok', summary: `Online on ${candidate.ssid}` };
            }
          } else {
            lastAttemptReason = loginRes.message || 'Portal login failed';
            this.lastAttemptOutcome = lastAttemptReason;
            if (loginRes.kind === 'bad_creds') {
              break;
            }
          }
        }
      }

      this.connectingSsid = null;
      this.state = this.portalLoginNeeded ? 'login_required' : 'offline';
      this.lastError = lastAttemptReason;
      this.lastReason = lastAttemptReason;
      if (!this.credentialError) {
        this.#scheduleRetryDelay();
      } else {
        this.nextRetryAt = 0;
      }
      logWifi(`Reconnect round finished: ${lastAttemptReason}`);
      return { status: 'alert', summary: lastAttemptReason };
    } finally {
      this.connectingSsid = null;
      this.isReconnecting = false;
      this.#scheduleNextLoopTick();
    }
  }

  #scheduleRetryDelay() {
    const delaySec = this.offlineRound === 0 ? FIRST_OFFLINE_RETRY_SEC : SUBSEQUENT_OFFLINE_RETRY_SEC;
    this.offlineRound += 1;
    this.nextRetryAt = Date.now() + delaySec * 1000;
    return delaySec;
  }

  startLoop() {
    if (this.loopRunning) return;
    this.loopRunning = true;
    void this.checkAndAutoReconnect();
  }

  #scheduleNextLoopTick() {
    if (!this.loopRunning) return;
    if (this.loopTimer) {
      clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
    const isOnline = this.wifiConnected && this.internetReachable;
    const intervalMs = isOnline
      ? ONLINE_POLL_MS
      : Math.max(2000, this.nextRetryAt > Date.now() ? this.nextRetryAt - Date.now() : FIRST_OFFLINE_RETRY_SEC * 1000);
    this.loopTimer = setTimeout(() => {
      void this.checkAndAutoReconnect();
    }, intervalMs);
    this.loopTimer.unref?.();
  }

  async triggerNow() {
    this.credentialError = false;
    this.nextRetryAt = 0;
    return this.checkAndAutoReconnect({ force: true });
  }

  toggleAutoLogin() {
    this.autoLogin = !this.autoLogin;
    if (this.autoLogin) {
      this.credentialError = false;
      this.offlineRound = 0;
      this.nextRetryAt = 0;
    }
    this.#persistWifiStore();
    return this.autoLogin;
  }

  stopKeepAlive() {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  stop() {
    this.loopRunning = false;
    if (this.loopTimer) {
      clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
    this.stopKeepAlive();
  }

  getStatus() {
    const nextRetryInSec =
      this.nextRetryAt > Date.now() ? Math.max(1, Math.ceil((this.nextRetryAt - Date.now()) / 1000)) : 0;
    return {
      state: this.state,
      wifiConnected: this.wifiConnected,
      portalLoginNeeded: this.portalLoginNeeded,
      internetReachable: this.internetReachable,
      telegramReachable: this.telegramReachable,
      stable: this.stable,
      ssid: this.ssid,
      connectedSsid: this.connectedSsid,
      connectingSsid: this.connectingSsid,
      attemptIndex: this.attemptIndex,
      totalNetworks: this.totalNetworks,
      lastAttemptOutcome: this.lastAttemptOutcome,
      lastWorkingSsid: this.lastWorkingSsid,
      autoLogin: this.autoLogin,
      keepAliveActive: Boolean(this.keepAliveTimer),
      usernameSet: Boolean(this.username),
      passwordSet: Boolean(this.password),
      lastLoginAt: this.lastLoginAt,
      lastKeepAliveAt: this.lastKeepAliveAt,
      lastError: this.lastError,
      lastReason: this.lastReason,
      nextRetryInSec,
      credentialError: this.credentialError,
      portalUrl: this.portalUrl,
    };
  }

  #startKeepAlive() {
    this.stopKeepAlive();
    this.keepAliveTimer = setInterval(() => {
      void this.#sendKeepAlive();
    }, KEEP_ALIVE_INTERVAL_MS);
    this.keepAliveTimer.unref?.();
  }

  async #sendKeepAlive() {
    if (!this.username) return;
    try {
      const qs =
        `mode=192&username=${encodeURIComponent(this.username.toLowerCase())}` +
        `&a=${Date.now()}&producttype=0`;
      const xml = await this.#portalRequest(`/live?${qs}`, { method: 'GET' });
      const ack = extractXmlTag(xml, 'ack').toLowerCase();
      this.lastKeepAliveAt = new Date();

      if (ack === 'nack' || ack === 'login_again') {
        this.stopKeepAlive();
        this.portalLoginNeeded = true;
        this.state = 'login_required';
        logWifi('Keep-alive rejected by portal; triggering immediate re-login.');
        void this.checkAndAutoReconnect({ force: true });
      }
    } catch (err) {
      logWifi(`Keep-alive failed (${classifyPortalError(err)}); triggering immediate check.`);
      this.stopKeepAlive();
      void this.checkAndAutoReconnect({ force: true });
    }
  }

  #portalRequest(pathName, { method = 'GET', headers = {}, body = null } = {}) {
    const targetUrl = new URL(`${this.portalUrl}${pathName}`);
    if (targetUrl.host !== this.portalHost) {
      return Promise.reject(new Error('Refused TLS bypass for non-portal host.'));
    }

    const transport = targetUrl.protocol === 'https:' ? https : http;
    const options = {
      method,
      headers: {
        ...headers,
        ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}),
      },
      agent: targetUrl.protocol === 'https:' ? this.portalAgent : undefined,
      timeout: 6000,
    };

    return new Promise((resolve, reject) => {
      const req = transport.request(targetUrl, options, (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(`Portal HTTP ${res.statusCode}`));
            return;
          }
          resolve(data);
        });
      });

      req.on('timeout', () => {
        req.destroy(Object.assign(new Error('Portal request timed out'), { code: 'ETIMEDOUT' }));
      });
      req.on('error', reject);

      if (body) req.write(body);
      req.end();
    });
  }
}
