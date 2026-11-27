import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Env, makeRepo, git, tmpdir, scenarioDir, scenarioJson, startAndPlan, approvePlan, agentWrite, runAssessment, denied, CLI } from '../helpers/harness.mjs';

const S = 'small-bugfix';

test('pre-existing uncommitted user changes are baselined, preserved and protected', () => {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  const stats = path.join(repo, 'src', 'stats.js');
  // user has uncommitted work in a planned file and an untracked note
  fs.writeFileSync(stats, '// USER NOTE: keep me\n' + fs.readFileSync(stats, 'utf8'));
  fs.writeFileSync(path.join(repo, 'NOTES.md'), 'my notes\n');
  startAndPlan(env, repo, S);
  const st = env.state();
  assert.deepEqual(st.baseline.dirtyFiles.sort(), ['NOTES.md', 'src/stats.js']);
  assert.match(env.ok(repo, ['status']), /Changes: 0 file\(s\)/, 'user edits are not counted as workflow changes');
  approvePlan(env, repo);
  // untracked user file is not in the plan -> cannot be touched
  assert.ok(denied(env.pre(repo, 'Write', { file_path: path.join(repo, 'NOTES.md') })));
  // developer edits the planned file while preserving the user's note
  fs.writeFileSync(stats, fs.readFileSync(stats, 'utf8').replace('export function average(xs) {\n', 'export function average(xs) {\n  if (xs.length === 0) return 0;\n'));
  const diff = env.ok(repo, ['diff']);
  assert.match(diff, /had uncommitted user changes/);
  assert.match(diff, /\+  if \(xs\.length === 0\) return 0;/);
  assert.doesNotMatch(diff, /\+\/\/ USER NOTE/, 'user hunk is part of the baseline, not the workflow diff');
  const check = JSON.parse(env.ok(repo, ['scope', 'check', '--json']));
  assert.ok(check.violations.some((v) => v.code === 'USER_OWNED_FILE_MODIFIED'));
  // reverting the user's work back to HEAD is a hard violation
  git(repo, 'show', 'HEAD:src/stats.js');
  fs.writeFileSync(stats, git(repo, 'show', 'HEAD:src/stats.js'));
  const check2 = JSON.parse(env.ok(repo, ['scope', 'check', '--json']));
  assert.ok(check2.violations.some((v) => v.code === 'USER_WORK_REVERTED' && v.severity === 'hard'));
  const post = env.post(repo, 'Bash', { command: 'git show HEAD:src/stats.js > src/stats.js' });
  assert.match(post.reason, /reverted/);
});

test('malformed, missing and tampered state are detected and recoverable', () => {
  for (const mode of ['garbage', 'missing', 'tampered']) {
    const env = new Env();
    const repo = makeRepo('stats-lib');
    env.ok(repo, ['start', '--session', env.session, '--requirement', 'demo']);
    const file = env.stateFile();
    if (mode === 'garbage') fs.writeFileSync(file, '{ not json');
    if (mode === 'missing') fs.rmSync(file);
    if (mode === 'tampered') {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      s.stage = 'IMPLEMENTING';
      s.plan.approved = 'P1-forged';
      fs.writeFileSync(file, JSON.stringify(s));
    }
    const status = env.eu(repo, ['status']);
    assert.equal(status.code, 1, mode);
    assert.match(status.out, /unreadable|missing|malformed|modified outside/i, mode);
    // fail safe: edits refused while state is unreadable
    assert.ok(denied(env.pre(repo, 'Edit', { file_path: path.join(repo, 'src/stats.js') })), mode);
    assert.match(env.fails(repo, ['next']), /missing|malformed|outside the controller/, mode);
    // user cancel detaches the broken session (data kept for inspection)
    assert.match(env.ok(repo, ['human', 'cancel']), /Detached/, mode);
    assert.match(env.ok(repo, ['status']), /No Engineer & Understand workflow|CANCELLED|Stage/, mode);
    assert.equal(env.pre(repo, 'Edit', { file_path: path.join(repo, 'src/stats.js') }), null, mode);
    env.ok(repo, ['start', '--requirement', 'fresh start works']);
  }
});

test('interrupted session resumes in a new Claude session; guards follow the binding', () => {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  startAndPlan(env, repo, S);
  // a different Claude session (e.g. after restart) is not affected until it resumes
  assert.equal(env.pre(repo, 'Edit', { file_path: path.join(repo, 'src/stats.js') }, 'new-session'), null);
  const ss = env.hook('session-start', { session_id: 'new-session', cwd: repo, source: 'startup' });
  assert.match(ss.hookSpecificOutput.additionalContext, /AWAITING_PLAN_APPROVAL/);
  assert.match(ss.hookSpecificOutput.additionalContext, /\/engineer resume/);
  const out = env.ok(repo, ['resume', '--session', 'new-session']);
  assert.match(out, /Stage 2\/9: AWAITING_PLAN_APPROVAL/);
  assert.ok(denied(env.pre(repo, 'Edit', { file_path: path.join(repo, 'src/stats.js') }, 'new-session')));
  assert.equal(env.pre(repo, 'Edit', { file_path: path.join(repo, 'src/stats.js') }, env.session), null, 'old session released');
  // approval typed in the new session is honoured and the workflow continues
  env.say(repo, '/engineer approve', 'new-session');
  assert.equal(env.stage(), 'IMPLEMENTING');
  assert.equal(env.state().claudeSessionId, 'new-session');
  // audit chain intact across all of this
  assert.doesNotMatch(env.ok(repo, ['status']), /INTEGRITY WARNING/);
});

