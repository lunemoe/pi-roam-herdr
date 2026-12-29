# Herdr

**A Pi Roam terminal plugin for coding agents.** Open a live [Herdr](https://herdr.dev) terminal beside your [Pi Roam](https://github.com/earendil-works/pi/tree/main/apps/roam) conversation. Start a build, work on something else and pick up the result in the same shell.

[简体中文](https://github.com/lunemoe/pi-roam-herdr/blob/main/README.zh-CN.md) · [User guide](https://github.com/lunemoe/pi-roam-herdr/blob/main/docs/guide.md) · [Releases](https://github.com/lunemoe/pi-roam-herdr/releases) · [npm](https://www.npmjs.com/package/pi-roam-herdr)

- **Keep builds running.** Named shells preserve the working directory and environment across commands. A tool timeout leaves the job running. You can ask Pi to wake up when it finishes.
- **Take the keyboard.** Watch two panes side by side, pause agent input for 15 minutes and type directly into the same terminal.
- **Debug together.** Find a failed job across Pi sessions. Review its command, exit code and logs before adding them to a chat draft.

## Install

Requires Node.js 26.15.1+, Pi Roam 1.12.x and a running Herdr 0.9.5 server.

```sh
pi-roam plugin install npm:pi-roam-herdr
pi-roam apply
```

Agent wake-ups and cross-session jobs require v0.8.0 or later. [Install from source](https://github.com/lunemoe/pi-roam-herdr/blob/main/docs/guide.md#install-from-source) if npm still lists an earlier version.

## Try a persistent shell

Choose **Open Herdr** in Pi Roam. Send this request to your agent.

> Open a Herdr shell named `build` in this project. Run `pwd` there, then reuse `build` for `git status --short`.

Select **build** and expand the command history to see both results. Only a signed-in Pi owner can use the panel. Give [terminal access](https://github.com/lunemoe/pi-roam-herdr/blob/main/SECURITY.md) to trusted agents only.

![Herdr terminal in Pi Roam showing build results and a test runner waiting for input](https://raw.githubusercontent.com/lunemoe/pi-roam-herdr/main/docs/pi-roam-herdr-terminal.png)

*Example workspace with sample output.*

[Agent tools](https://github.com/lunemoe/pi-roam-herdr/blob/main/docs/guide.md#agent-tools) · [Contributing](https://github.com/lunemoe/pi-roam-herdr/blob/main/CONTRIBUTING.md) · [MIT license](https://github.com/lunemoe/pi-roam-herdr/blob/main/LICENSE)
