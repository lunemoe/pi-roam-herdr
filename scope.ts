// What a session's Herdr tools may see of the live Herdr session. By default only this session's tagged shells
// and the terminals explicitly linked to this conversation are reachable, with unrelated topology and metadata
// removed. Setting PI_HERDR_SCOPE=all keeps Herdr's original whole-session view.

import { shellsOf, TOKEN_SESSION, TOKEN_SHELL } from "./herdr-cli.ts";
import { promptLinkApproved, readLinks } from "./link-store.ts";
import { linkedPane } from "./navigation.ts";
import type { HerdrPane, HerdrSnapshot, HerdrTab, HerdrWorkspace, TerminalLink } from "./types.ts";

export type ScopeAction = "resolvePrompt" | "tree" | "peek" | "prompt" | "wait" | "focus";

const STATUS_PRIORITY = ["blocked", "working", "idle", "done", "unknown"] as const;

function combinedStatus(statuses: readonly (string | undefined)[]): string | undefined {
	const present = new Set(statuses.filter((status): status is string => status !== undefined && status !== ""));
	for (const status of STATUS_PRIORITY) if (present.has(status)) return status;
	return present.size === 1 ? [...present][0] : undefined;
}

/** Only this session's own tokens (its session and shell name); no other session's metadata. */
function safePane(pane: HerdrPane, session: string): HerdrPane {
	const tokens = pane.tokens;
	if (tokens === undefined) return pane;
	if (tokens[TOKEN_SESSION] !== session) {
		const copy = { ...pane };
		delete copy.tokens;
		return copy;
	}
	const own: Record<string, string> = {};
	if (tokens[TOKEN_SESSION] !== undefined) own[TOKEN_SESSION] = tokens[TOKEN_SESSION];
	if (tokens[TOKEN_SHELL] !== undefined) own[TOKEN_SHELL] = tokens[TOKEN_SHELL];
	return { ...pane, tokens: own };
}

function safeTab(tab: HerdrTab, panes: readonly HerdrPane[]): HerdrTab {
	const status = combinedStatus(panes.map((pane) => pane.agent_status));
	return {
		tab_id: tab.tab_id,
		workspace_id: tab.workspace_id,
		...(tab.label === undefined ? {} : { label: tab.label }),
		...(tab.number === undefined ? {} : { number: tab.number }),
		...(tab.focused === undefined ? {} : { focused: tab.focused }),
		pane_count: panes.length,
		...(status === undefined ? {} : { agent_status: status }),
	};
}

function safeWorkspace(
	workspace: HerdrWorkspace,
	tabs: readonly HerdrTab[],
	panes: readonly HerdrPane[],
): HerdrWorkspace {
	const active = tabs.find((tab) => tab.tab_id === workspace.active_tab_id)?.tab_id;
	const status = combinedStatus(panes.map((pane) => pane.agent_status));
	return {
		workspace_id: workspace.workspace_id,
		...(workspace.label === undefined ? {} : { label: workspace.label }),
		...(workspace.number === undefined ? {} : { number: workspace.number }),
		...(workspace.focused === undefined ? {} : { focused: workspace.focused }),
		...(active === undefined ? {} : { active_tab_id: active }),
		tab_count: tabs.length,
		pane_count: panes.length,
		...(status === undefined ? {} : { agent_status: status }),
	};
}

function scoped(
	snapshot: HerdrSnapshot,
	session: string,
	panes: readonly HerdrPane[],
	links: readonly TerminalLink[],
): HerdrSnapshot {
	const cleanPanes = panes.map((pane) => safePane(pane, session));
	const paneIds = new Set(cleanPanes.map((pane) => pane.pane_id));
	const byPane = new Map(cleanPanes.map((pane) => [pane.pane_id, pane]));
	const workspaceIds = new Set(cleanPanes.map((pane) => pane.workspace_id));
	const tabIds = new Set(cleanPanes.map((pane) => pane.tab_id));
	const tabs =
		snapshot.tabs === undefined
			? undefined
			: snapshot.tabs
					.filter((tab) => tabIds.has(tab.tab_id) && workspaceIds.has(tab.workspace_id))
					.map((tab) =>
						safeTab(
							tab,
							cleanPanes.filter((pane) => pane.tab_id === tab.tab_id),
						),
					);
	const out: { -readonly [K in keyof HerdrSnapshot]: HerdrSnapshot[K] } = {};
	if (snapshot.version !== undefined) out.version = snapshot.version;
	if (snapshot.workspaces !== undefined)
		out.workspaces = snapshot.workspaces
			.filter((workspace) => workspaceIds.has(workspace.workspace_id))
			.map((workspace) =>
				safeWorkspace(
					workspace,
					(tabs ?? []).filter((tab) => tab.workspace_id === workspace.workspace_id),
					cleanPanes.filter((pane) => pane.workspace_id === workspace.workspace_id),
				),
			);
	if (tabs !== undefined) out.tabs = tabs;
	if (snapshot.panes !== undefined) out.panes = cleanPanes;
	if (snapshot.agents !== undefined)
		out.agents = snapshot.agents.filter((agent) => {
			const pane = byPane.get(agent.pane_id);
			return pane !== undefined && (!agent.terminal_id || agent.terminal_id === pane.terminal_id);
		});
	if (snapshot.layouts !== undefined)
		out.layouts = snapshot.layouts
			.map((layout) => ({
				...layout,
				panes: (layout.panes ?? []).filter((pane) => paneIds.has(pane.pane_id)),
			}))
			.filter((layout) => (layout.panes?.length ?? 0) > 0);
	if (links.length > 0) out.links = [...links];
	const focusedPane = snapshot.focused_pane_id;
	if (focusedPane === undefined || paneIds.has(focusedPane)) {
		if (focusedPane !== undefined) out.focused_pane_id = focusedPane;
		if (snapshot.focused_workspace_id !== undefined && workspaceIds.has(snapshot.focused_workspace_id))
			out.focused_workspace_id = snapshot.focused_workspace_id;
		if (snapshot.focused_tab_id !== undefined && tabIds.has(snapshot.focused_tab_id))
			out.focused_tab_id = snapshot.focused_tab_id;
	}
	return out;
}

/** The Herdr snapshot an agent action may see for this session and conversation. */
export async function scopedSnapshot(
	snapshot: HerdrSnapshot,
	session: string,
	conversation: string,
	action: ScopeAction,
	promptTerminal?: string,
): Promise<HerdrSnapshot> {
	if (process.env.PI_HERDR_SCOPE === "all") return snapshot;
	const panes = new Map<string, HerdrPane>();
	for (const pane of shellsOf(snapshot, session)) panes.set(pane.pane_id, pane);
	const links: TerminalLink[] = [];
	if (action !== "focus") {
		// Authorization comes only from the owner's local link store, never from the Herdr snapshot.
		for (const link of await readLinks()) {
			if (link.session !== session || link.conversation !== conversation) continue;
			const pane = linkedPane(snapshot, link);
			if (!pane) continue;
			if (action === "prompt") {
				if (promptTerminal && link.terminal !== promptTerminal) continue;
				if (link.prompt !== true || !link.agent || !link.name) continue;
			}
			// A prompt grant is for one foreground agent, including access to its responses. Do not
			// let a same-name replacement inherit peek/wait/tree. resolvePrompt is internal only:
			// resolve names before filtering permissions so a denied namesake cannot redirect input.
			if (action !== "resolvePrompt" && link.prompt && !(await promptLinkApproved(link, pane))) continue;
			panes.set(pane.pane_id, pane);
			links.push(link);
		}
	}
	return scoped(snapshot, session, [...panes.values()], links);
}
