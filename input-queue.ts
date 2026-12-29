/** Keyboard input for one specific pane. Only unsent keystrokes may be combined. */
export type Input = { text?: string; keys?: string[] };
export function inputQueue(send: (input: Input) => Promise<void>, failed: (error: unknown) => void) {
	const queue: { input: Input; done?: () => void }[] = [];
	let sending = false;
	let paused = false;
	async function flush() {
		if (sending) return;
		sending = true;
		try {
			while (queue.length) {
				const item = queue.shift();
				if (!item) break;
				await send(item.input);
				item.done?.();
			}
		} catch (error) {
			// Never send a queued Enter after losing a character or an acknowledgement.
			queue.length = 0;
			paused = true;
			failed(error);
		} finally {
			sending = false;
		}
	}
	return {
		discard() {
			queue.length = 0;
		},
		resume() {
			paused = false;
		},
		push(input: Input, done?: () => void) {
			if (paused) return;
			const last = queue.at(-1);
			if (
				last &&
				!last.done &&
				!done &&
				!last.input.keys &&
				last.input.text &&
				input.text &&
				last.input.text.length + input.text.length < 4096
			) {
				last.input.text += input.text;
			} else if (
				last &&
				!last.done &&
				!done &&
				!last.input.keys &&
				input.keys?.length === 1 &&
				input.keys[0] === "enter" &&
				!input.text
			) {
				last.input.keys = ["enter"];
			} else queue.push({ input: { ...input }, done });
			void flush();
		},
	};
}
