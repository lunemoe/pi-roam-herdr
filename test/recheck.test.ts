import assert from "node:assert/strict";
import { it } from "node:test";
import { earlierRuns } from "../recheck.ts";
import type { RunInfo } from "../types.ts";

it("compares only the three previous results for an exact command and launch folder", () => {
	const run = (n: number): RunInfo => ({
		id: `run-${n}`,
		command: "npm test",
		cwd: "/repo",
		startedAt: n,
		exitCode: 1,
		state: "completed",
		output: "",
		skipped: 0,
	});
	const items = [
		run(0),
		run(2),
		run(1),
		run(3),
		{ ...run(4), cwd: "/other" },
		{ ...run(5), command: "npm test --all" },
		{ ...run(6), exitCode: null },
		run(7),
		run(8),
	];
	assert.deepEqual(
		earlierRuns(items, run(7)).map((r) => r.id),
		["run-3", "run-2", "run-1"],
	);
	assert.deepEqual(earlierRuns(items, { ...run(7), cwd: undefined }), []);
});
