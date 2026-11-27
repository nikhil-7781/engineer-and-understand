# Examples

Three demonstration scenarios. Each one runs deterministically against a throwaway Git repository, using mocked agent outputs from `tests/fixtures/scenarios/`. They exercise the real controller CLI and the real hook entry point.

```bash
npm run build
npm run demo -- small-bugfix            # 1. small bug fix, end to end
npm run demo -- multi-file-feature      # 2. multi-file feature with a test-repair cycle
npm run demo -- out-of-scope-refactor   # 3. out-of-scope refactor rejected
```

| Scenario | Fixture repo | What it demonstrates |
|---|---|---|
| [1. Small bug fix](small-bugfix.md) | `stats-lib` | Plan gate, ledger, scope PASS, both assessments, including an Explore interruption, a test run, and the handoff report |
| [2. Multi-file feature](multi-file-feature.md) | `greeter-api` | Two planned source files. A failing test leads to a repair, then a scope re-review. Assessment 2 must cover files changed by the repair. |
| [3. Out-of-scope refactor](out-of-scope-refactor.md) | `stats-lib` | A tool edit is denied, a Bash write is detected, the controller rejects a reviewer PASS, and REWORK follows |

[`config.example.json`](config.example.json) is a sample project configuration. Copy it to `<repo>/.claude/engineer-and-understand.json`.
