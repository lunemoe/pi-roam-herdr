# Herdr

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**`pi-roam-herdr` brings interactive Herdr panes and persistent, named shells to Pi Roam.**

View and drive Herdr terminals beside the conversation, quote reviewed output in a conversation draft, and give agents shells they can reuse by name. Herdr keeps ownership of processes, terminal sizes, and workspace layout.

在 Pi Roam 中直接查看和控制 Herdr 终端，并为当前会话的 Agent 提供持久、可命名的 Shell。网页操作仅限 Pi 所有者。

<img src="https://raw.githubusercontent.com/lunemoe/pi-roam-herdr/main/docs/desktop.png" alt="Herdr panel beside a Pi Roam conversation">

<img src="https://raw.githubusercontent.com/lunemoe/pi-roam-herdr/main/docs/right.png" width="364" alt="Herdr panel in a narrow dark sidebar"> <img src="https://raw.githubusercontent.com/lunemoe/pi-roam-herdr/main/docs/quote.png" width="364" alt="Review terminal output before adding it to the current session draft">

## Install

Requires Node.js 26.15.1+, Pi Roam 1.12.x, and a running Herdr server with the 0.9.5 CLI. Linux and Bash are the primary test environment.

```sh
# From npm
pi-roam plugin install npm:pi-roam-herdr
pi-roam apply

# Or from a checkout
git clone https://github.com/lunemoe/pi-roam-herdr
cd pi-roam-herdr
npm ci --ignore-scripts
pi-roam plugin install "$PWD"
pi-roam apply
```

After updating a checkout, run `npm ci --ignore-scripts && pi-roam apply`. Pi Roam displays the plugin as **Herdr**. The npm package and Pi Roam plugin ID are both `pi-roam-herdr`.

**Upgrading from 0.6.x.** Update the existing checkout in place. If switching to npm, remove the old source before installing the npm package. Running both sources together would register the same tools twice. Reopen the panel via the composer if you have a saved tab from the old plugin ID. Review any explicit plugin enable/disable rules for the new ID. Named shells, tool permissions and personal preference keys are unchanged.

| Optional environment variable | Effect |
| --- | --- |
| `PI_HERDR_BIN` | Explicit CLI path. Falls back to `HERDR_BIN_PATH`, common install locations, then `PATH`. |
| `PI_HERDR_SESSION` | Named local Herdr session; uses the default Herdr context when unset. |
| `PI_HERDR_HISTORY` | Set to `0` to disable saving and displaying completed command history. Active runs still have a live preview. |
| `PI_HERDR_MACHINE` | Saved Herdr SSH machine, taking precedence over the session. Remote `open` needs an absolute directory on that machine; use `send` and `capture` remotely. |

## Use

Open Herdr from the composer button, the **Open Herdr** command, or the session **+** menu. A blocked agent shows a count on the composer button; clicking it prefers this session's waiting shell, then other waiting panes. Without one, the panel opens to this session's shell or Herdr's focused pane.

