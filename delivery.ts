import { assertAgentWrite } from "./control.ts";
import {
	canDispatch,
	type Delivery,
	type DeliveryNote,
	type DeliveryScope,
	liveStatus,
	phase,
	sameGrant,
} from "./delivery-model.ts";
import { createDelivery, listDeliveries, removeUnsentDelivery, updateDelivery } from "./delivery-store.ts";
import { herdrSnapshot } from "./herdr-cli.ts";
import { promptLinkApproved, readLinks } from "./link-store.ts";
import { linkedPane } from "./navigation.ts";
import { launchAgentPrompt, withAgentLock } from "./pane-input.ts";
import { scopedSnapshot } from "./scope.ts";
import { withTerminalWriteLock } from "./shell-open-lock.ts";
import type { HerdrSnapshot, TerminalLink } from "./types.ts";

function required(value: unknown, limit: number): string {
	if (typeof value !== "string" || !value.trim() || value.length > limit || value.includes("\0"))
		throw new Error("herdr: invalid task field");
	return value;
}
function id(value: unknown): string {
	if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(value)) throw new Error("herdr: invalid task ID");
	return value;
}
const unavailable = () => new Error("herdr: task or original prompt permission unavailable");

// An explicit grant is required for tracked tasks even with global access. Never trust links from a native snapshot.
export async function deliveryGrant(scope: DeliveryScope, terminal: string | undefined, since: number | undefined) {
	const link = (await readLinks()).find(
		(l) =>
			l.session === scope.session &&
			l.conversation === scope.conversation &&
			l.terminal === terminal &&
			l.prompt &&
			l.agent &&
			l.name,
	);
	if (!link || (since !== undefined && link.since !== since)) throw unavailable();
	return link;
}
async function active(snapshot: HerdrSnapshot, link: TerminalLink) {
	const pane = linkedPane(snapshot, link);
	if (!pane || !(await promptLinkApproved(link, pane))) throw unavailable();
	return pane;
}

/** Dispatch exactly one prompt. Criteria stay in Pi, only text goes to Herdr. */
export async function dispatchDelivery(
	link: TerminalLink,
	paneId: string,
	request: { taskId: unknown; text: unknown; criteria: unknown },
	by: DeliveryNote["by"],
	wait?: { ms: number; until?: string },
) {
	const task: Delivery = {
		taskId: id(request.taskId),
		text: required(request.text, 8192),
		criteria: required(request.criteria, 1024),
		created: Date.now(),
		link,
		by,
		submission: "uncertain",
		notes: [],
	};
	const started = await withAgentLock({ pane: paneId, terminal: link.terminal }, "prompt", undefined, async () => {
		const snapshot = await herdrSnapshot();
		const scoped = await scopedSnapshot(snapshot, link.session, link.conversation, "prompt", link.terminal);
		const pane = process.env.PI_HERDR_SCOPE === "all" ? await active(snapshot, link) : linkedPane(scoped, link);
		if (
			!pane ||
			pane.pane_id !== paneId ||
			(process.env.PI_HERDR_SCOPE !== "all" && !scoped.links?.some((l) => sameGrant(l, link)))
		)
			throw unavailable();
		if (!canDispatch(liveStatus(snapshot, pane)))
			throw new Error("herdr: check the agent screen. Tracked prompts require idle or done");
		await createDelivery(task);
		try {
			// The ledger lock may have waited. Recheck process, readiness and takeover just before native handoff.
			const final = await herdrSnapshot();
			const target = await active(final, link);
			if (target.pane_id !== paneId || !canDispatch(liveStatus(final, target))) throw unavailable();
			await assertAgentWrite(target, "prompt");
			const args = ["agent", "prompt", paneId, task.text];
			if (wait) {
				args.push("--wait");
				if (wait.until) args.push("--until", wait.until);
				args.push("--timeout", String(wait.ms));
			}
			return { pane: target, pending: launchAgentPrompt(args, wait ? wait.ms + 10000 : 20000) };
		} catch (error) {
			// Refused before any native prompt started: keep the reason and never leave a false uncertain receipt.
			await removeUnsentDelivery(link, task.taskId).catch(() => {});
			throw error;
		}
	});
	try {
		const result = await started.pending;
		await updateDelivery(link, task.taskId, (t) => {
			t.submission = "sent";
		});
		return { pane: started.pane, result, taskId: task.taskId };
	} catch {
		throw new Error(
			`herdr: submission or wait uncertain for ${task.taskId}. Check delivery and peek before any retry`,
		);
	}
}

