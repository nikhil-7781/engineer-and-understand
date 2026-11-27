# State machine

```mermaid
stateDiagram-v2
  [*] --> RECON: start (baseline captured)
  RECON --> PLANNING: recon submit
  PLANNING --> AWAITING_PLAN_APPROVAL: plan submit
  AWAITING_PLAN_APPROVAL --> IMPLEMENTING: USER approve
  AWAITING_PLAN_APPROVAL --> PLANNING: USER reject(feedback)
  IMPLEMENTING --> SCOPE_REVIEW: implementation done
  SCOPE_REVIEW --> IMPLEMENTING: REWORK_REQUIRED (≤ maxReworkCycles)
  SCOPE_REVIEW --> ASSESSMENT_1: PASS & A1 not complete
  SCOPE_REVIEW --> TESTING: PASS & A1 complete & tests not concluded for this code
  SCOPE_REVIEW --> FINAL_REVIEW: PASS & tests concluded for this code
  ASSESSMENT_1 --> TESTING: passed / USER override
  TESTING --> FINAL_REVIEW: concluded & scope PASS exists for this code
  TESTING --> SCOPE_REVIEW: concluded after code changed
  FINAL_REVIEW --> ASSESSMENT_2: PASS
  FINAL_REVIEW --> IMPLEMENTING: REWORK_REQUIRED
  ASSESSMENT_2 --> READY_FOR_MANUAL_REVIEW: passed / USER override
  ASSESSMENT_1 --> SCOPE_REVIEW: material code change (invalidated)
  FINAL_REVIEW --> SCOPE_REVIEW: material code change
  ASSESSMENT_2 --> SCOPE_REVIEW: material code change
  SCOPE_REVIEW --> BLOCKED
  TESTING --> BLOCKED: tests BLOCKED / budget exhausted
  FINAL_REVIEW --> BLOCKED
  BLOCKED --> IMPLEMENTING: USER unblock
  BLOCKED --> TESTING: USER unblock (+1 repair cycle)
  READY_FOR_MANUAL_REVIEW --> [*]
  CANCELLED --> [*]
```

Every non-terminal stage can move to `CANCELLED` when the user types `/engineer cancel`. The full table is `TRANSITIONS` in `src/controller/machine.ts`; anything not listed there throws.

## Pending gates

These gates sit *inside* a stage and pause all edits while open:

| Gate | Opened by | Closed by |
|---|---|---|
| `plan_approval` | `plan submit` | USER approve or reject |
| `scope_expansion` | `scope request` | USER approve (plan amended) or reject |
| `test_limitations` | `test conclude PASSED_WITH_LIMITATIONS` | USER approve or reject. Withdrawn automatically if the code changes. |

## Fingerprint rules

| Record | Requirement |
|---|---|
| Scope review | `--fingerprint` equals the current code |
| Test conclusion PASSED | The latest controller run of each command at the current fingerprint exits 0 |
| Final review | Current fingerprint has a scope PASS **and** an accepted test conclusion |
| Assessment grade | Fingerprint equals the blueprint's fingerprint |
| Frozen stages (A1, FINAL_REVIEW, A2) | Any change → invalidation → SCOPE_REVIEW |

## Repair budget

`repairCycles = (number of distinct fingerprints tested in TESTING) − 1`. When testing a new fingerprint would exceed `maxRepairCycles + extraCycles`, `test run` is refused. `extraCycles` increases only when the user runs `/engineer unblock`.
