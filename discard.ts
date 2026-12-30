import { assertAgentWrite, withCheckedPane } from "./control.ts";
import { shellsOf } from "./herdr-cli.ts";
import { activeEnv } from "./herdr-scope.ts";
import { PANE_ID } from "./identity.ts";
import { cleanupRemoteRun, remoteDiscardPending, remoteRunRoot } from "./remote-run.ts";
import { discardPending, shellStateDirectory } from "./runner.ts";
import { isShellName } from "./shell.ts";
import type { HerdrPane } from "./types.ts";

export type DiscardRequest = {
	pane: string;
	terminal: string;
	shell: string;
	session: string;
	runId: string;
	// Only the owner page can explicitly confirm a legacy result with no recorded origin.
	conversation: string | null;
};

export function validDiscard(value: unknown): value is DiscardRequest {
	if (!value || typeof value !== "object") return false;
	const { pane, terminal, shell, session, runId, conversation } = value as Partial<DiscardRequest>;
	return (
		typeof pane === "string" &&
		pane.length <= 128 &&
		PANE_ID.test(pane) &&
		typeof terminal === "string" &&
		terminal.length > 0 &&
		terminal.length <= 1024 &&
		!terminal.includes("\0") &&
		typeof shell === "string" &&
		isShellName(shell) &&
		typeof session === "string" &&
		/^[a-zA-Z0-9_:-]{1,128}$/.test(session) &&
		typeof runId === "string" &&
		/^run-[a-zA-Z0-9]{1,64}$/.test(runId) &&
		(conversation === null || (typeof conversation === "string" && /^[a-zA-Z0-9_:-]{1,128}$/.test(conversation)))
	);
}

export async function discardRun(request: DiscardRequest, caller: "agent" | "owner") {
	if (!validDiscard(request) || (caller === "agent" && !request.conversation))
		throw new Error("Discard requires an exact session shell and run ID");
	const { pane, terminal, shell, session, runId, conversation } = request;
	const identity = { pane_id: pane, terminal_id: terminal, tokens: { pi_roam_session: session } };
	const remote = Boolean(activeEnv().PI_HERDR_MACHINE?.trim());
	const verified = (commit: () => Promise<void>) =>
		withCheckedPane(pane, terminal, async (current, snapshot) => {
			const matches = shellsOf(snapshot, session).filter((p) => p.tokens?.pi_roam_shell === shell);
			if (matches.length !== 1 || matches[0] !== current)
				throw new Error("Herdr shell ownership changed or is ambiguous");
			if (caller === "agent") await assertAgentWrite(current, "discard");
			await commit();
		});
	if (remote) {
		const root = remoteRunRoot(identity);
		const result = await remoteDiscardPending(root, runId, conversation, verified);
		if (result.persisted)
			await cleanupRemoteRun(
				{ pane_id: pane, terminal_id: terminal } as HerdrPane,
				session,
				shell,
				result.record,
			).catch(() => {});
	} else {
		await discardPending(shellStateDirectory(identity), runId, conversation, verified);
	}
	return { runId, discarded: true };
}