type Entry = { taskId: unknown; kind?: unknown; note?: unknown; revision?: unknown; created?: unknown };
function record(scope: DeliveryScope, input: Entry, by: DeliveryNote["by"]) {
	return updateDelivery(scope, id(input.taskId), (task) => {
		const { kind } = input;
		if (
			kind !== "blocked" &&
			kind !== "reported" &&
			kind !== "evidence" &&
			kind !== "verified" &&
			kind !== "rejected"
		)
			throw new Error("herdr: invalid record");
		if (task.notes.length !== input.revision || task.created !== input.created)
			throw new Error("herdr: task changed. Read it again before updating");
		if (phase(task) === "verified") throw new Error("herdr: already verified");
		if (kind === "verified" || kind === "rejected") {
			if (by !== "owner") throw new Error("herdr: only an owner can verify or request changes");
			if (phase(task) !== "evidence") throw new Error("herdr: review requires current delivery evidence");
		}
		if (task.notes.length >= (by === "pi" ? 14 : 16)) throw new Error("herdr: task note limit reached");
		task.notes.push({ kind, by, text: required(input.note, 2048), at: Date.now() });
	});
}

// This tool cannot send input, read arbitrary screens or issue a verdict. Review notes are private to owners.
export async function workerDelivery(scope: DeliveryScope, input: Entry) {
	const task = (await listDeliveries(scope)).find((t) => t.taskId === id(input.taskId));
	if (!task) throw unavailable();
	return withTerminalWriteLock(task.link.terminal, async () => {
		const snapshot = await herdrSnapshot();
		const pane = await active(snapshot, task.link);
		const current = input.kind === undefined ? task : await record(scope, input, "pi");
		return {
			pane,
			value: {
				taskId: task.taskId,
				created: task.created,
				revision: current.notes.length,
				criteria: task.criteria,
				agent: task.link.name!,
				status: liveStatus(snapshot, pane),
				submission: current.submission,
				phase: phase(current),
				notes: current.notes.filter((n) => n.by === "pi"),
			},
		};
	});
}

export function ownerScope(session: unknown, conversation: unknown) {
	return { session: required(session, 256), conversation: required(conversation, 256) };
}
export async function ownerDelivery(body: Record<string, unknown>) {
	const scope = ownerScope(body.session, body.conversation);
	if (body.kind === "dispatch") {
		if (!Number.isSafeInteger(body.since)) throw unavailable();
		const link = await deliveryGrant(scope, required(body.terminal, 1024), body.since as number);
		await dispatchDelivery(
			link,
			required(body.pane, 128),
			{ taskId: body.taskId, text: body.text, criteria: body.criteria },
			"owner",
		);
	} else {
		// Reviews belong to the saved evidence, even when the original terminal has since closed.
		await record(scope, { ...body, taskId: body.taskId }, "owner");
	}
}

/** Revalidate only the conversation's prompt grants while the owner has the task list expanded. */
export async function ownerDeliveries(scope: DeliveryScope) {
	const tasks = await listDeliveries(scope);
	const grants = (await readLinks()).filter(
		(l) => l.session === scope.session && l.conversation === scope.conversation && l.prompt,
	);
	if (!grants.length) return { tasks, live: [] };
	const snapshot = await herdrSnapshot(5000).catch(() => undefined);
	if (!snapshot) return { tasks, live: [] };
	const live = await Promise.all(
		grants.map(async (link) => {
			const pane = linkedPane(snapshot, link);
			return pane && (await promptLinkApproved(link, pane)) ? link : undefined;
		}),
	);
	return { tasks, live: live.filter(Boolean) };
}
