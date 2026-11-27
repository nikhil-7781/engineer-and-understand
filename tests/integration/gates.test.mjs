import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Env, makeRepo, git, scenarioDir, scenarioJson, startAndPlan, approvePlan, agentWrite, lastRunId, denied, CLI } from '../helpers/harness.mjs';

const S = 'small-bugfix';

function toImplementing() {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  startAndPlan(env, repo, S);
  approvePlan(env, repo);
  return { env, repo };
}

function toAssessment1() {
  const { env, repo } = toImplementing();
  agentWrite(env, repo, path.join(scenarioDir(S), 'impl-dev'));
  env.ok(repo, ['ledger', 'add', '--stdin'], scenarioJson(S, 'ledger.json'));
  env.ok(repo, ['implementation', 'done']);
  env.ok(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'review-pass.json'));
  assert.equal(env.stage(), 'ASSESSMENT_1');
  env.ok(repo, ['assess', 'blueprint', '--stdin'], scenarioJson(S, 'blueprint1.json'));
  return { env, repo };
}

function answer(env, repo, q, text) {
  env.ok(repo, ['assess', 'ask', '--question', q]);
  const r = env.say(repo, text);
  return /captured as (A\d+\.\d+)/.exec(r.hookSpecificOutput.additionalContext)[1];
}

test('plan approval gate: agents cannot approve; only the user prompt hook can', () => {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  startAndPlan(env, repo, S);
  // agent attempts to call the human-only CLI via Bash -> denied by PreToolUse
  for (const cmd of [`node "${CLI}" human approve`, `cd . && node ${CLI} human approve now`, `node ${CLI} data purge --yes --all`]) {
    assert.ok(denied(env.pre(repo, 'Bash', { command: cmd })), cmd);
  }
  // agent attempts to edit state files directly -> denied
  assert.ok(denied(env.pre(repo, 'Write', { file_path: env.stateFile() })));
  assert.ok(denied(env.pre(repo, 'Bash', { command: `cat ${env.stateFile()}` })));
  assert.ok(denied(env.pre(repo, 'Bash', { command: `echo {} | node ${path.join(path.dirname(CLI), 'hooks', 'entry.js')} user-prompt-submit` })));
  // there is no agent-facing approve command
  assert.match(env.fails(repo, ['approve']), /Unknown command/);
  assert.equal(env.stage(), 'AWAITING_PLAN_APPROVAL');
  // edits are blocked before approval
  assert.ok(denied(env.pre(repo, 'Edit', { file_path: path.join(repo, 'src/stats.js') })));
  // user rejects with feedback -> back to planning, feedback surfaced
  const rej = env.say(repo, '/engineer reject please also keep sum untouched');
  assert.match(rej.hookSpecificOutput.additionalContext, /rejected/);
  assert.equal(env.stage(), 'PLANNING');
  assert.match(env.ok(repo, ['next']), /keep sum untouched/);
  env.ok(repo, ['plan', 'submit', '--stdin'], scenarioJson(S, 'plan.json'));
  // bare "approve" typed by the user approves the pending plan
  const ap = env.say(repo, 'approve');
  assert.match(ap.hookSpecificOutput.additionalContext, /approved by the user/);
  const st = env.state();
  assert.equal(st.stage, 'IMPLEMENTING');
  assert.equal(st.plan.approved, st.plan.current);
  assert.equal(st.humanActions.at(-1).source, 'user-prompt-hook');
  // bare approve with nothing pending is ignored (no output)
  assert.equal(env.say(repo, 'approve'), null);
});

test('scope expansion requires user approval and amends the plan', () => {
  const { env, repo } = toImplementing();
  const target = path.join(repo, 'src/format.js');
  assert.ok(denied(env.pre(repo, 'Edit', { file_path: target })));
  env.ok(repo, ['scope', 'request', '--stdin'], JSON.stringify({ files: [{ path: 'src/format.js', reason: 'format average output' }], justification: 'needed for display' }));
  assert.ok(denied(env.pre(repo, 'Edit', { file_path: target })), 'still denied while pending');
  assert.ok(denied(env.pre(repo, 'Edit', { file_path: path.join(repo, 'src/stats.js') })), 'all edits paused while a decision is pending');
  env.say(repo, '/engineer approve');
  const st = env.state();
  assert.equal(st.scopeExpansions[0].status, 'APPROVED');
  assert.equal(st.plan.revisions.at(-1).kind, 'amendment');
  assert.equal(env.pre(repo, 'Edit', { file_path: target }), null);
  assert.match(env.ok(repo, ['plan', 'show']), /scope expansion X1/);
});

