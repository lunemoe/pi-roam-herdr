// Remote shell commands and results through the official `herdr --machine <profile>` tool surface. A scripted CLI
// and a local persistent bash shell are the remote test double (loopback only, no SSH, no credentials, no remote
// server). It exercises real base64 upload, atomic remote claim, timeout/collect, disconnect recovery and discard.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { herdrPrefix } from "../herdr-cli.ts";
import { writeRemoteMap } from "../remote-map.ts";
import { assertCleanupTarget } from "../remote-run.ts";
import { LIST_TOOL, OPEN_TOOL, RUN_TOOL, TREE_TOOL } from "../tool-names.ts";
import { herdrTools } from "../tools.ts";

const ID_A = "a".repeat(32);
const ID_B = "b".repeat(32);
let dir: string;
let bin: string;
let out: string;
let log: string;
let stateFile: string;
let machinesFile: string;
let helper: ReturnType<typeof spawn>;
let saved: Record<string, string | undefined>;

async function waitFile(path: string, timeoutMs = 5000) {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		if (existsSync(path)) return;
		await new Promise((done) => setTimeout(done, 25));
	}
	throw new Error(`file did not appear: ${path}`);
}

function rpc(socket: string, request: Record<string, unknown>): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const client = createConnection(socket);
		let data = "";
		client.on("connect", () => client.write(`${JSON.stringify(request)}\n`));
		client.on("data", (chunk) => {
			data += chunk;
		});
		client.on("end", () => resolve(JSON.parse(data)));
		client.on("error", reject);
	});
}

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "herdr-remote-run-"));
	bin = join(dir, "herdr.mjs");
	out = join(dir, "screen.txt");
	log = join(dir, "calls.log");
	stateFile = join(dir, "state.json");
	machinesFile = join(dir, "machines.json");
	const socket = join(dir, "shell.sock");
	const helperFile = join(dir, "helper.mjs");
	await writeFile(
		helperFile,
		`import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
const [socketPath, outPath] = process.argv.slice(2);
writeFileSync(outPath, "");
const shell = spawn("/bin/bash", ["--noprofile", "--norc"], { stdio: ["pipe", "pipe", "pipe"] });
const append = (chunk) => appendFileSync(outPath, chunk);
shell.stdout.on("data", append);
shell.stderr.on("data", append);
let queue = Promise.resolve();
const server = createServer((connection) => {
  let buffer = "";
  connection.on("data", (chunk) => {
    buffer += chunk;
    const at = buffer.indexOf("\\n");
    if (at < 0) return;
    const request = JSON.parse(buffer.slice(0, at));
    handle(request).then(
      (answer) => connection.end(JSON.stringify(answer)),
      (error) => connection.end(JSON.stringify({ error: String(error?.message ?? error) })),
    );
  });
});
async function handle(request) {
  if (request.op === "run") {
    queue = queue.then(() => new Promise((resolve) => {
      shell.stdin.write(request.line + "\\n");
      setTimeout(resolve, 5);
    }));
    await queue;
    return { ok: true };
  }
  if (request.op === "keys") return { ok: true };
  if (request.op === "exit") { shell.kill("SIGKILL"); return { ok: true }; }
  return { error: "unknown op" };
}
server.listen(socketPath);
process.on("SIGTERM", () => { shell.kill("SIGKILL"); server.close(); process.exit(0); });`,
	);
	helper = spawn(process.execPath, [helperFile, socket, out], { stdio: "ignore" });
	await waitFile(socket);
	await writeFile(
		bin,
		`#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
const raw = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(raw) + "\\n");
const args = [...raw];
if (args[0] === "--machine") args.splice(0, 2);
const out = ${JSON.stringify(out)};
const socket = ${JSON.stringify(socket)};
const stateFile = ${JSON.stringify(stateFile)};
const state = JSON.parse(readFileSync(stateFile, "utf8") || "{}");
const save = () => writeFileSync(stateFile, JSON.stringify(state));
const result = (value) => { process.stdout.write(JSON.stringify({ id: "cli:test", result: value }) + "\\n"); process.exit(0); };
const fail = (code, message) => { process.stdout.write(JSON.stringify({ id: "cli:test", error: { code, message } }) + "\\n"); process.exit(1); };
const rpc = (request) => new Promise((resolve, reject) => {
  const client = createConnection(socket);
  let data = "";
  client.on("connect", () => client.write(JSON.stringify(request) + "\\n"));
  client.on("data", (chunk) => { data += chunk; });
  client.on("end", () => resolve(JSON.parse(data)));
  client.on("error", reject);
});
if (args[0] === "machine" && args[1] === "list") {
  process.stdout.write(readFileSync(${JSON.stringify(machinesFile)}, "utf8"));
  process.exit(0);
}
if (args[0] === "api" && args[1] === "snapshot") {
  result({ snapshot: { version: "test", workspaces: [{ workspace_id: "w1", label: "remote" }], tabs: [{ tab_id: "w1:t1", workspace_id: "w1", label: "main" }], panes: [{ pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", terminal_id: "term_remote", cwd: "/tmp", foreground_cwd: "/tmp", tokens: { pi_roam_session: "session:test", pi_roam_shell: "build" } }] } });
}
if (args[0] === "pane" && args[1] === "process-info") {
  result({ process_info: { shell_pid: 100, foreground_processes: [{ pid: 100, name: "bash" }] } });
}
if (args[0] === "pane" && args[1] === "read") {
  const at = args.indexOf("--lines");
  const lines = Number(at < 0 ? 200 : args[at + 1]);
  const text = existsSync(out) ? readFileSync(out, "utf8") : "";
  process.stdout.write(text.split("\\n").slice(-lines).join("\\n"));
  process.exit(0);
}
if (args[0] === "pane" && args[1] === "wait-output") {
  const at = args.indexOf("--match");
  const token = args[at + 1];
  const timeAt = args.indexOf("--timeout");
  const ms = Number(timeAt < 0 ? 5000 : args[timeAt + 1]);
  if (state.failWait && token.startsWith("PIH_END_")) { state.failWait = false; save(); fail("server_not_running", "no herdr server is running at /home/example/.herdr.sock; run herdr"); }
  const start = Date.now();
  while (Date.now() - start <= ms) {
    const text = existsSync(out) ? readFileSync(out, "utf8") : "";
    if (text.includes(token)) result({ matched_line: token, pane_id: "w1:p1" });
    await new Promise((done) => setTimeout(done, 20));
  }
  fail("timeout", "timed out waiting for output match");
}
if (args[0] === "pane" && args[1] === "run") {
  const line = args[3];
  if (line.includes("PIH_CLEAN_DONE_")) {
    if (state.failCleanupBeforeExec) {
      state.failCleanupBeforeExec = false; save();
      fail("server_not_running", "no herdr server is running at /home/example/.herdr.sock; run herdr");
    }
    const quoted = line.split("'").filter((part) => part.startsWith("/tmp/pi-roam-herdr-"));
    if (state.tamperMeta) {
      const metaPath = quoted.find((part) => part.endsWith("/meta"));
      if (metaPath) writeFileSync(metaPath, "tampered");
      state.tamperMeta = false; save();
    }
    if (state.symlinkRun) {
      const runPath = quoted.find((part) => part.includes("/run-") && !part.endsWith("/meta") && !part.endsWith("/c-"));
      if (runPath) {
        renameSync(runPath, runPath + ".real");
        symlinkSync(runPath + ".real", runPath);
      }
      state.symlinkRun = false; save();
    }
  }
  if (state.dropMainBeforeExec && line.includes('eval "$(cat')) {
    state.dropMainBeforeExec = false; save();
    fail("server_not_running", "no herdr server is running at /home/example/.herdr.sock; run herdr");
  }
  if (state.failMainAfterExec && line.includes('eval "$(cat')) {
    await rpc({ op: "run", line });
    state.failMainAfterExec = false; save();
    fail("server_not_running", "no herdr server is running at /home/example/.herdr.sock; run herdr");
  }
  if (state.failProbe && line.includes("PIH_B_")) {
    state.failProbe = false; save();
    fail("server_not_running", "no herdr server is running at /home/example/.herdr.sock; run herdr");
  }
  await rpc({ op: "run", line });
  result({});
}
if (args[0] === "pane" && args[1] === "send-keys") {
  await rpc({ op: "keys" });
  result({});
}
if (args[0] === "pane" && args[1] === "send-text") {
  await rpc({ op: "run", line: args[3] });
  result({});
}
if (args[0] === "pane" && args[1] === "report-metadata") result({});
if (args[0] === "workspace" && args[1] === "create") {
  result({ workspace: { workspace_id: "w2" }, tab: { tab_id: "w2:t1", workspace_id: "w2" }, root_pane: { pane_id: "w2:p1", terminal_id: "term_2" } });
}
if (args[0] === "pane" && args[1] === "close") result({});
result({});`,
	);
	await chmod(bin, 0o755);
	await writeFile(
		machinesFile,
		JSON.stringify([
			{ id: ID_A, label: "build-box", target: "u@example.invalid", session: "work", enabled: true, selected: false },
			{
				id: ID_B,
				label: "second-box",
				target: "u@example.invalid",
				session: "work",
				enabled: true,
				selected: false,
			},
		]),
	);
	await writeFile(stateFile, "{}");
	saved = {
		TMPDIR: process.env.TMPDIR,
		PI_HERDR_BIN: process.env.PI_HERDR_BIN,
		PI_HERDR_CONFIG_DIR: process.env.PI_HERDR_CONFIG_DIR,
		PI_HERDR_MACHINE: process.env.PI_HERDR_MACHINE,
		PI_HERDR_SESSION: process.env.PI_HERDR_SESSION,
	};
	process.env.TMPDIR = dir;
	process.env.PI_HERDR_BIN = bin;
	process.env.PI_HERDR_CONFIG_DIR = join(dir, "config");
	delete process.env.PI_HERDR_MACHINE;
	delete process.env.PI_HERDR_SESSION;
	await writeRemoteMap([{ machine: "m-remote", profile: ID_A }]);
});

