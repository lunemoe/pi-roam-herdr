import type { HerdrPane } from "./types.ts";

type Run = NonNullable<HerdrPane["lastRun"]>;

export function awaitsCollection(run: Run) {
	if (run.discarded) return false;
	if (run.state === "ready") return run.uncollected !== false;
	return run.state === "interrupted" && run.uncollected === true;
}

export function elapsedMs(run: Run, now: number) {
	const end = run.finishedAt ?? (run.state === "running" || run.state === "pending" ? now : undefined);
	return end === undefined ? undefined : Math.max(0, end - run.startedAt);
}

export function formatDuration(ms: number) {
	if (ms < 1000) return `${ms} ms`;
	const seconds = Math.round(ms / 100) / 10;
	if (seconds < 60) return `${seconds.toFixed(1)} s`;
	return `${Math.floor(Math.round(seconds) / 60)}m ${Math.round(seconds) % 60}s`;
}

/** List reports the caller's relationship to a run without disclosing conversation IDs or content. */
export function jobProgress(run: Run, conversation: string, now: number) {
	const durationMs = elapsedMs(run, now);
	return {
		source: !run.conversation ? "unknown" : run.conversation === conversation ? "self" : "other",
		awaitingCollection: awaitsCollection(run),
		...(durationMs === undefined ? {} : { durationMs }),
	};
}
