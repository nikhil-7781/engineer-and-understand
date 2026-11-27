# Security and threat model

## Assets

1. **Your repository and uncommitted work.** They must not be committed, pushed, reverted or overwritten.
2. **Gate integrity.** Plan approval, scope expansion, test limitations and understanding gates must reflect *your* decisions.
3. **Evidence integrity.** Test results, verdicts and scores must be real and must match the reviewed code.
4. **Learning data**, which is private (see [privacy.md](privacy.md)).

## Adversary model

The design target is a **cooperative but fallible agent**: a model that may misunderstand instructions, cut corners, hallucinate results, or try a shortcut to "finish". It is **not** a sandbox against a malicious local process. Anything running as your OS user can edit files in your home directory, including the controller's state.

## Controls

| Threat | Control | Residual risk |
|---|---|---|
| Agent approves its own plan or override | No approve API exists for agents. Decisions are applied only by the `UserPromptSubmit` hook, from text you typed, or by the `human` CLI command, which agents are denied via PreToolUse. Each decision records its source, Claude session id and prompt id. | A shell command that evades the pattern classifier could run `cli.js human approve`. Every decision is visible in the audit log and in the report. |
| Harness-generated messages mistaken for the user | Claude Code delivers some system messages, such as background-agent `<task-notification>` blocks, through `UserPromptSubmit`. Messages that are entirely tag-wrapped are ignored for decisions and evidence, and decision regexes are anchored to the whole message. | A future harness message format might need adding to `isSystemInjected`. |
| Agent edits state JSON | PreToolUse denies Edit/Write in the data directory and Bash commands mentioning it or `EU_HOME`. State carries an **integrity digest**, and events form a **hash chain**. A mismatch makes the state unreadable and fails closed: edits are denied until the user cancels. | The digest has no secret key, so a determined process could recompute it. This is tamper-evident, not tamper-proof. |
| Edits before approval or outside scope | PreToolUse denies Edit/Write/MultiEdit/NotebookEdit by stage and by plan scope. | Bash can write files. Such writes are **detected** by PostToolUse and on every controller call, reported to Claude, and block review PASS. |
| Commit, push, reset, stash, checkout, publish, deploy | PreToolUse Bash classifier: segments, wrappers, env prefixes, `git -C/-c`, and `cmd -- inner` forms. The controller's own `test run` refuses the same commands. HEAD movement is detected and recorded. | Pattern matching cannot catch aliases, scripts, `sh -c "$(…)"`, interpreters, Makefiles and so on. This is **best-effort**. |
| Fabricated test results | Only controller-executed runs count. PASSED requires exit 0 for the latest run of each command at the current fingerprint. Pre-existing failures need a failing baseline run. | A test command can itself be weak. The final reviewer and you judge adequacy. |
| Fabricated understanding scores | Grades must cite answer ids that the hook captured while that question was open. Pass or fail is computed by the controller. | The grade *values* come from a model. Treat scores as a learning signal, not certification. |
| Verdict for stale code | Every verdict carries `--fingerprint`. Changes in frozen stages invalidate and revalidate. | — |
| Reverting your uncommitted work | Baseline snapshots, plus a hard violation when your work is reverted to HEAD. | Git-ignored files are not snapshotted. |
| Hook failure | Hook errors are logged locally. If a workflow is active, an edit attempt is **denied** (fail closed), and Bash or prompts continue with a stderr notice. | If hooks are disabled entirely, nothing is enforced, and `/engineer status` will show gates staying pending. See troubleshooting. |
| Prompt injection via repo content | Agents are told to treat repository text as data. Gates still require your typed decision. | A model can be misled. Review the plan and the diff yourself. |

## Your escape hatch

If hooks are not running, or the state is corrupt, run the controller yourself from a terminal (or with Claude Code's `!` prefix):

```bash
node <plugin-root>/dist/cli.js human cancel      # detach or cancel
node <plugin-root>/dist/cli.js human approve     # equivalent to typing /engineer approve
```

These are your actions. Never ask an agent to run them.

## Not in scope

- Sandboxing arbitrary code execution. Use Claude Code's permission modes and sandboxing for that.
- Protecting against other software running as your user.
- Network or exfiltration controls. The plugin itself makes no network requests.

## Reporting vulnerabilities

Please open a private security advisory on the GitHub repository rather than a public issue.