after(async () => {
	if (existsSync(join(dir, "shell.sock"))) await rpc(join(dir, "shell.sock"), { op: "exit" }).catch(() => {});
	helper?.kill("SIGTERM");
	for (const [key, value] of Object.entries(saved ?? {})) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	for (const profileId of [ID_A, ID_B])
		await rm(remoteBase(profileId), { recursive: true, force: true }).catch(() => {});
	if (dir) await rm(dir, { recursive: true, force: true });
});

const remoteBase = (profile: string) =>
	`/tmp/pi-roam-herdr-${createHash("sha256")
		.update(JSON.stringify(["--machine", profile]))
		.digest("hex")
		.slice(0, 24)}`;

function makeTools(
	location = { machine: "m-remote", folder: "/srv/app" },
	access: "remote" | "none" | "local" = "remote",
) {
	return herdrTools(
		"session:test",
		async () => location as never,
		undefined,
		async () => access,
	);
}
const invoke = (name: string, args: Record<string, unknown> = {}, conversationId = 1) =>
	makeTools()
		.find((tool) => tool.name === name)!
		.execute(args, { conversationId } as never, {} as never);
const setState = (value: Record<string, unknown>) => writeFile(stateFile, JSON.stringify(value));
const calls = async () =>
	(await readFile(log, "utf8"))
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as string[]);
const counter = async (path: string) => (await readFile(path, "utf8").catch(() => "")).trim();

