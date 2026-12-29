// Long-task completion and failure notices: pure rules and a bounded seen-log. Browser-safe: no React, no Node imports.

import type { NotifySettings } from "./settings.ts";
import type { RunInfo } from "./types.ts";

/** The parts of a run the notice rules need. Output and command are deliberately absent: notices never carry them. */
export type RunLike = Pick<RunInfo, "id" | "state" | "startedAt" | "finishedAt" | "exitCode">;
export type Outcome = "done" | "failed" | "stopped";

/**
 * How a run ended. `pending`/`running` and `unknown` have no usable outcome; `interrupted` and exit code 130
 * (interrupted by signal) are a stop, never a failure and never a notice. `ready` (ended, awaiting collection)
 * counts as done unless its exit code says it failed.
 */
export function runOutcome(run: RunLike): Outcome | undefined {
	if (run.state === "pending" || run.state === "running") return undefined;
	if (run.state === "unknown") return undefined;
	if (run.state === "interrupted" || run.exitCode === 130) return "stopped";
	const failed = run.state === "exited" || (run.exitCode !== null && run.exitCode !== 0);
	return failed ? "failed" : "done";
}

/** A run's wall time in milliseconds; `undefined` until it has a finish time. */
export function runDuration(run: RunLike) {
	if (run.finishedAt === undefined) return undefined;
	return Math.max(0, run.finishedAt - run.startedAt);
}

/**
 * A run that ended as a failure. Interrupted runs are the person stopping it; exit 130 (interrupted by signal) and an
 * `unknown` status (tracking was lost; the command may still await collection) are never reported as failed.
 */
export function failedRun(run: RunLike) {
	if (run.state === "interrupted" || run.state === "unknown") return false;
	if (run.exitCode === 130) return false;
	return run.state === "exited" || (run.exitCode !== null && run.exitCode !== 0);
}

/** Whether this run should raise a long-task notice under `settings`. */
export function notifyWanted(run: RunLike, settings: NotifySettings) {
	if (!settings.enabled) return false;
	const outcome = runOutcome(run);
	if (outcome !== "done" && outcome !== "failed") return false;
	const ms = runDuration(run);
	return ms !== undefined && ms >= settings.seconds * 1000;
}

/**
 * Identity of one run for deduplication. Keyed by run id alone, so a run moving ready -> completed (or getting its
 * exit code a poll later) still notifies at most once.
 */
export function noticeKey(run: RunLike) {
	return run.id;
}

/** Bounded first-sighting set: `first(key)` is true once per key, oldest keys drop past `limit`. */
export function createSeenLog(limit = 512) {
	const seen = new Set<string>();
	return {
		first(key: string) {
			if (seen.has(key)) return false;
			seen.add(key);
			if (seen.size > limit) {
				const oldest = seen.values().next().value;
				if (oldest !== undefined) seen.delete(oldest);
			}
			return true;
		},
		has(key: string) {
			return seen.has(key);
		},
		clear() {
			seen.clear();
		},
		get size() {
			return seen.size;
		},
	};
}

/** One line, bounded: a shell name is the only free text a notice carries. */
export function cleanName(name: string) {
	const clean = name.replace(/[\r\n\t]+/g, " ").trim();
	return clean.length > 80 ? `${clean.slice(0, 79)}…` : clean || "Herdr";
}

/** Short human duration: 45s, 2m 5s, 1h 10m. */
export function formatSpan(ms: number) {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	const rest = seconds % 60;
	if (minutes < 60) return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	const restMinutes = minutes % 60;
	return restMinutes ? `${hours}h ${restMinutes}m` : `${hours}h`;
}

export type NoticeText = { readonly title: string; readonly body: string; readonly tag: string };

/** Title and body of a notice: shell name, outcome label, duration and failure code only; never command or output. */
export function noticeContent(
	run: {
		readonly name: string;
		readonly outcome: Exclude<Outcome, "stopped">;
		readonly durationMs: number;
		readonly exitCode: number | null;
		readonly id: string;
	},
	labels: { readonly done: string; readonly failed: string },
): NoticeText {
	const parts = [run.outcome === "failed" ? labels.failed : labels.done, formatSpan(run.durationMs)];
	if (run.outcome === "failed" && run.exitCode !== null) parts.push(String(run.exitCode));
	return { title: `Herdr · ${cleanName(run.name)}`, body: parts.join(" · "), tag: `herdr-${run.id}` };
}
