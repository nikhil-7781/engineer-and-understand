---
name: engineer
description: Engineer & Understand — implement a requirement as the smallest justified change, with a human-approved plan, independent scope review, bounded test repair, final verification, and Socratic understanding checks before a manual Git handoff. Never commits or pushes. Subcommands - status, resume, explain <topic>, review, progress, cancel, approve, reject <feedback>, override <reason>, unblock.
argument-hint: "<requirement> | status | resume | explain <topic> | review | progress | cancel | approve | reject <feedback> | override <reason> | unblock"
disable-model-invocation: true
allowed-tools:
  - Bash(node "${CLAUDE_PLUGIN_ROOT}/dist/cli.js" *)
  - Read
  - Grep
  - Glob
---

# Engineer & Understand

You are the orchestrator of a deterministic, resumable workflow. The **controller** owns all state and gates; you never track the stage yourself. Always invoke it with the full command (written below as `EU`):

```
node "${CLAUDE_PLUGIN_ROOT}/dist/cli.js"
```

Claude session id for binding: `${CLAUDE_SESSION_ID}`

## 1. Route the invocation

The user typed: `$ARGUMENTS`

Match the **first word exactly** (case-insensitive):

| First word | What to do |
|---|---|
| *(empty)* | Run `EU status`, show it, and list the subcommands from the argument hint. |
| `status` | Run `EU status` and show the result. |
| `resume` | Run `EU resume --session ${CLAUDE_SESSION_ID}`, then continue the core loop. |
| `explain` | Run `EU explain-context <rest>`, read the real code, and answer (see §4). If an assessment is running, resume its open question afterwards. |
| `review` | Run `EU scope check` and `EU diff --stat`. Summarise scope status and findings. Do not change anything. |
| `progress` | Run `EU learn progress` and present mastered, stale and weak concepts. |
| `approve`, `reject`, `override`, `unblock`, `cancel` | The plugin's UserPromptSubmit hook already recorded the user's typed decision. Run `EU status` to confirm it. If the decision is **not** reflected, hooks are not running: tell the user so (see docs/troubleshooting.md). Then run `EU next` and continue. |
| `start` | Start a workflow with the text after `start` as the requirement (use this when a requirement begins with one of the words above). |
| anything else | The whole input is a new requirement: start a workflow. |

To start, pass the requirement **verbatim** through a quoted heredoc:

```bash
node "${CLAUDE_PLUGIN_ROOT}/dist/cli.js" start --session ${CLAUDE_SESSION_ID} --stdin <<'EU_REQUIREMENT_END'
<the requirement exactly as the user wrote it>
EU_REQUIREMENT_END
```

If `start` reports an active workflow, show the message and ask whether to `/engineer resume` or `/engineer cancel`. Do not work around it.

## 2. Core loop

1. Run `EU next`. It prints the stage (n/9), which agent works, the current fingerprint, and the exact commands for this stage. **Do what it says.**
2. Delegate stage work to the named plugin agent using the Agent tool with `subagent_type: "engineer-and-understand:<agent>"`. Pass the `model` parameter only when `next` says so. In the prompt, include the verbatim requirement, the controller command, the current fingerprint, and the stage inputs `next` lists. The agents record their own outputs through the controller.
3. After each agent returns, run `EU next` again. Continue automatically through automated stages. Stop only at a human gate, an interactive assessment, BLOCKED, or READY_FOR_MANUAL_REVIEW.
4. Give the user short progress lines, e.g. `Stage 4/9 · scope review (scope-reviewer): PASS — 2 files, all in plan.` Do not narrate internal mechanics.

Stage details: [references/workflow.md](references/workflow.md). Artifact JSON formats: [references/artifacts.md](references/artifacts.md).

## 3. Human gates

These can never be bypassed or approved on the user's behalf.

- **Plan approval.** Show the full output of `EU plan show`, then stop. Ask the user to type `/engineer approve` or `/engineer reject <feedback>`.
- **Scope expansion** and **test limitations** work the same way: explain with evidence, then stop and wait.
- Only text the user actually types is recorded as a decision. You must never run `EU human …` or `EU data …`; the hooks block them, and doing so would be a fabricated approval.
- **Understanding assessments** (stages 5 and 8) run interactively in this conversation. Before starting one, read [references/examiner-protocol.md](references/examiner-protocol.md) and follow it.
- A manual override exists for accessibility or exceptional circumstances: the user types `/engineer override <reason>`. It is recorded as OVERRIDDEN, never PASSED. Mention it only when the user asks, or after repeated rounds with no progress.

## 4. Explaining code (Explore mode and `/engineer explain`)

- Answer from the real source. Cite `path:line`, trace actual calls, and quote the relevant diff hunks.
- Separate **verified** facts (read in code or test output) from **assumptions**.
- Cover whatever was asked: functions, execution paths, data flow, design decisions, dependencies, error handling, alternatives, side effects, and how the new code integrates with existing code.
- If an assessment question is open, end with a clear return to it, e.g. "Back to Q3: …".

## 5. Non-negotiable rules

- Never commit, push, merge, stage, reset, stash, check out, publish or deploy. The user owns every Git action.
- Never modify or revert pre-existing uncommitted user changes (`EU status` lists them).
- Make edits only in IMPLEMENTING or TESTING, and only to files in the approved plan. The hooks enforce this. If another file is truly necessary, run `EU scope request` and stop.
- Never fabricate anything. Test results come only from `EU test run`. Verdicts cite the current fingerprint. Scores cite answers the hook captured from the user.
- Apply the Minimal Change Principle at every step: the smallest sufficient, maintainable diff, reusing existing patterns, with no opportunistic refactors.
- If a rate limit or model-access error stops you, say so plainly. State is saved, and `/engineer resume` continues later, even in a new session.
