import assert from "node:assert/strict";
import { it } from "node:test";
import { countJobs, holdState, jobStatus, jobTime, sessionJobs, sessionTag } from "../session-jobs.ts";
import type { HerdrPane, HerdrSnapshot } from "../types.ts";

const now = 1_700_000_000_000;

function pane(id: string, session: string, shell: string, lastRun: HerdrPane["lastRun"], extra = {}) {
	return {
		pane_id: id,
		workspace_id: "w1",
		tab_id: "w1:t1",
		terminal_id: `t-${id}`,
		tokens: { pi_roam_session: session, pi_roam_shell: shell },
		lastRun,
		...extra,
	} satisfies HerdrPane;
}

const run = (state: NonNullable<HerdrPane["lastRun"]>["state"], exitCode: number | null, startedAt: number) => ({
	id: "run-abc",
	state,
	startedAt,
	finishedAt: state === "pending" || state === "running" ? undefined : startedAt + 5000,
	exitCode,
});

it("maps the new run states: ready is awaiting collection, exit 130 is not a failure, unknown is neither", () => {
	assert.equal(jobStatus(run("running", null, 1)), "running");
	assert.equal(jobStatus(run("pending", null, 1)), "pending");
	assert.equal(jobStatus(run("ready", 0, 1)), "ready");
	assert.equal(jobStatus(run("ready", 130, 1)), "stopped");
	assert.equal(jobStatus(run("ready", 2, 1)), "failed");
	assert.equal(jobStatus(run("unknown", null, 1)), "unknown");
	assert.equal(jobStatus(run("interrupted", 130, 1)), "stopped");
	assert.equal(jobStatus(run("exited", 1, 1)), "failed");
	assert.equal(jobStatus(run("completed", 0, 1)), "done");
	assert.equal(jobStatus(run("completed", 130, 1)), "stopped");
});

it("reads control state: live manual hold, unverified hold (null) and shared agent input", () => {
	assert.equal(holdState(pane("p1", "s1", "build", undefined), now), "auto");
	assert.equal(holdState(pane("p1", "s1", "build", undefined, { controlUntil: now + 1000 }), now), "manual");
	assert.equal(holdState(pane("p1", "s1", "build", undefined, { controlUntil: now - 1000 }), now), "auto");
	assert.equal(holdState(pane("p1", "s1", "build", undefined, { controlUntil: null }), now), "error");
});

it("lists this session's jobs alone or all Pi sessions' jobs, marking the source of other sessions", () => {
	const snapshot: HerdrSnapshot = {
		panes: [
			pane("p1", "session:mine", "build", run("running", null, now - 1000)),
			pane("p2", "session:other", "lint", run("exited", 2, now - 5000)),
			pane("p4", "session:other", "test", run("ready", 0, now - 3000)),
			pane("p5", undefined as never, "orphan", run("running", null, now - 100)),
			// A pane without a shell name or terminal id is not a session shell job.
			{ ...pane("p6", "session:mine", "", run("running", null, now)) },
			{ ...pane("p7", "session:mine", "bare", run("running", null, now)), terminal_id: undefined },
		],
	};
	const mine = sessionJobs(snapshot, "session:mine", "mine", now);
	assert.deepEqual(
		mine.map((job) => job.shell),
		["build"],
	);
	assert.ok(mine[0]?.mine);
	assert.equal(mine[0]?.sessionTag, "");
	const all = sessionJobs(snapshot, "session:mine", "all", now);
	assert.deepEqual(
		all.map((job) => job.shell),
		["test", "lint", "build"],
	);
	assert.equal(all[0]?.mine, false);
	assert.equal(all[0]?.sessionTag, "other");
	assert.equal(all[1]?.status, "failed", "the newest run of the other session's lint shell is shown");
	assert.equal(all[2]?.mine, true);
	assert.equal(all[2]?.sessionTag, "");
	const counts = countJobs(all);
	assert.deepEqual(counts, {
		total: 3,
		mine: 1,
		active: 1,
		problems: 1,
		ready: 1,
		unknown: 0,
		held: 0,
		holdErrors: 0,
	});
	assert.deepEqual(countJobs(mine), {
		total: 1,
		mine: 1,
		active: 1,
		problems: 0,
		ready: 0,
		unknown: 0,
		held: 0,
		holdErrors: 0,
	});
});

it("counts ready, unknown and control states without mixing them into failures", () => {
	const snapshot: HerdrSnapshot = {
		panes: [
			pane("p1", "s", "a", run("ready", 0, now), { controlUntil: now + 10_000 }),
			pane("p2", "s", "b", run("unknown", null, now), { controlUntil: null }),
			pane("p3", "s", "c", run("exited", 1, now)),
			pane("p4", "s", "d", run("ready", 130, now)),
		],
	};
	const entries = sessionJobs(snapshot, "s", "mine", now);
	assert.equal(entries[0]?.sessionTag, "");
	assert.deepEqual(countJobs(entries), {
		total: 4,
		mine: 4,
		active: 0,
		problems: 2,
		ready: 2,
		unknown: 1,
		held: 1,
		holdErrors: 1,
	});
});

it("tags a source session briefly and formats job time by day", () => {
	assert.equal(sessionTag("01a2c148-070f-7192-a128-30799c447fb4"), "9c447fb4");
	assert.equal(sessionTag("session:test"), "test");
	assert.ok(jobTime(run("completed", 0, now), now).length > 0);
	assert.ok(jobTime(run("completed", 0, now - 4 * 86_400_000), now).length > 0);
});
