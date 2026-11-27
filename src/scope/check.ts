import * as path from 'node:path';
import { matchesAny, matchesPattern } from '../util/paths.js';
import type { Plan, WorkflowState } from '../state/schema.js';
import { countDiffLines, type ChangeSet, type FileChange } from './changes.js';

export interface Violation {
  severity: 'hard' | 'warn' | 'info';
  code: string;
  path?: string;
  message: string;
}

export interface ScopedFile extends FileChange {
  inScope: boolean;
  scopeSource: string | null;
  added: number;
  removed: number;
  hasLedger: boolean;
}

export interface ScopeReport {
  fingerprint: string;
  headMoved: boolean;
  files: ScopedFile[];
  violations: Violation[];
  totals: { files: number; added: number; removed: number };
  size: 'small' | 'medium' | 'large';
  ok: boolean;
}

const DEPENDENCY_MANIFESTS = [
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'requirements.txt',
  'requirements-dev.txt',
  'pyproject.toml',
  'poetry.lock',
  'Pipfile',
  'Pipfile.lock',
  'setup.py',
  'setup.cfg',
  'go.mod',
  'go.sum',
  'Cargo.toml',
  'Cargo.lock',
  'Gemfile',
  'Gemfile.lock',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'composer.json',
  'composer.lock',
  'mix.exs',
  'Package.swift',
  'pubspec.yaml',
];

export function isDependencyManifest(p: string): boolean {
  const base = path.posix.basename(p);
  return DEPENDENCY_MANIFESTS.includes(base) || /\.csproj$|\.fsproj$|packages\.config$/.test(base);
}

/** Effective scope = approved plan files + approved scope expansions + declared test files. */
export function effectiveScope(state: WorkflowState, plan: Plan | null): { files: string[]; tests: string[]; expansions: string[] } {
  const files = plan ? plan.files.map((f) => f.path) : [];
  const tests = plan ? plan.testFiles : [];
  const expansions = state.scopeExpansions.filter((e) => e.status === 'APPROVED').flatMap((e) => e.files.map((f) => f.path));
  return { files, tests, expansions };
}

export function scopeSourceFor(rel: string, scope: { files: string[]; tests: string[]; expansions: string[] }): string | null {
  if (scope.files.some((f) => matchesPattern(rel, f))) return 'plan';
  if (scope.expansions.some((f) => matchesPattern(rel, f))) return 'approved-expansion';
  if (matchesAny(rel, scope.tests)) return 'plan-tests';
  return null;
}

export function classifySize(totalFiles: number, totalLines: number): 'small' | 'medium' | 'large' {
  if (totalFiles <= 2 && totalLines <= 60) return 'small';
  if (totalFiles >= 6 || totalLines >= 300) return 'large';
  return 'medium';
}

/**
 * Deterministic part of the Minimal Change review. Hard violations make a
 * reviewer PASS impossible; warnings must be considered by the reviewer.
 */
export function scopeCheck(
  state: WorkflowState,
  plan: Plan | null,
  changes: ChangeSet,
  diffs: Map<string, string>,
  opts: { requireLedger: boolean; largeDiffLines: number },
): ScopeReport {
  const scope = effectiveScope(state, plan);
  const violations: Violation[] = [];
  const files: ScopedFile[] = [];
  let added = 0;
  let removed = 0;
  for (const f of changes.files) {
    const src = scopeSourceFor(f.path, scope);
    const counts = countDiffLines(diffs.get(f.path) ?? '');
    added += counts.added;
    removed += counts.removed;
    const hasLedger = state.ledger.some((l) => l.file === f.path);
    files.push({ ...f, inScope: src !== null, scopeSource: src, added: counts.added, removed: counts.removed, hasLedger });
    if (!src) {
      violations.push({
        severity: 'hard',
        code: 'OUT_OF_SCOPE_FILE',
        path: f.path,
        message: `${f.path} was ${f.kind} but is not in the approved plan or an approved scope expansion. Undo the workflow's change to it or request a scope expansion.`,
      });
    }
    if (f.revertedUserWork) {
      violations.push({
        severity: 'hard',
        code: 'USER_WORK_REVERTED',
        path: f.path,
        message: `${f.path} had pre-existing uncommitted user changes that are now gone (content equals HEAD). Restore the user's work from the baseline snapshot.`,
      });
    } else if (f.userOwned) {
      violations.push({
        severity: 'warn',
        code: 'USER_OWNED_FILE_MODIFIED',
        path: f.path,
        message: `${f.path} already contained uncommitted user changes; verify the diff against the baseline preserves them.`,
      });
    }
    if (isDependencyManifest(f.path)) {
      const planned = plan?.files.some((p) => matchesPattern(f.path, p.path)) || scope.expansions.some((p) => matchesPattern(f.path, p));
      violations.push({
        severity: planned ? 'warn' : 'hard',
        code: 'DEPENDENCY_CHANGE',
        path: f.path,
        message: planned
          ? `${f.path} is a dependency manifest; confirm the dependency change is necessary.`
          : `${f.path} is a dependency manifest changed without explicit plan approval.`,
      });
    }
    if (opts.requireLedger && !hasLedger && src !== 'plan-tests') {
      violations.push({
        severity: 'hard',
        code: 'MISSING_LEDGER_ENTRY',
        path: f.path,
        message: `${f.path} changed but has no change-ledger entry. Record one with \`ledger add\`.`,
      });
    }
  }
  if (plan) {
    for (const pf of plan.files) {
      if (!changes.files.some((f) => matchesPattern(f.path, pf.path))) {
        violations.push({
          severity: 'warn',
          code: 'PLANNED_FILE_UNCHANGED',
          path: pf.path,
          message: `${pf.path} is in the plan (${pf.change}) but has not changed; the implementation may be incomplete.`,
        });
      }
    }
  }
  if (changes.headMoved) {
    violations.push({
      severity: 'warn',
      code: 'HEAD_MOVED',
      message: 'Repository HEAD changed since the workflow baseline (a commit, checkout or reset happened). The plugin never commits; verify this was a deliberate user action.',
    });
  }
  if (changes.files.length === 0) {
    violations.push({ severity: 'info', code: 'NO_CHANGES', message: 'No workflow changes detected relative to the baseline.' });
  }
  if (added + removed > opts.largeDiffLines) {
    violations.push({
      severity: 'warn',
      code: 'LARGE_DIFF',
      message: `Diff touches ${added + removed} lines (> ${opts.largeDiffLines}); confirm this is the smallest sufficient change.`,
    });
  }
  const size = classifySize(changes.files.length, added + removed);
  return {
    fingerprint: changes.fingerprint,
    headMoved: changes.headMoved,
    files,
    violations,
    totals: { files: changes.files.length, added, removed },
    size,
    ok: !violations.some((v) => v.severity === 'hard'),
  };
}
