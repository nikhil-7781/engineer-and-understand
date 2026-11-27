import * as path from 'node:path';
import { readJson } from '../util/fs.js';
import { dataRoot } from '../state/store.js';
import { DIMENSIONS, type Dimension } from '../state/schema.js';

export const ROLES = ['recon', 'architect', 'developer', 'scopeReviewer', 'examiner', 'examinerEscalation', 'testEngineer', 'finalReviewer'] as const;
export type Role = (typeof ROLES)[number];

export interface Config {
  /**
   * Per-role model routing. "inherit" means: do not pass a per-invocation
   * model, so the agent definition's frontmatter default applies (which itself
   * is either a tier alias or `inherit` = the user's main-session model).
   * Other values are passed as the Agent tool's `model` parameter, which
   * Claude Code accepts as an alias (e.g. sonnet, opus, haiku).
   */
  models: Record<Role, string>;
  assessment: {
    passThreshold: number;
    minDimensionScore: number;
    weights: Record<Dimension, number>;
    minQuestions: { small: number; medium: number; large: number };
    escalateAfterFailedRounds: number;
    storeResponses: boolean;
  };
  limits: {
    maxRepairCycles: number;
    maxReworkCycles: number;
    testTimeoutSec: number;
    largeDiffLines: number;
  };
  enforcement: {
    blockGitWrites: boolean;
    stopNudge: boolean;
  };
}

export const DEFAULT_CONFIG: Config = {
  models: {
    recon: 'inherit',
    architect: 'inherit',
    developer: 'inherit',
    scopeReviewer: 'inherit',
    examiner: 'inherit',
    examinerEscalation: 'sonnet',
    testEngineer: 'inherit',
    finalReviewer: 'inherit',
  },
  assessment: {
    passThreshold: 85,
    minDimensionScore: 3,
    weights: { execution_flow: 25, design_reasoning: 25, integration: 20, failure_modes: 20, tests: 10 },
    minQuestions: { small: 5, medium: 7, large: 9 },
    escalateAfterFailedRounds: 1,
    storeResponses: true,
  },
  limits: {
    maxRepairCycles: 3,
    maxReworkCycles: 3,
    testTimeoutSec: 900,
    largeDiffLines: 400,
  },
  enforcement: {
    blockGitWrites: true,
    stopNudge: true,
  },
};

const MODEL_RE = /^[a-z0-9][a-z0-9.\-[\]]*$/i;

export class ConfigError extends Error {}

function mergeSection<T extends object>(base: T, patch: unknown, where: string, errors: string[]): T {
  if (patch === undefined) return base;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    errors.push(`${where} must be an object`);
    return base;
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (!(k in out)) {
      errors.push(`${where}.${k} is not a recognised option`);
      continue;
    }
    const cur = out[k];
    if (cur && typeof cur === 'object' && !Array.isArray(cur)) out[k] = mergeSection(cur as object, v, `${where}.${k}`, errors);
    else if (typeof v !== typeof cur) errors.push(`${where}.${k} must be a ${typeof cur}`);
    else out[k] = v;
  }
  return out as T;
}

export function validateConfig(cfg: Config): string[] {
  const errors: string[] = [];
  for (const r of ROLES) if (!MODEL_RE.test(cfg.models[r])) errors.push(`models.${r} "${cfg.models[r]}" is not a valid model alias`);
  const w = cfg.assessment.weights;
  const sum = DIMENSIONS.reduce((a, d) => a + w[d], 0);
  if (Math.abs(sum - 100) > 0.001) errors.push(`assessment.weights must sum to 100 (got ${sum})`);
  if (DIMENSIONS.some((d) => w[d] < 0)) errors.push('assessment.weights must be non-negative');
  if (cfg.assessment.passThreshold < 0 || cfg.assessment.passThreshold > 100) errors.push('assessment.passThreshold must be 0-100');
  if (cfg.assessment.minDimensionScore < 0 || cfg.assessment.minDimensionScore > 4) errors.push('assessment.minDimensionScore must be 0-4');
  for (const k of ['small', 'medium', 'large'] as const)
    if (cfg.assessment.minQuestions[k] < DIMENSIONS.length) errors.push(`assessment.minQuestions.${k} must be >= ${DIMENSIONS.length} (one per dimension)`);
  if (cfg.limits.maxRepairCycles < 0 || cfg.limits.maxRepairCycles > 20) errors.push('limits.maxRepairCycles must be 0-20');
  if (cfg.limits.maxReworkCycles < 0 || cfg.limits.maxReworkCycles > 20) errors.push('limits.maxReworkCycles must be 0-20');
  if (cfg.limits.testTimeoutSec < 1) errors.push('limits.testTimeoutSec must be >= 1');
  return errors;
}

export interface LoadedConfig {
  config: Config;
  sources: string[];
  errors: string[];
}

/** defaults <- user config (<data root>/config.json) <- project config (<repo>/.claude/engineer-and-understand.json) */
export function loadConfig(repoRoot: string | null): LoadedConfig {
  let config: Config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  const sources: string[] = ['defaults'];
  const errors: string[] = [];
  const files = [path.join(dataRoot(), 'config.json')];
  if (repoRoot) files.push(path.join(repoRoot, '.claude', 'engineer-and-understand.json'));
  for (const f of files) {
    const r = readJson<unknown>(f);
    if (!r.ok) {
      if (r.reason === 'malformed') errors.push(`${f}: ${r.error}`);
      continue;
    }
    const local: string[] = [];
    const merged = mergeSection(config, r.value, path.basename(f), local);
    const v = validateConfig(merged);
    if (local.length || v.length) {
      errors.push(...local.map((e) => `${f}: ${e}`), ...v.map((e) => `${f}: ${e}`));
      // invalid file is ignored as a whole so a typo cannot silently weaken a gate
      continue;
    }
    config = merged;
    sources.push(f);
  }
  return { config, sources, errors };
}
