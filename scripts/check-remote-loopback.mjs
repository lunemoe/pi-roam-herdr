// Simulated remote acceptance: a real isolated Herdr 0.9.5 server and real bash stand behind a scripted Herdr CLI
// that forwards `--machine <profile>` commands to a local named session. This is loopback only: no SSH connection,
// no saved SSH machine, no credential and no user Herdr session is touched. It verifies the official remote API
// command surface (open, list, run with upload/claim/output fetch, timeout/collect, send/capture) as the plugin uses it.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { writeRemoteMap } from "../remote-map.ts";
import { CAPTURE_TOOL, CLOSE_TOOL, LIST_TOOL, OPEN_TOOL, RUN_TOOL, SEND_TOOL } from "../tool-names.ts";
import { herdrTools } from "../tools.ts";

const ID = "0123456789abcdef0123456789abcdef";
const home = await mkdtemp(join(tmpdir(), "herdr-remote-loop-"));
const name = `remote-loop-${home.split("-").at(-1).toLowerCase()}`;
const saved = { ...process.env };
const env = {
	HOME: home,
	TMPDIR: join(home, "tmp"),
	XDG_RUNTIME_DIR: home,
	XDG_STATE_HOME: join(home, "state"),
	XDG_CONFIG_HOME: join(home, "config"),
	PATH: process.env.PATH,
	TERM: "xterm-256color",
	LANG: "C.UTF-8",
	SHELL: "/bin/bash",
};
await mkdir(env.TMPDIR, { recursive: true });
const realHerdr = process.env.REAL_HERDR ?? "herdr";
const binDir = join(home, "bin");
const bin = join(binDir, "herdr.mjs");
const log = join(home, "calls.log");
await mkdir(binDir, { recursive: true });
await writeFile(
	bin,
	`#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const raw = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(raw) + "\\n");
if (raw[0] === "machine" && raw[1] === "list") {
  process.stdout.write(JSON.stringify([{ id: ${JSON.stringify(ID)}, label: "loop-box", target: "loop@127.0.0.1", session: "work", enabled: true, selected: false }]));
  process.exit(0);
}
if (raw[0] === "--machine") {
  if (raw[1] !== ${JSON.stringify(ID)}) {
    process.stdout.write(JSON.stringify({ id: "cli:test", error: { code: "unknown", message: "unknown machine" } }) + "\\n");
    process.exit(2);
  }
  const run = spawnSync(${JSON.stringify(realHerdr)}, ["--session", ${JSON.stringify(name)}, ...raw.slice(2)], { stdio: "inherit" });
  process.exit(run.status ?? 1);
}
process.stdout.write(JSON.stringify({ id: "cli:test", error: { code: "unexpected", message: "unexpected local command" } }) + "\\n");
process.exit(1);`,
);
await writeFile(join(binDir, "package.json"), JSON.stringify({ type: "module" }));
await chmod(bin, 0o755);

for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, env, {
	PI_HERDR_BIN: bin,
	PI_HERDR_CONFIG_DIR: join(home, "plugin-config"),
	PI_HERDR_SESSION: "",
});

function serverStatus() {
	const run = spawnSync(realHerdr, ["--session", name, "status", "--json"], {
		env: process.env,
		encoding: "utf8",
		timeout: 7000,
	});
	if (run.status !== 0) return undefined;
	try {
		return JSON.parse(run.stdout).server;
	} catch {
		return undefined;
	}
}
let server;
async function start() {
	if (server && server.exitCode === null) return;
	server = spawn(realHerdr, ["--session", name, "server"], { env: process.env, stdio: "ignore" });
	for (let i = 0; i < 60; i++) {
		await delay(100);
		if (server.exitCode !== null) throw new Error("isolated Herdr exited early");
		if (serverStatus()?.running) return;
	}
	throw new Error("isolated Herdr not ready");
}
async function stop() {
	if (!server || server.exitCode !== null) {
		server = undefined;
		return;
	}
	server.kill("SIGTERM");
	await Promise.race([once(server, "exit"), delay(2500)]);
	if (server.exitCode === null) {
		server.kill("SIGKILL");
		await once(server, "exit");
	}
	server = undefined;
}

