# Engineer & Understand

**A Claude Code plugin for minimal-change engineering with Socratic understanding checks.**

> AI should not merely generate working code. It should generate appropriately scoped, verifiable code that its human owner genuinely understands.

You type `/engineer <requirement>` in an existing project. The plugin then runs nine steps:

1. Investigates the codebase.
2. Plans the **smallest justified change** and waits for **your approval**.
3. Implements the plan within the approved scope.
4. Has an **independent reviewer** check the diff for scope creep.
5. **Checks that you understand the change**, using project-specific Socratic questions.
6. Tests and repairs in a bounded loop.
7. Verifies the result independently.
8. Examines your understanding of the final, tested code.
9. Hands the result to you for a manual Git review. **It never commits, pushes, merges or deploys.**

The workflow is driven by Claude Code's native skills, subagents and hooks. A small local **workflow controller** (Node.js, zero runtime dependencies) owns state, gates and evidence, so the process does not depend on the model remembering where it is.

**Status: v0.1.1 (early release).** 50 automated tests pass on macOS, and the plugin was checked in a live Claude Code session from requirement through plan approval, implementation, scope review and into the first assessment. The later stages are covered by automated tests only, and Linux and Windows have not yet been tested. See [docs/verification.md](docs/verification.md). Issues and feedback are welcome.

---

## Contents

