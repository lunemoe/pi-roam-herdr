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
