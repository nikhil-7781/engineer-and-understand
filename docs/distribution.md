# Packaging and distribution

The repository is both the **plugin** and a single-plugin **marketplace**:

- `.claude-plugin/plugin.json` is the plugin manifest.
- `.claude-plugin/marketplace.json` is the marketplace, whose single entry has `"source": "./"`.

## Validate

```bash
npm run check                 # build, verify dist is current, structural validation, tests
claude plugin validate .      # official validator (plugin + marketplace)
```

## Install locally

```bash
claude --plugin-dir .                                         # session-only, no install
claude plugin marketplace add "$(pwd)"                        # register a local marketplace
claude plugin install engineer-and-understand@engineer-and-understand
```

## Publish through GitHub

These steps are manual. Nothing here is automated by the plugin.

1. Replace `YOUR-GITHUB-USER` in `plugin.json`, `README.md` and `CONTRIBUTING.md`, and set `author`/`owner` as you wish.
2. Make sure `dist/` is built and committed. Installs copy the repository and **do not run a build**.
3. Push to GitHub and tag a release (`vX.Y.Z`) that matches `plugin.json`'s `version`.
4. Users then install with:

   ```bash
   claude plugin marketplace add YOUR-GITHUB-USER/engineer-and-understand
   claude plugin install engineer-and-understand@engineer-and-understand
   ```

Because `version` is set in `plugin.json`, users stay on a version until you bump it. To list the plugin in another marketplace instead, add an entry with a `github` source: `{"name":"engineer-and-understand","source":{"source":"github","repo":"YOUR-GITHUB-USER/engineer-and-understand"}}`.

Submitting to Anthropic's plugin directory is a separate, optional process. Run `claude plugin validate . --profile directory` to see its additional checks.
