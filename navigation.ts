import type { RouteShape } from "@earendil-works/pi-roam/v1/web";
import type { HerdrPane, HerdrSnapshot, TerminalLink } from "./types.ts";

// A terminal ID survives a move to another workspace. Only current pane IDs go to Herdr.
export const paneKey = (pane: HerdrPane) => pane.terminal_id || pane.pane_id;
// Keep plain terminal routes valid for existing cards. The optional second segment selects a single job.
const terminalKey = /^[a-zA-Z0-9_:-]{1,128}$/;
const jobKey = /^run-[a-zA-Z0-9]{1,64}$/;
export function runRoute(terminal: string, runId: string) {
	return jobKey.test(runId) ? `${terminal}/${runId}` : terminal;
}
export function parseRunRoute(value?: string) {
	const [terminal, runId] = value?.split("/") ?? [];
	return { terminal, runId };
}
export const paneRoute: RouteShape<string | undefined> = {
	parse: ([key, runId, ...extra]) => {
		if (extra.length || (key !== undefined && !terminalKey.test(key)) || (runId !== undefined && !jobKey.test(runId)))
			return undefined;
		return { value: key && runId ? runRoute(key, runId) : key, inner: [] };
	},
	format: (value) => (value ? value.split("/") : []),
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
/** Only Herdr's live agent name identifies an agent. A pane title or a display label can name anything. */
export function linkIdentity(snapshot: HerdrSnapshot, pane: HerdrPane) {
	const row = snapshot.agents?.find(
		(a) => a.pane_id === pane.pane_id && (!a.terminal_id || a.terminal_id === pane.terminal_id),
	);
	const agent = row?.agent || pane.agent;
	return { ...(agent ? { agent } : {}), ...(row?.name ? { name: row.name } : {}) };
}
export function linkedPane(snapshot: HerdrSnapshot, link: TerminalLink) {
	const pane = snapshot.panes?.find((p) => p.terminal_id && p.terminal_id === link.terminal);
	if (!pane) return;
	const current = linkIdentity(snapshot, pane);
	return current.agent === link.agent && current.name === link.name ? pane : undefined;
}
export function linkedPanes(snapshot: HerdrSnapshot, session: string, conversation?: string) {
	return (snapshot.links ?? []).flatMap((link) => {
		if (link.session !== session || link.conversation !== conversation) return [];
		const pane = linkedPane(snapshot, link);
		return pane ? [pane] : [];
	});
}
export function selectPane(snapshot: HerdrSnapshot, session: string, selected?: string, conversation?: string) {
	const panes = snapshot.panes ?? [];
	if (selected) return panes.find((p) => paneKey(p) === selected);
	const focused = panes.find((p) => p.pane_id === snapshot.focused_pane_id) ?? panes.find((p) => p.focused);
	return (
		(focused && belongs(focused, session) ? focused : undefined) ??
		panes.find((p) => belongs(p, session)) ??
		linkedPanes(snapshot, session, conversation)[0] ??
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
