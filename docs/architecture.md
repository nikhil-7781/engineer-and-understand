# Architecture

```mermaid
flowchart LR
  U[User] -->|/engineer ...| SK[engineer skill<br/>main conversation]
  U -->|typed decisions & answers| UPS[UserPromptSubmit hook]
  SK -->|Agent tool| AG[recon · architect · developer ·<br/>scope-reviewer · examiner ·<br/>test-engineer · final-reviewer]
  SK -->|Bash: node dist/cli.js| CTL[(Controller)]
  AG -->|Bash: node dist/cli.js| CTL
  UPS -->|approve / reject / override /<br/>answer capture| CTL
  PRE[PreToolUse hook] -->|scope & stage guard| CTL
  POST[PostToolUse hook] -->|change detection,<br/>invalidation| CTL
  CTL --> ST[(~/.engineer-and-understand<br/>state · audit log · baseline ·<br/>test logs · learning store)]
  CTL -->|read-only git| REPO[(Your repository)]
```

## Components

| Component | Responsibility |
|---|---|
| `skills/engineer/SKILL.md` | Routes subcommands and runs the core loop (`next` → delegate → `next`). Holds the gate rules. Loads `references/` only when needed. |
| `agents/*.md` | Each agent has a narrow role and toolset. The read-only roles (recon, architect, both reviewers, examiner) have no Edit or Write tools. |
| `src/controller/workflow.ts` | All state-changing operations, plus validation, routing and invalidation. |
| `src/controller/machine.ts` | The transition table. Any transition not listed is rejected. |
| `src/controller/human.ts` | Parses and applies human decisions. Its only callers are the UserPromptSubmit hook and the `human` CLI escape hatch. |
| `src/scope/*` | Baseline capture, Git-blob-based change detection, fingerprints, diffs and the deterministic scope check. |
| `src/assessment/*` | Blueprint validation, deterministic scoring, and the learning store with staleness detection. |
| `src/testing/runner.ts` | Executes validation commands and captures evidence. |
| `src/hooks/*` | Hook handlers and the Bash classifier. A single entry point serves all five events. |
| `src/state/*` | Schema, validation, atomic persistence, locks, the active index, integrity digest and audit chain. |

## Why a controller?

Natural-language instructions cannot guarantee ordering, approvals or evidence. The controller makes these properties mechanical:

- **Deterministic stage**: the stage lives in a file, not in the model's memory. `next` tells the orchestrator exactly what to do.
- **Gates**: approval operations exist only on the human path.
- **Evidence binding**: verdicts, test conclusions and assessments must match the current code fingerprint.
- **Invalidation**: the controller recomputes changes on every operation and after every tool call (PostToolUse), so edits made during frozen stages send the workflow back to review.

## Change detection

At start, the controller records:

- HEAD;
- the blob id of every dirty or untracked file;
- a snapshot copy of each dirty file, for files ≤ 2 MB.

It then builds the current change set from `git status --porcelain -z`, the baseline files, and any commits made since the baseline. For each candidate file it compares the current blob id (`git hash-object`) with the baseline blob id, taken from the snapshot record or from `git ls-tree` at the baseline HEAD. Files whose ids match the baseline are not workflow changes, which keeps your pre-existing edits out of the workflow's diff. The **fingerprint** is a hash of the sorted `(path, blob id)` pairs of all changed files.

Git-ignored files are not tracked by change detection. Tool edits to them are still governed by the PreToolUse scope check.

## Hooks are workflow-scoped

Each hook first reads a small `active-index.json`, without calling Git. If the hook's `cwd` is not inside a repository with an active workflow, it exits immediately with no output. Enforcement is also bound to the Claude session that started or resumed the workflow, so unrelated sessions are not affected.

## Data layout

```
~/.engineer-and-understand/          ($EU_HOME overrides)
  config.json                         optional user config
  active-index.json                   repoRoot -> active session (hook fast path)
  hook-errors.log                     hook failures (local only)
  projects/<projectId>/
    project.json  knowledge.json  active.json  last.json  lock/
    sessions/<sessionId>/
      state.json  events.jsonl  recon.md  report.md
      plans/<rev>.json  baseline/{baseline.json,files/*}
      tests/<run>.log  assessments/<n>/answers.jsonl
```

`knowledge.json` (the persistent learning store) is kept separate from per-session records.
