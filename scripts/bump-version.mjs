import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const pkgPath = path.join(root, 'package.json');
const tauriConfPath = path.join(root, 'src-tauri', 'tauri.conf.json');
const cargoPath = path.join(root, 'src-tauri', 'Cargo.toml');

const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const [major, minor, patch] = String(pkg.version || '1.0.0').split('.').map((n) => Number(n) || 0);
const nextVersion = `${major}.${minor}.${patch + 1}`;

pkg.version = nextVersion;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
tauriConf.version = nextVersion;
fs.writeFileSync(tauriConfPath, JSON.stringify(tauriConf, null, 2) + '\n', 'utf8');

const cargoRaw = fs.readFileSync(cargoPath, 'utf8');
const cargoNext = cargoRaw.replace(/^version\s*=\s*"[^"]*"/m, `version = "${nextVersion}"`);
fs.writeFileSync(cargoPath, cargoNext, 'utf8');

console.log(`Version bumped: ${major}.${minor}.${patch} -> ${nextVersion}`);
