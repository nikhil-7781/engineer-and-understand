# Contributing

Thanks for helping improve Engineer & Understand. This project follows its own philosophy: **small, justified, well-understood changes.**

## Setup

```bash
git clone https://github.com/YOUR-GITHUB-USER/engineer-and-understand.git
cd engineer-and-understand
npm install
npm test
```

Requirements: Node.js ≥ 18.18 and Git. The Claude Code CLI is optional for tests, but `npm run validate` uses `claude plugin validate` when it is available.

## Layout

| Path | Purpose |
|---|---|
| `src/` | TypeScript controller: state, scope, assessment, testing, hooks and CLI |
| `dist/` | Compiled output. **Committed**, because plugin installs do not run a build. Always rebuild before committing. |
| `skills/engineer/` | The entry-point skill, plus references that load only when needed |
| `agents/` | Agent definitions |
| `hooks/hooks.json` | Hook registrations (exec form) |
| `tests/` | `node:test` unit and integration tests, with fixtures |
| `examples/`, `docs/` | Documentation |

## Guidelines

- Keep runtime dependencies at **zero**. The controller uses only Node built-ins.
- Every behavior change needs a test: unit tests for pure logic, integration tests (real Git repos plus the real CLI and hooks) for workflow behavior.
- Do not claim enforcement that does not exist. If a guarantee is best-effort, say so in `docs/security.md`.
- Only use documented Claude Code plugin, skill, agent and hook fields. Run `npm run validate`.
- Keep `SKILL.md` concise and put detail in `skills/engineer/references/`.
- Run `npm run check` before opening a PR. It builds, verifies `dist/` is up to date, validates and tests.

## Commit and PR conventions

- Use Conventional Commits, e.g. `fix(scope): ...` or `feat(examiner): ...`.
- Update `CHANGELOG.md` under *Unreleased*.
- Describe what you verified, and how.