- [Requirements](#requirements)
- [Install](#install)
- [Update and uninstall](#update-and-uninstall)
- [Usage](#usage)
- [What happens at each stage](#what-happens-at-each-stage)
- [The understanding assessment](#the-understanding-assessment)
- [What is enforced and how](#what-is-enforced-and-how)
- [Configuration](#configuration)
- [Models and usage limits](#models-and-usage-limits)
- [What this plugin runs](#what-this-plugin-runs)
- [Privacy](#privacy)
- [Development](#development)
- [Documentation](#documentation)
- [License](#license)

## Requirements

| Requirement | Version |
|---|---|
| Claude Code | v2.1.x with plugin support. Developed and validated against **2.1.332**; hooks use the exec form (`command` + `args`). |
| Node.js | **≥ 18.18**, available as `node` on the `PATH` Claude Code sees. Install it separately if `node --version` fails; the native Claude Code installer does not provide it. |
| Git | Any recent version on `PATH`. The project you use it in must be a Git repository. |
| OS | macOS (tested). Linux and Windows are supported by design but not yet tested. On Windows, install Git for Windows so the Bash tool and heredocs work. |

No API keys, servers or external services are needed. The plugin uses your existing, authenticated Claude Code installation.

## Install

### From GitHub (recommended)

In your terminal:

```bash
claude plugin marketplace add nikhil-7781/engineer-and-understand
claude plugin install engineer-and-understand@engineer-and-understand
```

Or inside a Claude Code session (Claude Code v2.1.275 or later):

```text
/plugin install engineer-and-understand --marketplace nikhil-7781/engineer-and-understand
```

Restart Claude Code, or start a new session, then check that it loaded: in any Git repository, run `/engineer status`. It should reply *"No Engineer & Understand workflow in this repository."* `/plugin` also lists the plugin as enabled.

The compiled controller (`dist/`) is committed, so nothing is built or downloaded at install time.

### Try it without installing

Clone it and load it for a single session:

```bash
git clone https://github.com/nikhil-7781/engineer-and-understand.git ~/engineer-and-understand
cd /path/to/your-project
claude --plugin-dir ~/engineer-and-understand
```

### Check your environment

If something doesn't work, run the controller's self-check inside your project. `claude plugin list` shows where the plugin is installed; with `--plugin-dir`, use the clone path.

```bash
node <plugin-path>/dist/cli.js doctor
```

## Update and uninstall

```bash
claude plugin update engineer-and-understand@engineer-and-understand     # get the latest released version
claude plugin uninstall engineer-and-understand@engineer-and-understand
```

Uninstalling does **not** delete your local workflow and learning data. Remove it first with `node <plugin-path>/dist/cli.js data purge --yes --all`, or delete `~/.engineer-and-understand/` afterwards.

## Usage

Plugin skills are namespaced. The full form always works. The short form works when no other command is called `engineer`.

```text
/engineer-and-understand:engineer <requirement>
/engineer <requirement>
```

| Command | Purpose |
|---|---|
| `/engineer <requirement>` | Start a workflow. The requirement is stored verbatim. |
| `/engineer start <requirement>` | Start when the requirement begins with a reserved word, e.g. "review …". |
| `/engineer status` | Show the stage, agent, changes, tests, scores and any pending decision. |
| `/engineer resume` | Continue an interrupted workflow, in this session or a new one. |
| `/engineer explain <topic>` | Ask about relevant code at any time, including mid-assessment. |
| `/engineer review` | Show the current scope check and diff stats. |
| `/engineer progress` | Show your learning progress for this project. |
| `/engineer approve` | **You** approve the pending plan, scope expansion or test limitations. |
| `/engineer reject <feedback>` | Reject the pending item, with feedback. |
| `/engineer override <reason>` | Skip an understanding gate. Recorded as **OVERRIDDEN**, never PASSED. |
| `/engineer unblock [guidance]` | Resume a BLOCKED workflow, e.g. to grant one more repair cycle. |
| `/engineer cancel` | Cancel safely. Your working tree is left untouched. |

When a plan is waiting for approval, a plain `approve` (or `lgtm`) typed as the whole message also counts.

### Example session

An abridged illustration; real output includes the full plan and more detail.

```text
> /engineer average([]) returns NaN; it should return 0 for an empty list

Stage 1/9 · recon: average() divides sum by length (src/stats.js:6); only caller-facing change is average.
Stage 2/9 · plan P1-3fa2c1d0 ready (1 file: src/stats.js). [full plan shown]
  To approve type: /engineer approve    To request changes: /engineer reject <feedback>

> /engineer approve

Stage 3/9 · developer: added an empty-list guard in average (src/stats.js:7). Ledger updated.
Stage 4/9 · scope-reviewer: PASS — 1 file, in plan, +1/−0.
Stage 5/9 · understanding check (5 questions, small change)
  Q1. Walk me through average([]) line by line. What is returned, and where?

> it checks length first and returns 0 before sum is called

  Good: you traced the early return. Q2. Before looking at the fix: how would you have…

> /engineer explain why not change sum() instead?
  [explanation from real code, then] Back to Q2: …
...
Stage 9/9 · READY_FOR_MANUAL_REVIEW. Report written. Nothing was committed.
```

Full walkthroughs are in [examples/](examples/).

## What happens at each stage

| # | Stage | Who | Gate |
|---|---|---|---|
| 0 | Start | controller | Captures the repo, branch, HEAD and your pre-existing uncommitted files (the **baseline**), plus the verbatim requirement. Detects language, tooling and instruction files. |
| 1 | Recon | `recon` agent, read-only | Writes an impact report with file references. Can record baseline test results. |
| 2 | Plan | `architect` agent | Produces a structured plan: files, reasons, out-of-scope items, risks, rejected alternatives. **You must approve it.** |
| 3 | Implement | `developer` agent | Edits only the planned files and keeps a **change ledger**. Needing another file means a scope-expansion request that you approve. |
| 4 | Scope review | `scope-reviewer` agent, fresh context | PASS, REWORK_REQUIRED or BLOCKED. The controller rejects PASS while deterministic violations exist. |
| 5 | Assessment 1 | `examiner` agent + main conversation | **You must pass**, or explicitly override. |
| 6 | Test & repair | `test-engineer` agent | GENERATE → EXECUTE → ANALYZE → REPAIR → RETEST, up to 3 repair cycles by default. Tests run only through the controller, so results are real evidence. |
| 7 | Final review | `final-reviewer` agent | Independent verification against the actual diff and the controller's test logs. |
| 8 | Assessment 2 | `examiner` agent + main conversation | Focuses on test-driven repairs, regressions and troubleshooting. **You must pass**, or explicitly override. |
| 9 | Handoff | controller | Writes a report and marks the workflow `READY_FOR_MANUAL_REVIEW`. You perform every Git action. |

Any code change after a verification invalidates that verification and routes the workflow back to revalidation. See [docs/state-machine.md](docs/state-machine.md).

## The understanding assessment

The examiner never just explains the code and assumes you understood it.

- **Re-derive:** "How would *you* make `average([])` return 0?" Constraints are added one at a time, and your reasoning is then compared with the implemented design.
- **Explore:** interrupt at any time with your own question, as plain text or `/engineer explain …`. The answer comes from real code, and then the open question resumes.
- **Demonstrate:** predict outputs, trace execution, explain why an alternative was rejected, diagnose a hypothetical failure, name edge cases, or say what would break if a hunk were removed.

Hints are progressive, and full answers are not revealed straight away. A concept you were taught is re-tested with a **different scenario**.

Scoring uses five weighted dimensions: execution flow 25%, design reasoning 25%, integration with existing code 20%, failure modes 20%, tests 10%. **Default pass** requires all of:

- a weighted score of at least 85%;
- at least 3/4 in every dimension;
- no unresolved critical misunderstanding;
- an independent explanation of the affected execution path.

Scores must cite answers that the hook captured **verbatim from what you typed**. The controller computes pass or fail itself; an agent cannot assert it. Repeated misunderstandings trigger a change of teaching strategy, which prevents endless loops.

## What is enforced and how

| Guarantee | Mechanism | Strength |
|---|---|---|
| No code edits before plan approval | `PreToolUse` hook denies `Edit`/`Write`/`MultiEdit`/`NotebookEdit` | Enforced for tool edits |
| Edits only to planned files | `PreToolUse` scope check against the approved plan and approved expansions | Enforced for tool edits |
| Edits made via Bash or other routes are caught | `PostToolUse` recomputes the change set after every tool call, and the controller re-checks at every step | Detected and reported, and blocks review PASS |
| Approvals and overrides come only from the user | Recorded only from the `UserPromptSubmit` hook, i.e. text you typed. Agents have no approve API, and Bash calls to human-only commands are denied | Strong against agent self-approval (see the threat model) |
| No commit, push, merge, stash, reset or publish | `PreToolUse` Bash classifier, plus HEAD-movement detection | Best-effort pattern matching, plus detection |
| Verdicts apply to the exact code reviewed | Every verdict, test conclusion and assessment is bound to a content fingerprint | Enforced |
| Test results are real | Only `test run` executed by the controller counts; PASSED requires exit 0 at the current fingerprint | Enforced |
| Your uncommitted work is preserved | Baseline snapshot. Changes are diffed against it, and reverting your work is a hard violation | Detected, and blocks PASS |
| State integrity | Atomic writes, a per-project lock, schema validation, an integrity digest and a hash-chained audit log | Detects corruption and edits made outside the controller |

**Limitations:** hooks cannot fully sandbox arbitrary shell commands, and anything running as your user can ultimately edit local files. Read [docs/security.md](docs/security.md) for the full threat model.

## Configuration

Optional JSON files. Unknown keys or invalid values cause the whole file to be ignored, with a reported error, so a typo can never silently weaken a gate.

- User level: `~/.engineer-and-understand/config.json`
- Project level: `<repo>/.claude/engineer-and-understand.json`

```json
{
  "models": { "examiner": "haiku", "examinerEscalation": "sonnet", "architect": "opus" },
  "assessment": { "passThreshold": 85, "minDimensionScore": 3 },
  "limits": { "maxRepairCycles": 3, "maxReworkCycles": 3, "testTimeoutSec": 900 }
}
```

All options are listed in [docs/configuration.md](docs/configuration.md).

## Models and usage limits

Each role has a default tier in its agent definition:

| Agent | Default model |
|---|---|
| recon | `sonnet` |
| scope-reviewer | `sonnet` |
| examiner | `haiku`, escalating to `sonnet` |
| architect, developer, test-engineer, final-reviewer | `inherit` (your main-session model) |

Override per role in the config. The orchestrator then passes the alias as the Agent tool's `model` parameter.

The workflow **consumes your Claude Code usage allowance**, and a full run invokes several subagents. If you hit a plan limit or a model-access error, the workflow pauses with its state saved, and `/engineer resume` continues later. Details: [docs/models-and-usage.md](docs/models-and-usage.md).

## What this plugin runs

Everything the plugin executes, reads or writes, so you can audit it:

- **Hooks.** On five Claude Code events (`PreToolUse` and `PostToolUse` for Edit/Write/MultiEdit/NotebookEdit/Bash, plus `UserPromptSubmit`, `Stop` and `SessionStart`), Claude Code runs `node ${CLAUDE_PLUGIN_ROOT}/dist/hooks/entry.js <event>`. When no workflow is active in the current repository, each hook exits immediately without doing anything.
- **Controller.** `dist/cli.js` is compiled from the readable TypeScript in `src/` and has no runtime dependencies. The skill and agents call it through the Bash tool. The skill's `allowed-tools` pre-approves only Bash calls to this controller (`node "${CLAUDE_PLUGIN_ROOT}/dist/cli.js" ...`), plus Read, Grep and Glob. It does not change any of your Claude Code permission settings.
- **Git.** The controller runs read-only Git commands (`rev-parse`, `symbolic-ref`, `status`, `diff`, `hash-object`, `ls-tree`) in your repository. It never commits, pushes, stages, resets, stashes or checks out.
- **Your test commands.** These run only when the workflow calls `test run -- <command>`, in your repository root, with a timeout. The commands come from your project, for example `npm test`.
- **Files written.** Workflow state, snapshots of your uncommitted files, test logs, assessment answers and learning records go to `~/.engineer-and-understand/` (or `$EU_HOME`). Code edits go only to files in a plan you approved.
- **Network.** None. The plugin makes no network requests, downloads nothing and installs no packages.

## Privacy

All workflow state and learning records stay **on your machine**, under `~/.engineer-and-understand/` (or `$EU_HOME`). They never go into your repository or the plugin package. The plugin sends nothing to any analytics or storage service. Your answers are stored locally to support learning across sessions; set `assessment.storeResponses: false` to keep them out of the long-term learning store. To delete everything: `node <plugin-path>/dist/cli.js data purge --yes --all`. See [docs/privacy.md](docs/privacy.md).

## Development

```bash
git clone https://github.com/nikhil-7781/engineer-and-understand.git && cd engineer-and-understand
npm install          # dev dependencies only: typescript, @types/node
npm run build        # compile src/ -> dist/ (dist is committed for installation)
npm test             # build + unit and integration tests (node:test)
npm run validate     # structural checks + `claude plugin validate`
npm run demo -- small-bugfix   # run a scenario end-to-end with mocked agents
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/release-checklist.md](docs/release-checklist.md).

## Documentation

- [Architecture](docs/architecture.md)
- [State machine](docs/state-machine.md)
- [Security and threat model](docs/security.md)
- [Privacy](docs/privacy.md)
- [Configuration](docs/configuration.md)
- [Models and usage](docs/models-and-usage.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Distribution via a GitHub marketplace](docs/distribution.md)
- [Release checklist](docs/release-checklist.md)
- [Verification status](docs/verification.md)

## License

[MIT](LICENSE)
