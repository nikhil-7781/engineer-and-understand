import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyBash, tokenize } from '../../dist/hooks/bash-guard.js';

const g = { dataRoot: '/home/u/.engineer-and-understand', blockGitWrites: true };
const blocked = (c) => classifyBash(c, g).blocked;

test('tokenizer handles quotes and escapes', () => {
  assert.deepEqual(tokenize(`git commit -m "hello world" 'x y'`), ['git', 'commit', '-m', 'hello world', 'x y']);
  assert.deepEqual(tokenize('a\\ b c'), ['a b', 'c']);
});

test('git write operations are blocked, including through wrappers and chains', () => {
  for (const c of [
    'git commit -m x', 'git push', 'git push --force origin main', 'git merge dev', 'git rebase -i HEAD~2', 'git reset --hard',
    'git checkout -- file', 'git checkout main', 'git switch dev', 'git restore .', 'git clean -fd', 'git stash', 'git stash pop',
    'git add .', 'git rm a', 'git tag v1', 'git branch -D x', 'git branch newbranch', 'git cherry-pick abc', 'git -C sub commit -m x',
    'git -c user.name=x commit', 'sudo git push', 'FOO=bar git commit', 'npm test && git commit -am x', 'echo $(git push)',
    'ls; git push', 'true || git push', '/usr/bin/git push', 'git.exe push', 'env A=1 git commit', 'git worktree add ../x',
    'git config user.name x', 'git apply p.diff', 'git update-ref HEAD x', 'git pull',
  ]) assert.ok(blocked(c), c);
});

test('read-only git and normal commands pass', () => {
  for (const c of [
    'git status', 'git diff', 'git diff --stat HEAD', 'git log --oneline', 'git show HEAD:a.js', 'git blame a.js', 'git grep foo',
    'git rev-parse HEAD', 'git ls-files', 'git branch', 'git branch --show-current', 'git tag -l', 'git stash list', 'git config --get user.name',
    'git apply --check p.diff', 'npm test', 'pytest -q', 'echo "git commit is a phrase"', 'ls -la', 'node --test',
  ]) assert.ok(!blocked(c), c);
});

test('publish/deploy/destructive commands are blocked', () => {
  for (const c of ['npm publish', 'pnpm publish --access public', 'cargo publish', 'twine upload dist/*', 'docker push img', 'gh pr merge 1', 'gh pr create', 'gh release create v1', 'kubectl apply -f x.yaml', 'terraform apply', 'rm -rf .git', 'rm -rf .', 'vercel deploy --prod'])
    assert.ok(blocked(c), c);
  for (const c of ['gh pr view 1', 'gh pr list', 'rm -rf node_modules/.cache', 'docker build .', 'kubectl get pods']) assert.ok(!blocked(c), c);
});

test('controller state, hook entry points and human-only commands are protected', () => {
  assert.ok(blocked('cat /home/u/.engineer-and-understand/projects/x/state.json'));
  assert.ok(blocked('ls ~/.engineer-and-understand'));
  assert.ok(blocked('EU_HOME=/tmp/x node cli.js status'));
  assert.ok(blocked('echo {} | node /p/dist/hooks/entry.js user-prompt-submit'));
  assert.ok(blocked('node "/p/dist/cli.js" human approve'));
  assert.ok(blocked('node /p/dist/cli.js data purge --yes --all'));
  assert.ok(blocked('node /p/dist/cli.js test run -- git push'));
  assert.ok(!blocked('node "/p/dist/cli.js" status'));
  assert.ok(!blocked('node /p/dist/cli.js test run -- npm test'));
});

test('git blocking can be disabled by configuration', () => {
  assert.ok(!classifyBash('git commit -m x', { ...g, blockGitWrites: false }).blocked);
  assert.ok(classifyBash('cat /home/u/.engineer-and-understand/x', { ...g, blockGitWrites: false }).blocked, 'state protection is not configurable');
});
