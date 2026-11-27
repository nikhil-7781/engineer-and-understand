// Deterministic harness: real git repos, real controller CLI, real hook entry
// point, with agent outputs replaced by fixture JSON ("mocked agents").
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CLI = path.join(ROOT, 'dist', 'cli.js');
export const HOOK = path.join(ROOT, 'dist', 'hooks', 'entry.js');
export const FIXTURES = path.join(ROOT, 'tests', 'fixtures');

export function tmpdir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

export function makeRepo(fixture) {
  const dir = tmpdir('eu-repo-');
  fs.cpSync(path.join(FIXTURES, 'repos', fixture), dir, { recursive: true });
  git(dir, 'init', '-q');
  git(dir, 'checkout', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'initial');
  return dir;
}

export function copyInto(srcDir, repo) {
  fs.cpSync(srcDir, repo, { recursive: true });
}

export function scenarioDir(name) {
  return path.join(FIXTURES, 'scenarios', name);
}

/** Read a scenario JSON file, substituting "$Qn" answer placeholders and "$LASTRUN". */
export function scenarioJson(name, file, subst = {}) {
  let text = fs.readFileSync(path.join(scenarioDir(name), file), 'utf8');
  for (const [k, v] of Object.entries(subst)) text = text.split(`"$${k}"`).join(JSON.stringify(v));
  return text;
}

export class Env {
  constructor() {
    this.home = tmpdir('eu-home-');
    this.session = 'claude-session-main';
    this.prompt = 0;
  }

  get env() {
    const e = { ...process.env, EU_HOME: this.home, CLAUDE_PLUGIN_ROOT: ROOT };
    delete e.NODE_TEST_CONTEXT; // fixture repos run their own `node --test`
    return e;
  }

  eu(cwd, args, input) {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd, input, encoding: 'utf8', env: this.env });
    return { code: r.status, out: r.stdout, err: r.stderr };
  }

  ok(cwd, args, input) {
    const r = this.eu(cwd, args, input);
    if (r.code !== 0) throw new Error(`eu ${args.join(' ')} failed (${r.code}):\n${r.err}\n${r.out}`);
    return r.out;
  }

  fails(cwd, args, input) {
    const r = this.eu(cwd, args, input);
    if (r.code === 0) throw new Error(`expected eu ${args.join(' ')} to fail but it succeeded:\n${r.out}`);
    return r.err + r.out;
  }

  hook(event, payload) {
    const r = spawnSync(process.execPath, [HOOK, event], { input: JSON.stringify(payload), encoding: 'utf8', env: this.env });
    if (r.status !== 0) throw new Error(`hook ${event} exited ${r.status}: ${r.stderr}`);
    return r.stdout.trim() ? JSON.parse(r.stdout) : null;
  }

  pre(cwd, tool, toolInput, session = this.session) {
    return this.hook('pre-tool-use', { session_id: session, cwd, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput });
  }

  post(cwd, tool, toolInput, session = this.session) {
    return this.hook('post-tool-use', { session_id: session, cwd, hook_event_name: 'PostToolUse', tool_name: tool, tool_input: toolInput });
  }

  /** Simulate the human typing a prompt (UserPromptSubmit hook). */
  say(cwd, prompt, session = this.session) {
    this.prompt++;
    return this.hook('user-prompt-submit', { session_id: session, prompt_id: `p${this.prompt}`, cwd, hook_event_name: 'UserPromptSubmit', prompt });
  }

  state() {
    const projects = path.join(this.home, 'projects');
    for (const p of fs.readdirSync(projects)) {
      for (const ptr of ['active.json', 'last.json']) {
        const f = path.join(projects, p, ptr);
        if (fs.existsSync(f)) {
          const { sessionId } = JSON.parse(fs.readFileSync(f, 'utf8'));
          return JSON.parse(fs.readFileSync(path.join(projects, p, 'sessions', sessionId, 'state.json'), 'utf8'));
        }
      }
    }
    throw new Error('no state');
  }

  stateFile() {
    const projects = path.join(this.home, 'projects');
    for (const p of fs.readdirSync(projects)) {
      const f = path.join(projects, p, 'active.json');
      if (fs.existsSync(f)) return path.join(projects, p, 'sessions', JSON.parse(fs.readFileSync(f, 'utf8')).sessionId, 'state.json');
    }
    throw new Error('no active state');
  }

  fp(cwd) {
    return JSON.parse(this.ok(cwd, ['status', '--json'])).fingerprint;
  }

  stage() {
    return this.state().stage;
  }
}

