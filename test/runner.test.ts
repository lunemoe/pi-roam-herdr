import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	discardPending,
	ensureShellDirectory,
	interruptibleRun,
	latestRunSummary,
	pendingResult,
	recentRuns,
	runCommand,
	shellKey,
} from "../runner.ts";
import type { HerdrPane } from "../types.ts";

/** A unique fake Herdr pane identity for local shell state (never a real pane). */
function testPane(): HerdrPane {
	const tag = randomBytes(6).toString("hex");
	return {
		pane_id: "w1:p1",
		workspace_id: "w1",
		tab_id: "w1:t1",
		terminal_id: `pi-test-${tag}`,
		tokens: { pi_roam_session: `pi-test-${tag}`, pi_roam_shell: "sh" },
	};
}

/** Spawn a real bash wired to a shell-state root; returns a submit line writer and an interrupt (Ctrl+C) writer. */
async function bashAt(t: TestContext, root: string, pty = false) {
	const bash = pty
		? spawn("script", ["-qefc", "bash --norc --noprofile -i", "/dev/null"], {
				env: { ...process.env, TERM: "dumb", PS1: "ready> ", HISTFILE: "/dev/null" },
			})
		: spawn("/bin/bash", ["--noprofile", "--norc"]);
	const ended = once(bash, "close");
	t.after(async () => {
		bash.stdin.end("exit\n");
		const timer = setTimeout(() => bash.kill(), 2000);
		await ended;
		clearTimeout(timer);
		await rm(root, { recursive: true, force: true });
	});
	if (pty) await once(bash.stdout, "data");
	bash.stdout.resume();
	bash.stderr.resume();
	const submit = async (line: string) => {
		assert.ok(!line.includes("\n"));
		bash.stdin.write(`${line}\n`);
	};
	const run = (cmd: string | undefined, timeout = 2500) => runCommand(root, cmd, timeout, submit);
	return { run, submit, root, interrupt: () => bash.stdin.write("\x03") };
}

async function shell(t: TestContext, options: { pty?: boolean; pane?: boolean } = {}) {
	const pane = options.pane ? testPane() : undefined;
	const root = pane ? await ensureShellDirectory(pane) : await mkdtemp(join(tmpdir(), "pi test's shell-"));
	const bash = await bashAt(t, root, options.pty === true);
	return { ...bash, pane };
}

const waitForStatus = async (root: string, id: string, timeoutMs = 4000) => {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const raw = await readFile(join(root, id, "status"), "utf8").catch(() => "");
		if (/^[0-9]{1,3}\n$/.test(raw)) return;
		await delay(20);
	}
	throw new Error(`run ${id} did not confirm its exit status`);
};

it("keeps shell state and multiline syntax with real bash, quoted paths and a heredoc", async (t) => {
	const { run, root } = await shell(t);
	const result = await run(`cd /tmp
# comment
export ANSWER=42
cat <<'END'
Hello '世界'
END
printf 'stderr\\n' >&2
false`);
	assert.match(result.runId, /^run-[A-Za-z0-9]+$/);
	assert.deepEqual(result, {
		runId: result.runId,
		output: "Hello '世界'\nstderr\n",
		exitCode: 1,
		timedOut: false,
		interrupted: false,
		exited: false,
		skipped: 0,
	});
	assert.equal((await run('pwd; echo "$ANSWER"')).output, "/tmp\n42\n");
	if (process.env.PI_HERDR_HISTORY !== "0") {
		assert.deepEqual(await readdir(root), ["history.json"]);
		const [last, first] = JSON.parse(await readFile(join(root, "history.json"), "utf8"));
		assert.equal(first.id, result.runId);
		assert.equal(first.exitCode, 1);
		assert.equal(first.output, result.output);
		assert.equal(last.exitCode, 0);
	} else {
		assert.deepEqual(await readdir(root), []);
	}
});

it("limits output and counts skipped characters", async (t) => {
	const { run } = await shell(t);
	const result = await run("printf '%090000d' 1");
	assert.equal(result.skipped, 26000, JSON.stringify({ ...result, outputLength: result.output.length }));
	assert.equal(result.output.length, 64000);
	assert.ok(result.output.endsWith("1"));
});

