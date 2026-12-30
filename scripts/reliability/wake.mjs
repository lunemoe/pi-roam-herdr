// Scenario: Pi Durable wake tasks for run({wake:true}) survive whole Pi server restarts and crashes,
// notify the originating conversation exactly once, never cross sessions, and stop when collected manually.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { IsolatedEnvironment, waitFor } from "./environment.mjs";
import { parseToolOutput } from "./model.mjs";

function alive(pid) {
	if (!pid || !/^[1-9]\d*$/.test(pid)) return false;
	try {
		process.kill(Number(pid), 0);
		return true;
	} catch {
		return false;
	}
}

async function runShellPid(env, runId) {
	const entries = await readdir(env.dirs.tmp).catch(() => []);
	for (const name of entries) {
		if (!name.startsWith("pi-herdr-")) continue;
		const started = join(env.dirs.tmp, name, runId, "started");
		const text = await readFile(started, "utf8").catch(() => "");
		if (text.trim()) return text.trim();
	}
	return "";
}

async function waitEntries(env, session, needle, timeout = 60000) {
	await waitFor(
		async () => {
			const page = await env.entries(session, 100).catch(() => undefined);
			return page && JSON.stringify(page.items).includes(needle);
		},
		{ timeout, interval: 200, label: `entry ${needle} in ${session}` },
	);
}

async function wakeInputCount(env, session, runId) {
	const page = await env.entries(session, 100);
	return (page.items ?? []).filter(
		(item) =>
			item?.kind === "pi.harness.input" &&
			item?.data?.author?.kind === "plugin" &&
			item?.data?.author?.plugin === "pi-roam-herdr" &&
			JSON.stringify(item).includes(runId),
	).length;
}

async function entriesMention(env, session, needle) {
	const page = await env.entries(session, 100);
	return JSON.stringify(page.items ?? []).includes(needle);
}

function wakePlanCode(runId) {
	return (
		'const r = await tools.zero__herdr__tools__run({shell:"build", collect:' +
		JSON.stringify(runId) +
		", timeout:20}); return { runId: r.runId, exitCode: r.exitCode, output: r.output, timedOut: r.timedOut };"
	);
}

