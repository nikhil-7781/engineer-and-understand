import { spawnSync } from 'node:child_process';
import * as path from 'node:path';

export class GitError extends Error {}

export function git(cwd: string, args: string[], opts: { input?: string; allowExit?: number[] } = {}): string {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    input: opts.input,
    maxBuffer: 512 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
  });
  if (r.error) throw new GitError(`git is not available: ${r.error.message}`);
  const allowed = [0, ...(opts.allowExit ?? [])];
  if (r.status === null || !allowed.includes(r.status)) {
    throw new GitError(`git ${args.slice(0, 3).join(' ')} failed (exit ${r.status}): ${(r.stderr || '').trim()}`);
  }
  return r.stdout;
}

export function findRepoRoot(cwd: string): string | null {
  try {
    const out = git(cwd, ['rev-parse', '--show-toplevel']).trim();
    return out ? path.resolve(out) : null;
  } catch {
    return null;
  }
}

export function headCommit(root: string): string | null {
  const r = spawnSync('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

export function currentBranch(root: string): string | null {
  const r = spawnSync('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

export interface StatusEntry {
  path: string;
  x: string;
  y: string;
  origPath?: string;
}

/** Parse `git status --porcelain=v1 -z --untracked-files=all` (rename-safe). */
export function parsePorcelainZ(out: string): StatusEntry[] {
  const parts = out.split('\0');
  const entries: StatusEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec || rec.length < 4) continue;
    const x = rec[0];
    const y = rec[1];
    const p = rec.slice(3);
    const e: StatusEntry = { path: p, x, y };
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      e.origPath = parts[i + 1];
      i++;
    }
    entries.push(e);
  }
  return entries;
}

export function statusEntries(root: string): StatusEntry[] {
  return parsePorcelainZ(git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all']));
}

/** Git blob ids for existing files (applies the repo's normal clean filters). */
export function hashObjects(root: string, relPaths: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const paths = relPaths.filter((p) => !p.includes('\n'));
  for (let i = 0; i < paths.length; i += 500) {
    const chunk = paths.slice(i, i + 500);
    const ids = git(root, ['hash-object', '--stdin-paths'], { input: chunk.join('\n') + '\n' })
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    chunk.forEach((p, idx) => {
      if (ids[idx]) out.set(p, ids[idx]);
    });
  }
  return out;
}

/** Blob ids of paths in a commit's tree (missing paths are absent from the map). */
export function treeIds(root: string, commit: string, relPaths: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < relPaths.length; i += 200) {
    const chunk = relPaths.slice(i, i + 200);
    if (chunk.length === 0) continue;
    const txt = git(root, ['ls-tree', '-r', '-z', '--full-tree', commit, '--', ...chunk]);
    for (const rec of txt.split('\0')) {
      if (!rec) continue;
      const tab = rec.indexOf('\t');
      if (tab < 0) continue;
      const meta = rec.slice(0, tab).split(' ');
      if (meta[1] !== 'blob') continue;
      out.set(rec.slice(tab + 1), meta[2]);
    }
  }
  return out;
}

export function diffNameOnly(root: string, from: string, to: string): string[] {
  return git(root, ['diff', '--name-only', '-z', from, to]).split('\0').filter(Boolean);
}
