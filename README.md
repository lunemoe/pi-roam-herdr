# Herdr

`zero.herdr` adds an interactive Herdr panel to Pi Roam sessions and gives agents persistent, named shells. The panel and the Herdr client share the same running terminals. Herdr owns the processes, terminal sizes and workspace layout.

在 Pi Roam 对话输入框下方点终端图标，Herdr 首次默认在右侧打开。用 **＋ → 新建会话 Shell** 创建一个你和当前会话的 Agent 都能按名字使用的终端。点琥珀色计数跳到等待输入的 Agent，再点返回箭头回到原窗格。选中报错后点 **引用选中内容**，确认后才会插入对话草稿。网页操作仅限 Pi 所有者。

在底部输入 `/`，用 ↑ ↓ 选中后按 Enter，或按 Tab 选择第一项。`/find` 查找输出，`/quote` 引用到对话，`/next` 跳到等待输入的 Agent。在 Pi 窗格中选 `/model` 等命令只会补全草稿。点 **直接向终端输入 /** 可调用终端应用自己的补全菜单。

<img src="docs/right.png" width="364" alt="Right-side Herdr panel with a quick switch to a waiting agent"> <img src="docs/quote.png" width="364" alt="Review terminal output before inserting it into the Pi conversation draft">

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

Press the Herdr icon in the conversation composer, run **Open Herdr** in the command palette, or select **Herdr** in the session’s **+** menu. The first split opens to the right of the conversation. Pi Roam honors existing tabs and saved layouts. A shell tool’s transcript link opens that terminal directly. On first open, the panel prefers a shell belonging to the current Pi session, then Herdr’s focused pane. A closed selection leaves input disconnected until you choose a different pane.

- **Switch panes.** Click the title to search by workspace, tab, pane ID, name, agent, or working directory. Use the arrow keys and Enter to pick a result. The amber count in the header jumps to the next agent waiting for input. **Needs input** filters the list. On narrow panels the strip under the title offers pinned, recent and related panes, with a return arrow after a switch. **This session** shows panes tagged by the session’s shell tools.
- **Create and focus.** The **+** in Herdr creates a workspace, tab, or split. **New session shell** creates a named shell shared with this Pi session’s agents, using the same metadata as the `open` tool. A local session folder is offered when available. A plain workspace, tab or split stays independent of the agent tools. Choosing or creating a pane here leaves Herdr’s focus alone. The **More actions** menu can explicitly focus a workspace, tab, or agent in Herdr.
- **Organize.** Use **More actions** to pin a pane, rename the pane, tab or workspace, move a pane into another tab, or adjust a split. **Close pane** stops processes after confirmation. These layout changes require Herdr to report a stable terminal ID. Renaming a pane changes its display label and preserves its agent shell name.
- **Quote in Pi.** Select output or click the chat bubble for the last 24 displayed lines. Check and edit the preview before adding it to the matching conversation draft. The preview keeps at most the last 12,000 characters. You decide when to send. The action appears with a single matching Pi composer mounted in this area.
- **Inspect files.** For local Herdr with access to This device, click the folder in the status row or use the file icon when output includes paths such as `src/main.ts:14:9`. Pi Files can reveal the line when its link provider is available on that machine. The fallback opens the file. Remote Herdr targets skip local file links.
- **Type directly.** Click or tap the screen. Arrow keys, Esc, Tab, Enter and Ctrl combinations go to the pane. Shift+Tab leaves it. Select output to copy it. The keyboard button toggles extra keys.
- **Compose and review.** The bottom field keeps a separate draft per terminal while the panel stays mounted. Shift+Enter adds a line. Enter or the send button submits. Uncheck **Add Enter** to switch from **Send** to **Insert**. A multiline paste on the screen opens in the draft for review. Embedded newlines are still sent as part of the text.
- **Read output.** Scroll up to pause updates, then choose **Jump to latest**. **History** and **Find in output** read up to 500 recent lines. Use **More actions** to copy plain text. **Appearance** controls wrapping, font size and light or dark colors. The default follows Pi. View settings and per-session pins are kept in this browser tab’s session storage. Terminal drafts stay in memory.
- **Recover.** If delivery fails, inspect the pane before resuming. The plugin drops unsent keystrokes, including a queued Enter. Other clients can still change the command line.

### Slash commands

Type `/` at the start of the draft or press **/ Actions**. Search by name or translated description. Click an item, use Tab for the first match, or press ↑ ↓ then Enter. Escape dismisses suggestions. Pressing Enter with no suggestion selected sends the text as written, including absolute paths and custom slash commands.

- **Herdr actions** include `/find`, `/switch`, `/quote`, `/next`, `/back`, `/folder`, `/history`, `/keys` and `/create` when available. Open **/ Actions** with a draft already in progress to use an action without losing the draft.
- **Pi CLI** suggestions appear in panes identified as `pi`. Picking `/model`, `/thinking`, `/session` or another suggestion fills the draft for review. Press **Send** when ready.
- **Type / directly in the terminal** sends a single `/` and focuses the terminal. The program receives no Enter. Use this for the running agent’s own extensions and completions. Typing directly on the screen always goes to the underlying program.

<img src="docs/slash.png" width="364" alt="Filtered commands and panel actions"> <img src="docs/pi-cli.png" width="364" alt="Pi CLI draft completions in the Chinese interface">

With the pane active, search the command palette for **Herdr** to switch panes, find output, create or split, jump to a waiting agent, or review a quote. Commands appear when their targets are available.

![Wide layout with a workspace navigator and a session shell](docs/desktop.png)

The **Live** view uses `herdr terminal session observe` over an authenticated WebSocket. Each connection uses a single-use, pane-specific URL issued by Pi Roam. The browser applies full and incremental ANSI frames using xterm.js and renders text and styles. **Snapshot** indicates a fallback to polling `pane read`. The observer requests a 240-column view with up to 160 rows. This can clip wider screens. The observer leaves PTY size and control with Herdr. Explicit split adjustments use Herdr’s layout commands. Use the Herdr client for mouse reporting and graphics.

<img src="docs/compact.png" width="320" alt="Compact terminal with extra keys"> <img src="docs/switcher.png" width="320" alt="Compact searchable pane switcher">

Screenshots show the plugin in a Chromium component test with simulated Herdr output and a test conversation host.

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
