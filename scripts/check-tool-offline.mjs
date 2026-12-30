// Real isolated Herdr 0.9.5 with automatic start switched off: agent tools explain an offline server without starting
// it, then recover once it is started manually. Uses a temporary home, named session and server; no existing panes,
// agents or user service are touched. The enabled auto-start path is covered by check-server-autostart.mjs.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { writeAutoStart } from "../server-start.ts";
import { CLOSE_TOOL, LIST_TOOL, OPEN_TOOL, RUN_TOOL, TREE_TOOL } from "../tool-names.ts";
import { herdrTools } from "../tools.ts";

const home = await mkdtemp(join(tmpdir(), "herdr-tool-offline-"));
const name = `tool-${home.split("-").at(-1).toLowerCase()}`;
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
	PI_HERDR_CONFIG_DIR: join(home, "plugin-config"),
});
await writeAutoStart(false, process.env);

function status() {
	const run = spawnSync("herdr", ["--session", name, "status", "--json"], {
		env: process.env,
		encoding: "utf8",
		timeout: 7000,
	});
	if (run.status !== 0) throw new Error("Herdr status command failed");
	return JSON.parse(run.stdout).server;
}

let server;
async function start() {
	if (server && server.exitCode === null) return;
	server = spawn("herdr", ["--session", name, "server"], { env: process.env, stdio: "ignore" });
	for (let i = 0; i < 50; i++) {
		await delay(100);
		if (server.exitCode !== null) throw new Error("Herdr test server exited early");
		if (status().running) return;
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

const tools = herdrTools(
	"session:test",
	async () => ({ machine: "local", folder: home }),
	undefined,
	async () => true,
);
const invoke = (name, args = {}) => tools.find((tool) => tool.name === name).execute(args, { conversationId: 1 }, {});

function assertOffline(error) {
	assert.ok(error instanceof Error);
	assert.match(error.message, /Herdr is not running/);
	assert.match(error.message, /Automatic local start/);
	assert.match(error.message, /open the Herdr panel or start it in a terminal/);
	assert.match(error.message, /retry this call/);
	assert.match(error.message, /server_not_running/);
	assert.doesNotMatch(error.message, /herdr\.sock/);
	assert.ok(!error.message.includes(home));
}

try {
	assert.equal(status().running, false, "isolated Herdr starts offline");
	const offline = await Promise.allSettled([invoke(LIST_TOOL), invoke(TREE_TOOL)]);
	assert.equal(offline.length, 2);
	for (const result of offline) {
		assert.equal(result.status, "rejected");
		assertOffline(result.reason);
	}
	assert.equal(status().running, false, "a tool failure must not start Herdr");

	await start();
	assert.deepEqual(await invoke(LIST_TOOL).then((value) => value.structuredOutput), { shells: [] });
	const opened = await invoke(OPEN_TOOL, { name: "probe", cwd: home });
	assert.equal(opened.structuredOutput.shell, "probe");
	assert.match(String(opened.structuredOutput.pane), /^w\d+:p\d+$/);
	const ran = await invoke(RUN_TOOL, { shell: "probe", command: "printf real-ok" });
	assert.equal(ran.structuredOutput.exitCode, 0);
	assert.equal(ran.structuredOutput.output, "real-ok");
	const tree = await invoke(TREE_TOOL);
	assert.ok(tree.structuredOutput.panes.some((pane) => pane.pane === opened.structuredOutput.pane));
	await invoke(CLOSE_TOOL, { shell: "probe" });

	await stop();
	const lost = await invoke(LIST_TOOL).then(
		() => assert.fail("stopped Herdr must not answer a snapshot"),
		(error) => error,
	);
	assertOffline(lost);

	await start();
	const recovered = await invoke(LIST_TOOL);
	assert.deepEqual(recovered.structuredOutput, { shells: [] });
	const version = (await invoke(TREE_TOOL)).structuredOutput.version;
	assert.equal(version, "0.9.5");
	console.log(
		"real isolated Herdr (auto-start off): offline tools explain without starting -> manual start -> run shell -> stop -> explain -> start -> recover",
	);
} finally {
	await stop().catch(() => {});
	await rm(home, { recursive: true, force: true });
	for (const key of Object.keys(process.env)) delete process.env[key];
	Object.assign(process.env, saved);
}
