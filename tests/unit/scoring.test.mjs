import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAssessment, validateBlueprint } from '../../dist/assessment/scoring.js';
import { DEFAULT_CONFIG, validateConfig } from '../../dist/controller/config.js';
import { emptyAssessment, DIMENSIONS } from '../../dist/state/schema.js';

function bp() {
  return {
    concepts: DIMENSIONS.map((d, i) => ({ id: `C${i}`, title: d, dimension: d, files: ['src/a.js'], critical: i === 0 })),
    questions: DIMENSIONS.map((d, i) => ({ id: `Q${i}`, conceptId: `C${i}`, dimension: d, mode: 'demonstrate', type: 'trace_execution', executionPath: i === 0, prompt: 'p', expectedPoints: ['e'], hints: ['h'] })),
  };
}
const rules = { size: 'small', minQuestions: 5, mustCoverFiles: [] };

test('blueprint validation enforces coverage, execution path, hints and no multiple choice', () => {
  assert.deepEqual(validateBlueprint(bp(), rules).errors, []);
  const noExec = bp(); noExec.questions[0].executionPath = false;
  assert.match(validateBlueprint(noExec, rules).errors.join(), /executionPath/);
  const missingDim = bp(); missingDim.questions.pop();
  assert.match(validateBlueprint(missingDim, rules).errors.join(), /dimension tests/);
  const noHints = bp(); noHints.questions[1].hints = [];
  assert.match(validateBlueprint(noHints, rules).errors.join(), /hint/);
  const mc = bp(); mc.questions[2].type = 'multiple_choice';
  assert.match(validateBlueprint(mc, rules).errors.join(), /multiple-choice/);
  assert.match(validateBlueprint(bp(), { ...rules, minQuestions: 7, size: 'medium' }).errors.join(), /at least 7/);
  assert.match(validateBlueprint(bp(), { ...rules, mustCoverFiles: ['src/b.js'] }).errors.join(), /src\/b\.js/);
  const badPath = bp(); badPath.concepts[0].files = ['../etc/passwd'];
  assert.match(validateBlueprint(badPath, rules).errors.join(), /invalid file path/);
});

function withGrades(scores, extra = {}) {
  const a = { ...emptyAssessment(), blueprint: validateBlueprint(bp(), rules).blueprint, size: 'small' };
  a.grades = scores.map((s, i) => ({ questionId: `Q${i}`, score: s, answerIds: ['A'], rationale: 'r', misconception: null, gradedAt: '' }));
  Object.assign(a, extra);
  return a;
}

test('weighted scoring: default thresholds 85% and min 3/4 per dimension', () => {
  const all4 = evaluateAssessment(withGrades([4, 4, 4, 4, 4]), DEFAULT_CONFIG, 5);
  assert.equal(all4.weightedScore, 100);
  assert.equal(all4.passed, true);
  const mixed = evaluateAssessment(withGrades([4, 4, 3, 3, 3]), DEFAULT_CONFIG, 5);
  // 25*1 + 25*1 + 20*.75 + 20*.75 + 10*.75 = 87.5
  assert.equal(mixed.weightedScore, 87.5);
  assert.equal(mixed.passed, true);
  const low = evaluateAssessment(withGrades([4, 4, 4, 4, 2]), DEFAULT_CONFIG, 5);
  assert.equal(low.passed, false, 'tests dimension below 3 fails despite 95%');
  assert.match(low.reasons.join(), /tests scored 2/);
  const below = evaluateAssessment(withGrades([3, 3, 3, 3, 3]), DEFAULT_CONFIG, 5);
  assert.equal(below.weightedScore, 75);
  assert.equal(below.passed, false);
});

test('execution path and critical misconceptions gate passing; incomplete coverage is not a pass', () => {
  const execLow = evaluateAssessment(withGrades([2, 4, 4, 4, 4]), DEFAULT_CONFIG, 5);
  assert.equal(execLow.executionPathDemonstrated, false);
  assert.equal(execLow.passed, false);
  const a = withGrades([4, 4, 4, 4, 4]);
  a.grades[1].misconception = { concept: 'C1', critical: true, description: 'wrong model' };
  assert.equal(evaluateAssessment(a, DEFAULT_CONFIG, 5).passed, false);
  a.grades.push({ questionId: 'Q1', score: 4, answerIds: ['B'], rationale: 'resolved after teaching', misconception: null, gradedAt: '' });
  assert.equal(evaluateAssessment(a, DEFAULT_CONFIG, 5).passed, true, 'resolved by a later correct answer on the same concept');
  const partial = evaluateAssessment(withGrades([4, 4, 4]), DEFAULT_CONFIG, 5);
  assert.equal(partial.complete, false);
  assert.equal(partial.passed, false);
});

test('repeated misunderstandings trigger a strategy change', () => {
  const a = withGrades([4, 1, 4, 4, 4]);
  a.grades.push({ questionId: 'Q1', score: 0, answerIds: ['B'], rationale: 'again wrong', misconception: null, gradedAt: '' });
  assert.deepEqual(evaluateAssessment(a, DEFAULT_CONFIG, 5).strategyChange, ['C1']);
});

test('thresholds are configurable and validated', () => {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.assessment.passThreshold = 70;
  cfg.assessment.minDimensionScore = 2;
  assert.equal(evaluateAssessment(withGrades([3, 3, 3, 3, 3]), cfg, 5).passed, true);
  const bad = structuredClone(DEFAULT_CONFIG);
  bad.assessment.weights.tests = 50;
  assert.match(validateConfig(bad).join(), /sum to 100/);
  bad.models.recon = 'bad model!';
  assert.match(validateConfig(bad).join(), /models.recon/);
});
