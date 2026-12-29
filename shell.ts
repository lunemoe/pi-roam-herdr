// The rules of a persistent shell kept in a Herdr pane: naming, reading deltas, and the text summaries the tools answer.

import type { JsonObject } from "@earendil-works/pi-roam/v1";
import type { HerdrAgent, HerdrPane, HerdrSnapshot, HerdrTab, HerdrWorkspace } from "./herdr-cli.ts";
import { TOKEN_SESSION, TOKEN_SHELL } from "./herdr-cli.ts";
import type { RunInfo } from "./types.ts";

/** A shell name as this plugin takes it: lowercase letters, digits, `_` and `-`, starting with a letter, at most 32. */
export const SHELL_NAME = /^[a-z][a-z0-9_-]{0,31}$/;

/** Whether `name` is a shell name this plugin takes. */
export function isShellName(name: string): boolean {
	return SHELL_NAME.test(name);
}

/** The shell name a tool's `shell` argument names; throws a plain error with the rule when it is not one. */
export function checkedShellName(name: string): string {
	if (!isShellName(name)) {
		throw new Error(
			`herdr: "${name}" is not a shell name: lowercase letters, digits, _ and -, starting with a letter, at most 32 characters`,
		);
	}
	return name;
}

/** The lowest free `shell-N` name among the shells `taken` names. */
export function nextShellName(taken: readonly string[]): string {
	const used = new Set(taken);
	for (let n = 1; n < 10_000; n += 1) {
		const name = `shell-${n}`;
		if (!used.has(name)) return name;
	}
	return "shell";
}

/** What a shell's pane shows for its terminal: the name, title and place. */
export type ShellRow = {
	readonly shell: string;
	readonly pane: string;
	readonly workspace: string;
	readonly tab: string;
	readonly cwd: string;
	readonly title: string;
	readonly focused: boolean;
	readonly agent?: string;
	readonly status?: string;
	readonly session: string;
	readonly lastRun?: ShellRunSummary;
};

/** The last run's state as a shell row answers it: no command or output, only what tells how it ended. */
export type ShellRunSummary = Pick<RunInfo, "id" | "state" | "startedAt" | "finishedAt" | "exitCode" | "discarded">;

/** A run's status metadata without its command or output. */
export function runSummary(run: ShellRunSummary): ShellRunSummary {
	return {
		id: run.id,
		state: run.state,
		startedAt: run.startedAt,
		...(run.finishedAt === undefined ? {} : { finishedAt: run.finishedAt }),
		exitCode: run.exitCode,
		...(run.discarded ? { discarded: true } : {}),
	};
}

/** One of this plugin's shell panes as a row a tool answers. */
export function shellRow(pane: HerdrPane, lastRun?: ShellRunSummary): ShellRow {
	return {
		shell: pane.tokens?.[TOKEN_SHELL] ?? "",
		pane: pane.pane_id,
		workspace: pane.workspace_id,
		tab: pane.tab_id,
		cwd: pane.foreground_cwd ?? pane.cwd ?? "",
		title: pane.title ?? pane.terminal_title_stripped ?? pane.terminal_title ?? "",
		focused: pane.focused === true,
		...(!pane.agent ? {} : { agent: pane.agent }),
		...(!pane.agent_status ? {} : { status: pane.agent_status }),
		session: pane.tokens?.[TOKEN_SESSION] ?? "",
		...(lastRun ? { lastRun: runSummary(lastRun) } : {}),
	};
}

/** ANSI escape sequences (CSI and OSC) stripped from terminal text a tool answers. */
export function stripAnsi(text: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal escape sequences is the point
	return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b\r\n]*(?:\u0007|\u001b\\)/g, "");
}

/**
 * Return text after the previous screen, allowing for a wider scrollback window or lines scrolling off the top.
 * With nothing in common (the screen was rewritten), return all of `now`.
 */
export function deltaSince(prev: string, now: string): string {
	if (prev === "") return now;
	if (now === prev) return "";
	if (now.startsWith(prev)) return now.slice(prev.length);
	if (!now) return "";
	// A larger `lines` request can prepend older rows. Match the previous screen at a row boundary.
	if (now.length > prev.length && prev.includes("\n")) {
		const start = now.indexOf(`\n${prev}`);
		if (start !== -1) return now.slice(start + 1 + prev.length);
	}
	// Prefix function for the new screen. Match the old tail in linear time, even for repeated lines.
	const n = Math.min(prev.length, now.length);
	const prefix = new Uint32Array(n);
	function extend(k: number, ch: string) {
		while (k > 0 && now[k] !== ch) k = prefix[k - 1];
		return now[k] === ch ? k + 1 : k;
	}
	for (let i = 1; i < n; i++) prefix[i] = extend(prefix[i - 1], now[i]);
	let overlap = 0;
	for (let i = prev.length - n; i < prev.length; i++) overlap = extend(overlap, prev[i]);
	return now.slice(overlap);
}

