import * as fs from 'node:fs';
import * as path from 'node:path';
import { appendLine, atomicWrite, atomicWriteJson, ensureDir, nowIso, readJson, sha256, shortId } from '../util/fs.js';
import { normalizeRepoPath, realpathLoose } from '../util/paths.js';
import { emptyAssessment, SCHEMA_VERSION, TERMINAL_STAGES, } from '../state/schema.js';
import { dataRoot, GENESIS_HASH, loadSession, projectIdFor, projectPaths, readActiveIndex, readActivePointer, saveSession, sessionPaths, updateActiveIndex, withLock, } from '../state/store.js';
import { findRepoRoot } from '../scope/git.js';
import { captureBaseline, computeChanges, loadBaseline, renderDiff } from '../scope/changes.js';
import { effectiveScope, scopeCheck, scopeSourceFor } from '../scope/check.js';
import { loadConfig } from './config.js';
import { enterStage, FROZEN_STAGES, PRE_APPROVAL_STAGES } from './machine.js';
import { evaluateAssessment, validateBlueprint } from '../assessment/scoring.js';
import { answersFile, readAnswers, recordAssessmentLearning, recordSessionOutcome, updateProjectKnowledge, } from '../assessment/learning.js';
import { runCommand } from '../testing/runner.js';
import { writeReport } from './report.js';
import { classifyBash } from '../hooks/bash-guard.js';
export class UserError extends Error {
}
export class NoWorkflowError extends UserError {
}
export function resolveRoot(cwd) {
    const root = findRepoRoot(cwd);
    if (!root) {
        throw new UserError(`${cwd} is not inside a Git repository. Engineer & Understand needs Git to establish a change baseline (it never commits). Run \`git init\` yourself if appropriate.`);
    }
    return realpathLoose(root);
}
function makeCtx(root, state) {
    const sp = sessionPaths(state.projectId, state.id);
    const { config, errors } = loadConfig(root);
    let changes = null;
    let baseline = null;
    let diffs = null;
    const ctx = {
        root,
        projectId: state.projectId,
        state,
        sp,
        cfg: config,
        cfgErrors: errors,
        events: [],
        messages: [],
        baseline() {
            return (baseline ??= loadBaseline(sp.baselineDir));
        },
        changes() {
            return (changes ??= computeChanges(root, ctx.baseline()));
        },
        refreshChanges() {
            changes = null;
            diffs = null;
            return ctx.changes();
        },
        plan() {
            const id = state.plan.approved ?? state.plan.current;
            return id ? loadPlan(sp, id) : null;
        },
        diffs() {
            return (diffs ??= renderDiff(root, ctx.baseline(), sp.baselineDir, ctx.changes()));
        },
        scope(requireLedger) {
            return scopeCheck(state, ctx.plan(), ctx.changes(), ctx.diffs(), { requireLedger, largeDiffLines: config.limits.largeDiffLines });
        },
    };
    return ctx;
}
function persist(ctx) {
    const { state } = ctx;
    saveSession(state, ctx.events);
    ctx.events = [];
    const pp = projectPaths(state.projectId);
    if (TERMINAL_STAGES.includes(state.stage)) {
        try {
            fs.rmSync(pp.active, { force: true });
        }
        catch {
            /* ignore */
        }
        atomicWriteJson(pp.last, { sessionId: state.id, stage: state.stage, at: nowIso() });
        updateActiveIndex(state.projectId, null);
    }
    else {
        const idx = readActiveIndex()[state.projectId];
        if (!idx || idx.stage !== state.stage || idx.sessionId !== state.id || idx.claudeSessionId !== state.claudeSessionId) {
            updateActiveIndex(state.projectId, {
                repoRoot: state.repoRoot,
                sessionId: state.id,
                stage: state.stage,
                claudeSessionId: state.claudeSessionId,
                updatedAt: nowIso(),
            });
        }
    }
}
/**
 * Run an operation against the active workflow under the project lock. A
 * reconcile pass (material-change detection) is persisted first so that an
 * invalidation survives even if the requested operation is rejected.
 */