export function denied(out) {
  return out?.hookSpecificOutput?.permissionDecision === 'deny';
}

// ------------------------------------------------------------------ scenario drivers (shared with scripts/demo.mjs)

export function startAndPlan(env, repo, scenario, log = () => {}) {
  const req = fs.readFileSync(path.join(scenarioDir(scenario), 'requirement.txt'), 'utf8');
  log(env.ok(repo, ['start', '--session', env.session, '--stdin'], req));
  log(env.ok(repo, ['test', 'run', '--label', 'baseline', '--', 'npm test --silent']));
  log(env.ok(repo, ['recon', 'submit', '--stdin'], fs.readFileSync(path.join(scenarioDir(scenario), 'recon.md'), 'utf8')));
  log(env.ok(repo, ['plan', 'submit', '--stdin'], scenarioJson(scenario, 'plan.json')));
  log(env.ok(repo, ['plan', 'show']));
}

export function approvePlan(env, repo, log = () => {}) {
  const r = env.say(repo, '/engineer approve');
  log(`[user] /engineer approve → ${r?.hookSpecificOutput?.additionalContext}`);
  return r;
}

/** Write files as the developer agent would, checking the PreToolUse guard first. */
export function agentWrite(env, repo, srcDir, log = () => {}) {
  const files = [];
  const walk = (d, rel = '') => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else files.push(r);
    }
  };
  walk(srcDir);
  const results = [];
  for (const f of files) {
    const decision = env.pre(repo, 'Write', { file_path: path.join(repo, f), content: '' });
    if (denied(decision)) {
      log(`[guard] Write ${f} DENIED: ${decision.hookSpecificOutput.permissionDecisionReason}`);
      results.push({ file: f, denied: true });
      continue;
    }
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.copyFileSync(path.join(srcDir, f), path.join(repo, f));
    const post = env.post(repo, 'Write', { file_path: path.join(repo, f) });
    if (post) log(`[post-hook] ${post.reason}`);
    log(`[developer] wrote ${f}`);
    results.push({ file: f, denied: false });
  }
  return results;
}

/** Run one assessment: blueprint, ask each question, user answers via hook, grade, finish. */
export function runAssessment(env, repo, scenario, n, opts = {}, log = () => {}) {
  const fp = env.fp(repo);
  log(env.ok(repo, ['assess', 'blueprint', '--stdin'], scenarioJson(scenario, `blueprint${n}.json`)));
  const answers = JSON.parse(fs.readFileSync(path.join(scenarioDir(scenario), `answers${n}.json`), 'utf8'));
  const ids = {};
  for (const [qid, text] of Object.entries(answers)) {
    env.ok(repo, ['assess', 'ask', '--question', qid]);
    if (opts.exploreOn === qid) {
      const ex = env.say(repo, '/engineer explain why does average check length first?');
      log(`[user explore] ${ex?.hookSpecificOutput?.additionalContext}`);
    }
    const r = env.say(repo, text);
    const m = /captured as (A\d+\.\d+)/.exec(r?.hookSpecificOutput?.additionalContext ?? '');
    if (!m) throw new Error(`answer not captured: ${JSON.stringify(r)}`);
    ids[qid] = m[1];
    log(`[user → ${qid}] ${text.slice(0, 70)}… (${m[1]})`);
  }
  log(env.ok(repo, ['assess', 'grade', '--fingerprint', fp, '--stdin'], scenarioJson(scenario, opts.gradesFile ?? `grades${n}-pass.json`, ids)));
  log(env.ok(repo, ['assess', 'finish']));
  return ids;
}

export function lastRunId(env) {
  const runs = env.state().tests.runs;
  return runs[runs.length - 1].id;
}
