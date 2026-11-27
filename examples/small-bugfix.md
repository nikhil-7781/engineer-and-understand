# Scenario 1: Small bug fix

**Requirement:**

> average([]) currently returns NaN. It should return 0 for an empty list; behaviour for non-empty lists must not change.

| Stage | What happens |
|---|---|
| 0 | `start` captures the baseline: HEAD and no dirty files. Detects JavaScript and `npm test`. |
| 1 | Recon traces `average → sum` (`src/stats.js:6`). A baseline `npm test` run is recorded. |
| 2 | Plan P1 covers one file, `src/stats.js` (`average`). Tests may go in `test/stats.test.js`. Alternatives considered: throwing a RangeError, or changing `sum`. |
| gate | The user types `/engineer approve`. Before that, `Edit src/stats.js` is denied. |
| 3 | The developer adds `if (xs.length === 0) return 0;` and records a ledger entry. |
| 4 | Scope review: PASS. |
| 5 | 5 questions, one per dimension (small change). The user asks `/engineer explain …` mid-question; the answer is captured as an *explore* message, and the open question stays open. |
| 6 | The test-engineer adds `average of empty list is 0`. `test run` exits 0. Conclusion: PASSED. |
| 4' | The test file changed the code fingerprint, so scope is re-reviewed: PASS. |
| 7 | Final review: PASS. |
| 8 | Assessment 2 must cover `test/stats.test.js`, which was added after assessment 1. |
| 9 | Report written; READY_FOR_MANUAL_REVIEW. HEAD is unchanged. |

Run it with `npm run demo -- small-bugfix`. Integration test: `tests/integration/scenarios.test.mjs`, scenario 1.
