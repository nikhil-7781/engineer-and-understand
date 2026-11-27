import { DIMENSIONS, type AssessmentState, type Blueprint, type BlueprintQuestion, type Dimension, type Evaluation, type Grade } from '../state/schema.js';
import type { Config } from '../controller/config.js';
import { normalizeRepoPath } from '../util/paths.js';
import { nowIso } from '../util/fs.js';

const QUESTION_TYPES = [
  'predict_output',
  'trace_execution',
  'purpose_of_change',
  'rejected_alternative',
  'diagnose_failure',
  'edge_case',
  'integration',
  'removal_impact',
  'design_tradeoff',
  'test_reasoning',
  'rederive_approach',
  'production_troubleshooting',
];

export { QUESTION_TYPES };

export interface BlueprintRules {
  size: 'small' | 'medium' | 'large';
  minQuestions: number;
  /** Files that must be covered by at least one concept (e.g. changed during test repairs). */
  mustCoverFiles: string[];
}

function str(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

/** Validate and normalise an examiner-produced blueprint. Returns errors (empty = valid). */
export function validateBlueprint(raw: unknown, rules: BlueprintRules): { blueprint: Blueprint | null; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') return { blueprint: null, errors: ['blueprint must be a JSON object'] };
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.concepts) || !Array.isArray(r.questions)) return { blueprint: null, errors: ['blueprint needs "concepts" and "questions" arrays'] };
  const concepts: Blueprint['concepts'] = [];
  const conceptIds = new Set<string>();
  r.concepts.forEach((c: any, i: number) => {
    if (!c || !str(c.id) || !str(c.title)) return errors.push(`concepts[${i}] needs id and title`);
    if (!DIMENSIONS.includes(c.dimension)) return errors.push(`concepts[${i}].dimension must be one of ${DIMENSIONS.join(', ')}`);
    if (conceptIds.has(c.id)) return errors.push(`duplicate concept id ${c.id}`);
    const files: string[] = [];
    for (const f of Array.isArray(c.files) ? c.files : []) {
      const n = normalizeRepoPath(String(f));
      if (!n) errors.push(`concepts[${i}] has invalid file path ${String(f)}`);
      else files.push(n);
    }
    conceptIds.add(c.id);
    concepts.push({ id: c.id, title: c.title, dimension: c.dimension, files, critical: Boolean(c.critical) });
  });
  const questions: BlueprintQuestion[] = [];
  const qIds = new Set<string>();
  r.questions.forEach((q: any, i: number) => {
    if (!q || !str(q.id) || !str(q.prompt)) return errors.push(`questions[${i}] needs id and prompt`);
    if (qIds.has(q.id)) return errors.push(`duplicate question id ${q.id}`);
    if (!conceptIds.has(q.conceptId)) return errors.push(`questions[${i}].conceptId ${String(q.conceptId)} is not a defined concept`);
    if (!DIMENSIONS.includes(q.dimension)) return errors.push(`questions[${i}].dimension invalid`);
    if (q.mode !== 'rederive' && q.mode !== 'demonstrate') return errors.push(`questions[${i}].mode must be rederive or demonstrate`);
    if (!Array.isArray(q.expectedPoints) || q.expectedPoints.filter(str).length === 0) return errors.push(`questions[${i}] needs expectedPoints`);
    if (!Array.isArray(q.hints) || q.hints.filter(str).length === 0) return errors.push(`questions[${i}] needs at least one progressive hint`);
    if (/multiple.?choice|mcq|true.?false|quiz/i.test(String(q.type ?? ''))) {
      return errors.push('multiple-choice questions are not accepted; use open-ended project-specific questions');
    }
    qIds.add(q.id);
    questions.push({
      id: q.id,
      conceptId: q.conceptId,
      dimension: q.dimension,
      mode: q.mode,
      type: QUESTION_TYPES.includes(q.type) ? q.type : 'other',
      prompt: q.prompt,
      expectedPoints: q.expectedPoints.filter(str),
      hints: q.hints.filter(str),
      executionPath: Boolean(q.executionPath),
    });
  });
  if (questions.length < rules.minQuestions) errors.push(`a ${rules.size} change needs at least ${rules.minQuestions} questions (got ${questions.length})`);
  for (const d of DIMENSIONS) if (!questions.some((q) => q.dimension === d)) errors.push(`no question covers dimension ${d}`);
  if (!questions.some((q) => q.executionPath && q.dimension === 'execution_flow'))
    errors.push('at least one execution_flow question must set executionPath: true (independent explanation of the affected execution path)');
  for (const f of rules.mustCoverFiles) {
    if (!concepts.some((c) => c.files.includes(f))) errors.push(`file ${f} changed since the previous assessment and must be covered by a concept`);
  }
  return { blueprint: errors.length ? null : { concepts, questions }, errors };
}

