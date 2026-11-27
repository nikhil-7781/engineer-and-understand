import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  atomicWriteJson,
  appendLine,
  ensureDir,
  nowIso,
  readJson,
  readJsonLines,
  sha256,
  sleepMs,
} from '../util/fs.js';
import { pathKey, realpathLoose } from '../util/paths.js';
import { validateState, StateValidationError, type WorkflowState, type Stage } from './schema.js';

/**
 * Local data layout (never inside the plugin package, never inside the repo):
 *
 *   <EU_HOME or ~/.engineer-and-understand>/
 *     config.json                      optional user-level config
 *     active-index.json                repoRoot -> active session (fast hook lookup)
 *     projects/<projectId>/
 *       project.json                   project identity
 *       knowledge.json                 persistent learning store (cross-session)
 *       active.json                    pointer to the active session, if any
 *       last.json                      pointer to the most recent finished session
 *       lock/                          per-project mutex directory
 *       sessions/<sessionId>/
 *         state.json                   typed workflow state (atomic writes)
 *         events.jsonl                 append-only hash-chained audit log
 *         baseline/                    snapshots of pre-existing uncommitted files
 *         plans/ recon.md tests/ assessments/ report.md
 */
export function dataRoot(): string {
  const override = process.env.EU_HOME;
  return path.resolve(override && override.trim() ? override : path.join(os.homedir(), '.engineer-and-understand'));
}

export function projectIdFor(repoRoot: string): string {
  return sha256(pathKey(realpathLoose(repoRoot))).slice(0, 16);
}

export interface ProjectPaths {
  dir: string;
  projectFile: string;
  knowledge: string;
  active: string;
  last: string;
  lockDir: string;
  sessionsDir: string;
}

export function projectPaths(projectId: string): ProjectPaths {
  const dir = path.join(dataRoot(), 'projects', projectId);
  return {
    dir,
    projectFile: path.join(dir, 'project.json'),
    knowledge: path.join(dir, 'knowledge.json'),
    active: path.join(dir, 'active.json'),
    last: path.join(dir, 'last.json'),
    lockDir: path.join(dir, 'lock'),
    sessionsDir: path.join(dir, 'sessions'),
  };
}

export interface SessionPaths {
  dir: string;
  state: string;
  events: string;
  baselineDir: string;
  plansDir: string;
  testsDir: string;
  assessmentsDir: string;
  recon: string;
  report: string;
}

export function sessionPaths(projectId: string, sessionId: string): SessionPaths {
  const dir = path.join(projectPaths(projectId).sessionsDir, sessionId);
  return {
    dir,
    state: path.join(dir, 'state.json'),
    events: path.join(dir, 'events.jsonl'),
    baselineDir: path.join(dir, 'baseline'),
    plansDir: path.join(dir, 'plans'),
    testsDir: path.join(dir, 'tests'),
    assessmentsDir: path.join(dir, 'assessments'),
    recon: path.join(dir, 'recon.md'),
    report: path.join(dir, 'report.md'),
  };
}

// ---------------------------------------------------------------- locking

export class LockTimeoutError extends Error {}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const STALE_LOCK_MS = 30_000;

/**
 * Cross-process mutex using atomic mkdir. A lock is considered stale when its
 * owner process is gone (same host) or it is older than STALE_LOCK_MS. All
 * controller operations hold the lock only for milliseconds.
 */
