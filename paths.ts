// The plugin's routes on the server, and the page's addresses of them.

import { herdrPlugin } from "./plugin.ts";

/** `GET`: the Herdr session snapshot (workspaces, tabs, panes, agents), read-only. */
export const STATE_PATH = herdrPlugin.route("state");

/** `GET ?pane=<pane id>&lines=<n>&source=visible|recent`: a pane's screen text, read-only. */
export const PANE_PATH = herdrPlugin.route("pane");

/** `POST { pane, text?, keys? }`: type literal text and/or press keys in a Herdr pane (input from the page). */
export const INPUT_PATH = herdrPlugin.route("input");

/** `POST { workspace }` or `{ agent }`: focus that workspace or agent in Herdr. */
export const FOCUS_PATH = herdrPlugin.route("focus");
