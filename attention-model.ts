// The attention inbox's rules: what in the current project needs a person, and where a click leads.
// Pure and browser-safe (no React, no Node). Never carries terminal output or command text.

import { handledKey } from "./attention-settings.ts";
import { belongs, linkedPane, runRoute } from "./navigation.ts";
import { failedRun } from "./notify.ts";
import type { HerdrPane, HerdrSnapshot, TerminalLink } from "./types.ts";

/** The kinds of waiting work the inbox shows. */
export type AttentionKind = "blocked" | "failed" | "ready" | "lost";

/** One waiting item. Names only: no command text or terminal output is ever held here. */
export type AttentionItem = {
	/** Stable list key, also the dedupe key between an own pane and a linked terminal. */
	readonly key: string;
	readonly kind: AttentionKind;
	/** The Pi session the terminal belongs to (session workspace id). */
	readonly session: string;
	/** The originating conversation, when known. */
	readonly conversation?: string;
	/** Stable terminal id, when there is one. undefined for a lost link without identity. */
	readonly terminal?: string;
	/** The display name (shell label, link name, agent or pane id; never a terminal title). */
	readonly name: string;
	/** The Pi session's display name, when the caller knows it. */
	readonly sessionLabel?: string;
	/** The Herdr side piece value (`terminal` or `terminal/runId`), when a live pane is known. */
	readonly target?: string;
	/** When the condition began (Unix ms). */
	readonly at: number;
	/** Whether this is a shell owned by the Pi session (by its `pi_roam_session` token). */
	readonly mine: boolean;
	/** The handled-list key for a failed/ready run (`handledKey`). */
	readonly handledKey?: string;
};

export type AttentionScope = {
	/** Pi sessions under the current project (or the single session the rail is rooted at). */
	readonly sessions: ReadonlySet<string>;
	/** Handled run keys (`handledKey`). */
	readonly handled: readonly string[];
	/** Display names of the project's sessions, by session workspace id. */
	readonly names?: Readonly<Record<string, string>>;
};

/** The run shape read from a pane's `lastRun`; tolerant for older snapshots without `conversation`/`uncollected`. */
type LastRun = NonNullable<HerdrPane["lastRun"]>;

/** A shell's display name without any terminal title (titles may hold a command line). */
export function safeName(pane: HerdrPane): string {
	return pane.tokens?.pi_roam_shell || pane.display_agent || pane.agent || pane.pane_id;
}

const rank: Record<AttentionKind, number> = { blocked: 0, failed: 1, ready: 2, lost: 3 };

/** The newest activity time a pane shows, for ordering. */
function paneAt(pane: HerdrPane): number {
	return pane.lastRun?.finishedAt ?? pane.lastRun?.startedAt ?? 0;
}

/** Whether a finished run is still waiting for someone to collect it (an interrupted run can keep the shell locked). */
export function awaitsCollection(run: LastRun) {
	if (run.state === "ready") return run.uncollected !== false;
	return run.state === "interrupted" && run.uncollected === true;
}

/** A run's own attention kind, if any, once a person has not yet handled it. */
export function runAttention(
	run: LastRun | undefined,
	terminal: string | undefined,
	handled: readonly string[],
): "failed" | "ready" | undefined {
	if (!run || !terminal) return undefined;
	if (handled.includes(handledKey(terminal, run))) return undefined;
	if (failedRun(run)) return "failed";
	if (awaitsCollection(run)) return "ready";
	return undefined;
}

/** One pane's single most important item (blocked first, then failed, then awaiting collection). */
function ownItem(pane: HerdrPane, scope: AttentionScope): AttentionItem | undefined {
	const terminal = pane.terminal_id;
	const session = pane.tokens?.pi_roam_session;
	if (!terminal || !session || !belongs(pane, session) || !scope.sessions.has(session)) return undefined;
	const name = safeName(pane);
	const run = pane.lastRun;
	const sessionLabel = scope.names?.[session];
	const base = {
		session,
		terminal,
		name,
		at: paneAt(pane),
		mine: true,
		...(sessionLabel ? { sessionLabel } : {}),
	} as const;
	if (pane.agent_status === "blocked") {
		return {
			...base,
			key: `blocked:${terminal}`,
			kind: "blocked",
			target: terminal,
		};
	}
	const kind = runAttention(run, terminal, scope.handled);
	if (kind && run) {
		return {
			...base,
			key: `${kind}:${terminal}:${run.id}`,
			kind,
			target: runRoute(terminal, run.id),
			handledKey: handledKey(terminal, run),
			...(run.conversation ? { conversation: run.conversation } : {}),
		};
	}
	return undefined;
}

