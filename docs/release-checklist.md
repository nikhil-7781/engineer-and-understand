# Release checklist

- [ ] `git status` is clean on the release branch.
- [ ] Bump the version in `package.json` **and** `.claude-plugin/plugin.json`. The manifest test enforces that they match.
- [ ] Move *Unreleased* entries in `CHANGELOG.md` to `## [X.Y.Z] - YYYY-MM-DD`.
- [ ] `npm install && npm run check`. This builds, checks that `dist/` is up to date, validates, and runs all tests.
- [ ] `claude plugin validate .` reports **Validation passed**.
- [ ] Smoke-test in a scratch repository with `claude --plugin-dir .`:
  - [ ] `/engineer <small requirement>` reaches plan approval.
  - [ ] `/engineer approve` is recorded, and edits are permitted only for planned files.
  - [ ] Mid-assessment `/engineer explain …` works, and the open question resumes.
  - [ ] `/engineer status`, `/engineer cancel`.
- [ ] Commit, including `dist/`. Tag `vX.Y.Z`, push the tag, and create a GitHub release with the changelog section. This is done manually by a maintainer.
- [ ] Install from GitHub into a clean Claude Code profile and repeat the smoke test.
