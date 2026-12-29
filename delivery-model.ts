import type { HerdrPane, HerdrSnapshot, TerminalLink } from "./types.ts";

export type DeliveryScope = Pick<TerminalLink, "session" | "conversation">;
export type DeliveryNote = {
	kind: "blocked" | "reported" | "evidence" | "verified" | "rejected";
	by: "owner" | "pi";
	text: string;
	at: number;
};
export type Delivery = {
	taskId: string;
	link: TerminalLink;
	text: string;
	criteria: string;
	created: number;
	by: DeliveryNote["by"];
	// Write ahead of native submission. A timeout/crash leaves an ambiguous receipt, never a reason to resubmit.
	submission: "uncertain" | "sent";
	notes: DeliveryNote[];
};
export function phase(task: Delivery) {
	return task.notes.at(-1)?.kind ?? task.submission;
}
export function liveStatus(snapshot: HerdrSnapshot, pane: HerdrPane) {
	const row = snapshot.agents?.find(
		(a) => a.pane_id === pane.pane_id && (!a.terminal_id || a.terminal_id === pane.terminal_id),
	);
	if (row?.agent_status && pane.agent_status && row.agent_status !== pane.agent_status) return "unknown";
	return row?.agent_status ?? pane.agent_status ?? "unknown";
}
export function canDispatch(status: string) {
	return status === "idle" || status === "done";
}
export function sameGrant(a: TerminalLink, b: TerminalLink) {
	return (
		a.terminal === b.terminal &&
		a.since === b.since &&
		a.session === b.session &&
		a.conversation === b.conversation &&
		a.agent === b.agent &&
		a.name === b.name &&
		a.prompt === true &&
		b.prompt === true
	);
}
