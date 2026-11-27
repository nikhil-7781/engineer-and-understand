#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { NoWorkflowError, UserError, addLedgerEntries, askQuestion, bindClaudeSession, concludeTests, executeTestRun, extendBlueprint, finishAssessment, forceDetachCorrupt, implementationDone, loadPlan, noteAssessment, peekSession, recordFinalReview, recordGrades, recordScopeReview, requestScopeExpansion, resolveRoot, setBlueprint, startWorkflow, submitPlan, submitRecon, withSession, } from './controller/workflow.js';
import { applyHumanCommand } from './controller/human.js';
import { cliInvocation, nextText, statusText } from './controller/guidance.js';
import { buildReport, writeReport } from './controller/report.js';
import { loadConfig } from './controller/config.js';
import { TransitionError } from './controller/machine.js';
import { dataRoot, projectIdFor, projectPaths, SessionCorruptError, LockTimeoutError, readActiveIndex, updateActiveIndex } from './state/store.js';
import { readAnswers, learningContext } from './assessment/learning.js';
import { DIMENSIONS } from './state/schema.js';
import { readJson } from './util/fs.js';
const VERSION = '0.1.0';
const BOOL_FLAGS = new Set(['json', 'stdin', 'stat', 'yes', 'all', 'project', 'write', 'force', 'help']);
export function parseArgs(argv) {
    const a = { positional: [], flags: {}, rest: [] };
    for (let i = 0; i < argv.length; i++) {
        const t = argv[i];
        if (t === '--') {
            a.rest = argv.slice(i + 1);
            break;
        }
        if (t.startsWith('--')) {
            const eq = t.indexOf('=');
            if (eq > 0)
                a.flags[t.slice(2, eq)] = t.slice(eq + 1);
            else {
                const name = t.slice(2);
                if (BOOL_FLAGS.has(name) || i + 1 >= argv.length || argv[i + 1].startsWith('--'))
                    a.flags[name] = true;
                else
                    a.flags[name] = argv[++i];
            }
        }
        else
            a.positional.push(t);
    }
    return a;
}
function shellJoin(tokens) {
    if (tokens.length === 1)
        return tokens[0];
    return tokens.map((t) => (/^[A-Za-z0-9_./:=@%+,-]+$/.test(t) ? t : `"${t.replace(/(["\\$`])/g, '\\$1')}"`)).join(' ');
}
function flag(a, name) {
    const v = a.flags[name];
    return typeof v === 'string' ? v : undefined;
}
function readInput(a) {
    const file = flag(a, 'file');
    if (file)
        return fs.readFileSync(path.resolve(file), 'utf8');
    if (a.flags.stdin)
        return fs.readFileSync(0, 'utf8');
    throw new UserError('Provide input with --stdin (heredoc) or --file <path>.');
}
function readJsonInput(a) {
    const text = readInput(a).trim();
    try {
        return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    }
    catch (err) {
        throw new UserError(`Input is not valid JSON: ${err.message}`);
    }
}
const out = (s) => {
    process.stdout.write(s.endsWith("\n") ? s : s + "\n");
};
function flush(ctx) {
    for (const m of ctx.messages)
        out(`• ${m}`);
    ctx.messages = [];
}
export function renderPlan(plan, id, status) {
    const L = [];
    const list = (title, items) => {
        if (!items.length)
            return;
        L.push(`### ${title}`);
        for (const i of items)
            L.push(`- ${i}`);
        L.push('');
    };
    L.push(`## Implementation plan ${id} — ${status}`, '');
    L.push(`**Requirement interpretation:** ${plan.requirementInterpretation}`, '');
    L.push(`**Current behavior:** ${plan.currentBehavior}`, '');
    L.push(`**Desired behavior:** ${plan.desiredBehavior}`, '');
    L.push(`**Proposed implementation:** ${plan.approach}`, '');
    L.push('### Expected file-level changes (the ONLY files that may change)');
    L.push('| File | Change | Components | Why necessary |', '|---|---|---|---|');
    for (const f of plan.files)
        L.push(`| ${f.path} | ${f.change} | ${f.components.join(', ') || '—'} | ${f.reason.replace(/\|/g, '/')} |`);
    L.push('');
    list('Test files that may be added/modified', plan.testFiles);
    list('Explicitly out of scope', plan.outOfScope);
    list('Existing functionality to preserve', plan.preserve);
    list('Tests required', plan.tests);
    list('Risks', plan.risks);
    list('Open assumptions', plan.assumptions);
    list('Simpler alternatives considered', plan.alternatives.map((x) => `${x.option} — rejected: ${x.whyRejected}`));
    list('Validation commands', plan.validationCommands);
    return L.join('\n');
}
function cmdStatus(a) {
    const cwd = process.cwd();
    let ctx;
    try {
        ctx = peekSession(cwd, { includeLast: true });
    }
    catch (err) {
        if (err instanceof SessionCorruptError) {
            out(`The active workflow state is unreadable: ${err.message}\nRecovery: the user can type "/engineer cancel" (or run \`${cliInvocation()} human cancel\`) to detach it; its files are kept for inspection.`);
            process.exitCode = 1;
            return;
        }
        throw err;
    }
    if (!ctx) {
        out('No Engineer & Understand workflow in this repository. Start one with /engineer <requirement>.');
        return;
    }
    if (a.flags.json) {
        const s = ctx.state;
        out(JSON.stringify({ id: s.id, stage: s.stage, pendingGate: s.pendingGate, fingerprint: ctx.changes().fingerprint, plan: s.plan, assessments: { '1': s.assessments['1'].status, '2': s.assessments['2'].status }, blockedReason: s.blockedReason }, null, 2));
        return;
    }
    out(statusText(ctx));
}
function cmdPlanShow(a) {
    const ctx = peekSession(process.cwd(), { includeLast: true });
    if (!ctx)
        throw new NoWorkflowError('No workflow.');
    const id = flag(a, 'rev') ?? ctx.state.plan.approved ?? ctx.state.plan.current;
    if (!id)
        throw new UserError('No plan has been submitted yet.');
    const plan = loadPlan(ctx.sp, id);
    if (a.flags.json)
        return out(JSON.stringify(plan, null, 2));
    const status = ctx.state.plan.approved === id ? 'APPROVED by user' : ctx.state.pendingGate?.kind === 'plan_approval' ? 'AWAITING YOUR APPROVAL' : 'not approved';
    out(renderPlan(plan, id, status));
    if (status === 'AWAITING YOUR APPROVAL')
        out('\nTo approve type: /engineer approve    To request changes: /engineer reject <feedback>');
}
function cmdDiff(a) {
    const ctx = peekSession(process.cwd(), { includeLast: true });
    if (!ctx)
        throw new NoWorkflowError('No workflow.');
    const report = ctx.scope(false);
    if (a.flags.stat) {
        for (const f of report.files)
            out(`${f.kind.padEnd(8)} +${f.added} -${f.removed}  ${f.path}${f.userOwned ? '  (had pre-existing user edits)' : ''}${f.inScope ? '' : '  [OUT OF SCOPE]'}`);
        out(`${report.totals.files} file(s), +${report.totals.added} -${report.totals.removed}, fingerprint ${report.fingerprint}`);
        return;
    }
    const only = a.positional.slice(1);
    for (const [p, d] of ctx.diffs())
        if (!only.length || only.includes(p))
            out(d || `# ${p}: (no textual diff)`);
    out(`# fingerprint ${report.fingerprint}`);
}
function cmdScopeCheck(a) {
    const ctx = peekSession(process.cwd());
    if (!ctx)
        throw new NoWorkflowError('No active workflow.');
    const r = ctx.scope(true);
    if (a.flags.json)
        return out(JSON.stringify(r, null, 2));
    out(`Scope check (fingerprint ${r.fingerprint}, size ${r.size}): ${r.ok ? 'no hard violations' : 'HARD VIOLATIONS PRESENT'}`);
    for (const f of r.files)
        out(`- ${f.path} [${f.kind}] +${f.added}/-${f.removed} scope=${f.scopeSource ?? 'NONE'} ledger=${f.hasLedger ? 'yes' : 'no'}${f.userOwned ? ' user-owned' : ''}`);
    for (const v of r.violations)
        out(`  [${v.severity}] ${v.code}: ${v.message}`);
}
function cmdTranscript() {
    const ctx = peekSession(process.cwd());
    if (!ctx)
        throw new NoWorkflowError('No active workflow.');
    const n = ctx.state.stage === 'ASSESSMENT_2' ? 2 : 1;
    const a = ctx.state.assessments[String(n)];
    if (!a.blueprint)
        throw new UserError('No blueprint for the current assessment.');
    const answers = readAnswers(ctx.state, n);
    out(`Assessment ${n} transcript (fingerprint ${a.blueprintFingerprint}). Grade ONLY from the captured user text below.`);
    for (const q of a.blueprint.questions) {
        const qa = answers.filter((x) => x.questionId === q.id);
        const grades = a.grades.filter((g) => g.questionId === q.id);
        if (!qa.length && !grades.length && !a.asked.some((x) => x.questionId === q.id))
            continue;
        out(`\n## ${q.id} [${q.dimension}${q.executionPath ? ', execution path' : ''}] concept ${q.conceptId}\nQ: ${q.prompt}\nExpected points: ${q.expectedPoints.join(' | ')}`);
        for (const x of qa)
            out(`  ${x.id} (${x.kind}): ${x.text.replace(/\n/g, '\n    ')}`);
        for (const g of grades)
            out(`  graded ${g.score}/4 using ${g.answerIds.join(',')}: ${g.rationale}`);
    }
    const loose = answers.filter((x) => !x.questionId);
    if (loose.length)
        out(`\nMessages captured with no open question: ${loose.map((x) => x.id).join(', ')}`);
}
function cmdLearn(a) {
    const root = resolveRoot(process.cwd());
    const { concepts, knowledge } = learningContext(projectIdFor(root), root);
    const sub = a.positional[1] ?? 'progress';
    if (a.flags.json)
        return out(JSON.stringify(sub === 'context' ? concepts : { concepts, sessions: knowledge.sessions, weakAreas: knowledge.weakAreas, unresolvedQuestions: knowledge.unresolvedQuestions }, null, 2));
    if (!concepts.length && !knowledge.sessions.length)
        return out('No learning history for this project yet.');
    out(`Learning ${sub === 'context' ? 'context' : 'progress'} for ${root} (local only: ${projectPaths(projectIdFor(root)).knowledge})`);
    const byDim = new Map();
    for (const c of concepts)
        byDim.set(c.dimension, [...(byDim.get(c.dimension) ?? []), c]);
    for (const d of DIMENSIONS) {
        const cs = byDim.get(d) ?? [];
        if (!cs.length)
            continue;
        out(`\n${d}:`);
        for (const c of cs)
            out(`  ${c.status === 'mastered' ? '✓' : c.status === 'developing' ? '~' : '✗'} ${c.title} — ${c.mastery}/4${c.overridden ? ' (overridden)' : ''}${c.stale ? ` — STALE: ${c.changedFiles.join(', ')} changed; reassess` : ''}`);
    }
    if (sub !== 'context') {
        out('\nSessions:');
        for (const s of knowledge.sessions.slice(-10))
            out(`  ${s.startedAt.slice(0, 10)} ${s.outcome} — ${s.requirement.slice(0, 70)}${s.assessments.map((x) => ` | A${x.n} ${x.status} ${x.weightedScore ?? '-'}%`).join('')}`);
        const weak = knowledge.weakAreas.slice(-5);
        if (weak.length)
            out(`\nRecent weak areas: ${weak.map((w) => `${w.area} (${w.note})`).join('; ')}`);
        const unresolved = knowledge.unresolvedQuestions.slice(-5);
        if (unresolved.length)
            out(`Unresolved questions: ${unresolved.map((u) => u.text).join('; ')}`);
    }
}
function cmdExplainContext(a) {
    const ctx = peekSession(process.cwd(), { includeLast: true });
    if (!ctx)
        throw new NoWorkflowError('No workflow to explain yet.');
    const topic = a.positional.slice(1).join(' ').toLowerCase();
    const s = ctx.state;
    out(`Requirement: ${s.requirement}`);
    const plan = ctx.plan();
    if (plan)
        out(`Approach (${s.plan.approved ?? s.plan.current}): ${plan.approach}`);
    if (s.reconReport)
        out(`Recon report: ${s.reconReport}`);
    const files = ctx.changes().files.filter((f) => !topic || f.path.toLowerCase().includes(topic) || s.ledger.some((l) => l.file === f.path && JSON.stringify(l).toLowerCase().includes(topic)));
    out(`Changed files${topic ? ` matching "${topic}"` : ''}: ${files.map((f) => f.path).join(', ') || '(none matched — search the codebase for the topic)'}`);
    for (const l of s.ledger.filter((x) => files.some((f) => f.path === x.file)))
        out(`- ${l.file} (${l.components.join(', ')}): was "${l.originalBehavior}" → now "${l.newBehavior}". Why: ${l.reason}`);
    out('Answer from the real code (read the files), separate verified facts from assumptions, then resume any open assessment question.');
}
function cmdDoctor() {
    const checks = [];
    const [maj, min] = process.versions.node.split('.').map(Number);
    checks.push(['node >= 18.18', maj > 18 || (maj === 18 && min >= 18), process.version]);
    const g = spawnSync('git', ['--version'], { encoding: 'utf8' });
    checks.push(['git available', g.status === 0, (g.stdout || g.error?.message || '').trim()]);
    try {
        fs.mkdirSync(dataRoot(), { recursive: true });
        fs.accessSync(dataRoot(), fs.constants.W_OK);
        checks.push(['data directory writable', true, dataRoot()]);
    }
    catch (err) {
        checks.push(['data directory writable', false, err.message]);
    }
    const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    for (const f of ['.claude-plugin/plugin.json', 'hooks/hooks.json', 'skills/engineer/SKILL.md', 'agents/examiner.md', 'dist/hooks/entry.js'])
        checks.push([`plugin file ${f}`, fs.existsSync(path.join(pluginRoot, f)), '']);
    let root = null;
    try {
        root = resolveRoot(process.cwd());
        checks.push(['inside git repository', true, root]);
    }
    catch {
        checks.push(['inside git repository', false, process.cwd()]);
    }
    const cfg = loadConfig(root);
    checks.push(['configuration valid', cfg.errors.length === 0, cfg.errors.join('; ') || cfg.sources.join(' <- ')]);
    for (const [name, ok, detail] of checks)
        out(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
    if (checks.some((c) => !c[1]))
        process.exitCode = 1;
}
function cmdHuman(a) {
    const kind = a.positional[1];
    if (!['approve', 'reject', 'override', 'cancel', 'unblock'].includes(kind))
        throw new UserError('human approve|reject|override|cancel|unblock [text]');
    const text = a.positional.slice(2).join(' ');
    try {
        withSession(process.cwd(), (ctx) => {
            const msg = applyHumanCommand(ctx, { kind, text, bare: false }, { source: 'cli-human', claudeSessionId: null, promptId: null });
            out(msg || 'Nothing to do.');
            flush(ctx);
        });
    }
    catch (err) {
        if (err instanceof SessionCorruptError && kind === 'cancel')
            return out(forceDetachCorrupt(process.cwd()));
        throw err;
    }
}
function cmdPurge(a) {
    if (!a.flags.yes)
        throw new UserError('This permanently deletes local learning/workflow data. Re-run with --yes and --project or --all.');
    if (a.flags.all) {
        fs.rmSync(dataRoot(), { recursive: true, force: true });
        return out(`Deleted ${dataRoot()}`);
    }
    const root = resolveRoot(process.cwd());
    const id = projectIdFor(root);
    if (readActiveIndex()[id])
        updateActiveIndex(id, null);
    fs.rmSync(projectPaths(id).dir, { recursive: true, force: true });
    out(`Deleted local Engineer & Understand data for ${root}`);
}
const HELP = `engineer-and-understand controller v${VERSION}

Workflow (normally driven by the /engineer skill):
  start [--session ID] (--stdin | --requirement TEXT)   start a workflow (requirement verbatim)
  status [--json] | next | resume [--session ID]
  recon submit --stdin|--file F
  plan submit --stdin|--file F | plan show [--rev ID] [--json]
  ledger add --stdin|--file F | ledger show
  implementation done
  scope check [--json] | scope request --stdin | diff [--stat] [paths...]
  review record --fingerprint FP --stdin
  assess blueprint|extend --stdin | assess ask --question Q | assess transcript
  assess grade --fingerprint FP --stdin | assess note (--unresolved T | --explore T) | assess finish
  test run [--label L] -- <command> | test list | test show <runId>
  test conclude --fingerprint FP --stdin
  final record --fingerprint FP --stdin
  report [--write] | explain-context [topic] | learn progress|context [--json]
  config show | doctor | version

Human-only (approvals are normally typed in chat: /engineer approve|reject|override|cancel|unblock):
  human approve|reject|override|cancel|unblock [text]
  data purge --yes (--project | --all)
`;
function main(argv) {
    const a = parseArgs(argv);
    const [cmd, sub] = a.positional;
    const cwd = process.cwd();
    switch (cmd) {
        case undefined:
        case 'help':
            return out(HELP);
        case 'version':
            return out(VERSION);
        case 'start': {
            const text = a.flags.stdin || flag(a, 'file') ? readInput(a).replace(/\r?\n$/, '') : flag(a, 'requirement') ?? a.positional.slice(1).join(' ');
            const st = startWorkflow(cwd, text, flag(a, 'session') ?? null);
            out(`Started workflow ${st.id} in ${st.repoRoot} (branch ${st.baseline.branch ?? 'detached'}).`);
            out(`Baseline captured: HEAD ${st.baseline.head?.slice(0, 10) ?? '(no commits)'}, ${st.baseline.dirtyFiles.length} pre-existing uncommitted file(s) recorded as user-owned (never modified by the workflow).`);
            out(`Project: languages ${st.project.languages.join(', ') || 'unknown'}; instructions ${st.project.instructionFiles.join(', ') || 'none found'}; test commands ${st.project.testCommands.join(' | ') || 'none detected'}.`);
            out('');
            return withSession(cwd, (ctx) => out(nextText(ctx)));
        }
        case 'status':
            return cmdStatus(a);
        case 'next':
            return withSession(cwd, (ctx) => {
                flush(ctx);
                out(nextText(ctx));
            });
        case 'resume':
            return withSession(cwd, (ctx) => {
                bindClaudeSession(ctx, flag(a, 'session') ?? null);
                flush(ctx);
                out(nextText(ctx));
            });
        case 'recon':
            if (sub !== 'submit')
                throw new UserError('recon submit --stdin');
            return withSession(cwd, (ctx) => {
                submitRecon(ctx, readInput(a));
                out('Recon report recorded. Stage -> PLANNING.');
                flush(ctx);
            });
        case 'plan':
            if (sub === 'show')
                return cmdPlanShow(a);
            if (sub !== 'submit')
                throw new UserError('plan submit|show');
            return withSession(cwd, (ctx) => {
                const id = submitPlan(ctx, readJsonInput(a));
                out(`Plan ${id} recorded. Stage -> AWAITING_PLAN_APPROVAL. Present it to the user (plan show) and wait for "/engineer approve".`);
                flush(ctx);
            });
        case 'ledger':
            if (sub === 'show') {
                const ctx = peekSession(cwd, { includeLast: true });
                if (!ctx)
                    throw new NoWorkflowError('No workflow.');
                return out(JSON.stringify(ctx.state.ledger, null, 2));
            }
            return withSession(cwd, (ctx) => {
                const n = addLedgerEntries(ctx, readJsonInput(a));
                out(`${n} ledger entr${n === 1 ? 'y' : 'ies'} recorded.`);
                for (const l of ctx.state.ledger.filter((x) => !x.approved))
                    out(`WARNING: ${l.file} is NOT within the approved scope.`);
            });
        case 'implementation':
            return withSession(cwd, (ctx) => {
                implementationDone(ctx);
                out('Implementation marked complete. Stage -> SCOPE_REVIEW.');
                flush(ctx);
            });
        case 'scope':
            if (sub === 'check')
                return cmdScopeCheck(a);
            if (sub === 'request')
                return withSession(cwd, (ctx) => {
                    const id = requestScopeExpansion(ctx, readJsonInput(a));
                    out(`Scope expansion ${id} requested. STOP and ask the user to type "/engineer approve" or "/engineer reject <reason>".`);
                });
            throw new UserError('scope check|request');
        case 'diff':
            return cmdDiff(a);
        case 'review':
            return withSession(cwd, (ctx) => {
                const r = recordScopeReview(ctx, readJsonInput(a), flag(a, 'fingerprint'));
                out(`Scope review ${r.id}: ${r.verdict}. Stage -> ${ctx.state.stage}.`);
                flush(ctx);
            });
        case 'assess':
            if (sub === 'transcript')
                return cmdTranscript();
            return withSession(cwd, (ctx) => {
                switch (sub) {
                    case 'blueprint': {
                        const r = setBlueprint(ctx, readJsonInput(a));
                        out(`Blueprint accepted: ${r.questions} questions for a ${r.size} change.`);
                        break;
                    }
                    case 'extend':
                        out(`Added ${extendBlueprint(ctx, readJsonInput(a))} question(s).`);
                        break;
                    case 'ask': {
                        const q = flag(a, 'question');
                        if (!q)
                            throw new UserError('--question <id> required');
                        askQuestion(ctx, q);
                        out(`Question ${q} is open; the user's next replies are captured as evidence for it.`);
                        break;
                    }
                    case 'grade': {
                        const ev = recordGrades(ctx, readJsonInput(a), flag(a, 'fingerprint'));
                        out(`Grades recorded. Provisional: ${ev.weightedScore}% ${JSON.stringify(ev.dimensionScores)}${ev.reasons.length ? `\nOutstanding: ${ev.reasons.join('; ')}` : '\nAll criteria currently met; run assess finish.'}`);
                        if (ev.strategyChange.length)
                            out(`Change teaching strategy for: ${ev.strategyChange.join(', ')}`);
                        break;
                    }
                    case 'note': {
                        const u = flag(a, 'unresolved');
                        const e = flag(a, 'explore');
                        if (u)
                            noteAssessment(ctx, 'unresolved', u);
                        else if (e)
                            noteAssessment(ctx, 'explore', e);
                        else
                            throw new UserError('--unresolved TEXT or --explore TEXT');
                        out('Noted.');
                        break;
                    }
                    case 'finish': {
                        const ev = finishAssessment(ctx);
                        if (ev.passed)
                            out(`PASSED (${ev.weightedScore}%). Stage -> ${ctx.state.stage}.`);
                        else
                            out(`Not passed yet (${ev.weightedScore}%):\n- ${ev.reasons.join('\n- ')}\nContinue teaching and re-assess with new scenarios. Only the user may override (/engineer override <reason>).`);
                        break;
                    }
                    case 'status':
                    case undefined:
                        out(nextText(ctx));
                        break;
                    default:
                        throw new UserError(`unknown assess subcommand ${sub}`);
                }
                flush(ctx);
            });
        case 'test':
            if (sub === 'run') {
                const command = shellJoin(a.rest);
                const run = executeTestRun(cwd, command, flag(a, 'label') ?? '');
                out(`${run.id} ${run.timedOut ? 'TIMED OUT' : `exit ${run.exitCode}`} in ${(run.durationMs / 1000).toFixed(1)}s (fingerprint ${run.fingerprint}${run.baseline ? ', baseline' : ''}). Log: ${run.logFile}`);
                out(run.outputTail);
                return;
            }
            if (sub === 'list' || sub === 'show') {
                const ctx = peekSession(cwd, { includeLast: true });
                if (!ctx)
                    throw new NoWorkflowError('No workflow.');
                if (sub === 'show') {
                    const r = ctx.state.tests.runs.find((x) => x.id === a.positional[2]);
                    if (!r)
                        throw new UserError('unknown run id');
                    return out(fs.readFileSync(r.logFile, 'utf8'));
                }
                for (const r of ctx.state.tests.runs)
                    out(`${r.id} [${r.stage}${r.baseline ? ',baseline' : ''}] ${r.timedOut ? 'TIMEOUT' : `exit ${r.exitCode}`} ${r.fingerprint} ${r.command}`);
                for (const c of ctx.state.tests.conclusions)
                    out(`${c.id} ${c.status}${c.accepted ? ' (accepted)' : ''} ${c.fingerprint}: ${c.summary}`);
                return;
            }
            if (sub === 'conclude')
                return withSession(cwd, (ctx) => {
                    const c = concludeTests(ctx, readJsonInput(a), flag(a, 'fingerprint'));
                    out(`Test conclusion ${c.id}: ${c.status}. Stage -> ${ctx.state.stage}.`);
                    flush(ctx);
                });
            throw new UserError('test run|list|show|conclude');
        case 'final':
            return withSession(cwd, (ctx) => {
                const r = recordFinalReview(ctx, readJsonInput(a), flag(a, 'fingerprint'));
                out(`Final review ${r.id}: ${r.verdict}. Stage -> ${ctx.state.stage}.`);
                flush(ctx);
            });
        case 'report': {
            const ctx = peekSession(cwd, { includeLast: true });
            if (!ctx)
                throw new NoWorkflowError('No workflow.');
            if (a.flags.write)
                out(`Written to ${writeReport(ctx)}`);
            return out(buildReport(ctx));
        }
        case 'explain-context':
            return cmdExplainContext(a);
        case 'learn':
            return cmdLearn(a);
        case 'config': {
            let root = null;
            try {
                root = resolveRoot(cwd);
            }
            catch {
                /* user-level only */
            }
            const c = loadConfig(root);
            return out(JSON.stringify({ sources: c.sources, errors: c.errors, config: c.config }, null, 2));
        }
        case 'doctor':
            return cmdDoctor();
        case 'human':
            return cmdHuman(a);
        case 'data':
            if (sub === 'purge')
                return cmdPurge(a);
            throw new UserError('data purge --yes (--project|--all)');
        case 'project-info': {
            const root = resolveRoot(cwd);
            const r = readJson(projectPaths(projectIdFor(root)).projectFile);
            return out(JSON.stringify(r.ok ? r.value : null, null, 2));
        }
        default:
            throw new UserError(`Unknown command "${cmd}". Run with "help".`);
    }
}
try {
    main(process.argv.slice(2));
}
catch (err) {
    if (err instanceof UserError || err instanceof TransitionError || err instanceof SessionCorruptError || err instanceof LockTimeoutError) {
        process.stderr.write(`error: ${err.message}\n`);
        process.exitCode = 1;
    }
    else {
        process.stderr.write(`internal error: ${err instanceof Error ? err.stack : String(err)}\n`);
        process.exitCode = 2;
    }
}
