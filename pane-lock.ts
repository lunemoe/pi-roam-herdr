// One in-process writer per Herdr pane: input, splits, rename/move/resize/close never interleave on the same pane.
// Keys include the active Herdr target so pane IDs on two machines never share a writer.
import { activeEnv } from "./herdr-scope.ts";

const tails = new Map<string, Promise<void>>();
function scoped(key: string): string {
	const env = activeEnv();
	return JSON.stringify([env.PI_HERDR_MACHINE ?? "", env.PI_HERDR_SESSION ?? "", key]);
}

export async function withPaneLock<T>(pane: string, task: () => Promise<T>): Promise<T> {
	const key = scoped(pane);
	const next = (tails.get(key) ?? Promise.resolve()).then(task);
	const done = next.then(
		() => {},
		() => {},
	);
	tails.set(key, done);
	try {
		return await next;
	} finally {
		if (tails.get(key) === done) tails.delete(key);
	}
}

/** An independent serial queue for other keys (one per caller that needs a separate queue). */
export function serialByKey() {
	const local = new Map<string, Promise<void>>();
	return async function serial<T>(key: string, task: () => Promise<T>): Promise<T> {
		const scopedKey = scoped(key);
		const next = (local.get(scopedKey) ?? Promise.resolve()).then(task);
		const done = next.then(
			() => {},
			() => {},
		);
		local.set(scopedKey, done);
		try {
			return await next;
		} finally {
			if (local.get(scopedKey) === done) local.delete(scopedKey);
		}
	};
}
