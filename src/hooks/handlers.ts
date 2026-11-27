import * as path from 'node:path';
import { activeEntryForPath, dataRoot, loadSession, type ActiveIndexEntry } from '../state/store.js';
import { isInside, realpathLoose, relativeToRoot } from '../util/paths.js';
import { EDIT_STAGES, AUTOMATED_STAGES, STAGE_LABELS } from '../controller/machine.js';
import { effectiveScope, scopeSourceFor } from '../scope/check.js';
import { loadConfig } from '../controller/config.js';
import { UserError, captureAnswer, loadPlan, withSession } from '../controller/workflow.js';
import { applyHumanCommand, isSystemInjected, parseHumanCommand } from '../controller/human.js';
import { cliInvocation } from '../controller/guidance.js';
import { sessionPaths } from '../state/store.js';
import { classifyBash } from './bash-guard.js';
import type { WorkflowState } from '../state/schema.js';

export interface HookInput {
  session_id?: string;
  prompt_id?: string;
  transcript_path?: string;
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  prompt?: string;
  stop_hook_active?: boolean;
  agent_id?: string;
  agent_type?: string;
  source?: string;
}

export type HookOutput = Record<string, unknown> | null;

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

interface Active {
  projectId: string;
  entry: ActiveIndexEntry;
  cwd: string;
}

/** Workflow-scoped activation: only repositories with an active workflow, and only the bound Claude session. */
export function findActive(input: HookInput, opts: { anySession?: boolean } = {}): Active | null {
  const cwd = input.cwd || process.cwd();
  const hit = activeEntryForPath(cwd);
  if (!hit) return null;
  if (!opts.anySession && hit.entry.claudeSessionId && input.session_id && hit.entry.claudeSessionId !== input.session_id) return null;
  return { projectId: hit.projectId, entry: hit.entry, cwd };
}

function deny(reason: string): HookOutput {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

function stageDenyReason(state: WorkflowState): string {
  const s = state.stage;
  const label = STAGE_LABELS[s];
  if (s === 'RECON' || s === 'PLANNING' || s === 'AWAITING_PLAN_APPROVAL') {
    return `Engineer & Understand: code edits are blocked until the user approves the implementation plan (current stage ${s}). Present the plan and wait for "/engineer approve".`;
  }
  if (s === 'BLOCKED') return 'Engineer & Understand: the workflow is BLOCKED; no edits until the user decides (/engineer unblock or /engineer cancel).';
  return `Engineer & Understand: source edits are not permitted during stage ${s} (${label.title}). Code is frozen for review/assessment; changing it would invalidate verification. If a defect was found, record it through the stage's verdict (REWORK_REQUIRED) instead.`;
}

export function preToolUse(input: HookInput): HookOutput {
  const tool = input.tool_name ?? '';
  const active = findActive(input);
  if (!active) return null;
  const cfg = loadConfig(active.entry.repoRoot).config;
  if (tool === 'Bash') {
    const cmd = String(input.tool_input?.command ?? '');
    const g = classifyBash(cmd, { dataRoot: dataRoot(), blockGitWrites: cfg.enforcement.blockGitWrites });
    return g.blocked ? deny(g.reason!) : null;
  }
  if (!EDIT_TOOLS.has(tool)) return null;
  const raw = String(input.tool_input?.file_path ?? input.tool_input?.notebook_path ?? '');
  if (!raw) return null;
  const abs = realpathLoose(path.resolve(active.cwd, raw));
  if (isInside(realpathLoose(dataRoot()), abs)) return deny('Engineer & Understand: workflow state may only be changed through the controller.');
  const root = realpathLoose(active.entry.repoRoot);
  const rel = relativeToRoot(root, abs);
  if (rel === null) return null; // outside the repository: not in workflow scope
  if (rel === '.git' || rel.startsWith('.git/')) return deny('Engineer & Understand: editing .git internals is not allowed.');
  let state: WorkflowState;
  try {
    state = loadSession(active.projectId, active.entry.sessionId);
  } catch (err) {
    return deny(`Engineer & Understand: workflow state is unreadable (${(err as Error).message}). Edits are paused. The user can type "/engineer cancel" to detach the broken workflow.`);
  }
  if (!EDIT_STAGES.includes(state.stage)) return deny(stageDenyReason(state));
  if (state.pendingGate) return deny(`Engineer & Understand: a ${state.pendingGate.kind} decision is pending; wait for the user before editing.`);
  const planId = state.plan.approved;
  if (!planId) return deny('Engineer & Understand: no approved plan.');
  const plan = loadPlan(sessionPaths(active.projectId, state.id), planId);
  const src = scopeSourceFor(rel, effectiveScope(state, plan));
  if (!src) {
    return deny(
      `Engineer & Understand: ${rel} is outside the approved plan (${planId}). Minimal Change Principle: do not touch it. If it is genuinely necessary, request a scope expansion with \`${cliInvocation()} scope request --stdin\` and stop for the user's decision.`,
    );
  }
  return null;
}

export function postToolUse(input: HookInput): HookOutput {
  const tool = input.tool_name ?? '';
  if (!EDIT_TOOLS.has(tool) && tool !== 'Bash') return null;
  const active = findActive(input);
  if (!active) return null;
  const messages = withSession(active.cwd, (ctx) => {
    const out: string[] = [];
    const ch = ctx.changes();
    if (ch.headMoved && !ctx.state.warnings.some((w) => w.startsWith('HEAD moved'))) {
      const w = `HEAD moved from ${ctx.state.baseline.head?.slice(0, 10) ?? 'none'} to ${ch.head?.slice(0, 10) ?? 'none'} during the workflow`;
      ctx.state.warnings.push(`HEAD moved: ${w}`);
      ctx.events.push({ type: 'warning', actor: 'hook', data: { warning: w } });
      out.push(`${w}. The workflow must never commit/checkout/reset; if this was not the user, stop and tell them.`);
    }
    if (EDIT_STAGES.includes(ctx.state.stage) && ctx.state.plan.approved) {
      const scope = effectiveScope(ctx.state, ctx.plan());
      const oos = ch.files.filter((f) => !scopeSourceFor(f.path, scope)).map((f) => f.path);
      if (oos.length) out.push(`Out-of-scope changes detected: ${oos.join(', ')}. Undo the workflow's edits to these files (never discard pre-existing user changes) or request a scope expansion.`);
      const reverted = ch.files.filter((f) => f.revertedUserWork).map((f) => f.path);
      if (reverted.length) out.push(`Pre-existing user changes appear to have been reverted in: ${reverted.join(', ')}. Restore them from the baseline snapshot immediately.`);
    }
    return [...ctx.messages, ...out];
  });
  const all = [...messages];
  if (!all.length) return null;
  return { decision: 'block', reason: `[Engineer & Understand] ${all.join(' ')}` };
}

function isExplainPrompt(p: string): boolean {
  return /^\/(?:engineer-and-understand:)?engineer\s+explain\b/i.test(p.trim());
}

export function userPromptSubmit(input: HookInput): HookOutput {
  const prompt = String(input.prompt ?? '');
  const active = findActive(input, { anySession: true });
  if (!active) return null;
  if (isSystemInjected(prompt)) return null; // harness-generated, not typed by the human
  const cmd = parseHumanCommand(prompt);
  const meta = { source: 'user-prompt-hook' as const, claudeSessionId: input.session_id ?? null, promptId: input.prompt_id ?? null };
  let msg = '';
  try {
    if (cmd) {
      msg = withSession(active.cwd, (ctx) => applyHumanCommand(ctx, cmd, meta));
      if (msg) msg = `[Engineer & Understand] Recorded from the user's own typed command: ${msg}`;
    } else {
      const sameSession = !active.entry.claudeSessionId || !input.session_id || active.entry.claudeSessionId === input.session_id;
      const stage = active.entry.stage;
      if (sameSession && (stage === 'ASSESSMENT_1' || stage === 'ASSESSMENT_2') && (!prompt.trim().startsWith('/') || isExplainPrompt(prompt))) {
        const rec = withSession(active.cwd, (ctx) => captureAnswer(ctx, prompt, input.prompt_id ?? null, isExplainPrompt(prompt) ? 'explore' : 'answer'));
        if (rec) msg = `[Engineer & Understand] User message captured as ${rec.id}${rec.questionId ? ` while question ${rec.questionId} was open` : ''}${rec.kind === 'explore' ? ' (explore question)' : ''}. If it is a question of their own, answer it, then resume the open question.`;
      }
    }
  } catch (err) {
    if (err instanceof UserError) msg = `[Engineer & Understand] Could not apply "${prompt.trim().slice(0, 60)}": ${err.message}`;
    else throw err;
  }
  if (!msg) return null;
  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: msg } };
}

