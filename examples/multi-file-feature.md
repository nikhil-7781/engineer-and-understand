# Scenario 2: Multi-file feature

**Requirement:**

> Add a /farewell route that responds 200 with "Goodbye, <name>!" (name defaults to "world"), mirroring /greet.

- The plan covers two files: `src/messages.js` (`farewell`) and `src/handler.js` (route branch). Tests may go in `test/handler.test.js`.
- The developer's first implementation has a subtle bug: `Goodbye ${name}!` is missing the comma.
- Assessment 1 passes. The user understands the routing even though the punctuation bug is not yet visible.
- **Testing:** the new tests fail (`exit 1`), and the controller **rejects a PASSED conclusion** while the latest run fails. The test-engineer repairs `messages.js` within scope (repair cycle 1/3) and re-runs: `exit 0`.
- Code changed during testing, so the workflow routes to **scope re-review** before final review.
- **Assessment 2** is now a medium-size change (3 files), so it needs 7 questions. Its blueprint **must cover** `src/messages.js` and `test/handler.test.js`, which changed after assessment 1. Reusing the first blueprint is rejected.

Run it with `npm run demo -- multi-file-feature`.
