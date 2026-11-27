import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TRANSITIONS, canTransition, enterStage, TransitionError } from '../../dist/controller/machine.js';
import { STAGES } from '../../dist/state/schema.js';

test('transition table covers every stage and has terminal stages', () => {
  for (const s of STAGES) assert.ok(Array.isArray(TRANSITIONS[s]), s);
  assert.deepEqual([...TRANSITIONS.READY_FOR_MANUAL_REVIEW], []);
  assert.deepEqual([...TRANSITIONS.CANCELLED], []);
});

test('gates cannot be skipped by transitions', () => {
  assert.ok(!canTransition('PLANNING', 'IMPLEMENTING'), 'implementation requires the approval stage');
  assert.ok(!canTransition('RECON', 'IMPLEMENTING'));
  assert.ok(!canTransition('IMPLEMENTING', 'TESTING'), 'scope review is mandatory');
  assert.ok(!canTransition('IMPLEMENTING', 'ASSESSMENT_1'));
  assert.ok(!canTransition('SCOPE_REVIEW', 'ASSESSMENT_2'));
  assert.ok(!canTransition('TESTING', 'ASSESSMENT_2'), 'final review is mandatory');
  assert.ok(!canTransition('FINAL_REVIEW', 'READY_FOR_MANUAL_REVIEW'), 'final assessment is mandatory');
  assert.ok(!canTransition('ASSESSMENT_1', 'FINAL_REVIEW'));
  assert.ok(canTransition('AWAITING_PLAN_APPROVAL', 'IMPLEMENTING'));
  assert.ok(canTransition('ASSESSMENT_2', 'READY_FOR_MANUAL_REVIEW'));
  for (const s of STAGES) if (s !== 'READY_FOR_MANUAL_REVIEW' && s !== 'CANCELLED') assert.ok(canTransition(s, 'CANCELLED'), s);
});

test('enterStage rejects invalid transitions and records history', () => {
  const state = { stage: 'PLANNING', history: [], nudge: {}, blockedFrom: null };
  const events = [];
  assert.throws(() => enterStage(state, 'TESTING', 'skip', 'fp', events), TransitionError);
  enterStage(state, 'AWAITING_PLAN_APPROVAL', 'plan submitted', 'fp1', events);
  assert.equal(state.stage, 'AWAITING_PLAN_APPROVAL');
  assert.equal(state.stageFingerprint, 'fp1');
  assert.equal(state.history.length, 1);
  assert.equal(events[0].type, 'stage_changed');
});
