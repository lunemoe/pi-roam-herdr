// One in-process writer per Herdr pane: input, splits, rename/move/resize/close never interleave on the same pane.
const tails = new Map<string, Promise<void>>();

export async function withPaneLock<T>(pane: string, task: () => Promise<T>): Promise<T> {
	const next = (tails.get(pane) ?? Promise.resolve()).then(task);
	const done = next.then(
		() => {},
		() => {},
	);
	tails.set(pane, done);
	try {
		return await next;
	} finally {
		if (tails.get(pane) === done) tails.delete(pane);
	}
}

/** An independent serial queue for other keys (one per caller that needs a separate queue). */
export function serialByKey() {
	const local = new Map<string, Promise<void>>();
	return async function serial<T>(key: string, task: () => Promise<T>): Promise<T> {
		const next = (local.get(key) ?? Promise.resolve()).then(task);
		const done = next.then(
			() => {},
			() => {},
		);
		local.set(key, done);
		try {
			return await next;
		} finally {
			if (local.get(key) === done) local.delete(key);
		}
	};
}
