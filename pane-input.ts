import { assertAgentWrite } from "./control.ts";
import { herdr, herdrSnapshot, parseHerdrAnswer, runHerdr, TOKEN_SESSION, TOKEN_SHELL } from "./herdr-cli.ts";
import { freshPane, PANE_ID } from "./identity.ts";
import { LockTimeoutError, withPaneWriteLock } from "./shell-open-lock.ts";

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

export type PaneOwner = { readonly session: string; readonly shell: string };

/** An error known to have happened before any text or key was sent to Herdr. */
export class InputRejectedError extends Error {
	readonly code = "input_not_sent";

	constructor(message: string, options?: { readonly cause?: unknown }) {
		super(message);
		if (options?.cause !== undefined) (this as { cause?: unknown }).cause = options.cause;
	}
}

export function isInputRejected(error: unknown): boolean {
	return (
		error instanceof InputRejectedError ||
		error instanceof LockTimeoutError ||
		(typeof error === "object" &&
			error !== null &&
			["input_not_sent", "human_control", "lock_timeout"].includes(String((error as { code?: unknown }).code)))
	);
}
const rejected = (error: unknown): InputRejectedError => {
	if (error instanceof InputRejectedError) return error;
	const last = error instanceof Error ? error.message : String(error);
	return new InputRejectedError(last, { cause: error });
};

function checkOwner(pane: { tokens?: Readonly<Record<string, string>> }, owner: PaneOwner | undefined): void {
	if (owner === undefined) return;
	if (pane.tokens?.[TOKEN_SESSION] !== owner.session || pane.tokens?.[TOKEN_SHELL] !== owner.shell)
		throw new InputRejectedError(`herdr: stale pane: it no longer belongs to shell "${owner.shell}" in this session`);
}

/** Agent delivery: the process lock, then SQLite lock, identity/tag recheck and manual control before each Herdr call. */
async function withAgentWrite<T>(
	input: { pane: string },
	terminal: string | undefined,
	action: string,
	owner: PaneOwner | undefined,
	task: (check: () => Promise<void>) => T | Promise<T>,
	checkFirst = true,
): Promise<T> {
	if (!PANE_ID.test(input.pane)) throw rejected(new Error("Invalid Herdr pane input"));
	if (terminal === undefined || terminal === "")
		throw rejected(new Error("herdr: agent input needs the pane's stable terminal id; refused"));
	try {
		return await withPaneWriteLock(input.pane, terminal, async () => {
			const check = async (): Promise<void> => {
				try {
					const pane = freshPane(await herdrSnapshot(10_000), input.pane, terminal);
					if (pane === undefined) throw new Error(`stale pane: ${input.pane} is not open with that terminal`);
					checkOwner(pane, owner);
					await assertAgentWrite(pane, action);
				} catch (error) {
					throw rejected(error);
				}
			};
			if (checkFirst) await check();
			return await task(check);
		});
	} catch (error) {
		if (error instanceof LockTimeoutError) throw rejected(error);
		throw error;
	}
}

/** Owner-only writes and agent writes share these locks. The callback runs only after a fresh identity check. */
export async function withAgentLock<T>(
	input: { pane: string; terminal?: string },
	action: string,
	owner: PaneOwner | undefined,
	task: (check: () => Promise<void>) => T | Promise<T>,
): Promise<T> {
	return withAgentWrite(input, input.terminal, action, owner, task);
}

/** Start a native prompt without waiting under the lock. Identity and scope must be checked by the caller in `task`. */
export function launchAgentPrompt(args: string[], timeoutMs: number): Promise<unknown> {
	return runHerdr(args, { timeoutMs }).then((run) => parseHerdrAnswer(run.stdout));
}

async function writeInput(input: PaneInput, beforeWrite?: () => Promise<void>) {
	if (!validInput(input)) throw new Error("Invalid Herdr pane input");
	const { pane, text, keys } = input;
	const options = { timeoutMs: 10_000 };
	// Herdr admits text and Enter together, including when a shell starts another program on Enter.
	if (text && keys?.length === 1 && keys[0] === "enter") {
		await beforeWrite?.();
		await herdr(["pane", "run", pane, text], options);
		return;
	}
	if (text) {
		await beforeWrite?.();
		await herdr(["pane", "send-text", pane, text], options);
	}
	if (keys?.length) {
		// Checked again before the keys: a takeover between the text and the Enter must not let the agent submit.
		await beforeWrite?.();
		await herdr(["pane", "send-keys", pane, ...keys], options);
	}
}

/**
 * Agent tools pass the terminal they resolved. Under the pane lock a fresh snapshot must still show that exact
 * terminal (a gone or replaced terminal refuses the write), and a person's takeover of it refuses the write too:
 * checked immediately before each Herdr call, since a takeover may land between text and keys.
 */
export async function sendPaneInput(input: PaneInput, terminal?: string, owner?: PaneOwner) {
	if (!validInput(input)) throw rejected(new Error("Invalid Herdr pane input"));
	return withAgentWrite(input, terminal, "agent input", owner, (check) => writeInput(input, check), false);
}

/** Page input names the exact terminal it saw; checking and writing share both locks. Never refused by a takeover. */
export async function sendPageInput(input: PaneInput, terminal: string) {
	if (!validInput(input)) throw new Error("Invalid Herdr pane input");
	await withPaneWriteLock(input.pane, terminal, async () => {
		const check = async () => {
			const snapshot = await herdrSnapshot(10_000);
			if (!freshPane(snapshot, input.pane, terminal))
				throw new Error(`stale pane: ${input.pane} is not open with that terminal`);
		};
		await writeInput(input, check);
	});
}