type Answer = Record<string, unknown>;
const val = (result: unknown) => (result as { structuredOutput: Answer }).structuredOutput;

it("uses the verified mapping profile for every remote Herdr call and scopes state by profile", async () => {
	const listed = await invoke(LIST_TOOL);
	assert.deepEqual(listed.structuredOutput, {
		shells: [
			{
				shell: "build",
				pane: "w1:p1",
				workspace: "w1",
				tab: "w1:t1",
				cwd: "/tmp",
				title: "",
				focused: false,
				session: "session:test",
			},
		],
	});
	const tree = await invoke(TREE_TOOL);
	assert.ok((val(tree) as { panes: unknown[] }).panes.length === 1);
	const logged = await calls();
	assert.ok(logged.some((args) => args[0] === "--machine" && args[1] === ID_A && args[2] === "api"));
	// A different explicit mapping uses a different profile and never inherits the first target's runs/state.
	await writeRemoteMap([{ machine: "m-remote", profile: ID_B }]);
	const second = await invoke(LIST_TOOL);
	assert.equal((val(second) as { shells: { lastRun?: unknown }[] }).shells[0].lastRun, undefined);
	assert.ok((await calls()).some((args) => args[0] === "--machine" && args[1] === ID_B));
	await writeRemoteMap([{ machine: "m-remote", profile: ID_A }]);
});

