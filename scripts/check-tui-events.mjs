// Real isolated Herdr 0.9.5 subscription: refresh hints, source loss and recovery. No existing panes are touched.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { herdrSnapshot } from "../herdr-cli.ts";
import { tuiEvents } from "../tui-events.ts";

const home = await mkdtemp(join(tmpdir(), "ha-events-"));
const name = `events-${home.split("-").at(-1).toLowerCase()}`;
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
await mkdir(env.TMPDIR);
for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, env, { PI_HERDR_SESSION: name });
function cli(args) {
	const run = spawnSync("herdr", ["--session", name, ...args], {
		env: process.env,
		encoding: "utf8",
		timeout: 7000,
	});
	if (run.status !== 0) throw new Error("Herdr command failed");
	return JSON.parse(run.stdout);
}
let server;
async function start() {
	server = spawn("herdr", ["--session", name, "server"], { env: process.env, stdio: "ignore" });
	for (let i = 0; i < 50; i++) {
		await delay(100);
		if (server.exitCode !== null) throw new Error("server exited");
		if (cli(["status", "--json"]).server?.running) return;
	}
	throw new Error("server not ready");
}
async function stop() {
	if (!server || server.exitCode !== null) return;
	server.kill("SIGTERM");
	await Promise.race([once(server, "exit"), delay(2500)]);
	if (server.exitCode === null) {
		server.kill("SIGKILL");
		await once(server, "exit");
	}
}
const obs = tuiEvents();
const seen = [];
let close;
async function until(test, why) {
	for (let i = 0; i < 70; i++) {
		if (test()) return;
		await delay(100);
	}
	throw new Error(`Timed out: ${why} ${JSON.stringify(seen)}`);
}
try {
	await start();
	close = obs.watch((signal) => seen.push(signal));
	await until(() => seen.includes("live"), "initial live");
	seen.length = 0;
	cli(["workspace", "create", "--cwd", home, "--no-focus"]);
	await until(() => seen.includes("refresh"), "real change hint");
	assert.equal(seen.filter((s) => s === "refresh").length, 1);
	seen.length = 0;
	obs.update((await herdrSnapshot()).panes ?? []);
	await until(() => seen.includes("live"), "resubscribed with pane filters");
	assert.ok(seen.includes("poll"));
	seen.length = 0;
	await stop();
	await until(() => seen.includes("poll"), "loss falls back to polling");
	await start();
	await until(() => seen.includes("live"), "reconnected live");
	seen.length = 0;
	cli(["workspace", "create", "--cwd", home, "--no-focus"]);
	await until(() => seen.includes("refresh"), "change after reconnect");
	assert.equal(seen.filter((s) => s === "refresh").length, 1);
	console.log("real TUI subscription: live -> loss poll -> recovered live -> coalesced refresh");
} finally {
	close?.();
	obs.stop();
	await stop().catch(() => {});
	await rm(home, { recursive: true, force: true });
	for (const key of Object.keys(process.env)) delete process.env[key];
	Object.assign(process.env, saved);
}
