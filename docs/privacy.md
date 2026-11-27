# Privacy

Engineer & Understand keeps everything **local**.

## What is stored

Data lives under `~/.engineer-and-understand/`, or `$EU_HOME` if set.

| Data | Location | Purpose |
|---|---|---|
| Workflow state, audit log, plans, recon report, handoff report | `projects/<id>/sessions/<sid>/` | Resumable workflow, audit trail |
| Snapshots of your pre-existing uncommitted files (≤ 2 MB each) | `…/baseline/files/` | Preserve and diff your work |
| Test run logs | `…/tests/*.log` | Evidence |
| Your verbatim answers during assessments | `…/assessments/<n>/answers.jsonl` | Evidence for grading |
| Learning store: concepts, mastery, weak areas, unresolved questions and, optionally, your responses | `projects/<id>/knowledge.json` | Learning across sessions |
| Hook error log | `hook-errors.log` | Troubleshooting |

`<id>` is a hash of the repository path. Nothing is written into your repository; the only exception is an optional `.claude/engineer-and-understand.json` config file that **you** create. Nothing is written into the plugin directory.

## What is transmitted

The plugin makes **no network requests** and has no telemetry or analytics. Conversation content, including code, plans and your answers, is processed by Claude through your normal Claude Code session, exactly as with any other Claude Code usage and under your existing account terms.

## Controls

- Set `"assessment": { "storeResponses": false }` to keep your verbatim answers out of the long-term learning store. Session evidence files are still written, so delete them with a purge.
- Delete one project's data: `node <plugin-root>/dist/cli.js data purge --yes --project`, run inside the repository.
- Delete everything: `node <plugin-root>/dist/cli.js data purge --yes --all`.
- Uninstalling the plugin does **not** delete this directory. Remove it manually or purge it first.
