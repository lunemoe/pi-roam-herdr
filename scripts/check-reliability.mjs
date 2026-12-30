// Live reliability acceptance against a real Pi Roam server process, real Herdr 0.9.5 server, real Bash and real CLIs.
// Each scenario builds its own isolated HOME/XDG/TMPDIR, port, Herdr session and plugin copy. The scripted local model
// endpoint only triggers codemode tool calls for the test; it is not a hosted model and no model quality is claimed.
//
// Usage: node scripts/check-reliability.mjs [--only <scenario>]
// Scenarios: server-restart, herdr-restart, session-isolation, client-conflicts, agent-stress, wake-restart, output-bound.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { CONTROL_PATH, EVENTS_PATH, INPUT_PATH, LINK_PATH } from "../paths.ts";
import { scenarioClientConflicts } from "./reliability/client-conflicts.mjs";
import { descendants, IsolatedEnvironment, ROOT_CONVERSATION, waitFor } from "./reliability/environment.mjs";
import { scenarioSessionIsolation } from "./reliability/isolation.mjs";
import { ScriptedModel } from "./reliability/model.mjs";
import { scenarioOutputBound } from "./reliability/output.mjs";
import { scenarioAgentStress } from "./reliability/stress.mjs";
import { scenarioWake } from "./reliability/wake.mjs";

const args = process.argv.slice(2);
const onlyIndex = args.indexOf("--only");
const only = onlyIndex === -1 ? undefined : args[onlyIndex + 1];

async function shellPanes(env, session) {
	const state = await env.state();
	return (state.snapshot?.panes ?? []).filter(
		(pane) => pane.tokens?.pi_roam_session === session && typeof pane.tokens?.pi_roam_shell === "string",
	);
}

async function runStateRoots(env) {
	const roots = (await readdir(env.dirs.tmp).catch(() => [])).filter((name) => name.startsWith("pi-herdr-"));
	const found = [];
	for (const name of roots) {
		const root = join(env.dirs.tmp, name);
		for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
			if (!entry.isDirectory() || !entry.name.startsWith("run-")) continue;
			const dir = join(root, entry.name);
			const started = await readFile(join(dir, "started"), "utf8").catch(() => "");
			found.push({ root, dir, id: entry.name, pid: started.trim() });
		}
	}
	return found;
}

function processAlive(pid) {
	if (!pid || !/^[1-9]\d*$/.test(pid)) return false;
	try {
		process.kill(Number(pid), 0);
		return true;
	} catch {
		return false;
	}
}

async function sinkPidOf(env, runId) {
	for (const name of await readdir(env.dirs.tmp).catch(() => [])) {
		if (!name.startsWith("pi-herdr-")) continue;
		const pid = (await readFile(join(env.dirs.tmp, name, runId, "sink.pid"), "utf8").catch(() => "")).trim();
		if (pid) return pid;
	}
	return "";
}

