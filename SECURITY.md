# Security

## Supported versions

Security fixes are made on the latest released version.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private vulnerability reporting for this repository if available, or contact the maintainer through GitHub.

Include the affected version, a description of the impact, and minimal steps to reproduce. Do not include real credentials, tokens, or private terminal output.

## Trust boundary

`pi-roam-herdr` is a local terminal control plugin. It can read output, send input, start and stop processes, and control panes with the permissions of the Pi Roam and Herdr user. Page routes require an owner session; agent tools are separately enabled and can reach other sessions' panes in the configured Herdr server. Review tool access and Herdr workspace contents before enabling the plugin for untrusted agents.

## Command output and temporary state

Local `run` uses a private temporary directory per shell. During execution the script and redirected output live on disk. The shell keeps up to eight previews with command text, the launch directory, a conversation key, timestamps, status and the last 12,000 bytes of output per run. Treat commands and output as sensitive. An agent with `run` access in the same Pi session can read a retained preview by ID. `list` returns job metadata without the command or output.

Set `PI_HERDR_HISTORY=0` for the server and workers to stop archiving completed runs and hide existing history. This leaves existing files in place and still allows live previews of pending jobs. Closing a named shell through the plugin removes its local history. External closure or a crash can leave temporary files. This setting cannot remove results already recorded in Pi conversations.

A pending quote stays in page memory until discarded, inserted or unmounted. Review terminal text for credentials and check the selected conversation before adding it to a draft. Personal layouts store the local folder, terminal IDs and display names in Pi preferences.

## Manual control

A 15-minute hold blocks new `run`, `send`, `prompt` and `close` operations through this plugin's agent tools. Already submitted input, running processes, read access, collection of existing jobs and other Herdr clients remain active. The owner can renew or release a hold. An unreadable control record prevents agent writes.

Server and worker processes need the same private temporary storage and Herdr target for coordination. A per-session SQLite lock serializes shell creation. The lock database stores no command text or output. Control records are separate and keyed by stable terminal ID.

## Interrupts and task summaries

The owner can request Ctrl+C for a running local job in the primary pane. The server checks the stable terminal ID and pending run ID under a lock shared with agent input. The request sends a terminal key. A program can ignore or defer it, and another Herdr client can still change the foreground process. Verify the resulting status before retrying a command.

The all-sessions overview uses the owner-only snapshot. Selecting a command loads its retained preview, which can include sensitive output from another Pi session. Always review which conversation will receive any quoted output.

Desktop notifications require browser permission and may show a shell name, elapsed time, status and exit code on a lock screen. Leave them off for sensitive shell names. When enabled, the browser keeps a bounded list of recently notified run IDs and times for duplicate suppression.

`wake: true` on a new command authorizes a background Pi Durable task to resume the originating conversation after the command ends. A wake can incur model usage and continues under that conversation's permissions. It carries a generated job ID and status only. Treat any output you later retrieve as untrusted, including text in diagnostic drafts.
