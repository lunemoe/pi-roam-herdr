// Live Herdr attention for the Pi composer. One shared, abortable poll; no terminal state is copied into Pi things.
import { PAGE_SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { useEffect, useMemo, useState } from "react";
import { belongs } from "./navigation.ts";
import { STATE_PATH } from "./paths.ts";
import type { HerdrPane, HerdrSnapshot } from "./types.ts";

export type HerdrPresence = {
	readonly ready: boolean;
	readonly blocked: readonly HerdrPane[];
	readonly ownBlocked: readonly HerdrPane[];
	readonly otherBlocked: readonly HerdrPane[];
};
/** Stable identity for a blocked pane: terminal ID when present, so focus changes never retarget typing. */
const EMPTY: HerdrPresence = { ready: false, blocked: [], ownBlocked: [], otherBlocked: [] };
let current: HerdrPresence = EMPTY;
let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;
let again = false;
let wait = 3000;
let controller: AbortController | undefined;
const listeners = new Set<() => void>();
function notify() {
	for (const listener of listeners) listener();
}
function set(value: HerdrPresence) {
	current = value;
	notify();
}

async function read() {
	if (document.hidden || running || !listeners.size) {
		again = true;
		return;
	}
	const token = sessionStorage.getItem(PAGE_SIGN_IN_STORAGE);
	if (!token) {
		// Sign-in can arrive after the composer mounts; keep a slow retry rather than stopping forever.
		if (listeners.size && !document.hidden) timer = setTimeout(read, 3000);
		return;
	}
	running = true;
	controller = new AbortController();
	try {
		const res = await fetch(STATE_PATH, {
			headers: { Authorization: `Bearer ${token}` },
			cache: "no-store",
			mode: "same-origin",
			redirect: "error",
			signal: controller.signal,
		});
		if (!res.ok) throw new Error(String(res.status));
		const body = await res.json();
		if (body?.ok !== true) throw new Error("unavailable");
		const panes = ((body.snapshot ?? {}) as HerdrSnapshot).panes ?? [];
		const next: HerdrPresence = {
			ready: true,
			blocked: panes.filter((p) => p.agent_status === "blocked"),
			ownBlocked: [],
			otherBlocked: [],
		};
		if (
			current.ready !== next.ready ||
			JSON.stringify(
				next.blocked.map((p) => [p.terminal_id || p.pane_id, p.agent_status, p.tokens?.pi_roam_session ?? ""]),
			) !==
				JSON.stringify(
					current.blocked.map((p) => [
						p.terminal_id || p.pane_id,
						p.agent_status,
						p.tokens?.pi_roam_session ?? "",
					]),
				)
		)
			set(next);
		wait = 3000;
	} catch (error) {
		if ((error as { name?: string }).name !== "AbortError") {
			wait = Math.min(15000, wait * 2);
			if (current.ready || current.blocked.length) set(EMPTY);
		}
	} finally {
		running = false;
		controller = undefined;
		if (listeners.size && !document.hidden) timer = setTimeout(read, again ? 0 : wait);
		else timer = undefined;
		again = false;
	}
}
function wake() {
	if (!timer && !running && listeners.size && !document.hidden) void read();
}
function visible() {
	if (!document.hidden) wake();
}
if (typeof document !== "undefined") document.addEventListener("visibilitychange", visible);

/** Blocked agents in the configured Herdr session, split into this session's own shells and other panes. */
export function useHerdrPresence(session?: string): HerdrPresence {
	const [presence, setPresence] = useState(current);
	useEffect(() => {
		const update = () => setPresence(current);
		listeners.add(update);
		wake();
		return () => {
			listeners.delete(update);
			if (!listeners.size) {
				clearTimeout(timer);
				timer = undefined;
				controller?.abort();
				current = EMPTY;
				wait = 3000;
				again = false;
			}
		};
	}, []);
	return useMemo(() => {
		const ownBlocked = session ? presence.blocked.filter((p) => belongs(p, session)) : [];
		const otherBlocked = session ? presence.blocked.filter((p) => !belongs(p, session)) : presence.blocked;
		return { ready: presence.ready, blocked: presence.blocked, ownBlocked, otherBlocked };
	}, [presence, session]);
}
