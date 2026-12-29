// Owner-only operations for failure evidence and linked rechecks, scoped to one session conversation.

import { randomBytes } from "node:crypto";
import { sharedSnapshot } from "./herdr-cli.ts";
import { freshPane, PANE_ID } from "./identity.ts";
import { MAX_RECHECK_CHECKS, RECHECK_ID, type RecheckCase, type RecheckCheck, runEvidence } from "./recheck-model.ts";
import { createRecheck, listRechecks, type RecheckScope, removeRecheck, updateRecheck } from "./recheck-store.ts";
import { recentRuns } from "./runner.ts";
import type { RunInfo } from "./types.ts";

const RUN_ID = /^run-[a-zA-Z0-9]{1,64}$/;

function text(value: unknown, limit: number): string {
	if (typeof value !== "string" || !value.trim() || value.length > limit || value.includes("\0"))
		throw new Error("herdr: invalid recheck field");
	return value;
}

function caseId(value: unknown): string {
	if (typeof value !== "string" || !RECHECK_ID.test(value)) throw new Error("herdr: invalid recheck ID");
	return value;
}

/** Record a confirmed failed run as the case's failure evidence. No output beyond bounded key errors is kept. */
export async function recordFailure(scope: RecheckScope, shell: string, run: RunInfo): Promise<RecheckCase> {
	if (run.exitCode === null) throw new Error("herdr: only a run with a confirmed exit code can be recorded");
	if (run.exitCode === 0) throw new Error("herdr: record a failed run, not a successful one");
	if (!run.cwd) throw new Error("herdr: the failed run has no recorded launch folder");
	if (!run.command.trim()) throw new Error("herdr: the failed run has no command");
	const existing = await listRechecks(scope);
	if (existing.some((item) => item.failure.runId === run.id)) throw new Error("herdr: this run is already recorded");
	const now = Date.now();
	const item: RecheckCase = {
		id: `chk-${randomBytes(8).toString("hex")}`,
		session: scope.session,
		conversation: scope.conversation,
		shell,
		createdAt: now,
		updatedAt: now,
		failure: runEvidence(run, shell, now),
		checks: [],
	};
	await createRecheck(scope, item);
	return item;
}

/** Link a later confirmed run as a recheck of the original failure. Any new check needs a fresh owner decision. */
export async function linkRecheckRun(
	scope: RecheckScope,
	id: string,
	shell: string,
	run: RunInfo,
): Promise<RecheckCase> {
	const valid = caseId(id);
	if (run.exitCode === null) throw new Error("herdr: only a run with a confirmed exit code can be linked");
	const current = (await listRechecks(scope)).find((item) => item.id === valid);
	if (!current) throw new Error("herdr: recheck record unavailable");
	if (run.id === current.failure.runId) throw new Error("herdr: the original failure cannot be its own recheck");
	if (run.startedAt < current.failure.startedAt)
		throw new Error("herdr: only a run started after the failure can be linked as a recheck");
	const now = Date.now();
	const check: RecheckCheck = { ...runEvidence(run, shell, now), linkedAt: now };
	return updateRecheck(scope, valid, (item) => {
		if (item.checks.length >= MAX_RECHECK_CHECKS)
			throw new Error(`herdr: at most ${MAX_RECHECK_CHECKS} rechecks may be linked to one record`);
		if (item.checks.some((entry) => entry.runId === run.id))
			throw new Error("herdr: this run is already linked to the record");
		item.checks.push(check);
		delete item.decision;
	});
}

/** Only the owner confirms that the original problem is resolved, and only after a passing latest recheck. */
export async function acceptRecheck(scope: RecheckScope, id: string): Promise<RecheckCase> {
	const valid = caseId(id);
	return updateRecheck(scope, valid, (item) => {
		const last = item.checks.at(-1);
		if (!last) throw new Error("herdr: link a passing recheck before confirming the problem resolved");
		if (last.exitCode !== 0) throw new Error("herdr: only a passing latest recheck can be confirmed");
		item.decision = { kind: "accepted", at: Date.now(), checkRunId: last.runId };
	});
}

export async function reopenRecheck(scope: RecheckScope, id: string): Promise<RecheckCase> {
	const valid = caseId(id);
	return updateRecheck(scope, valid, (item) => {
		delete item.decision;
	});
}

export async function deleteRecheck(scope: RecheckScope, id: string): Promise<void> {
	await removeRecheck(scope, caseId(id));
}

type Resolved = { shell: string; run: RunInfo };

/** Resolve one run through the live shell identity; never accept pane, session or run facts from the body alone. */
async function resolveRun(scope: RecheckScope, body: Record<string, unknown>): Promise<Resolved> {
	const paneId = body.pane;
	const terminal = body.terminal;
	const runId = body.runId;
	if (typeof paneId !== "string" || !PANE_ID.test(paneId)) throw new Error("herdr: invalid recheck pane");
	if (typeof terminal !== "string" || !terminal || terminal.length > 1024 || terminal.includes("\0"))
		throw new Error("herdr: invalid recheck terminal");
	if (typeof runId !== "string" || !RUN_ID.test(runId)) throw new Error("herdr: invalid recheck run ID");
	if (process.env.PI_HERDR_MACHINE?.trim()) throw new Error("herdr: recheck records require a local session shell");
	const pane = freshPane(await sharedSnapshot(5000), paneId, terminal);
	if (!pane?.tokens?.pi_roam_session || !pane.tokens.pi_roam_shell)
		throw new Error("herdr: recheck requires a session shell");
	if (pane.tokens.pi_roam_session !== scope.session) throw new Error("herdr: run belongs to another session");
	const run = (await recentRuns(pane)).find((item) => item.id === runId);
	if (!run) throw new Error("herdr: run unavailable in this shell");
	if (run.conversation && run.conversation !== scope.conversation)
		throw new Error("herdr: run belongs to another conversation");
	return { shell: pane.tokens.pi_roam_shell, run };
}

/** Handle one owner POST for a recheck record. */
export async function ownerRecheck(body: Record<string, unknown>): Promise<RecheckCase | { removed: string }> {
	const scope: RecheckScope = {
		session: text(body.session, 256),
		conversation: text(body.conversation, 256),
	};
	const action = body.action;
	if (action === "record" || action === "link") {
		const id = action === "link" ? caseId(body.caseId) : "";
		const { shell, run } = await resolveRun(scope, body);
		return action === "record" ? recordFailure(scope, shell, run) : linkRecheckRun(scope, id, shell, run);
	}
	if (action === "accept") return acceptRecheck(scope, caseId(body.caseId));
	if (action === "reopen") return reopenRecheck(scope, caseId(body.caseId));
	if (action === "delete") {
		const id = caseId(body.caseId);
		await deleteRecheck(scope, id);
		return { removed: id };
	}
	throw new Error("herdr: invalid recheck action");
}
