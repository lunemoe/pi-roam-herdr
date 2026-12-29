import assert from "node:assert/strict";
import { it } from "node:test";
import { earlierRuns } from "../recheck.ts";
import {
	caseStatus,
	compareEvidence,
	errorLocations,
	type GitEvidence,
	keyErrors,
	linkCandidate,
	parseCases,
	parseGitEvidence,
	type RecheckCase,
	runEvidence,
} from "../recheck-model.ts";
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

it("keeps bounded key error lines and only explicit path:line locations", () => {
	const output = [
		"compiling project",
		"src/typed.ts(3,1): error TS2322: Type is not assignable",
		"Error: expected 2",
		"    at verify (/repo/src/check.ts:14:9)",
		"    at run (/repo/node_modules/dep/index.js:2:1)",
		"plain trailing line",
		"see /work/bare.ts for context",
		"done",
	].join("\n");
	const errors = keyErrors(output);
	assert.ok(errors.length <= 5);
	assert.ok(errors.some((line) => line.includes("TS2322")));
	assert.ok(errors.some((line) => line.includes("Error: expected 2")));
	assert.ok(errors.some((line) => line.includes("/repo/src/check.ts:14:9")));
	const locations = errorLocations(errors);
	assert.deepEqual(locations, [
		{ path: "src/typed.ts", line: 3 },
		{ path: "/repo/src/check.ts", line: 14 },
		{ path: "/repo/node_modules/dep/index.js", line: 2 },
	]);
	// A bare path without a line is never a jump target, and an empty output has no evidence.
	assert.deepEqual(errorLocations(keyErrors("Error at /work/bare.ts")), []);
	assert.deepEqual(keyErrors("   \n"), []);
	assert.deepEqual(errorLocations([]), []);
});

const git = (over: Partial<Extract<GitEvidence, { state: "repo" }>> = {}): GitEvidence => ({
	state: "repo",
	worktree: "/repo",
	branch: "main",
	commit: "a".repeat(40),
	dirty: false,
	statusDigest: "status-1",
	observedAt: 1000,
	...over,
});

const run = (over: Partial<RunInfo> = {}): RunInfo => ({
	id: "run-fail",
	command: "npm test",
	cwd: "/repo",
	startedAt: 1000,
	finishedAt: 1100,
	exitCode: 1,
	state: "completed",
	output: "Error: boom\n    at check (/repo/src/app.ts:12:4)\n",
	skipped: 0,
	...over,
});

it("builds run evidence without copying full output and marks missing git explicitly", () => {
	const evidence = runEvidence(run(), "sh", 2000);
	assert.equal(evidence.exitCode, 1);
	assert.deepEqual(evidence.errors, ["Error: boom", "    at check (/repo/src/app.ts:12:4)"]);
	assert.deepEqual(evidence.locations, [{ path: "/repo/src/app.ts", line: 12 }]);
	assert.deepEqual(evidence.git, { state: "unavailable", reason: "not-recorded", observedAt: 2000 });
	const withGit = runEvidence(run({ git: git() }), "sh", 2000);
	assert.deepEqual(withGit.git, git());
});

it("compares snapshots factually and never turns unknown git state into no change", () => {
	const base = runEvidence(run({ git: git() }), "sh", 2000);
	const same = runEvidence(run({ id: "run-pass", exitCode: 0, git: git() }), "sh", 3000);
	assert.deepEqual(compareEvidence(base, same), {
		cwdChanged: false,
		git: { state: "same", dirty: false, contentUnverified: false },
	});
	const dirtyBase = runEvidence(run({ git: git({ dirty: true, statusDigest: "dirty-1" }) }), "sh", 2000);
	const dirtySame = runEvidence(
		run({ id: "run-pass", exitCode: 0, git: git({ dirty: true, statusDigest: "dirty-1" }) }),
		"sh",
		3000,
	);
	assert.deepEqual(compareEvidence(dirtyBase, dirtySame).git, {
		state: "same",
		dirty: true,
		contentUnverified: true,
	});
	const changed = runEvidence(
		run({
			id: "run-pass",
			exitCode: 0,
			cwd: "/repo/sub",
			git: git({ worktree: "/other", branch: "fix", commit: "b".repeat(40), dirty: true, statusDigest: "dirty-2" }),
		}),
		"sh",
		4000,
	);
	assert.deepEqual(compareEvidence(base, changed), {
		cwdChanged: true,
		git: { state: "changed", worktree: true, branch: true, commit: true, workingTree: true },
	});
	const unknown = compareEvidence(base, runEvidence(run({ id: "run-pass", exitCode: 0 }), "sh", 3000));
	assert.deepEqual(unknown, {
		cwdChanged: false,
		git: { state: "unknown", failureReason: null, checkReason: "not-recorded" },
	});
	const notRepoBase = runEvidence(
		run({ git: { state: "unavailable", reason: "not-repo", observedAt: 1000 } }),
		"sh",
		2000,
	);
	const notRepoCheck = runEvidence(
		run({ id: "run-pass", exitCode: 0, git: { state: "unavailable", reason: "not-repo", observedAt: 3000 } }),
		"sh",
		3000,
	);
	assert.deepEqual(compareEvidence(notRepoBase, notRepoCheck).git, {
		state: "unknown",
		failureReason: "not-repo",
		checkReason: "not-repo",
	});
});