it("keeps the UTF-16 skipped count and whole surrogate pairs at the output limit", async (t) => {
	const { run } = await shell(t);
	const result = await run(`${JSON.stringify(process.execPath)} -e 'process.stdout.write("🧪".repeat(32000)+"!")'`);
	assert.equal(result.exitCode, 0);
	assert.equal(result.output.length, 63999);
	assert.equal(result.output.isWellFormed(), true);
	assert.equal(result.skipped, 2);
	assert.ok(result.output.endsWith("🧪!"));
});

it("keeps the retained tail and skipped count across repeated collections of large output", async (t) => {
	const { run } = await shell(t);
	const first = await run("printf 'a%.0s' {1..50000}; sleep 0.7; printf 'b%.0s' {1..40000}", 200);
	assert.equal(first.timedOut, true);
	assert.equal(first.exitCode, null);
	assert.equal(first.output.length, 50000);
	assert.equal(first.skipped, 0);
	// Collecting again before completion must neither lose nor duplicate output.
	const second = await run(undefined, 150);
	assert.equal(second.runId, first.runId);
	assert.equal(second.timedOut, true);
	assert.equal(second.output.length, 50000);
	assert.equal(second.skipped, 0);
	const done = await run(undefined, 2500);
	assert.equal(done.runId, first.runId);
	assert.equal(done.timedOut, false);
	assert.equal(done.exitCode, 0);
	assert.equal(done.output.length, 64000);
	assert.equal(done.skipped, 26000);
	assert.ok(done.output.endsWith("b"));
});

it("rejects concurrent writes and waits for actual completion after a timeout", async (t) => {
	const { run } = await shell(t);
	const first = run("echo start; sleep 0.6; X=ready", 160);
	await assert.rejects(run("echo concurrent"), /busy/);
	const partial = await first;
	assert.equal(partial.timedOut, true);
	assert.equal(partial.exitCode, null);
	assert.equal(partial.output, "start\n");
	await assert.rejects(run("echo too-early"), /busy/);
	const collected = await run(undefined);
	assert.equal(collected.runId, partial.runId);
	assert.equal(collected.output, "start\n");
	assert.equal(collected.exitCode, 0);
	await assert.rejects(run(undefined), /No pending/);
	assert.equal((await run("echo $X")).output, "ready\n");
});

it("reports a running job as running, a finished uncollected job as ready, then history completed", async (t) => {
	const { run, pane, root } = await shell(t, { pane: true });
	assert.ok(pane);
	const gate = join(root, "finish");
	const partial = await run(
		`echo done-waiting; while [ ! -e '${gate.replaceAll("'", "'\\''")}' ]; do sleep 0.03; done`,
		120,
	);
	assert.equal(partial.timedOut, true);
	let live = await latestRunSummary(pane);
	for (let i = 0; i < 100 && live?.state === "pending"; i++) {
		await delay(30);
		live = await latestRunSummary(pane);
	}
	await writeFile(gate, "");
	assert.equal(live?.id, partial.runId);
	assert.equal(live?.state, "running");
	assert.equal(live?.exitCode, null);
	let ready = await latestRunSummary(pane);
	for (let i = 0; i < 100 && ready?.state !== "ready"; i++) {
		await delay(30);
		ready = await latestRunSummary(pane);
	}
	assert.equal(ready?.id, partial.runId);
	assert.equal(ready?.state, "ready");
	assert.equal(ready?.exitCode, 0);
	assert.equal(typeof ready?.finishedAt, "number");
	// The finished time stays stable while still pending.
	await delay(80);
	const again = await latestRunSummary(pane);
	assert.equal(again?.finishedAt, ready?.finishedAt);
	const runs = await recentRuns(pane);
	assert.equal(runs[0]?.id, partial.runId);
	assert.equal(runs[0]?.state, "ready");
	assert.equal(runs[0]?.exitCode, 0);
	const collected = await run(undefined);
	assert.equal(collected.runId, partial.runId);
	assert.equal(collected.exitCode, 0);
	assert.equal(collected.timedOut, false);
	assert.equal(collected.interrupted, false);
	if (process.env.PI_HERDR_HISTORY !== "0") {
		const archived = await latestRunSummary(pane);
		assert.equal(archived?.id, partial.runId);
		assert.equal(archived?.state, "completed");
		assert.equal(archived?.exitCode, 0);
	}
	await assert.rejects(run(undefined), /No pending/);
});

