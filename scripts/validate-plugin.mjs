// Structural plugin validation + the official validator when available.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const unit = spawnSync(process.execPath, [path.join(root, 'scripts', 'run-tests.mjs'), 'manifest'], { stdio: 'inherit', cwd: root });
if (unit.status !== 0) process.exit(unit.status ?? 1);
const r = spawnSync('claude', ['plugin', 'validate', root], { stdio: 'inherit' });
if (r.error) {
  console.log('claude CLI not found; skipped `claude plugin validate` (structural checks passed).');
  process.exit(0);
}
process.exit(r.status ?? 1);
