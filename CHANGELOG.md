# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1] - 2026-11-28

### Changed
- Stopped committing `package-lock.json`. Claude Code installs lockfile dependencies at plugin install time, and this plugin needs none at runtime: TypeScript is a development dependency only.
- Added a "What this plugin runs" section to the README covering the hooks, controller, Git usage, test execution, files written and the absence of network access.
- README install instructions now cover installing from GitHub, updating and uninstalling.

## [0.1.0] - 2026-11-27

### Added
- `/engineer` skill with subcommands: status, resume, explain, review, progress, cancel, approve, reject, override, unblock and start.
- Seven agents: recon, architect, developer, scope-reviewer, examiner, test-engineer, final-reviewer.
- Deterministic workflow controller (TypeScript, zero runtime dependencies):
  - typed, versioned state with atomic writes and a per-project lock;
  - an integrity digest and a hash-chained audit log;
  - fingerprint-bound verdicts, with invalidation and revalidation after material code changes.
- Baseline capture of pre-existing uncommitted user changes, with snapshot diffs and protection against reverting the user's work.
- Deterministic scope check: out-of-scope files, missing ledger entries, dependency manifests, reverted user work and diff size.
- Change ledger and scope-expansion requests, approved by the user and recorded as plan amendments.
- Socratic assessments:
  - blueprint validation covering five dimensions, an execution-path question and change-size-based length;
  - evidence-linked grading against answers the hook captured from the user;
  - deterministic weighted scoring, repeated-misunderstanding detection, model escalation, and explicit OVERRIDDEN records.
- Local learning store with staleness detection when previously understood code changes.
- Bounded test-repair loop using controller-executed test runs. Pre-existing failures need baseline proof, and limitations need user acceptance.
- Hooks (PreToolUse, PostToolUse, UserPromptSubmit, Stop, SessionStart), active only while a workflow runs in the current repository.
- Handoff report. The plugin never commits, pushes, merges or deploys.
- Unit and integration tests, with three demonstration scenarios.
- Harness-generated `<task-notification>` messages are excluded from decisions and assessment evidence. This was found during live testing.
