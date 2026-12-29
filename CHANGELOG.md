## [Unreleased]

### Changed

- Skip Core CLI calls when the selected socket is known to be missing. Even a status request can start Core on Linux.
- Check the foreground process before reading replies through a prompt grant. A replacement agent using the same name cannot inherit that grant.

- Restrict collaboration tools to session shells and owner-approved conversation links by default. `PI_HERDR_SCOPE=all` restores previous broad access.
- Collect pending commands by exact run ID. Refuse stale requests and prevent new commands from silently replacing uncollected results.
- Coordinate owner input, takeover and agent writes across processes. Verify machine identity before resolving project-relative paths.

### Added

- Link existing terminals for 24 hours with optional prompt permission. Open a named shell in a new tab of an existing workspace.
- Revisit project attention items from the Coding sidebar, prepare reviewed recheck drafts and compare earlier exit codes.
- Observe Herdr Core metadata through an opt-in `hc` observer. TUI execution stays on the existing backend.

## [0.8.0]

### Added

- Configure long-task alerts, opt into desktop notifications and request a one-time agent wake after a tool timeout.
- Switch between current-session and all-session jobs and check input control on each shell.
- Fit live observers to the panel while keeping the real terminal grid visible. Use touch Ctrl and Alt modifiers and a compact landscape toolbar.
- Confirm an interrupt for a specific running command. Distinguish jobs waiting to start, running, ready for collection, interrupted and unverified. Reopen a pending job across worker reloads.
- Review a failure report with the command, directory, exit status and retained logs before adding it to a draft.
- Maximize a terminal, restore it to the sidebar and inspect connection health from the panel.
- Search retained history using regular expressions, step through matches and inspect surrounding lines.
- Check a running installation with the disposable two-shell regression script in the repository.

### Changed

- Share simultaneous read-only snapshots and reuse character counts for repeated waits on large output.
- Show **Herdr** in Pi Roam across commands, tabs, tool cards, settings and quote previews. The plugin ID and npm package remain `pi-roam-herdr`.

### Fixed

- Recover an interrupted `run` on Linux when Bash returns to a ble.sh prompt without writing its exit status.
- Keep visible terminal hyperlink labels in command output and previews. Avoid splitting surrogate pairs at the 64,000-unit output limit.
- Avoid repeating old output when `read` switches back to a larger scrollback window containing the previous screen.

## [0.7.0]

### Added

- Start a shell in the current project folder, open an existing shell by name, and jump between session jobs or watch one in a read-only monitor.
- Search local command history by command, retained output, directory or exact exit code. Filter failures separately.
- Inspect recent job summaries with `list({ recent: true })` and read a command preview using `run({ shell, preview: runId })` without collecting a pending result.
- Collect quotes from multiple panes in one editable review and select a main conversation or subagent draft.
- Reconnect both live streams, swap panes, return to the previous pane or open a failed job from the command palette.
- Open the exact command from a tool step or a session activity notice. Jump back to its originating conversation, open file references, or review a failure report for the selected conversation draft.
- Take manual control of a terminal for 15 minutes, renew it, or hand it back while existing jobs continue.
- Group panes by local project folder and restore saved primary and monitor combinations from personal preferences.
- Share a visibility-aware status request across the composer and Herdr views.
- Monitor a second live pane from Pi, swap the active input target, and filter agents by type with status counts in the switcher.
- Inspect recent local `run` calls above the terminal, including live output and exit status. Review and edit a quote before inserting it into the selected conversation draft.
- Return a stable `runId` across timeout and collection. Show a separate `lastRun` summary in `list` without exposing commands or output.
- Keep eight recent command previews per shell in private temporary storage, with up to 12,000 bytes of output each. Set `PI_HERDR_HISTORY=0` to disable retention of completed previews.

### Changed

- Align the plugin ID and display name with the npm package `pi-roam-herdr`. Keep existing tool identifiers and personal preference keys.
- Refresh expanded history periodically only while a job is active. Shared status polling caches bounded metadata and skips reading active output.
- Pause live observers on hidden pages and back off on failure. Keep the previous view read-only during transient snapshot errors.
- Use **Quote in session** for terminal output and command history. Both actions preview the text before adding it to the selected conversation draft.

### Fixed

