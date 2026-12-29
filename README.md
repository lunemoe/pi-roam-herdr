# Herdr

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Interactive Herdr panes and persistent, named shells for Pi Roam.**

View and drive Herdr terminals beside the conversation, hand reviewed output to Pi as a draft, and give agents shells they can reuse by name. Herdr keeps ownership of processes, terminal sizes, and workspace layout.

在 Pi Roam 中直接查看和控制 Herdr 终端，并为当前会话的 Agent 提供持久、可命名的 Shell。网页操作仅限 Pi 所有者。

<img src="docs/desktop.png" alt="Herdr panel beside a Pi Roam conversation">

<img src="docs/right.png" width="364" alt="Herdr panel in a narrow dark sidebar"> <img src="docs/quote.png" width="364" alt="Review terminal output before adding it to the Pi conversation draft">

## Install

Requires Node.js 26.15.1+, Pi Roam 1.12.x, and a running Herdr server with the 0.9.5 CLI. Linux and Bash are the primary test environment.

```sh
# From npm (once released)
pi-roam plugin install npm:pi-roam-herdr
pi-roam apply

# Or from a checkout
git clone https://github.com/lunemoe/pi-roam-herdr
cd pi-roam-herdr
npm ci --ignore-scripts
pi-roam plugin install "$PWD"
pi-roam apply
```

After updating a checkout, run `npm ci --ignore-scripts && pi-roam apply`. The plugin id is `zero.herdr`; the npm package is `pi-roam-herdr`.

| Optional environment variable | Effect |
| --- | --- |
| `PI_HERDR_BIN` | Explicit CLI path. Falls back to `HERDR_BIN_PATH`, common install locations, then `PATH`. |
| `PI_HERDR_SESSION` | Named local Herdr session; uses the default Herdr context when unset. |
| `PI_HERDR_MACHINE` | Saved Herdr SSH machine, taking precedence over the session. Remote `open` needs an absolute directory on that machine; use `send` and `capture` remotely. |

## Use

Open Herdr from the composer button, the **Open Herdr** command, or the session **+** menu. A blocked agent shows a count on the composer button; clicking it prefers this session's waiting shell, then other waiting panes. Without one, the panel opens to this session's shell or Herdr's focused pane.

- **Switch.** Click the title to search panes, agents, and paths. The amber count jumps to the next waiting agent and marks this session's own shells. **Needs input**, **This session**, and pinned filters are in the pane list and narrow switcher.
- **Create and organize.** **+** creates a workspace, tab, split, or **New session shell** shared with this session's agent tools. **More actions** pins, renames, moves, resizes, closes panes, and focuses a workspace, tab, or agent in Herdr.
- **Type directly.** Click or tap the screen and type, including IME input. Shift+Tab leaves the screen; **Keys** toggles extra touch keys. Multiline paste opens a review sheet and inserts literally without an added Enter.
- **Read, copy, and quote.** **Find in output** searches the screen; **History** reads up to 500 recent lines. Its toolbar shows line and match counts, **Quote filtered** (or **Quote**), and **Clear history filter**. Scroll up to pause; **Jump to latest** resumes. **Quote in Pi** previews selected or recent output before adding it to the matching draft. **Copy output** copies plain text.
- **Files and preferences.** Local folders and `path:line` references open in Pi Files when available. Theme, size, wrapping, and pins live in Pi Preferences and the panel's **Appearance** menu. **Back to chat** returns to the conversation without closing Herdr.

**Live** streams `herdr terminal session observe` over an owner-authenticated WebSocket with single-use pane URLs and renders ANSI frames with xterm.js. **Snapshot** falls back to polling `pane read`. The observer requests 240 columns by 160 rows, which can clip wider screens. When frozen or when a sheet is open, direct input pauses; mouse reporting and graphics belong to the Herdr client. Writes share a per-pane lock and check the stable terminal ID against a fresh snapshot, so a closed or replaced pane stops accepting input.

<img src="docs/compact.png" width="260" alt="Touch terminal with keys in the status row"> <img src="docs/switcher.png" width="260" alt="Compact searchable pane switcher"> <img src="docs/short.png" width="260" alt="Short panel keeps output readable">

<img src="docs/history.png" width="364" alt="History toolbar with a find filter and Quote filtered action"> <img src="docs/close-shell.png" width="364" alt="Closing a named session shell explains what agents will lose">

Screenshots use simulated terminal output in the Chromium test harness, not a live Herdr session.

## Agent tools

The 12 tools are individually switchable under **Herdr tools**. Shell names belong to a Pi Roam session and resolve through Herdr pane metadata on every call, so they survive pane moves.

| Tools | Scope |
| --- | --- |
| `open`, `list`, `close` | Create a workspace without changing focus, list this session's shells, or stop a shell and its processes. |
| `run` | Run a script in a local shell; return combined output, exit code, and timeout state. |
| `send`, `read`, `capture` | Send keys or text, consume output since the previous read, or inspect a screen with scrollback. A session shares its read cursor. |
| `tree`, `peek`, `focus` | Inspect the configured Herdr session or change focus. |
| `prompt`, `wait` | Prompt a recognized agent or wait for its state. |

```js
const run = tools.zero__herdr__tools__run;
const result = await run({ shell: "build", command: "npm test", timeout: 30 });
return result.timedOut ? await run({ shell: "build", timeout: 120 }) : result;
```

`run` sources a private script in the existing shell, so directory changes, variables, and functions persist. Output is captured in a private temporary directory and returned as up to 64,000 UTF-16 code units without ANSI control sequences. Use `send` for interactive programs. A timeout stops waiting but leaves the job running; omit `command` to wait again. `exit N` terminates the pane's shell, so the pane disappears and `run` reports `exited: true`. Herdr alphanumeric IDs such as `wA:p1` are accepted; agent names resolve only when unique, otherwise use a pane ID from `tree`.

## Security

HTTP routes require a signed-in Pi owner; agent access is controlled by tool switches. `tree`, `peek`, `focus`, `prompt`, and `wait` can reach other sessions' panes, and shells run with the Herdr user's OS privileges. Enable these only for trusted agents. Text sent through the CLI may appear in process arguments. See [SECURITY.md](SECURITY.md).

## Development

```sh
npm run check       # TypeScript, Biome, pi-roam plugin check
npm test            # server, shell, identity, and tool tests
npm run test:page   # Chromium component tests
```

Tests use an isolated plugin copy, a temporary Pi Roam server, and a fake Herdr CLI; they never touch a running Herdr session. Shell tests use real Bash and `script` from util-linux for the Linux PTY case. Page tests need Chrome or Chromium, optionally named by `CHROMIUM_BIN`.

See [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), and [CHANGELOG.md](CHANGELOG.md). [MIT](LICENSE) © lunemoe.
