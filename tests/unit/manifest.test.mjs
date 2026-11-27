import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../helpers/harness.mjs';

const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

function frontmatter(file) {
  const text = fs.readFileSync(file, 'utf8');
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(m, `${file} has frontmatter`);
  const fm = {};
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (kv) fm[kv[1]] = kv[2];
  }
  return { fm, body: text.slice(m[0].length) };
}

test('plugin.json is valid and consistent with package.json', () => {
  const p = read('.claude-plugin/plugin.json');
  const pkg = read('package.json');
  assert.equal(p.name, 'engineer-and-understand');
  assert.match(p.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.match(p.version, /^\d+\.\d+\.\d+(-[\w.]+)?$/);
  assert.equal(p.version, pkg.version, 'plugin and package versions match');
  assert.ok(p.description && p.author?.name && p.license === 'MIT');
  const known = ['$schema', 'name', 'displayName', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords', 'icon', 'network'];
  for (const k of Object.keys(p)) assert.ok(known.includes(k), `unexpected plugin.json field ${k}`);
  assert.match(fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8'), new RegExp(`## \\[${p.version.replace(/\./g, '\\.')}\\]`));
});

test('marketplace.json lists the plugin at the repository root', () => {
  const m = read('.claude-plugin/marketplace.json');
  assert.match(m.name, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
  assert.ok(m.owner?.name);
  assert.equal(m.plugins.length, 1);
  assert.equal(m.plugins[0].name, 'engineer-and-understand');
  assert.equal(m.plugins[0].source, './');
  assert.ok(!('version' in m.plugins[0]), 'version comes from plugin.json only');
});

test('hooks.json uses portable exec-form commands that exist', () => {
  const h = read('hooks/hooks.json');
  const events = Object.keys(h.hooks);
  assert.deepEqual(events.sort(), ['PostToolUse', 'PreToolUse', 'SessionStart', 'Stop', 'UserPromptSubmit']);
  for (const ev of events)
    for (const group of h.hooks[ev])
      for (const hk of group.hooks) {
        assert.equal(hk.type, 'command');
        assert.equal(hk.command, 'node');
        assert.equal(hk.args[0], '${CLAUDE_PLUGIN_ROOT}/dist/hooks/entry.js');
        assert.ok(fs.existsSync(path.join(ROOT, 'dist/hooks/entry.js')));
        assert.ok(hk.timeout > 0 && hk.timeout <= 60);
      }
});

test('skill and all seven agents have valid frontmatter', () => {
  const { fm, body } = frontmatter(path.join(ROOT, 'skills/engineer/SKILL.md'));
  assert.equal(fm.name, 'engineer');
  assert.equal(fm['disable-model-invocation'], 'true');
  assert.ok(body.split('\n').length < 500, 'SKILL.md stays concise');
  for (const ref of ['workflow.md', 'artifacts.md', 'examiner-protocol.md']) assert.ok(fs.existsSync(path.join(ROOT, 'skills/engineer/references', ref)));
  const agents = ['recon', 'architect', 'developer', 'scope-reviewer', 'examiner', 'test-engineer', 'final-reviewer'];
  for (const a of agents) {
    const { fm: f, body: b } = frontmatter(path.join(ROOT, 'agents', `${a}.md`));
    assert.equal(f.name, a);
    assert.ok(f.description.length > 40);
    assert.ok(['sonnet', 'opus', 'haiku', 'inherit'].includes(f.model), `${a} model`);
    for (const unsupported of ['hooks', 'mcpServers', 'permissionMode']) assert.ok(!(unsupported in f), `${a} uses ${unsupported}`);
    assert.match(b, /\$\{CLAUDE_PLUGIN_ROOT\}\/dist\/cli\.js/);
    const readOnly = ['recon', 'architect', 'scope-reviewer', 'examiner', 'final-reviewer'].includes(a);
    if (readOnly) assert.doesNotMatch(f.tools, /\b(Edit|Write)\b/, `${a} must be read-only`);
  }
});

test('claude plugin validate passes (skipped when the claude CLI is unavailable)', (t) => {
  const r = spawnSync('claude', ['plugin', 'validate', ROOT], { encoding: 'utf8', timeout: 60_000 });
  if (r.error) return t.skip('claude CLI not installed');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /Validation passed/);
});
