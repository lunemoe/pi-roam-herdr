# Contributing

Thanks for improving pi-roam-herdr. Bug reports and focused pull requests are welcome.

## Development

Requirements: Node.js 26.15.1+, Pi Roam 1.12.x, and Chrome or Chromium for page tests. Shell tests also need Bash and `script` from util-linux on Linux.

```sh
npm ci --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```

Set `CHROMIUM_BIN` if Chrome or Chromium is not found automatically. The page tests use an isolated plugin copy, a temporary Pi Roam server, a fake Herdr CLI, and simulated terminal output; they never touch a running Herdr session.

## Checking an installed plugin

Use a new disposable named shell in the current Pi session for live checks. Keep existing terminals and drafts untouched. After applying the plugin, reload a signed-in page and check for page activation errors as well as server and worker errors.

1. Create the shell from **Project panes**. Confirm its directory with `list` and run a read-only command such as `pwd` through the installed tool.
2. Open its tool card, inspect the matching run ID and follow the link back to the originating conversation. Cancel any quote review before inserting text.
3. Take manual control. Check that `run` with a preview ID still reads the result and a new command is refused. Return control.
4. With two disposable shells, switch the monitor, reconnect both screens and verify that only the primary accepts input.
5. Close the disposable shells through the plugin and remove any layouts created for the check. Exclude shell output and private files from screenshots and reports.

## Pull requests

- Keep changes focused and add or update tests for behavior changes.
- Run `npm run format` and `npm run check` before opening a PR.
- Update `README.md` for user-facing changes and add an entry under `CHANGELOG.md` for notable fixes or features.
- Do not commit credentials, local Herdr state, or machine-specific paths.
- Keep the Pi Roam host packages as peer/dev dependencies, not bundled dependencies.

## Releasing

1. Update the version in `package.json`, `plugin.json`, the root entries in `package-lock.json`, and `CHANGELOG.md`.
2. Run `npm run check`, `npm test`, and `npm run test:page`.
3. Commit, tag `vX.Y.Z`, push `main` and the tag, and create a GitHub release from the tag.
