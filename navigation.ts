import type { RouteShape } from "@earendil-works/pi-roam/v1/web";
import type { HerdrPane, HerdrSnapshot } from "./herdr-cli.ts";

// A terminal ID survives a move to another workspace. Only current pane IDs go to Herdr.
export const paneKey = (pane: HerdrPane) => pane.terminal_id || pane.pane_id;
export const paneRoute: RouteShape<string | undefined> = {
	parse: ([key, ...extra]) =>
		extra.length || (key !== undefined && !/^[a-zA-Z0-9_:-]{1,128}$/.test(key))
			? undefined
			: { value: key, inner: [] },
	format: (key) => (key ? [key] : []),
};
export const paneName = (pane: HerdrPane) =>
	pane.label ||
	pane.tokens?.pi_roam_shell ||
	pane.title ||
	pane.terminal_title_stripped ||
	pane.terminal_title ||
	pane.display_agent ||
	pane.agent ||
	pane.pane_id;
export const locationOf = (pane: HerdrPane) => pane.foreground_cwd || pane.cwd || "";
export const belongs = (pane: HerdrPane, session: string) => pane.tokens?.pi_roam_session === session;
export function selectPane(snapshot: HerdrSnapshot, session: string, selected?: string) {
	const panes = snapshot.panes ?? [];
	if (selected) return panes.find((p) => paneKey(p) === selected);
	const focused = panes.find((p) => p.pane_id === snapshot.focused_pane_id) ?? panes.find((p) => p.focused);
	return (
		(focused && belongs(focused, session) ? focused : undefined) ??
		panes.find((p) => belongs(p, session)) ??
		focused ??
		panes[0]
	);
}
export type Scope = "all" | "mine" | "attention";
export function groupsOf(snapshot: HerdrSnapshot, session: string, scope: Scope, query: string) {
	const words = query.trim().toLowerCase().split(/\s+/);
	const tabs = new Map(snapshot.tabs?.map((tab) => [tab.tab_id, tab]));
	return (snapshot.workspaces ?? [])
		.map((workspace) => {
			const groups = new Map<string, HerdrPane[]>();
			for (const tab of tabs.values()) if (tab.workspace_id === workspace.workspace_id) groups.set(tab.tab_id, []);
			for (const pane of snapshot.panes ?? []) {
				if (pane.workspace_id !== workspace.workspace_id) continue;
				if (scope === "mine" && !belongs(pane, session)) continue;
				if (scope === "attention" && pane.agent_status !== "blocked") continue;
				const haystack = [
					workspace.label,
					workspace.workspace_id,
					tabs.get(pane.tab_id)?.label,
					pane.tab_id,
					pane.pane_id,
					paneName(pane),
					pane.agent,
					pane.agent_status,
					locationOf(pane),
				]
					.join(" ")
					.toLowerCase();
				if (!words.every((word) => haystack.includes(word))) continue;
				const group = groups.get(pane.tab_id) ?? [];
				group.push(pane);
				groups.set(pane.tab_id, group);
			}
			const rows = Array.from(groups, ([id, panes]) => ({ id, tab: tabs.get(id), panes })).filter(
				(group) => group.panes.length,
			);
			return { workspace, rows };
		})
		.filter((group) => group.rows.length);
}
