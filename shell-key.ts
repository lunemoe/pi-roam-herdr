// Stable private state folders for one persistent shell of the active Herdr target. The prefix in the key (local
// session or mapped/legacy Herdr profile) keeps identical pane or terminal ids on two machines entirely separate.
import { createHash } from "node:crypto";
import { lstat, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { herdrPrefix } from "./herdr-cli.ts";
import type { HerdrPane } from "./types.ts";

export type ShellIdentity = Pick<HerdrPane, "pane_id" | "terminal_id" | "tokens">;

export function shellKey(pane: ShellIdentity) {
	const key = JSON.stringify([herdrPrefix(), pane.tokens?.pi_roam_session, pane.terminal_id || pane.pane_id]);
	return createHash("sha256").update(key).digest("hex");
}

export function shellStateDirectory(pane: ShellIdentity) {
	return join(tmpdir(), `pi-herdr-${shellKey(pane)}`);
}

export async function checkPrivateDirectory(dir: string) {
	const info = await lstat(dir);
	if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
		throw new Error("Herdr shell requires a private directory");
}

export async function ensureShellDirectory(pane: HerdrPane) {
	const dir = shellStateDirectory(pane);
	await mkdir(dir, { mode: 0o700, recursive: true });
	await checkPrivateDirectory(dir);
	return dir;
}
