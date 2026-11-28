# Verification status (v0.1.1)

This page separates what is verified by automated tests, what was verified in a live Claude Code session, and what has not been verified.

## Automated (`npm test`: 50 tests, all passing)

**Unit tests:**
- Paths, including Windows semantics via `path.win32`.
- Glob matching.
- The Bash guard: over 60 commands, both blocked and allowed.
- Human-command parsing, including filtering of harness-injected messages.
- Blueprint validation, weighted scoring, thresholds, critical misconceptions and strategy change.
- The transition table.
- Atomic writes, the cross-process lock (no lost updates across 4 processes), porcelain parsing and fingerprints.
- Config layering and validation.
- Manifest, hooks, skill and agent structure, plus `claude plugin validate`.

**Integration tests** run the real CLI, the real hook entry point and real Git repositories, with mocked agent outputs:
- The three demonstration scenarios.
- The plan approval gate, including attempts at self-approval and state tampering.
- Scope expansion.
- Evidence-linked grading, Explore mode, failing assessments and overrides.
- Invalidation after material changes, and frozen stages.
- Repair budget exhaustion and unblock.
- Test-conclusion evidence rules and limitation acceptance.
- Git, publish and deploy blocking, and hook deactivation.
- Pre-existing user changes.
- Malformed, missing and tampered state.
- Session resume and binding, concurrent starts, stale locks.
- Stop and SessionStart hooks.
- Verbatim requirements and non-Git directories.
- Learning-store staleness.

## Live Claude Code integration (v2.1.332, macOS, `claude -p --plugin-dir`, main model sonnet)

Verified on a scratch copy of the `stats-lib` fixture:

- [x] Plugin loads. `/engineer-and-understand:engineer <requirement>` runs the skill, and `${CLAUDE_PLUGIN_ROOT}` and `${CLAUDE_SESSION_ID}` are substituted. The workflow is bound to the session.
- [x] The recon agent records an impact report and baseline test runs. The architect submits a valid plan. The orchestrator stops at the plan gate.
- [x] `/engineer approve` typed by the user is recorded by the real `UserPromptSubmit` hook.
- [x] The developer edits only the planned files and keeps the ledger. The scope reviewer records PASS. The examiner blueprint is accepted. Assessment 1 starts with one question at a time.
- [x] `/engineer explain …` during the assessment is captured as `explore` and answered from code, and the open question resumes. The user's answer is captured against the open question.
- [x] `/engineer cancel` through the hook works, and the working tree is untouched. No commits were made, and `hook-errors.log` stayed empty.
- [x] **Finding:** background-agent `<task-notification>` messages arrive via `UserPromptSubmit` and were initially captured as answers. Fixed, with regression tests added.

## Not verified live (covered only by deterministic tests)

- The rest of a live run: grading, finish, the testing stage, final review, assessment 2 and handoff.
- The Stop-hook nudge and the SessionStart message inside a real interactive session.
- Windows and Linux. CI on those platforms is recommended before a 1.0 release.
- Behaviour under real rate limits.