function makeCase(over: Partial<RecheckCase> = {}): RecheckCase {
	const failure = runEvidence(run({ git: git() }), "sh", 2000);
	return {
		id: "chk-0123456789abcdef",
		session: "session:one",
		conversation: "1",
		shell: "sh",
		createdAt: 2000,
		updatedAt: 2000,
		failure,
		checks: [],
		...over,
	};
}

it("keeps passing rechecks and owner acceptance separate, and never revives an old acceptance", () => {
	const item = makeCase();
	assert.equal(caseStatus(item), "awaiting");
	const passed = { ...runEvidence(run({ id: "run-pass", exitCode: 0 }), "sh", 3000), linkedAt: 3000 };
	assert.equal(caseStatus({ ...item, checks: [passed] }), "recheck-passed");
	const failed = { ...runEvidence(run({ id: "run-fail-2", exitCode: 2 }), "sh", 4000), linkedAt: 4000 };
	assert.equal(caseStatus({ ...item, checks: [passed, failed] }), "recheck-failed");
	const accepted: RecheckCase = {
		...item,
		checks: [passed],
		decision: { kind: "accepted", at: 5000, checkRunId: "run-pass" },
	};
	assert.equal(caseStatus(accepted), "accepted");
	assert.equal(
		caseStatus({
			...accepted,
			checks: [passed, { ...runEvidence(run({ id: "run-pass-2", exitCode: 0 }), "sh", 6000), linkedAt: 6000 }],
		}),
		"recheck-passed",
	);
});

it("offers only later confirmed runs as recheck candidates", () => {
	const item = makeCase();
	assert.equal(linkCandidate(item, run({ id: "run-fail", startedAt: 900, exitCode: 0 })), false);
	assert.equal(linkCandidate(item, { ...run({ id: "run-a" }), startedAt: 999, exitCode: 0 }), false);
	assert.equal(linkCandidate(item, { ...run({ id: "run-a" }), startedAt: 1000, exitCode: null }), false);
	assert.equal(linkCandidate(item, { ...run({ id: "run-a" }), startedAt: 1000, exitCode: 0 }), true);
	const linked = { ...runEvidence(run({ id: "run-a", exitCode: 0 }), "sh", 3000), linkedAt: 3000 };
	assert.equal(linkCandidate({ ...item, checks: [linked] }, run({ id: "run-a" })), false);
});

it("parses only well-formed cases and validates git snapshots", () => {
	assert.deepEqual(
		parseGitEvidence({ state: "repo", worktree: "", dirty: false, statusDigest: "x", observedAt: 1 }),
		undefined,
	);
	assert.deepEqual(parseGitEvidence({ state: "unavailable", reason: "made-up", observedAt: 1 }), undefined);
	assert.deepEqual(parseGitEvidence(git()), git());
	const item = makeCase();
	const parsed = parseCases([item]);
	assert.equal(parsed.length, 1);
	assert.deepEqual(parsed[0], item);
	assert.deepEqual(parseCases([{ ...item, id: "bad" }, { ...item, checks: "no" }, null]), []);
	const badGit = parseCases([{ ...item, failure: { ...item.failure, git: { state: "repo", worktree: 5 } } }]);
	assert.equal(badGit.length, 1);
	assert.equal(badGit[0].failure.git, undefined);
});