it("reports unstarted, invalid and abandoned pending markers as unknown and recycles pre-start ones", async (t) => {
	const pane = testPane();
	const root = await ensureShellDirectory(pane);
	// Admitted but never sourced: pending while within the grace period.
	const waiting = join(root, "run-waiting");
	await mkdir(waiting);
	await writeFile(join(waiting, "command"), "echo never\n");
	await writeFile(join(root, "pending"), "run-waiting");
	assert.equal((await latestRunSummary(pane))?.state, "pending");
	// An invalid shell pid is an uncertain state, never an active or ready job.
	await writeFile(join(waiting, "started"), "not-a-pid\n");
	const invalid = await latestRunSummary(pane);
	assert.equal(invalid?.id, "run-waiting");
	assert.equal(invalid?.state, "unknown");
	assert.equal(invalid?.exitCode, null);
	assert.equal((await recentRuns(pane))[0]?.state, "unknown");
	assert.equal(await interruptibleRun(pane, "run-waiting"), false);
	// A pre-start marker older than the grace period is unknown and can be safely discarded for a new command.
	const old = join(root, "run-abandoned");
	await mkdir(old);
	await writeFile(join(old, "command"), "echo abandoned\n");
	await writeFile(join(root, "pending"), "run-abandoned");
	const past = new Date(Date.now() - 60_000);
	await utimes(old, past, past);
	const aged = await latestRunSummary(pane);
	assert.equal(aged?.id, "run-abandoned");
	assert.equal(aged?.state, "unknown");
	assert.equal(await interruptibleRun(pane, "run-abandoned"), false);
	// A fresh command is accepted and really runs in bash, recycling the abandoned marker.
	const { run } = await bashAt(t, root);
	const result = await run("echo fresh");
	assert.equal(result.output, "fresh\n");
	assert.equal(result.exitCode, 0);
});

it("ignores an abandoned pre-start pending marker after a reload", async (t) => {
	const { run, root } = await shell(t);
	const old = join(root, "run-old1");
	await mkdir(old);
	await writeFile(join(old, "command"), "true\n");
	await writeFile(join(root, "pending"), "run-old1");
	const past = new Date(Date.now() - 60_000);
	await utimes(old, past, past);
	const result = await run("echo fresh");
	assert.equal(result.output, "fresh\n");
	assert.equal(result.exitCode, 0);
});