- **Start in the project.** Choose **Herdr · New project shell** in the command palette while the panel is open, or click **+** next to **Project panes** in the unfiltered switcher. The directory defaults to the local Pi project. Enter an existing shell name to see its directory and open it directly. The page and agent tools coordinate creation so simultaneous requests for the same name cannot create duplicates.
- **Switch.** Click the title to search panes, agents, and paths. The amber count jumps to the next waiting agent and marks this session's own shells. **Needs input**, **This session**, and pinned filters are in the pane list and narrow switcher.
- **Find an agent.** In the pane switcher, choose an agent type to filter the tree. Status counts follow the current search and filters. Click a count to open a matching pane, with this session’s panes first.
- **Check session jobs.** Expand **Session jobs** in the unfiltered switcher. Select **All sessions** to see other Pi sessions on this Herdr server, with a source tag on each row. Each named shell with a local command record shows its latest job and any active manual hold. Click a job to inspect it or choose **Monitor this shell** to watch it beside your current terminal. **Herdr · Open a failed session job** opens the most recent failure among those rows.
- **Maximize the terminal.** Use the header button to fill the browser window and the same button to restore the sidebar. The shell, current command, search and monitor stay in place. The terminal keeps its own Escape key while typing.
- **Check the connection.** Choose **More actions → Connection diagnostics** to inspect the Herdr version, connection and recent snapshot health. Refresh from there without restarting any commands.
- **Watch two panes.** Choose **Split monitor** in the header with at least two panes available. The secondary pane is read-only. Pick another pane from its selector or use **Swap main and monitor** to type there. The two panes stack in narrow panels. Use **Herdr · Previous pane** to return to your last open terminal. These actions leave the Herdr workspace layout intact.
- **Inspect command output.** Open a local session shell and expand the command summary above its terminal. Check live output, duration and exit codes, or review a command and its output with **Quote in session** before adding them to the draft. With at least two records, search the command, retained output or launch directory. Combine words with `exit:1` for an exact exit code, or click the failure count to show only failures. Use the regular expression switch for RE2 patterns up to 256 characters, Enter or Shift+Enter for the next or previous match, and **Context** for nearby output. For a failure, **Ask Pi to diagnose** opens an editable report. Review the command, directory, exit status and logs before adding it to a draft. Expanded history refreshes every 1.2 seconds during an active job. Completed history and collapsed summaries follow changes in the shared snapshot. A command can continue running after a tool timeout.
- **Interrupt a command.** On Linux, in the primary pane, expand a running local command and confirm the interrupt. Herdr sends Ctrl+C only after checking the terminal and active run again. Programs can delay or ignore Ctrl+C. Check the status afterwards.
- **Follow a job from chat.** Below the composer, up to three notices show the latest job per shell in this Pi session. Running jobs, failures, interruptions, pending results and long successes qualify. Set the success threshold in Preferences (10 seconds to one hour, default 30 seconds). Desktop alerts for long successes and failures require explicit permission and a background session tab. The browser can suspend background polling. Click a notice or a `run` link in a tool step to open that command. Use **Herdr · Open latest session command** to find the latest job again. Turn notices off in Herdr preferences. The shared snapshot refreshes about every three seconds while the page is visible, so brief intermediate states may be skipped.
- **Investigate a failure.** Open a file and line from the output in Pi Files. Relative references use the shell’s directory at launch. **Ask Pi to diagnose** opens an editable preview with the command, directory, output and exit code. Review it for secrets before inserting it. Nothing is sent automatically. A run from this session can also take you back to the conversation that started it, including an active subagent tab.
- **Take over a terminal.** Under **More actions**, select **Take control for 15 min**. The header shows when the hold expires. Renew it from the menu or return control from the header. The plugin refuses new agent `run`, `send`, `prompt` and `close` calls for that terminal. During a hold, `list` reports `controlUntil` in Unix milliseconds. Reads and collecting an existing job still work. Running processes continue and you can type in the panel.
- **Save a project layout.** In the unfiltered pane switcher, expand **Project panes**. For a local Pi folder, the list includes terminals in that directory and its subdirectories, including other sessions. Save the primary pane alone or together with its read-only monitor. Restore matches live terminal IDs. It never restarts a job or transfers shell ownership.
- **Create and organize.** **+** creates a workspace, tab, split, or **New session shell** shared with this session's agent tools. **More actions** pins, renames, moves, resizes, closes panes, and focuses a workspace, tab, or agent in Herdr.
- **Type directly.** Click or tap the screen and type, including IME input. Shift+Tab leaves the screen; **Keys** toggles extra touch keys. Multiline paste opens a review sheet and inserts literally without an added Enter.
- **Read, copy, and quote.** **Find in output** searches recent lines with optional regular expressions, previous and next match controls, and a context view. **History** reads up to 500 recent lines. Its toolbar shows line and match counts, **Quote filtered** (or **Quote**), and **Clear history filter**. Scroll up to pause; **Jump to latest** resumes. **Quote in session** previews selected or recent output before adding it to the matching draft. **Copy output** copies plain text.
- **Choose a conversation.** In **Quote in session**, choose the main conversation or a subagent. Use **Keep for later** to switch panes and append another selection. Editing and switching the target leave chat drafts untouched. If the target editor is unavailable, use **Open conversation**, then return to Herdr to finish. **Add to draft** inserts the reviewed text without sending it. Closing the Herdr tab or refreshing the page discards the temporary review.
- **Files and preferences.** Local folders and `path:line` references open in Pi Files when available. Theme, size, wrapping, and pins live in Pi Preferences and the panel's **Appearance** menu. **Back to chat** returns to the conversation without closing Herdr.

