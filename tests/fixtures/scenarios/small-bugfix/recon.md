# Codebase impact report
## Relevant files
- src/stats.js:6 `average(xs)` divides `sum(xs)` by `xs.length`; for [] this is 0/0 = NaN (VERIFIED).
## Execution path(s)
- caller -> average(xs) -> sum(xs) (src/stats.js:2) -> reduce with initial 0.
## Existing patterns and utilities to reuse
- `sum` already handles empty arrays (returns 0).
## Relevant tests and validation commands
- test/stats.test.js; `npm test` (node --test test/).
## Narrowest viable change boundary
- Only `average` in src/stats.js.
## Regression risks and hidden coupling
- None found; no other module imports average (VERIFIED via grep).
