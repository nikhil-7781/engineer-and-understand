import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  Env,
  makeRepo,
  git,
  scenarioDir,
  scenarioJson,
  startAndPlan,
  approvePlan,
  agentWrite,
  runAssessment,
  lastRunId,
  denied,
} from '../helpers/harness.mjs';

test('scenario 1: small bug fix runs end-to-end to READY_FOR_MANUAL_REVIEW', () => {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  const head = git(repo, 'rev-parse', 'HEAD').trim();
  const S = 'small-bugfix';

  startAndPlan(env, repo, S);
  assert.equal(env.stage(), 'AWAITING_PLAN_APPROVAL');
  // plan gate: edits blocked before approval
  assert.ok(denied(env.pre(repo, 'Edit', { file_path: path.join(repo, 'src/stats.js') })));
  approvePlan(env, repo);
  assert.equal(env.stage(), 'IMPLEMENTING');

  agentWrite(env, repo, path.join(scenarioDir(S), 'impl-dev'));
  env.ok(repo, ['ledger', 'add', '--stdin'], scenarioJson(S, 'ledger.json'));
  env.ok(repo, ['implementation', 'done']);
  assert.equal(env.stage(), 'SCOPE_REVIEW');

  env.ok(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'review-pass.json'));
  assert.equal(env.stage(), 'ASSESSMENT_1');

  runAssessment(env, repo, S, 1);
  assert.equal(env.state().assessments['1'].status, 'PASSED');
  assert.equal(env.stage(), 'TESTING');

  agentWrite(env, repo, path.join(scenarioDir(S), 'impl-test'));
  const run = env.ok(repo, ['test', 'run', '--label', 'unit', '--', 'npm test --silent']);
  assert.match(run, /exit 0/);
  env.ok(repo, ['test', 'conclude', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'conclusion-pass.json', { LASTRUN: lastRunId(env) }));
  // test file was added during testing -> code changed since scope PASS -> re-review
  assert.equal(env.stage(), 'SCOPE_REVIEW');
  env.ok(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'review-pass.json'));
  assert.equal(env.stage(), 'FINAL_REVIEW');

  env.ok(repo, ['final', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'final-pass.json'));
  assert.equal(env.stage(), 'ASSESSMENT_2');
  runAssessment(env, repo, S, 2);
  const st = env.state();
  assert.equal(st.stage, 'READY_FOR_MANUAL_REVIEW');
  assert.equal(st.assessments['2'].status, 'PASSED');

  // handoff: report, no commits, enforcement released, learning persisted
  const report = env.ok(repo, ['report']);
  assert.match(report, /READY_FOR_MANUAL_REVIEW/);
  assert.match(report, /src\/stats\.js/);
  assert.match(report, /No commits, pushes/);
  assert.equal(git(repo, 'rev-parse', 'HEAD').trim(), head, 'workflow must never commit');
  assert.equal(env.pre(repo, 'Bash', { command: 'git commit -m done' }), null, 'guards released after handoff');
  const progress = env.ok(repo, ['learn', 'progress']);
  assert.match(progress, /mastered|✓/);
  assert.match(progress, /READY_FOR_MANUAL_REVIEW/);
});