**Live** streams `herdr terminal session observe` over an owner-authenticated WebSocket with single-use pane URLs and renders ANSI frames with xterm.js. **Snapshot** falls back to polling `pane read`. The observer fits the panel and the Herdr pane up to 400 columns and 160 rows. The underlying PTY keeps its size. On narrow screens, use wrapping or scroll horizontally. The extra keys include one-shot Ctrl and Alt modifiers. Live connections pause on hidden pages and retry with backoff after errors. **More actions → Reconnect terminals** refreshes both screens without restarting the shell. When frozen or when a sheet is open, direct input pauses; mouse reporting and graphics belong to the Herdr client. Writes share a per-pane lock and check the stable terminal ID against a fresh snapshot, so a closed or replaced pane stops accepting input.

<img src="https://raw.githubusercontent.com/lunemoe/pi-roam-herdr/main/docs/compact.png" width="260" alt="Touch terminal with keys in the status row"> <img src="https://raw.githubusercontent.com/lunemoe/pi-roam-herdr/main/docs/switcher.png" width="260" alt="Compact searchable pane switcher"> <img src="https://raw.githubusercontent.com/lunemoe/pi-roam-herdr/main/docs/short.png" width="260" alt="Short panel keeps output readable">

<img src="https://raw.githubusercontent.com/lunemoe/pi-roam-herdr/main/docs/history.png" width="364" alt="History toolbar with a find filter and Quote filtered action"> <img src="https://raw.githubusercontent.com/lunemoe/pi-roam-herdr/main/docs/close-shell.png" width="364" alt="Closing a named session shell explains what agents will lose">

Screenshots use simulated terminal output in the Chromium test harness, not a live Herdr session.

## Agent tools

Pi Roam keeps the original `zero__herdr__tools` namespace for compatibility with existing tool permissions and scripts. The 12 tools are individually switchable under **Herdr tools**. Shell names belong to a Pi Roam session and resolve through Herdr pane metadata on every call, so they survive pane moves.

| Tools | Scope |
| --- | --- |
| `open`, `list`, `close` | Create a workspace without changing focus, list this session's shells, or stop a shell and its processes. |
| `run` | Run a script in a local shell; return combined output, exit code, and timeout state. |
| `send`, `read`, `capture` | Send keys or text, consume output since the previous read, or inspect a screen with scrollback. A session shares its read cursor. |
| `tree`, `peek`, `focus` | Inspect the configured Herdr session or change focus. |
| `prompt`, `wait` | Prompt a recognized agent or wait for its state. |

```js
const run = tools.zero__herdr__tools__run;
const result = await run({ shell: "build", command: "npm run check", timeout: 30 });
return result.timedOut ? await run({ shell: "build", timeout: 120 }) : result;
```

Local `run` calls return a `runId`. `pending` means the shell has yet to start the script. `running` identifies an active job, `ready` a result awaiting collection and `completed` a collected result. `interrupted` includes Ctrl+C and exit code 130. `exited` means the shell left without a status. Check the pane before retrying a job marked `unknown`. Pending state is keyed to the original terminal and survives a worker reload. Collect with `run({ shell })` before submitting another command. If you wait again after a timeout the ID stays the same. `list` reports the most recent `lastRun` ID, state, timestamps and exit code separately from the pane’s Agent status. It omits command text and output. Shell input sent through `send` or typed directly is visible on the terminal itself and has no `run` record.

