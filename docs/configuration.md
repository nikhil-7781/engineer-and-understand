# Configuration

Configuration is layered as **defaults ← user ← project**:

- user: `~/.engineer-and-understand/config.json`
- project: `<repo>/.claude/engineer-and-understand.json`

A file with an unknown key or an invalid value is **ignored as a whole**, and the error is shown in `status`, `config show` and `doctor`. This means a typo can never silently weaken a gate.

```json
{
  "models": {
    "recon": "inherit",
    "architect": "inherit",
    "developer": "inherit",
    "scopeReviewer": "inherit",
    "examiner": "inherit",
    "examinerEscalation": "sonnet",
    "testEngineer": "inherit",
    "finalReviewer": "inherit"
  },
  "assessment": {
    "passThreshold": 85,
    "minDimensionScore": 3,
    "weights": { "execution_flow": 25, "design_reasoning": 25, "integration": 20, "failure_modes": 20, "tests": 10 },
    "minQuestions": { "small": 5, "medium": 7, "large": 9 },
    "escalateAfterFailedRounds": 1,
    "storeResponses": true
  },
  "limits": { "maxRepairCycles": 3, "maxReworkCycles": 3, "testTimeoutSec": 900, "largeDiffLines": 400 },
  "enforcement": { "blockGitWrites": true, "stopNudge": true }
}
```

## Options

| Key | Meaning |
|---|---|
| `models.<role>` | `inherit` uses the agent definition's default: recon/scope-reviewer → `sonnet`, examiner → `haiku`, the others → `inherit`, which is your main-session model. Any other value is passed as the Agent tool's `model` alias, such as `sonnet`, `opus` or `haiku`. Claude Code accepts only aliases for per-invocation overrides. |
| `models.examinerEscalation` | The model used after `escalateAfterFailedRounds` failed assessment rounds. |
| `assessment.passThreshold` | Minimum weighted score, as a percentage. |
| `assessment.minDimensionScore` | Minimum score in each dimension, from 0 to 4. |
| `assessment.weights` | Dimension weights. They must sum to 100. |
| `assessment.minQuestions` | Minimum graded questions per change size, where size is computed from the diff. Each value must be ≥ 5. |
| `assessment.storeResponses` | Whether to keep your verbatim answers in the long-term learning store. |
| `limits.maxRepairCycles` | Code states that may be tested beyond the first in stage 6. |
| `limits.maxReworkCycles` | REWORK verdicts before the workflow blocks. |
| `limits.testTimeoutSec` | Per-command timeout for `test run`. |
| `limits.largeDiffLines` | Changed-line count above which the diff is flagged for review. |
| `enforcement.blockGitWrites` | Block git, publish and deploy writes during the workflow. Protection of the controller's state cannot be disabled. |
| `enforcement.stopNudge` | Let the Stop hook nudge once per automated stage. |

Change sizes:

| Size | Changed files | Changed lines |
|---|---|---|
| small | ≤ 2 | and ≤ 60 |
| large | ≥ 6 | or ≥ 300 |
| medium | anything in between | |

Global subagent model environment variables, such as `CLAUDE_CODE_SUBAGENT_MODEL`, also apply. See the Claude Code documentation for their precedence.