test('examiner: evidence-linked grading, failing scores, explore mode, override', () => {
  const { env, repo } = toAssessment1();
  const fp = env.fp(repo);
  const a1 = answer(env, repo, 'Q1', 'it returns 0 early');
  // a background-agent notification arriving via UserPromptSubmit is not captured as evidence
  assert.equal(env.say(repo, '<task-notification>\n<summary>Agent finished</summary>\n</task-notification>'), null);
  // explore: user asks their own question mid-assessment; open question is preserved
  const ex = env.say(repo, '/engineer explain what does reduce do with an empty array?');
  assert.match(ex.hookSpecificOutput.additionalContext, /explore question/);
  assert.equal(env.state().assessments['1'].openQuestionId, 'Q1');
  const a2 = env.say(repo, 'Because length is zero the guard returns 0 before sum is called.').hookSpecificOutput.additionalContext.match(/A1\.\d+/)[0];
  // grades must cite captured answers for that question
  assert.match(env.fails(repo, ['assess', 'grade', '--fingerprint', fp, '--stdin'], JSON.stringify({ grades: [{ questionId: 'Q1', score: 4, answerIds: ['A1.99'], rationale: 'made up evidence here' }] })), /not captured/);
  const q2 = answer(env, repo, 'Q2', 'not sure');
  assert.match(env.fails(repo, ['assess', 'grade', '--fingerprint', fp, '--stdin'], JSON.stringify({ grades: [{ questionId: 'Q1', score: 4, answerIds: [q2], rationale: 'answer belongs to another question' }] })), /was given while question Q2/);
  // low scores: assessment does not pass
  const ids = { Q3: answer(env, repo, 'Q3', 'idk'), Q4: answer(env, repo, 'Q4', 'no idea'), Q5: answer(env, repo, 'Q5', 'the tests?') };
  env.ok(repo, ['assess', 'grade', '--fingerprint', fp, '--stdin'], JSON.stringify({ grades: [
    { questionId: 'Q1', score: 4, answerIds: [a1, a2], rationale: 'Explained early return after exploring reduce.' },
    { questionId: 'Q2', score: 1, answerIds: [q2], rationale: 'No reasoning offered for the design.', misconception: { concept: 'C2', critical: true, description: 'cannot say why guard is placed in average' } },
    { questionId: 'Q3', score: 0, answerIds: [ids.Q3], rationale: 'No relevant answer given.' },
    { questionId: 'Q4', score: 1, answerIds: [ids.Q4], rationale: 'No edge case identified.' },
    { questionId: 'Q5', score: 2, answerIds: [ids.Q5], rationale: 'Vague reference to tests.' },
  ] }));
  const fin = env.ok(repo, ['assess', 'finish']);
  assert.match(fin, /Not passed yet/);
  assert.match(fin, /unresolved critical/);
  assert.equal(env.stage(), 'ASSESSMENT_1');
  assert.equal(env.state().assessments['1'].failedRounds, 1);
  // override needs an explicit reason
  const short = env.say(repo, '/engineer override ok');
  assert.match(short.hookSpecificOutput.additionalContext, /explicit reason/);
  assert.equal(env.stage(), 'ASSESSMENT_1');
  env.say(repo, '/engineer override I will study this offline; time-boxed demo session');
  const st = env.state();
  assert.equal(st.assessments['1'].status, 'OVERRIDDEN');
  assert.equal(st.stage, 'TESTING');
  assert.match(env.ok(repo, ['report']), /OVERRIDDEN/);
  // learning store records weak areas
  assert.match(env.ok(repo, ['learn', 'progress']), /overridden/);
});

test('material code change during assessment invalidates it and returns to scope review', () => {
  const { env, repo } = toAssessment1();
  answer(env, repo, 'Q1', 'returns 0 early');
  fs.appendFileSync(path.join(repo, 'src/stats.js'), '\n// tweak\n');
  const post = env.post(repo, 'Bash', { command: "echo '// tweak' >> src/stats.js" });
  assert.match(post.reason, /Returned to SCOPE_REVIEW/);
  const st = env.state();
  assert.equal(st.stage, 'SCOPE_REVIEW');
  assert.equal(st.assessments['1'].status, 'INVALIDATED');
  assert.equal(st.invalidations.length, 1);
  // a verdict for the old code is rejected
  const old = st.reviews.at(-1).fingerprint;
  assert.match(env.fails(repo, ['review', 'record', '--fingerprint', old, '--stdin'], scenarioJson(S, 'review-pass.json')), /Fingerprint mismatch/);
});

test('code edits are frozen during review and assessment stages', () => {
  const { env, repo } = toAssessment1();
  const d = env.pre(repo, 'Edit', { file_path: path.join(repo, 'src/stats.js') });
  assert.ok(denied(d));
  assert.match(d.hookSpecificOutput.permissionDecisionReason, /frozen/);
});

