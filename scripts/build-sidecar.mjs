import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const root = process.cwd();
const outDir = path.join(root, 'dist-sidecar');
const binOutDir = path.join(root, 'src-tauri', 'binaries');
const assetsOutDir = path.join(root, 'src-tauri', 'resources', 'assets');
const sidecarExe = path.join(binOutDir, 'hellfire-core-x86_64-pc-windows-msvc.exe');
const blobPath = path.join(outDir, 'sea-prep.blob');

fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(binOutDir, { recursive: true });
fs.mkdirSync(assetsOutDir, { recursive: true });

const abortShimPath = path.join(outDir, 'abort-controller-shim.mjs');
fs.writeFileSync(
  abortShimPath,
  [
    'export const AbortController = globalThis.AbortController;',
    'export const AbortSignal = globalThis.AbortSignal;',
    'export default AbortController;',
    '',
  ].join('\n'),
  'utf8'
);

const bundlePath = path.join(outDir, 'core.cjs');
await build({
  entryPoints: [path.join(root, 'src', 'index.js')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  mainFields: ['module', 'main'],
  conditions: ['node'],
  outfile: bundlePath,
  alias: {
    'abort-controller': abortShimPath,
    'abort-controller/polyfill': abortShimPath,
    'abortcontroller-polyfill': abortShimPath,
    'abortcontroller-polyfill/dist/cjs-ponyfill': abortShimPath,
    bufferutil: path.join(root, 'node_modules', 'bufferutil', 'fallback.js'),
    'utf-8-validate': path.join(root, 'node_modules', 'utf-8-validate', 'fallback.js'),
  },
  define: {
    'import.meta.dirname': '__dirname',
  },
  logLevel: 'info',
});

// Copy web player assets into src-tauri/resources/assets
const hlsSrc = path.join(root, 'node_modules', 'hls.js', 'dist', 'hls.min.js');
const fontSrc = path.join(
  root,
  'node_modules',
  '@fontsource-variable',
  'inter',
  'files',
  'inter-latin-wght-normal.woff2'
);
if (fs.existsSync(hlsSrc)) fs.copyFileSync(hlsSrc, path.join(assetsOutDir, 'hls.min.js'));
if (fs.existsSync(fontSrc)) fs.copyFileSync(fontSrc, path.join(assetsOutDir, 'inter-latin.woff2'));

const seaConfigPath = path.join(outDir, 'sea-config.json');
fs.writeFileSync(
  seaConfigPath,
  JSON.stringify(
    {
      main: bundlePath,
      output: blobPath,
      disableExperimentalSEAWarning: true,
    },
    null,
    2
  ),
  'utf8'
);

console.log('Generating Node SEA blob...');
execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], { stdio: 'inherit' });

console.log('Injecting SEA blob into:', sidecarExe);
fs.copyFileSync(process.execPath, sidecarExe);
const postjectBin = path.join(root, 'node_modules', 'postject', 'dist', 'cli.js');
execFileSync(
  process.execPath,
  [
    postjectBin,
    sidecarExe,
    'NODE_SEA_BLOB',
    blobPath,
    '--sentinel-fuse',
    'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  ],
  { stdio: 'inherit' }
);
console.log('Sidecar ready:', sidecarExe, fs.statSync(sidecarExe).size, 'bytes');
