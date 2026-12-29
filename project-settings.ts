// Per-person project layouts: named groups of terminal ids saved under an absolute local project folder.
// Pure declarations and helpers; no React or server imports. Only terminal ids and display names are stored.

import { obj, str, unsafe } from "@earendil-works/pi-roam/v1";
import { locationOf } from "./navigation.ts";
import { herdrPlugin } from "./plugin.ts";
import type { HerdrPane } from "./types.ts";

/** One saved pane: Herdr's stable terminal id and the display name it was saved with. */
export type ProjectPane = { terminal: string; name: string };
/** One saved layout: its panes in order, the first being the primary and the second the split monitor. */
export type ProjectLayout = ProjectPane[];
/** Saved layouts by normalized absolute local project folder. */
export type ProjectLayoutsValue = Record<string, ProjectLayout[]>;

export const PROJECT_LIMITS = { folders: 64, layouts: 16, panes: 2 } as const;

const PaneSchema = obj({ terminal: str({ min: 1, max: 128 }), name: str({ max: 256 }) });
/** Bounded folder map, typed as its static shape (pi-schema's builder typings hide arr's bounds on map values). */
const LayoutsSchema = unsafe<ProjectLayoutsValue>({
	type: "object",
	additionalProperties: {
		type: "array",
		maxItems: PROJECT_LIMITS.layouts,
		items: { type: "array", maxItems: PROJECT_LIMITS.panes, items: PaneSchema },
	},
	maxProperties: PROJECT_LIMITS.folders,
});

/** The person's saved project layouts. Pi stores them, so they follow the account across tabs and devices. */
export const ProjectLayouts = herdrPlugin.preference<ProjectLayoutsValue>("project-layouts", {
	version: 1,
	schema: LayoutsSchema,
	default: {},
});

const ABSOLUTE_LOCAL = /^(?:[A-Za-z]:[\\/]|\/(?!\/))/;

/** The normalized absolute local path, or `undefined` for relative, URL-like or network paths. */
export function localFolder(folder: string): string | undefined {
	if (typeof folder !== "string" || !folder || folder.length > 512 || folder.includes("\0")) return undefined;
	if (!ABSOLUTE_LOCAL.test(folder)) return undefined;
	let path = folder.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
	if (/^[A-Za-z]:/.test(path)) path = path[0].toUpperCase() + path.slice(1);
	if (path.length > 1 && !/^[A-Za-z]:\/$/.test(path)) path = path.replace(/\/+$/, "");
	return path || undefined;
}

/** Whether `pane`'s current location lies in `folder` (or below it), on whole path segment boundaries. */
export function inProject(pane: HerdrPane, folder: string): boolean {
	const root = localFolder(folder);
	const where = localFolder(locationOf(pane));
	if (!root || !where) return false;
	if (where === root) return true;
	const prefix = root.endsWith("/") ? root : `${root}/`;
	return where.startsWith(prefix);
}

function readPane(entry: unknown): ProjectPane | undefined {
	if (!entry || typeof entry !== "object") return undefined;
	const { terminal, name } = entry as Record<string, unknown>;
	if (typeof terminal !== "string" || terminal.length === 0 || terminal.length > 128) return undefined;
	if (typeof name !== "string" || name.length > 256) return undefined;
	return { terminal, name };
}

function readLayout(entry: unknown): ProjectLayout | undefined {
	if (!Array.isArray(entry)) return undefined;
	const seen = new Set<string>();
	const panes: ProjectPane[] = [];
	for (const item of entry) {
		const pane = readPane(item);
		if (!pane || seen.has(pane.terminal)) continue;
		seen.add(pane.terminal);
		panes.push(pane);
		if (panes.length === PROJECT_LIMITS.panes) break;
	}
	return panes.length ? panes : undefined;
}

/** The valid saved layouts for `folder`, bounded. */
export function readLayouts(value: unknown, folder: string): ProjectLayout[] {
	const root = localFolder(folder);
	if (!root || !value || typeof value !== "object" || Array.isArray(value)) return [];
	return readLayoutList((value as Record<string, unknown>)[root]);
}

