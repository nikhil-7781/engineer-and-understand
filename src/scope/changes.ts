import * as fs from 'node:fs';
import * as path from 'node:path';
import { atomicWriteJson, ensureDir, isFile, nowIso, readJson, sha256 } from '../util/fs.js';
import { toPosix } from '../util/paths.js';
import { currentBranch, diffNameOnly, git, hashObjects, headCommit, statusEntries, treeIds } from './git.js';

export const ABSENT = 'ABSENT';
const SNAPSHOT_MAX_BYTES = 2 * 1024 * 1024;

export interface BaselineFile {
  path: string;
  /** Blob id of the file as it existed when the workflow started, or ABSENT. */
  id: string;
  status: string;
  snapshot: string | null;
}

export interface Baseline {
  head: string | null;
  branch: string | null;
  capturedAt: string;
  files: Record<string, BaselineFile>;
}

/**
 * Record the repository baseline without modifying anything: HEAD, branch and
 * every pre-existing uncommitted/untracked file (content id + snapshot copy).
 * Those files are "user-owned"; later edits to them are surfaced separately.
 */
export function captureBaseline(root: string, baselineDir: string): Baseline {
  const head = headCommit(root);
  const branch = currentBranch(root);
  const entries = statusEntries(root);
  const paths = new Set<string>();
  const statusOf = new Map<string, string>();
  for (const e of entries) {
    paths.add(e.path);
    statusOf.set(e.path, `${e.x}${e.y}`.trim());
    if (e.origPath) {
      paths.add(e.origPath);
      statusOf.set(e.origPath, 'renamed-from');
    }
  }
  const existing = [...paths].filter((p) => isFile(path.join(root, p)));
  const ids = hashObjects(root, existing);
  ensureDir(path.join(baselineDir, 'files'));
  const files: Record<string, BaselineFile> = {};
  for (const p of [...paths].sort()) {
    const id = ids.get(p) ?? ABSENT;
    let snapshot: string | null = null;
    if (id !== ABSENT) {
      try {
        const abs = path.join(root, p);
        if (fs.statSync(abs).size <= SNAPSHOT_MAX_BYTES) {
          snapshot = sha256(p).slice(0, 24);
          fs.copyFileSync(abs, path.join(baselineDir, 'files', snapshot));
        }
      } catch {
        snapshot = null;
      }
    }
    files[p] = { path: p, id, status: statusOf.get(p) ?? '', snapshot };
  }
  const baseline: Baseline = { head, branch, capturedAt: nowIso(), files };
  atomicWriteJson(path.join(baselineDir, 'baseline.json'), baseline);
  return baseline;
}

export function loadBaseline(baselineDir: string): Baseline {
  const r = readJson<Baseline>(path.join(baselineDir, 'baseline.json'));
  if (!r.ok) throw new Error(`Baseline is ${r.reason}: ${path.join(baselineDir, 'baseline.json')}`);
  return r.value;
}

export interface FileChange {
  path: string;
  kind: 'added' | 'modified' | 'deleted';
  baselineId: string;
  currentId: string;
  /** File already had uncommitted user changes when the workflow started. */
  userOwned: boolean;
  /** A user-owned file whose content now equals HEAD again: the user's work was reverted. */
  revertedUserWork: boolean;
}

export interface ChangeSet {
  head: string | null;
  headMoved: boolean;
  files: FileChange[];
  fingerprint: string;
}

export function fingerprintOf(files: { path: string; currentId: string }[]): string {
  const body = files
    .map((f) => `${f.path}\0${f.currentId}`)
    .sort()
    .join('\n');
  return 'fp-' + sha256(body).slice(0, 16);
}

/** Changes made since the baseline, excluding pre-existing user edits that are untouched. */
export function computeChanges(root: string, baseline: Baseline): ChangeSet {
  const head = headCommit(root);
  const headMoved = baseline.head !== head;
  const cand = new Set<string>();
  for (const e of statusEntries(root)) {
    cand.add(e.path);
    if (e.origPath) cand.add(e.origPath);
  }
  for (const p of Object.keys(baseline.files)) cand.add(p);
  if (headMoved && baseline.head && head) {
    try {
      for (const p of diffNameOnly(root, baseline.head, head)) cand.add(p);
    } catch {
      /* baseline commit may be unreachable; status-based detection still applies */
    }
  }
  const all = [...cand].sort();
  const cur = hashObjects(root, all.filter((p) => isFile(path.join(root, p))));
  let base = new Map<string, string>();
  if (baseline.head) {
    try {
      base = treeIds(root, baseline.head, all);
    } catch {
      base = new Map();
    }
  }
  const files: FileChange[] = [];
  for (const p of all) {
    const currentId = cur.get(p) ?? ABSENT;
    const bf = baseline.files[p];
    const baselineId = bf ? bf.id : base.get(p) ?? ABSENT;
    if (currentId === baselineId) continue;
    const kind: FileChange['kind'] = baselineId === ABSENT ? 'added' : currentId === ABSENT ? 'deleted' : 'modified';
    const headId = base.get(p) ?? ABSENT;
    files.push({
      path: p,
      kind,
      baselineId,
      currentId,
      userOwned: Boolean(bf),
      revertedUserWork: Boolean(bf) && currentId === headId,
    });
  }
  return { head, headMoved, files, fingerprint: fingerprintOf(files) };
}

/** Unified diff of workflow-made changes. User-owned files are diffed against their baseline snapshot. */
export function renderDiff(root: string, baseline: Baseline, baselineDir: string, changes: ChangeSet, only?: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of changes.files) {
    if (only && only.length && !only.includes(f.path)) continue;
    const bf = baseline.files[f.path];
    let text = '';
    try {
      if (bf) {
        if (bf.snapshot) {
          const snap = path.join(baselineDir, 'files', bf.snapshot);
          const right = f.currentId === ABSENT ? '/dev/null' : f.path;
          text = git(root, ['diff', '--no-index', '--no-color', '--', toPosix(snap), right], { allowExit: [1] });
          text = text.split(toPosix(snap).replace(/^\//, '')).join(f.path + ' (baseline snapshot)');
          text = `# NOTE: ${f.path} had uncommitted user changes before the workflow; diff is against that baseline.\n` + text;
        } else if (bf.id === ABSENT) {
          text = git(root, ['diff', '--no-index', '--no-color', '--', '/dev/null', f.path], { allowExit: [1] });
        } else {
          text = `# ${f.path}: user-owned file changed; no baseline snapshot (file too large).\n`;
        }
      } else if (f.baselineId === ABSENT || !baseline.head) {
        text = git(root, ['diff', '--no-index', '--no-color', '--', '/dev/null', f.path], { allowExit: [1] });
      } else {
        text = git(root, ['diff', '--no-color', baseline.head, '--', f.path]);
      }
    } catch (err) {
      text = `# ${f.path}: diff unavailable (${(err as Error).message})\n`;
    }
    out.set(f.path, text);
  }
  return out;
}

export function countDiffLines(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added++;
    else if (line.startsWith('-')) removed++;
  }
  return { added, removed };
}
