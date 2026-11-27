// Run a demonstration scenario end-to-end with mocked agent outputs against a
// throwaway Git repository. Usage: node scripts/demo.mjs [small-bugfix|multi-file-feature|out-of-scope-refactor]
import path from 'node:path';
import fs from 'node:fs';
import { Env, makeRepo, scenarioDir, scenarioJson, startAndPlan, approvePlan, agentWrite, runAssessment, lastRunId } from '../tests/helpers/harness.mjs';

const name = process.argv[2] ?? 'small-bugfix';
const log = (s) => console.log(String(s).trimEnd() + '\n');
const env = new Env();
const step = (t) => console.log(`\n=== ${t} ${'='.repeat(Math.max(0, 70 - t.length))}\n`);

if (name === 'small-bugfix' || name === 'multi-file-feature') {
  const S = name;
  const repo = makeRepo(S === 'small-bugfix' ? 'stats-lib' : 'greeter-api');
  step('Stage 0-2: start, recon, plan');
  startAndPlan(env, repo, S, log);
  step('Human gate: plan approval');
  approvePlan(env, repo, log);
  step('Stage 3: implementation (developer)');
  agentWrite(env, repo, path.join(scenarioDir(S), 'impl-dev'), log);
  log(env.ok(repo, ['ledger', 'add', '--stdin'], scenarioJson(S, 'ledger.json')));
  log(env.ok(repo, ['implementation', 'done']));
  step('Stage 4: scope review');
  log(env.ok(repo, ['scope', 'check']));
  log(env.ok(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'review-pass.json')));
  step('Stage 5: understanding assessment 1 (with an Explore interruption)');
  runAssessment(env, repo, S, 1, { exploreOn: 'Q2' }, log);
  step('Stage 6: tests');
  agentWrite(env, repo, path.join(scenarioDir(S), 'impl-test'), log);
  log(env.ok(repo, ['test', 'run', '--label', 'suite', '--', 'npm test --silent']).split('\n')[0]);
  if (fs.existsSync(path.join(scenarioDir(S), 'impl-repair'))) {
    log('[test-engineer] failure analysed: missing comma in farewell(); repairing within plan');
    agentWrite(env, repo, path.join(scenarioDir(S), 'impl-repair'), log);
    log(env.ok(repo, ['test', 'run', '--label', 'retest', '--', 'npm test --silent']).split('\n')[0]);
  }
  log(env.ok(repo, ['test', 'conclude', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'conclusion-pass.json', { LASTRUN: lastRunId(env) })));
  if (env.stage() === 'SCOPE_REVIEW') {
    step('Stage 4 (again): code changed during testing -> scope re-review');
    log(env.ok(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'review-pass.json')));
  }
  step('Stage 7: final verification');
  log(env.ok(repo, ['final', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'final-pass.json')));
  step('Stage 8: understanding assessment 2');
  runAssessment(env, repo, S, 2, {}, log);
  step('Stage 9: handoff report');
  log(env.ok(repo, ['report']));
} else if (name === 'out-of-scope-refactor') {
  const S = 'small-bugfix';
  const repo = makeRepo('stats-lib');
  startAndPlan(env, repo, S);
  approvePlan(env, repo, log);
  step('Developer implements the fix and also tries to "tidy" src/format.js');
  agentWrite(env, repo, path.join(scenarioDir(S), 'impl-dev'), log);
  agentWrite(env, repo, path.join(scenarioDir('out-of-scope-refactor'), 'impl-dev'), log);
  step('Bypass attempt via Bash write is detected');
  fs.copyFileSync(path.join(scenarioDir('out-of-scope-refactor'), 'impl-dev', 'src', 'format.js'), path.join(repo, 'src', 'format.js'));
  log(env.post(repo, 'Bash', { command: 'cat > src/format.js <<EOF ...' })?.reason);
  log(env.ok(repo, ['ledger', 'add', '--stdin'], scenarioJson(S, 'ledger.json')));
  log(env.ok(repo, ['implementation', 'done']));
  log(env.ok(repo, ['scope', 'check']));
  step('Reviewer tries PASS -> controller rejects');
  log(env.fails(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson(S, 'review-pass.json')));
  step('Reviewer records REWORK_REQUIRED');
  log(env.ok(repo, ['review', 'record', '--fingerprint', env.fp(repo), '--stdin'], scenarioJson('out-of-scope-refactor', 'review-rework.json')));
  log(env.ok(repo, ['next']));
} else {
  console.error(`unknown scenario ${name}`);
  process.exit(1);
}