export function stop(input: HookInput): HookOutput {
  if (input.stop_hook_active) return null;
  const active = findActive(input);
  if (!active) return null;
  const cfg = loadConfig(active.entry.repoRoot).config;
  if (!cfg.enforcement.stopNudge) return null;
  const reason = withSession(
    active.cwd,
    (ctx) => {
      const s = ctx.state;
      if (!AUTOMATED_STAGES.includes(s.stage) || s.pendingGate) return null;
      if (s.nudge.stageEnteredAt === s.stageEnteredAt && s.nudge.count >= 1) return null;
      s.nudge = { stageEnteredAt: s.stageEnteredAt, count: 1 };
      ctx.events.push({ type: 'stop_nudge', actor: 'hook', data: { stage: s.stage } });
      return `[Engineer & Understand] Stage ${s.stage} (${STAGE_LABELS[s.stage].title}) is not complete. Run \`${cliInvocation()} next\` and continue. If you are waiting for the user's answer, or blocked by a rate limit / model access error, say so briefly and end the turn — progress is saved and /engineer resume continues later.`;
    },
    { reconcile: false },
  );
  return reason ? { decision: 'block', reason } : null;
}

export function sessionStart(input: HookInput): HookOutput {
  const active = findActive(input, { anySession: true });
  if (!active) return null;
  let state: WorkflowState;
  try {
    state = loadSession(active.projectId, active.entry.sessionId);
  } catch {
    return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'An Engineer & Understand workflow is registered for this repository but its state is unreadable. Tell the user: "/engineer status" for details or "/engineer cancel" to detach it.' } };
  }
  const label = STAGE_LABELS[state.stage];
  const bound = state.claudeSessionId && input.session_id && state.claudeSessionId !== input.session_id;
  const text =
    `An Engineer & Understand workflow is in progress in this repository: stage ${label.n}/9 ${state.stage} (${label.title}); requirement: "${state.requirement.slice(0, 120)}". ` +
    `Tell the user they can type /engineer resume to continue or /engineer status for details.` +
    (bound ? ' Its guards are bound to the Claude session that started it until /engineer resume is run here.' : '');
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } };
}
