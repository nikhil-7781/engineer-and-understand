import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { normalizeRepoPath, relativeToRoot, globToRegExp, matchesPattern, toPosix, pathKey } from '../../dist/util/paths.js';

test('normalizeRepoPath accepts relative paths and rejects escapes', () => {
  assert.equal(normalizeRepoPath('src/a.ts'), 'src/a.ts');
  assert.equal(normalizeRepoPath('./src//a.ts'), 'src/a.ts');
  assert.equal(normalizeRepoPath('src\\win\\a.ts'), 'src/win/a.ts');
  for (const bad of ['', '/etc/passwd', 'C:\\x\\y', 'c:/x', '../x', 'src/../../x', '//server/share']) assert.equal(normalizeRepoPath(bad), null, bad);
});

test('relativeToRoot handles POSIX and Windows semantics', () => {
  assert.equal(relativeToRoot('/repo', '/repo/src/a.ts', path.posix), 'src/a.ts');
  assert.equal(relativeToRoot('/repo', '/other/a.ts', path.posix), null);
  assert.equal(relativeToRoot('/repo', '/repo', path.posix), '');
  assert.equal(relativeToRoot('C:\\Users\\dev\\repo', 'C:\\Users\\dev\\repo\\src\\a.ts', path.win32), 'src/a.ts');
  assert.equal(relativeToRoot('C:\\repo', 'D:\\repo\\a.ts', path.win32), null);
  assert.equal(relativeToRoot('C:\\repo', 'c:\\REPO\\src\\a.ts', path.win32), 'src/a.ts');
  assert.equal(toPosix('a\\b\\c'), 'a/b/c');
  assert.equal(pathKey('Src/A.ts', 'win32'), 'src/a.ts');
  assert.equal(pathKey('Src/A.ts', 'linux'), 'Src/A.ts');
});

test('glob matching for test-file scopes', () => {
  assert.ok(globToRegExp('tests/**/*.test.ts').test('tests/unit/a.test.ts'));
  assert.ok(globToRegExp('tests/**/*.test.ts').test('tests/a.test.ts'));
  assert.ok(!globToRegExp('tests/*.test.ts').test('tests/unit/a.test.ts'));
  assert.ok(matchesPattern('test/a.test.js', 'test/'));
  assert.ok(matchesPattern('src/x.ts', 'src/x.ts'));
  assert.ok(!matchesPattern('src/x.tsx', 'src/x.ts'));
  assert.ok(matchesPattern('a/b.spec.js', '**/*.spec.js'));
  assert.ok(!matchesPattern('a/b.js', '**/*.spec.js'));
  assert.ok(!globToRegExp('a.b').test('axb'), 'dots are literal');
});