test('scenario 2: multi-file feature with a bounded test-repair cycle and revalidation', () => {
  const env = new Env();
  const repo = makeRepo('greeter-api');
  const S = 'multi-file-feature';
  startAndPlan(env, repo, S);
  approvePlan(env, repo);
  agentWrite(env, repo, path.join(scenarioDir(S), 'impl-dev'));
  env.ok(repo, ['ledger', 'add', '--stdin'], scenarioJson(S, 'ledger.json'));
  env.ok(repo, ['implementation', 'done']);
  env.ok(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'review-pass.json'));
  runAssessment(env, repo, S, 1);
  assert.equal(env.stage(), 'TESTING');
  const a1Files = Object.keys(env.state().assessments['1'].fileIds).sort();
  assert.deepEqual(a1Files, ['src/handler.js', 'src/messages.js']);

  // GENERATE + EXECUTE: farewell test fails (missing comma)
  agentWrite(env, repo, path.join(scenarioDir(S), 'impl-test'));
  const failRun = env.ok(repo, ['test', 'run', '--', 'npm test --silent']);
  assert.match(failRun, /exit 1/);
  // PASSED is rejected while the latest run fails
  const rej = env.fails(repo, ['test', 'conclude', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'conclusion-pass.json', { LASTRUN: lastRunId(env) }));
  assert.match(rej, /latest runs still fail/);
  // REPAIR + RETEST
  agentWrite(env, repo, path.join(scenarioDir(S), 'impl-repair'));
  assert.match(env.ok(repo, ['test', 'run', '--', 'npm test --silent']), /exit 0/);
  env.ok(repo, ['test', 'conclude', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'conclusion-pass.json', { LASTRUN: lastRunId(env) }));
  assert.equal(env.state().tests.conclusions.at(-1).repairCycles, 1);
  assert.equal(env.stage(), 'SCOPE_REVIEW', 'code changed during repair -> scope re-review');
  env.ok(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'review-pass.json'));
  assert.equal(env.stage(), 'FINAL_REVIEW');
  env.ok(repo, ['final', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'final-pass.json'));

  // assessment 2 must cover files changed by the repair; reusing blueprint 1 is rejected
  const bad = env.fails(repo, ['assess', 'blueprint', '--stdin'], scenarioJson(S, 'blueprint1.json'));
  assert.match(bad, /changed since the previous assessment/);
  runAssessment(env, repo, S, 2);
  assert.equal(env.stage(), 'READY_FOR_MANUAL_REVIEW');
  const st = env.state();
  assert.equal(st.assessments['2'].size, 'medium');
  assert.ok(st.reviews.length >= 2);
});

test('scenario 3: out-of-scope refactor is denied, detected and rejected', () => {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  const S = 'small-bugfix';
  startAndPlan(env, repo, S);
  approvePlan(env, repo);
  agentWrite(env, repo, path.join(scenarioDir(S), 'impl-dev'));

  // 1) the Edit/Write tool on an unplanned file is denied by the PreToolUse guard
  const results = agentWrite(env, repo, path.join(scenarioDir('out-of-scope-refactor'), 'impl-dev'));
  assert.deepEqual(results, [{ file: 'src/format.js', denied: true }]);

  // 2) a write that bypasses the tool guard (e.g. via Bash) is detected after the fact
  fs.copyFileSync(path.join(scenarioDir('out-of-scope-refactor'), 'impl-dev', 'src', 'format.js'), path.join(repo, 'src', 'format.js'));
  const post = env.post(repo, 'Bash', { command: 'cat > src/format.js' });
  assert.match(post.reason, /Out-of-scope changes detected: src\/format\.js/);

  env.ok(repo, ['ledger', 'add', '--stdin'], scenarioJson(S, 'ledger.json'));
  env.ok(repo, ['implementation', 'done']);
  const check = JSON.parse(env.ok(repo, ['scope', 'check', '--json']));
  assert.equal(check.ok, false);
  assert.ok(check.violations.some((v) => v.code === 'OUT_OF_SCOPE_FILE' && v.path === 'src/format.js'));

  // 3) a reviewer PASS is rejected by the controller while hard violations exist
  const rej = env.fails(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'review-pass.json'));
  assert.match(rej, /Controller rejected PASS/);
  env.ok(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson('out-of-scope-refactor', 'review-rework.json'));
  const st = env.state();
  assert.equal(st.stage, 'IMPLEMENTING');
  assert.ok(st.reworkFindings.some((f) => f.file === 'src/format.js'));
  assert.match(env.ok(repo, ['next']), /REWORK REQUIRED/);

  // 4) the developer reverts only its own change; review can now pass
  fs.copyFileSync(path.join(scenarioDir('../repos/stats-lib'), 'src', 'format.js'), path.join(repo, 'src', 'format.js'));
  env.ok(repo, ['implementation', 'done']);
  env.ok(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'review-pass.json'));
  assert.equal(env.stage(), 'ASSESSMENT_1');
});
