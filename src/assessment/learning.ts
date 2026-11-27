import * as path from 'node:path';
import { atomicWriteJson, isFile, nowIso, readJson, readJsonLines } from '../util/fs.js';
import { projectPaths, sessionPaths, withLock } from '../state/store.js';
import { hashObjects } from '../scope/git.js';
import { ABSENT } from '../scope/changes.js';
import type { Dimension, WorkflowState } from '../state/schema.js';

/**
 * Persistent, local-only learning store (one per project, shared across
 * workflow sessions). Never written into the repository or plugin package and
 * never transmitted anywhere by this plugin.
 */
export interface ConceptRecord {
  key: string;
  title: string;
  dimension: Dimension;
  files: { path: string; id: string }[];
  mastery: number;
  status: 'mastered' | 'developing' | 'weak';
  overridden: boolean;
  lastAssessedAt: string;
  revision: string | null;
  sessions: string[];
  history: { at: string; sessionId: string; assessment: number; score: number; overridden: boolean }[];
  questions: { at: string; prompt: string; score: number; response: string | null }[];
}

export interface Knowledge {
  version: 1;
  projectId: string;
  repoRoot: string;
  createdAt: string;
  updatedAt: string;
  project: { languages: string[]; instructionFiles: string[]; testCommands: string[]; tooling: string[] };
  concepts: Record<string, ConceptRecord>;
  sessions: {
    sessionId: string;
    requirement: string;
    startedAt: string;
    outcome: string;
    assessments: { n: number; status: string; weightedScore: number | null; dimensionScores: Partial<Record<Dimension, number>> }[];
  }[];
  weakAreas: { area: string; note: string; at: string; sessionId: string }[];
  unresolvedQuestions: { text: string; at: string; sessionId: string }[];
}

export interface AnswerRecord {
  id: string;
  at: string;
  questionId: string | null;
  kind: 'answer' | 'explore';
  text: string;
  promptId: string | null;
}

export function answersFile(state: WorkflowState, n: 1 | 2): string {
  return path.join(sessionPaths(state.projectId, state.id).assessmentsDir, String(n), 'answers.jsonl');
}

export function readAnswers(state: WorkflowState, n: 1 | 2): AnswerRecord[] {
  return readJsonLines<AnswerRecord>(answersFile(state, n));
}

export function loadKnowledge(projectId: string, repoRoot: string): Knowledge {
  const r = readJson<Knowledge>(projectPaths(projectId).knowledge);
  if (r.ok && r.value && r.value.version === 1 && typeof r.value.concepts === 'object') return r.value;
  return {
    version: 1,
    projectId,
    repoRoot,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    project: { languages: [], instructionFiles: [], testCommands: [], tooling: [] },
    concepts: {},
    sessions: [],
    weakAreas: [],
    unresolvedQuestions: [],
  };
}

export function saveKnowledge(k: Knowledge): void {
  k.updatedAt = nowIso();
  withLock(path.join(projectPaths(k.projectId).dir, 'knowledge.lock'), () => atomicWriteJson(projectPaths(k.projectId).knowledge, k));
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
}

function currentIds(repoRoot: string, files: string[]): Map<string, string> {
  try {
    return hashObjects(repoRoot, files.filter((f) => isFile(path.join(repoRoot, f))));
  } catch {
    return new Map();
  }
}

export function updateProjectKnowledge(state: WorkflowState): void {
  const k = loadKnowledge(state.projectId, state.repoRoot);
  k.project = state.project;
  k.repoRoot = state.repoRoot;
  if (!k.sessions.some((s) => s.sessionId === state.id)) {
    k.sessions.push({ sessionId: state.id, requirement: state.requirement, startedAt: state.createdAt, outcome: 'IN_PROGRESS', assessments: [] });
  }
  saveKnowledge(k);
}