export function withLock<T>(lockDir: string, fn: () => T, timeoutMs = 10_000): T {
  ensureDir(path.dirname(lockDir));
  const started = Date.now();
  for (;;) {
    try {
      fs.mkdirSync(lockDir);
      try {
        fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ pid: process.pid, host: os.hostname(), at: Date.now() }));
      } catch {
        /* owner info is advisory */
      }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      let stale = false;
      const owner = readJson<{ pid: number; host: string; at: number }>(path.join(lockDir, 'owner.json'));
      if (owner.ok) {
        const o = owner.value;
        if (Date.now() - o.at > STALE_LOCK_MS) stale = true;
        else if (o.host === os.hostname() && o.pid !== process.pid && !pidAlive(o.pid)) stale = true;
      } else {
        try {
          if (Date.now() - fs.statSync(lockDir).mtimeMs > STALE_LOCK_MS) stale = true;
        } catch {
          /* vanished: retry */
        }
      }
      if (stale) {
        try {
          fs.rmSync(lockDir, { recursive: true, force: true });
        } catch {
          /* another process may have removed it */
        }
        continue;
      }
      if (Date.now() - started > timeoutMs) {
        throw new LockTimeoutError(`Timed out waiting for workflow lock ${lockDir}. Another Engineer & Understand operation is running; retry shortly.`);
      }
      sleepMs(25);
    }
  }
  try {
    return fn();
  } finally {
    try {
      fs.rmSync(lockDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

// ---------------------------------------------------------------- active index

export interface ActiveIndexEntry {
  repoRoot: string;
  sessionId: string;
  stage: Stage;
  claudeSessionId: string | null;
  updatedAt: string;
}

interface ActiveIndex {
  version: 1;
  entries: Record<string, ActiveIndexEntry>;
}

function indexFile(): string {
  return path.join(dataRoot(), 'active-index.json');
}

export function readActiveIndex(): Record<string, ActiveIndexEntry> {
  const r = readJson<ActiveIndex>(indexFile());
  if (!r.ok || !r.value || typeof r.value.entries !== 'object') return {};
  return r.value.entries;
}

export function updateActiveIndex(projectId: string, entry: ActiveIndexEntry | null): void {
  withLock(path.join(dataRoot(), 'index.lock'), () => {
    const entries = readActiveIndex();
    if (entry) entries[projectId] = entry;
    else delete entries[projectId];
    atomicWriteJson(indexFile(), { version: 1, entries } satisfies ActiveIndex);
  });
}

/** Fast lookup used by hooks: which active workflow (if any) contains this path. No git calls. */
export function activeEntryForPath(p: string): { projectId: string; entry: ActiveIndexEntry } | null {
  const entries = readActiveIndex();
  const ids = Object.keys(entries);
  if (ids.length === 0) return null;
  const real = pathKey(realpathLoose(p));
  let best: { projectId: string; entry: ActiveIndexEntry } | null = null;
  for (const id of ids) {
    const e = entries[id];
    const root = pathKey(realpathLoose(e.repoRoot));
    if (real === root || real.startsWith(root.endsWith('/') ? root : root + '/')) {
      if (!best || root.length > pathKey(best.entry.repoRoot).length) best = { projectId: id, entry: e };
    }
  }
  return best;
}

// ---------------------------------------------------------------- session persistence

export class SessionCorruptError extends Error {
  constructor(message: string, readonly file: string) {
    super(message);
  }
}

export function readActivePointer(projectId: string): string | null {
  const r = readJson<{ sessionId: string }>(projectPaths(projectId).active);
  return r.ok && typeof r.value?.sessionId === 'string' ? r.value.sessionId : null;
}

export function readLastPointer(projectId: string): string | null {
  const r = readJson<{ sessionId: string }>(projectPaths(projectId).last);
  return r.ok && typeof r.value?.sessionId === 'string' ? r.value.sessionId : null;
}

export function loadSession(projectId: string, sessionId: string): WorkflowState {
  const file = sessionPaths(projectId, sessionId).state;
  const r = readJson<unknown>(file);
  if (!r.ok) {
    throw new SessionCorruptError(
      r.reason === 'missing' ? `Workflow state file is missing: ${file}` : `Workflow state file is malformed (${r.error}): ${file}`,
      file,
    );
  }
  let state: WorkflowState;
  try {
    state = validateState(r.value);
  } catch (err) {
    if (err instanceof StateValidationError) throw new SessionCorruptError(`Workflow state failed validation: ${err.message} (${file})`, file);
    throw err;
  }
  if (state.integrity !== stateDigest(state)) {
    throw new SessionCorruptError(`Workflow state was modified outside the controller (integrity digest mismatch): ${file}`, file);
  }
  return state;
}

/**
 * Digest over the whole state (excluding the digest field). Detects edits made
 * outside the controller; it is not a secret-keyed MAC, so a determined local
 * process could recompute it (see docs/security.md).
 */
export function stateDigest(state: WorkflowState): string {
  const { integrity: _ignored, ...rest } = state;
  return sha256(JSON.stringify(rest));
}

export interface PendingEvent {
  type: string;
  actor: 'controller' | 'human' | 'agent' | 'hook';
  data?: unknown;
}

interface EventRecord {
  seq: number;
  at: string;
  type: string;
  actor: string;
  data: unknown;
  prev: string;
  hash: string;
}

export const GENESIS_HASH = '0'.repeat(64);

/** Append events to the hash-chained log, then atomically persist state. */
export function saveSession(state: WorkflowState, events: PendingEvent[]): void {
  const sp = sessionPaths(state.projectId, state.id);
  for (const ev of events) {
    const seq = state.seq + 1;
    const at = nowIso();
    const body = { seq, at, type: ev.type, actor: ev.actor, data: ev.data ?? null, prev: state.lastEventHash };
    const hash = sha256(JSON.stringify(body));
    appendLine(sp.events, JSON.stringify({ ...body, hash } satisfies EventRecord));
    state.seq = seq;
    state.lastEventHash = hash;
  }
  state.updatedAt = nowIso();
  state.integrity = stateDigest(state);
  atomicWriteJson(sp.state, state);
}

/**
 * Verify the audit chain. This detects naive edits of state/events but is not
 * cryptographic protection: anything with local write access can rebuild it.
 */
export function verifyEventChain(state: WorkflowState): { ok: boolean; message: string } {
  const sp = sessionPaths(state.projectId, state.id);
  const events = readJsonLines<EventRecord>(sp.events);
  let prev = GENESIS_HASH;
  let seq = 0;
  for (const e of events) {
    const { hash, ...body } = e;
    if (body.prev !== prev || sha256(JSON.stringify(body)) !== hash || body.seq !== seq + 1) {
      return { ok: false, message: `audit chain broken at event seq ${e.seq}` };
    }
    prev = hash;
    seq = body.seq;
    if (seq === state.seq) break;
  }
  if (seq !== state.seq || prev !== state.lastEventHash) {
    return { ok: false, message: `state (seq ${state.seq}) does not match audit log (seq ${seq})` };
  }
  return { ok: true, message: 'audit chain intact' };
}

export function readEvents(state: WorkflowState): EventRecord[] {
  return readJsonLines<EventRecord>(sessionPaths(state.projectId, state.id).events);
}