it("refuses an unmapped or unauthorized remote machine before calling Herdr", async () => {
	const before = (await calls()).length;
	await assert.rejects(
		makeTools({ machine: "m-other", folder: "/srv" })
			.find((t) => t.name === LIST_TOOL)!
			.execute({}, { conversationId: 1 } as never, {} as never),
		/no configured Herdr remote connection mapping/,
	);
	await assert.rejects(
		makeTools({ machine: "m-remote", folder: "/srv/app" }, "none")
			.find((t) => t.name === LIST_TOOL)!
			.execute({}, { conversationId: 1 } as never, {} as never),
		/do not have Work/,
	);
	assert.equal((await calls()).length, before);
});

it("opens a remote shell with an absolute remote cwd and runs commands with persistent shell state", async () => {
	const opened = await invoke(OPEN_TOOL, { name: "remote-build", cwd: "/srv/source" });
	assert.equal(val(opened).shell, "remote-build");
	assert.equal(val(opened).cwd, "/srv/source");
	const failed = await invoke(RUN_TOOL, { shell: "build", command: "printf remote-ok; printf remote-err >&2; false" });
	assert.equal(val(failed).exitCode, 1);
	assert.match(String(val(failed).output), /remote-ok/);
	assert.match(String(val(failed).output), /remote-err/);
	const state = await invoke(RUN_TOOL, { shell: "build", command: "cd /tmp; export REMOTE_VAR=hello" });
	assert.equal(val(state).exitCode, 0);
	const kept = await invoke(RUN_TOOL, { shell: "build", command: 'printf \'%s:%s\' "$PWD" "$REMOTE_VAR"' });
	assert.equal(val(kept).exitCode, 0);
	assert.equal(val(kept).output, "/tmp:hello");
	const list = await invoke(LIST_TOOL, { recent: true });
	const shell = (val(list) as { shells: { lastRun?: { id: string; state: string; exitCode: number } }[] }).shells[0];
	assert.equal(shell.lastRun?.exitCode, 0);
	assert.equal(shell.lastRun?.state, "completed");
	const preview = await invoke(RUN_TOOL, { shell: "build", preview: shell.lastRun!.id });
	assert.equal(val(preview).output, "/tmp:hello");
	assert.equal(val(preview).state, "completed");
	// Successful collection persists the result and disposes only the run's output/uploads; claim/meta stay.
	const runDir = join(remoteBase(ID_A), String(val(kept).runId));
	assert.equal(existsSync(join(runDir, "output")), false);
	assert.equal(existsSync(join(runDir, "status")), false);
	assert.equal(existsSync(join(runDir, "claim")), true);
	const meta = await readFile(join(runDir, "meta"), "utf8");
	assert.match(meta, new RegExp(`^[a-f0-9]{24}:${String(val(kept).runId)}:[a-f0-9]{16}$`));
	assert.deepEqual(
		(await readdir(runDir)).filter((name) => name.startsWith("c-")),
		[],
	);
});

