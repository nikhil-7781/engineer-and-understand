# Workflow stages (controller-enforced)

`EU` means `node "${CLAUDE_PLUGIN_ROOT}/dist/cli.js"`. `EU next` is always authoritative. This page explains *why* each stage exists.

| # | Stage | Agent | Exit condition (enforced by the controller) |
|---|---|---|---|
| 0 | start | — | Repo, branch, HEAD and pre-existing dirty files are captured as the baseline. The requirement is stored verbatim. |
| 1 | RECON | recon | `recon submit` records an impact report |
| 2 | PLANNING | architect | `plan submit` accepts a valid plan |
| 2 | AWAITING_PLAN_APPROVAL | — (human) | The user types `/engineer approve` (or `reject <feedback>`, which returns to planning) |
| 3 | IMPLEMENTING | developer | `implementation done`, with changes present and no pending gate |
| 4 | SCOPE_REVIEW | scope-reviewer | `review record` with PASS, which needs no hard violations. REWORK returns to IMPLEMENTING, bounded by `maxReworkCycles` |
| 5 | ASSESSMENT_1 | examiner + you | `assess finish` passes, or the user overrides |
| 6 | TESTING | test-engineer | `test conclude` PASSED (all latest runs at the current code exit 0), or PASSED_WITH_LIMITATIONS accepted by the user |
| 7 | FINAL_REVIEW | final-reviewer | `final record` PASS at the current fingerprint |
| 8 | ASSESSMENT_2 | examiner + you | `assess finish` passes, or the user overrides |
| 9 | READY_FOR_MANUAL_REVIEW | — | Report written; enforcement released |

## Routing after verification

- After a scope PASS:
  - if assessment 1 is not yet complete, go to ASSESSMENT_1;
  - else if tests are concluded for this exact code, go to FINAL_REVIEW;
  - else go to TESTING.
- After a test conclusion:
  - if a scope PASS exists for this exact code, go to FINAL_REVIEW;
  - else go to SCOPE_REVIEW. Code changed during repairs, so scope is re-reviewed first.
- A final review with REWORK_REQUIRED goes to IMPLEMENTING. From there the flow runs scope review, then testing (assessment 1 is not repeated), then final review.

## Fingerprints and invalidation

The **fingerprint** is a hash of every file the workflow changed relative to the baseline, keyed by Git blob id. Every verdict, test conclusion and assessment is bound to a fingerprint:

- A verdict cannot be recorded for code that changed after it was reviewed (`--fingerprint` mismatch).
- If code changes during ASSESSMENT_1, FINAL_REVIEW or ASSESSMENT_2, by any tool including Bash, the controller invalidates that stage. It resets the in-progress assessment and returns to SCOPE_REVIEW for revalidation.
- A pending test-limitations approval is withdrawn if the code changes.

## Pre-existing user changes

Files that were dirty or untracked at start are **user-owned**. They are snapshotted in the local data directory, never in the repo.

- Diffs for these files are shown against the snapshot, so only the workflow's edits appear.
- Modifying a user-owned file raises a warning.
- Reverting the user's work back to HEAD is a hard violation.

## Repair budget

Each new code fingerprint that tests run against in TESTING costs one repair cycle. The default budget is 3. When it is exhausted, `test run` refuses new code states and the test-engineer must conclude BLOCKED. Only the user can grant another cycle, with `/engineer unblock`.

## Scope expansion

`EU scope request --stdin` with `{"files":[{"path","reason"}],"justification"}` opens a gate. Edits to those files stay blocked until the user approves. Approval creates an amended plan revision, and the amendment is visible in the report.

## Interruption and resumption

All state lives in `~/.engineer-and-understand` (override with `EU_HOME`), written atomically and hash-chained. `/engineer resume` in any later session re-binds the guards to that session and prints the next action.
