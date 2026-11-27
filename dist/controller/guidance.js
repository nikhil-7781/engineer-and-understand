import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIMENSIONS } from '../state/schema.js';
import { verifyEventChain } from '../state/store.js';
import { STAGE_LABELS } from './machine.js';
import { repairCycles } from './workflow.js';
import { evaluateAssessment } from '../assessment/scoring.js';
import { readAnswers } from '../assessment/learning.js';
/** Absolute invocation of this controller, for copy-paste into Bash. */
export function cliInvocation() {
    const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli.js');
    return `node "${cli.replace(/\\/g, '/')}"`;
}
const ROLE_FOR_STAGE = {
    RECON: 'recon',
    PLANNING: 'architect',
    IMPLEMENTING: 'developer',
    SCOPE_REVIEW: 'scopeReviewer',
    ASSESSMENT_1: 'examiner',
    ASSESSMENT_2: 'examiner',
    TESTING: 'testEngineer',
    FINAL_REVIEW: 'finalReviewer',
};
function agentLine(ctx, stage, escalate = false) {
    const label = STAGE_LABELS[stage];
    if (!label.agent)
        return '';
    const role = escalate ? 'examinerEscalation' : ROLE_FOR_STAGE[stage];
    const model = ctx.cfg.models[role];
    const modelHint = model === 'inherit' ? 'omit the model parameter (agent default)' : `pass model: "${model}"`;
    return `Agent: engineer-and-understand:${label.agent} — ${modelHint}`;
}
export function statusText(ctx) {
    const s = ctx.state;
    const label = STAGE_LABELS[s.stage];
    const ch = ctx.changes();
    const L = [];
    L.push(`Engineer & Understand — workflow ${s.id}`);
    L.push(`Stage ${label.n}/9: ${s.stage} — ${label.title}${label.agent ? ` (agent: ${label.agent})` : ''}`);
    L.push(`Requirement: ${s.requirement.length > 160 ? s.requirement.slice(0, 157) + '...' : s.requirement}`);
    L.push(`Repository: ${s.repoRoot} @ ${s.baseline.branch ?? '(detached)'}  baseline ${s.baseline.head?.slice(0, 10) ?? '(no commits)'}; pre-existing user-modified files: ${s.baseline.dirtyFiles.length}`);
    L.push(`Plan: ${s.plan.approved ? `approved ${s.plan.approved}` : s.plan.current ? `${s.plan.current} (NOT approved)` : 'none yet'}`);
    L.push(`Changes: ${ch.files.length} file(s), fingerprint ${ch.fingerprint}${ch.files.length ? ' — ' + ch.files.map((f) => `${f.path}${f.userOwned ? '*' : ''}`).join(', ') : ''}`);
    const lastReview = s.reviews[s.reviews.length - 1];
    if (lastReview)
        L.push(`Scope review: ${lastReview.id} ${lastReview.verdict}${lastReview.fingerprint === ch.fingerprint ? '' : ' (for older code)'}`);
    if (s.tests.runs.length) {
        const last = s.tests.runs[s.tests.runs.length - 1];
        L.push(`Tests: ${s.tests.runs.length} run(s); last ${last.id} \`${last.command}\` exit ${last.timedOut ? 'TIMEOUT' : last.exitCode}; repair cycles ${repairCycles(s).used}/${ctx.cfg.limits.maxRepairCycles + s.tests.extraCycles}`);
    }
    for (const n of ['1', '2']) {
        const a = s.assessments[n];
        if (a.status === 'NOT_STARTED')
            continue;
        const ev = a.blueprint ? evaluateAssessment(a, ctx.cfg, ctx.cfg.assessment.minQuestions[a.size ?? 'small']) : null;
        L.push(`Assessment ${n}: ${a.status}${ev ? ` — ${ev.weightedScore}% (${DIMENSIONS.map((d) => `${d.split('_')[0]} ${ev.dimensionScores[d] ?? '-'}`).join(', ')})` : ''}`);
    }
    if (s.pendingGate)
        L.push(`>>> HUMAN DECISION REQUIRED: ${gateText(ctx)}`);
    if (s.stage === 'BLOCKED')
        L.push(`>>> BLOCKED: ${s.blockedReason ?? 'unknown'} — options: /engineer unblock [guidance] or /engineer cancel`);
    for (const w of s.warnings.slice(-3))
        L.push(`Warning: ${w}`);
    const inv = s.invalidations[s.invalidations.length - 1];
    if (inv)
        L.push(`Last invalidation: ${inv.reason}`);
    const chain = verifyEventChain(s);
    if (!chain.ok)
        L.push(`INTEGRITY WARNING: ${chain.message} — state may have been edited outside the controller.`);
    for (const e of ctx.cfgErrors)
        L.push(`Config ignored: ${e}`);
    return L.join('\n');
}
export function gateText(ctx) {
    const g = ctx.state.pendingGate;
    if (!g)
        return '';
    if (g.kind === 'plan_approval')
        return `plan ${g.planRevision} awaits approval — the USER must type "/engineer approve" or "/engineer reject <feedback>"`;
    if (g.kind === 'scope_expansion') {
        const x = ctx.state.scopeExpansions.find((e) => e.id === g.requestId);
        return `scope expansion ${g.requestId} (${x?.files.map((f) => f.path).join(', ')}) — the USER must type "/engineer approve" or "/engineer reject <reason>"`;
    }
    return `test limitations in ${g.conclusionId} — the USER must type "/engineer approve" or "/engineer reject <reason>"`;
}
/** Deterministic instructions for the orchestrator for the current stage. */
export function nextText(ctx) {
    const s = ctx.state;
    const EU = cliInvocation();
    const fp = ctx.changes().fingerprint;
    const L = [statusText(ctx), '', `Controller: ${EU}`, `Current fingerprint: ${fp}`, ''];
    const plan = s.plan.approved ?? s.plan.current;
    if (s.pendingGate) {
        L.push('NEXT: Present the pending decision to the user and STOP. Do not proceed, do not edit code, do not approve on the user\'s behalf.');
        if (s.pendingGate.kind === 'plan_approval')
            L.push(`Show the plan with: ${EU} plan show`);
        if (s.pendingGate.kind === 'scope_expansion')
            L.push('Explain exactly which extra files are needed and why the approved plan is insufficient.');
        if (s.pendingGate.kind === 'test_limitations')
            L.push(`Explain each limitation with evidence: ${EU} test list`);
        L.push(gateText(ctx));
        return L.join('\n');
    }
    switch (s.stage) {
        case 'RECON':
            L.push('NEXT (Stage 1 — reconnaissance, read-only):');
            L.push('1. Only if the requirement is genuinely ambiguous, ask the user the essential clarifying question(s) first.');
            L.push(`2. ${agentLine(ctx, 'RECON')}. Give it the verbatim requirement, the repository root, the project info above and the list of pre-existing user-modified files (never modify them).`);
            L.push(`3. Optional but recommended: record baseline test results BEFORE any change so pre-existing failures can be proven later: ${EU} test run --label baseline -- <test command>`);
            if (s.project.testCommands.length)
                L.push(`   Detected test commands: ${s.project.testCommands.join(' | ')}`);
            L.push(`4. Submit the impact report: ${EU} recon submit --stdin <<'EOF'\n<report>\nEOF`);
            break;
        case 'PLANNING':
            L.push('NEXT (Stage 2 — planning):');
            L.push(`1. ${agentLine(ctx, 'PLANNING')}. Provide the requirement, the recon report (${ctx.sp.recon}) and any user feedback below.`);
            if (s.plan.feedback.length)
                L.push(`   USER FEEDBACK on previous plan(s): ${s.plan.feedback.map((f, i) => `(${i + 1}) ${f}`).join(' ')}`);
            L.push(`2. Submit the plan JSON (schema: skills/engineer/references/artifacts.md): ${EU} plan submit --stdin <<'EOF'\n{...}\nEOF`);
            L.push('3. Then present it to the user for approval. Do not edit code.');
            break;
        case 'IMPLEMENTING':
            L.push(`NEXT (Stage 3 — implementation of approved plan ${plan}):`);
            L.push(`1. ${agentLine(ctx, 'IMPLEMENTING')}. Give it the approved plan (${EU} plan show) and these rules: edit ONLY planned files, record a ledger entry per changed file, stop and request a scope expansion if another file is truly necessary.`);
            if (s.reworkFindings.length) {
                L.push('   REWORK REQUIRED — address exactly these findings and nothing else:');
                for (const f of s.reworkFindings)
                    L.push(`   - [${f.severity}] ${f.file ? f.file + ': ' : ''}${f.message}${f.action ? ` → ${f.action}` : ''}`);
            }
            L.push(`2. Ledger: ${EU} ledger add --stdin <<'EOF'\n[{"file":"...","components":[],"originalBehavior":"...","newBehavior":"...","reason":"...","requirement":"...","verification":"..."}]\nEOF`);
            L.push(`3. If out-of-plan files are needed: ${EU} scope request --stdin  (then STOP for user decision)`);
            L.push(`4. When finished: ${EU} implementation done`);
            break;
        case 'SCOPE_REVIEW':
            L.push('NEXT (Stage 4 — independent scope review, fresh context):');
            L.push(`1. ${agentLine(ctx, 'SCOPE_REVIEW')}. Do NOT pass it the developer's summary; it must read the real diff (${EU} diff) and controller findings (${EU} scope check).`);
            L.push(`2. It records: ${EU} review record --fingerprint ${fp} --stdin <<'EOF'\n{"verdict":"PASS|REWORK_REQUIRED|BLOCKED","summary":"...","findings":[...]}\nEOF`);
            L.push('   The controller rejects PASS while deterministic hard violations exist.');
            break;
        case 'ASSESSMENT_1':
        case 'ASSESSMENT_2':
            L.push(...assessmentGuidance(ctx, EU, fp));
            break;
        case 'TESTING': {
            const { used } = repairCycles(s);
            const budget = ctx.cfg.limits.maxRepairCycles + s.tests.extraCycles;
            L.push(`NEXT (Stage 6 — tests; repair cycles used ${used}/${budget}):`);
            L.push(`1. ${agentLine(ctx, 'TESTING')}. Loop GENERATE → EXECUTE → ANALYZE → REPAIR → RETEST within the approved scope (test files: plan testFiles).`);
            L.push(`2. Execute tests ONLY through the controller so evidence is real: ${EU} test run --label <name> -- <command>`);
            L.push(`3. Conclude: ${EU} test conclude --fingerprint <current fingerprint> --stdin <<'EOF'\n{"status":"PASSED|PASSED_WITH_LIMITATIONS|BLOCKED","summary":"...","classification":[...],"testsAdded":[...],"limitations":[...]}\nEOF`);
            L.push('   Never weaken or delete tests to make them pass. Out-of-scope fixes need a scope expansion.');
            break;
        }
        case 'FINAL_REVIEW':
            L.push('NEXT (Stage 7 — independent final verification):');
            L.push(`1. ${agentLine(ctx, 'FINAL_REVIEW')}. It must use the real diff, the plan, the ledger and the controller test logs (${EU} test list), not summaries.`);
            L.push(`2. It records: ${EU} final record --fingerprint ${fp} --stdin <<'EOF'\n{...}\nEOF`);
            break;
        case 'BLOCKED':
            L.push(`NEXT: Explain to the user why the workflow is blocked (${s.blockedReason}) with evidence, then STOP. The user may type "/engineer unblock <guidance>" or "/engineer cancel".`);
            break;
        case 'READY_FOR_MANUAL_REVIEW':
            L.push(`DONE. Show the handoff report (${EU} report) and remind the user that all Git actions are theirs.`);
            break;
        case 'CANCELLED':
            L.push('Workflow cancelled. Nothing further to do.');
            break;
        case 'AWAITING_PLAN_APPROVAL':
            L.push(`Present the plan (${EU} plan show) and wait for the user.`);
            break;
    }
    return L.join('\n');
}
function assessmentGuidance(ctx, EU, fp) {
    const s = ctx.state;
    const n = s.stage === 'ASSESSMENT_1' ? 1 : 2;
    const a = s.assessments[String(n)];
    const L = [];
    const escalate = a.failedRounds >= ctx.cfg.assessment.escalateAfterFailedRounds && a.failedRounds > 0;
    L.push(`NEXT (Stage ${n === 1 ? 5 : 8} — Socratic understanding assessment ${n}; follow skills/engineer/references/examiner-protocol.md):`);
    if (!a.blueprint) {
        L.push(`1. ${agentLine(ctx, s.stage, escalate)} in BLUEPRINT mode. Provide: requirement, plan, ${EU} diff, ${EU} learn context${n === 2 ? ', and emphasise code changed during test repairs, regression risk, failure handling and production troubleshooting' : ''}.`);
        L.push(`2. Submit: ${EU} assess blueprint --stdin <<'EOF'\n{"concepts":[...],"questions":[...]}\nEOF`);
        return L;
    }
    const ev = evaluateAssessment(a, ctx.cfg, ctx.cfg.assessment.minQuestions[a.size ?? 'small']);
    const graded = new Set(a.grades.map((g) => g.questionId));
    const answers = readAnswers(s, n);
    const ungradedAnswered = [...new Set(answers.filter((x) => x.questionId && !graded.has(x.questionId)).map((x) => x.questionId))];
    const remaining = a.blueprint.questions.filter((q) => !graded.has(q.id) && !ungradedAnswered.includes(q.id));
    L.push(`Size: ${a.size}; graded ${ev.gradedQuestions} (min ${ctx.cfg.assessment.minQuestions[a.size ?? 'small']}); provisional ${ev.weightedScore}%; open question: ${a.openQuestionId ?? 'none'}; failed rounds: ${a.failedRounds}`);
    if (ev.missingDimensions.length)
        L.push(`Dimensions still to assess: ${ev.missingDimensions.join(', ')}`);
    if (ev.strategyChange.length)
        L.push(`REPEATED MISUNDERSTANDING on ${ev.strategyChange.join(', ')} — change teaching strategy (concrete trace with real values, smaller step, contrast with a counterexample). Do not repeat the same explanation.`);
    if (escalate)
        L.push(`Escalation: use model "${ctx.cfg.models.examinerEscalation}" for the examiner from now on.`);
    L.push('Conduct in the MAIN conversation, one question at a time:');
    L.push(`- Before asking a question: ${EU} assess ask --question <id>   (the user's replies are captured verbatim by the hook)`);
    L.push('- If the user asks their own question (Explore mode), answer it from real code, then resume the open question.');
    L.push('- Use hints progressively; never reveal the full answer immediately; re-test a taught concept with a different scenario (assess extend).');
    if (ungradedAnswered.length)
        L.push(`- Answered but ungraded: ${ungradedAnswered.join(', ')} → grade them (examiner agent, ${EU} assess transcript) then: ${EU} assess grade --fingerprint ${fp} --stdin`);
    if (remaining.length)
        L.push(`- Remaining questions: ${remaining.map((q) => `${q.id}[${q.dimension}]`).join(', ')}`);
    L.push(`- When coverage is complete: ${EU} assess finish   (controller computes pass/fail; only the user can override)`);
    if (ev.complete && !ev.passed)
        L.push(`Not yet passing: ${ev.reasons.join('; ')}`);
    return L;
}
