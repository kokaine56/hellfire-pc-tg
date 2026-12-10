import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { Bot } from 'grammy';
import HttpsProxyAgentPkg from 'https-proxy-agent';

const AgentCtor = HttpsProxyAgentPkg.HttpsProxyAgent || HttpsProxyAgentPkg;

function maskToken(text, token) {
  let out = String(text ?? '');
  if (token && token.length >= 6) {
    out = out.split(token).join('***');
  }
  return out.replace(/bot\d{5,}:[A-Za-z0-9_-]+/g, 'bot***');
}

/**
 * Unwraps grammY HttpError / GrammyError chains (error.error, error.cause, error.cause.cause)
 * to extract the real underlying error code, message, method, and target host without leaking tokens.
 */
export function unwrapTelegramError(err, defaultHost = '', token = '') {
  const chain = [];
  const seen = new Set();
  const queue = [err];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);
    chain.push(cur);
    if (cur.error) queue.push(cur.error);
    if (cur.cause) queue.push(cur.cause);
  }

  let code = '';
  let detailMsg = '';
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const item = chain[i];
    if (!code && item?.code) code = String(item.code).toUpperCase();
    if (!detailMsg && item?.message && !/^Network request for /i.test(item.message)) {
      detailMsg = String(item.message);
    }
  }
  if (!detailMsg) {
    detailMsg = err instanceof Error ? err.message : String(err || 'Unknown error');
  }

  const status = err?.error_code ?? err?.status ?? err?.response?.statusCode ?? null;
  const method = err?.method ? String(err.method) : '';
  let host = defaultHost;
  try {
    if (err?.url) host = new URL(String(err.url)).host;
  } catch {
    host = defaultHost;
  }

  return {
    status,
    code,
    method,
    host,
    message: maskToken(detailMsg, token),
  };
}

/**
 * Runs a step-by-step network self-test to Telegram and returns formatted lines + summary.
 */
