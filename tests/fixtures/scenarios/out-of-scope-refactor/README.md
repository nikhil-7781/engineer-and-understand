Reuses the small-bugfix requirement and plan. The simulated developer additionally "tidies up" src/format.js,
which is outside the approved plan. Expected: PreToolUse denies the Edit; a Bash-style write is detected by
the controller; a reviewer PASS is rejected; REWORK returns to implementation; reverting the unrelated change
allows PASS.
