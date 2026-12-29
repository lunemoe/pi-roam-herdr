import { herdr, herdrSnapshot } from "./herdr-cli.ts";
import { freshPane, PANE_ID } from "./identity.ts";
import { withPaneLock } from "./pane-lock.ts";

export { PANE_ID, WORKSPACE_ID } from "./identity.ts";
export { serialByKey } from "./pane-lock.ts";
export const validAgent = (name: string) => PANE_ID.test(name) || /^[a-z][a-z0-9_-]{0,31}$/.test(name);
const KEY_NAME = /^[a-z0-9_][a-z0-9_-]*(?:\+[a-z0-9_-]+)*$/i;

export type PaneInput = { pane: string; text?: string; keys?: string[] };

export function validInput(body: unknown): body is PaneInput {
	if (!body || typeof body !== "object") return false;
	const { pane, text, keys } = body as Partial<PaneInput>;
	if (typeof pane !== "string" || !PANE_ID.test(pane)) return false;
	if (text !== undefined && (typeof text !== "string" || text.includes("\0") || Buffer.byteLength(text) > 65536))
		return false;
	if (
		keys !== undefined &&
		(!Array.isArray(keys) ||
			keys.length > 32 ||
			!keys.every((key) => typeof key === "string" && key.length <= 64 && KEY_NAME.test(key)))
	)
		return false;
	return !!text || !!keys?.length;
}

async function writeInput(input: PaneInput) {
	if (!validInput(input)) throw new Error("Invalid Herdr pane input");
	const { pane, text, keys } = input;
	const options = { timeoutMs: 10_000 };
	// Herdr admits text and Enter together, including when a shell starts another program on Enter.
	if (text && keys?.length === 1 && keys[0] === "enter") {
		await herdr(["pane", "run", pane, text], options);
		return;
	}
	if (text) await herdr(["pane", "send-text", pane, text], options);
	if (keys?.length) await herdr(["pane", "send-keys", pane, ...keys], options);
}

/** Agent tools pass the terminal they resolved. The fresh check and the write share the pane lock with management. */
export async function sendPaneInput(input: PaneInput, terminal?: string) {
	await withPaneLock(input.pane, async () => {
		if (terminal !== undefined) {
			const snapshot = await herdrSnapshot(10_000);
			if (!freshPane(snapshot, input.pane, terminal))
				throw new Error(`stale pane: ${input.pane} is not open with that terminal`);
		}
		await writeInput(input);
	});
}

/** Page input names the exact terminal it saw; checking and writing share the pane lock. */
export async function sendPageInput(input: PaneInput, terminal: string) {
	await withPaneLock(input.pane, async () => {
		const snapshot = await herdrSnapshot(10_000);
		if (!freshPane(snapshot, input.pane, terminal))
			throw new Error(`stale pane: ${input.pane} is not open with that terminal`);
		await writeInput(input);
	});
}
