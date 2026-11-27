import { nowIso } from '../util/fs.js';
import { enterStage } from './machine.js';
import { UserError, bindClaudeSession, cancelWorkflow, loadPlan, overrideAssessment, routeAfterTests, } from './workflow.js';
import * as path from 'node:path';
import { atomicWriteJson, sha256 } from '../util/fs.js';
import * as fs from 'node:fs';
const SLASH_RE = /^\/(?:engineer-and-understand:)?engineer\s+(approve|reject|override|cancel|unblock|resume)\b([\s\S]*)$/i;
const BARE_APPROVE_RE = /^(?:approve|approved|lgtm)(?:\s+(?:the\s+)?(?:plan|scope(?:\s+expansion)?|expansion|limitations))?\s*[.!]?$/i;
/**
 * Claude Code delivers some harness-generated messages (e.g. background-agent
 * `<task-notification>` blocks) through UserPromptSubmit. Those were not typed
 * by the human and must never count as decisions or assessment evidence.
 */
export function isSystemInjected(prompt) {
    const p = prompt.trim();
    if (/^<(task-notification|system-reminder|local-command-[a-z]+|command-[a-z]+|bash-[a-z]+|user-memory-input)\b/i.test(p))
        return true;
    return /^<([a-z][a-z0-9_-]*)(\s[^>]*)?>[\s\S]*<\/\1>\s*$/i.test(p);
}
/**
 * Parse a raw user prompt (exactly as typed, delivered by the UserPromptSubmit
 * hook) into a human workflow command. Only the hook and the explicit
 * `human` CLI escape hatch apply these; agents have no approval API.
 */