async function scenarioServerRestart(model) {
	const env = new IsolatedEnvironment({ name: "server-restart", modelUrl: model.url, label: "restart" });
	const evidence = [];
	try {
		await env.start();
		const sessionA = await env.createSession("Restart A");
		const sessionB = await env.createSession("Restart B");
		const home = env.dirs.home;
		const command = "printf 'started\\n'; /usr/bin/sleep 10; printf 'finished\\n'";
		const started = await env.runScript(
			model,
			sessionA,
			`const o = await tools.zero__herdr__tools__open({name:"build", cwd:${JSON.stringify(home)}});
const r = await tools.zero__herdr__tools__run(${JSON.stringify({ shell: "build", command, timeout: 1 })});
return { pane: o.pane, runId: r.runId, timedOut: r.timedOut, output: r.output };`,
		);
		assert.equal(started.value.timedOut, true);
		assert.equal(started.value.output, "started\n");
		const runId = started.value.runId;
		const [pane] = await shellPanes(env, sessionA);
		assert.ok(pane, "shell pane visible to owner");
		const terminal = pane.terminal_id;
		const runs = await runStateRoots(env);
		const running = runs.find((run) => run.id === runId);
		assert.ok(running, "pending plugin run state exists");
		assert.equal(processAlive(running.pid), true, "Bash job is running");
		const jobPid = running.pid;
		const workersBefore = env.workerPids();
		assert.ok(workersBefore.length > 0, "a real worker process is running");

		const control = await env.route("POST", CONTROL_PATH, { pane: pane.pane_id, terminal, action: "take" });
		assert.equal(control.json?.ok, true, JSON.stringify(control.json));
		const until = control.json.until;
		assert.ok(typeof until === "number" && until > Date.now(), "manual takeover active");

		// A linked external terminal exists beside the session shell, scoped to session A's conversation.
		const external = env.herdr(["workspace", "create", "--cwd", home, "--no-focus"]);
		const extPane = external.root_pane.pane_id;
		const extTerminal = external.root_pane.terminal_id;
		env.herdr(["pane", "run", extPane, "printf 'secret-marker\\n'"]);
		await delay(350);
		const linked = await env.route("POST", LINK_PATH, {
			action: "link",
			session: sessionA,
			conversation: ROOT_CONVERSATION,
			terminal: extTerminal,
			pane: extPane,
		});
		assert.equal(linked.json?.ok, true, JSON.stringify(linked.json));

		// Full Pi server process restart (graceful): old worker gone, Herdr terminal and job stay alive.
		await env.stopPi();
		for (const pid of workersBefore) assert.equal(processAlive(pid), false, "old worker stopped with server");
		assert.equal(processAlive(jobPid), true, "Bash job survives Pi server stop");
		const pendingAfterStop = await runs.find((run) => run.id === runId);
		assert.equal(await readFile(join(pendingAfterStop.dir, "started"), "utf8").then((s) => s.trim()), jobPid);
		await env.startPi();
		const stateAfterRestart = await env.state();
		assert.equal(stateAfterRestart.ok, true);
		const paneAfter = (stateAfterRestart.snapshot.panes ?? []).find((row) => row.pane_id === pane.pane_id);
		assert.equal(paneAfter?.terminal_id, terminal);
		assert.ok((paneAfter?.controlUntil ?? 0) > Date.now(), "takeover persisted across server restart");
		assert.ok(
			(stateAfterRestart.snapshot.links ?? []).some(
				(link) => link.session === sessionA && link.terminal === extTerminal,
			),
			"link persisted across server restart",
		);

		const collected = await env.runScript(
			model,
			sessionA,
			`const l = await tools.zero__herdr__tools__list({recent:true});
const r = await tools.zero__herdr__tools__run(${JSON.stringify({ shell: "build", collect: runId, timeout: 20 })});
return { shells: l.shells, r };`,
		);
		assert.equal(collected.value.r.exitCode, 0, JSON.stringify(collected.value.r));
		assert.equal(collected.value.r.runId, runId);
		assert.equal(collected.value.r.output, "started\nfinished\n");
		const listed = collected.value.shells.find((row) => row.shell === "build");
		assert.ok(listed && listed.pane === pane.pane_id);
		assert.ok(listed.controlUntil > Date.now(), "list still reports takeover after restart");
		const workersCollect = env.workerPids();
		assert.ok(workersCollect.length > 0, "new worker process exists");
		for (const pid of workersBefore) assert.equal(processAlive(pid), false, "old worker never returns");
		assert.ok(
			workersCollect.some((pid) => !workersBefore.includes(pid)),
			"new worker pid differs",
		);
		evidence.push({
			step: "graceful server restart recovery",
			oldWorkerPids: workersBefore,
			newWorkerPids: workersCollect,
			jobPid,
			runId,
			collectedExit: collected.value.r.exitCode,
		});

		// Manual takeover still refuses agent writes after restart.
		const blocked = await env.runScript(
			model,
			sessionA,
			`try { await tools.zero__herdr__tools__run({shell:"build", command:"echo MUST_NOT_RUN"}); return { ok: true }; }
catch (error) { return { ok: false, message: String(error) }; }`,
		);
		assert.equal(blocked.value.ok, false);
		assert.match(blocked.value.message, /manual control/i);
		const screenAfterBlock = env.herdr(["pane", "read", pane.pane_id, "--source", "recent", "--lines", "40"]);
		assert.doesNotMatch(screenAfterBlock, /MUST_NOT_RUN/);

		// Session-scoped ownership survives restart: A sees its shell and linked pane, B sees neither.
		const owned = await env.runScript(
			model,
			sessionA,
			`const tree = await tools.zero__herdr__tools__tree({});
const peek = await tools.zero__herdr__tools__peek({target: ${JSON.stringify(extPane)}, lines: 40});
const list = await tools.zero__herdr__tools__list({});
return { tree: tree.panes.map(p => p.pane), peek: peek.text, shells: list.shells.map(s => s.shell) };`,
		);
		assert.ok(owned.value.tree.includes(extPane), "session A tree includes its linked external pane");
		assert.match(owned.value.peek, /secret-marker/);
		assert.deepEqual(owned.value.shells, ["build"]);
		const otherSession = await env.runScript(
			model,
			sessionB,
			`const tree = await tools.zero__herdr__tools__tree({});
const list = await tools.zero__herdr__tools__list({});
let peekError = null;
try { await tools.zero__herdr__tools__peek({target: ${JSON.stringify(extPane)}, lines: 20}); } catch (error) { peekError = String(error); }
let shellError = null;
try { await tools.zero__herdr__tools__run({shell:"build", command:"echo SHOULD_NOT_RUN"}); } catch (error) { shellError = String(error); }
return { tree: tree.panes.map(p => p.pane), shells: list.shells, peekError, shellError };`,
		);
		assert.equal(otherSession.value.tree.includes(pane.pane_id), false, "session B does not see A's shell");
		assert.equal(otherSession.value.tree.includes(extPane), false, "session B does not see A's link");
		assert.equal(otherSession.value.shells.length, 0);
		assert.match(otherSession.value.peekError ?? "", /no live pane/);
		assert.match(otherSession.value.shellError ?? "", /no live shell/);
		evidence.push({ step: "ownership after restart", sessionAShells: owned.value.shells, sessionBSeeA: false });

		// Release manual control and confirm the agent can write again.
		const released = await env.route("POST", CONTROL_PATH, { pane: pane.pane_id, terminal, action: "release" });
		assert.equal(released.json?.ok, true, JSON.stringify(released.json));
		const afterRelease = await env.runScript(
			model,
			sessionA,
			`const r = await tools.zero__herdr__tools__run({shell:"build", command:"printf after-release"});
return { output: r.output, exitCode: r.exitCode };`,
		);
		assert.equal(afterRelease.value.exitCode, 0);
		assert.equal(afterRelease.value.output, "after-release");

		// Abrupt whole-server crash (SIGKILL process group), then recover another running job.
		const crashCommand = "printf 'crash-start\\n'; /usr/bin/sleep 10; printf 'crash-end\\n'";
		const crashStart = await env.runScript(
			model,
			sessionA,
			`const r = await tools.zero__herdr__tools__run(${JSON.stringify({ shell: "build", command: crashCommand, timeout: 1 })});
return { runId: r.runId, timedOut: r.timedOut, output: r.output };`,
		);
		assert.equal(crashStart.value.timedOut, true);
		const crashRunId = crashStart.value.runId;
		const crashRun = (await runStateRoots(env)).find((run) => run.id === crashRunId);
		assert.ok(crashRun && processAlive(crashRun.pid), "crash test job running");
		const crashJobPid = crashRun.pid;
		const workersBeforeCrash = env.workerPids();
		await env.restartPi({ crash: true });
		for (const pid of workersBeforeCrash) assert.equal(processAlive(pid), false, "crash killed old worker");
		assert.equal(processAlive(crashJobPid), true, "Bash job survives Pi server crash");
		const crashCollected = await env.runScript(
			model,
			sessionA,
			`const r = await tools.zero__herdr__tools__run(${JSON.stringify({ shell: "build", collect: crashRunId, timeout: 20 })});
return r;`,
		);
		assert.equal(crashCollected.value.exitCode, 0, JSON.stringify(crashCollected.value));
		assert.equal(crashCollected.value.output, "crash-start\ncrash-end\n");
		evidence.push({
			step: "crash server restart recovery",
			oldWorkerPids: workersBeforeCrash,
			newWorkerPids: env.workerPids(),
			crashJobPid,
			crashRunId,
		});
		return evidence;
	} finally {
		await env.cleanup();
	}
}

