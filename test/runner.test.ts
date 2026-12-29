import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runCommand } from "../runner.ts";

async function shell(t: TestContext, pty = false) {
	const root = await mkdtemp(join(tmpdir(), "pi test's shell-"));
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
	const run = (cmd: string | undefined, timeout = 2500) =>
		runCommand(root, cmd, timeout, async (line) => {
			assert.ok(!line.includes("\n"));
			bash.stdin.write(`${line}\n`);
		});
	return { run, root, interrupt: () => bash.stdin.write("\x03") };
}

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
	assert.deepEqual(result, {
		output: "Hello '世界'\nstderr\n",
		exitCode: 1,
		timedOut: false,
		interrupted: false,
		skipped: 0,
	});
	assert.equal((await run('pwd; echo "$ANSWER"')).output, "/tmp\n42\n");
	assert.deepEqual(await readdir(root), []);
});

it("limits output and counts skipped characters", async (t) => {
	const { run } = await shell(t);
	const result = await run("printf '%090000d' 1");
	assert.equal(result.skipped, 26000);
	assert.equal(result.output.length, 64000);
	assert.ok(result.output.endsWith("1"));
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
	assert.equal(collected.output, "start\n");
	assert.equal(collected.exitCode, 0);
	await assert.rejects(run(undefined), /No pending/);
	assert.equal((await run("echo $X")).output, "ready\n");
});

it(
	"recovers after Ctrl+C interrupts a real interactive bash in a PTY",
	{ skip: process.platform !== "linux" },
	async (t) => {
		const { run, interrupt } = await shell(t, true);
		const result = await run("echo before; sleep 8; echo after", 400);
		assert.equal(result.output, "before\n");
		assert.equal(result.timedOut, true);
		await assert.rejects(run("echo too-early"), /busy/);
		interrupt();
		await delay(200);
		assert.equal((await run("echo recovered")).output, "recovered\n");
	},
);