const tools = herdrTools(
	"session:remote-loop",
	async () => ({ machine: "m-loop", folder: home }),
	undefined,
	async () => "remote",
);
const invoke = async (tool, args = {}) => {
	const found = tools.find((each) => each.name === tool);
	if (!found) throw new Error(`missing tool ${tool}`);
	return found.execute(args, { conversationId: 1 }, {});
};
const remoteHash = createHash("sha256")
	.update(JSON.stringify(["--machine", ID]))
	.digest("hex")
	.slice(0, 24);
const remoteRoot = `/tmp/pi-roam-herdr-${remoteHash}`;

try {
	assert.equal(serverStatus()?.running, false, "isolated Herdr starts offline");
	await start();
	await writeRemoteMap([{ machine: "m-loop", profile: ID }]);

	const opened = await invoke(OPEN_TOOL, { name: "probe", cwd: home });
	assert.equal(opened.structuredOutput.shell, "probe");
	assert.equal(opened.structuredOutput.cwd, home);
	const listed = await invoke(LIST_TOOL);
	assert.equal(listed.structuredOutput.shells[0]?.shell, "probe");

	const failed = await invoke(RUN_TOOL, {
		shell: "probe",
		command: "cd /tmp; export LOOP_VAR=works; printf loop-ok; printf loop-err >&2; false",
	});
	assert.equal(failed.structuredOutput.exitCode, 1);
	assert.match(String(failed.structuredOutput.output), /loop-ok/);
	assert.match(String(failed.structuredOutput.output), /loop-err/);
	const kept = await invoke(RUN_TOOL, { shell: "probe", command: 'printf \'%s:%s\' "$PWD" "$LOOP_VAR"' });
	assert.equal(kept.structuredOutput.exitCode, 0);
	assert.equal(kept.structuredOutput.output, "/tmp:works");

	const counterFile = join(home, "counter");
	const started = await invoke(RUN_TOOL, {
		shell: "probe",
		command: `printf x >> ${counterFile}; sleep 1.4; printf loop-late`,
		timeout: 1,
	});
	assert.equal(started.structuredOutput.timedOut, true);
	assert.equal(await readFile(counterFile, "utf8"), "x");
	const collected = await invoke(RUN_TOOL, { shell: "probe", collect: started.structuredOutput.runId, timeout: 6 });
	assert.equal(collected.structuredOutput.exitCode, 0);
	assert.equal(collected.structuredOutput.output, "loop-late");
	assert.equal(await readFile(counterFile, "utf8"), "x");

	const sent = await invoke(SEND_TOOL, { shell: "probe", text: "printf screen-loop", keys: ["enter"], waitMs: 500 });
	assert.match(String(sent.structuredOutput.screen), /screen-loop/);
	const captured = await invoke(CAPTURE_TOOL, { shell: "probe", source: "recent", lines: 80 });
	assert.match(String(captured.structuredOutput.text), /screen-loop/);
	await invoke(CLOSE_TOOL, { shell: "probe" });

	const calls = (await readFile(log, "utf8"))
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
	assert.ok(calls.some((args) => args[0] === "--machine" && args[1] === ID && args[2] === "workspace"));
	assert.ok(calls.some((args) => args[0] === "machine" && args[1] === "list"));
	console.log(
		"loopback remote (real Herdr 0.9.5 session, scripted --machine forwarding; no SSH): open/list/run/timeout-collect/send/capture/close ok",
	);
} finally {
	await stop().catch(() => {});
	await rm(remoteRoot, { recursive: true, force: true }).catch(() => {});
	await rm(home, { recursive: true, force: true }).catch(() => {});
	for (const key of Object.keys(process.env)) delete process.env[key];
	Object.assign(process.env, saved);
}
