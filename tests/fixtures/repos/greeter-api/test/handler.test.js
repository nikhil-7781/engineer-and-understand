import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/handler.js';

test('greets by name', () => {
  assert.deepEqual(handle('/greet', { name: 'Ada' }), { status: 200, body: 'Hello, Ada!' });
});

test('unknown route is 404', () => {
  assert.equal(handle('/nope').status, 404);
});
