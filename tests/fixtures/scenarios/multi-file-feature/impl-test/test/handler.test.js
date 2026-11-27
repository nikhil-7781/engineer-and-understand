import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/handler.js';

test('greets by name', () => {
  assert.deepEqual(handle('/greet', { name: 'Ada' }), { status: 200, body: 'Hello, Ada!' });
});

test('unknown route is 404', () => {
  assert.equal(handle('/nope').status, 404);
});

test('farewell by name', () => {
  assert.deepEqual(handle('/farewell', { name: 'Ada' }), { status: 200, body: 'Goodbye, Ada!' });
});

test('farewell default name', () => {
  assert.equal(handle('/farewell').body, 'Goodbye, world!');
});