/** Keep at most `max` UTF-16 units without splitting a surrogate pair. Count skipped units in the same way. */
export function truncateTail(text: string, max: number): { readonly text: string; readonly skipped: number } {
	if (text.length <= max) return { text, skipped: 0 };
	let skipped = text.length - max;
	const first = text.charCodeAt(skipped);
	if (first >= 0xdc00 && first <= 0xdfff) skipped++;
	return { text: text.slice(skipped), skipped };
}

function paneOf(snapshot: HerdrSnapshot, paneId: string): HerdrPane | undefined {
	return (snapshot.panes ?? []).find((pane) => pane.pane_id === paneId);
}

/** The Herdr session as a short text tree, for a tool's answer. */
export function treeText(snapshot: HerdrSnapshot): string {
	const workspaces = snapshot.workspaces ?? [];
	const tabs = snapshot.tabs ?? [];
	const panes = snapshot.panes ?? [];
	const agents = snapshot.agents ?? [];
	const lines: string[] = [];
	lines.push(
		`Herdr ${snapshot.version ?? "?"}: ${workspaces.length} workspace(s), ${tabs.length} tab(s), ${panes.length} pane(s), ${agents.length} agent(s)`,
	);
	for (const workspace of workspaces) {
		lines.push(
			`workspace ${workspace.workspace_id} ${JSON.stringify(workspace.label ?? "")}${workspace.focused === true ? " (focused)" : ""}`,
		);
		for (const tab of tabs.filter((t) => t.workspace_id === workspace.workspace_id)) {
			lines.push(`  tab ${tab.tab_id} ${JSON.stringify(tab.label ?? "")}`);
			for (const pane of panes.filter((p) => p.tab_id === tab.tab_id)) {
				const shell = pane.tokens?.[TOKEN_SHELL];
				const who = !pane.agent
					? ""
					: ` agent=${pane.agent}${pane.display_agent ? ` name=${JSON.stringify(pane.display_agent)}` : ""} status=${pane.agent_status ?? "?"}`;
				const own = shell === undefined ? "" : ` pi-shell=${shell}`;
				lines.push(
					`    pane ${pane.pane_id} ${JSON.stringify(pane.title ?? pane.terminal_title_stripped ?? "")} cwd=${pane.foreground_cwd ?? pane.cwd ?? "?"}${who}${own}${pane.focused === true ? " (focused)" : ""}`,
				);
			}
		}
	}
	for (const agent of agents) {
		const name = agent.name ?? agent.display_agent ?? paneOf(snapshot, agent.pane_id)?.display_agent ?? "";
		lines.push(
			`agent ${agent.pane_id} kind=${agent.agent ?? "?"}${name ? ` name=${JSON.stringify(name)}` : ""} status=${agent.agent_status ?? "?"}${agent.focused === true ? " (focused)" : ""} ${JSON.stringify(agent.terminal_title ?? "")}`,
		);
	}
	return lines.join("\n");
}

/** The compact rows `tree` answers as its structured output. */
export function treeRows(snapshot: HerdrSnapshot): JsonObject {
	const workspaces = (snapshot.workspaces ?? []).map((w: HerdrWorkspace) => ({
		workspace: w.workspace_id,
		label: w.label ?? "",
		focused: w.focused === true,
		activeTab: w.active_tab_id ?? "",
		tabs: w.tab_count ?? 0,
		panes: w.pane_count ?? 0,
		status: w.agent_status ?? "",
	}));
	const tabs = (snapshot.tabs ?? []).map((t: HerdrTab) => ({
		tab: t.tab_id,
		workspace: t.workspace_id,
		label: t.label ?? "",
		focused: t.focused === true,
		panes: t.pane_count ?? 0,
	}));
	const panes = (snapshot.panes ?? []).map((p: HerdrPane) => ({
		pane: p.pane_id,
		workspace: p.workspace_id,
		tab: p.tab_id,
		focused: p.focused === true,
		cwd: p.foreground_cwd ?? p.cwd ?? "",
		title: p.title ?? p.terminal_title_stripped ?? p.terminal_title ?? "",
		agent: p.agent ?? "",
		status: p.agent_status ?? "",
		piSession: p.tokens?.[TOKEN_SESSION] ?? "",
		piShell: p.tokens?.[TOKEN_SHELL] ?? "",
	}));
	const agents = (snapshot.agents ?? []).map((a: HerdrAgent) => ({
		pane: a.pane_id,
		agent: a.agent ?? "",
		name: a.name ?? a.display_agent ?? paneOf(snapshot, a.pane_id)?.display_agent ?? "",
		status: a.agent_status ?? "",
		focused: a.focused === true,
		title: a.terminal_title ?? "",
		cwd: a.cwd ?? "",
	}));
	return {
		version: snapshot.version ?? "",
		focused: {
			workspace: snapshot.focused_workspace_id ?? "",
			tab: snapshot.focused_tab_id ?? "",
			pane: snapshot.focused_pane_id ?? "",
		},
		workspaces,
		tabs,
		panes,
		agents,
	};
}
