# Herdr

[![CI](https://github.com/lunemoe/pi-roam-herdr/actions/workflows/ci.yml/badge.svg)](https://github.com/lunemoe/pi-roam-herdr/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

`zero.herdr` brings Herdr into Pi Roam: view and drive terminal panes beside the conversation, and give agents persistent, named shells. Herdr keeps ownership of processes, terminal sizes, and workspace layout.

在 Pi Roam 中直接查看和控制 Herdr 终端，并为当前会话的 Agent 提供持久、可命名的 Shell。网页操作仅限 Pi 所有者。

<img src="docs/right.png" width="364" alt="Herdr panel beside a Pi conversation"> <img src="docs/quote.png" width="364" alt="Review output before adding it to the Pi draft">

## Install

Requires Node.js 26.15.1+, Pi Roam 1.12.x, and a running Herdr server with the 0.9.5 CLI. Linux and Bash are the primary test environment.

```sh
gh repo clone lunemoe/pi-roam-herdr
cd pi-roam-herdr
npm ci --ignore-scripts
pi-roam plugin install "$PWD"
pi-roam apply
```

After updating a checkout, run `npm ci --ignore-scripts && pi-roam apply`. When published to npm, install with `pi-roam plugin install npm:zero-herdr`.

| Optional environment variable | Effect |
| --- | --- |
| `PI_HERDR_BIN` | Explicit CLI path. Falls back to `HERDR_BIN_PATH`, common install locations, then `PATH`. |
| `PI_HERDR_SESSION` | Named local Herdr session; the default Herdr context is used when unset. |
| `PI_HERDR_MACHINE` | Saved Herdr SSH machine, taking precedence over the session setting. Remote `open` needs an absolute directory on that machine; use `send` and `capture` remotely. |

## Use

Open Herdr from the composer button, the **Open Herdr** command, or the session **+** menu. A blocked agent shows a count on the composer button; clicking it prefers this session’s waiting shell, then other waiting panes. Without one, the panel opens to this session’s shell or Herdr’s focused pane.

- **Switch.** Click the title to search workspaces, tabs, panes, agents, and paths. The amber count jumps to the next waiting agent and marks this session’s own shells. **Needs input**, **This session**, and pinned filters are in the pane list and narrow switcher.
- **Create and focus.** **+** creates a workspace, tab, split, or **New session shell**. Session shells are shared with this session’s agent tools. The **More actions** menu pins, renames, moves, resizes, closes panes, and explicitly focuses a workspace, tab, or agent in Herdr.
- **Type directly.** Click or tap the screen and type, including IME input. Shift+Tab leaves the screen. **Keys** toggles extra touch keys. Multiline paste opens a review sheet and is inserted literally without an added Enter.
- **Read, copy, and quote.** **Find in output** searches the screen; **History** reads up to 500 recent lines. Its toolbar shows line and match counts, **Quote filtered** (or **Quote**), and **Clear history filter**. Scroll up to pause updates; **Jump to latest** resumes. **Quote in Pi** previews selected or recent output before adding it to the matching conversation draft. **Copy output** copies plain text.
- **Files and preferences.** Local folders and `path:line` references open in Pi Files when available. Theme, text size, wrapping, and per-session pins are saved in Pi Preferences and the panel’s **Appearance** menu. **Back to chat** returns to the conversation without closing Herdr.

![Wide Herdr layout with navigator and terminal](docs/desktop.png)

The **Live** view uses `herdr terminal session observe` over an owner-authenticated WebSocket with single-use, pane-specific URLs and renders ANSI frames with xterm.js. **Snapshot** falls back to polling `pane read`. The observer requests 240 columns by 160 rows, which can clip wider screens. When frozen or when a sheet is open, direct input pauses. Mouse reporting and graphics belong to the Herdr client. Page input, split creation, management, and agent-tool writes share a per-pane lock and check the stable terminal ID against a fresh snapshot.

## Agent tools

The 12 tools are individually switchable under **Herdr tools**. Shell names are resolved through Herdr pane metadata on every call, so they keep working after a pane moves.

| Tools | Scope |
| --- | --- |
| `open`, `list`, `close` | Create a workspace without changing focus, list this session’s shells, or stop a shell and its processes. |
| `run` | Run a script in a local shell; return combined output, exit code, and timeout state. |
| `send`, `read`, `capture` | Send keys or text, consume output since the previous read, or inspect a screen with scrollback. A session shares its read cursor. |
| `tree`, `peek`, `focus` | Inspect the configured Herdr session or change focus. |
| `prompt`, `wait` | Prompt a recognized agent or wait for its state. |

```js
const run = tools.zero__herdr__tools__run;
const result = await run({ shell: "build", command: "npm test", timeout: 30 });
return result.timedOut ? await run({ shell: "build", timeout: 120 }) : result;
```

`run` sources a private script in the existing shell, so directory changes, variables, and functions persist. Output is captured in a private temporary directory and returned as up to 64,000 UTF-16 code units without ANSI control sequences. Use `send` for interactive programs. A timeout stops waiting but leaves the job running; omit `command` to wait again. `exit N` inside a script terminates the pane’s shell, so the pane disappears and `run` reports `exited: true`. Herdr alphanumeric IDs such as `wA:p1` are accepted. Agent names resolve only when unique; otherwise use a pane ID from `tree`.

## Security

The HTTP routes require a signed-in Pi owner; agent access is controlled by tool switches. `tree`, `peek`, `focus`, `prompt`, and `wait` can reach other sessions’ panes in the configured Herdr server, and shell commands run with the Herdr user’s OS privileges. Enable these only for trusted agents. Text sent through the CLI may be visible in process arguments. See [SECURITY.md](SECURITY.md) for reporting and the trust boundary.

## Development

```sh
npm run check       # TypeScript, Biome, pi-roam plugin check
npm test            # server, shell, identity, and tool tests
npm run test:page   # Chromium component tests
```

Tests use an isolated plugin copy, a temporary Pi Roam server, and a fake Herdr CLI; they never touch a running Herdr session. Shell tests also use real Bash and `script` from util-linux for the Linux PTY case. Page tests need Chrome or Chromium, optionally named by `CHROMIUM_BIN`. See [CONTRIBUTING.md](CONTRIBUTING.md), [CHANGELOG.md](CHANGELOG.md), and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Screenshots use simulated terminal output in the Chromium test harness.