- Coordinate same-session shell creation across the page server and workers to prevent duplicate names.
- Verify stable terminal identity before reading a screen or attaching a live observer when the terminal ID is known.
- Close stale switchers on tool-card navigation and keep session job buttons accessible in narrow layouts.
- Time out stalled status and screen reads after 20 seconds so polling can retry. Cancel obsolete live connection requests when switching panes or reconnecting.
- Initialize a private cursor directory on the first `read` even when a shell has only used `send`.
- Track a running shell by its stable terminal identity across pane moves. Preserve exit code 130 and mark the run interrupted.
- Clean up local run data when a named shell is closed from the panel.

## [0.6.0]

### Added

- Make the Herdr pane easier to read and control at every size:
  - Add a history toolbar with the line count, active match count, **Quote filtered** (or **Quote** for the visible history) and **Clear history filter**. Quoting from history uses the filtered lines and keeps the reviewed draft path.
  - Mark selection and filtered-history quotes with line counts, and show a paused/frozen ring while history or scrolled output is being read.
  - Add own-session versus other-pane attention context: the composer badge prefers this session's blocked shells and names the own-shell count; the pane header badge counts own waiting agents and **Needs input** groups them.
  - Give menu triggers real popup/expanded semantics, return focus to the title after picking a pane, keep focus on the trigger for other closes, and announce the loading state with a subtle progress bar.
  - Show the connection state as live, paused, history, snapshot or offline with matching dot and label colour, and keep errors actionable with an error icon, retry or resume.
  - Raise small-text legibility (12px hints, 11px metadata floor), enlarge coarse-pointer touch targets, and keep labels visible under 390px without hiding **Quote in Pi**.
  - Respect `prefers-reduced-motion` for transitions, drawer/popover reveals and the loading bar.

### Changed

- `useHerdrPresence` now returns `ownBlocked` and `otherBlocked` alongside `blocked` and `ready`, and retries the shared poll while signed out.
- The panel's own waiting-agent jump prefers this session's blocked shell when several agents need input, and its title exposes the own-shell count.
- The composer attention badge shows the own-shell count in its tooltip and opens the first own blocked pane before other panes.
- The history quote action is labelled **Quote** when no filter is active, and **Quote filtered** only while a find term is active.
- The Pi hand-off quote action stays visible at narrow widths by hiding the pane code chip instead of its label.

### Fixed

- Avoid a duplicate header error when the pane list fails to load and no pane is selected.
- Restore focus to the invoking button when closing popovers with Escape, and keep the title as the focus target after choosing a pane.
- Keep the sync chip accurate for paused, history, snapshot and offline states instead of colouring every non-offline state as live.

## [0.5.2]

### Added

- Show live agent names (`name` or `display_agent`) in `tree` text and structured rows, and in the Herdr pane's quick-switch labels.
- Give `peek`, `prompt`, `wait` and `focus` a `subject` so tool cards still link to the target pane after a script settles, including from nested calls.

### Fixed

- Resolve agent names only against live agent names (with a unique pane-label fallback); an ambiguous name now fails before calling Herdr instead of picking the first pane. `peek`, `prompt`, `wait` and `focus` always call the pane-ID route after resolution.
- Validate that a `focus({ workspace })` target exists in the fresh snapshot before focusing.
- Keep the composer attention poll retrying after a delayed sign-in instead of stopping permanently.
- Keep clipboard-copy failure as a dismissible notice rather than pausing terminal input, and handle invalid/null `POST input` bodies with HTTP 400 instead of a server error.
- Clear the terminal's `keys` hint wording and keep the status-row actions labelled for assistive technology.

## [0.5.1]

### Fixed

- Accept Herdr's alphanumeric workspace IDs (`wA`, `wZ`, …) in pane, tab and workspace validation, so `run`, `send`, `peek` and `focus` keep working after Herdr passes `w9`.
- Recover from an abandoned pending run left by a reloaded worker: a pending marker with no `started` file and older than five seconds is cleared instead of blocking the shell forever. Shell bookkeeping is keyed by the stable terminal ID and reused without recreating orphan directories.
- Stop reporting a quick normal exit as `interrupted: true`: check the status file before probing the prompt, allow an 80 ms settle, and report `exited: true` when the pane disappeared during a run. `exit N` in `run` is documented as terminating the pane's shell.
- Avoid recreating or leaving private state directories on `read` and `close` when no run has started.

### Changed

