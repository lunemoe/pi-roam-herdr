// Real isolated Herdr 0.9.5 with a temporary home and named sessions: local auto-start -> use -> reuse -> manual stop
// stays stopped -> explicit start -> stale socket recovery -> concurrent starts -> missing CLI -> switch off ->
// authorization, plus environment isolation of the spawned server. Never touches the user's service or config.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startLocalHerdrServer, writeAutoStart } from "../server-start.ts";
import { LIST_TOOL, OPEN_TOOL, RUN_TOOL } from "../tool-names.ts";
import { herdrTools } from "../tools.ts";

const home = await mkdtemp(join(tmpdir(), "herdr-autostart-live-"));
const name = `auto-${home.split("-").at(-1).toLowerCase()}`;
const offName = `${name}-off`;
const authName = `${name}-auth`;
const saved = { ...process.env };
const env = {
	HOME: home,
	USER: process.env.USER ?? "zero",
	LOGNAME: process.env.LOGNAME ?? process.env.USER ?? "zero",
	SHELL: process.env.SHELL || "/bin/bash",
	PATH: process.env.PATH,
	TMPDIR: join(home, "tmp"),
	XDG_RUNTIME_DIR: home,
	TERM: "xterm-256color",
	LANG: "C.UTF-8",
};
await mkdir(env.TMPDIR, { recursive: true });
for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, env, {
	PI_HERDR_BIN: "herdr",
	PI_HERDR_SESSION: name,
	PI_HERDR_CONFIG_DIR: join(home, "plugin-config"),
	OPENAI_API_KEY: "test-secret-key",
	PI_ROAM_TOKEN: "test-secret-token",
	RADIUS_TOKEN: "test-secret-radius",
});

function status(session = name) {
	const run = spawnSync("herdr", ["--session", session, "status", "--json"], {
		env: process.env,
		encoding: "utf8",
		timeout: 7000,
	});
	if (run.status !== 0) throw new Error("Herdr status command failed");
	return JSON.parse(run.stdout).server;
}

function serverPids(session = name) {
	const pids = [];
	for (const entry of readdirSync("/proc")) {
		if (!/^\d+$/.test(entry)) continue;
		let cmdline;
		try {
			cmdline = readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0").filter(Boolean);
		} catch {
			continue;
		}
		if (!cmdline.some((part) => part.endsWith("herdr"))) continue;
		const at = cmdline.indexOf("--session");
		if (at === -1 || cmdline[at + 1] !== session || !cmdline.includes("server")) continue;
		pids.push(Number(entry));
	}
	return pids.sort((a, b) => a - b);
}

async function waitStopped(session = name) {
	for (let i = 0; i < 40; i++) {
		if (!status(session).running && serverPids(session).length === 0) return;
		await delay(100);
	}
	throw new Error(`Herdr session ${session} did not stop`);
}

async function stopServer(session = name) {
	spawnSync("herdr", ["--session", session, "server", "stop"], {
		env: process.env,
		encoding: "utf8",
		timeout: 7000,
	});
	for (let i = 0; i < 30; i++) {
		if (!status(session).running && serverPids(session).length === 0) return;
		await delay(100);
	}
	for (const pid of serverPids(session)) {
		try {
			process.kill(pid, "SIGTERM");
		} catch {}
	}
	await waitStopped(session);
}

function makeTools(session, access) {
	return herdrTools(
		`session:${session}`,
		async () => ({ machine: "local", folder: home }),
		undefined,
		async () => access,
	);
}

const invoke = (tools, toolName, args = {}) =>
	tools.find((tool) => tool.name === toolName).execute(args, { conversationId: 1 }, {});

function assertOffline(error) {
	assert.ok(error instanceof Error);
	assert.match(error.message, /Herdr is not running/);
	assert.match(error.message, /Automatic local start/);
	assert.doesNotMatch(error.message, /herdr\.sock/);
	assert.ok(!error.message.includes(home));
	return true;
}

