// Pane identity shared by page writes, management and agent tools. Herdr pane IDs can be reused; terminal IDs cannot.
import type { HerdrPane, HerdrSnapshot } from "./types.ts";

export const PANE_ID = /^w\d+:p\d+$/;
export const WORKSPACE_ID = /^w\d+$/;
export const TAB_ID = /^w\d+:t\d+$/;

/** The pane of `snapshot` with this id and this exact terminal id, or `undefined` if it is gone or replaced. */
export function freshPane(snapshot: HerdrSnapshot, paneId: string, terminalId: string): HerdrPane | undefined {
	const pane = (snapshot.panes ?? []).find((candidate) => candidate.pane_id === paneId);
	if (pane === undefined) return undefined;
	if (typeof pane.terminal_id !== "string" || pane.terminal_id === "" || pane.terminal_id !== terminalId) {
		return undefined;
	}
	return pane;
}
