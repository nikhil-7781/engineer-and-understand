/**
 * Typed, versioned workflow-state schema. Every persisted session file
 * carries `schemaVersion`; loading validates the shape before use so a
 * malformed or hand-edited file is reported instead of trusted.
 */
export const SCHEMA_VERSION = 1;
export const STAGES = [
    'RECON',
    'PLANNING',
    'AWAITING_PLAN_APPROVAL',
    'IMPLEMENTING',
    'SCOPE_REVIEW',
    'ASSESSMENT_1',
    'TESTING',
    'FINAL_REVIEW',
    'ASSESSMENT_2',
    'READY_FOR_MANUAL_REVIEW',
    'BLOCKED',
    'CANCELLED',
];
export const TERMINAL_STAGES = ['READY_FOR_MANUAL_REVIEW', 'CANCELLED'];
export const DIMENSIONS = [
    'execution_flow',
    'design_reasoning',
    'integration',
    'failure_modes',
    'tests',
];
export function emptyAssessment() {
    return {
        status: 'NOT_STARTED',
        size: null,
        blueprint: null,
        blueprintFingerprint: null,
        fileIds: {},
        openQuestionId: null,
        asked: [],
        grades: [],
        answerSeq: 0,
        failedRounds: 0,
        evaluations: [],
        unresolvedQuestions: [],
        explored: [],
        override: null,
        completedAt: null,
        completedFingerprint: null,
    };
}
export class StateValidationError extends Error {
}
function req(cond, msg) {
    if (!cond)
        throw new StateValidationError(msg);
}
/** Structural validation of a loaded state file. Throws StateValidationError. */
export function validateState(raw) {
    req(raw && typeof raw === 'object' && !Array.isArray(raw), 'state is not an object');
    const s = raw;
    req(s.schemaVersion === SCHEMA_VERSION, `unsupported schemaVersion ${String(s.schemaVersion)} (expected ${SCHEMA_VERSION})`);
    for (const k of ['id', 'projectId', 'repoRoot', 'requirement', 'createdAt', 'stageEnteredAt', 'stageFingerprint', 'lastEventHash'])
        req(typeof s[k] === 'string', `field ${k} must be a string`);
    req(typeof s.stage === 'string' && STAGES.includes(s.stage), `invalid stage ${String(s.stage)}`);
    req(typeof s.seq === 'number', 'field seq must be a number');
    for (const k of ['history', 'ledger', 'scopeExpansions', 'reviews', 'finalReviews', 'humanActions', 'invalidations', 'warnings'])
        req(Array.isArray(s[k]), `field ${k} must be an array`);
    const plan = s.plan;
    req(plan && Array.isArray(plan.revisions), 'plan.revisions must be an array');
    const tests = s.tests;
    req(tests && Array.isArray(tests.runs) && Array.isArray(tests.conclusions), 'tests.runs/conclusions must be arrays');
    const a = s.assessments;
    req(a && a['1'] && a['2'], 'assessments.1 and assessments.2 required');
    for (const n of ['1', '2']) {
        const x = a[n];
        req(Array.isArray(x.grades) && Array.isArray(x.asked), `assessments.${n} malformed`);
    }
    const b = s.baseline;
    req(b && Array.isArray(b.dirtyFiles), 'baseline.dirtyFiles must be an array');
    return raw;
}