export async function scenarioWake(model) {
	const env = new IsolatedEnvironment({ name: "wake-restart", modelUrl: model.url, label: "wake" });
	const evidence = [];
	try {
		await env.start();
		const sessionA = await env.createSession("Wake A");
		const sessionB = await env.createSession("Wake B");
		const home = env.dirs.home;
		const wakeStart = (prefix, pause = 8, openShell = false) => {
			const lines = [];
			if (openShell) {
				lines.push(
					'const o = await tools.zero__herdr__tools__open({name:"build", cwd:' + JSON.stringify(home) + "});",
				);
			}
			lines.push(
				'const r = await tools.zero__herdr__tools__run({shell:"build", command:"echo ' +
					prefix +
					"-start; /usr/bin/sleep " +
					pause +
					"; echo " +
					prefix +
					'-end", timeout:1, wake:true});',
			);
			lines.push(
				"return { runId: r.runId, watching: r.watching, timedOut: r.timedOut, output: r.output, exitCode: r.exitCode };",
			);
			return lines.join("\n");
		};

		// Graceful whole-server restart while the job runs; Durable wake resumes without any new user prompt.
		const first = await env.runScript(model, sessionA, wakeStart("wake-a", 8, true), { prefix: "wakeA" });
		assert.equal(first.value.watching, true, JSON.stringify(first.value));
		assert.equal(first.value.timedOut, true);
		assert.equal(first.value.output, "wake-a-start\n");
		const runIdA = first.value.runId;
		const jobPidA = await runShellPid(env, runIdA);
		assert.equal(alive(jobPidA), true, "wake test job is running");
		model.wakePlan(runIdA, wakePlanCode(runIdA));
		const workersStarted = env.workerPids();
		assert.ok(workersStarted.length > 0, "a real session worker is running");
		await env.stopPi();
		for (const pid of workersStarted) assert.equal(alive(String(pid)), false, "old worker stopped");
		assert.equal(alive(jobPidA), true, "Bash job survives graceful server stop");
		await env.startPi();
		const rawA = await model.waitWakeResult(runIdA, 60000);
		const valueA = parseToolOutput(rawA);
		assert.equal(valueA.runId, runIdA, JSON.stringify(valueA));
		assert.equal(valueA.exitCode, 0);
		assert.equal(valueA.output, "wake-a-start\nwake-a-end\n");
		await waitEntries(env, sessionA, "wake-done:" + runIdA, 30000);
		assert.equal(model.wakeEvents.filter((event) => event.runId === runIdA).length, 1);
		assert.equal(await wakeInputCount(env, sessionA, runIdA), 1, "exactly one plugin wake input in session A");
		assert.equal(await entriesMention(env, sessionB, runIdA), false, "session B never sees A's wake");
		evidence.push({
			step: "graceful server restart wake recovery",
			runIdA,
			jobPidA,
			oldWorkers: workersStarted,
			newWorkers: env.workerPids(),
			wakeEvents: model.wakeEvents.filter((event) => event.runId === runIdA).length,
		});

		// A completed wake task does not notify again after another whole-server restart.
		await env.stopPi();
		await env.startPi();
		await delay(2500);
		assert.equal(model.wakeEvents.filter((event) => event.runId === runIdA).length, 1, "no duplicate wake");
		assert.equal(await wakeInputCount(env, sessionA, runIdA), 1, "no duplicate wake input entry");
		evidence.push({ step: "no duplicate wake after second restart", runIdA });

		// Crash the whole Pi server with wake jobs running in two sessions at once.
		const scriptA = await env.beginScript(model, sessionA, wakeStart("crash-a", 8), { prefix: "wakeA2" });
		const scriptB = await env.beginScript(model, sessionB, wakeStart("crash-b", 8, true), { prefix: "wakeB2" });
		const [startedA, startedB] = await Promise.all([
			scriptA.value().then(async (value) => {
				await scriptA.done();
				return value;
			}),
			scriptB.value().then(async (value) => {
				await scriptB.done();
				return value;
			}),
		]);
		assert.equal(startedA.watching, true, JSON.stringify(startedA));
		assert.equal(startedB.watching, true, JSON.stringify(startedB));
		const crashRunA = startedA.runId;
		const crashRunB = startedB.runId;
		const crashPidA = await runShellPid(env, crashRunA);
		const crashPidB = await runShellPid(env, crashRunB);
		assert.equal(alive(crashPidA), true);
		assert.equal(alive(crashPidB), true);
		model.wakePlan(crashRunA, wakePlanCode(crashRunA));
		model.wakePlan(crashRunB, wakePlanCode(crashRunB));
		const workersBeforeCrash = env.workerPids();
		await env.restartPi({ crash: true });
		for (const pid of workersBeforeCrash) assert.equal(alive(String(pid)), false, "crash killed old workers");
		assert.equal(alive(crashPidA), true, "crash job A survives");
		assert.equal(alive(crashPidB), true, "crash job B survives");
		const [wakeA, wakeB] = await Promise.all([
			model.waitWakeResult(crashRunA, 60000),
			model.waitWakeResult(crashRunB, 60000),
		]);
		const crashValueA = parseToolOutput(wakeA);
		const crashValueB = parseToolOutput(wakeB);
		assert.equal(crashValueA.runId, crashRunA, JSON.stringify(crashValueA));
		assert.equal(crashValueA.exitCode, 0);
		assert.equal(crashValueA.output, "crash-a-start\ncrash-a-end\n");
		assert.equal(crashValueB.runId, crashRunB, JSON.stringify(crashValueB));
		assert.equal(crashValueB.exitCode, 0);
		assert.equal(crashValueB.output, "crash-b-start\ncrash-b-end\n");
		await waitEntries(env, sessionA, "wake-done:" + crashRunA, 30000);
		await waitEntries(env, sessionB, "wake-done:" + crashRunB, 30000);
		assert.equal(await entriesMention(env, sessionA, crashRunB), false, "A never receives B's wake");
		assert.equal(await entriesMention(env, sessionB, crashRunA), false, "B never receives A's wake");
		assert.equal(await wakeInputCount(env, sessionA, crashRunA), 1);
		assert.equal(await wakeInputCount(env, sessionB, crashRunB), 1);
		assert.equal(model.wakeEvents.filter((event) => event.runId === crashRunA).length, 1);
		assert.equal(model.wakeEvents.filter((event) => event.runId === crashRunB).length, 1);
		await env.stopPi();
		await env.startPi();
		await delay(2000);
		assert.equal(model.wakeEvents.filter((event) => event.runId === crashRunA).length, 1);
		assert.equal(model.wakeEvents.filter((event) => event.runId === crashRunB).length, 1);
		assert.equal(await wakeInputCount(env, sessionA, crashRunA), 1);
		assert.equal(await wakeInputCount(env, sessionB, crashRunB), 1);
		evidence.push({
			step: "crash server restart wake recovery across two sessions",
			crashRunA,
			crashRunB,
			crashPidA,
			crashPidB,
			oldWorkers: workersBeforeCrash,
			newWorkers: env.workerPids(),
		});

		// Collecting the run manually before the wake check cancels its watch without notifying.
		const cancelStart = await env.runScript(model, sessionA, wakeStart("cancel-a", 2), { prefix: "cancelA" });
		assert.equal(cancelStart.value.watching, true);
		const cancelRun = cancelStart.value.runId;
		const collected = await env.runScript(
			model,
			sessionA,
			'const r = await tools.zero__herdr__tools__run({shell:"build", collect:' +
				JSON.stringify(cancelRun) +
				", timeout:10}); return { runId: r.runId, exitCode: r.exitCode, output: r.output };",
		);
		assert.equal(collected.value.runId, cancelRun);
		assert.equal(collected.value.exitCode, 0);
		assert.equal(collected.value.output, "cancel-a-start\ncancel-a-end\n");
		await delay(7000);
		assert.equal(
			model.wakeEvents.filter((event) => event.runId === cancelRun).length,
			0,
			"collected run wakes never",
		);
		assert.equal(await wakeInputCount(env, sessionA, cancelRun), 0);
		assert.equal(await entriesMention(env, sessionA, "wake-done:" + cancelRun), false);
		evidence.push({ step: "manual collection cancels wake watch", cancelRun });

		return evidence;
	} finally {
		await env.cleanup();
	}
}
