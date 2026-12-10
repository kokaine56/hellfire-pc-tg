import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const targets = [
  path.join(root, 'dist-sidecar', 'core.cjs'),
  path.join(root, 'src-tauri', 'resources'),
];

const FORBIDDEN_FILES = [/^\.env(\..+)?$/i, /\.session$/i];
const FORBIDDEN_DIRS = new Set(['data', 'logs']);
const BOT_TOKEN_RE = /\b\d{6,}:[A-Za-z0-9_-]{30,}\b/g;
const API_HASH_ASSIGN_RE = /(?:TELEGRAM_API_HASH|apiHash)\s*[:=]\s*['"`][0-9a-f]{32}['"`]/gi;

// Also check against any local .env secret values so they can never leak into the build
const localEnvSecrets = [];
const envPath = path.join(root, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(BOT_TOKEN|TELEGRAM_API_HASH|WIFI_PASSWORD)\s*=\s*(.+)$/);
    if (m) {
      const val = m[2].trim().replace(/^['"]+|['"]+$/g, '');
      if (val.length >= 8 && !val.includes('your_')) {
        localEnvSecrets.push({ key: m[1], val });
      }
    }
  }
}

function scanFile(filePath) {
  const name = path.basename(filePath);
  if (FORBIDDEN_FILES.some((re) => re.test(name))) {
    throw new Error(`Forbidden secret/session file in bundle: ${filePath}`);
  }
  const ext = path.extname(name).toLowerCase();
  if (['.exe', '.dll', '.woff2', '.png', '.ico'].includes(ext)) return;

  const text = fs.readFileSync(filePath, 'utf8');
  if (BOT_TOKEN_RE.test(text)) {
    throw new Error(`BOT_TOKEN-like string detected in ${filePath}`);
  }
  if (API_HASH_ASSIGN_RE.test(text)) {
    throw new Error(`API hash assignment detected in ${filePath}`);
  }
  for (const { key, val } of localEnvSecrets) {
    if (text.includes(val)) {
      throw new Error(`Local .env secret (${key}) leaked into ${filePath}`);
    }
  }
}

function walk(p) {
  if (!fs.existsSync(p)) return;
  const st = fs.statSync(p);
  if (st.isFile()) {
    scanFile(p);
    return;
  }
  for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
    const full = path.join(p, entry.name);
    if (entry.isDirectory()) {
      if (FORBIDDEN_DIRS.has(entry.name.toLowerCase())) {
        throw new Error(`Forbidden directory in bundle resources: ${full}`);
      }
      walk(full);
    } else {
      scanFile(full);
    }
  }
}

for (const t of targets) walk(t);
console.log('Secret scan passed: no credentials or forbidden files found in bundle.');