/** Fold a completed (passed or overridden) assessment into the learning store. */
export function recordAssessmentLearning(state: WorkflowState, n: 1 | 2, storeResponses: boolean): void {
  const a = state.assessments[String(n) as '1' | '2'];
  if (!a.blueprint) return;
  const k = loadKnowledge(state.projectId, state.repoRoot);
  const answers = new Map(readAnswers(state, n).map((x) => [x.id, x]));
  const latest = new Map<string, (typeof a.grades)[number]>();
  for (const g of a.grades) latest.set(g.questionId, g);
  const overridden = a.status === 'OVERRIDDEN';
  const at = nowIso();
  const allFiles = [...new Set(a.blueprint.concepts.flatMap((c) => c.files))];
  const ids = currentIds(state.repoRoot, allFiles);
  for (const c of a.blueprint.concepts) {
    const qs = a.blueprint.questions.filter((q) => q.conceptId === c.id);
    const scores = qs.map((q) => latest.get(q.id)?.score).filter((s): s is number => typeof s === 'number');
    if (scores.length === 0) continue;
    const mastery = Math.round((scores.reduce((x, y) => x + y, 0) / scores.length) * 100) / 100;
    const key = `${c.dimension}:${slug(c.title)}`;
    const rec: ConceptRecord = k.concepts[key] ?? {
      key,
      title: c.title,
      dimension: c.dimension,
      files: [],
      mastery: 0,
      status: 'weak',
      overridden: false,
      lastAssessedAt: at,
      revision: null,
      sessions: [],
      history: [],
      questions: [],
    };
    rec.title = c.title;
    rec.files = c.files.map((f) => ({ path: f, id: ids.get(f) ?? ABSENT }));
    rec.mastery = mastery;
    rec.status = mastery >= 3 && !overridden ? 'mastered' : mastery >= 2 ? 'developing' : 'weak';
    rec.overridden = overridden;
    rec.lastAssessedAt = at;
    rec.revision = state.baseline.head;
    if (!rec.sessions.includes(state.id)) rec.sessions.push(state.id);
    rec.history.push({ at, sessionId: state.id, assessment: n, score: mastery, overridden });
    for (const q of qs) {
      const g = latest.get(q.id);
      if (!g) continue;
      const response = storeResponses ? g.answerIds.map((id) => answers.get(id)?.text ?? '').filter(Boolean).join('\n---\n') : null;
      rec.questions.push({ at, prompt: q.prompt, score: g.score, response });
    }
    rec.questions = rec.questions.slice(-30);
    rec.history = rec.history.slice(-30);
    k.concepts[key] = rec;
    if (rec.status !== 'mastered') k.weakAreas.push({ area: key, note: `mastery ${mastery}/4${overridden ? ' (assessment overridden)' : ''}`, at, sessionId: state.id });
  }
  const ev = a.evaluations[a.evaluations.length - 1];
  const sess = k.sessions.find((s) => s.sessionId === state.id);
  const summary = { n, status: a.status, weightedScore: ev?.weightedScore ?? null, dimensionScores: ev?.dimensionScores ?? {} };
  if (sess) {
    sess.assessments = sess.assessments.filter((x) => x.n !== n).concat(summary);
  } else {
    k.sessions.push({ sessionId: state.id, requirement: state.requirement, startedAt: state.createdAt, outcome: 'IN_PROGRESS', assessments: [summary] });
  }
  for (const u of a.unresolvedQuestions) k.unresolvedQuestions.push({ text: u, at, sessionId: state.id });
  k.weakAreas = k.weakAreas.slice(-100);
  k.unresolvedQuestions = k.unresolvedQuestions.slice(-100);
  saveKnowledge(k);
}

export function recordSessionOutcome(state: WorkflowState, outcome: string): void {
  const k = loadKnowledge(state.projectId, state.repoRoot);
  const sess = k.sessions.find((s) => s.sessionId === state.id);
  if (sess) sess.outcome = outcome;
  saveKnowledge(k);
}

export interface ConceptStatus {
  key: string;
  title: string;
  dimension: Dimension;
  mastery: number;
  status: ConceptRecord['status'];
  overridden: boolean;
  stale: boolean;
  changedFiles: string[];
  lastAssessedAt: string;
}

/** Concepts with staleness: a concept is stale when any of its files changed materially since it was assessed. */
export function learningContext(projectId: string, repoRoot: string): { concepts: ConceptStatus[]; knowledge: Knowledge } {
  const k = loadKnowledge(projectId, repoRoot);
  const files = [...new Set(Object.values(k.concepts).flatMap((c) => c.files.map((f) => f.path)))];
  const ids = currentIds(repoRoot, files);
  const concepts = Object.values(k.concepts).map((c) => {
    const changedFiles = c.files.filter((f) => (ids.get(f.path) ?? ABSENT) !== f.id).map((f) => f.path);
    return {
      key: c.key,
      title: c.title,
      dimension: c.dimension,
      mastery: c.mastery,
      status: c.status,
      overridden: c.overridden,
      stale: changedFiles.length > 0,
      changedFiles,
      lastAssessedAt: c.lastAssessedAt,
    };
  });
  return { concepts, knowledge: k };
}
