import { nowIso } from '../util/fs.js';
/** Allowed stage transitions. Anything not listed is rejected by the controller. */
export const TRANSITIONS = {
    RECON: ['PLANNING', 'BLOCKED', 'CANCELLED'],
    PLANNING: ['AWAITING_PLAN_APPROVAL', 'BLOCKED', 'CANCELLED'],
    AWAITING_PLAN_APPROVAL: ['IMPLEMENTING', 'PLANNING', 'AWAITING_PLAN_APPROVAL', 'CANCELLED'],
    IMPLEMENTING: ['SCOPE_REVIEW', 'BLOCKED', 'CANCELLED'],
    SCOPE_REVIEW: ['IMPLEMENTING', 'ASSESSMENT_1', 'TESTING', 'FINAL_REVIEW', 'BLOCKED', 'CANCELLED'],
    ASSESSMENT_1: ['TESTING', 'SCOPE_REVIEW', 'CANCELLED'],
    TESTING: ['SCOPE_REVIEW', 'FINAL_REVIEW', 'BLOCKED', 'CANCELLED'],
    FINAL_REVIEW: ['ASSESSMENT_2', 'IMPLEMENTING', 'SCOPE_REVIEW', 'BLOCKED', 'CANCELLED'],
    ASSESSMENT_2: ['READY_FOR_MANUAL_REVIEW', 'SCOPE_REVIEW', 'CANCELLED'],
    READY_FOR_MANUAL_REVIEW: [],
    BLOCKED: ['RECON', 'PLANNING', 'IMPLEMENTING', 'SCOPE_REVIEW', 'TESTING', 'FINAL_REVIEW', 'CANCELLED'],
    CANCELLED: [],
};
/** Stages in which the code under examination/verification must not change. */
export const FROZEN_STAGES = ['ASSESSMENT_1', 'FINAL_REVIEW', 'ASSESSMENT_2'];
/** Stages in which agents work autonomously (Stop hook may nudge once). */
export const AUTOMATED_STAGES = ['RECON', 'PLANNING', 'IMPLEMENTING', 'SCOPE_REVIEW', 'TESTING', 'FINAL_REVIEW'];
/** Stages in which in-scope source edits are permitted. */
export const EDIT_STAGES = ['IMPLEMENTING', 'TESTING'];
export const PRE_APPROVAL_STAGES = ['RECON', 'PLANNING', 'AWAITING_PLAN_APPROVAL'];
export class TransitionError extends Error {
}
export function canTransition(from, to) {
    return TRANSITIONS[from].includes(to);
}
export function enterStage(state, to, reason, fingerprint, events) {
    const from = state.stage;
    if (!canTransition(from, to)) {
        throw new TransitionError(`Transition ${from} -> ${to} is not allowed (${reason}).`);
    }
    if (to === 'BLOCKED') {
        state.blockedFrom = from;
    }
    state.stage = to;
    state.stageEnteredAt = nowIso();
    state.stageFingerprint = fingerprint;
    state.history.push({ stage: to, at: state.stageEnteredAt, reason });
    state.nudge = { stageEnteredAt: state.stageEnteredAt, count: 0 };
    events.push({ type: 'stage_changed', actor: 'controller', data: { from, to, reason, fingerprint } });
}
export const STAGE_LABELS = {
    RECON: { n: '1', title: 'Codebase reconnaissance', agent: 'recon' },
    PLANNING: { n: '2', title: 'Implementation planning', agent: 'architect' },
    AWAITING_PLAN_APPROVAL: { n: '2', title: 'Plan approval (human gate)', agent: null },
    IMPLEMENTING: { n: '3', title: 'Implementation', agent: 'developer' },
    SCOPE_REVIEW: { n: '4', title: 'Independent scope review', agent: 'scope-reviewer' },
    ASSESSMENT_1: { n: '5', title: 'First understanding assessment (gate)', agent: 'examiner' },
    TESTING: { n: '6', title: 'Test generation, execution and repair', agent: 'test-engineer' },
    FINAL_REVIEW: { n: '7', title: 'Independent final verification', agent: 'final-reviewer' },
    ASSESSMENT_2: { n: '8', title: 'Final understanding assessment (gate)', agent: 'examiner' },
    READY_FOR_MANUAL_REVIEW: { n: '9', title: 'Ready for manual Git review', agent: null },
    BLOCKED: { n: '-', title: 'Blocked (needs human decision)', agent: null },
    CANCELLED: { n: '-', title: 'Cancelled', agent: null },
};