/** One linked terminal for a conversation in the project: live, blocked/failed/ready, or lost identity. */
function linkItem(snapshot: HerdrSnapshot, link: TerminalLink, scope: AttentionScope): AttentionItem | undefined {
	if (!link.terminal || !link.session || !link.conversation) return undefined;
	if (!scope.sessions.has(link.session)) return undefined;
	const pane = linkedPane(snapshot, link);
	const name = link.name || (pane ? safeName(pane) : link.terminal);
	const sessionLabel = scope.names?.[link.session];
	const base = {
		session: link.session,
		conversation: link.conversation,
		terminal: link.terminal,
		name,
		at: link.since,
		mine: false,
		...(sessionLabel ? { sessionLabel } : {}),
	} as const;
	if (!pane) {
		return { ...base, key: `lost:${link.session}:${link.conversation}:${link.terminal}`, kind: "lost" };
	}
	const run = pane.lastRun;
	if (pane.agent_status === "blocked") {
		return {
			...base,
			key: `blocked:${link.terminal}`,
			kind: "blocked",
			target: link.terminal,
		};
	}
	const kind = runAttention(run, link.terminal, scope.handled);
	if (kind && run) {
		return {
			...base,
			key: `${kind}:${link.terminal}:${run.id}`,
			kind,
			target: runRoute(link.terminal, run.id),
			handledKey: handledKey(link.terminal, run),
		};
	}
	return undefined;
}

/**
 * The current project's waiting items, ordered by kind then newest first.
 * Own shells are matched by the `pi_roam_session` token (never by folder). Linked terminals are matched by exact
 * `terminal_id` with identity verification (`linkedPane`); a link whose terminal or identity no longer matches is
 * reported as `lost`, with no target. The same terminal is never listed twice: own shells win over links.
 */
export function attentionItems(snapshot: HerdrSnapshot | undefined, scope: AttentionScope): AttentionItem[] {
	if (!snapshot) return [];
	const byTerminal = new Map<string, AttentionItem>();
	const lost: AttentionItem[] = [];
	for (const pane of snapshot.panes ?? []) {
		const item = ownItem(pane, scope);
		if (!item) continue;
		const seen = byTerminal.get(item.terminal ?? item.key);
		if (!seen || rank[item.kind] < rank[seen.kind] || (rank[item.kind] === rank[seen.kind] && item.at > seen.at))
			byTerminal.set(item.terminal ?? item.key, item);
	}
	const lostKeys = new Set<string>();
	for (const link of snapshot.links ?? []) {
		const item = linkItem(snapshot, link, scope);
		if (!item) continue;
		if (item.kind === "lost") {
			if (!lostKeys.has(item.key)) {
				lostKeys.add(item.key);
				lost.push(item);
			}
			continue;
		}
		const key = item.terminal ?? item.key;
		const seen = byTerminal.get(key);
		if (!seen) byTerminal.set(key, item);
		else if (
			seen.session === item.session &&
			rank[item.kind] === rank[seen.kind] &&
			seen.conversation === undefined &&
			item.conversation !== undefined
		)
			byTerminal.set(key, { ...seen, conversation: item.conversation });
		else if (rank[item.kind] < rank[seen.kind]) byTerminal.set(key, item);
	}
	return [...byTerminal.values(), ...lost].sort((a, b) => rank[a.kind] - rank[b.kind] || b.at - a.at);
}

/** Counts per kind, for the section badge. */
export function countAttention(items: readonly AttentionItem[]): Record<AttentionKind, number> {
	const counts: Record<AttentionKind, number> = { blocked: 0, failed: 0, ready: 0, lost: 0 };
	for (const item of items) counts[item.kind]++;
	return counts;
}

/** The Herdr side piece (after `~side/<part>`) opening `item`'s terminal, run or pane, when it is live. */
export function attentionTarget(item: AttentionItem): string | undefined {
	return item.kind === "lost" ? undefined : item.target || item.terminal;
}

/** Whether an item can be marked handled (failed and awaiting-collection runs only). */
export function canHandle(item: AttentionItem) {
	return item.kind === "failed" || item.kind === "ready";
}

export type { HerdrPane };

const CLOCK = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const STAMP = new Intl.DateTimeFormat(undefined, {
	month: "numeric",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
});

/** A compact clock time today, or date and time for an older item. */
export function attentionTime(at: number, now = Date.now()): string {
	if (!Number.isFinite(at) || at <= 0) return "";
	const date = new Date(at);
	return (new Date(now).toDateString() === date.toDateString() ? CLOCK : STAMP).format(date);
}