export function parseHumanCommand(prompt) {
    if (isSystemInjected(prompt))
        return null;
    const p = prompt.trim();
    const m = SLASH_RE.exec(p);
    if (m)
        return { kind: m[1].toLowerCase(), text: m[2].trim(), bare: false };
    if (BARE_APPROVE_RE.test(p))
        return { kind: 'approve', text: '', bare: true };
    return null;
}
function record(ctx, cmd, target, meta) {
    const action = {
        id: `H${ctx.state.humanActions.length + 1}`,
        action: cmd.kind,
        target,
        text: cmd.text,
        at: nowIso(),
        source: meta.source,
        claudeSessionId: meta.claudeSessionId,
        promptId: meta.promptId,
    };
    ctx.state.humanActions.push(action);
    ctx.events.push({ type: 'human_action', actor: 'human', data: action });
}
/** Apply a human command to the active workflow. Returns a short message for Claude/the user. */
export function applyHumanCommand(ctx, cmd, meta) {
    const s = ctx.state;
    const gate = s.pendingGate;
    switch (cmd.kind) {
        case 'approve': {
            if (!gate) {
                if (cmd.bare)
                    return '';
                throw new UserError(`Nothing is awaiting approval (stage ${s.stage}).`);
            }
            if (gate.kind === 'plan_approval') {
                if (s.plan.current !== gate.planRevision)
                    throw new UserError('The plan changed after the approval request; review the latest plan.');
                s.plan.approved = gate.planRevision;
                const meta2 = s.plan.revisions.find((r) => r.id === gate.planRevision);
                if (meta2)
                    meta2.approvedAt = nowIso();
                s.pendingGate = null;
                record(ctx, cmd, `plan ${gate.planRevision}`, meta);
                enterStage(s, 'IMPLEMENTING', `plan ${gate.planRevision} approved by user`, ctx.changes().fingerprint, ctx.events);
                return `Plan ${gate.planRevision} approved by the user. Implementation may begin within the approved scope.`;
            }
            if (gate.kind === 'scope_expansion') {
                const req = s.scopeExpansions.find((x) => x.id === gate.requestId);
                if (!req)
                    throw new UserError('Scope expansion request not found.');
                const base = loadPlan(ctx.sp, s.plan.approved ?? s.plan.current);
                const amended = {
                    ...base,
                    files: [
                        ...base.files,
                        ...req.files
                            .filter((f) => !base.files.some((b) => b.path === f.path))
                            .map((f) => ({
                            path: f.path,
                            change: fs.existsSync(path.join(ctx.root, f.path)) ? 'modify' : 'create',
                            components: [],
                            reason: `[scope expansion ${req.id}] ${f.reason}`,
                        })),
                    ],
                };
                const number = s.plan.revisions.length + 1;
                const hash = sha256(JSON.stringify(amended)).slice(0, 12);
                const id = `P${number}-${hash.slice(0, 8)}`;
                atomicWriteJson(path.join(ctx.sp.plansDir, `${id}.json`), amended);
                s.plan.revisions.push({ id, number, submittedAt: nowIso(), hash, kind: 'amendment', approvedAt: nowIso() });
                s.plan.current = id;
                s.plan.approved = id;
                req.status = 'APPROVED';
                req.decidedAt = nowIso();
                req.planRevision = id;
                s.pendingGate = null;
                record(ctx, cmd, `scope expansion ${req.id}`, meta);
                return `Scope expansion ${req.id} approved (${req.files.map((f) => f.path).join(', ')}); plan amended to ${id}.`;
            }
            // test_limitations
            const c = s.tests.conclusions.find((x) => x.id === gate.conclusionId);
            if (!c)
                throw new UserError('Test conclusion not found.');
            if (c.fingerprint !== ctx.changes().fingerprint)
                throw new UserError('Code changed since the test conclusion; tests must be re-run.');
            c.accepted = true;
            s.pendingGate = null;
            record(ctx, cmd, `test limitations ${c.id}`, meta);
            routeAfterTests(ctx, c.fingerprint);
            return `Test limitations in ${c.id} accepted by the user; they will appear in the final report.`;
        }
        case 'reject': {
            if (!gate)
                throw new UserError('Nothing is awaiting a decision.');
            if (!cmd.text)
                throw new UserError('Please include feedback: /engineer reject <what should change>');
            if (gate.kind === 'plan_approval') {
                s.plan.feedback.push(cmd.text);
                s.pendingGate = null;
                record(ctx, cmd, `plan ${gate.planRevision}`, meta);
                enterStage(s, 'PLANNING', 'plan rejected by user', ctx.changes().fingerprint, ctx.events);
                return `Plan ${gate.planRevision} rejected. Feedback recorded; the architect must revise the plan.`;
            }
            if (gate.kind === 'scope_expansion') {
                const req = s.scopeExpansions.find((x) => x.id === gate.requestId);
                if (req) {
                    req.status = 'REJECTED';
                    req.decidedAt = nowIso();
                }
                s.pendingGate = null;
                record(ctx, cmd, `scope expansion ${gate.requestId}`, meta);
                return `Scope expansion ${gate.requestId} rejected: ${cmd.text}. Continue within the approved scope or report the limitation.`;
            }
            s.pendingGate = null;
            record(ctx, cmd, `test limitations ${gate.conclusionId}`, meta);
            return `Test limitations rejected: ${cmd.text}. Continue repairing within the repair budget or conclude BLOCKED.`;
        }
        case 'override': {
            if (s.stage !== 'ASSESSMENT_1' && s.stage !== 'ASSESSMENT_2') {
                throw new UserError('Overrides apply only to the understanding assessments (stages 5 and 8).');
            }
            const n = s.stage === 'ASSESSMENT_1' ? 1 : 2;
            record(ctx, cmd, `assessment ${n}`, meta);
            overrideAssessment(ctx, cmd.text);
            return `Assessment ${n} recorded as OVERRIDDEN (not passed). Reason: ${cmd.text}`;
        }
        case 'cancel': {
            record(ctx, cmd, 'workflow', meta);
            cancelWorkflow(ctx, cmd.text || 'cancelled by user');
            return 'Workflow cancelled by the user. Working tree left untouched.';
        }
        case 'unblock': {
            if (s.stage !== 'BLOCKED' || !s.blockedFrom)
                throw new UserError('The workflow is not blocked.');
            const to = s.blockedFrom;
            if (to === 'TESTING')
                s.tests.extraCycles += 1;
            if (to === 'IMPLEMENTING')
                s.reworkCount = Math.max(0, ctx.cfg.limits.maxReworkCycles - 1);
            record(ctx, cmd, `unblock -> ${to}`, meta);
            s.blockedReason = null;
            enterStage(s, to, `unblocked by user${cmd.text ? `: ${cmd.text}` : ''}`, ctx.changes().fingerprint, ctx.events);
            s.blockedFrom = null;
            return `Unblocked; returning to ${to}${to === 'TESTING' ? ' with one extra repair cycle' : ''}.${cmd.text ? ` User guidance: ${cmd.text}` : ''}`;
        }
        case 'resume': {
            bindClaudeSession(ctx, meta.claudeSessionId);
            return '';
        }
    }
}