it("times out without losing the job and collects the same run exactly once", async () => {
	const counterFile = join(dir, "timeout-counter");
	const started = await invoke(RUN_TOOL, {
		shell: "build",
		command: `printf x >> ${counterFile}; sleep 1.2; printf late-ok`,
		timeout: 1,
	});
	assert.equal(val(started).timedOut, true);
	assert.equal(val(started).exitCode, null);
	const runId = String(val(started).runId);
	assert.match(runId, /^run-[a-zA-Z0-9]+$/);
	assert.equal(await counter(counterFile), "x");
	await assert.rejects(
		invoke(RUN_TOOL, { shell: "build", command: "printf should-not-run" }),
		/uncollected result|unconfirmed or running/,
	);
	const collected = await invoke(RUN_TOOL, { shell: "build", collect: runId, timeout: 5 });
	assert.equal(val(collected).exitCode, 0);
	assert.equal(val(collected).timedOut, false);
	assert.equal(val(collected).output, "late-ok");
	assert.equal(await counter(counterFile), "x");
});

it("survives a disconnect during wait, keeps the result pending and collects after recovery", async () => {
	const counterFile = join(dir, "disconnect-counter");
	await setState({ failWait: true });
	await assert.rejects(
		invoke(RUN_TOOL, { shell: "build", command: `printf y >> ${counterFile}; printf after-disconnect`, timeout: 5 }),
		/Herdr is not running.*Automatic local start/i,
	);
	const list = await invoke(LIST_TOOL, {});
	const last = (val(list) as { shells: { lastRun?: { id: string } }[] }).shells[0]?.lastRun;
	assert.ok(last?.id, "the admitted run stays listed after the disconnect");
	const collected = await invoke(RUN_TOOL, { shell: "build", collect: last.id, timeout: 5 });
	assert.equal(val(collected).exitCode, 0);
	assert.equal(val(collected).output, "after-disconnect");
	assert.equal(await counter(counterFile), "y");
});

it("observes a completed uncertain submission without resending it", async () => {
	const counterFile = join(dir, "uncertain-counter");
	await setState({ failMainAfterExec: true });
	await assert.rejects(
		invoke(RUN_TOOL, { shell: "build", command: `printf z >> ${counterFile}; printf uncertain-ok`, timeout: 5 }),
		/Herdr is not running/i,
	);
	await new Promise((done) => setTimeout(done, 250));
	const list = await invoke(LIST_TOOL, {});
	const runId = (val(list) as { shells: { lastRun?: { id: string } }[] }).shells[0]?.lastRun?.id;
	assert.ok(runId);
	const collected = await invoke(RUN_TOOL, { shell: "build", collect: runId, timeout: 5 });
	assert.equal(val(collected).exitCode, 0);
	assert.equal(val(collected).output, "uncertain-ok");
	assert.equal(await counter(counterFile), "z");
});

