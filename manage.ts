// Owner-only writes on the Herdr session: rename a workspace, tab or pane, move a pane into another tab, resize a
// pane, or close a pane. Every write first reads a fresh snapshot and checks that the pane is still open with the
// terminal the page saw (`terminal_id`, an opaque identity): a pane id can be reused, a terminal cannot.

import { rm } from "node:fs/promises";
import { releaseControl } from "./control.ts";
import { errorText, type HerdrPane, type HerdrSnapshot, herdr, herdrSnapshot } from "./herdr-cli.ts";
import { freshPane, PANE_ID, TAB_ID, WORKSPACE_ID } from "./identity.ts";
import { withPaneLock } from "./pane-lock.ts";
import { shellStateDirectory } from "./runner.ts";

const validText = (value: unknown, max: number): value is string =>
	typeof value === "string" && value.length > 0 && value.length <= max && !value.includes("\0");

export type RenameTarget = "workspace" | "tab" | "pane";

export type ManageRequest =
	| { action: "rename"; pane: string; terminal: string; target: RenameTarget; label: string }
	| { action: "move"; pane: string; terminal: string; tab: string; direction: "right" | "down" }
	| { action: "close"; pane: string; terminal: string }
	| { action: "resize"; pane: string; terminal: string; direction: "left" | "right" | "up" | "down" };

export type ManageResult = { ok: true } | { ok: false; error: string };

/** The body of `POST manage`: one of the typed actions, with valid ids, a label, or a direction. */
export function validManage(body: unknown): body is ManageRequest {
	if (body === null || typeof body !== "object" || Array.isArray(body)) return false;
	const b = body as Record<string, unknown>;
	if (!validText(b.pane, 256) || !PANE_ID.test(b.pane)) return false;
	// The terminal id is opaque: only its presence and shape as a bounded string are checked here.
	if (!validText(b.terminal, 1024)) return false;
	switch (b.action) {
		case "rename":
			return (
				(b.target === "workspace" || b.target === "tab" || b.target === "pane") &&
				validText(b.label, 256) &&
				// `herdr pane rename <pane> --clear` clears the label; a label is always text.
				b.label !== "--clear"
			);
		case "move":
			return typeof b.tab === "string" && TAB_ID.test(b.tab) && (b.direction === "right" || b.direction === "down");
		case "close":
			return true;
		case "resize":
			return b.direction === "left" || b.direction === "right" || b.direction === "up" || b.direction === "down";
		default:
			return false;
	}
}

/** The Herdr CLI arguments for `request` against `pane` (the fresh snapshot's pane), deriving ids server-side. */
export function manageCommand(
	request: ManageRequest,
	pane: HerdrPane,
): { ok: true; args: string[] } | { ok: false; error: string } {
	switch (request.action) {
		case "rename": {
			if (request.target === "workspace") {
				if (!WORKSPACE_ID.test(pane.workspace_id)) {
					return { ok: false, error: "pane has no valid workspace id" };
				}
				return { ok: true, args: ["workspace", "rename", pane.workspace_id, request.label] };
			}
			if (request.target === "tab") {
				if (!TAB_ID.test(pane.tab_id)) return { ok: false, error: "pane has no valid tab id" };
				return { ok: true, args: ["tab", "rename", pane.tab_id, request.label] };
			}
			if (!PANE_ID.test(pane.pane_id)) return { ok: false, error: "pane has no valid pane id" };
			return { ok: true, args: ["pane", "rename", pane.pane_id, request.label] };
		}
		case "move":
			return {
				ok: true,
				args: ["pane", "move", pane.pane_id, "--tab", request.tab, "--split", request.direction, "--no-focus"],
			};
		case "close":
			return { ok: true, args: ["pane", "close", pane.pane_id] };
		case "resize":
			return { ok: true, args: ["pane", "resize", "--direction", request.direction, "--pane", pane.pane_id] };
	}
}

/** Runs one validated manage request under the pane lock: a fresh snapshot check, then the one Herdr write. Never throws. */
export async function manage(request: ManageRequest): Promise<ManageResult> {
	return withPaneLock(request.pane, async () => {
		let snapshot: HerdrSnapshot;
		try {
			snapshot = await herdrSnapshot(10_000);
		} catch (error) {
			return { ok: false, error: errorText(error) };
		}
		const pane = freshPane(snapshot, request.pane, request.terminal);
		if (pane === undefined) {
			return { ok: false, error: `stale pane: ${request.pane} is not open with that terminal` };
		}
		const command = manageCommand(request, pane);
		if (!command.ok) return { ok: false, error: command.error };
		try {
			await herdr(command.args, { timeoutMs: 10_000 });
			if (request.action === "close") await releaseControl(pane).catch(() => {});
			if (request.action === "close" && pane.tokens?.pi_roam_session && pane.tokens.pi_roam_shell) {
				await rm(shellStateDirectory(pane), { recursive: true, force: true }).catch(() => {});
			}
			return { ok: true };
		} catch (error) {
			return { ok: false, error: errorText(error) };
		}
	});
}
