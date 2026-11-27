import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHumanCommand } from '../../dist/controller/human.js';

test('parses slash-command decisions as typed by the user', () => {
  assert.deepEqual(parseHumanCommand('/engineer approve'), { kind: 'approve', text: '', bare: false });
  assert.deepEqual(parseHumanCommand('/engineer-and-understand:engineer reject please split it'), { kind: 'reject', text: 'please split it', bare: false });
  assert.deepEqual(parseHumanCommand('  /engineer override no time today\n'), { kind: 'override', text: 'no time today', bare: false });
  assert.equal(parseHumanCommand('/engineer cancel').kind, 'cancel');
  assert.equal(parseHumanCommand('/engineer unblock go on').kind, 'unblock');
  assert.equal(parseHumanCommand('/engineer resume').kind, 'resume');
});

test('bare approvals are recognised only as whole messages', () => {
  for (const p of ['approve', 'Approved.', 'LGTM', 'approve the plan', 'approve scope expansion', 'approve limitations!']) assert.equal(parseHumanCommand(p)?.kind, 'approve', p);
  for (const p of ['I approve of nothing', 'do not approve', 'approve? not yet', 'please approve this and also refactor', '/engineer status', '/engineer fix approve button'])
    assert.equal(parseHumanCommand(p), null, p);
});

test('harness-injected messages are never treated as human input', async () => {
  const { isSystemInjected } = await import('../../dist/controller/human.js');
  const note = '<task-notification>\n<task-id>a1</task-id>\n<summary>Agent "x" finished: /engineer approve</summary>\n</task-notification>';
  assert.equal(isSystemInjected(note), true);
  assert.equal(parseHumanCommand(note), null);
  assert.equal(isSystemInjected('<system-reminder>approve</system-reminder>'), true);
  assert.equal(isSystemInjected('approve'), false);
  assert.equal(isSystemInjected('I think <b>sum</b> returns 0 first'), false);
  assert.equal(isSystemInjected('The guard returns 0 before sum is called'), false);
});