function herdrServerProcesses(env) {
	const out = spawnSync("ps", ["-eo", "pid,args"], { encoding: "utf8" }).stdout ?? "";
	return out
		.split("\n")
		.filter((line) => line.includes(env.herdrSession) && line.includes(" server") && !line.includes("ps -eo"))
		.map((line) => line.trim());
}

function herdrRunning(env) {
	try {
		const status = env.herdr(["status", "--json"], { timeout: 3000 });
		return status?.server?.running === true;
	} catch {
		return false;
	}
}

async function openEvents(env) {
	const response = await env.route("POST", EVENTS_PATH, {});
	assert.equal(response.json?.ok, true, JSON.stringify(response.json));
	const address = new URL(response.json.url, env.origin);
	address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
	const events = [];
	let socket;
	let closed;
	await new Promise((resolve, reject) => {
		socket = new WebSocket(address);
		socket.onopen = () => resolve();
		socket.onclose = (event) => {
			closed = `${event.code} ${event.reason}`;
		};
		socket.onerror = (event) => reject(new Error(`events socket error: ${event?.message ?? "error"}`));
		socket.onmessage = ({ data }) => events.push(String(data));
	});
	return {
		events,
		wait: async (message, label, timeout = 15000) => {
			try {
				return await waitFor(() => events.includes(message), { timeout, interval: 80, label });
			} catch (error) {
				error.message += ` events=${JSON.stringify(events)} socket=${socket.readyState} closed=${closed} herdrRunning=${herdrRunning(env)} processes=${JSON.stringify(herdrServerProcesses(env))} herdrLogs=${JSON.stringify(env.herdrLogs)} piStderr=${env.piLogs.stderr.slice(-1500)} clientErrors=${JSON.stringify(env.errors.slice(-3))}`;
				throw error;
			}
		},
		close: () => {
			try {
				socket.close();
			} catch {}
		},
	};
}

