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