it("confirms interruptibility only for a started, still-running local run", async (t) => {
	const { run, pane } = await shell(t, { pane: true });
	assert.ok(pane);
	// A started run whose shell is not at its prompt is interruptible for this id only.
	const partial = await run("echo wait; sleep 0.5", 120);
	assert.equal(partial.timedOut, true);
	assert.equal(await interruptibleRun(pane, partial.runId), true);
	assert.equal(await interruptibleRun(pane, "run-other"), false);
	assert.equal(await interruptibleRun(pane, "../../etc"), false);
	// Missing terminal identity or shell tokens can never be confirmed.
	assert.equal(
		await interruptibleRun({ pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1" }, partial.runId),
		false,
	);
	const collected = await run(undefined);
	assert.equal(collected.runId, partial.runId);
	assert.equal(collected.exitCode, 0);
	assert.equal(await interruptibleRun(pane, partial.runId), false);
});

it("does not call a quick normal exit an interrupt", async (t) => {
	const { run } = await shell(t);
	const result = await run("(exit 3)", 2500);
	assert.equal(result.exitCode, 3);
	assert.equal(result.interrupted, false);
	assert.equal(result.exited, false);
});

it(
	"recovers after Ctrl+C interrupts a real interactive bash in a PTY and stops confirming interrupts",
	{ skip: process.platform !== "linux" },
	async (t) => {
		const { run, pane, interrupt } = await shell(t, { pty: true, pane: true });
		assert.ok(pane);
		const result = await run("echo before; sleep 8; echo after", 400);
		assert.equal(result.output, "before\n");
		assert.equal(result.timedOut, true);
		assert.equal(await interruptibleRun(pane, result.runId), true);
		assert.equal(await interruptibleRun(pane, "run-other"), false);
		await assert.rejects(run("echo too-early"), /busy/);
		interrupt();
		await delay(250);
		// Back at the prompt: the interruption already happened, so Ctrl+C must not be sent again.
		assert.equal(await interruptibleRun(pane, result.runId), false);
		const stopped = await run(undefined);
		assert.equal(stopped.runId, result.runId);
		assert.equal(stopped.exitCode, null);
		assert.equal(stopped.timedOut, false);
		assert.equal(stopped.interrupted, true);
		assert.equal((await run("echo recovered")).output, "recovered\n");
	},
);

it("ends promptly without pretending success when the pane disappears without a status file", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi test exited-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const dir = join(root, "run-dead");
	await mkdir(dir);
	await writeFile(join(dir, "command"), "sleep 30\n");
	await writeFile(join(dir, "started"), `${String(process.pid)}\n`);
	await writeFile(join(dir, "output"), "bye\n");
	await writeFile(join(root, "pending"), "run-dead");
	const started = performance.now();
	const result = await runCommand(
		root,
		undefined,
		2500,
		async () => {},
		async () => false,
	);
	// A lost shell must not wait out the full timeout or report an exit code it never saw.
	assert.ok(performance.now() - started < 1800);
	assert.equal(result.exitCode, null);
	assert.equal(result.timedOut, false);
	assert.equal(result.output, "bye\n");
	if (process.env.PI_HERDR_HISTORY !== "0") {
		const [record] = JSON.parse(await readFile(join(root, "history.json"), "utf8"));
		assert.equal(record.id, "run-dead");
		assert.ok(record.state === "unknown" || record.state === "exited");
	}
	await assert.rejects(
		runCommand(
			root,
			undefined,
			1000,
			async () => {},
			async () => false,
		),
		/No pending/,
	);
});

it("counts appended Unicode prefixes across multiple waits without cutting multibyte tails", async (t) => {
	const { run } = await shell(t);
	const command = `${JSON.stringify(process.execPath)} -e 'process.stdout.write("界🧪".repeat(180000));setTimeout(()=>process.stdout.write("π🧪".repeat(60000)+"end"),1200)'`;
	const partial = await run(command, 500);
	assert.ok(partial.timedOut);
	assert.equal(partial.skipped + partial.output.length, 540000);
	const again = await run(undefined, 150);
	assert.deepEqual(again, partial);
	const done = await run(undefined);
	assert.equal(done.exitCode, 0);
	assert.equal(done.skipped + done.output.length, 720003);
	assert.ok(done.output.endsWith("π🧪end") && done.output.isWellFormed() && !done.output.includes("�"));
});

it("keeps a failed result for A and never lets A collect B's later result", async (t) => {
	const { pane, root, submit } = await shell(t, { pane: true });
	assert.ok(pane);
	const execute = (command: string | undefined, conversation: string, id?: string, timeout = 2000) =>
		runCommand(root, command, timeout, submit, undefined, conversation, id);
	const a = await execute("echo A; sleep 0.18; false", "1", undefined, 10);
	assert.equal(a.timedOut, true);
	await delay(350);
	const summary = await latestRunSummary(pane);
	assert.equal(summary?.conversation, "1");
	assert.equal(summary?.uncollected, true);
	assert.equal(summary?.exitCode, 1);
	await assert.rejects(execute("echo unexpected", "2"), /uncollected/);
	await assert.rejects(execute(undefined, "2"), /another conversation/);
	assert.equal(await pendingResult(shellKey(pane), a.runId, "1"), "finished with exit code 1");
	assert.equal(await pendingResult(shellKey(pane), a.runId, "2"), undefined);
	const result = await execute(undefined, "1", a.runId);
	assert.equal(result.output, "A\n");
	assert.equal(result.exitCode, 1);
	assert.equal(await pendingResult(shellKey(pane), a.runId, "1"), undefined);
	const b = await execute("echo B; sleep 0.18", "2", undefined, 10);
	await assert.rejects(execute(undefined, "1", a.runId), /matching/);
	await assert.rejects(execute(undefined, "1"), /another conversation/);
	assert.equal((await execute(undefined, "2", b.runId)).output, "B\n");
	await assert.rejects(execute(undefined, "2", b.runId), /matching/);
});

it("protects pending results even with history disabled and permits intentional takeover by id", async (t) => {
	const old = process.env.PI_HERDR_HISTORY;
	t.after(() => {
		if (old === undefined) delete process.env.PI_HERDR_HISTORY;
		else process.env.PI_HERDR_HISTORY = old;
	});
	process.env.PI_HERDR_HISTORY = "0";
	const { pane, root, submit } = await shell(t, { pane: true });
	assert.ok(pane);
	const first = await runCommand(root, "echo sensitive; sleep 0.15", 10, submit, undefined, "1");
	await waitForStatus(root, first.runId);
	await assert.rejects(runCommand(root, "echo next", 500, submit, undefined, "2"), /uncollected/);
	assert.equal((await recentRuns(pane))[0]?.uncollected, true);
	const result = await runCommand(root, undefined, 1000, submit, undefined, "2", first.runId);
	assert.equal(result.output, "sensitive\n");
	assert.deepEqual(await recentRuns(pane), []);
});

it("delivers a finished run to only one of two workers racing to collect it after a reload", async (t) => {
	const { root, submit } = await shell(t);
	const first = await runCommand(root, "sleep 0.15; echo only-once", 5, submit, undefined, "1");
	assert.equal(first.timedOut, true);
	const collect = async () => {
		const child = spawn(process.execPath, [
			"--input-type=module",
			"--eval",
			`
 import {runCommand} from './runner.ts';
 try{
 const result=await runCommand(process.argv[1],undefined,3000,async()=>{throw Error('unexpected input')},undefined,'1',process.argv[2]);
 console.log(result.output.trim());
 }catch(e){if(!e.message.includes('matching')) throw e;console.log('already collected')}
 `,
			root,
			first.runId,
		]);
		let value = "";
		let error = "";
		child.stdout.on("data", (data) => {
			value += data;
		});
		child.stderr.on("data", (data) => {
			error += data;
		});
		assert.equal((await once(child, "close"))[0], 0, error);
		return value.trim();
	};
	assert.deepEqual((await Promise.all([collect(), collect()])).sort(), ["already collected", "only-once"]);
});

it("discards only confirmed results, leaves previews and never follows a replacement", async (t) => {
	const { root, submit, pane, run } = await shell(t, { pane: true });
	assert.ok(pane);
	const first = await runCommand(root, "sleep 0.4; echo first; false", 5, submit, undefined, "1");
	const discard = (id = first.runId, conversation = "1") =>
		discardPending(root, id, conversation, (commit) => commit());
	await assert.rejects(discard(), /confirmed exit/);
	await waitForStatus(root, first.runId);
	await assert.rejects(discard(first.runId, "2"), /another conversation/);
	await assert.rejects(discard("run-old"), /matching/);
	await assert.rejects(discard("../pending"), /Invalid/);
	const runDir = join(root, first.runId);
	await writeFile(join(runDir, "status"), "999\n");
	await assert.rejects(discard(), /confirmed exit/);
	await writeFile(join(runDir, "status"), "1\n");
	await discard();
	assert.equal(await pendingResult(shellKey(pane), first.runId, "1"), undefined);
	assert.equal((await latestRunSummary(pane))?.discarded, true);
	const [result] = await recentRuns(pane);
	assert.equal(result.exitCode, 1);
	assert.equal(result.state, "completed");
	assert.equal(result.output, "first\n");
	assert.equal(result.uncollected, undefined);
	assert.deepEqual(await readdir(root), ["history.json"]);
	await assert.rejects(discard(), /matching/);
	const next = await run("sleep 0.1; echo second", 5);
	await assert.rejects(discard(), /matching/);
	assert.equal((await runCommand(root, undefined, 2500, submit, undefined, "1", next.runId)).output, "second\n");
	const legacy = await runCommand(root, "sleep 0.2; echo legacy", 0, submit);
	await waitForStatus(root, legacy.runId);
	await assert.rejects(
		discardPending(root, legacy.runId, "1", (commit) => commit()),
		/another conversation/,
	);
	await discardPending(root, legacy.runId, null, (commit) => commit());
	assert.equal((await latestRunSummary(pane))?.discarded, true);
	assert.equal((await run("echo after legacy")).output, "after legacy\n");
});

it("recovers a pending run in another process and serializes discard against collection", async (t) => {
	const { root, submit, pane, run } = await shell(t, { pane: true });
	assert.ok(pane);
	const first = await runCommand(root, "sleep 0.1; echo once", 5, submit, undefined, "1");
	await waitForStatus(root, first.runId);
	const child = spawn(
		process.execPath,
		[
			"--input-type=module",
			"--eval",
			`
 import {discardPending,latestRunSummary} from './runner.ts';
 const [root,id,pane]=process.argv.slice(1);
 const summary=await latestRunSummary(JSON.parse(pane));
 if(summary.id!==id || !summary.uncollected || summary.state!=="ready") throw Error("missing recovered result");
 await discardPending(root,id,"1",async commit=>{
 console.log("locked");
 await new Promise(resolve=>setTimeout(resolve,300));
 await commit();
 });`,
			root,
			first.runId,
			JSON.stringify(pane),
		],
		{ stdio: ["ignore", "pipe", "inherit"] },
	);
	const closed = once(child, "close");
	const locked = await Promise.race([once(child.stdout, "data"), closed]);
	assert.equal(String(locked[0]).trim(), "locked");
	await assert.rejects(runCommand(root, undefined, 1500, submit, undefined, "1", first.runId), /matching/);
	assert.equal((await closed)[0], 0);
	assert.equal((await latestRunSummary(pane))?.discarded, true);
	assert.equal((await run("echo resumed")).output, "resumed\n");
});

it("preserves a job on stale collection and supports discard with history off", async (t) => {
	const old = process.env.PI_HERDR_HISTORY;
	t.after(() => {
		if (old === undefined) delete process.env.PI_HERDR_HISTORY;
		else process.env.PI_HERDR_HISTORY = old;
	});
	process.env.PI_HERDR_HISTORY = "0";
	const { root, submit, run } = await shell(t);
	const first = await runCommand(root, "sleep 0.1; echo private", 5, submit, undefined, "1");
	await assert.rejects(
		runCommand(root, undefined, 2500, submit, undefined, "1", first.runId, async () => {
			throw Error("stale");
		}),
		/stale/,
	);
	await assert.rejects(run("true"), /uncollected/);
	await discardPending(root, first.runId, "1", (commit) => commit());
	assert.deepEqual(await readdir(root), []);
	assert.equal((await run("echo resumed")).output, "resumed\n");
});

it("bounds running output in rolling chunks and marks truncation while keeping the exact tail", async (t) => {
	const { run, root, pane } = await shell(t, { pane: true });
	assert.ok(pane);
	const gate = join(root, "finish-output");
	const command = [
		`${JSON.stringify(process.execPath)} -e 'process.stdout.write("界🧪".repeat(400000)); process.stdout.write("MID")'`,
		`while [ ! -e '${gate.replaceAll("'", "'\\''")}' ]; do sleep 0.02; done`,
		"printf 'END'",
	].join("; ");
	// 400000 * 3 UTF-16 units + "MID" + "END"; raw UTF-8 bytes exceed the 1 MiB retention cap.
	const partial = await run(command, 800);
	assert.equal(partial.timedOut, true);
	assert.equal(partial.truncated, true);
	assert.equal(partial.output.isWellFormed(), true);
	assert.equal(partial.skipped + partial.output.length, 1200003);
	const dir = join(root, partial.runId);
	const names = await readdir(dir);
	assert.ok(names.includes("sink.mjs"));
	assert.equal(names.includes("output"), false);
	const chunks = join(dir, "chunks");
	const chunkFiles = await readdir(chunks);
	let retainedBytes = 0;
	for (const name of chunkFiles) retainedBytes += (await stat(join(chunks, name))).size;
	assert.ok(retainedBytes <= 1024 * 1024, "rolling retention stays within the 1 MiB bound: " + retainedBytes);
	assert.ok(chunkFiles.length <= 16, "rolling retention uses a bounded number of chunk files");
	let preview: Awaited<ReturnType<typeof recentRuns>>[number] | undefined;
	for (let i = 0; i < 40; i += 1) {
		preview = (await recentRuns(pane)).find((row) => row.id === partial.runId);
		if (preview?.output.endsWith("MID")) break;
		await delay(25);
	}
	assert.ok(preview);
	assert.equal(preview.truncated, true);
	assert.ok(preview.output.endsWith("MID"));
	assert.equal(preview.output.isWellFormed(), true);
	assert.ok(Buffer.byteLength(preview.output, "utf8") <= 12000);
	await writeFile(gate, "");
	const done = await run(undefined, 5000);
	assert.equal(done.exitCode, 0);
	assert.equal(done.truncated, true);
	assert.equal(done.output.isWellFormed(), true);
	assert.ok(done.output.endsWith("MIDEND"));
	assert.equal(done.skipped + done.output.length, 1200006);
	await rm(gate, { force: true });
	assert.deepEqual(await readdir(root), ["history.json"]);
	const [record] = JSON.parse(await readFile(join(root, "history.json"), "utf8"));
	assert.equal(record.id, done.runId);
	assert.equal(record.truncated, true);
	assert.ok(record.output.endsWith("MIDEND"));
	const archivedBytes = Buffer.byteLength(record.output, "utf8");
	assert.ok(archivedBytes <= 12000);
	// Raw bytes: 400000 * 7 + "MID" + "END" = 2800006. The archived preview skips every omitted raw byte.
	assert.equal(record.skipped, 2800006 - archivedBytes);
});

it("keeps background writers alive after the command returns and stops the draining sink after they close", async (t) => {
	const { run, root } = await shell(t);
	const gate = join(root, "release-background");
	const marker = join(root, "background-survived");
	const command = `(sleep 0.6; printf 'bg-late\\n'; printf survived > ${JSON.stringify(marker)}) & while [ ! -e ${JSON.stringify(gate)} ]; do sleep 0.02; done; echo main-done`;
	const partial = await run(command, 150);
	assert.equal(partial.timedOut, true);
	const sinkPid = Number((await readFile(join(root, partial.runId, "sink.pid"), "utf8")).trim());
	assert.ok(Number.isInteger(sinkPid) && sinkPid > 0);
	await writeFile(gate, "");
	const done = await run(undefined, 3000);
	assert.equal(done.exitCode, 0);
	assert.equal(done.timedOut, false);
	assert.match(done.output, /main-done/);
	await delay(900);
	assert.equal(await readFile(marker, "utf8").catch(() => ""), "survived");
	let alive = true;
	for (let i = 0; i < 100; i += 1) {
		try {
			process.kill(sinkPid, 0);
		} catch {
			alive = false;
			break;
		}
		await delay(30);
	}
	assert.equal(alive, false, "the draining sink exits once the background writer closes");
});

it("marks incomplete capture without hanging or misreporting the exit when the sink fails", async (t) => {
	const { run, root } = await shell(t);
	const chunks = `${JSON.stringify(root)}/run-*/chunks`;
	const failed = await run(`for d in ${chunks}; do chmod 500 "$d"; done; printf boom; echo err >&2`, 3000);
	assert.equal(failed.timedOut, false);
	assert.equal(failed.exitCode, 0);
	assert.equal(failed.truncated, true);
	assert.equal(failed.output, "");
	const recovered = await run("echo recovered");
	assert.equal(recovered.output, "recovered\n", JSON.stringify(recovered));
});

it("falls back to direct output without hanging when the output sink cannot start", async (t) => {
	const { run } = await shell(t);
	const original = process.execPath;
	Object.defineProperty(process, "execPath", { value: "/nonexistent/node", configurable: true, writable: true });
	try {
		const result = await run("printf fallback-ok", 6000);
		assert.equal(result.timedOut, false);
		assert.equal(result.exitCode, 0);
		assert.equal(result.output, "fallback-ok");
		assert.equal(result.truncated, undefined);
	} finally {
		Object.defineProperty(process, "execPath", { value: original, configurable: true, writable: true });
	}
});

it("reads legacy direct-output pending runs without the new retention cap", async (t) => {
	const { root, run } = await shell(t);
	const id = "run-legacybig";
	const dir = join(root, id);
	await mkdir(dir);
	await writeFile(join(dir, "command"), "legacy\n");
	await writeFile(join(dir, "output"), "a".repeat(1_200_000));
	await writeFile(join(dir, "status"), "0\n");
	await writeFile(join(root, "pending"), id);
	const result = await run(undefined, 2500);
	assert.equal(result.exitCode, 0);
	assert.equal(result.timedOut, false);
	assert.equal(result.output.length, 64_000);
	assert.equal(result.skipped, 1_136_000);
	assert.equal("truncated" in result, false);
});
