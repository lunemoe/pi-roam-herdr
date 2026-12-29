// Per-person "handled" marks for terminal runs. Pure declarations and helpers; no React or server imports.
// Only stable terminal ids, run ids and start times are kept: never commands or output.
import { arr, str } from "@earendil-works/pi-roam/v1";
import { storedHerdr } from "./compat.ts";

/** At most this many handled runs are remembered per person, newest last. */
export const HANDLED_LIMIT = 256;

export type HandledRun = { readonly id: string; readonly startedAt: number };

/** Stored by Pi Roam, so handled runs follow the account across tabs and devices. */
export const HerdrHandled = storedHerdr.preference<string[]>("handled", {
	version: 1,
	schema: arr(str({ min: 1, max: 256 }), { max: HANDLED_LIMIT }),
	default: [],
});

/** The key of one run in a stable terminal. A new run (or a reused id with another start time) is a new key. */
export function handledKey(terminal: string, run: HandledRun) {
	return `${terminal}:${run.id}:${run.startedAt}`;
}

/** Whether `run` in `terminal` has been marked handled. */
export function isHandled(current: readonly string[] | undefined, terminal: string, run: HandledRun) {
	return current?.includes(handledKey(terminal, run)) === true;
}

/**
 * The next bounded list after marking `key` handled (`handled` false: remove the mark).
 * Returns a new array; `current` is never changed. Order is oldest to newest, capped at `HANDLED_LIMIT`.
 */
export function setHandled(current: readonly string[] | undefined, key: string, handled = true): string[] {
	const kept = (current ?? []).filter((item) => item !== key);
	if (!handled) return kept.slice(-HANDLED_LIMIT);
	return [...kept, key].slice(-HANDLED_LIMIT);
}

/**
 * Read a stored list defensively (an older or hand-edited value may hold anything); invalid entries are dropped.
 * The preference store validates on read; this helper is for callers that receive a raw value.
 */
export function readHandled(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	for (const item of value) {
		if (typeof item === "string" && item.length > 0 && item.length <= 256) seen.add(item);
	}
	return [...seen].slice(-HANDLED_LIMIT);
}