function latestGrades(grades: Grade[]): Map<string, Grade> {
  const m = new Map<string, Grade>();
  for (const g of grades) m.set(g.questionId, g);
  return m;
}

/**
 * Deterministic pass/fail computation from evidence-linked grades.
 * Dimension score = mean of the latest grade of each graded question in that
 * dimension (0-4). Weighted score = sum(weight_d * score_d / 4).
 */
export function evaluateAssessment(a: AssessmentState, cfg: Config, minQuestions: number): Evaluation {
  const bp = a.blueprint;
  const latest = latestGrades(a.grades);
  const qById = new Map((bp?.questions ?? []).map((q) => [q.id, q]));
  const dimScores: Partial<Record<Dimension, number>> = {};
  const missing: Dimension[] = [];
  for (const d of DIMENSIONS) {
    const vals = [...latest.values()].filter((g) => qById.get(g.questionId)?.dimension === d).map((g) => g.score);
    if (vals.length === 0) missing.push(d);
    else dimScores[d] = Math.round((vals.reduce((x, y) => x + y, 0) / vals.length) * 100) / 100;
  }
  let weighted = 0;
  for (const d of DIMENSIONS) weighted += (cfg.assessment.weights[d] * (dimScores[d] ?? 0)) / 4;
  weighted = Math.round(weighted * 10) / 10;

  // critical misconceptions: unresolved unless a later grade on the same concept scores >= 3 without a critical misconception
  const unresolved: string[] = [];
  const conceptOf = (qid: string) => qById.get(qid)?.conceptId ?? qid;
  a.grades.forEach((g, i) => {
    if (!g.misconception?.critical) return;
    const concept = conceptOf(g.questionId);
    const resolvedLater = a.grades.slice(i + 1).some((h) => conceptOf(h.questionId) === concept && h.score >= 3 && !h.misconception?.critical);
    if (!resolvedLater) unresolved.push(`${concept}: ${g.misconception.description}`);
  });
  const execOk = [...latest.values()].some((g) => {
    const q = qById.get(g.questionId);
    return q?.executionPath && g.score >= 3;
  });

  // repeated misunderstanding detection -> strategy change
  const lowByConcept = new Map<string, number>();
  for (const g of a.grades) if (g.score <= 1) lowByConcept.set(conceptOf(g.questionId), (lowByConcept.get(conceptOf(g.questionId)) ?? 0) + 1);
  const strategyChange = [...lowByConcept.entries()].filter(([, n]) => n >= 2).map(([c]) => c);

  const graded = latest.size;
  const complete = missing.length === 0 && graded >= minQuestions;
  const reasons: string[] = [];
  if (missing.length) reasons.push(`dimensions not yet assessed: ${missing.join(', ')}`);
  if (graded < minQuestions) reasons.push(`only ${graded}/${minQuestions} required questions graded`);
  if (weighted < cfg.assessment.passThreshold) reasons.push(`weighted score ${weighted}% is below ${cfg.assessment.passThreshold}%`);
  for (const d of DIMENSIONS) {
    const s = dimScores[d];
    if (s !== undefined && s < cfg.assessment.minDimensionScore) reasons.push(`${d} scored ${s}/4 (minimum ${cfg.assessment.minDimensionScore}/4)`);
  }
  if (unresolved.length) reasons.push(`unresolved critical misunderstanding(s): ${unresolved.join('; ')}`);
  if (!execOk) reasons.push('affected execution path has not yet been explained independently (executionPath question >= 3/4)');
  const passed = complete && reasons.length === 0;
  return {
    at: nowIso(),
    complete,
    passed,
    weightedScore: weighted,
    dimensionScores: dimScores,
    missingDimensions: missing,
    unresolvedCritical: unresolved,
    executionPathDemonstrated: execOk,
    reasons,
    strategyChange,
    gradedQuestions: graded,
  };
}
