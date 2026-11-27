import { atomicWrite } from '../util/fs.js';
import { DIMENSIONS } from '../state/schema.js';
function assessmentLine(n, a) {
    const ev = a.evaluations[a.evaluations.length - 1];
    const out = [`### Assessment ${n}: ${a.status}${a.status === 'OVERRIDDEN' ? ' (manual override — NOT a pass)' : ''}`];
    if (ev) {
        out.push(`- Weighted score: ${ev.weightedScore}% (graded questions: ${ev.gradedQuestions})`);
        out.push(`- Dimensions: ${DIMENSIONS.map((d) => `${d} ${ev.dimensionScores[d] ?? '—'}/4`).join(', ')}`);
        if (ev.unresolvedCritical.length)
            out.push(`- Unresolved critical misunderstandings: ${ev.unresolvedCritical.join('; ')}`);
        if (!ev.passed && ev.reasons.length)
            out.push(`- Gaps at completion: ${ev.reasons.join('; ')}`);
    }
    if (a.override)
        out.push(`- Override reason: ${a.override.reason} (${a.override.at})`);
    if (a.unresolvedQuestions.length)
        out.push(`- Unresolved questions: ${a.unresolvedQuestions.join('; ')}`);
    return out;
}
/** Final manual-handoff report, generated from recorded evidence only. */
export function buildReport(ctx) {
    const s = ctx.state;
    const plan = ctx.plan();
    const report = ctx.scope(false);
    const L = [];
    L.push(`# Engineer & Understand — handoff report`);
    L.push('');
    L.push(`- Workflow: ${s.id}  •  Status: **${s.stage}**`);
    L.push(`- Repository: ${s.repoRoot}  •  Branch: ${s.baseline.branch ?? '(detached/unborn)'}  •  Baseline HEAD: ${s.baseline.head ?? '(no commits)'}`);
    L.push(`- Code fingerprint: ${report.fingerprint}`);
    L.push(`- **No commits, pushes, merges or deployments were performed by this workflow.**`);
    L.push('');
    L.push('## Requirement (verbatim)');
    L.push('');
    L.push('```text');
    L.push(s.requirement);
    L.push('```');
    L.push('');
    if (plan) {
        L.push(`## Implementation summary (plan ${s.plan.approved ?? s.plan.current})`);
        L.push('');
        L.push(plan.approach);
        L.push('');
    }
    L.push('## Changed files and justification');
    L.push('');
    L.push('| File | Change | +/− | In scope | Ledger justification |');
    L.push('|---|---|---|---|---|');
    for (const f of report.files) {
        const led = s.ledger.find((l) => l.file === f.path);
        L.push(`| ${f.path} | ${f.kind}${f.userOwned ? ' (had user edits)' : ''} | +${f.added}/−${f.removed} | ${f.inScope ? f.scopeSource : '**NO**'} | ${led ? led.reason.replace(/\|/g, '/') : f.scopeSource === 'plan-tests' ? 'test file' : '—'} |`);
    }
    if (report.violations.length) {
        L.push('');
        L.push('Controller scope findings:');
        for (const v of report.violations)
            L.push(`- [${v.severity}] ${v.code}: ${v.message}`);
    }
    L.push('');
    L.push('## Scope reviews');
    for (const r of s.reviews)
        L.push(`- ${r.id} ${r.verdict} (${r.phase}, ${r.fingerprint}): ${r.summary}`);
    if (s.scopeExpansions.length) {
        L.push('');
        L.push('Scope expansions:');
        for (const x of s.scopeExpansions)
            L.push(`- ${x.id} ${x.status}: ${x.files.map((f) => f.path).join(', ')} — ${x.justification}`);
    }
    L.push('');
    L.push('## Tests executed (controller-recorded)');
    for (const t of s.tests.runs) {
        L.push(`- ${t.id} [${t.stage}${t.baseline ? ', baseline' : ''}] \`${t.command}\` → ${t.timedOut ? 'TIMED OUT' : `exit ${t.exitCode}`} (${Math.round(t.durationMs / 1000)}s, ${t.fingerprint})`);
    }
    if (!s.tests.runs.length)
        L.push('- No tests were executed.');
    const concl = s.tests.conclusions[s.tests.conclusions.length - 1];
    if (concl) {
        L.push('');
        L.push(`Conclusion ${concl.id}: **${concl.status}**${concl.accepted ? '' : ' (not accepted)'} after ${concl.repairCycles} repair cycle(s). ${concl.summary}`);
        for (const c of concl.classification)
            L.push(`- ${c.category}: ${c.item}${c.note ? ` — ${c.note}` : ''}`);
        if (concl.limitations.length)
            L.push(`- Limitations: ${concl.limitations.join('; ')}`);
    }
    L.push('');
    L.push('## Final verification');
    const fr = s.finalReviews[s.finalReviews.length - 1];
    if (fr) {
        L.push(`- ${fr.id} ${fr.verdict}; requirement fulfilled: ${fr.requirementFulfilled}. ${fr.summary}`);
        for (const [k, v] of [
            ['Missing cases', fr.missingCases],
            ['Regression risks', fr.regressionRisks],
            ['Security', fr.security],
            ['Plan deviations', fr.planDeviations],
            ['Unresolved assumptions', fr.unresolvedAssumptions],
        ])
            if (v.length)
                L.push(`- ${k}: ${v.join('; ')}`);
    }
    else
        L.push('- Not performed.');
    L.push('');
    L.push('## Understanding');
    L.push(...assessmentLine(1, s.assessments['1']));
    L.push(...assessmentLine(2, s.assessments['2']));
    const overrides = s.humanActions.filter((h) => h.action === 'override');
    L.push('');
    L.push('## Manual overrides and human decisions');
    if (!s.humanActions.length)
        L.push('- None.');
    for (const h of s.humanActions)
        L.push(`- ${h.at} ${h.action} ${h.target}${h.text ? `: ${h.text}` : ''}`);
    if (overrides.length)
        L.push(`- **${overrides.length} checkpoint(s) were OVERRIDDEN, not passed.**`);
    if (s.invalidations.length) {
        L.push('');
        L.push('## Invalidations');
        for (const i of s.invalidations)
            L.push(`- ${i.at}: ${i.reason}`);
    }
    if (s.warnings.length) {
        L.push('');
        L.push('## Warnings');
        for (const w of s.warnings)
            L.push(`- ${w}`);
    }
    L.push('');
    L.push('## Known limitations');
    L.push('- Passing tests are evidence, not proof of correctness.');
    L.push('- Understanding scores are model-graded against your captured answers; treat them as a learning signal, not certification.');
    L.push('');
    L.push('## Your next steps (manual)');
    L.push('');
    L.push('```bash');
    L.push('git status');
    L.push('git diff            # review every hunk yourself');
    L.push('git add -p          # stage deliberately');
    L.push('git commit          # only when you are satisfied');
    L.push('```');
    return L.join('\n') + '\n';
}
export function writeReport(ctx) {
    const text = buildReport(ctx);
    atomicWrite(ctx.sp.report, text);
    return ctx.sp.report;
}
