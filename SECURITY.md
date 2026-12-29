# Security

## Supported versions

Security fixes are made on the latest released version.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private vulnerability reporting for this repository if available, or contact the maintainer through GitHub.

Include the affected version, a description of the impact, and minimal steps to reproduce. Do not include real credentials, tokens, or private terminal output.

## Trust boundary

`pi-roam-herdr` is a local terminal control plugin. It can read output, send input, start and stop processes, and control panes with the permissions of the Pi Roam and Herdr user. The owner-only page can inspect and control the configured TUI target. Pi tool switches apply separately. Scope checks are a plugin safeguard. An agent with arbitrary command execution as the same OS user can still invoke other programs or access local files. Use separate accounts or machines to isolate untrusted code.

By default, agents share tagged shells in their Pi session. External terminals require a conversation link for `tree`, `peek` and `wait`. An owner may separately authorize `prompt` for a named agent with a verified foreground process. Screen contents and scrollback can reveal secrets. The plugin rechecks the terminal ID, agent kind, name and foreground PID before prompting and before reading through a prompt-enabled link. A separate read-only terminal link continues to match by terminal, agent kind and name. PIDs can be reused, and external clients can still race a check. Unlinking revokes future access through that grant and leaves the process and already submitted work alone. `PI_HERDR_SCOPE=all` restores the wider reach of the five collaboration tools, including focus and prompts, across unrelated sessions. Set the same scope on the server and workers.

Up to 256 links per Herdr target are stored in a private temporary directory. Each contains session, conversation, terminal and agent identifiers, grant time and, for prompt access, a PID. Expired grants are ignored after 24 hours and may stay on disk until the next update. Handled reminders use a separate personal Pi preference with up to 256 terminal, run and time keys.

`PI_HERDR_CORE_BIN` enables an optional CLI observer for the owner. Only use a trusted executable. Addresses can include machine names. Screen contents, command lines and raw events stay out of the Core view. Core 0.1.23 on Linux can auto-start even on a status query. Before launching the CLI, the observer checks an explicit `HC_SOCKET` or the Linux socket under `XDG_RUNTIME_DIR/herdr-core` for the selected `HC_SESSION` when no custom runtime is set. Missing sockets skip the CLI. An unknown socket location, a stale socket, or a shutdown during a call can still let the CLI wake Core. Leave observation disabled when this would be unacceptable.

## Command output and temporary state

Local `run` uses a private temporary directory per shell. During execution the script and redirected output live on disk. The shell keeps up to eight previews with command text, the launch directory, a conversation key, timestamps, status and the last 12,000 bytes of output per run. Treat commands and output as sensitive. An agent with `run` access in the same Pi session can read a retained preview or collect a pending result by exact ID, including from another conversation. `list` returns job metadata without the command or output.

Set `PI_HERDR_HISTORY=0` for the server and workers to stop archiving completed runs and hide existing history. This leaves existing files in place and still allows live previews of pending jobs. Closing a named shell through the plugin removes its local history. External closure or a crash can leave temporary files. This setting cannot remove results already recorded in Pi conversations.

A pending quote stays in page memory until discarded, inserted or unmounted. Review terminal text for credentials and check the selected conversation before adding it to a draft. Personal layouts store the local folder, terminal IDs and display names in Pi preferences.

## Manual control

A 15-minute hold blocks new `run`, `send`, `prompt` and `close` operations through this plugin's agent tools. Already submitted input, running processes, read access, collection of existing jobs and other Herdr clients remain active. The owner can renew or release a hold. An unreadable control record prevents agent writes.

Server and worker processes need the same private temporary storage and Herdr target for coordination. SQLite locks serialize shell creation per session, collection per shell and writes per terminal across plugin processes. Native prompt waits release the write lock after launch. The lock database stores no command text or output. Control records are separate and keyed by stable terminal ID.

## Interrupts and task summaries

The owner can request Ctrl+C for a running local job in the primary pane. The server checks the stable terminal ID and pending run ID under a lock shared with agent input. The request sends a terminal key. A program can ignore or defer it, and another Herdr client can still change the foreground process. Verify the resulting status before retrying a command.

The all-sessions overview uses the owner-only snapshot. Selecting a command loads its retained preview, which can include sensitive output from another Pi session. Always review which conversation will receive any quoted output.

Desktop notifications require browser permission and may show a shell name, elapsed time, status and exit code on a lock screen. Leave them off for sensitive shell names. When enabled, the browser keeps a bounded list of recently notified run IDs and times for duplicate suppression.

`wake: true` on a new command authorizes a background Pi Durable task to resume the originating conversation after the command ends. A wake can incur model usage and continues under that conversation's permissions. It carries a generated job ID and status only. Treat any output you later retrieve as untrusted, including text in diagnostic drafts.
