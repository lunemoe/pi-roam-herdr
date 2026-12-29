// Pure long-task notice rules: ready/unknown states, exit 130, thresholds, dedupe and content without output.
import assert from "node:assert/strict";
import { it } from "node:test";
import {
	cleanName,
	createSeenLog,
	failedRun,
	formatSpan,
	noticeContent,
	noticeKey,
	notifyWanted,
	runDuration,
	runOutcome,
} from "../notify.ts";
import { HerdrNotify, notifyDefaults, readNotify } from "../settings.ts";

const run = (over: Partial<Parameters<typeof runOutcome>[0]>) => ({
	id: "run-1",
	state: "completed" as const,
	startedAt: 1_000,
	finishedAt: 1_000 + 45_000,
	exitCode: 0,
	...over,
});

it("maps ready and unknown to notices without false failures", () => {
	assert.equal(runOutcome(run({ state: "ready", exitCode: 130 })), "stopped");
	assert.equal(runOutcome(run({ state: "completed", exitCode: 130 })), "stopped");
	assert.equal(runOutcome(run({ state: "ready", exitCode: 0 })), "done");
	assert.equal(runOutcome(run({ state: "ready", exitCode: 2 })), "failed");
	assert.equal(runOutcome(run({ state: "unknown", exitCode: null })), undefined);
	assert.equal(runOutcome(run({ state: "interrupted", exitCode: 130 })), "stopped");
	assert.equal(runOutcome(run({ state: "running", exitCode: null })), undefined);
});

it("failedRun excludes exit 130 and unknown, keeps real failures", () => {
	assert.equal(failedRun({ id: "r", state: "ready", startedAt: 0, exitCode: 130 }), false);
	assert.equal(failedRun({ id: "r", state: "unknown", startedAt: 0, exitCode: 1 }), false);
	assert.equal(failedRun({ id: "r", state: "exited", startedAt: 0, exitCode: 0 }), true);
	assert.equal(failedRun({ id: "r", state: "completed", startedAt: 0, exitCode: 0 }), false);
	assert.equal(failedRun({ id: "r", state: "completed", startedAt: 0, exitCode: 3 }), true);
	assert.equal(failedRun({ id: "r", state: "interrupted", startedAt: 0, exitCode: 130 }), false);
});

it("notifies only long finished runs of enabled settings and dedupes per ending", () => {
	const settings = { enabled: true, seconds: 30, desktop: false };
	assert.equal(notifyWanted(run({}), settings), true);
	assert.equal(notifyWanted(run({ finishedAt: 1_000 + 29_999 }), settings), false);
	assert.equal(notifyWanted(run({ state: "unknown", exitCode: null }), settings), false);
	assert.equal(notifyWanted(run({}), { ...settings, enabled: false }), false);
	assert.equal(runDuration(run({ finishedAt: undefined })), undefined);
	const log = createSeenLog(2);
	const key = noticeKey(run({ state: "ready", exitCode: null }));
	// Same run in its next state is still the same key: ready -> completed notifies once.
	assert.equal(key, noticeKey(run({ state: "completed", exitCode: 0 })));
	assert.equal(log.first(key), true);
	assert.equal(log.first(key), false);
	assert.equal(notifyWanted(run({ state: "completed", exitCode: 130 }), settings), false);
	log.first("b");
	log.first("c");
	assert.equal(log.has(key), false);
	assert.equal(log.size, 2);
});

it("notice content carries shell name, outcome and span only, never output", () => {
	const text = noticeContent(
		{ name: "build\nrm -rf", outcome: "failed", durationMs: 125_000, exitCode: 2, id: "run-9" },
		{ done: "Finished", failed: "Failed" },
	);
	assert.deepEqual(text, { title: "Herdr · build rm -rf", body: "Failed · 2m 5s · 2", tag: "herdr-run-9" });
	assert.equal(formatSpan(45_000), "45s");
	assert.equal(formatSpan(3_600_000), "1h");
	assert.equal(cleanName("x".repeat(120)).length, 80);
});

it("reads notify settings with defaults and bounds", () => {
	assert.equal(HerdrNotify.name, "zero.herdr.notify");
	assert.deepEqual(readNotify(undefined), notifyDefaults);
	assert.deepEqual(readNotify({ enabled: false, seconds: 99, desktop: true }), {
		enabled: false,
		seconds: 99,
		desktop: true,
	});
	assert.deepEqual(readNotify({ seconds: 1, desktop: "yes" }), { enabled: true, seconds: 30, desktop: false });
});
