# Herdr for Pi Roam user guide

[Quick start](../README.md) · [中文简介](../README.zh-CN.md) · [Configuration](#configuration) · [Terminal controls](#terminal-controls) · [Jobs](#jobs-and-notifications) · [Agent tools](#agent-tools) · [Troubleshooting](#troubleshooting)

## Install from source

Use this route to install a specific release before it reaches npm. The [npm instructions](../README.md#install) are the alternative. Install only one copy to avoid registering the tools twice.

You need Node.js 26.15.1 or later, [Pi Roam 1.12.x](https://github.com/earendil-works/pi/tree/main/apps/roam), the [Herdr CLI](https://herdr.dev) and a running Herdr server. We test primarily with Herdr 0.9.5, Linux and Bash.

```sh
git clone --branch v0.8.0 https://github.com/lunemoe/pi-roam-herdr.git
cd pi-roam-herdr
npm ci --ignore-scripts
pi-roam plugin install "$PWD"
pi-roam apply
```

To update an existing checkout, fetch tags, check out the desired release, then run `npm ci --ignore-scripts && pi-roam apply`. If you switch installation methods, remove the previous plugin source first. When upgrading from 0.6.x, reopen saved tabs via the composer and review any enable or disable rules for the plugin ID.

Pi Roam displays **Herdr**. The package and plugin ID are `pi-roam-herdr`. Existing shell names, tool permissions and preference keys are preserved.

## Configuration

The defaults use the local Herdr context. Set overrides in the environment of both the Pi Roam server and its workers.

| Variable | Effect |
| --- | --- |
| `PI_HERDR_BIN` | Set the CLI path. Otherwise Herdr checks `HERDR_BIN_PATH`, common install locations and `PATH`. |
| `PI_HERDR_SESSION` | Select a named local Herdr session. |
| `PI_HERDR_MACHINE` | Select a saved Herdr SSH machine. This overrides the session. Provide an absolute remote directory to `open` and use `send` and `capture` for remote interaction. |
| `PI_HERDR_HISTORY` | Set to `0` to stop archiving completed commands and hide existing records. Pending jobs keep their live previews. |
| `PI_HERDR_SCOPE` | Leave unset for session shells and conversation links. `all` restores broad agent access across the configured Herdr target. The owner panel always shows that target. |
| `PI_HERDR_CORE_BIN` | Optional path to the `hc` executable for experimental, read-only observation. Leave unset to disable it. |

### Link an existing terminal

As the owner, select a terminal in the panel, choose **More actions → Link to this conversation**, check the terminal identifier and confirm. The agent can use `tree`, `peek` and `wait` where its Pi tool permissions allow. The link follows a moved terminal by its stable ID and requires its agent kind and live name to still match. The terminal keeps its layout, focus and existing owner. An external link grants no shell commands, keystrokes, closure or focus control.

Only enable prompts when you intend to let this conversation direct the named agent. A changed or ambiguous foreground PID prevents prompt delivery. Unlink and review the terminal again after a replacement. Links expire after 24 hours. Choose **Unlink** in the switcher even if a terminal is gone. Each conversation has its own link.

### Observe Herdr Core experimentally

The **Core** section in the switcher uses the selected `hc` context independently of the TUI. It checks `hc server status --json` before initial connection and retries. `hc ls --json` provides a bounded list of terminal addresses and reported states. `hc events --json` signals a refresh. Remote addresses retain their machine prefix. TUI tools continue to use `herdr`. A Core state alone cannot prove that a job succeeded. An isolated Linux check with Core 0.1.23 covers creation, exit, service loss and recovery. Even a status check can auto-start that CLI's server. When the socket path is known, the observer skips missing sockets. See [security](../SECURITY.md) for limits.

## Terminal controls

Open the panel from the composer, **Open Herdr** or the session **+** menu. If an agent is waiting for input, the composer count takes you to a waiting pane in this session or linked to this conversation. Otherwise it opens a session shell or Herdr’s focused pane.

| To do this | In the panel |
| --- | --- |
| Start a project shell | Choose **Herdr · New project shell** or **+** next to **Project panes**. The directory defaults to the current Pi project. Enter an existing name to reopen its shell. New shells get a separate workspace by default. Select **New tab in this workspace** to reuse the current one without changing Herdr focus. |
| Find a pane | Click the title. Search by pane, agent or path. Filter by agent type, **Needs input**, **This session** or pins. The amber count jumps to the next waiting agent. |
| Organize the workspace | Use **+** to create a workspace, tab, split or session shell. **More actions** lets you pin, rename, move, resize, close or focus a pane. |
| Watch a second terminal | Choose **Split monitor**. The second screen is read-only. Choose **Swap main and monitor** to type there. Narrow panels stack both screens. |
| Use the whole window | Maximize from the header and use the same button to restore the sidebar. Search, the monitor and the running shell stay in place. |
| Take manual control | Choose **More actions → Take control for 15 min**. Renew from the menu or release from the header. During a hold, the plugin blocks new agent input and shell closure. Reads, collection and existing processes continue. |
| Save a layout | In the unfiltered switcher, expand **Project panes**. Save the main pane alone or with its monitor. Restore uses live terminal IDs. A closed main pane prevents restoration. A missing monitor is skipped. |
| Adjust the display | Find theme, text size and wrapping in **Appearance** or Pi Preferences. Use **Herdr · Previous pane** to return to the last terminal or **Back to chat** to return to the conversation. |

Click or tap the terminal to type. IME input is supported. **Keys** exposes touch controls, including Ctrl and Alt for the next key. Shift+Tab leaves the screen. Escape goes to the terminal while typing. Multiline paste opens a review and inserts the text without adding Enter.

### Search and share output

- **Find in output** searches recent lines. **History** reads up to 500 lines. Step through matches, show context or quote the filtered output. Scroll up to pause and use **Jump to latest** to resume.
- Expand the command summary to search local commands, launch directories and retained output. Combine words with `exit:1` to filter by exit code. Regex mode supports case-insensitive RE2 patterns up to 256 characters. Enter and Shift+Enter move between matching records. Context shows up to two lines on either side of the first matching line.
- **Copy output** copies plain text. **Quote in session** lets you review the selection or recent output. Use **Keep for later** to add another pane’s output. Choose the main conversation or a subagent, then **Add to draft**. This leaves sending up to you. Closing the tab or refreshing discards the temporary review.
- If the destination editor is unavailable, use **Open conversation**, then return to Herdr. You can open local folders and `path:line` references in Pi Files. Relative paths use the launch directory.

## Jobs and notifications

The Coding sidebar groups waiting agents, failures, ready results and lost links for the current project. Open a row to return to its terminal or run. Marking a run handled hides the reminder for you. It leaves the result available for collection.

Expand **Session jobs** in the unfiltered switcher. **All sessions** includes other Pi sessions on the same Herdr server. Each row shows a shell’s latest recorded job, the source session and who can type. Open a row or choose **Monitor this shell**. The command palette offers **Herdr · Open latest session command** and **Herdr · Open a failed session job**.

The composer shows up to three notices. Select a notice or a tool card to open its run. The shared snapshot usually refreshes every three seconds on visible pages. Expanded active history refreshes every 1.2 seconds. A brief intermediate state may be missed.

In **Preferences**, adjust long-task notices from 10 seconds to one hour. The default is 30 seconds. Desktop notifications are off by default. They require permission, an open background session tab and a browser that supports them. Background polling may be throttled. Notices omit commands and logs.

**To interrupt a local job on Linux**, open the running record in the primary pane and confirm **Interrupt**. The server checks both terminal and run ID before sending Ctrl+C. Check the result since programs can defer or ignore this key.

**To investigate a failure**, choose **Ask Pi to diagnose**. Review the command, directory, exit code and retained logs. Remove secrets before adding the report to a draft. Runs from the current session can link back to the originating conversation. **Ask Pi to recheck** prepares an editable draft for a failed run with a known launch directory. Verify the machine, directory, changed files and side effects before sending it. Nothing executes on click. Expand earlier results to compare up to three previous exit codes for the same shell, directory and command. Different environments or revisions can yield different outcomes.

## Agent tools

Enable individual tools under **Herdr tools**. Names are scoped to the Pi session and survive pane moves. These examples run in Pi Roam Code Mode.

| Tools in `zero__herdr__tools` | Use |
| --- | --- |
| `open`, `list`, `close` | Open a shell without changing focus, list this session’s shells or close a shell and stop its processes. |
| `run` | Run a local script, inspect a preview or collect output and exit status. |
| `send`, `read`, `capture` | Type text or keys, consume new output using the session’s shared cursor or inspect the screen and scrollback. |
| `tree`, `peek`, `focus` | Inspect visible terminals. Focus applies only to the session’s own targets by default. |
| `prompt`, `wait` | Prompt a recognized agent or wait for its state. Use the pane ID from `tree` if an agent name is ambiguous. |

### Run a local check

In a project that defines `npm run check`, create a shell once and reuse it. A timeout only ends the wait. Use the returned `runId` to collect the same run. A new command cannot replace a finished, uncollected result.

```js
await tools.zero__herdr__tools__open({ name: "build" });
const run = tools.zero__herdr__tools__run;
const result = await run({ shell: "build", command: "npm run check", timeout: 30 });
return result.timedOut ? await run({ shell: "build", collect: result.runId, timeout: 120 }) : result;
```

If the second wait times out, repeat with the same ID. A stale ID fails without collecting a different run. A different conversation in this Pi session can deliberately take over by exact ID. Omitting both `command` and `collect` is supported for the originating conversation and older runs with no recorded origin. Keep `collect` separate from `command`, `preview` and `wake`.

For a local Herdr target, `open` only resolves a default project folder or relative `cwd` when the conversation’s machine is this device. Give an absolute local directory to open a local shell from a remote project.

`run` sources a private script in the existing shell. Directory changes, exports and functions persist. Use `send` for interactive programs. Input sent with `send` or typed into the terminal does not create a `run` record.

### Check a job without collecting it

`list` returns status, timestamps and exit code separately from agent status. It omits command text and output. `controlUntil` is the manual hold deadline in Unix milliseconds. Use `recent: true` for up to eight summaries per shell. `preview` works during a hold and takes a run ID without a command or timeout.

```js
const { shells } = await tools.zero__herdr__tools__list({ recent: true });
const build = shells.find(row => row.shell === "build");
const id = build?.recentRuns?.[0]?.id;
if (id) return await tools.zero__herdr__tools__run({ shell: "build", preview: id });
```

| State | Meaning |
| --- | --- |
| `pending` | The shell has yet to start the script. |
| `running` | The job is active. Its pending state survives a worker reload while the terminal remains available. |
| `ready` | The job finished. Collect it with `run({ shell, collect: runId })` before starting a new command. |
| `completed` | A result was collected or archived. Check `exitCode` for success or failure. |
| `interrupted` | The command returned 130 or the Linux shell returned to its prompt without writing a status. The latter can yield `exitCode: null`. |
| `exited` | The shell left without reporting a status. `exit N` ends the shell itself. |
| `unknown` | Inspect the terminal before retrying. The plugin could not confirm the job’s state. |

A full result retains up to 64,000 UTF-16 code units without splitting surrogate pairs. A preview retains the last 12,000 bytes. `skipped` counts omitted units or bytes respectively. ANSI formatting is stripped and hyperlink labels are preserved.

### Wake the agent after a build

For a new command in an existing shell, opt in with `wake: true`.

```js
return await tools.zero__herdr__tools__run({
  shell: "build", command: "npm run check", timeout: 10, wake: true
});
```

After a timeout, `watching: true` confirms scheduling. Pi Durable checks the pending job for up to 24 hours. Completion or interruption can start an agent turn in the original conversation. The message carries the run ID and status only. Collection before detection ends the watch. Match the shell with `list` and collect the exact ID in the wake message.

### Storage and access

A local preview records the command, working directory, conversation key, timestamps, status and output tail. If a shell closes outside Pi, files may remain until temporary storage is cleaned. Layout preferences store project paths, terminal IDs and display names for up to 16 layouts in each of 64 folders.

Manual control applies to this plugin’s `run`, `send`, `prompt` and `close` operations. It cannot revoke input already sent or block other Herdr clients. Explicit links and `PI_HERDR_SCOPE=all` can expose other sessions’ panes. Review the [security guide](../SECURITY.md) before granting access.

## Troubleshooting

- **Connection problems** — Open **More actions → Connection diagnostics** for the version, recent snapshot health and job counts. **Reconnect terminals** refreshes both screens without restarting shells.
- **A clipped table or log** — Maximize the panel, turn on wrapping or scroll horizontally. The observer fits the panel and Herdr’s layout up to 400 columns and 160 rows. The real PTY keeps its size.
- **Live versus snapshot** — Live mode uses `herdr terminal session observe`, a single-use WebSocket URL and xterm.js. Hidden pages pause streaming. Snapshot mode polls `pane read`. Direct input pauses while frozen or while a sheet is open. Use the Herdr client for mouse reporting and graphics.
- **Missing records** — Each local shell keeps eight previews in private temporary storage. Closing a shell through the plugin removes its records. `PI_HERDR_HISTORY=0` hides saved records and disables new archives. Check [security and data retention](../SECURITY.md) before sharing output or granting terminal access.

See [live regression checks](../CONTRIBUTING.md#live-shell-checks) and [release notes](../CHANGELOG.md).
