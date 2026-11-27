import * as path from 'node:path';
import { toPosix } from '../util/paths.js';
const SEGMENT_SPLIT = /\|\||&&|[;|&\n]|\$\(|`|\(|\)/;
export function tokenize(segment) {
    const out = [];
    let cur = '';
    let quote = null;
    let has = false;
    for (let i = 0; i < segment.length; i++) {
        const c = segment[i];
        if (quote) {
            if (c === quote)
                quote = null;
            else if (c === '\\' && quote === '"' && i + 1 < segment.length)
                cur += segment[++i];
            else
                cur += c;
            continue;
        }
        if (c === '"' || c === "'") {
            quote = c;
            has = true;
            continue;
        }
        if (c === '\\' && i + 1 < segment.length) {
            cur += segment[++i];
            has = true;
            continue;
        }
        if (/\s/.test(c)) {
            if (has || cur)
                out.push(cur);
            cur = '';
            has = false;
            continue;
        }
        cur += c;
        has = true;
    }
    if (has || cur)
        out.push(cur);
    return out;
}
const WRAPPERS = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'time', 'nice', 'builtin', 'xargs', 'doas']);
function stripPrefix(tokens) {
    let i = 0;
    while (i < tokens.length) {
        const t = tokens[i];
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
            i++;
            continue;
        }
        if (WRAPPERS.has(path.posix.basename(toPosix(t)))) {
            i++;
            while (i < tokens.length && tokens[i].startsWith('-'))
                i++;
            continue;
        }
        break;
    }
    return tokens.slice(i);
}
function exe(t) {
    return t ? path.posix.basename(toPosix(t)).replace(/\.exe$/i, '').toLowerCase() : '';
}
const GIT_ALWAYS_DENY = new Set([
    'commit',
    'push',
    'merge',
    'rebase',
    'cherry-pick',
    'revert',
    'am',
    'reset',
    'checkout',
    'switch',
    'restore',
    'clean',
    'rm',
    'mv',
    'add',
    'update-ref',
    'update-index',
    'filter-branch',
    'filter-repo',
    'pull',
    'fetch',
    'gc',
    'prune',
    'replace',
    'submodule',
    'commit-tree',
    'read-tree',
    'write-tree',
]);
function gitDecision(args) {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) {
        const a = args[i];
        if (a === '-C' || a === '-c' || a === '--git-dir' || a === '--work-tree' || a === '--namespace')
            i += 2;
        else
            i += 1;
    }
    const sub = args[i];
    const rest = args.slice(i + 1);
    if (!sub)
        return null;
    if (GIT_ALWAYS_DENY.has(sub))
        return `git ${sub}`;
    if (sub === 'stash' && !['list', 'show'].includes(rest[0] ?? ''))
        return 'git stash';
    if (sub === 'tag' && rest.some((r) => !r.startsWith('-') || ['-d', '-a', '-s', '-f', '--delete'].includes(r)) && !rest.includes('-l') && !rest.includes('--list'))
        return 'git tag';
    if (sub === 'branch' && rest.some((r) => ['-d', '-D', '-m', '-M', '-c', '-C', '-f', '--delete', '--move', '--force', '--set-upstream-to', '-u'].includes(r) || !r.startsWith('-')))
        return 'git branch (write)';
    if (sub === 'worktree' && ['add', 'remove', 'move', 'prune'].includes(rest[0] ?? ''))
        return `git worktree ${rest[0]}`;
    if (sub === 'apply' && !rest.some((r) => r === '--check' || r === '--stat' || r === '--numstat'))
        return 'git apply';
    if (sub === 'config' && !rest.some((r) => ['--get', '--get-all', '--list', '-l', '--get-regexp', '--show-origin'].includes(r)))
        return 'git config (write)';
    if (sub === 'notes' && rest[0] && rest[0] !== 'list' && rest[0] !== 'show')
        return 'git notes (write)';
    return null;
}
function otherDecision(tokens) {
    const cmd = exe(tokens[0]);
    const a1 = tokens[1] ?? '';
    const a2 = tokens[2] ?? '';
    if (cmd === 'gh') {
        if (a1 === 'pr' && ['create', 'merge', 'close', 'edit', 'ready', 'review'].includes(a2))
            return `gh pr ${a2}`;
        if (a1 === 'release' && a2 !== 'list' && a2 !== 'view')
            return 'gh release';
        if (a1 === 'repo' && ['create', 'delete', 'edit', 'rename', 'archive'].includes(a2))
            return `gh repo ${a2}`;
        if (a1 === 'workflow' && a2 === 'run')
            return 'gh workflow run';
        if (a1 === 'api' && tokens.some((t) => /^-X$|^--method$/.test(t)))
            return 'gh api (write)';
    }
    if (['npm', 'pnpm', 'yarn', 'bun'].includes(cmd) && (a1 === 'publish' || a1 === 'unpublish' || a1 === 'deprecate' || (a1 === 'version' && a2)))
        return `${cmd} ${a1}`;
    if (cmd === 'cargo' && (a1 === 'publish' || a1 === 'yank'))
        return `cargo ${a1}`;
    if (cmd === 'twine' && a1 === 'upload')
        return 'twine upload';
    if (cmd === 'gem' && a1 === 'push')
        return 'gem push';
    if (cmd === 'poetry' && a1 === 'publish')
        return 'poetry publish';
    if (cmd === 'docker' && (a1 === 'push' || (a1 === 'image' && a2 === 'push')))
        return 'docker push';
    if ((cmd === 'mvn' || cmd === 'mvnw') && tokens.includes('deploy'))
        return 'mvn deploy';
    if ((cmd === 'gradle' || cmd === 'gradlew') && tokens.some((t) => /^publish/.test(t)))
        return 'gradle publish';
    if (cmd === 'kubectl' && ['apply', 'delete', 'create', 'replace', 'patch', 'rollout', 'scale'].includes(a1))
        return `kubectl ${a1}`;
    if (cmd === 'terraform' && ['apply', 'destroy', 'import'].includes(a1))
        return `terraform ${a1}`;
    if (cmd === 'helm' && ['install', 'upgrade', 'uninstall', 'rollback'].includes(a1))
        return `helm ${a1}`;
    if (['vercel', 'netlify', 'flyctl', 'fly', 'firebase', 'serverless', 'sls', 'wrangler', 'heroku'].includes(cmd) && /deploy|publish|release/.test(tokens.join(' ')))
        return `${cmd} deploy`;
    if (cmd === 'rm' && tokens.some((t) => /^-[a-zA-Z]*[rR]/.test(t) || t === '--recursive')) {
        const targets = tokens.slice(1).filter((t) => !t.startsWith('-'));
        if (targets.some((t) => ['.', './', '..', '/', '~', '*', '.git', './.git'].includes(t) || /(^|\/)\.git\/?$/.test(t)))
            return 'recursive delete of repository/git data';
    }
    return null;
}
export function classifyBash(command, g) {
    const norm = toPosix(command);
    const dataRootPosix = toPosix(g.dataRoot);
    if (norm.includes(dataRootPosix) || /\.engineer-and-understand\b/.test(norm) || /\bEU_HOME\s*=/.test(norm)) {
        return { blocked: true, reason: 'Engineer & Understand: direct access to workflow state is not allowed. Use the controller commands (status, next, …); approvals come only from the user.' };
    }
    if (/dist\/hooks\/entry\.js/.test(norm)) {
        return { blocked: true, reason: 'Engineer & Understand: hook entry points may not be invoked manually.' };
    }
    for (const raw of command.split(SEGMENT_SPLIT)) {
        const all = stripPrefix(tokenize(raw.trim()));
        if (all.length === 0)
            continue;
        // `<tool> ... -- <command>` (e.g. the controller's `test run -- cmd`): inspect the wrapped command too
        const dd = all.indexOf('--');
        if (dd >= 0 && dd < all.length - 1) {
            const inner = classifyBash(all.slice(dd + 1).join(' '), g);
            if (inner.blocked)
                return inner;
        }
        const tokens = all;
        const c = exe(tokens[0]);
        if (c === 'node' && tokens.some((t) => /dist\/cli\.js$/.test(toPosix(t)))) {
            const sub = tokens[tokens.findIndex((t) => /dist\/cli\.js$/.test(toPosix(t))) + 1];
            if (sub === 'human' || sub === 'data') {
                return { blocked: true, reason: `Engineer & Understand: "${sub}" controller commands are reserved for the human user (type /engineer approve|reject|override|cancel|unblock instead).` };
            }
        }
        if (g.blockGitWrites) {
            if (c === 'git') {
                const d = gitDecision(tokens.slice(1));
                if (d) {
                    return {
                        blocked: true,
                        reason: `Engineer & Understand: "${d}" is blocked while the workflow is active. The workflow never commits, pushes, stages, resets, stashes or checks out; Git actions are left to the user after handoff. Read-only git (status, diff, log, show, blame, grep) is fine.`,
                    };
                }
            }
            const o = otherDecision(tokens);
            if (o)
                return { blocked: true, reason: `Engineer & Understand: "${o}" (publish/deploy/destructive) is blocked while the workflow is active.` };
        }
    }
    return { blocked: false };
}
