# Models and usage

## No separate API access

The plugin runs entirely inside your authenticated Claude Code installation. It does not read, extract or reuse authentication tokens, call the Anthropic API directly, or need any API key. It does not depend on Pi or any other external agent harness.

## Default routing

| Role | Default (agent frontmatter) | Rationale |
|---|---|---|
| recon | `sonnet` | Balanced reading and tracing |
| architect | `inherit` | The strongest reasoning model you have selected for the session |
| developer | `inherit` | The strongest coding model you have selected |
| scope-reviewer | `sonnet` | Focused review with a fresh context |
| examiner | `haiku`, escalating to `sonnet` | Cost-efficient question design and grading; stronger after a failed round |
| test-engineer | `inherit` | Repairs need strong coding |
| final-reviewer | `inherit` | Independent, thorough verification |

Change any role in [configuration.md](configuration.md). If a model alias is unavailable on your plan, set the role to `inherit` or to an alias you can use.

## Usage allowance

A full workflow runs several subagents and an interactive dialogue, so it **consumes your Claude Code usage allowance**. A large change can use a significant share of a plan's limit. To reduce usage:

- keep requirements focused (one change per workflow);
- route recon, examiner and scope-reviewer to cheaper tiers;
- small changes automatically get shorter assessments.

## Rate limits and model errors

State is persisted after every step, so an interruption loses nothing. If you hit a usage limit or a model-access error:

1. Claude reports the problem and stops. The Stop hook nudges at most once, and explicitly allows stopping when blocked.
2. Later, in the same session or a new one, type `/engineer resume`.