export async function runNetworkSelfTest({
  botToken = '',
  apiRoot = 'https://api.telegram.org',
  proxyUrl = '',
} = {}) {
  const lines = [];
  let parsed;
  try {
    parsed = new URL(apiRoot || 'https://api.telegram.org');
  } catch {
    parsed = new URL('https://api.telegram.org');
  }
  const host = parsed.hostname;
  const port = Number(parsed.port) || 443;
  const effectiveProxy = String(proxyUrl || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '').trim();

  let failedStep = null;
  let failedCode = '';
  let failedMsg = '';

  // 1. DNS lookup
  const dnsStart = Date.now();
  try {
    const addrs = await dns.promises.lookup(host, { all: true });
    const ips = addrs.map((a) => a.address).slice(0, 3).join(', ');
    lines.push(`✅ DNS lookup (${host}): ${ips} (${Date.now() - dnsStart}ms)`);
  } catch (err) {
    const u = unwrapTelegramError(err, host, botToken);
    failedStep = failedStep || 'dns';
    failedCode = failedCode || u.code;
    failedMsg = failedMsg || u.message;
    lines.push(`❌ DNS lookup (${host}): ${u.code || 'ERR'} ${u.message} (${Date.now() - dnsStart}ms)`);
  }

  // 2. TCP connect
  const tcpStart = Date.now();
  try {
    await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host, port, timeout: 5000 }, () => {
        sock.destroy();
        resolve();
      });
      sock.on('timeout', () => {
        sock.destroy(Object.assign(new Error('TCP connection timed out'), { code: 'ETIMEDOUT' }));
      });
      sock.on('error', reject);
    });
    lines.push(`✅ TCP connect (${host}:${port}): ok (${Date.now() - tcpStart}ms)`);
  } catch (err) {
    const u = unwrapTelegramError(err, host, botToken);
    failedStep = failedStep || 'tcp';
    failedCode = failedCode || u.code;
    failedMsg = failedMsg || u.message;
    lines.push(`❌ TCP connect (${host}:${port}): ${u.code || 'ERR'} ${u.message} (${Date.now() - tcpStart}ms)`);
  }

  // 3. TLS handshake
  const tlsStart = Date.now();
  try {
    await new Promise((resolve, reject) => {
      const sock = tls.connect({ host, port, servername: host, timeout: 5000 }, () => {
        const proto = sock.getProtocol?.() || 'TLS';
        sock.destroy();
        resolve(proto);
      });
      sock.on('timeout', () => {
        sock.destroy(Object.assign(new Error('TLS handshake timed out'), { code: 'ETIMEDOUT' }));
      });
      sock.on('error', reject);
    });
    lines.push(`✅ TLS handshake (${host}:${port}): ok (${Date.now() - tlsStart}ms)`);
  } catch (err) {
    const u = unwrapTelegramError(err, host, botToken);
    failedStep = failedStep || 'tls';
    failedCode = failedCode || u.code;
    failedMsg = failedMsg || u.message;
    lines.push(`❌ TLS handshake (${host}:${port}): ${u.code || 'CERT_ERR'} ${u.message} (${Date.now() - tlsStart}ms)`);
  }

  // 4. HTTPS GET /getMe
  const httpStart = Date.now();
  if (!botToken) {
    lines.push(`❌ HTTPS GET ${parsed.origin}/bot***/getMe: Missing BOT_TOKEN`);
    failedStep = failedStep || 'token';
    failedCode = failedCode || 'NO_TOKEN';
  } else {
    try {
      const agent = effectiveProxy ? new AgentCtor(effectiveProxy) : undefined;
      const resInfo = await new Promise((resolve, reject) => {
        const req = https.get(
          `${parsed.origin}/bot${botToken}/getMe`,
          { timeout: 6000, agent },
          (res) => {
            res.resume();
            resolve({ statusCode: res.statusCode });
          }
        );
        req.on('timeout', () => {
          req.destroy(Object.assign(new Error('HTTPS request timed out'), { code: 'ETIMEDOUT' }));
        });
        req.on('error', reject);
      });
      if (resInfo.statusCode === 200) {
        lines.push(`✅ HTTPS GET ${parsed.origin}/bot***/getMe: HTTP 200 (${Date.now() - httpStart}ms)`);
      } else if (resInfo.statusCode === 401) {
        failedStep = failedStep || 'http_401';
        failedCode = 'HTTP_401';
        lines.push(`❌ HTTPS GET ${parsed.origin}/bot***/getMe: HTTP 401 Unauthorized (${Date.now() - httpStart}ms)`);
      } else {
        failedStep = failedStep || 'http';
        failedCode = `HTTP_${resInfo.statusCode}`;
        lines.push(`❌ HTTPS GET ${parsed.origin}/bot***/getMe: HTTP ${resInfo.statusCode} (${Date.now() - httpStart}ms)`);
      }
    } catch (err) {
      const u = unwrapTelegramError(err, host, botToken);
      failedStep = failedStep || 'http';
      failedCode = failedCode || u.code;
      failedMsg = failedMsg || u.message;
      lines.push(`❌ HTTPS GET ${parsed.origin}/bot***/getMe: ${u.code || 'ERR'} ${u.message} (${Date.now() - httpStart}ms)`);
    }
  }

  // 5. Bot's own grammY client getMe
  const botStart = Date.now();
  if (botToken) {
    try {
      const clientOpts = { timeoutSeconds: 20 };
      if (parsed.origin !== 'https://api.telegram.org') {
        clientOpts.apiRoot = parsed.origin;
      }
      if (effectiveProxy) {
        clientOpts.baseFetchConfig = { agent: new AgentCtor(effectiveProxy) };
      }
      const testBot = new Bot(botToken, { client: clientOpts });
      const me = await testBot.api.getMe();
      lines.push(`✅ Bot client getMe: @${me.username} (${Date.now() - botStart}ms)`);
    } catch (err) {
      const u = unwrapTelegramError(err, host, botToken);
      failedStep = failedStep || 'bot_client';
      failedCode = failedCode || u.code || err?.name || 'ERR';
      failedMsg = failedMsg || u.message;
      lines.push(`❌ Bot client getMe: ${u.code || err?.name || 'ERR'} ${u.message} (${Date.now() - botStart}ms)`);
    }
  }

  // 6. Proxy setting
  lines.push(`ℹ️ Proxy setting: ${effectiveProxy || 'none (direct)'}`);

  // Summary
  let summary = 'Summary: Telegram API is reachable and bot token is valid.';
  if (failedStep === 'dns') {
    summary = `Summary: DNS lookup failed (${failedCode || 'ENOTFOUND'}) — check internet/DNS or captive portal login.`;
  } else if (failedStep === 'tcp') {
    summary = `Summary: Cannot reach ${host}:${port} (${failedCode || 'ETIMEDOUT'}) — network may be offline, blocked, or requires a Proxy URL.`;
  } else if (failedStep === 'tls') {
    summary = `Summary: TLS certificate verification failed (${failedCode}) — network may be intercepting HTTPS (captive portal or corporate proxy).`;
  } else if (failedStep === 'http_401') {
    summary = 'Summary: Bot token is invalid (HTTP 401) — check BOT_TOKEN in Settings.';
  } else if (failedStep === 'token') {
    summary = 'Summary: BOT_TOKEN is missing — enter it in Settings.';
  } else if (failedStep === 'bot_client') {
    summary = `Summary: Bot HTTP client failed (${failedCode || failedMsg}) — check client/AbortSignal bundling.`;
  } else if (failedStep === 'http') {
    summary = `Summary: HTTPS request to Telegram failed (${failedCode || failedMsg}).`;
  }
  lines.push(summary);

  return { ok: !failedStep, lines, summary };
}
