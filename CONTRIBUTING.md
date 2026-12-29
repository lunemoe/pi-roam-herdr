# Contributing

Thanks for improving Herdr. Bug reports and focused pull requests are welcome.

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
