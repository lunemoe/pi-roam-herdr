// Pure rules for the session jobs overview: which jobs to show, how they ended, how control stands. Browser-safe:
// no React, no Node imports.

import { awaitsCollection } from "./job-progress.ts";
import { runRoute } from "./navigation.ts";
import { runOutcome } from "./notify.ts";
import type { HerdrPane, HerdrSnapshot } from "./types.ts";

export type JobRun = NonNullable<HerdrPane["lastRun"]>;
export type JobScope = "mine" | "all";
export type JobStatus = "pending" | "running" | "ready" | "unknown" | "failed" | "stopped" | "done";
export type HoldState = "auto" | "manual" | "error";

/** One shell's latest job, with where it came from, how it ended and who controls the shell. */
export type JobEntry = {
	readonly pane: HerdrPane;
	readonly shell: string;
	readonly run: JobRun;
	readonly target: string;
	/** The Pi session the shell belongs to (its token), never guessed for a shell without one. */
	readonly session: string;
	/** Whether the shell belongs to the session whose overview this is. */
	readonly mine: boolean;
	/** A short, non-secret tag of the source session for jobs of another session. */
	readonly sessionTag: string;
	readonly status: JobStatus;
	readonly active: boolean;
	readonly problem: boolean;
	/** When the latest job last changed: its finish time, else its start. */
	readonly at: number;
	readonly hold: HoldState;
	readonly holdUntil?: number;
};

export type JobCounts = {
	readonly total: number;
	readonly mine: number;
	readonly active: number;
	readonly problems: number;
	readonly ready: number;
	readonly unknown: number;
	readonly held: number;
	readonly holdErrors: number;
};

export const isActiveState = (state: string) => state === "pending" || state === "running";

/**
 * How a run's result reads. `ready` ended but awaits collection; exit 130 (interrupted by signal) is not a failure.
 * `unknown` lost tracking, so it is neither running nor failed. `exited` is always a failure.
 */
export function jobStatus(run: JobRun): JobStatus {
	if (run.state === "pending" || run.state === "running" || run.state === "unknown") return run.state;
	const outcome = runOutcome(run);
	if (outcome === "failed" || outcome === "stopped") return outcome;
	return run.state === "ready" ? "ready" : "done";
}

/** Who controls the shell: a live manual hold, an unverifiable hold (`null`), or shared agent input. */
export function holdState(pane: HerdrPane, now: number): HoldState {
	if (pane.controlUntil === null) return "error";
	if (typeof pane.controlUntil === "number" && pane.controlUntil > now) return "manual";
	return "auto";
}

/** A short tag of a session id: enough to tell sessions apart beside the shell name, never a name of its own. */
export function sessionTag(session: string) {
	const bare = session.replace(/^session:/, "");
	return bare.length > 10 ? bare.slice(-8) : bare;
}

/** The latest job of every shell that belongs to a Pi session, newest activity first. */
export function sessionJobs(
	snapshot: HerdrSnapshot | undefined,
	session: string,
	scope: JobScope,
	now: number,
): JobEntry[] {
	return (snapshot?.panes ?? [])
		.flatMap((pane): JobEntry[] => {
			const shell = pane.tokens?.pi_roam_shell;
			const source = pane.tokens?.pi_roam_session;
			const run = pane.lastRun;
			if (!shell || !source || !pane.terminal_id || !run) return [];
			const mine = source === session;
			if (scope === "mine" && !mine) return [];
			const status = jobStatus(run);
			const hold = holdState(pane, now);
			return [
				{
					pane,
					shell,
					run,
					target: runRoute(pane.terminal_id, run.id),
					session: source,
					mine,
					sessionTag: mine ? "" : sessionTag(source),
					status,
					active: isActiveState(status),
					problem: status === "failed" || status === "stopped",
					at: run.finishedAt ?? run.startedAt,
					hold,
					...(typeof pane.controlUntil === "number" && pane.controlUntil > now
						? { holdUntil: pane.controlUntil }
						: {}),
				},
			];
		})
		.sort((a, b) => b.at - a.at || b.run.startedAt - a.run.startedAt);
}

export function countJobs(entries: readonly JobEntry[]): JobCounts {
	let mine = 0;
	let active = 0;
	let problems = 0;
	let ready = 0;
	let unknown = 0;
	let held = 0;
	let holdErrors = 0;
	for (const job of entries) {
		if (job.mine) mine++;
		if (job.active) active++;
		if (awaitsCollection(job.run)) ready++;
		if (job.status === "unknown") unknown++;
		else if (job.problem) problems++;
		if (job.hold === "manual") held++;
		else if (job.hold === "error") holdErrors++;
	}
	return { total: entries.length, mine, active, problems, ready, unknown, held, holdErrors };
}

export type JobFilter = "all" | "active" | "ready" | "problems" | "unknown" | "done" | "discarded";

export function matchesJob(job: JobEntry, filter: JobFilter, query: string, source = "") {
	const needle = query.trim().toLowerCase();
	if (
		needle &&
		![job.shell, job.run.id, job.session, job.run.conversation, source].some((s) => s?.toLowerCase().includes(needle))
	)
		return false;
	switch (filter) {
		case "all":
			return true;
		case "active":
			return job.active;
		case "ready":
			return awaitsCollection(job.run);
		case "problems":
			return job.problem;
		case "discarded":
			return job.run.discarded === true;
		default:
			return job.status === filter;
	}
}

const CLOCK = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const STAMP = new Intl.DateTimeFormat(undefined, {
	month: "numeric",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
});

/** The job's clock time today, or date and time for an older job. */
export function jobTime(run: JobRun, now: number) {
	const at = run.finishedAt ?? run.startedAt;
	const date = new Date(at);
	const sameDay = new Date(now).toDateString() === date.toDateString();
	return (sameDay ? CLOCK : STAMP).format(date);
}
