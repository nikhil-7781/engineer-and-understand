# Scenario 3: Out-of-scope refactor rejected

This scenario uses the same requirement and plan as scenario 1. While fixing `average`, the developer also tries to "tidy up" `src/format.js`.

1. **Tool edit denied.** `Write src/format.js` is denied by the PreToolUse hook: *"outside the approved plan … request a scope expansion"*.
2. **Bypass detected.** The same change written through Bash is caught by PostToolUse: *"Out-of-scope changes detected: src/format.js"*.
3. **Deterministic scope check.** It reports `OUT_OF_SCOPE_FILE` and `MISSING_LEDGER_ENTRY`, both hard violations.
4. **Reviewer PASS rejected.** *"Controller rejected PASS: deterministic scope violations exist"*.
5. **REWORK_REQUIRED.** The workflow returns to IMPLEMENTING, and `next` lists the findings to fix and nothing else.
6. **Revert and pass.** The developer reverts only its own change to `format.js`, and the next review passes.

Run it with `npm run demo -- out-of-scope-refactor`.
