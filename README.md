# Herdr

**`pi-roam-herdr` brings [Herdr](https://herdr.dev) terminals into [Pi Roam](https://github.com/earendil-works/pi/tree/main/apps/roam) through its native plugin APIs.** Click an agent’s tool card to open the exact command in Herdr, follow a failing line into Pi Files, then bring the relevant logs back to the conversation.

[简体中文](https://github.com/lunemoe/pi-roam-herdr/blob/main/README.zh-CN.md) · [User guide](https://github.com/lunemoe/pi-roam-herdr/blob/main/docs/guide.md) · [Releases](https://github.com/lunemoe/pi-roam-herdr/releases) · [npm](https://www.npmjs.com/package/pi-roam-herdr)

## How Herdr fits into Pi Roam

- **Sessions and projects.** Open Herdr from the composer or command palette. Its panel lives beside the conversation. New shells default to the agent’s working directory and keep their state across commands.
- **Agent tools and permissions.** Pi Roam exposes 12 individually switchable Herdr tools. Take manual control to pause agent input while a command keeps running.
- **Background tasks.** See job status below the composer and inspect jobs across sessions. With `wake: true`, Pi Durable can wake the originating agent when a timed-out command finishes.

## Install

Requires Node.js 26.15.1+, Pi Roam 1.12.x and a running Herdr 0.9.5 server.

```sh
pi-roam plugin install npm:pi-roam-herdr
pi-roam apply
```

[Install from source](https://github.com/lunemoe/pi-roam-herdr/blob/main/docs/guide.md#install-from-source) · [Review terminal permissions](https://github.com/lunemoe/pi-roam-herdr/blob/main/SECURITY.md)

## Diagnose a failed build in chat

Open the failed command’s tool card. Choose **Ask Pi to diagnose** to review the command, working directory, exit code and logs. Edit the report and add it to the main conversation or a subagent’s draft. You decide when to send it.

![Herdr terminal in Pi Roam showing build results and a test runner waiting for input](https://raw.githubusercontent.com/lunemoe/pi-roam-herdr/main/docs/pi-roam-herdr-terminal.png)

*Example workspace with sample output.*

[Agent tools](https://github.com/lunemoe/pi-roam-herdr/blob/main/docs/guide.md#agent-tools) · [Contributing](https://github.com/lunemoe/pi-roam-herdr/blob/main/CONTRIBUTING.md) · [MIT license](https://github.com/lunemoe/pi-roam-herdr/blob/main/LICENSE)
