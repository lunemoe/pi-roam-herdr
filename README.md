# Herdr

`zero.herdr` adds an interactive Herdr panel to Pi Roam sessions and gives agents persistent, named shells. The panel and the Herdr client share the same running terminals. Herdr owns the processes, terminal sizes and workspace layout.

在 Pi Roam 会话侧栏打开 **Herdr**，选择窗格后，点击终端区域即可直接输入。中文输入法和手机键盘可使用下方的单行输入框。取消勾选 **Enter after text** 可以只发送文字，检查后再按 **Enter**。网页操作需要 Pi 所有者权限。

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

Select a pane in **Herdr**. **Focus in Herdr** changes the workspace in the Herdr client. Selecting a pane in the panel leaves the client focus alone.

- Click the screen to type. Arrow keys, Esc, Tab, Enter and Ctrl combinations go to the pane. Shift+Tab leaves the screen. Selecting text allows Ctrl+C to copy it.
- Compose a line below the screen for IME input. **Send** and Enter submit it. Clear **Enter after text** to send just the text. The draft stays in place if delivery fails.
- The screen shows recent plain text and refreshes after input and while visible. The panel does not emulate terminal colors, mouse reporting or resizing. Use the Herdr client for those features.
- If delivery fails, check the pane before resuming. The plugin drops unsent keystrokes, including queued Enter. Someone typing in another client can still change the command line.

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