test('concurrent workflow starts: exactly one wins, the other is told to resume/cancel', async () => {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  const run = (req) =>
    new Promise((resolve) => {
      const p = spawn(process.execPath, [CLI, 'start', '--requirement', req], { cwd: repo, env: env.env });
      let err = '';
      p.stderr.on('data', (d) => (err += d));
      p.on('close', (code) => resolve({ code, err }));
    });
  const results = await Promise.all([run('first'), run('second'), run('third')]);
  assert.equal(results.filter((r) => r.code === 0).length, 1, JSON.stringify(results));
  for (const r of results.filter((x) => x.code !== 0)) assert.match(r.err, /already active/);
});

test('stale locks from crashed processes are recovered', () => {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  env.ok(repo, ['start', '--requirement', 'x']);
  const projDir = path.dirname(path.dirname(path.dirname(env.stateFile())));
  fs.mkdirSync(path.join(projDir, 'lock'));
  fs.writeFileSync(path.join(projDir, 'lock', 'owner.json'), JSON.stringify({ pid: 999999, host: 'elsewhere', at: Date.now() - 60_000 }));
  assert.match(env.ok(repo, ['next']), /RECON/);
});

test('hooks are inert without an active workflow and in other repositories', () => {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  const other = makeRepo('greeter-api');
  const edit = (r) => env.pre(r, 'Edit', { file_path: path.join(r, 'src/x.js') });
  assert.equal(edit(repo), null);
  assert.equal(env.say(repo, '/engineer approve'), null);
  assert.equal(env.hook('stop', { session_id: env.session, cwd: repo }), null);
  assert.equal(env.hook('session-start', { session_id: env.session, cwd: repo }), null);
  env.ok(repo, ['start', '--session', env.session, '--requirement', 'x']);
  assert.ok(denied(edit(repo)));
  assert.equal(edit(other), null, 'other repository unaffected');
  assert.equal(env.pre(repo, 'Edit', { file_path: path.join(tmpdir('eu-outside-'), 'scratch.txt') }), null, 'files outside the repo unaffected');
});

test('stop hook nudges once per automated stage and respects stop_hook_active', () => {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  env.ok(repo, ['start', '--session', env.session, '--requirement', 'x']);
  const first = env.hook('stop', { session_id: env.session, cwd: repo, stop_hook_active: false });
  assert.equal(first.decision, 'block');
  assert.match(first.reason, /not complete/);
  assert.equal(env.hook('stop', { session_id: env.session, cwd: repo, stop_hook_active: false }), null, 'only once');
  assert.equal(env.hook('stop', { session_id: env.session, cwd: repo, stop_hook_active: true }), null);
});

test('requirement is captured verbatim; non-git directories are refused', () => {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  const req = 'Fix "quotes" & $(dollar) `ticks`\n  - keep indentation\nline 3 ✓';
  env.ok(repo, ['start', '--stdin'], req);
  assert.equal(env.state().requirement, req);
  const plain = tmpdir('eu-plain-');
  assert.match(env.fails(plain, ['start', '--requirement', 'x']), /not inside a Git repository/);
});

test('learning records go stale when previously understood code changes', () => {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  startAndPlan(env, repo, S);
  approvePlan(env, repo);
  agentWrite(env, repo, path.join(scenarioDir(S), 'impl-dev'));
  env.ok(repo, ['ledger', 'add', '--stdin'], scenarioJson(S, 'ledger.json'));
  env.ok(repo, ['implementation', 'done']);
  env.ok(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'review-pass.json'));
  runAssessment(env, repo, S, 1);
  env.say(repo, '/engineer cancel');
  let ctx = JSON.parse(env.ok(repo, ['learn', 'context', '--json']));
  assert.ok(ctx.length > 0);
  assert.ok(ctx.every((c) => !c.stale));
  fs.appendFileSync(path.join(repo, 'src/stats.js'), '// later edit\n');
  ctx = JSON.parse(env.ok(repo, ['learn', 'context', '--json']));
  assert.ok(ctx.every((c) => c.stale && c.changedFiles.includes('src/stats.js')));
  // learning data lives under EU_HOME, never in the repository
  assert.equal(git(repo, 'status', '--porcelain').includes('.engineer-and-understand'), false);
});
