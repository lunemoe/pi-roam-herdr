// Real isolated Herdr 0.9.5 + temporary HTTP service: an Agent uses the session-scoped dev service tool to open its
// own session shell, start a real resident server, check health/verified ports/logs, restart, refuse another session,
// start concurrently without duplicates, and stop it. Temporary home, named session, disposable port; no user service.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { CLOSE_TOOL, OPEN_TOOL, SERVICE_TOOL } from "../tool-names.ts";
import { herdrTools } from "../tools.ts";

const home = await mkdtemp(join(tmpdir(), "herdr-agent-services-"));
const project = await mkdtemp(join(tmpdir(), "herdr-agent-project-"));
const name = `svc-${home.split("-").at(-1).toLowerCase()}`;
const saved = { ...process.env };
const env = {
	HOME: home,
	TMPDIR: join(home, "tmp"),
	XDG_RUNTIME_DIR: home,
	PATH: process.env.PATH,
	TERM: "xterm-256color",
	LANG: "C.UTF-8",
	SHELL: "/bin/bash",
};
await mkdir(env.TMPDIR, { recursive: true });
for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, env, {
	PI_HERDR_BIN: "herdr",
	PI_HERDR_SESSION: name,
	PI_HERDR_MACHINE: "",
	PI_HERDR_HISTORY: "",
	PI_HERDR_SCOPE: "",
	PI_HERDR_CORE_BIN: "",
});