function readLayoutList(value: unknown): ProjectLayout[] {
	if (!Array.isArray(value)) return [];
	const layouts: ProjectLayout[] = [];
	for (const entry of value) {
		const layout = readLayout(entry);
		if (layout) layouts.push(layout);
		if (layouts.length === PROJECT_LIMITS.layouts) break;
	}
	return layouts;
}

/** A whole valid map, dropping malformed folders and entries, bounded to the folder limit. */
function readMap(value: unknown): ProjectLayoutsValue {
	const map: ProjectLayoutsValue = {};
	if (!value || typeof value !== "object" || Array.isArray(value)) return map;
	for (const [key, list] of Object.entries(value as Record<string, unknown>)) {
		const root = localFolder(key);
		if (!root || root in map) continue;
		const layouts = readLayoutList(list);
		if (layouts.length) map[root] = layouts;
	}
	return map;
}

const sameLayout = (a: ProjectLayout, b: ProjectLayout) =>
	a.length === b.length && a.every((pane, index) => pane.terminal === b[index]?.terminal);

/** The saved panes for the current selection: primary first, then the split monitor, same folder only. */
export function layoutOf(folder: string, selected?: HerdrPane, monitor?: HerdrPane): ProjectLayout | undefined {
	if (!selected) return undefined;
	const panes: ProjectPane[] = [];
	const seen = new Set<string>();
	// Every requested pane must be a live project pane with a stable terminal id: no partial combinations.
	for (const pane of [selected, monitor]) {
		if (!pane) continue;
		const terminal = pane.terminal_id;
		if (!inProject(pane, folder)) return undefined;
		if (typeof terminal !== "string" || terminal.length === 0 || terminal.length > 128) return undefined;
		if (seen.has(terminal)) continue;
		seen.add(terminal);
		// Shell-generated titles may contain the command being run. Keep only intentional labels and identifiers.
		const name = pane.label || pane.tokens?.pi_roam_shell || pane.display_agent || pane.agent || pane.pane_id;
		panes.push({ terminal, name: name.slice(0, 256) });
	}
	return panes.length && panes.length <= PROJECT_LIMITS.panes ? panes : undefined;
}

/** The next map with `layout` saved for `folder` (newest first, replacing an identical one, bounded). */
export function withLayout(value: unknown, folder: string, layout: ProjectLayout): ProjectLayoutsValue {
	const root = localFolder(folder);
	const valid = readLayout(layout);
	if (!root || !valid) return readMap(value);
	const map = readMap(value);
	const existing = map[root] ?? [];
	const next = [valid, ...existing.filter((entry) => !sameLayout(entry, valid))].slice(0, PROJECT_LIMITS.layouts);
	// Re-insert the folder last (newest); then drop only the oldest folders over the limit.
	const ordered: ProjectLayoutsValue = {};
	for (const [key, list] of Object.entries(map)) if (key !== root) ordered[key] = list;
	ordered[root] = next;
	for (const key of Object.keys(ordered)) {
		if (Object.keys(ordered).length <= PROJECT_LIMITS.folders) break;
		delete ordered[key];
	}
	return ordered;
}

/** The next map without the layout at `index` in `folder`; an empty folder is removed. */
export function withoutLayout(value: unknown, folder: string, index: number): ProjectLayoutsValue {
	const root = localFolder(folder);
	const map = readMap(value);
	if (!root) return map;
	const existing = map[root];
	if (!existing || index < 0 || index >= existing.length || !Number.isInteger(index)) return map;
	const next = existing.filter((_, at) => at !== index);
	if (next.length) map[root] = next;
	else delete map[root];
	return map;
}

/** Live panes for a saved layout: matched by exact terminal id only, never by name, pane id or a guess. */
export function resolveLayout(
	layout: ProjectLayout,
	panes: readonly HerdrPane[],
): { primary?: HerdrPane; secondary?: HerdrPane; closed: number } {
	const resolved = layout.map((saved) =>
		panes.find(
			(pane) =>
				typeof pane.terminal_id === "string" && pane.terminal_id.length > 0 && pane.terminal_id === saved.terminal,
		),
	);
	return {
		primary: resolved[0],
		secondary: resolved[1],
		closed: resolved.filter((pane) => !pane).length,
	};
}
