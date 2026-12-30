// One snapshot per visible page, shared by session composers and open Herdr views.
import { useMemo, useSyncExternalStore } from "react";
import { belongs, linkedPanes } from "./navigation.ts";
import { STATE_PATH } from "./paths.ts";
import { tuiRefresh } from "./tui-refresh.ts";
import type { HerdrSnapshot } from "./types.ts";
import { AccessDenied, type ConnectionProblem, connectionProblem, RequestError, readJson } from "./use-poll.ts";

export type HerdrPageTarget =
	| { readonly kind: "local" }
	| { readonly kind: "remote"; readonly profile: string; readonly machine?: string };

type Snapshot = {
	body?: { snapshot: HerdrSnapshot; local: boolean; core?: unknown; target?: HerdrPageTarget };
	error: string;
	problem?: ConnectionProblem;
	local?: boolean;
};
const POLL_MS = 3000;
const EVENT_POLL_MS = 10_000;
const BACKGROUND_MS = 15_000;
const EMPTY: Snapshot = { error: "" };
let current = EMPTY;
// Diagnostics subscribe separately, so successful polls with unchanged data do not redraw the panel.
let health: { checked?: number; latency?: number; events?: boolean; failures: number; retry?: number } = {
	failures: 0,
};
const inspectors = new Set<() => void>();
function subscribeHealth(update: () => void) {
	inspectors.add(update);
	return () => {
		inspectors.delete(update);
	};
}
export function useSnapshotHealth() {
	return useSyncExternalStore(subscribeHealth, () => health);
}
let timer: ReturnType<typeof setTimeout> | undefined;
let active: AbortController | undefined;
let again = false;
let backoff = POLL_MS;
let failing = false;
// Local runs and Core have their own observers, so TUI events cannot replace periodic snapshot reads for them.
let localWork = false;
const listeners = new Set<() => void>();
let background = 0;
function publish(state: Snapshot) {
	current = state;
	for (const notify of listeners) notify();
}
function hasLocalWork(body: NonNullable<Snapshot["body"]>) {
	if (body.core !== undefined) return true;
	if (!body.local) return false;
	return (body.snapshot.panes ?? []).some((pane) => {
		const state = pane.lastRun?.state;
		return state === "pending" || state === "running";
	});
}
function pollDelay() {
	if (failing) return backoff;
	if (document.hidden) return BACKGROUND_MS;
	return health.events && !localWork ? EVENT_POLL_MS : POLL_MS;
}
/** A live event stream only needs a slow fallback poll unless something local still needs prompt updates. */
function reschedule() {
	if (active || !listeners.size || (document.hidden && !background)) return;
	clearTimeout(timer);
	timer = setTimeout(load, pollDelay());
}
const events = tuiRefresh(load, (live) => {
	if (!!health.events === live) return;
	health = { ...health, events: live };
	for (const update of inspectors) update();
	reschedule();
});
function pause() {
	events.stop();
	clearTimeout(timer);
	active?.abort();
	active = undefined;
	again = false;
}
async function load() {
	clearTimeout(timer);
	if ((document.hidden && !background) || !listeners.size) return;
	if (active) {
		again = true;
		return;
	}
	const request = new AbortController();
	active = request;
	const start = performance.now();
	try {
		const data = await readJson(STATE_PATH, request.signal);
		if (request.signal.aborted) return;
		if (data.local === true && !document.hidden) void events.start();
		else events.stop();
		health = {
			events: health.events,
			checked: Date.now(),
			latency: Math.round(performance.now() - start),
			failures: 0,
		};
		const target =
			data.target && typeof data.target === "object" && (data.target as { kind?: unknown }).kind === "remote"
				? (data.target as HerdrPageTarget)
				: ({ kind: "local" } as const);
		const body = {
			snapshot: (data.snapshot ?? {}) as HerdrSnapshot,
			local: data.local === true,
			core: data.core,
			target,
		};
		const error = typeof data.tuiError === "string" ? data.tuiError : "";
		const code = typeof data.tuiErrorCode === "string" ? data.tuiErrorCode : undefined;
		const problem = error ? connectionProblem(new RequestError(error, code)) : undefined;
		failing = false;
		backoff = POLL_MS;
		localWork = hasLocalWork(body);
		if (
			current.error !== error ||
			current.problem?.kind !== problem?.kind ||
			current.problem?.code !== problem?.code ||
			current.local !== body.local ||
			JSON.stringify(current.body) !== JSON.stringify(body)
		)
			publish({ body, error, local: body.local, ...(problem ? { problem } : {}) });
	} catch (error) {
		if (request.signal.aborted) return;
		events.stop();
		const message = error instanceof Error ? error.message : String(error);
		const problem = connectionProblem(error);
		// A transport outage keeps the last view read-only. Loss of owner access clears it immediately.
		const detail = error instanceof RequestError ? error.detail : undefined;
		const local = typeof detail?.local === "boolean" ? detail.local : (current.local ?? current.body?.local);
		if (
			current.error !== message ||
			current.problem?.kind !== problem.kind ||
			current.problem?.code !== problem.code ||
			current.local !== local ||
			error instanceof AccessDenied
		)
			publish({
				body: error instanceof AccessDenied ? undefined : current.body,
				error: message,
				problem,
				...(error instanceof AccessDenied ? {} : local === undefined ? {} : { local }),
			});
		failing = true;
		backoff = Math.min(15000, backoff * 2);
		health = { ...health, failures: health.failures + 1, retry: backoff };
	} finally {
		if (active === request) {
			active = undefined;
			for (const update of inspectors) update();
			if (listeners.size && (!document.hidden || background)) timer = setTimeout(load, again ? 0 : pollDelay());
			again = false;
		}
	}
}
function visible() {
	if (document.hidden && !background) return pause();
	if (document.hidden) events.stop();
	void load();
}
/** Opt-in desktop notices share one background snapshot request across all mounted sessions. */
export function watchInBackground() {
	background++;
	if (background === 1 && document.hidden) void load();
	return () => {
		background--;
		if (!background && document.hidden) pause();
	};
}
function subscribe(listener: () => void) {
	listeners.add(listener);
	if (listeners.size === 1) {
		document.addEventListener("visibilitychange", visible);
		window.addEventListener("online", visible);
		void load();
	}
	return () => {
		listeners.delete(listener);
		if (!listeners.size) {
			pause();
			document.removeEventListener("visibilitychange", visible);
			window.removeEventListener("online", visible);
			current = EMPTY;
			health = { failures: 0 };
			failing = false;
			backoff = POLL_MS;
			localWork = false;
		}
	};
}
/** A tool finishing in the visible conversation is a reason to refresh without waiting for the next tick. */
export function refreshHerdr() {
	void load();
}
const refresh = { current: refreshHerdr };
const inactive = () => () => {};
export function useHerdrState(enabled: boolean) {
	const state = useSyncExternalStore(enabled ? subscribe : inactive, () => (enabled ? current : EMPTY));
	return { ...state, refresh };
}
export function useHerdrPresence(session?: string, conversation?: string) {
	const { body } = useHerdrState(!!session);
	return useMemo(() => {
		const linked = session && body ? linkedPanes(body.snapshot, session, conversation) : [];
		const blocked =
			body?.snapshot.panes?.filter(
				(p) => p.agent_status === "blocked" && ((session && belongs(p, session)) || linked.includes(p)),
			) ?? [];
		return { blocked, ownBlocked: session ? blocked.filter((p) => belongs(p, session)) : [] };
	}, [body, session, conversation]);
}
