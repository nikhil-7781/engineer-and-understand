// Fails if dist/ is out of date with src/ (dist is committed for plugin installs).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'eu-dist-'));
const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
const r = spawnSync(process.execPath, [tsc, '-p', path.join(root, 'tsconfig.json'), '--outDir', out], { stdio: 'inherit' });
if (r.status !== 0) process.exit(1);
const list = (d, rel = '') => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(path.join(d, e.name), `${rel}${e.name}/`) : [`${rel}${e.name}`]));
const a = list(out).sort();
const b = list(path.join(root, 'dist')).sort();
const stale = a.filter((f) => !b.includes(f) || fs.readFileSync(path.join(out, f), 'utf8') !== fs.readFileSync(path.join(root, 'dist', f), 'utf8'));
const extra = b.filter((f) => !a.includes(f));
fs.rmSync(out, { recursive: true, force: true });
if (stale.length || extra.length) {
  console.error(`dist/ is out of date. Run \`npm run build\`.\nStale: ${stale.join(', ') || '-'}\nExtra: ${extra.join(', ') || '-'}`);
  process.exit(1);
}
console.log('dist/ is up to date.');
