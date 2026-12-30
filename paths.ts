// The plugin's routes on the server, and the page's addresses of them.

import { herdrPlugin } from "./plugin.ts";

/** `GET`: the Herdr session snapshot (workspaces, tabs, panes, agents), read-only. */
export const STATE_PATH = herdrPlugin.route("state");

/** Owner-only POST: start the default local Herdr background server when confirmed not running. */
export const SERVER_PATH = herdrPlugin.route("server");

/** Owner-only GET/POST: the local Herdr automatic start setting. */
export const AUTOSTART_PATH = herdrPlugin.route("autostart");

/** Owner-only GET/POST: explicit Pi machine to saved, enabled Herdr SSH profile mappings. */
export const REMOTE_PATH = herdrPlugin.route("remote");
/** Owner-only POST issues a single-use URL for TUI snapshot refresh signals. */
export const EVENTS_PATH = herdrPlugin.route("events");
/** Owner-only association of a live terminal with a specific conversation. */
export const LINK_PATH = herdrPlugin.route("link");

/** Owner-only task history, assignment and review for one Pi conversation. */
export const DELIVERY_PATH = herdrPlugin.route("delivery");

/** `GET ?pane=<pane id>&lines=<n>&source=visible|recent&format=text|ansi`: a pane's screen text, read-only. */
export const PANE_PATH = herdrPlugin.route("pane");

/** `POST { pane, text?, keys? }`: type literal text and/or press keys in a Herdr pane (input from the page). */
export const INPUT_PATH = herdrPlugin.route("input");

/** `POST { kind, ... }`: create a session shell, workspace, tab or split pane in Herdr without focusing it. */
export const CREATE_PATH = herdrPlugin.route("create");

/** `POST { workspace }`, `{ agent }` or `{ tab }`: focus that workspace, agent or tab in Herdr. */
export const FOCUS_PATH = herdrPlugin.route("focus");

/** `POST { action, pane, terminal, ... }`: rename a pane, workspace or tab, or move, resize or close a pane. */
export const MANAGE_PATH = herdrPlugin.route("manage");

/** `POST { pane, cols, rows }`: an owner-only, single-use URL for a pane's read-only live frames socket. */
export const ATTACH_PATH = herdrPlugin.route("attach");

/**
 * The live frames socket's path for `pane`: the URL token is issued for this exact path only (the size travels in the
 * query beside the token). `encodeURIComponent`, as the request path Chord matches is percent-encoded.
 */
export function attachPath(pane: string): string {
	return `${ATTACH_PATH}/${encodeURIComponent(pane)}`;
}

/** POST { pane, terminal, runId } requests Ctrl+C for the matching local job. */
export const INTERRUPT_PATH = herdrPlugin.route("interrupt");

/** Owner-only POST for one finished, uncollected run in the displayed session shell. */
export const DISCARD_PATH = herdrPlugin.route("discard");

/** Owner-only local command history, bound to a pane and its stable terminal. */
export const RUNS_PATH = herdrPlugin.route("runs");

/** Owner-only failure evidence and linked rechecks for one conversation. */
export const RECHECK_PATH = herdrPlugin.route("recheck");

/** POST { pane, terminal, action: "take" | "release" }. */
export const CONTROL_PATH = herdrPlugin.route("control");

/** Owner-only GET lists managed dev services; POST starts, stops, restarts, attaches or closes previews and forgets. */
export const SERVICES_PATH = herdrPlugin.route("services");

/** Owner-only GET returns the tail of one managed dev service's private log. */
export const SERVICE_LOG_PATH = herdrPlugin.route("services-log");
