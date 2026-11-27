# Troubleshooting

Start with the controller's self-check, run inside your repository:

```bash
node <plugin-root>/dist/cli.js doctor
```

To find `<plugin-root>`, run `claude plugin list`. Installed plugins live under `~/.claude/plugins/`; with `--plugin-dir`, it is the directory you passed.

| Symptom | Cause / fix |
|---|---|
| `/engineer` is not found | Run `/plugin` to check the plugin is enabled. Try the namespaced form, `/engineer-and-understand:engineer`. Another plugin may own the bare `/engineer` name. |
| `/engineer approve` does nothing; `status` still shows the gate | Hooks are not running. Check `/hooks` in Claude Code, and confirm `node` is on `PATH` for Claude Code's environment. As a fallback, run `node <plugin-root>/dist/cli.js human approve` yourself in a terminal. |
| "is not inside a Git repository" | Run the workflow from a Git repository. The plugin never runs `git init` for you. |
| "An Engineer & Understand workflow … is already active" | Only one workflow per repository is allowed. Use `/engineer resume` or `/engineer cancel`. |
| "state is unreadable / modified outside the controller" | The state file was corrupted or hand-edited. Type `/engineer cancel` (or run `… human cancel`) to detach it. The files are kept for inspection. |
| An edit is denied with "outside the approved plan" | Expected. Either the plan missed a file (the agent should request a scope expansion and you decide), or the agent wandered. |
| An edit is denied with "Code is frozen" | Reviews and assessments must examine fixed code. Defects found there go through a REWORK verdict. |
| "Fingerprint mismatch" | The code changed after it was reviewed. Re-run the review on the current diff. |
| "Repair budget exhausted" | The test-engineer must conclude BLOCKED. You can grant one more cycle with `/engineer unblock <guidance>`. |
| Workflow went back to SCOPE_REVIEW unexpectedly | Code changed during a frozen stage, possibly through a Bash command or a formatter. See `status` → "Last invalidation". |
| Hooks seem slow | Each hook is a short Node process that exits immediately when no workflow is active. On very large repositories, PostToolUse runs `git status`, `hash-object` and `ls-tree`. |
| Guards are not active in a new Claude session | Enforcement is bound to the session that started or resumed the workflow. Type `/engineer resume` in the new session. |
| Windows: heredoc errors | Install Git for Windows so Claude Code's Bash tool uses Git Bash. |
| Hook errors | See `~/.engineer-and-understand/hook-errors.log`. |