try {
	assert.equal(status().running, false, "isolated Herdr starts offline");
	await writeAutoStart(true, process.env);

	// Authorized local agent first real use: start, then use the real shell and reuse the same server.
	const tools = makeTools(name, true);
	const listed = await invoke(tools, LIST_TOOL);
	assert.deepEqual(listed.structuredOutput, { shells: [] });
	assert.equal(status().running, true, "first use auto-started the local server");
	const pids = serverPids();
	assert.equal(pids.length, 1, "one background server process");
	const pid = pids[0];
	const cmdline = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
	assert.ok(cmdline.includes("server"), "headless herdr server, no TUI");
	const serverEnv = Object.fromEntries(
		readFileSync(`/proc/${pid}/environ`, "utf8")
			.split("\0")
			.filter(Boolean)
			.map((part) => {
				const at = part.indexOf("=");
				return [part.slice(0, at), part.slice(at + 1)];
			}),
	);
	assert.equal(serverEnv.HOME, home);
	assert.equal(serverEnv.USER, env.USER);
	assert.equal(serverEnv.LOGNAME, env.LOGNAME);
	assert.equal(serverEnv.SHELL, env.SHELL);
	assert.equal(serverEnv.PATH, env.PATH);
	assert.equal(serverEnv.OPENAI_API_KEY, undefined);
	assert.equal(serverEnv.PI_ROAM_TOKEN, undefined);
	assert.equal(serverEnv.RADIUS_TOKEN, undefined);
	assert.equal(serverEnv.HERDR_ENV, undefined);
	const opened = await invoke(tools, OPEN_TOOL, { name: "probe", cwd: home });
	assert.equal(opened.structuredOutput.shell, "probe");
	const ran = await invoke(tools, RUN_TOOL, { shell: "probe", command: "printf live-ok" });
	assert.equal(ran.structuredOutput.exitCode, 0);
	assert.equal(ran.structuredOutput.output, "live-ok");
	assert.deepEqual(serverPids(), [pid], "using shells keeps the same server");
	const reused = await startLocalHerdrServer({ env: process.env });
	assert.deepEqual(reused, { ok: true, state: "already_running" });
	assert.deepEqual(serverPids(), [pid], "an online server is never replaced");

	// A manual stop must stay stopped when the same worker calls again (no background polling restart).
	await stopServer();
	assert.equal(status().running, false);
	await assert.rejects(invoke(tools, LIST_TOOL), assertOffline);
	assert.equal(status().running, false, "manual stop is not pulled up by another call");
	assert.deepEqual(serverPids(), []);

	// An explicit start recovers and reuses the tool.
	const explicit = await startLocalHerdrServer({ env: process.env });
	assert.deepEqual(explicit, { ok: true, state: "started" });
	assert.equal(status().running, true);
	assert.deepEqual((await invoke(tools, LIST_TOOL)).structuredOutput, { shells: [] });

	// A crashed server leaves stale sockets; a fresh start must recover them.
	const crashPid = serverPids()[0];
	process.kill(crashPid, "SIGKILL");
	await delay(300);
	assert.equal(status().running, false);
	const socket = status().socket;
	assert.ok(socket && existsSync(socket), "crashed server leaves its stale socket");
	const recovered = await startLocalHerdrServer({ env: process.env });
	assert.deepEqual(recovered, { ok: true, state: "started" });
	assert.equal(status().running, true);
	const recoveredPids = serverPids();
	assert.equal(recoveredPids.length, 1);
	assert.notEqual(recoveredPids[0], crashPid);
	assert.deepEqual((await invoke(tools, LIST_TOOL)).structuredOutput, { shells: [] });

	// Concurrent starts produce one server.
	await stopServer();
	const concurrent = await Promise.all(Array.from({ length: 5 }, () => startLocalHerdrServer({ env: process.env })));
	for (const result of concurrent) assert.deepEqual(result, { ok: true, state: "started" });
	assert.equal(serverPids().length, 1, "concurrent starts spawn one server");
	await stopServer();

	// A missing CLI is reported as a concrete failure, not a hang.
	const missing = await startLocalHerdrServer({
		env: { ...process.env, PI_HERDR_BIN: join(home, "missing-herdr") },
	});
	assert.equal(missing.ok, false);
	if (!missing.ok) assert.equal(missing.code, "cli_missing");
	assert.equal(status().running, false);

	// The off switch prevents agent auto-start.
	process.env.PI_HERDR_SESSION = offName;
	await writeAutoStart(false, process.env);
	await assert.rejects(invoke(makeTools(offName, true), LIST_TOOL), assertOffline);
	assert.equal(status(offName).running, false);
	assert.deepEqual(serverPids(offName), []);

	// An unauthorized local conversation never starts the server.
	process.env.PI_HERDR_SESSION = authName;
	await writeAutoStart(true, process.env);
	await assert.rejects(invoke(makeTools(authName, false), LIST_TOOL));
	assert.equal(status(authName).running, false);
	assert.deepEqual(serverPids(authName), []);

	console.log(
		"real isolated Herdr 0.9.5: auto-start -> use -> reuse -> manual stop stays stopped -> explicit start -> stale socket -> concurrent -> missing CLI -> switch off -> authorization; env isolated",
	);
} finally {
	for (const session of [name, offName, authName]) {
		await stopServer(session).catch(() => {});
		for (const pid of serverPids(session)) {
			try {
				process.kill(pid, "SIGKILL");
			} catch {}
		}
	}
	await rm(home, { recursive: true, force: true });
	for (const key of Object.keys(process.env)) delete process.env[key];
	Object.assign(process.env, saved);
}