export function withSession(cwd, fn, opts = {}) {
    const root = resolveRoot(cwd);
    const projectId = projectIdFor(root);
    return withLock(projectPaths(projectId).lockDir, () => {
        const sid = readActivePointer(projectId);
        if (!sid)
            throw new NoWorkflowError('No active Engineer & Understand workflow for this repository. Start one with /engineer <requirement>.');
        const state = loadSession(projectId, sid);
        const ctx = makeCtx(root, state);
        if (opts.reconcile !== false && !TERMINAL_STAGES.includes(state.stage)) {
            reconcile(ctx);
            if (ctx.events.length)
                persist(ctx);
        }
        // ctx.messages keeps reconcile notices so the operation can surface them
        const result = fn(ctx);
        persist(ctx);
        return result;
    });
}
/** Read-only access to the active (or most recent) session without taking the lock. */
export function peekSession(cwd, opts = {}) {
    const root = resolveRoot(cwd);
    const projectId = projectIdFor(root);
    let sid = readActivePointer(projectId);
    if (!sid && opts.includeLast) {
        const r = readJson(projectPaths(projectId).last);
        sid = r.ok ? r.value.sessionId : null;
    }
    if (!sid)
        return null;
    return makeCtx(root, loadSession(projectId, sid));
}
// ------------------------------------------------------------------ reconcile / invalidation
export function reconcile(ctx) {
    const { state } = ctx;
    const ch = ctx.changes();
    if (FROZEN_STAGES.includes(state.stage) && ch.fingerprint !== state.stageFingerprint) {
        const from = state.stage;
        const reason = `material code change during ${from} (${state.stageFingerprint} -> ${ch.fingerprint})`;
        if (from === 'ASSESSMENT_1' || from === 'ASSESSMENT_2') {
            const n = from === 'ASSESSMENT_1' ? '1' : '2';
            const prev = state.assessments[n];
            state.assessments[n] = { ...emptyAssessment(), status: 'INVALIDATED', answerSeq: prev.answerSeq, evaluations: prev.evaluations };
        }
        state.invalidations.push({ at: nowIso(), reason, fromStage: from, toStage: 'SCOPE_REVIEW', oldFingerprint: state.stageFingerprint, newFingerprint: ch.fingerprint });
        enterStage(state, 'SCOPE_REVIEW', reason, ch.fingerprint, ctx.events);
        ctx.events.push({ type: 'approvals_invalidated', actor: 'controller', data: { reason } });
        ctx.messages.push(`Code changed during ${from}; prior verification no longer applies. Returned to SCOPE_REVIEW for revalidation.`);
    }
    if (PRE_APPROVAL_STAGES.includes(state.stage) && ch.files.length > 0 && ch.fingerprint !== state.stageFingerprint) {
        const w = `Files changed before plan approval: ${ch.files.map((f) => f.path).join(', ')}`;
        if (!state.warnings.includes(w)) {
            state.warnings.push(w);
            state.stageFingerprint = ch.fingerprint;
            ctx.events.push({ type: 'warning', actor: 'controller', data: { warning: w } });
            ctx.messages.push(w + '. These are outside any approved plan and will be flagged by scope review.');
        }
    }
    const gate = state.pendingGate;
    if (gate?.kind === 'test_limitations') {
        const c = state.tests.conclusions.find((x) => x.id === gate.conclusionId);
        if (!c || c.fingerprint !== ch.fingerprint) {
            state.pendingGate = null;
            ctx.events.push({ type: 'gate_cleared', actor: 'controller', data: { gate, reason: 'code changed after test conclusion' } });
            ctx.messages.push('Code changed after the test conclusion; the pending test-limitations approval was withdrawn. Re-run tests and conclude again.');
        }
    }
}
// ------------------------------------------------------------------ project discovery
export function discoverProject(root) {
    const has = (p) => fs.existsSync(path.join(root, p));
    const instructionFiles = ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'CONTRIBUTING.md', 'README.md', '.editorconfig', 'docs/CONTRIBUTING.md'].filter(has);
    const languages = [];
    const tooling = [];
    const testCommands = [];
    if (has('package.json')) {
        languages.push(has('tsconfig.json') ? 'typescript' : 'javascript');
        const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lockb') ? 'bun' : 'npm';
        tooling.push(pm);
        const pkg = readJson(path.join(root, 'package.json'));
        if (pkg.ok && pkg.value.scripts?.test && !/no test specified/.test(pkg.value.scripts.test))
            testCommands.push(`${pm} test`);
        for (const s of ['lint', 'typecheck', 'check'])
            if (pkg.ok && pkg.value.scripts?.[s])
                tooling.push(`${pm} run ${s}`);
    }
    if (has('pyproject.toml') || has('requirements.txt') || has('setup.py')) {
        languages.push('python');
        if (has('pytest.ini') || has('conftest.py') || has('tests') || has('pyproject.toml'))
            testCommands.push('python -m pytest');
    }
    if (has('go.mod')) {
        languages.push('go');
        testCommands.push('go test ./...');
    }
    if (has('Cargo.toml')) {
        languages.push('rust');
        testCommands.push('cargo test');
    }
    if (has('pom.xml')) {
        languages.push('java');
        testCommands.push('mvn -q test');
    }
    if (has('build.gradle') || has('build.gradle.kts')) {
        languages.push('jvm');
        testCommands.push(has('gradlew') ? './gradlew test' : 'gradle test');
    }
    if (has('Gemfile'))
        languages.push('ruby');
    if (has('composer.json'))
        languages.push('php');
    try {
        if (fs.readdirSync(root).some((f) => /\.(sln|csproj|fsproj)$/.test(f))) {
            languages.push('dotnet');
            testCommands.push('dotnet test');
        }
    }
    catch {
        /* ignore */
    }
    if (has('Makefile')) {
        try {
            if (/^test:/m.test(fs.readFileSync(path.join(root, 'Makefile'), 'utf8')))
                testCommands.push('make test');
        }
        catch {
            /* ignore */
        }
    }
    return { languages, instructionFiles, testCommands, tooling };
}
// ------------------------------------------------------------------ start / resume / cancel
export function startWorkflow(cwd, requirement, claudeSessionId) {
    const req = requirement.replace(/\r\n/g, '\n');
    if (!req.trim())
        throw new UserError('A requirement is required: /engineer <requirement>');
    const root = resolveRoot(cwd);
    const projectId = projectIdFor(root);
    const pp = projectPaths(projectId);
    return withLock(pp.lockDir, () => {
        const existing = readActivePointer(projectId);
        if (existing) {
            let detail = '';
            try {
                const s = loadSession(projectId, existing);
                if (!TERMINAL_STAGES.includes(s.stage))
                    detail = `stage ${s.stage}, requirement: "${s.requirement.slice(0, 80)}"`;
            }
            catch (err) {
                detail = `its state is unreadable (${err.message})`;
            }
            if (detail) {
                throw new UserError(`An Engineer & Understand workflow (${existing}) is already active in this repository — ${detail}. Use /engineer resume to continue it or /engineer cancel to cancel it first.`);
            }
        }
        const id = shortId();
        const sp = sessionPaths(projectId, id);
        ensureDir(sp.dir);
        const baseline = captureBaseline(root, sp.baselineDir);
        const fp = computeChanges(root, baseline).fingerprint;
        const at = nowIso();
        const state = {
            schemaVersion: SCHEMA_VERSION,
            id,
            projectId,
            repoRoot: root,
            requirement: req,
            createdAt: at,
            updatedAt: at,
            stage: 'RECON',
            stageEnteredAt: at,
            stageFingerprint: fp,
            history: [{ stage: 'RECON', at, reason: 'workflow started' }],
            blockedFrom: null,
            blockedReason: null,
            claudeSessionId: claudeSessionId && !claudeSessionId.includes('${') ? claudeSessionId : null,
            baseline: { head: baseline.head, branch: baseline.branch, capturedAt: baseline.capturedAt, dirtyFiles: Object.keys(baseline.files) },
            project: discoverProject(root),
            pendingGate: null,
            plan: { current: null, approved: null, revisions: [], feedback: [] },
            ledger: [],
            scopeExpansions: [],
            reviews: [],
            reworkCount: 0,
            reworkFindings: [],
            assessments: { '1': emptyAssessment(), '2': emptyAssessment() },
            tests: { runs: [], conclusions: [], extraCycles: 0 },
            finalReviews: [],
            humanActions: [],
            invalidations: [],
            warnings: [],
            nudge: { stageEnteredAt: at, count: 0 },
            reconReport: null,
            seq: 0,
            lastEventHash: GENESIS_HASH,
        };
        saveSession(state, [
            { type: 'workflow_started', actor: 'controller', data: { requirementSha256: sha256(req), baselineHead: baseline.head, dirtyFiles: state.baseline.dirtyFiles.length } },
        ]);
        atomicWriteJson(pp.projectFile, { projectId, repoRoot: root, updatedAt: at });
        atomicWriteJson(pp.active, { sessionId: id, startedAt: at });
        updateActiveIndex(projectId, { repoRoot: root, sessionId: id, stage: 'RECON', claudeSessionId: state.claudeSessionId, updatedAt: at });
        try {
            updateProjectKnowledge(state);
        }
        catch {
            /* learning store is best-effort at start */
        }
        return state;
    });
}
export function bindClaudeSession(ctx, claudeSessionId) {
    if (!claudeSessionId || claudeSessionId.includes('${'))
        return;
    if (ctx.state.claudeSessionId !== claudeSessionId) {
        ctx.events.push({ type: 'session_bound', actor: 'controller', data: { from: ctx.state.claudeSessionId, to: claudeSessionId } });
        ctx.state.claudeSessionId = claudeSessionId;
    }
}
export function cancelWorkflow(ctx, reason) {
    enterStage(ctx.state, 'CANCELLED', reason || 'cancelled by user', ctx.changes().fingerprint, ctx.events);
    try {
        recordSessionOutcome(ctx.state, 'CANCELLED');
    }
    catch {
        /* best effort */
    }
    ctx.messages.push('Workflow cancelled. No files were reverted; your working tree is exactly as it is now.');
}
/** Recovery path when the active state file is missing or corrupt: detach it (data is preserved). */
export function forceDetachCorrupt(cwd) {
    const root = resolveRoot(cwd);
    const projectId = projectIdFor(root);
    const pp = projectPaths(projectId);
    return withLock(pp.lockDir, () => {
        const sid = readActivePointer(projectId);
        if (!sid)
            return 'No active workflow pointer to detach.';
        const sp = sessionPaths(projectId, sid);
        const marker = path.join(sp.dir, 'DETACHED-CORRUPT.txt');
        try {
            ensureDir(sp.dir);
            fs.writeFileSync(marker, `Detached at ${nowIso()} because the state could not be loaded.\n`);
        }
        catch {
            /* ignore */
        }
        fs.rmSync(pp.active, { force: true });
        updateActiveIndex(projectId, null);
        return `Detached unreadable workflow ${sid}. Its files were kept at ${sp.dir} for inspection.`;
    });
}
// ------------------------------------------------------------------ helpers
function requireStage(ctx, ...stages) {
    if (!stages.includes(ctx.state.stage)) {
        throw new UserError(`This action is only valid in stage ${stages.join(' or ')}; the workflow is in ${ctx.state.stage}. Run \`next\` for the correct action.`);
    }
}
function requireFingerprint(ctx, fp) {
    const cur = ctx.changes().fingerprint;
    if (!fp)
        throw new UserError(`--fingerprint is required (current: ${cur}). It ties the verdict to the exact code that was reviewed.`);
    if (fp !== cur)
        throw new UserError(`Fingerprint mismatch: reviewed ${fp} but the code is now ${cur}. The code changed after review; review the current diff again.`);
    return cur;
}
function str(v) {
    return typeof v === 'string' && v.trim().length > 0;
}
function strArr(v, field, errors) {
    if (v === undefined)
        return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) {
        errors.push(`${field} must be an array of strings`);
        return [];
    }
    return v.map((x) => x.trim()).filter(Boolean);
}
function parseFindings(v, errors) {
    if (v === undefined)
        return [];
    if (!Array.isArray(v)) {
        errors.push('findings must be an array');
        return [];
    }
    return v.map((f, i) => {
        if (!f || !['critical', 'major', 'minor'].includes(f.severity) || !str(f.message))
            errors.push(`findings[${i}] needs severity (critical|major|minor) and message`);
        return {
            severity: f?.severity,
            category: String(f?.category ?? 'general'),
            file: f?.file ? String(f.file) : undefined,
            line: typeof f?.line === 'number' ? f.line : undefined,
            message: String(f?.message ?? ''),
            action: f?.action ? String(f.action) : undefined,
        };
    });
}
function verdictOf(v, errors) {
    if (v === 'PASS' || v === 'REWORK_REQUIRED' || v === 'BLOCKED')
        return v;
    errors.push('verdict must be PASS, REWORK_REQUIRED or BLOCKED');
    return 'BLOCKED';
}
function fail(errors, what) {
    if (errors.length)
        throw new UserError(`Invalid ${what}:\n- ${errors.join('\n- ')}`);
}
function block(ctx, reason, returnTo) {
    enterStage(ctx.state, 'BLOCKED', reason, ctx.changes().fingerprint, ctx.events);
    ctx.state.blockedFrom = returnTo;
    ctx.state.blockedReason = reason;
    ctx.messages.push(`Workflow BLOCKED: ${reason}. Automated progression stopped; the user decides (/engineer unblock or /engineer cancel).`);
}
// ------------------------------------------------------------------ stage 1: recon
export function submitRecon(ctx, report) {
    requireStage(ctx, 'RECON');
    if (report.trim().length < 40)
        throw new UserError('Recon report is too short; include file references, execution paths, tests and the change boundary.');
    atomicWrite(ctx.sp.recon, report);
    ctx.state.reconReport = ctx.sp.recon;
    ctx.events.push({ type: 'recon_recorded', actor: 'agent', data: { bytes: report.length, sha256: sha256(report) } });
    enterStage(ctx.state, 'PLANNING', 'reconnaissance report recorded', ctx.changes().fingerprint, ctx.events);
}
// ------------------------------------------------------------------ stage 2: plan
export function loadPlan(sp, id) {
    const r = readJson(path.join(sp.plansDir, `${id}.json`));
    if (!r.ok)
        throw new UserError(`Plan revision ${id} is ${r.reason}.`);
    return r.value;
}
export function validatePlan(raw) {
    const errors = [];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        throw new UserError('Plan must be a JSON object.');
    const r = raw;
    for (const k of ['requirementInterpretation', 'currentBehavior', 'desiredBehavior', 'approach'])
        if (!str(r[k]))
            errors.push(`${k} is required`);
    const files = [];
    if (!Array.isArray(r.files) || r.files.length === 0)
        errors.push('files must list at least one expected file-level change');
    else {
        const seen = new Set();
        r.files.forEach((f, i) => {
            const p = normalizeRepoPath(String(f?.path ?? ''));
            if (!p)
                return errors.push(`files[${i}].path must be a repository-relative path without ".."`);
            if (/[*?]/.test(p))
                return errors.push(`files[${i}].path must be a concrete file, not a glob`);
            if (p === '.git' || p.startsWith('.git/'))
                return errors.push(`files[${i}].path may not be inside .git`);
            if (seen.has(p))
                return errors.push(`files[${i}].path ${p} is duplicated`);
            if (!['modify', 'create', 'delete'].includes(f?.change))
                return errors.push(`files[${i}].change must be modify, create or delete`);
            if (!str(f?.reason))
                return errors.push(`files[${i}].reason must justify why ${p} must change`);
            seen.add(p);
            files.push({ path: p, change: f.change, components: Array.isArray(f.components) ? f.components.map(String) : [], reason: f.reason });
        });
    }
    const testFiles = [];
    for (const t of strArr(r.testFiles, 'testFiles', errors)) {
        const p = normalizeRepoPath(t);
        if (!p)
            errors.push(`testFiles entry ${t} must be repository-relative without ".."`);
        else if (!/test|spec/i.test(p))
            errors.push(`testFiles entry ${t} must clearly denote test files (contain "test" or "spec")`);
        else
            testFiles.push(p);
    }
    const alternatives = [];
    if (!Array.isArray(r.alternatives) || r.alternatives.length === 0)
        errors.push('alternatives must list at least one simpler/alternative approach considered');
    else
        r.alternatives.forEach((a, i) => {
            if (!str(a?.option) || !str(a?.whyRejected))
                errors.push(`alternatives[${i}] needs option and whyRejected`);
            else
                alternatives.push({ option: a.option, whyRejected: a.whyRejected });
        });
    const plan = {
        requirementInterpretation: String(r.requirementInterpretation ?? ''),
        currentBehavior: String(r.currentBehavior ?? ''),
        desiredBehavior: String(r.desiredBehavior ?? ''),
        approach: String(r.approach ?? ''),
        files,
        testFiles,
        outOfScope: strArr(r.outOfScope, 'outOfScope', errors),
        preserve: strArr(r.preserve, 'preserve', errors),
        tests: strArr(r.tests, 'tests', errors),
        risks: strArr(r.risks, 'risks', errors),
        assumptions: strArr(r.assumptions, 'assumptions', errors),
        alternatives,
        validationCommands: strArr(r.validationCommands, 'validationCommands', errors),
    };
    fail(errors, 'plan');
    return plan;
}
function storePlanRevision(ctx, plan, kind) {
    const number = ctx.state.plan.revisions.length + 1;
    const body = JSON.stringify(plan);
    const hash = sha256(body).slice(0, 12);
    const id = `P${number}-${hash.slice(0, 8)}`;
    atomicWriteJson(path.join(ctx.sp.plansDir, `${id}.json`), plan);
    ctx.state.plan.revisions.push({ id, number, submittedAt: nowIso(), hash, kind });
    ctx.state.plan.current = id;
    return id;
}
export function submitPlan(ctx, raw) {
    requireStage(ctx, 'PLANNING', 'AWAITING_PLAN_APPROVAL');
    const plan = validatePlan(raw);
    const id = storePlanRevision(ctx, plan, ctx.state.plan.revisions.length ? 'revision' : 'initial');
    ctx.state.pendingGate = { kind: 'plan_approval', planRevision: id, openedAt: nowIso() };
    ctx.events.push({ type: 'plan_submitted', actor: 'agent', data: { revision: id, files: plan.files.map((f) => f.path) } });
    enterStage(ctx.state, 'AWAITING_PLAN_APPROVAL', `plan ${id} submitted`, ctx.changes().fingerprint, ctx.events);
    return id;
}
// ------------------------------------------------------------------ stage 3: implementation
export function addLedgerEntries(ctx, raw) {
    requireStage(ctx, 'IMPLEMENTING', 'TESTING');
    const list = Array.isArray(raw) ? raw : [raw];
    const errors = [];
    const scope = effectiveScope(ctx.state, ctx.plan());
    const fp = ctx.changes().fingerprint;
    let n = 0;
    list.forEach((e, i) => {
        const file = normalizeRepoPath(String(e?.file ?? ''));
        if (!file)
            return errors.push(`[${i}].file must be repository-relative`);
        for (const k of ['originalBehavior', 'newBehavior', 'reason', 'requirement', 'verification'])
            if (!str(e?.[k]))
                errors.push(`[${i}].${k} is required`);
        if (errors.length)
            return;
        const src = scopeSourceFor(file, scope);
        const entry = {
            file,
            components: Array.isArray(e.components) ? e.components.map(String) : [],
            originalBehavior: e.originalBehavior,
            newBehavior: e.newBehavior,
            reason: e.reason,
            requirement: e.requirement,
            verification: e.verification,
            approved: src !== null,
            approvalSource: src ?? 'NOT APPROVED (outside plan)',
            recordedAt: nowIso(),
            fingerprint: fp,
        };
        ctx.state.ledger = ctx.state.ledger.filter((l) => l.file !== file).concat(entry);
        n++;
    });
    fail(errors, 'ledger entries');
    ctx.events.push({ type: 'ledger_updated', actor: 'agent', data: { entries: n } });
    return n;
}
export function requestScopeExpansion(ctx, raw) {
    requireStage(ctx, 'IMPLEMENTING', 'TESTING');
    if (ctx.state.pendingGate)
        throw new UserError(`A ${ctx.state.pendingGate.kind} decision is already pending; wait for the user.`);
    const r = (raw ?? {});
    const errors = [];
    const files = [];
    if (!Array.isArray(r.files) || r.files.length === 0)
        errors.push('files must list the additional files');
    else
        r.files.forEach((f, i) => {
            const p = normalizeRepoPath(String(f?.path ?? ''));
            if (!p || /[*?]/.test(p))
                errors.push(`files[${i}].path must be a concrete repository-relative path`);
            else if (!str(f?.reason))
                errors.push(`files[${i}].reason is required`);
            else
                files.push({ path: p, reason: f.reason });
        });
    if (!str(r.justification))
        errors.push('justification is required (why the approved plan is insufficient)');
    fail(errors, 'scope expansion request');
    const id = `X${ctx.state.scopeExpansions.length + 1}`;
    ctx.state.scopeExpansions.push({ id, files, justification: r.justification, requestedAt: nowIso(), requestedInStage: ctx.state.stage, status: 'PENDING' });
    ctx.state.pendingGate = { kind: 'scope_expansion', requestId: id, openedAt: nowIso() };
    ctx.events.push({ type: 'scope_expansion_requested', actor: 'agent', data: { id, files: files.map((f) => f.path) } });
    return id;
}
export function implementationDone(ctx) {
    requireStage(ctx, 'IMPLEMENTING');
    if (ctx.state.pendingGate)
        throw new UserError(`Cannot finish implementation while a ${ctx.state.pendingGate.kind} decision is pending.`);
    const ch = ctx.changes();
    if (ch.files.length === 0)
        throw new UserError('No changes detected relative to the baseline; nothing to review.');
    enterStage(ctx.state, 'SCOPE_REVIEW', 'implementation reported complete', ch.fingerprint, ctx.events);
}
// ------------------------------------------------------------------ stage 4: scope review
function lastScopePassAt(state, fp) {
    return [...state.reviews].reverse().find((r) => r.verdict === 'PASS' && r.fingerprint === fp);
}
function acceptedConclusionAt(state, fp) {
    return [...state.tests.conclusions].reverse().find((c) => c.accepted && c.fingerprint === fp);
}
function routeAfterScopePass(ctx, fp) {
    const a1 = ctx.state.assessments['1'].status;
    if (a1 !== 'PASSED' && a1 !== 'OVERRIDDEN')
        enterStage(ctx.state, 'ASSESSMENT_1', 'scope review passed', fp, ctx.events);
    else if (acceptedConclusionAt(ctx.state, fp))
        enterStage(ctx.state, 'FINAL_REVIEW', 'scope re-review passed; tests already concluded for this code', fp, ctx.events);
    else
        enterStage(ctx.state, 'TESTING', 'scope review passed', fp, ctx.events);
}
export function recordScopeReview(ctx, raw, fingerprint) {
    requireStage(ctx, 'SCOPE_REVIEW');
    const fp = requireFingerprint(ctx, fingerprint);
    const r = (raw ?? {});
    const errors = [];
    const verdict = verdictOf(r.verdict, errors);
    const findings = parseFindings(r.findings, errors);
    if (!str(r.summary))
        errors.push('summary is required');
    fail(errors, 'scope review verdict');
    const report = ctx.scope(true);
    const hard = report.violations.filter((v) => v.severity === 'hard');
    if (verdict === 'PASS' && hard.length) {
        throw new UserError(`Controller rejected PASS: deterministic scope violations exist:\n- ${hard.map((v) => v.message).join('\n- ')}\nRecord REWORK_REQUIRED (or BLOCKED) instead.`);
    }
    if (verdict === 'PASS' && findings.some((f) => f.severity === 'critical')) {
        throw new UserError('A PASS verdict cannot contain critical findings.');
    }
    const testedBefore = ctx.state.tests.runs.some((t) => t.stage === 'TESTING');
    const rec = {
        id: `R${ctx.state.reviews.length + 1}`,
        verdict,
        summary: String(r.summary),
        findings,
        fingerprint: fp,
        recordedAt: nowIso(),
        controllerViolations: report.violations.filter((v) => v.severity !== 'info').map((v) => ({ code: v.code, path: v.path, message: v.message })),
        phase: ctx.state.invalidations.length && ctx.state.history.at(-1)?.reason.startsWith('material') ? 'revalidation' : testedBefore ? 'post-testing' : ctx.state.reworkCount ? 'post-rework' : 'post-implementation',
    };
    ctx.state.reviews.push(rec);
    ctx.events.push({ type: 'scope_review_recorded', actor: 'agent', data: { id: rec.id, verdict, fingerprint: fp, findings: findings.length } });
    if (verdict === 'PASS') {
        ctx.state.reworkFindings = [];
        routeAfterScopePass(ctx, fp);
    }
    else if (verdict === 'REWORK_REQUIRED') {
        ctx.state.reworkCount++;
        if (ctx.state.reworkCount > ctx.cfg.limits.maxReworkCycles) {
            block(ctx, `scope rework limit (${ctx.cfg.limits.maxReworkCycles}) exceeded`, 'IMPLEMENTING');
        }
        else {
            ctx.state.reworkFindings = [
                ...findings,
                ...hard.map((v) => ({ severity: 'critical', category: v.code, file: v.path, message: v.message })),
            ];
            enterStage(ctx.state, 'IMPLEMENTING', `scope review ${rec.id} requires rework`, fp, ctx.events);
        }
    }
    else {
        block(ctx, `scope reviewer blocked: ${rec.summary}`, 'IMPLEMENTING');
    }
    return rec;
}
// ------------------------------------------------------------------ stages 5 & 8: assessments
export function assessmentNumber(ctx) {
    if (ctx.state.stage === 'ASSESSMENT_1')
        return 1;
    if (ctx.state.stage === 'ASSESSMENT_2')
        return 2;
    throw new UserError(`No understanding assessment is running (stage ${ctx.state.stage}).`);
}
function aState(ctx, n) {
    return ctx.state.assessments[String(n)];
}
function minQuestionsFor(ctx, size) {
    return ctx.cfg.assessment.minQuestions[size];
}
export function setBlueprint(ctx, raw) {
    const n = assessmentNumber(ctx);
    const a = aState(ctx, n);
    if (a.grades.length)
        throw new UserError('A blueprint with graded answers already exists; use `assess extend` to add new scenarios instead of replacing it.');
    const report = ctx.scope(false);
    const ch = ctx.changes();
    const plan = ctx.plan();
    let mustCover;
    if (n === 1) {
        mustCover = ch.files.filter((f) => plan?.files.some((p) => p.path === f.path)).map((f) => f.path);
    }
    else {
        const prior = ctx.state.assessments['1'].fileIds;
        mustCover = ch.files.filter((f) => prior[f.path] !== f.currentId).map((f) => f.path);
    }
    const { blueprint, errors } = validateBlueprint(raw, { size: report.size, minQuestions: minQuestionsFor(ctx, report.size), mustCoverFiles: mustCover });
    fail(errors, 'assessment blueprint');
    a.blueprint = blueprint;
    a.size = report.size;
    a.blueprintFingerprint = ch.fingerprint;
    a.fileIds = Object.fromEntries(ch.files.map((f) => [f.path, f.currentId]));
    a.status = 'IN_PROGRESS';
    a.openQuestionId = null;
    ctx.events.push({ type: 'assessment_blueprint', actor: 'agent', data: { n, size: report.size, questions: blueprint.questions.length } });
    return { size: report.size, questions: blueprint.questions.length };
}
export function extendBlueprint(ctx, raw) {
    const n = assessmentNumber(ctx);
    const a = aState(ctx, n);
    if (!a.blueprint)
        throw new UserError('No blueprint yet; submit one with `assess blueprint` first.');
    const r = (raw ?? {});
    const merged = {
        concepts: [...a.blueprint.concepts, ...(Array.isArray(r.concepts) ? r.concepts : [])],
        questions: [...a.blueprint.questions, ...(Array.isArray(r.questions) ? r.questions : [])],
    };
    const { blueprint, errors } = validateBlueprint(merged, { size: a.size ?? 'small', minQuestions: 0, mustCoverFiles: [] });
    fail(errors, 'blueprint extension');
    const added = blueprint.questions.length - a.blueprint.questions.length;
    a.blueprint = blueprint;
    ctx.events.push({ type: 'assessment_extended', actor: 'agent', data: { n, added } });
    return added;
}
export function askQuestion(ctx, questionId) {
    const n = assessmentNumber(ctx);
    const a = aState(ctx, n);
    if (!a.blueprint?.questions.some((q) => q.id === questionId))
        throw new UserError(`Question ${questionId} is not in the blueprint.`);
    a.openQuestionId = questionId;
    a.asked.push({ questionId, at: nowIso() });
    ctx.events.push({ type: 'question_opened', actor: 'agent', data: { n, questionId } });
}
/** Called only from the UserPromptSubmit hook: stores the user's verbatim message as evidence. */
export function captureAnswer(ctx, text, promptId, kind) {
    if (ctx.state.stage !== 'ASSESSMENT_1' && ctx.state.stage !== 'ASSESSMENT_2')
        return null;
    const n = assessmentNumber(ctx);
    const a = aState(ctx, n);
    a.answerSeq++;
    const rec = { id: `A${n}.${a.answerSeq}`, at: nowIso(), questionId: a.openQuestionId, kind, text, promptId };
    appendLine(answersFile(ctx.state, n), JSON.stringify(rec));
    if (kind === 'explore')
        a.explored.push(text.slice(0, 200));
    ctx.events.push({ type: 'answer_captured', actor: 'hook', data: { n, id: rec.id, questionId: rec.questionId, kind, chars: text.length } });
    return rec;
}
export function recordGrades(ctx, raw, fingerprint) {
    const n = assessmentNumber(ctx);
    const a = aState(ctx, n);
    const fp = requireFingerprint(ctx, fingerprint);
    if (!a.blueprint || a.blueprintFingerprint !== fp)
        throw new UserError('Blueprint missing or made for different code; submit a new blueprint.');
    const list = Array.isArray(raw?.grades) ? raw.grades : Array.isArray(raw) ? raw : null;
    if (!list)
        throw new UserError('Expected {"grades": [...]}');
    const answers = new Map(readAnswers(ctx.state, n).map((x) => [x.id, x]));
    const errors = [];
    const accepted = [];
    list.forEach((g, i) => {
        const q = a.blueprint.questions.find((x) => x.id === g?.questionId);
        if (!q)
            return errors.push(`[${i}] unknown questionId ${String(g?.questionId)}`);
        if (!Number.isInteger(g.score) || g.score < 0 || g.score > 4)
            return errors.push(`[${i}] score must be an integer 0-4`);
        if (!Array.isArray(g.answerIds) || g.answerIds.length === 0)
            return errors.push(`[${i}] answerIds must cite the user's captured answers (scores require evidence)`);
        for (const id of g.answerIds) {
            const ans = answers.get(String(id));
            if (!ans)
                return errors.push(`[${i}] answer ${String(id)} was not captured from the user`);
            if (ans.questionId !== q.id)
                return errors.push(`[${i}] answer ${String(id)} was given while question ${ans.questionId ?? '(none)'} was open, not ${q.id}`);
        }
        if (!str(g.rationale) || g.rationale.trim().length < 10)
            return errors.push(`[${i}] rationale must explain the score against expectedPoints`);
        let misconception = null;
        if (g.misconception) {
            if (!str(g.misconception.description))
                return errors.push(`[${i}] misconception.description required`);
            misconception = { concept: String(g.misconception.concept ?? q.conceptId), critical: Boolean(g.misconception.critical), description: g.misconception.description };
        }
        accepted.push({ questionId: q.id, score: g.score, answerIds: g.answerIds.map(String), rationale: g.rationale, misconception, gradedAt: nowIso() });
    });
    fail(errors, 'grades');
    a.grades.push(...accepted);
    ctx.events.push({ type: 'grades_recorded', actor: 'agent', data: { n, grades: accepted.map((g) => ({ q: g.questionId, s: g.score })) } });
    return evaluateAssessment(a, ctx.cfg, minQuestionsFor(ctx, a.size ?? 'small'));
}
export function noteAssessment(ctx, kind, text) {
    const n = assessmentNumber(ctx);
    const a = aState(ctx, n);
    if (!str(text))
        throw new UserError('note text required');
    if (kind === 'unresolved')
        a.unresolvedQuestions.push(text);
    else
        a.explored.push(text);
    ctx.events.push({ type: 'assessment_note', actor: 'agent', data: { n, kind } });
}
function completeAssessment(ctx, n) {
    const a = aState(ctx, n);
    a.completedAt = nowIso();
    a.completedFingerprint = ctx.changes().fingerprint;
    a.openQuestionId = null;
    try {
        recordAssessmentLearning(ctx.state, n, ctx.cfg.assessment.storeResponses);
    }
    catch (err) {
        ctx.messages.push(`Warning: learning store update failed: ${err.message}`);
    }
    if (n === 1) {
        enterStage(ctx.state, 'TESTING', `assessment 1 ${a.status}`, ctx.changes().fingerprint, ctx.events);
    }
    else {
        finishWorkflow(ctx);
    }
}
export function finishAssessment(ctx) {
    const n = assessmentNumber(ctx);
    const a = aState(ctx, n);
    if (!a.blueprint)
        throw new UserError('No blueprint; nothing to evaluate.');
    const ev = evaluateAssessment(a, ctx.cfg, minQuestionsFor(ctx, a.size ?? 'small'));
    a.evaluations.push(ev);
    ctx.events.push({ type: 'assessment_evaluated', actor: 'controller', data: { n, passed: ev.passed, weighted: ev.weightedScore, complete: ev.complete } });
    if (ev.passed) {
        a.status = 'PASSED';
        completeAssessment(ctx, n);
    }
    else if (ev.complete) {
        a.failedRounds++;
    }
    return ev;
}
export function overrideAssessment(ctx, reason) {
    const n = assessmentNumber(ctx);
    const a = aState(ctx, n);
    if (!str(reason) || reason.trim().length < 8)
        throw new UserError('An override needs an explicit reason (at least a short sentence): /engineer override <reason>');
    if (a.blueprint)
        a.evaluations.push(evaluateAssessment(a, ctx.cfg, minQuestionsFor(ctx, a.size ?? 'small')));
    a.status = 'OVERRIDDEN';
    a.override = { reason: reason.trim(), at: nowIso() };
    ctx.events.push({ type: 'assessment_overridden', actor: 'human', data: { n, reason: reason.trim() } });
    completeAssessment(ctx, n);
}
// ------------------------------------------------------------------ stage 6: tests
export function repairCycles(state) {
    const fps = [];
    for (const r of state.tests.runs)
        if (r.stage === 'TESTING' && !fps.includes(r.fingerprint))
            fps.push(r.fingerprint);
    return { used: Math.max(0, fps.length - 1), fingerprints: fps };
}
/** Phase 1 of a test run (under lock): validate and allocate. The command itself runs without the lock. */
export function prepareTestRun(ctx, command, label) {
    if (!str(command))
        throw new UserError('No command given: test run -- <command>');
    const guard = classifyBash(command, { dataRoot: dataRoot(), blockGitWrites: ctx.cfg.enforcement.blockGitWrites });
    if (guard.blocked)
        throw new UserError(guard.reason ?? 'Command not allowed.');
    const stage = ctx.state.stage;
    if (stage === 'BLOCKED' || stage === 'CANCELLED' || stage === 'READY_FOR_MANUAL_REVIEW')
        throw new UserError(`Cannot run tests in stage ${stage}.`);
    const fp = ctx.changes().fingerprint;
    if (stage === 'TESTING') {
        const { used, fingerprints } = repairCycles(ctx.state);
        const budget = ctx.cfg.limits.maxRepairCycles + ctx.state.tests.extraCycles;
        if (!fingerprints.includes(fp) && fingerprints.length > 0 && used + 1 > budget) {
            throw new UserError(`Repair budget exhausted (${used}/${budget} repair cycles). Do not keep changing code: conclude with status BLOCKED and report the remaining failures honestly, or ask the user to /engineer unblock.`);
        }
    }
    const id = `T${ctx.state.tests.runs.length + 1}-${shortId().slice(-6)}`;
    return { id, fp, stage, baseline: PRE_APPROVAL_STAGES.includes(stage), logFile: path.join(ctx.sp.testsDir, `${id}.log`), timeoutSec: ctx.cfg.limits.testTimeoutSec };
}
export function executeTestRun(cwd, command, label) {
    const prep = withSession(cwd, (ctx) => ({ ...prepareTestRun(ctx, command, label), root: ctx.root }));
    const startedAt = nowIso();
    const res = runCommand(prep.root, command, prep.timeoutSec, prep.logFile);
    return withSession(cwd, (ctx) => {
        const after = ctx.refreshChanges().fingerprint;
        const run = {
            id: prep.id,
            label: label || command,
            command,
            stage: prep.stage,
            baseline: prep.baseline,
            fingerprint: prep.fp,
            exitCode: res.exitCode,
            signal: res.signal,
            timedOut: res.timedOut,
            durationMs: res.durationMs,
            startedAt,
            logFile: prep.logFile,
            outputTail: res.outputTail,
        };
        ctx.state.tests.runs.push(run);
        ctx.events.push({ type: 'test_run', actor: 'controller', data: { id: run.id, command, exitCode: res.exitCode, timedOut: res.timedOut, fingerprint: prep.fp } });
        if (after !== prep.fp)
            ctx.messages.push(`Note: the command modified tracked/untracked files (fingerprint ${prep.fp} -> ${after}).`);
        return run;
    }, { reconcile: true });
}
const TEST_CATEGORIES = ['passing', 'failing', 'skipped', 'not_executed', 'environmental', 'pre_existing', 'regression'];
export function concludeTests(ctx, raw, fingerprint) {
    requireStage(ctx, 'TESTING');
    if (ctx.state.pendingGate)
        throw new UserError(`A ${ctx.state.pendingGate.kind} decision is pending.`);
    const fp = requireFingerprint(ctx, fingerprint);
    const r = (raw ?? {});
    const errors = [];
    const status = r.status;
    if (!['PASSED', 'PASSED_WITH_LIMITATIONS', 'BLOCKED'].includes(status))
        errors.push('status must be PASSED, PASSED_WITH_LIMITATIONS or BLOCKED');
    if (!str(r.summary))
        errors.push('summary is required');
    const runIds = new Set(ctx.state.tests.runs.map((t) => t.id));
    const classification = [];
    (Array.isArray(r.classification) ? r.classification : []).forEach((c, i) => {
        if (!str(c?.item) || !TEST_CATEGORIES.includes(c?.category))
            return errors.push(`classification[${i}] needs item and category (${TEST_CATEGORIES.join('|')})`);
        const ids = Array.isArray(c.runIds) ? c.runIds.map(String) : [];
        for (const id of ids)
            if (!runIds.has(id))
                errors.push(`classification[${i}] cites unknown run ${id}`);
        classification.push({ item: c.item, category: c.category, runIds: ids, note: String(c.note ?? '') });
    });
    const testsAdded = strArr(r.testsAdded, 'testsAdded', errors);
    const limitations = strArr(r.limitations, 'limitations', errors);
    fail(errors, 'test conclusion');
    const runsHere = ctx.state.tests.runs.filter((t) => t.stage === 'TESTING' && t.fingerprint === fp);
    const latestByCmd = new Map();
    for (const t of runsHere)
        latestByCmd.set(t.command, t);
    const failing = [...latestByCmd.values()].filter((t) => t.exitCode !== 0 || t.timedOut);
    if (status === 'PASSED') {
        if (latestByCmd.size === 0)
            throw new UserError('PASSED requires at least one controller-executed test run (`test run -- <cmd>`) against the current code.');
        if (failing.length)
            throw new UserError(`PASSED rejected: latest runs still fail: ${failing.map((t) => `${t.id} (${t.command}, exit ${t.exitCode})`).join(', ')}.`);
        if (classification.some((c) => c.category === 'regression' || c.category === 'failing'))
            throw new UserError('PASSED cannot include failing/regression items.');
    }
    if (status === 'PASSED_WITH_LIMITATIONS') {
        if (classification.some((c) => c.category === 'regression'))
            throw new UserError('Genuine regressions must be repaired or concluded BLOCKED, not accepted as limitations.');
        for (const t of failing) {
            const c = classification.find((x) => x.runIds.includes(t.id));
            if (!c || !['pre_existing', 'environmental'].includes(c.category)) {
                throw new UserError(`Failing run ${t.id} (${t.command}) must be classified as pre_existing or environmental (with evidence) to conclude PASSED_WITH_LIMITATIONS.`);
            }
            if (c.category === 'pre_existing') {
                const base = ctx.state.tests.runs.find((b) => b.baseline && b.command === t.command && b.exitCode !== 0);
                if (!base)
                    throw new UserError(`Run ${t.id} is claimed pre_existing but no baseline run of "${t.command}" failed before implementation. Pre-existing failures need baseline evidence.`);
            }
        }
        if (limitations.length === 0)
            throw new UserError('PASSED_WITH_LIMITATIONS requires the limitations to be listed.');
    }
    const conclusion = {
        id: `C${ctx.state.tests.conclusions.length + 1}`,
        status,
        summary: r.summary,
        classification,
        testsAdded,
        limitations,
        fingerprint: fp,
        recordedAt: nowIso(),
        accepted: status === 'PASSED',
        repairCycles: repairCycles(ctx.state).used,
    };
    ctx.state.tests.conclusions.push(conclusion);
    ctx.events.push({ type: 'tests_concluded', actor: 'agent', data: { id: conclusion.id, status, fingerprint: fp } });
    if (status === 'PASSED')
        routeAfterTests(ctx, fp);
    else if (status === 'PASSED_WITH_LIMITATIONS') {
        ctx.state.pendingGate = { kind: 'test_limitations', conclusionId: conclusion.id, openedAt: nowIso() };
        ctx.messages.push('Test limitations need explicit user acceptance (/engineer approve or /engineer reject <reason>).');
    }
    else
        block(ctx, `tests blocked: ${conclusion.summary}`, 'TESTING');
    return conclusion;
}
export function routeAfterTests(ctx, fp) {
    if (lastScopePassAt(ctx.state, fp))
        enterStage(ctx.state, 'FINAL_REVIEW', 'tests concluded; scope already verified for this code', fp, ctx.events);
    else
        enterStage(ctx.state, 'SCOPE_REVIEW', 'code changed during testing; scope must be re-reviewed', fp, ctx.events);
}
// ------------------------------------------------------------------ stage 7: final review
export function recordFinalReview(ctx, raw, fingerprint) {
    requireStage(ctx, 'FINAL_REVIEW');
    const fp = requireFingerprint(ctx, fingerprint);
    if (!lastScopePassAt(ctx.state, fp))
        throw new UserError('No scope-review PASS exists for the current code; it must be re-reviewed first.');
    if (!acceptedConclusionAt(ctx.state, fp))
        throw new UserError('No accepted test conclusion exists for the current code.');
    const r = (raw ?? {});
    const errors = [];
    const verdict = verdictOf(r.verdict, errors);
    if (typeof r.requirementFulfilled !== 'boolean')
        errors.push('requirementFulfilled must be true or false');
    for (const k of ['summary', 'scopeAdherence', 'behaviorPreservation', 'testAdequacy'])
        if (!str(r[k]))
            errors.push(`${k} is required`);
    const findings = parseFindings(r.findings, errors);
    const rec = {
        id: `F${ctx.state.finalReviews.length + 1}`,
        verdict,
        requirementFulfilled: Boolean(r.requirementFulfilled),
        summary: String(r.summary ?? ''),
        scopeAdherence: String(r.scopeAdherence ?? ''),
        behaviorPreservation: String(r.behaviorPreservation ?? ''),
        testAdequacy: String(r.testAdequacy ?? ''),
        missingCases: strArr(r.missingCases, 'missingCases', errors),
        regressionRisks: strArr(r.regressionRisks, 'regressionRisks', errors),
        security: strArr(r.security, 'security', errors),
        planDeviations: strArr(r.planDeviations, 'planDeviations', errors),
        unresolvedAssumptions: strArr(r.unresolvedAssumptions, 'unresolvedAssumptions', errors),
        findings,
        fingerprint: fp,
        recordedAt: nowIso(),
    };
    fail(errors, 'final review');
    if (verdict === 'PASS' && !rec.requirementFulfilled)
        throw new UserError('Inconsistent verdict: PASS requires requirementFulfilled=true.');
    if (verdict === 'PASS' && findings.some((f) => f.severity === 'critical'))
        throw new UserError('A PASS verdict cannot contain critical findings.');
    ctx.state.finalReviews.push(rec);
    ctx.events.push({ type: 'final_review_recorded', actor: 'agent', data: { id: rec.id, verdict, fingerprint: fp } });
    if (verdict === 'PASS')
        enterStage(ctx.state, 'ASSESSMENT_2', 'final verification passed', fp, ctx.events);
    else if (verdict === 'REWORK_REQUIRED') {
        ctx.state.reworkCount++;
        if (ctx.state.reworkCount > ctx.cfg.limits.maxReworkCycles)
            block(ctx, 'rework limit exceeded after final review', 'IMPLEMENTING');
        else {
            ctx.state.reworkFindings = findings;
            enterStage(ctx.state, 'IMPLEMENTING', `final review ${rec.id} requires rework`, fp, ctx.events);
        }
    }
    else
        block(ctx, `final reviewer blocked: ${rec.summary}`, 'IMPLEMENTING');
    return rec;
}
// ------------------------------------------------------------------ stage 9: handoff
export function finishWorkflow(ctx) {
    enterStage(ctx.state, 'READY_FOR_MANUAL_REVIEW', 'final assessment complete', ctx.changes().fingerprint, ctx.events);
    try {
        recordSessionOutcome(ctx.state, 'READY_FOR_MANUAL_REVIEW');
    }
    catch {
        /* best effort */
    }
    try {
        const file = writeReport(ctx);
        ctx.messages.push(`Handoff report written to ${file}.`);
    }
    catch (err) {
        ctx.messages.push(`Warning: could not write report: ${err.message}`);
    }
    ctx.messages.push('Workflow READY_FOR_MANUAL_REVIEW. Nothing was committed or pushed; review the diff and perform any Git action yourself.');
}
