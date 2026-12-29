# Herdr

`zero.herdr` adds an interactive Herdr panel to Pi Roam sessions and gives agents persistent, named shells. The panel and the Herdr client share the same running terminals. Herdr owns the processes, terminal sizes and workspace layout.

在 Pi Roam 的命令面板中搜索 **打开 Herdr**，也可以从 Agent 的 shell 工具卡片跳到对应终端。打开后优先显示当前会话的 shell。点终端直接输入，或在下方编辑，按 Shift+Enter 换行。点击输入框旁的 ↵ 可以切换发送时是否追加回车。手机上点顶部名称切换窗格。网页操作需要 Pi 所有者权限。

![Herdr in Pi Roam with the session shell selected and an agent waiting for input](docs/desktop.png)

## Install

Use Node.js 26.15.1 or later, Pi Roam 1.12.x, and a running Herdr server with the 0.9.5 CLI. The plugin uses the Herdr installation available to the Pi Roam server and its workers. Linux and Bash are the primary test environment.

```sh
gh repo clone lunemoe/pi-roam-herdr
cd pi-roam-herdr
npm ci --ignore-scripts
pi-roam plugin install "$PWD"
pi-roam apply
```

For a checkout already registered as a local plugin source, run `npm ci --ignore-scripts` and `pi-roam apply` after updating it.

| Optional environment setting | Effect |
| --- | --- |
| `PI_HERDR_BIN` | Explicit CLI path. Falls back to `HERDR_BIN_PATH` when unset, then common install locations and `PATH`. |
| `PI_HERDR_SESSION` | Named local Herdr session. The CLI uses its default context when unset. |
| `PI_HERDR_MACHINE` | Saved Herdr SSH machine. Takes precedence over the session setting. Remote `open` requires an absolute directory on that machine. Use `send` and `capture` for remote commands. |

## Work in a pane

Use **Open Herdr** in the command palette or select **Herdr** in the session’s **+** menu. A shell tool’s transcript link opens that terminal directly. On first open, the panel prefers a shell belonging to the current Pi session, then Herdr’s focused pane. A closed selection leaves input disconnected until you choose a different pane.

- **Switch panes.** Click the title to search by workspace, tab, pane ID, name, agent, or working directory. Use the arrow keys and Enter to pick a result. The orange count filters agents waiting for input. **This session** shows panes tagged by the session’s shell tools.
- **Create and focus.** The **+** in Herdr creates a workspace, tab, or split. These are ordinary Herdr panes. Use the agent’s `open` tool for a named shell. Choosing or creating a pane here leaves Herdr’s focus alone. The **More actions** menu can explicitly focus a workspace, tab, or agent in Herdr.
- **Type directly.** Click or tap the screen. Arrow keys, Esc, Tab, Enter and Ctrl combinations go to the pane. Shift+Tab leaves it. Select output to copy it. The keyboard button toggles extra keys.
- **Compose and review.** The bottom field keeps a separate draft per terminal while the panel stays mounted. Shift+Enter adds a line. Enter or the send button submits. Toggle ↵ off to omit the extra Enter. A multiline paste on the screen opens in the draft for review. Embedded newlines are still sent as part of the text.
- **Read output.** Scroll up to pause updates, then choose **Jump to latest**. **History** and **Find in output** read up to 500 recent lines. Use **More actions** to copy plain text, wrap lines, or change the font size.
- **Recover.** If delivery fails, inspect the pane before resuming. The plugin drops unsent keystrokes, including a queued Enter. Other clients can still change the command line.

The **Live** view uses `herdr terminal session observe` over an authenticated WebSocket. Each connection uses a single-use, pane-specific URL issued by Pi Roam. The browser applies full and incremental ANSI frames using xterm.js and renders text and styles. **Snapshot** indicates a fallback to polling `pane read`. The observer requests a 240-column view with up to 160 rows. This can clip wider screens. The plugin leaves PTY size and control with Herdr. Use the Herdr client for mouse reporting and graphics.

<img src="docs/compact.png" width="320" alt="Compact terminal with extra keys"> <img src="docs/switcher.png" width="320" alt="Compact searchable pane switcher">

Screenshots use simulated terminal data from the Chromium test harness.

## Agent tools

The 12 tools are individually configurable under **Herdr tools**. Shell names belong to a Pi Roam session. The plugin resolves them through Herdr pane metadata on every call, including after a pane moves.

| Tools | Scope |
| --- | --- |
| `open`, `list`, `close` | Create a workspace without changing focus, list this session's shells, or terminate a shell and its processes. |
| `run` | Run a script in a local shell and return combined output, exit code and timeout information. |
| `send`, `read`, `capture` | Send keys and text, consume output since the previous read, or inspect a screen with scrollback. Agents of one session share the read cursor. |
| `tree`, `peek`, `focus` | Inspect the configured Herdr session or change focus. |
| `prompt`, `wait` | Submit a prompt to a recognized agent or wait for its state. |

Example in Pi Roam code mode, with a shell named `build` already open.

```js
const run = tools.zero__herdr__tools__run;
const result = await run({ shell: "build", command: "npm test", timeout: 30 });
return result.timedOut ? await run({ shell: "build", timeout: 120 }) : result;
```

`run` sources a private script in the existing shell. Directory changes, variables and functions persist. It captures stdout and stderr in a private temporary directory and returns the last 64,000 UTF-16 code units with ANSI control sequences stripped. Use `send` for interactive programs. Commands such as `exit` or `exec` can terminate or replace the shell before it reports completion.

A timeout stops waiting. It leaves the job running and retains its temporary files. Omit `command` to wait again without resubmitting. Collect the result before starting another command, which discards a completed pending result. `close` removes the shell's bookkeeping. After an interrupt, Linux can detect Bash returning its standard streams to the PTY. If completion remains uncertain, inspect the pane before using `send` or opening a fresh shell.

## Access and testing

The HTTP routes require a signed-in Pi owner. Agent access is managed separately through tool switches. `tree`, `peek`, `focus`, `prompt` and `wait` can reach other sessions' work in the selected Herdr server. Enable these only for trusted agents. A shell runs with the Herdr user's OS privileges. Text sent through the CLI may be visible in process arguments.

```sh
npm run check
npm test
npm run test:page
```

Tests use an isolated copy of the plugin, a temporary Pi Roam server and a fake Herdr CLI. Shell tests also run real Bash, with `script` from util-linux for the Linux PTY test. Page tests require Chrome or Chromium, optionally set via `CHROMIUM_BIN`.
