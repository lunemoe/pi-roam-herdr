// Pane identity shared by page writes, management and agent tools. Herdr pane IDs can be reused; terminal IDs cannot.
import type { HerdrPane, HerdrSnapshot } from "./types.ts";

// Herdr allocates base-36-ish workspace IDs: w1..w9, wA..wZ, then longer IDs. Panes/tabs are numeric today,
// but accept alphanumeric IDs too so a new allocator never turns a valid pane into "Invalid Herdr pane input".
const ID = "[0-9A-Za-z]+";
export const PANE_ID = new RegExp(`^w${ID}:p${ID}$`);
export const WORKSPACE_ID = new RegExp(`^w${ID}$`);
export const TAB_ID = new RegExp(`^w${ID}:t${ID}$`);

/** The pane of `snapshot` with this id and this exact terminal id, or `undefined` if it is gone or replaced. */
export function freshPane(snapshot: HerdrSnapshot, paneId: string, terminalId: string): HerdrPane | undefined {
	const pane = (snapshot.panes ?? []).find((candidate) => candidate.pane_id === paneId);
	if (pane === undefined) return undefined;
	if (typeof pane.terminal_id !== "string" || pane.terminal_id === "" || pane.terminal_id !== terminalId) {
		return undefined;
	}
	return pane;
}
