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

## Isolated TUI checks

On Linux with Herdr 0.9.5, Codex 0.180.0 or Claude Code 2.1.352 and Bash on PATH, run the corresponding check.
    npm run test:tui -- codex
    npm run test:tui -- claude

Each script starts a disposable named server with a temporary home and no inherited credentials. The real client uses a loopback model fixture. The test verifies that an existing turn reaches the next request, read-only links and manual takeover block input, a replacement cannot inherit prompt access, and five plugin tool instances with distinct session IDs can use the same shell name concurrently. It does not test a hosted model or five independent Pi servers.

## Isolated Core check

Run `node scripts/check-core.mjs` on Linux with Core 0.1.23 on PATH, or pass the CLI name as the first argument. This starts and stops only a disposable Core with separate home, XDG directories, session and socket. It checks offline observation, event-driven creation and exit before the polling interval, service loss, a launch while disconnected and subscription recovery.

## Checking an installed plugin

Use a new disposable named shell in the current Pi session for live checks. Keep existing terminals and drafts untouched. After applying the plugin, reload a signed-in page and check for page activation errors as well as server and worker errors.

1. Create the shell from **Project panes**. Confirm its directory with `list` and run a read-only command such as `pwd` through the installed tool.
2. Open its tool card, inspect the matching run ID and follow the link back to the originating conversation. Cancel any quote review before inserting text.
3. Take manual control. Check that `run` with a preview ID still reads the result and a new command is refused. Return control.
4. With two disposable shells, switch the monitor, reconnect both screens and verify that only the primary accepts input.
5. In a disposable local Bash shell, check the installed tools against the live server using the steps below. Close the disposable shells through the plugin and remove any layouts created for the check. Exclude shell output and private files from screenshots and reports.

### Live shell checks

For an installed plugin, run `scripts/live-check.js` in Pi Roam Code Mode. This check requires a conversation with a local project folder, a local Linux Bash shell, Node.js and `/usr/bin/sleep`. Review the script first, then run this snippet from the repository root in a trusted checkout.

```js
const source = await tools.read({path: "scripts/live-check.js"});
const liveCheck = new Function(source.replace("export default liveCheck;", "return liveCheck;"))();
return await liveCheck(tools);
```

It opens two disposable shells using the default folder and `cwd: "."`. It checks output, timeout, exact collection, stale and repeated IDs, and protection of uncollected results. It then interrupts a test sleep and verifies reuse. It tries to close only the shells it created, skipping any that have moved or are under manual control. If interrupted, use `list` to review any remaining shells before closing them.

For the page, use the following additional checks.

- Open an active sleep from a tool card. Expand its record, cancel the interrupt confirmation once, then confirm it. Check that its ID matches the collected result and the old record can no longer be interrupted.
- Maximize and restore the panel with the second shell monitored. Check the two screens and confirm only the primary accepts input. Open **Connection diagnostics** and refresh the snapshot.
- Test a valid and invalid regular expression in output and command history. Open a failure report and cancel before inserting it. Check both narrow and wide layouts.
- Use `run` with `printf 'before\033]8;;https://example.org\033\\链接\033]8;;\033\\after\n'`. Check that the result, its `preview` and the quote review all show `before链接after`. Cancel the review.
- Run `node -e 'process.stdout.write("🧪".repeat(32000)+"!")'`. Check `output.isWellFormed()`, length 63,999 and `skipped === 2` on the full result.
- Use `send` with `printf 'sample-%02d\n' {1..35}` and Enter. Once the prompt settles, `read` 200, 10 and 200 lines in sequence. The last two reads should both have `new === false`.
- Run `echo before; /usr/bin/sleep 45` with a one-second timeout. The explicit path avoids shell functions that defer interrupts. Check that `preview` still works and a new command is refused. Send `ctrl+c`, wait for the prompt, then collect with `run({ shell, collect: runId })` using the original ID. Verify the same `runId`, `interrupted === true` and a successful subsequent `run`. On Linux with ble.sh, also check recovery when Bash skips writing the exit status.

- Set the long-task threshold to 10 s, verify a completed 11 s command below the composer, then restore the previous threshold. Leave desktop permissions unchanged unless explicitly testing them in a disposable browser.
- In a disposable session use `run({shell,command:"/usr/bin/sleep 30 && echo done",timeout:1,wake:true})`. Verify `watching`, reload the plugin while the job runs and check that the plugin posts exactly one status to the originating conversation. Match the ID with `list` and collect the output once. Repeat with a nonzero exit code. The message itself must contain no command text or logs.

## Pull requests

- Keep changes focused and add or update tests for behavior changes.
- Run `npm run format` and `npm run check` before opening a PR.
- Update `README.md` for user-facing changes and add an entry under `CHANGELOG.md` for notable fixes or features.
- Do not commit credentials, local Herdr state, or machine-specific paths.
- Keep the Pi Roam host packages as peer/dev dependencies, not bundled dependencies.

## Releasing

1. Update the version in `package.json`, `plugin.json`, the root entries in `package-lock.json`, and `CHANGELOG.md`.
2. Run `npm run check`, `npm test`, and `npm run test:page`.
3. Run the [live checks](#live-shell-checks) against the installed plugin. Commit, tag `vX.Y.Z` and push `main` and the tag.
4. From a clean checkout of the tag, run `npm pack --ignore-scripts` with the Node.js version in `.github/workflows/publish.yml`. Attach `pi-roam-herdr-X.Y.Z.tgz` to the GitHub release before publishing it as the latest stable release.
5. Check [Publish to npm](https://github.com/lunemoe/pi-roam-herdr/actions/workflows/publish.yml). It compares the attachment byte for byte with a package built from the tag. Only the publish job can request an OIDC identity. It publishes the verified tarball with provenance and checks registry integrity for up to 25 minutes while npm scans the upload. If the scan takes longer, confirm the registry status before retrying.

To retry the latest stable release, run the workflow on `main` and enter the published tag. A manual run defaults to verification only. Clear **Verify the release without publishing** to publish. A matching version already on npm is left alone.

The npm trusted publisher must match `lunemoe/pi-roam-herdr`, workflow `publish.yml` and GitHub environment `npm`, with direct publishing enabled. The workflow uses short-lived credentials. Keep npm tokens out of the repository and its secrets.
