/**
 * Typed, versioned workflow-state schema. Every persisted session file
 * carries `schemaVersion`; loading validates the shape before use so a
 * malformed or hand-edited file is reported instead of trusted.
 */

export const SCHEMA_VERSION = 1 as const;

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
] as const;
export type Stage = (typeof STAGES)[number];

export const TERMINAL_STAGES: Stage[] = ['READY_FOR_MANUAL_REVIEW', 'CANCELLED'];

export const DIMENSIONS = [
  'execution_flow',
  'design_reasoning',
  'integration',
  'failure_modes',
  'tests',
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export type Verdict = 'PASS' | 'REWORK_REQUIRED' | 'BLOCKED';

export interface PlanFile {
  path: string;
  change: 'modify' | 'create' | 'delete';
  components: string[];
  reason: string;
}

export interface Plan {
  requirementInterpretation: string;
  currentBehavior: string;
  desiredBehavior: string;
  approach: string;
  files: PlanFile[];
  testFiles: string[];
  outOfScope: string[];
  preserve: string[];
  tests: string[];
  risks: string[];
  assumptions: string[];
  alternatives: { option: string; whyRejected: string }[];
  validationCommands: string[];
}

export interface PlanRevisionMeta {
  id: string;
  number: number;
  submittedAt: string;
  hash: string;
  kind: 'initial' | 'revision' | 'amendment';
  approvedAt?: string;
}

export type Gate =
  | { kind: 'plan_approval'; planRevision: string; openedAt: string }
  | { kind: 'scope_expansion'; requestId: string; openedAt: string }
  | { kind: 'test_limitations'; conclusionId: string; openedAt: string };

export interface ScopeExpansion {
  id: string;
  files: { path: string; reason: string }[];
  justification: string;
  requestedAt: string;
  requestedInStage: Stage;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  decidedAt?: string;
  planRevision?: string;
}

export interface LedgerEntry {
  file: string;
  components: string[];
  originalBehavior: string;
  newBehavior: string;
  reason: string;
  requirement: string;
  verification: string;
  /** Computed by the controller from the approved plan; never taken from agent input. */
  approved: boolean;
  approvalSource: string;
  recordedAt: string;
  fingerprint: string;
}

export interface Finding {
  severity: 'critical' | 'major' | 'minor';
  category: string;
  file?: string;
  line?: number;
  message: string;
  action?: string;
}

export interface ReviewRecord {
  id: string;
  verdict: Verdict;
  summary: string;
  findings: Finding[];
  fingerprint: string;
  recordedAt: string;
  controllerViolations: { code: string; path?: string; message: string }[];
  phase: 'post-implementation' | 'post-testing' | 'post-rework' | 'revalidation';
}

export interface TestRun {
  id: string;
  label: string;
  command: string;
  stage: Stage;
  baseline: boolean;
  fingerprint: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  startedAt: string;
  logFile: string;
  outputTail: string;
}

export type TestCategory =
  | 'passing'
  | 'failing'
  | 'skipped'
  | 'not_executed'
  | 'environmental'
  | 'pre_existing'
  | 'regression';

export interface TestConclusion {
  id: string;
  status: 'PASSED' | 'PASSED_WITH_LIMITATIONS' | 'BLOCKED';
  summary: string;
  classification: { item: string; category: TestCategory; runIds: string[]; note: string }[];
  testsAdded: string[];
  limitations: string[];
  fingerprint: string;
  recordedAt: string;
  accepted: boolean;
  repairCycles: number;
}

export interface FinalReviewRecord {
  id: string;
  verdict: Verdict;
  requirementFulfilled: boolean;
  summary: string;
  scopeAdherence: string;
  behaviorPreservation: string;
  testAdequacy: string;
  missingCases: string[];
  regressionRisks: string[];
  security: string[];
  planDeviations: string[];
  unresolvedAssumptions: string[];
  findings: Finding[];
  fingerprint: string;
  recordedAt: string;
}

export interface BlueprintConcept {
  id: string;
  title: string;
  dimension: Dimension;
  files: string[];
  critical: boolean;
}

export interface BlueprintQuestion {
  id: string;
  conceptId: string;
  dimension: Dimension;
  mode: 'rederive' | 'demonstrate';
  type: string;
  prompt: string;
  expectedPoints: string[];
  hints: string[];
  executionPath: boolean;
}

export interface Blueprint {
  concepts: BlueprintConcept[];
  questions: BlueprintQuestion[];
}

export interface Grade {
  questionId: string;
  score: number;
  answerIds: string[];
  rationale: string;
  misconception?: { concept: string; critical: boolean; description: string } | null;
  gradedAt: string;
}

export interface Evaluation {
  at: string;
  complete: boolean;
  passed: boolean;
  weightedScore: number;
  dimensionScores: Partial<Record<Dimension, number>>;
  missingDimensions: Dimension[];
  unresolvedCritical: string[];
  executionPathDemonstrated: boolean;
  reasons: string[];
  strategyChange: string[];
  gradedQuestions: number;
}

export type AssessmentStatus =
  | 'NOT_STARTED'
  | 'IN_PROGRESS'
  | 'PASSED'
  | 'OVERRIDDEN'
  | 'INVALIDATED';

export interface AssessmentState {
  status: AssessmentStatus;
  size: 'small' | 'medium' | 'large' | null;
  blueprint: Blueprint | null;
  blueprintFingerprint: string | null;
  /** path -> content id at blueprint time, used to detect later material changes */
  fileIds: Record<string, string>;
  openQuestionId: string | null;
  asked: { questionId: string; at: string }[];
  grades: Grade[];
  answerSeq: number;
  failedRounds: number;
  evaluations: Evaluation[];
  unresolvedQuestions: string[];
  explored: string[];
  override: { reason: string; at: string } | null;
  completedAt: string | null;
  completedFingerprint: string | null;
}

export interface HumanAction {
  id: string;
  action: 'approve' | 'reject' | 'override' | 'cancel' | 'unblock' | 'resume';
  target: string;
  text: string;
  at: string;
  source: 'user-prompt-hook' | 'cli-human';
  claudeSessionId: string | null;
  promptId: string | null;
}

export interface Invalidation {
  at: string;
  reason: string;
  fromStage: Stage;
  toStage: Stage;
  oldFingerprint: string;
  newFingerprint: string;
}

export interface WorkflowState {
  schemaVersion: typeof SCHEMA_VERSION;
  id: string;
  projectId: string;
  repoRoot: string;
  requirement: string;
  createdAt: string;
  updatedAt: string;
  stage: Stage;
  stageEnteredAt: string;
  stageFingerprint: string;
  history: { stage: Stage; at: string; reason: string }[];
  blockedFrom: Stage | null;
  blockedReason: string | null;
  claudeSessionId: string | null;
  baseline: { head: string | null; branch: string | null; capturedAt: string; dirtyFiles: string[] };
  project: { languages: string[]; instructionFiles: string[]; testCommands: string[]; tooling: string[] };
  pendingGate: Gate | null;
  plan: { current: string | null; approved: string | null; revisions: PlanRevisionMeta[]; feedback: string[] };
  ledger: LedgerEntry[];
  scopeExpansions: ScopeExpansion[];
  reviews: ReviewRecord[];
  reworkCount: number;
  reworkFindings: Finding[];
  assessments: { '1': AssessmentState; '2': AssessmentState };
  tests: { runs: TestRun[]; conclusions: TestConclusion[]; extraCycles: number };
  finalReviews: FinalReviewRecord[];
  humanActions: HumanAction[];
  invalidations: Invalidation[];
  warnings: string[];
  nudge: { stageEnteredAt: string; count: number };
  reconReport: string | null;
  seq: number;
  lastEventHash: string;
  /** sha256 of the state without this field; maintained only by the controller */
  integrity?: string;
}

export function emptyAssessment(): AssessmentState {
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

export class StateValidationError extends Error {}

function req(cond: unknown, msg: string): void {
  if (!cond) throw new StateValidationError(msg);
}

/** Structural validation of a loaded state file. Throws StateValidationError. */
export function validateState(raw: unknown): WorkflowState {
  req(raw && typeof raw === 'object' && !Array.isArray(raw), 'state is not an object');
  const s = raw as Record<string, unknown>;
  req(s.schemaVersion === SCHEMA_VERSION, `unsupported schemaVersion ${String(s.schemaVersion)} (expected ${SCHEMA_VERSION})`);
  for (const k of ['id', 'projectId', 'repoRoot', 'requirement', 'createdAt', 'stageEnteredAt', 'stageFingerprint', 'lastEventHash'])
    req(typeof s[k] === 'string', `field ${k} must be a string`);
  req(typeof s.stage === 'string' && (STAGES as readonly string[]).includes(s.stage as string), `invalid stage ${String(s.stage)}`);
  req(typeof s.seq === 'number', 'field seq must be a number');
  for (const k of ['history', 'ledger', 'scopeExpansions', 'reviews', 'finalReviews', 'humanActions', 'invalidations', 'warnings'])
    req(Array.isArray(s[k]), `field ${k} must be an array`);
  const plan = s.plan as Record<string, unknown>;
  req(plan && Array.isArray(plan.revisions), 'plan.revisions must be an array');
  const tests = s.tests as Record<string, unknown>;
  req(tests && Array.isArray(tests.runs) && Array.isArray(tests.conclusions), 'tests.runs/conclusions must be arrays');
  const a = s.assessments as Record<string, unknown>;
  req(a && a['1'] && a['2'], 'assessments.1 and assessments.2 required');
  for (const n of ['1', '2']) {
    const x = a[n] as Record<string, unknown>;
    req(Array.isArray(x.grades) && Array.isArray(x.asked), `assessments.${n} malformed`);
  }
  const b = s.baseline as Record<string, unknown>;
  req(b && Array.isArray(b.dirtyFiles), 'baseline.dirtyFiles must be an array');
  return raw as WorkflowState;
}
