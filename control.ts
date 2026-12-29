// A person's manual takeover of one Herdr terminal, shared by the page (Pi Roam server) and session workers (other
// processes). A takeover is a file in a private directory keyed by the Herdr target and the pane's stable terminal_id,
// never its pane id: it survives a move in Herdr and expires on its own. Agent tools refuse to write to a taken-over
// terminal; page input, read-only calls and waiting on a run that already started keep working.
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorText, herdrPrefix, herdrSnapshot } from "./herdr-cli.ts";
import { freshPane, PANE_ID } from "./identity.ts";
import { withPaneWriteLock } from "./shell-open-lock.ts";
import type { HerdrPane, HerdrSnapshot } from "./types.ts";

/** How long a takeover lasts; the page may renew it while the person keeps the terminal. */
export const CONTROL_MS = 15 * 60_000;
const MAX_TEXT = 1024;

function validTerminal(id: unknown): id is string {
	return typeof id === "string" && id.length > 0 && id.length <= MAX_TEXT && !id.includes("\0");
}

/** Identity only. Caller checks owner access or agent scope separately, and agent writes must check manual control. */
export async function checkedPane(id: string, terminal: string) {
	const snapshot = await herdrSnapshot(10_000);
	const pane = freshPane(snapshot, id, terminal);
	if (!pane) throw new Error(`herdr: stale pane: ${id} is not open with that terminal`);
	return { pane, snapshot };
}

/** Re-resolve under the same locks as delivery. Keep any subsequent wait for a command or agent outside. */
export async function withCheckedPane<T>(
	id: string,
	terminal: string | undefined,
	write: (pane: HerdrPane, snapshot: HerdrSnapshot) => Promise<T>,
): Promise<T> {
	if (!PANE_ID.test(id) || !validTerminal(terminal))
		throw new Error("herdr: writes require a pane and stable terminal id");
	return withPaneWriteLock(id, terminal, async () => {
		const { pane, snapshot } = await checkedPane(id, terminal);
		return write(pane, snapshot);
	});
}

/** Raised when an agent tool would write to a terminal a person has taken over. */
export class ControlError extends Error {
	readonly code = "human_control";
	readonly until: number;

	constructor(until: number, action: string) {
		super(
			`herdr: a person has taken manual control of this terminal until ${new Date(until).toISOString()}; ${action} is refused for agents (read-only and waiting for an existing run still work)`,
		);
		this.name = "ControlError";
		this.until = until;
	}
}

/** The private directory for one Herdr target: owner-only, never a symbolic link, the same in every process. */
async function controlDirectory(): Promise<string> {
	const key = createHash("sha256").update(JSON.stringify(herdrPrefix())).digest("hex").slice(0, 24);
	const dir = join(tmpdir(), `pi-herdr-control-${key}`);
	await mkdir(dir, { mode: 0o700, recursive: true });
	const info = await lstat(dir);
	if (info.isSymbolicLink() || !info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
		throw new Error("herdr: control directory is not a private directory");
	return dir;
}

/** The takeover file of `pane`'s stable terminal (never its pane id), or null when it has no terminal id. */
async function fileOf(pane: HerdrPane): Promise<string | null> {
	const terminal = pane.terminal_id;
	if (!validTerminal(terminal)) return null;
	const dir = await controlDirectory();
	const name = createHash("sha256").update(terminal).digest("hex");
	return join(dir, `${name}.json`);
}

/**
 * The unexpired takeover's expiry (ms) for `pane`, or 0 when none exists or it has expired. Never deletes: an
 * expired file is simply ignored, so a renewal that lands meanwhile can never be undone by a stale reader. A file
 * that exists but cannot be trusted (a symbolic link, another owner, shared permissions, unreadable or corrupt) is
 * not treated as "no takeover": it throws, so agent writes are refused rather than allowed.
 */
export async function controlUntil(pane: HerdrPane): Promise<number> {
	const file = await fileOf(pane);
	if (file === null) return 0;
	let handle: FileHandle;
	try {
		handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
		throw new Error(`herdr: cannot read the manual-control state of this terminal (${errorText(error)})`);
	}
	try {
		const info = await handle.stat();
		if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
			throw new Error("herdr: the manual-control state of this terminal is not a private file");
		const data = JSON.parse(await handle.readFile("utf8"));
		if (
			data?.terminal !== pane.terminal_id ||
			!Number.isSafeInteger(data?.until) ||
			data.until <= 0 ||
			data.until > 8640000000000000
		)
			throw new Error("herdr: the manual-control state of this terminal is corrupt");
		return data.until > Date.now() ? data.until : 0;
	} catch (error) {
		if (error instanceof Error && error.message.startsWith("herdr:")) throw error;
		throw new Error(`herdr: cannot read the manual-control state of this terminal (${errorText(error)})`);
	} finally {
		await handle.close().catch(() => {});
	}
}

/**
 * Refuse an agent write without a stable terminal identity (a pane id can be reused) or while `pane`'s terminal is
 * taken over. `action` names what was refused in the message.
 */
export async function assertAgentWrite(pane: HerdrPane, action: string): Promise<void> {
	if (!validTerminal(pane.terminal_id))
		throw new Error(`herdr: ${action} refused: the pane has no stable terminal id`);
	const until = await controlUntil(pane);
	if (until > 0) throw new ControlError(until, action);
}

/** Take control of `pane`'s terminal for 15 minutes (renewing extends it), answering the expiry time in ms. */
export async function takeControl(pane: HerdrPane): Promise<number> {
	const file = await fileOf(pane);
	if (file === null) throw new Error("herdr: this pane has no stable terminal id to take control of");
	const until = Date.now() + CONTROL_MS;
	const staging = `${file}.${randomBytes(6).toString("hex")}.tmp`;
	try {
		const handle = await open(staging, "wx", 0o600);
		try {
			await handle.writeFile(JSON.stringify({ until, terminal: pane.terminal_id }), "utf8");
		} finally {
			await handle.close();
		}
		await rename(staging, file);
	} catch (error) {
		await rm(staging, { force: true }).catch(() => {});
		throw error;
	}
	return until;
}

/** End a takeover early; a no-op when none exists. */
export async function releaseControl(pane: HerdrPane): Promise<void> {
	const file = await fileOf(pane);
	if (file === null) return;
	await rm(file, { force: true });
}

/** Whether an error is a control refusal (its code is `human_control`). */
export function isControlError(error: unknown): error is ControlError {
	return (
		error instanceof ControlError ||
		(typeof error === "object" && error !== null && (error as { code?: unknown }).code === "human_control")
	);
}