- Remove the second bottom composer from the Herdr pane. The terminal screen is now the single input surface: click or tap it and type directly, including IME and mobile corrections. The status row provides **Keys**, **Copy output**, **History** and refresh actions without spending vertical space on an input box. Multiline paste still opens a review sheet and is sent literally when confirmed, never as a terminal command wrapper.
- Add a direct-input hint under the terminal and hide it automatically on short panes. Keep the screen's live output, scrollback, history and frozen view readable in the released space.
- Make the composer attention badge jump to the first blocked pane when clicked.
- Add a **Back to chat** action in the Herdr header when the session area shows another tab, using Pi Roam's public `useSessionTabs`.
- Serialize page input, split creation, management and agent-tool input with one per-pane lock. Agent tools pass the stable terminal ID they resolved to `send`/`run`; management and page writes share the same lock.
- Extract browser-safe snapshot types (`types.ts`), identity checks (`identity.ts`) and pane locking (`pane-lock.ts`) from CLI code so page components do not import Node modules.
- Fix preference and pane-action cleanup after the slash-menu revert; remove stale `copy` and `drafts` state from the panel.

## [0.4.0]

### Added

- Store Herdr appearance (theme, text size, wrapping) and per-session pinned panes as Pi Roam personal preferences. Register one native Herdr row in Pi's Preferences with theme, size and wrapping controls. Pins keep the stable terminal ID and their display name.
- Show the number of blocked Herdr agents on the Pi composer button while it is mounted. The shared attention poll pauses in hidden documents and clears when no consumer remains.
- Render all twelve Herdr tools as transcript cards. `peek`, `prompt`, `wait`, `focus` and `tree` now show readable lines and results; `prompt`, `wait` and `focus` appear as standalone rows with a stable-terminal link to the target pane when known.
- Resolve an agent name through a fresh Herdr snapshot before `peek`, `prompt`, `wait` or `focus`, then address the pane ID. Cards keep only the terminal ID, pane ID and agent name.

### Changed

- Require the stable terminal ID on page input and split creation. The server checks a fresh snapshot before sending any text, key or split command, and refuses a stale or replaced terminal. A pane without a stable ID cannot accept page input until selected again.
- Warn specifically when closing a named session shell: the shell stops and disappears from the agent tools' live list.
- Retire the browser-session `/` action menu. The composer is again a direct terminal draft with a draft toggle and send button; typing `/` and running Pi commands inside the terminal pass through unchanged.

## [0.3.0]

### Added

- Open Herdr from the Pi composer, show the selected shell in the tab title, and add five contextual commands.
- Preview selected or recent output and insert edited text into the current conversation draft.
- Open local folders and file references in Pi Files and use the session folder when creating shells.
- Create agent-accessible named session shells from the panel. Pin panes, jump to a waiting agent and return to the previous pane.
- Rename workspaces, tabs and panes, move panes between tabs, resize splits, and confirm pane closure. Each management request checks the selected terminal against a fresh Herdr snapshot.

### Changed

- Open beside the conversation by default. Existing Pi Roam layouts remain in place.
- Adapt the navigator and terminal to narrow sidebars, touch keyboards, and light and dark Pi themes. Keep display preferences in browser session storage.

## [0.2.0]

### Added

- Stream Herdr observer frames to an owner-only terminal view. Render cursor movement, colors, and partial redraws. Fall back to ANSI snapshots when the observer is unavailable.
- Open Herdr from Pi Roam’s command palette or jump from a shell tool call to its terminal. Keep the selection in the session route across reloads and pane moves.
- Search workspaces, tabs, agents, and paths in a sidebar or a compact switcher. Filter by session or by agents waiting for input.
- Create workspaces, tabs, and splits without changing the Herdr client’s focus. Focus a tab, workspace, or agent explicitly from the menu.
- Search and copy output, change the font size, wrap lines, and pause scrolling to read earlier output.
- Keep drafts per terminal, review multiline pastes, and support mobile keyboard corrections and committed IME input.
- Add Simplified Chinese translations and expand English and German translations.

### Fixed

- Keep typing on the selected terminal when focus changes elsewhere. Stop accepting input when its pane disappears.
- Stop the observer when the view closes, owner access is removed, or the browser sign-in is revoked.

## [0.1.0]

### Added

- Added an owner-only Herdr side panel with keyboard input, a line composer, shortcut buttons and workspace focus.
- Added session-owned shell tools and Herdr workspace and agent controls.
- Added ordered input, private script execution, timeout collection, and tests for the HTTP routes, browser and Bash PTY.