Use `list({ recent: true })` to get up to eight status summaries per local shell, including any pending job. To inspect a specific run without collecting it, pass `preview` alone with the shell name. This also works during manual control. A preview includes the command, directory when available, status and output tail. Omit `command` and `timeout` for this read.

```js
const { shells } = await tools.zero__herdr__tools__list({ recent: true });
const build = shells.find(row => row.shell === "build");
const id = build?.recentRuns?.[0]?.id;
if (id) return await tools.zero__herdr__tools__run({ shell: "build", preview: id });
```

To continue a long job automatically, opt in when submitting it using `run({shell, command, timeout: 10, wake: true})`. When the call times out, `watching: true` confirms scheduling. A Pi Durable background task checks the original pending result for up to 24 hours. On completion or interruption it sends a single plugin message with the run ID and status to the originating conversation. It can start an agent turn. The message omits shell text and output. Collection or replacement before detection ends the watch. Check the ID with `list` before collecting. The default is off.

`run` sources a private script in the existing shell, so directory changes, variables, and functions persist. Output is captured in a private temporary directory. `run` keeps up to 64,000 UTF-16 code units without splitting a surrogate pair. It removes ANSI formatting and preserves the visible text of terminal hyperlinks. `skipped` counts omitted UTF-16 units for the full result and omitted bytes for a preview. Use `send` for interactive programs. A timeout stops waiting but leaves the job running; omit `command` to wait again. A reported status of 130 is treated as an interrupt and retains its exit code. On Linux, if Bash returns to the prompt after Ctrl+C without reporting a status, collecting the job can return `interrupted: true` with `exitCode: null`, including with ble.sh. `exit N` terminates the pane's shell, so the pane disappears and `run` reports `exited: true`. Herdr alphanumeric IDs such as `wA:p1` are accepted; agent names resolve only when unique, otherwise use a pane ID from `tree`.

## Security

A named local shell keeps its latest eight `run` previews in a private temporary directory. Each record contains the command, launch directory, originating conversation key, timestamps, status and the last 12,000 bytes of combined output. Treat both commands and their output as sensitive. Closing the shell from this plugin removes its local records. Closing it outside Pi can leave files until temporary storage is cleaned. `PI_HERDR_HISTORY=0` disables saving completed previews and hides previously saved ones without deleting them.

Project layout preferences store the local folder, terminal IDs and display names in Pi. They retain up to 16 layouts for each of 64 folders. If the main pane has closed, restore is unavailable. If only the monitor has closed, restore opens the main pane alone. The plugin excludes automatic shell titles from saved layouts. Activity notices show only shell names and status. A link to an expired preview cannot recover its contents.

Manual control is a cooperative safeguard for this plugin’s agent tools. It uses a private file keyed by the configured Herdr target and stable terminal ID. It cannot revoke input already submitted, prevent direct CLI access or stop other Herdr clients. An unreadable control record blocks agent input.

HTTP routes require a signed-in Pi owner; agent access is controlled by tool switches. `tree`, `peek`, `focus`, `prompt`, and `wait` can reach other sessions' panes, and shells run with the Herdr user's OS privileges. Enable these only for trusted agents. Text sent through the CLI may appear in process arguments. See [SECURITY.md](SECURITY.md).

## Development

```sh
npm run check       # TypeScript, Biome, pi-roam plugin check
npm test            # server, shell, identity, and tool tests
npm run test:page   # Chromium component tests
```

For acceptance on a running installation, use the [live checks](CONTRIBUTING.md#live-shell-checks) in the repository.

Repository fixture tests use an isolated plugin copy, a temporary Pi Roam server, and a fake Herdr CLI; they never touch a running Herdr session. Shell tests use real Bash and `script` from util-linux for the Linux PTY case. Page tests need Chrome or Chromium, optionally named by `CHROMIUM_BIN`.

See [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), and [CHANGELOG.md](CHANGELOG.md). [MIT](LICENSE) © lunemoe.
