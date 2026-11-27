# Artifact formats

All artifacts are submitted to the controller through a quoted heredoc: `--stdin <<'EOF' … EOF`. The controller validates every field and rejects anything malformed with an actionable message. Paths are always repository-relative and use forward slashes.

## Recon report (`recon submit`): Markdown

Use these sections:

- **Relevant files**, with `path:line` references and why each matters.
- **Execution path(s)** affected.
- **Existing patterns and utilities** to reuse.
- **Relevant tests and validation commands.**
- **Narrowest viable change boundary.**
- **Regression risks and hidden coupling.**
- **Open questions and assumptions.**

## Plan (`plan submit`): JSON

```json
{
  "requirementInterpretation": "string",
  "currentBehavior": "string (cite path:line)",
  "desiredBehavior": "string",
  "approach": "string — the proposed implementation",
  "files": [
    { "path": "src/x.ts", "change": "modify|create|delete", "components": ["fnName"], "reason": "why this file must change" }
  ],
  "testFiles": ["tests/x.test.ts", "tests/**/x*.test.ts"],
  "outOfScope": ["files/areas explicitly not touched"],
  "preserve": ["existing behavior/APIs that must not change"],
  "tests": ["tests required and what they verify"],
  "risks": ["..."],
  "assumptions": ["..."],
  "alternatives": [{ "option": "simpler or different approach", "whyRejected": "..." }],
  "validationCommands": ["npm test -- x"]
}
```

`files` lists the **only** source files that may change. Globs are not allowed there. `testFiles` entries may be globs, but each must contain "test" or "spec".

## Ledger entries (`ledger add`): JSON array

```json
[{ "file": "src/x.ts", "components": ["parse"], "originalBehavior": "...", "newBehavior": "...",
   "reason": "why necessary", "requirement": "which part of the requirement", "verification": "how it is verified" }]
```

You don't supply `approved`; the controller computes it from the approved plan.

## Scope expansion (`scope request`)

```json
{ "files": [{ "path": "src/y.ts", "reason": "..." }], "justification": "why the approved plan is insufficient" }
```

## Scope review (`review record --fingerprint FP`)

```json
{ "verdict": "PASS|REWORK_REQUIRED|BLOCKED", "summary": "...",
  "findings": [{ "severity": "critical|major|minor", "category": "unrelated-file|abstraction|duplication|refactor|speculative|dependency|behavior-change|missing|user-work", "file": "src/x.ts", "line": 12, "message": "...", "action": "what the developer must do" }] }
```

## Assessment blueprint (`assess blueprint` / `assess extend`)

```json
{
  "concepts": [{ "id": "C1", "title": "How parseDate rejects empty input", "dimension": "execution_flow", "files": ["src/date.ts"], "critical": true }],
  "questions": [{
    "id": "Q1", "conceptId": "C1", "dimension": "execution_flow", "mode": "demonstrate",
    "type": "trace_execution", "executionPath": true,
    "prompt": "Walk me through what happens when handleRequest receives an empty date string…",
    "expectedPoints": ["validate() is called before parse", "returns 400 via badRequest()"],
    "hints": ["Start at handleRequest in src/api.ts:40", "What does validate() return for ''?"]
  }]
}
```

- **dimension:** `execution_flow | design_reasoning | integration | failure_modes | tests`
- **mode:** `rederive | demonstrate`
- **type:** `predict_output | trace_execution | purpose_of_change | rejected_alternative | diagnose_failure | edge_case | integration | removal_impact | design_tradeoff | test_reasoning | rederive_approach | production_troubleshooting`

## Grades (`assess grade --fingerprint FP`)

```json
{ "grades": [{ "questionId": "Q1", "score": 3, "answerIds": ["A1.2"], "rationale": "Named validate() and the 400 path; missed the trim step.",
               "misconception": { "concept": "C1", "critical": false, "description": "..." } }] }
```

`answerIds` must refer to user messages that the hook captured while that question was open. You can find them with `EU assess transcript`.

## Test conclusion (`test conclude --fingerprint FP`)

```json
{ "status": "PASSED|PASSED_WITH_LIMITATIONS|BLOCKED", "summary": "...",
  "classification": [{ "item": "npm test", "category": "passing|failing|skipped|not_executed|environmental|pre_existing|regression", "runIds": ["T3-ab12cd"], "note": "..." }],
  "testsAdded": ["tests/x.test.ts"], "limitations": ["..."] }
```

- **PASSED** requires that the latest controller run of each command against the current code exits 0.
- A **pre_existing** classification requires a baseline run, recorded before implementation, that also failed.
- **regression** can never be accepted as a limitation.

## Final review (`final record --fingerprint FP`)

```json
{ "verdict": "PASS|REWORK_REQUIRED|BLOCKED", "requirementFulfilled": true, "summary": "...",
  "scopeAdherence": "...", "behaviorPreservation": "...", "testAdequacy": "...",
  "missingCases": [], "regressionRisks": [], "security": [], "planDeviations": [], "unresolvedAssumptions": [],
  "findings": [] }
```
