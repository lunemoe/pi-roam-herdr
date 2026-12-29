// Linux integration check. All CLI and observer calls share a fresh Core, socket and state directory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { coreState, stopCore } from "../core-state.ts";

const binary = execFileSync("which", [process.argv[2] ?? "herdr-core"], { encoding: "utf8" }).trim();
const home = await mkdtemp(join(tmpdir(), "ha-core-"));
const socket = join(home, "fixture.sock");
const env = {
	HOME: home,
	PATH: process.env.PATH,
	SHELL: "/bin/bash",
	XDG_RUNTIME_DIR: home,
	XDG_STATE_HOME: home,
	XDG_CONFIG_HOME: home,
	XDG_DATA_HOME: home,
	HC_SESSION: "fixture",
	HC_SOCKET: socket,
	PI_HERDR_CORE_BIN: binary,
};
for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, env);
const hc = (...args) =>
	JSON.parse(execFileSync(binary, ["--json", ...args], { cwd: home, env, timeout: 8000, encoding: "utf8" }));
const observe = async (phase, address) => {
	const until = Date.now() + 7000;
	while (Date.now() < until) {
		const state = coreState();
		if (
			state.phase === phase &&
			state.terminals.length === (address ? 1 : 0) &&
			state.terminals[0]?.address === address
		) {
			console.log(phase, address ?? "empty");
			return;
		}
		await delay(40);
	}
	assert.fail(JSON.stringify(coreState()));
};
try {
	await observe("unavailable");
	assert.equal(existsSync(socket), false);
	const { version } = hc("server", "start");
	console.log("test Core", version);
	await observe("ready");
	await delay(400);
	const first = hc("run", "--bg", "/usr/bin/sleep 20");
	await observe("ready", first.address);
	hc("kill", first.address);
	await observe("ready");
	hc("server", "stop");
	await observe("unavailable");
	assert.equal(existsSync(socket), false);
	hc("server", "start");
	const next = hc("run", "--bg", "/usr/bin/sleep 20");
	await observe("ready", next.address);
	await delay(400);
	hc("kill", next.address);
	await observe("ready");
	console.log("events and offline reconciliation passed");
} finally {
	stopCore();
	if (existsSync(socket)) hc("server", "stop");
	await rm(home, { force: true, recursive: true });
}