test('bounded repair loop: budget exhaustion blocks; only the user can unblock', () => {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.claude', 'engineer-and-understand.json'), JSON.stringify({ limits: { maxRepairCycles: 1 } }));
  startAndPlan(env, repo, S);
  approvePlan(env, repo);
  agentWrite(env, repo, path.join(scenarioDir(S), 'impl-dev'));
  env.ok(repo, ['ledger', 'add', '--stdin'], scenarioJson(S, 'ledger.json'));
  env.ok(repo, ['implementation', 'done']);
  env.ok(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'review-pass.json'));
  env.say(repo, '/engineer override accessibility: assessed verbally with a mentor');
  assert.equal(env.stage(), 'TESTING');
  const stats = path.join(repo, 'src/stats.js');
  env.ok(repo, ['test', 'run', '--', 'npm test --silent']); // cycle 0
  fs.appendFileSync(stats, '// repair 1\n');
  env.ok(repo, ['test', 'run', '--', 'npm test --silent']); // cycle 1 (budget 1)
  fs.appendFileSync(stats, '// repair 2\n');
  assert.match(env.fails(repo, ['test', 'run', '--', 'npm test --silent']), /Repair budget exhausted/);
  env.ok(repo, ['test', 'conclude', '--fingerprint', env.fp(repo), '--stdin'], JSON.stringify({ status: 'BLOCKED', summary: 'Could not converge within budget', classification: [] }));
  assert.equal(env.stage(), 'BLOCKED');
  assert.ok(denied(env.pre(repo, 'Edit', { file_path: stats })));
  env.say(repo, '/engineer unblock try one more targeted fix');
  const st = env.state();
  assert.equal(st.stage, 'TESTING');
  assert.equal(st.tests.extraCycles, 1);
  assert.match(env.ok(repo, ['test', 'run', '--', 'npm test --silent']), /exit 0/);
});

test('test conclusions require real evidence; limitations need baseline proof and user acceptance', () => {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  // a pre-existing failing test exists before the workflow starts
  fs.writeFileSync(path.join(repo, 'test', 'legacy.test.js'), "import {test} from 'node:test'; import assert from 'node:assert'; test('legacy', () => assert.equal(1, 2));\n");
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'legacy failing test');
  startAndPlan(env, repo, S); // includes a baseline run (fails because of legacy test)
  assert.notEqual(env.state().tests.runs[0].exitCode, 0);
  assert.equal(env.state().tests.runs[0].baseline, true);
  approvePlan(env, repo);
  agentWrite(env, repo, path.join(scenarioDir(S), 'impl-dev'));
  env.ok(repo, ['ledger', 'add', '--stdin'], scenarioJson(S, 'ledger.json'));
  env.ok(repo, ['implementation', 'done']);
  env.ok(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'review-pass.json'));
  env.say(repo, '/engineer override reviewed with teammate in person');
  // PASSED without any run at the current code is rejected
  assert.match(env.fails(repo, ['test', 'conclude', '--fingerprint', env.fp(repo), '--stdin'], JSON.stringify({ status: 'PASSED', summary: 'all good', classification: [] })), /requires at least one controller-executed test run/);
  env.ok(repo, ['test', 'run', '--', 'npm test --silent']);
  const run = lastRunId(env);
  // a regression can never be accepted as a limitation
  assert.match(env.fails(repo, ['test', 'conclude', '--fingerprint', env.fp(repo), '--stdin'], JSON.stringify({ status: 'PASSED_WITH_LIMITATIONS', summary: 's', classification: [{ item: 'npm test', category: 'regression', runIds: [run] }], limitations: ['x'] })), /regressions must be repaired/i);
  env.ok(repo, ['test', 'conclude', '--fingerprint', env.fp(repo), '--stdin'], JSON.stringify({ status: 'PASSED_WITH_LIMITATIONS', summary: 'legacy test fails before and after', classification: [{ item: 'legacy.test.js', category: 'pre_existing', runIds: [run], note: 'baseline T1 failed identically' }], limitations: ['legacy test fails independent of this change'] }));
  assert.equal(env.state().pendingGate.kind, 'test_limitations');
  assert.equal(env.stage(), 'TESTING');
  env.say(repo, '/engineer approve');
  assert.equal(env.stage(), 'FINAL_REVIEW');
});

test('workflow-controlled git and publish commands are blocked only while active', () => {
  const env = new Env();
  const repo = makeRepo('stats-lib');
  for (const cmd of ['git commit -m x', 'git push origin main']) assert.equal(env.pre(repo, 'Bash', { command: cmd }), null, 'inactive before start');
  startAndPlan(env, repo, S);
  for (const cmd of ['git commit -am "x"', 'git push', 'git -C . push --force', 'FOO=1 git stash', 'git checkout -- src/stats.js', 'git reset --hard', 'git add -A', 'npm publish', 'gh pr merge 3', `node ${CLI} test run -- git commit -m sneaky`]) {
    assert.ok(denied(env.pre(repo, 'Bash', { command: cmd })), cmd);
  }
  for (const cmd of ['git status', 'git diff HEAD', 'git log --oneline -5', 'git show HEAD:src/stats.js', 'npm test']) {
    assert.equal(env.pre(repo, 'Bash', { command: cmd }), null, cmd);
  }
  // the controller itself refuses to run git writes as "tests"
  assert.match(env.fails(repo, ['test', 'run', '--', 'git', 'commit', '-m', 'x']), /blocked/);
  env.say(repo, '/engineer cancel');
  assert.equal(env.state().stage, 'CANCELLED');
  assert.equal(env.pre(repo, 'Bash', { command: 'git commit -m x' }), null, 'released after cancel');
});