it("never resends an unconfirmed submission after a dropped line or a lost remote claim", async () => {
	const mainLines = async () =>
		(await calls()).filter(
			(args) =>
				args[0] === "--machine" &&
				args[2] === "pane" &&
				args[3] === "run" &&
				typeof args[5] === "string" &&
				args[5].includes('eval "$(cat'),
		).length;
	const localRoot = join(
		dir,
		`pi-herdr-remote-${createHash("sha256")
			.update(JSON.stringify([["--machine", ID_A], "session:test", "term_remote"]))
			.digest("hex")}`,
	);
	// A dropped main line is never resent automatically, even when the shell is idle and the claim never existed.
	const droppedFile = join(dir, "dropped-counter");
	await setState({ dropMainBeforeExec: true });
	await assert.rejects(
		invoke(RUN_TOOL, { shell: "build", command: `printf d >> ${droppedFile}; printf dropped-ok`, timeout: 5 }),
		/Herdr is not running/i,
	);
	const droppedRun = val(await invoke(LIST_TOOL, {})) as { shells: { lastRun?: { id: string } }[] };
	const droppedId = droppedRun.shells[0]?.lastRun?.id;
	assert.ok(droppedId);
	const beforeDrop = await mainLines();
	const dropped = await invoke(RUN_TOOL, { shell: "build", collect: droppedId, timeout: 1 });
	assert.equal(val(dropped).timedOut, true);
	assert.equal(val(dropped).exitCode, null);
	assert.equal(await mainLines(), beforeDrop, "no resend after a dropped main line");
	assert.equal(existsSync(droppedFile), false, "the dropped command never ran");
	assert.equal(
		existsSync(join(remoteBase(ID_A), droppedId, "meta")),
		true,
		"an unconfirmed run keeps its remote files",
	);
	await rm(localRoot, { recursive: true, force: true });
	// The command ran once, then its remote claim/output directory and the screen marker were lost before collection.
	const lostFile = join(dir, "lost-claim-counter");
	await setState({ failMainAfterExec: true });
	await assert.rejects(
		invoke(RUN_TOOL, { shell: "build", command: `printf c >> ${lostFile}; printf lost-ok`, timeout: 5 }),
		/Herdr is not running/i,
	);
	await new Promise((done) => setTimeout(done, 250));
	const lostRun = val(await invoke(LIST_TOOL, {})) as { shells: { lastRun?: { id: string } }[] };
	const lostId = lostRun.shells[0]?.lastRun?.id;
	assert.ok(lostId);
	const beforeLost = await mainLines();
	await rm(join(remoteBase(ID_A), lostId), { recursive: true, force: true });
	await writeFile(out, "");
	const lost = await invoke(RUN_TOOL, { shell: "build", collect: lostId, timeout: 1 });
	assert.equal(val(lost).timedOut, true);
	assert.equal(val(lost).exitCode, null);
	assert.equal(await mainLines(), beforeLost, "no resend after a lost claim and cleared screen");
	assert.equal(await counter(lostFile), "c", "the command ran exactly once");
	await rm(localRoot, { recursive: true, force: true });
});

it("keeps a confirmed result when output fetch fails, then discards without repeating the command", async () => {
	const counterFile = join(dir, "discard-counter");
	await setState({ failProbe: true });
	await assert.rejects(
		invoke(RUN_TOOL, { shell: "build", command: `printf w >> ${counterFile}; printf discard-ok` }),
		/Herdr is not running/i,
	);
	await new Promise((done) => setTimeout(done, 200));
	const list = await invoke(LIST_TOOL, {});
	const runId = (val(list) as { shells: { lastRun?: { id: string; state: string; exitCode: number } }[] }).shells[0]
		?.lastRun;
	assert.equal(runId?.state, "ready");
	assert.equal(runId?.exitCode, 0);
	const discarded = await invoke(RUN_TOOL, { shell: "build", discard: runId!.id });
	assert.equal(val(discarded).discarded, true);
	assert.equal(await counter(counterFile), "w");
	const after = await invoke(LIST_TOOL, {});
	const last = (val(after) as { shells: { lastRun?: { discarded?: boolean } }[] }).shells[0]?.lastRun;
	assert.equal(last?.discarded, true);
	const runDir = join(remoteBase(ID_A), String(runId!.id));
	assert.equal(existsSync(join(runDir, "output")), false);
	assert.equal(existsSync(join(runDir, "status")), false);
	assert.equal(existsSync(join(runDir, "claim")), true);
	assert.equal(existsSync(join(runDir, "meta")), true);
});

it("keeps the idempotent claim after cleanup so a repeated old submission cannot run again", async () => {
	const counterFile = join(dir, "claim-counter");
	const first = await invoke(RUN_TOOL, { shell: "build", command: `printf c >> ${counterFile}; printf claim-once` });
	assert.equal(val(first).exitCode, 0);
	const runId = String(val(first).runId);
	assert.equal(await counter(counterFile), "c");
	const logged = await calls();
	const main = [...logged]
		.reverse()
		.find(
			(args) =>
				args[0] === "--machine" &&
				args[2] === "pane" &&
				args[3] === "run" &&
				String(args[5]).includes('eval "$(cat'),
		);
	assert.ok(main, "the original main script is in the call log");
	const resubmit = await new Promise<number | null>((resolve) => {
		const child = spawn(bin, ["--machine", ID_A, "pane", "run", "w1:p1", String(main[5])], { stdio: "ignore" });
		child.on("exit", (code) => resolve(code));
	});
	assert.equal(resubmit, 0);
	await new Promise((done) => setTimeout(done, 250));
	assert.equal(await counter(counterFile), "c", "the retained claim refuses a duplicate old run");
	const dirPath = join(remoteBase(ID_A), runId);
	assert.equal(existsSync(join(dirPath, "claim")), true);
});