function killTree(pid) {
	const number = Number(pid);
	if (!Number.isInteger(number) || number <= 0) return;
	const all = [...descendants(number), number];
	for (const target of all) {
		try {
			process.kill(target, "SIGKILL");
		} catch {}
	}
}

async function scenarioHerdrRestart(model) {
	const env = new IsolatedEnvironment({ name: "herdr-restart", modelUrl: model.url, label: "hrestart" });
	const evidence = [];
	let events;
	let crashOrphans = [];
	let crashShellPid;
	let crashSinkPid;
	try {
		await env.start();
		const session = await env.createSession("Herdr Restart");
		const home = env.dirs.home;
		const command = "printf 'before\\n'; /usr/bin/sleep 30; printf 'after\\n'";
		const started = await env.runScript(
			model,
			session,
			`const o = await tools.zero__herdr__tools__open({name:"build", cwd:${JSON.stringify(home)}});
const r = await tools.zero__herdr__tools__run(${JSON.stringify({ shell: "build", command, timeout: 1 })});
return { pane: o.pane, runId: r.runId, timedOut: r.timedOut, output: r.output };`,
		);
		assert.equal(started.value.timedOut, true);
		assert.equal(started.value.output, "before\n");
		const oldRunId = started.value.runId;
		const [oldPane] = await shellPanes(env, session);
		assert.ok(oldPane);
		const oldTerminal = oldPane.terminal_id;
		const oldRun = (await runStateRoots(env)).find((run) => run.id === oldRunId);
		assert.ok(oldRun);
		const oldShellPid = oldRun.pid;
		assert.equal(processAlive(oldShellPid), true);

		const external = env.herdr(["workspace", "create", "--cwd", home, "--no-focus"]);
		const extPane = external.root_pane.pane_id;
		const extTerminal = external.root_pane.terminal_id;
		env.herdr(["pane", "run", extPane, "printf 'ext-secret\\n'"]);
		await delay(300);
		const linked = await env.route("POST", LINK_PATH, {
			action: "link",
			session,
			conversation: ROOT_CONVERSATION,
			terminal: extTerminal,
			pane: extPane,
		});
		assert.equal(linked.json?.ok, true, JSON.stringify(linked.json));
		const control = await env.route("POST", CONTROL_PATH, {
			pane: oldPane.pane_id,
			terminal: oldTerminal,
			action: "take",
		});
		assert.equal(control.json?.ok, true, JSON.stringify(control.json));

		events = await openEvents(env);
		await events.wait("live", "live after subscribe");
		events.events.length = 0;
		env.herdr(["workspace", "create", "--cwd", home, "--no-focus"]);
		await events.wait("refresh", "refresh after real Herdr change", 5000);
		evidence.push({ step: "live subscription refresh", signals: [...events.events] });

		// Graceful Herdr server restart: subscription falls back to polling, plugin does not start Herdr.
		events.events.length = 0;
		await env.stopHerdr("SIGTERM");
		await events.wait("poll", "poll after Herdr stops");
		assert.equal(herdrRunning(env), false, "Herdr remains stopped");
		const offline = await env.state();
		assert.equal(offline.ok, false);
		assert.match(offline.error ?? "", /no herdr server is running|not running/i);
		assert.equal(herdrRunning(env), false, "plugin did not start Herdr while offline");
		assert.equal(herdrServerProcesses(env).length, 0, "no Herdr server process was started");
		await waitFor(() => !processAlive(oldShellPid), {
			timeout: 3000,
			interval: 50,
			label: "old shell exited with Herdr",
		});
		const orphanAfterStop = (await runStateRoots(env)).some((run) => run.id === oldRunId);
		assert.equal(orphanAfterStop, true, "old run state remains on disk as documented residue");
		evidence.push({ step: "graceful Herdr stop", offlineCode: offline.errorCode ?? null, oldRunId });

		// Restart Herdr on the same isolated session: events resubscribe, fresh terminals lose plugin identity.
		events.events.length = 0;
		await env.startHerdr();
		await events.wait("live", "live after Herdr restart", 20000);
		events.events.length = 0;
		env.herdr(["workspace", "create", "--cwd", home, "--no-focus"]);
		await events.wait("refresh", "refresh after Herdr restart", 5000);
		const restored = await env.state();
		assert.equal(restored.ok, true);
		const restoredPanes = restored.snapshot.panes ?? [];
		assert.equal(
			restoredPanes.some((pane) => pane.terminal_id === oldTerminal),
			false,
			"old terminal id is gone",
		);
		assert.equal(
			restoredPanes.some(
				(pane) => pane.tokens?.pi_roam_session === session && pane.tokens?.pi_roam_shell === "build",
			),
			false,
			"Herdr restart does not retain plugin tokens",
		);
		const reusedPane = restoredPanes.find((pane) => pane.pane_id === oldPane.pane_id);
		if (reusedPane) assert.notEqual(reusedPane.terminal_id, oldTerminal, "reused pane gets a fresh terminal id");
		const afterRestart = await env.runScript(
			model,
			session,
			`const l = await tools.zero__herdr__tools__list({});
const tree = await tools.zero__herdr__tools__tree({});
let peekError = null;
try { await tools.zero__herdr__tools__peek({target:${JSON.stringify(extPane)}, lines: 20}); } catch (error) { peekError = String(error); }
let collectError = null;
try { await tools.zero__herdr__tools__run({shell:"build", collect:${JSON.stringify(oldRunId)}}); } catch (error) { collectError = String(error); }
return { shells: l.shells, panes: tree.panes.map(p => p.pane), peekError, collectError };`,
		);
		assert.equal(afterRestart.value.shells.length, 0);
		assert.equal(
			afterRestart.value.panes.includes(extPane),
			false,
			"old read-only link is not attached to a fresh pane",
		);
		assert.match(afterRestart.value.peekError ?? "", /no live pane/);
		assert.match(afterRestart.value.collectError ?? "", /no live shell/);
		const staleInput = await env.route("POST", INPUT_PATH, {
			pane: oldPane.pane_id,
			terminal: oldTerminal,
			text: "echo stale",
			keys: ["enter"],
		});
		assert.equal(staleInput.json?.ok, false);
		assert.match(staleInput.json?.error ?? "", /stale pane/);
		const staleControl = await env.route("POST", CONTROL_PATH, {
			pane: oldPane.pane_id,
			terminal: oldTerminal,
			action: "take",
		});
		assert.equal(staleControl.json?.ok, false);
		assert.match(staleControl.json?.error ?? "", /stale pane/);
		const fresh = await env.runScript(
			model,
			session,
			`const o = await tools.zero__herdr__tools__open({name:"build", cwd:${JSON.stringify(home)}});
const r = await tools.zero__herdr__tools__run({shell:"build", command:"printf fresh"});
let oldError = null;
try { await tools.zero__herdr__tools__run({shell:"build", collect:${JSON.stringify(oldRunId)}}); } catch (error) { oldError = String(error); }
const l = await tools.zero__herdr__tools__list({recent:true});
return { pane: o.pane, output: r.output, runId: r.runId, oldError, shells: l.shells };`,
		);
		assert.equal(fresh.value.output, "fresh");
		assert.notEqual(fresh.value.runId, oldRunId);
		assert.match(fresh.value.oldError ?? "", /No pending Herdr command matching/);
		const freshPanes = await shellPanes(env, session);
		const freshPane = freshPanes.find((pane) => pane.pane_id === fresh.value.pane);
		assert.ok(freshPane);
		assert.notEqual(freshPane.terminal_id, oldTerminal);
		const freshState = await env.state();
		const freshRow = freshState.snapshot.panes.find((pane) => pane.pane_id === freshPane.pane_id);
		assert.equal(freshRow?.controlUntil ?? 0, 0, "old takeover does not attach to a new terminal");
		assert.equal(
			freshState.snapshot.panes.some((pane) => pane.terminal_id === oldTerminal),
			false,
		);
		evidence.push({
			step: "Herdr restart boundary",
			oldTerminal,
			freshTerminal: freshPane.terminal_id,
			oldRunInNewShell: false,
			orphanStateResidue: true,
		});

		// Hard crash while a long job runs: fresh Herdr has no tokens; plugin refuses stale identities after recovery.
		const crashJob = await env.runScript(
			model,
			session,
			`const r = await tools.zero__herdr__tools__run({shell:"build", command:"printf 'crash-before\\n'; /usr/bin/sleep 300; printf 'crash-after\\n'", timeout:1});
return { runId: r.runId, timedOut: r.timedOut, output: r.output };`,
		);
		assert.equal(crashJob.value.timedOut, true);
		const crashRunId = crashJob.value.runId;
		const crashRun = (await runStateRoots(env)).find((run) => run.id === crashRunId);
		assert.ok(crashRun);
		crashShellPid = crashRun.pid;
		crashSinkPid = await sinkPidOf(env, crashRunId);
		assert.equal(processAlive(crashShellPid), true);
		assert.equal(processAlive(crashSinkPid), true, "bounded output sink is active before the crash");
		events.events.length = 0;
		crashOrphans = await env.stopHerdr("SIGKILL", { cleanupOrphans: false });
		await events.wait("poll", "poll after Herdr crash");
		const crashSurvived = processAlive(crashShellPid);
		await delay(300);
		const sinkAfterCrash = processAlive(crashSinkPid);
		if (!crashSurvived) assert.equal(sinkAfterCrash, false, "sink exits when its shell writer is gone");
		assert.equal(herdrRunning(env), false);
		const crashOffline = await env.state();
		assert.equal(crashOffline.ok, false);
		await delay(800);
		assert.equal(herdrRunning(env), false, "plugin did not start Herdr after crash");
		events.events.length = 0;
		await env.startHerdr();
		// The page polls the snapshot while events are down; a fresh snapshot retargets the stale pane filters.
		const afterCrashState = await env.state();
		assert.equal(afterCrashState.ok, true);
		await events.wait("live", "live after Herdr crash recovery", 15000);
		assert.equal(
			(afterCrashState.snapshot.panes ?? []).some((pane) => pane.terminal_id === freshPane.terminal_id),
			false,
			"crashed terminal id is not in the restarted snapshot",
		);
		const afterCrash = await env.runScript(
			model,
			session,
			`const l = await tools.zero__herdr__tools__list({recent:true});
let oldError = null;
try { await tools.zero__herdr__tools__run({shell:"build", collect:${JSON.stringify(crashRunId)}}); } catch (error) { oldError = String(error); }
const o = await tools.zero__herdr__tools__open({name:"build", cwd:${JSON.stringify(home)}});
const r = await tools.zero__herdr__tools__run({shell:"build", command:"printf after-crash"});
return { shells: l.shells, oldError, pane: o.pane, output: r.output };`,
		);
		assert.equal(afterCrash.value.shells.length, 0);
		assert.match(afterCrash.value.oldError ?? "", /no live shell/);
		assert.equal(afterCrash.value.output, "after-crash");
		evidence.push({
			step: "Herdr crash boundary",
			crashRunId,
			orphanSurvived: crashSurvived,
			sinkAfterCrash,
			orphanPids: crashOrphans.length,
		});
		return evidence;
	} finally {
		events?.close();
		if (crashShellPid && processAlive(crashShellPid)) killTree(crashShellPid);
		for (const pid of crashOrphans) {
			if (processAlive(String(pid))) {
				try {
					process.kill(pid, "SIGKILL");
				} catch {}
			}
		}
		if (crashSinkPid) {
			await waitFor(() => !processAlive(crashSinkPid), {
				timeout: 1500,
				interval: 50,
				label: "crash sink exit",
			}).catch(() => {});
			if (processAlive(crashSinkPid)) killTree(crashSinkPid);
		}
		await env.cleanup();
	}
}

async function main() {
	const model = new ScriptedModel();
	model.url = await model.start();
	const scenarios = [
		["server-restart", scenarioServerRestart],
		["herdr-restart", scenarioHerdrRestart],
		["session-isolation", scenarioSessionIsolation],
		["client-conflicts", scenarioClientConflicts],
		["agent-stress", scenarioAgentStress],
		["wake-restart", scenarioWake],
		["output-bound", scenarioOutputBound],
	];
	const selected = scenarios.filter(([name]) => !only || only === name);
	if (selected.length === 0) throw new Error(`unknown scenario: ${only}`);
	let failed = false;
	try {
		for (const [name, run] of selected) {
			const started = Date.now();
			try {
				const evidence = await run(model);
				console.log(
					JSON.stringify({
						scenario: name,
						ok: true,
						seconds: ((Date.now() - started) / 1000).toFixed(1),
						evidence,
					}),
				);
			} catch (error) {
				failed = true;
				console.error(`scenario ${name} FAILED:`, error);
			}
		}
	} finally {
		await model.stop().catch(() => {});
	}
	if (failed) process.exitCode = 1;
}

await main();
