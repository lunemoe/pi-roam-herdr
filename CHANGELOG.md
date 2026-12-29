## [0.4.0]

### Added

- Type `/` or open the action menu in the terminal composer. Filter Herdr actions and Pi CLI suggestions, choose with Tab or arrow keys, and pass a literal slash to the terminal for its own completions.
- Keep Pi CLI completions in the draft until explicitly sent. Preserve plain Enter for unselected input and pass direct terminal keystrokes through unchanged.

### Changed

- Give multiline drafts a full-width editor and a separate toolbar with explicit **Add Enter**, **Send** and **Insert** controls. Collapse them into one row when the keyboard leaves little vertical space.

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