it("refuses cleanup for another target, old identity or path escape", async () => {
	const currentHash = createHash("sha256").update(JSON.stringify(herdrPrefix())).digest("hex").slice(0, 24);
	assert.doesNotThrow(() =>
		assertCleanupTarget({ id: "run-abc", targetHash: currentHash, identity: "0123456789abcdef" }),
	);
	assert.throws(
		() => assertCleanupTarget({ id: "../run-abc", targetHash: currentHash, identity: "0123456789abcdef" }),
		/invalid run ID/,
	);
	assert.throws(
		() => assertCleanupTarget({ id: "run-abc", targetHash: "0".repeat(24), identity: "0123456789abcdef" }),
		/different Herdr target/,
	);
	assert.throws(() => assertCleanupTarget({ id: "run-abc", targetHash: currentHash }), /without a valid run identity/);
});

it("does not delete when remote meta identity is wrong, and never retries cleanup after a disconnect", async () => {
	const cleanupCount = async () =>
		(await calls()).filter(
			(args) => args[2] === "pane" && args[3] === "run" && String(args[5]).includes("PIH_CLEAN_DONE_"),
		).length;
	const beforeTamper = await cleanupCount();
	const tamperCounter = join(dir, "tamper-counter");
	await setState({ tamperMeta: true });
	const tampered = await invoke(RUN_TOOL, {
		shell: "build",
		command: `printf t >> ${tamperCounter}; printf tamper-ok`,
	});
	assert.equal(val(tampered).exitCode, 0);
	assert.equal(val(tampered).output, "tamper-ok");
	const tamperDir = join(remoteBase(ID_A), String(val(tampered).runId));
	assert.equal(existsSync(join(tamperDir, "output")), true, "mismatched identity must keep remote output");
	assert.equal(existsSync(join(tamperDir, "status")), true);
	assert.equal(await readFile(join(tamperDir, "meta"), "utf8"), "tampered");
	assert.equal((await cleanupCount()) - beforeTamper, 1, "a refused cleanup is not retried");

	const beforeOffline = await cleanupCount();
	const offlineCounter = join(dir, "offline-clean-counter");
	await setState({ failCleanupBeforeExec: true });
	const offline = await invoke(RUN_TOOL, {
		shell: "build",
		command: `printf o >> ${offlineCounter}; printf offline-clean-ok`,
	});
	assert.equal(val(offline).exitCode, 0);
	assert.equal(val(offline).output, "offline-clean-ok");
	const offlineDir = join(remoteBase(ID_A), String(val(offline).runId));
	assert.equal(existsSync(join(offlineDir, "output")), true, "an unconfirmed cleanup keeps remote output");
	assert.equal((await cleanupCount()) - beforeOffline, 1, "no blind retry after cleanup disconnect");
});

it("refuses cleanup through a symlinked run directory and keeps the real files", async () => {
	const symlinkCounter = join(dir, "symlink-counter");
	await setState({ symlinkRun: true });
	const result = await invoke(RUN_TOOL, {
		shell: "build",
		command: `printf s >> ${symlinkCounter}; printf symlink-ok`,
	});
	assert.equal(val(result).exitCode, 0);
	const runDir = join(remoteBase(ID_A), String(val(result).runId));
	assert.equal(existsSync(join(`${runDir}.real`, "output")), true, "symlink cleanup must not delete the real output");
	assert.equal(existsSync(join(`${runDir}.real`, "claim")), true);
});

