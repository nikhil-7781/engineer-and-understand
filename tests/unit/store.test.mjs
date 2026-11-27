import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { tmpdir } from '../helpers/harness.mjs';
import { atomicWriteJson, readJson } from '../../dist/util/fs.js';
import { parsePorcelainZ } from '../../dist/scope/git.js';
import { fingerprintOf } from '../../dist/scope/changes.js';
import { loadConfig } from '../../dist/controller/config.js';

test('atomic JSON writes replace files without leaving temp files', () => {
  const d = tmpdir('eu-unit-');
  const f = path.join(d, 'nested', 's.json');
  atomicWriteJson(f, { a: 1 });
  atomicWriteJson(f, { a: 2 });
  assert.deepEqual(readJson(f), { ok: true, value: { a: 2 } });
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['s.json']);
  fs.writeFileSync(f, '{oops');
  assert.equal(readJson(f).reason, 'malformed');
  assert.equal(readJson(path.join(d, 'none.json')).reason, 'missing');
});

test('lock serialises concurrent writers across processes (no lost updates)', async () => {
  const d = tmpdir('eu-lock-');
  const counter = path.join(d, 'n.json');
  atomicWriteJson(counter, { n: 0 });
  const storeUrl = new URL('../../dist/state/store.js', import.meta.url).href;
  const fsUrl = new URL('../../dist/util/fs.js', import.meta.url).href;
  const script = `import {withLock} from ${JSON.stringify(storeUrl)}; import {readJson, atomicWriteJson} from ${JSON.stringify(fsUrl)};
    for (let i=0;i<20;i++) withLock(${JSON.stringify(path.join(d, 'lock'))}, () => { const v = readJson(${JSON.stringify(counter)}).value.n; atomicWriteJson(${JSON.stringify(counter)}, {n: v+1}); });`;
  const procs = Array.from({ length: 4 }, () => new Promise((res) => spawn(process.execPath, ['--input-type=module', '-e', script]).on('close', res)));
  const codes = await Promise.all(procs);
  assert.deepEqual(codes, [0, 0, 0, 0]);
  assert.equal(readJson(counter).value.n, 80);
});

test('porcelain -z parsing handles renames, spaces and untracked files', () => {
  const out = ' M src/a.js\0R  new name.js\0old name.js\0?? notes/x y.md\0A  added.js\0';
  assert.deepEqual(parsePorcelainZ(out), [
    { path: 'src/a.js', x: ' ', y: 'M' },
    { path: 'new name.js', x: 'R', y: ' ', origPath: 'old name.js' },
    { path: 'notes/x y.md', x: '?', y: '?' },
    { path: 'added.js', x: 'A', y: ' ' },
  ]);
});

test('fingerprints are order-independent and content-sensitive', () => {
  const a = fingerprintOf([{ path: 'a', currentId: '1' }, { path: 'b', currentId: '2' }]);
  assert.equal(a, fingerprintOf([{ path: 'b', currentId: '2' }, { path: 'a', currentId: '1' }]));
  assert.notEqual(a, fingerprintOf([{ path: 'a', currentId: '1' }, { path: 'b', currentId: '3' }]));
});

test('config layering: invalid files are ignored as a whole and reported', () => {
  const home = tmpdir('eu-cfg-');
  const repo = tmpdir('eu-cfg-repo-');
  const prev = process.env.EU_HOME;
  process.env.EU_HOME = home;
  try {
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ limits: { maxRepairCycles: 5 }, models: { examiner: 'sonnet' } }));
    fs.mkdirSync(path.join(repo, '.claude'));
    fs.writeFileSync(path.join(repo, '.claude', 'engineer-and-understand.json'), JSON.stringify({ assessment: { passThreshold: 90, weights: { tests: 99 } } }));
    const c = loadConfig(repo);
    assert.equal(c.config.limits.maxRepairCycles, 5);
    assert.equal(c.config.models.examiner, 'sonnet');
    assert.equal(c.config.assessment.passThreshold, 85, 'invalid project file ignored entirely');
    assert.match(c.errors.join(), /sum to 100/);
    fs.writeFileSync(path.join(repo, '.claude', 'engineer-and-understand.json'), JSON.stringify({ assessment: { passThreshold: 90 }, unknownKey: 1 }));
    assert.match(loadConfig(repo).errors.join(), /unknownKey/);
  } finally {
    if (prev === undefined) delete process.env.EU_HOME;
    else process.env.EU_HOME = prev;
  }
});