function status() {
	const run = spawnSync("herdr", ["--session", name, "status", "--json"], {
		env: process.env,
		encoding: "utf8",
		timeout: 7000,
	});
	if (run.status !== 0) throw new Error("Herdr status failed");
	return JSON.parse(run.stdout).server;
}
let server;
async function start() {
	if (server && server.exitCode === null) return;
	server = spawn("herdr", ["--session", name, "server"], { env: process.env, stdio: "ignore" });
	for (let i = 0; i < 80; i++) {
		await delay(100);
		if (server.exitCode !== null) throw new Error("Herdr test server exited early");
		try {
			if (status().running) return;
		} catch {}
	}
	throw new Error("Herdr test server not ready");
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

async function freePort() {
	const s = createNetServer();
	await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
	const port = s.address().port;
	await new Promise((resolve) => s.close(resolve));
	return port;
}

const locationOf = async () => ({ machine: "local", folder: project });
const toolsA = herdrTools("agent-session-a", locationOf);
const toolsB = herdrTools("agent-session-b", locationOf);
const invoke = (tools, name, args = {}) =>
	tools.find((tool) => tool.name === name).execute(args, { conversationId: 1 }, {});

try {
	await start();
	// Agent opens its own session shell first.
	const opened = await invoke(toolsA, OPEN_TOOL, { name: "dev", cwd: project });
	assert.equal(opened.structuredOutput.shell, "dev");
	await delay(500);

	const port = await freePort();
	const command = `${process.execPath} -e 'console.log("real-agent-log"); require("http").createServer((q,s)=>s.end("ok")).listen(${port},"127.0.0.1")'`;
	const started = await invoke(toolsA, SERVICE_TOOL, {
		action: "start",
		shell: "dev",
		name: "web",
		command,
		port,
	});
	const web = started.structuredOutput.service;
	assert.equal(web.state, "running");
	assert.equal(web.readiness, "ready");
	assert.deepEqual(web.verifiedPorts, [port]);
	assert.equal(web.health.ok, true);
	assert.doesNotMatch(JSON.stringify(web), /require\(|process\.execPath/);
	const listed = await invoke(toolsA, SERVICE_TOOL, { action: "list" });
	assert.deepEqual(
		listed.structuredOutput.services.map((row) => [row.id, row.state]),
		[[web.id, "running"]],
	);
	const statusAnswer = await invoke(toolsA, SERVICE_TOOL, { action: "status", id: web.id });
	assert.equal(statusAnswer.structuredOutput.service.state, "running");
	const log = await invoke(toolsA, SERVICE_TOOL, { action: "log", id: web.id, lines: 5 });
	assert.match(log.structuredOutput.log, /real-agent-log/);
	const restarted = await invoke(toolsA, SERVICE_TOOL, { action: "restart", id: web.id });
	assert.equal(restarted.structuredOutput.service.state, "running");
	assert.deepEqual(restarted.structuredOutput.service.verifiedPorts, [port]);

	// Another session cannot see or control this session's service or shell.
	assert.deepEqual((await invoke(toolsB, SERVICE_TOOL, { action: "list" })).structuredOutput.services, []);
	await assert.rejects(
		() => invoke(toolsB, SERVICE_TOOL, { action: "stop", id: web.id }),
		/no dev service .* in this session/,
	);
	await assert.rejects(
		() =>
			invoke(toolsB, SERVICE_TOOL, {
				action: "start",
				shell: "dev",
				name: "other",
				command: "echo nope",
			}),
		/no live shell named "dev"/,
	);

	// Concurrent starts of one new service: one starts, the other refuses safely; no duplicate process.
	const racePort = await freePort();
	const raceCommand = `${process.execPath} -e 'require("http").createServer((q,s)=>s.end("ok")).listen(${racePort},"127.0.0.1")'`;
	const race = await Promise.allSettled([
		invoke(toolsA, SERVICE_TOOL, {
			action: "start",
			shell: "dev",
			name: "race",
			command: raceCommand,
			port: racePort,
		}),
		invoke(toolsA, SERVICE_TOOL, {
			action: "start",
			shell: "dev",
			name: "race",
			command: raceCommand,
			port: racePort,
		}),
	]);
	const won = race.filter((entry) => entry.status === "fulfilled");
	const lost = race.filter((entry) => entry.status === "rejected");
	assert.equal(won.length, 1);
	assert.equal(lost.length, 1);
	assert.match(
		String(lost[0].reason?.message ?? lost[0].reason),
		/already exists|already listening|declared by running/,
	);
	const afterRace = await invoke(toolsA, SERVICE_TOOL, { action: "list" });
	const races = afterRace.structuredOutput.services.filter((row) => row.name === "race");
	assert.equal(races.length, 1);
	assert.equal(races[0].state, "running");
	assert.deepEqual(races[0].verifiedPorts, [racePort]);
	const raceId = races[0].id;

	// A real startup failure is reported with its exit code and bounded log, then left stopped.
	const broken = await invoke(toolsA, SERVICE_TOOL, {
		action: "start",
		shell: "dev",
		name: "broken",
		command: "echo broken-agent-service >&2; exit 7",
	});
	assert.equal(broken.structuredOutput.service.state, "start_failed");
	assert.equal(broken.structuredOutput.service.exit.code, 7);
	const brokenLog = await invoke(toolsA, SERVICE_TOOL, { action: "log", id: broken.structuredOutput.service.id });
	assert.match(brokenLog.structuredOutput.log, /broken-agent-service/);

	for (const id of [web.id, raceId]) {
		const stopped = await invoke(toolsA, SERVICE_TOOL, { action: "stop", id });
		assert.equal(stopped.structuredOutput.service.state, "stopped");
		assert.deepEqual(stopped.structuredOutput.service.verifiedPorts, []);
	}
	await invoke(toolsA, CLOSE_TOOL, { shell: "dev" });
	console.log(
		"real isolated Herdr: agent opens shell -> starts real HTTP service -> health/verified port/log -> restart -> cross-session refusal -> concurrent start once -> failure -> stop",
	);
} finally {
	await stop().catch(() => {});
	await rm(home, { recursive: true, force: true });
	await rm(project, { recursive: true, force: true });
	for (const key of Object.keys(process.env)) delete process.env[key];
	Object.assign(process.env, saved);
}
