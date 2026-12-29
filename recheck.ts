import type { RunInfo } from "./types.ts";

/** Compare only earlier executions in the same shell, with an identical script and known launch directory. */
export function earlierRuns(runs: readonly RunInfo[], run: RunInfo) {
	if (!run.cwd || run.exitCode === null) return [];
	return runs
		.filter(
			(other) =>
				other.command === run.command &&
				other.cwd === run.cwd &&
				other.id !== run.id &&
				other.startedAt < run.startedAt &&
				other.exitCode !== null,
		)
		.sort((a, b) => b.startedAt - a.startedAt)
		.slice(0, 3);
}
