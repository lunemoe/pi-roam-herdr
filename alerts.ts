// One snapshot per visible page, shared by session composers and open Herdr views.
import { useMemo, useSyncExternalStore } from "react";
import { belongs } from "./navigation.ts";
import { STATE_PATH } from "./paths.ts";
import type { HerdrSnapshot } from "./types.ts";
import { AccessDenied, readJson } from "./use-poll.ts";

type Snapshot = { body?: { snapshot: HerdrSnapshot; local: boolean }; error: string };
const EMPTY: Snapshot = { error: "" };
let current = EMPTY;
let timer: ReturnType<typeof setTimeout> | undefined;
let active: AbortController | undefined;
let again = false;
let wait = 3000;
const listeners = new Set<() => void>();
function publish(state: Snapshot) {
	current = state;
	for (const notify of listeners) notify();
}
function pause() {
	clearTimeout(timer);
	active?.abort();
	active = undefined;
	again = false;
}
async function load() {
	clearTimeout(timer);
	if (document.hidden || !listeners.size) return;
	if (active) {
		again = true;
		return;
	}
	const request = new AbortController();
	active = request;
	try {
		const data = await readJson(STATE_PATH, request.signal);
		if (request.signal.aborted) return;
		const body = { snapshot: (data.snapshot ?? {}) as HerdrSnapshot, local: data.local === true };
		if (current.error || JSON.stringify(current.body) !== JSON.stringify(body)) publish({ body, error: "" });
		wait = 3000;
	} catch (error) {
		if (request.signal.aborted) return;
		const message = error instanceof Error ? error.message : String(error);
		// A transport outage keeps the last view read-only. Loss of owner access clears it immediately.
		if (current.error !== message || error instanceof AccessDenied)
			publish({ body: error instanceof AccessDenied ? undefined : current.body, error: message });
		wait = Math.min(15000, wait * 2);
	} finally {
		if (active === request) {
			active = undefined;
			if (listeners.size && !document.hidden) timer = setTimeout(load, again ? 0 : wait);
			again = false;
		}
	}
}
function visible() {
	if (document.hidden) pause();
	else void load();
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
			wait = 3000;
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
export function useHerdrPresence(session?: string) {
	const { body } = useHerdrState(!!session);
	return useMemo(() => {
		const blocked = body?.snapshot.panes?.filter((p) => p.agent_status === "blocked") ?? [];
		return { blocked, ownBlocked: session ? blocked.filter((p) => belongs(p, session)) : [] };
	}, [body, session]);
}
