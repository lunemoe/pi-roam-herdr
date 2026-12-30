// Local Herdr background server start: only explicit local not-running state, private setting, clean env, concurrency
// coalescing, slow starts, stale sockets, failure diagnostics and one authorized agent auto-start without replay.

import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	autoStartPath,
	herdrServerEnv,
	localServerStatus,
	readAutoStart,
	startLocalHerdrServer,
	writeAutoStart,
} from "../server-start.ts";
import { LIST_TOOL, OPEN_TOOL } from "../tool-names.ts";
import { herdrTools } from "../tools.ts";

type FakeState = {
	running?: boolean;
	statusMode?: "ok" | "auth" | "permission" | "timeout" | "invalid";
	serverMode?: "ok" | "fail" | "slow" | "hang";
	delayMs?: number;
	offline?: boolean;
};

async function setup(t: { after(fn: () => Promise<void>): void }) {
	const folder = await mkdtemp(join(tmpdir(), "herdr-autostart-"));
	const bin = join(folder, "fake-herdr.mjs");
	const stateFile = join(folder, "state.json");
	const log = join(folder, "calls.jsonl");
	await writeFile(
		bin,
		`#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const stateFile = ${JSON.stringify(stateFile)};
const logFile = ${JSON.stringify(log)};
appendFileSync(logFile, JSON.stringify({ args, env: process.env }) + "\\n");
const state = JSON.parse(readFileSync(stateFile, "utf8"));
let i = 0;
while (i < args.length && (args[i] === "--session" || args[i] === "--machine")) i += 2;
const cmd = args[i];
const sub = args[i + 1];
const fail = (code, message) => {
  process.stdout.write(JSON.stringify({ id: "test", error: { code, message } }) + "\\n");
  process.exit(1);
};
if (cmd === "status" && sub === "--json") {
  if (state.statusMode === "auth") fail("unauthorized", "authentication failed");
  if (state.statusMode === "permission") { process.stderr.write("connect /home/private-user/.config/herdr/herdr.sock: Permission denied\\n"); process.exit(1); }
  if (state.statusMode === "timeout") fail("timeout", "herdr status timed out after 5000 ms");
  if (state.statusMode === "invalid") { process.stdout.write("{}"); process.exit(0); }
  process.stdout.write(JSON.stringify({ server: { running: state.running === true } }) + "\\n");
} else if (cmd === "server") {
  const mode = state.serverMode ?? "ok";
  if (mode === "fail") {
    process.stderr.write("cannot start at /home/private-user/.config/herdr/herdr.sock\\npassword=hunter2 api_key=test-secret-key\\n");
    process.exit(3);
  }
  if (mode === "slow" || mode === "hang") await new Promise((done) => setTimeout(done, state.delayMs ?? 250));
  if (mode !== "hang") {
    state.running = true;
    state.offline = false;
    writeFileSync(stateFile, JSON.stringify(state));
  }
  process.exit(0);
} else if (cmd === "api" && sub === "snapshot") {
  if (state.offline) fail("server_not_running", "no herdr server is running at /home/private-user/.config/herdr/herdr.sock; run herdr to start or attach it");
  process.stdout.write(JSON.stringify({ id: "test", result: { snapshot: { panes: [] } } }) + "\\n");
} else {
  process.stdout.write(JSON.stringify({ id: "test", result: {} }) + "\\n");
}
`,
	);
	await chmod(bin, 0o755);
	const env: NodeJS.ProcessEnv = {
		HOME: folder,
		USER: "test-user",
		LOGNAME: "test-user",
		SHELL: "/bin/bash",
		PATH: process.env.PATH,
		TMPDIR: folder,
		LANG: "C.UTF-8",
		PI_HERDR_BIN: bin,
		PI_HERDR_CONFIG_DIR: join(folder, "plugin-config"),
		OPENAI_API_KEY: "test-secret-key",
		ANTHROPIC_API_KEY: "test-secret-ant",
		PI_ROAM_TOKEN: "test-secret-token",
		RADIUS_TOKEN: "test-secret-radius",
		HERDR_ENV: "1",
	};
	const saved = {
		HOME: process.env.HOME,
		PI_HERDR_BIN: process.env.PI_HERDR_BIN,
		PI_HERDR_CONFIG_DIR: process.env.PI_HERDR_CONFIG_DIR,
		PI_HERDR_MACHINE: process.env.PI_HERDR_MACHINE,
		PI_HERDR_SESSION: process.env.PI_HERDR_SESSION,
	};
	await writeFile(stateFile, JSON.stringify({ running: false }));
	t.after(async () => {
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		await rm(folder, { recursive: true, force: true });
	});
	const setState = (next: FakeState) => writeFile(stateFile, JSON.stringify({ running: false, ...next }));
	const calls = async () => {
		const text = await readFile(log, "utf8").catch(() => "");
		return text
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as { args: string[]; env: Record<string, string | undefined> });
	};
	const serverCalls = async () =>
		(await calls()).filter((row) => {
			let i = 0;
			while (i < row.args.length && (row.args[i] === "--session" || row.args[i] === "--machine")) i += 2;
			return row.args[i] === "server";
		});
	return { folder, bin, stateFile, log, env, setState, calls, serverCalls };
}

it("keeps the local auto-start setting private and fails closed when malformed", async (t) => {
	const { folder, env } = await setup(t);
	assert.equal(await readAutoStart(env), true, "missing setting defaults on");
	assert.equal(autoStartPath(env), join(folder, "plugin-config", "autostart.json"));
	await writeAutoStart(false, env);
	assert.equal(await readAutoStart(env), false);
	await writeAutoStart(true, env);
	assert.equal(await readAutoStart(env), true);
	await writeFile(autoStartPath(env), "{not json");
	assert.equal(await readAutoStart(env), false, "malformed setting stays off");
	await writeFile(autoStartPath(env), JSON.stringify({ version: 1, enabled: "yes" }));
	assert.equal(await readAutoStart(env), false);
});

it("gives the local server the user's login and shell without Pi secrets or Pi targets", () => {
	const clean = herdrServerEnv({
		HOME: "/home/example",
		USER: "example",
		LOGNAME: "example",
		SHELL: "/bin/zsh",
		PATH: "/usr/bin:/bin",
		XDG_RUNTIME_DIR: "/run/user/1000",
		LC_ALL: "C.UTF-8",
		HERDR_CONFIG_PATH: "/home/example/.config/herdr/config.toml",
		OPENAI_API_KEY: "test-secret-key",
		ANTHROPIC_API_KEY: "test-secret-ant",
		PI_ROAM_TOKEN: "test-secret-token",
		RADIUS_TOKEN: "test-secret-radius",
		PI_HERDR_BIN: "/opt/herdr",
		PI_HERDR_SESSION: "work",
		HERDR_ENV: "1",
	});
	assert.deepEqual(clean, {
		HOME: "/home/example",
		USER: "example",
		LOGNAME: "example",
		SHELL: "/bin/zsh",
		PATH: "/usr/bin:/bin",
		XDG_RUNTIME_DIR: "/run/user/1000",
		LC_ALL: "C.UTF-8",
		HERDR_CONFIG_PATH: "/home/example/.config/herdr/config.toml",
	});
});

it("starts a confirmed stopped local server once, reuses it, and passes no secrets in its environment", async (t) => {
	const { env, calls, serverCalls, setState } = await setup(t);
	await setState({ running: false, serverMode: "ok" });
	const first = await startLocalHerdrServer({ env, trigger: "manual" });
	assert.deepEqual(first, { ok: true, state: "started" });
	assert.equal((await localServerStatus(env)).kind, "running");
	const started = await serverCalls();
	assert.equal(started.length, 1);
	const server = started[0];
	assert.deepEqual(server.args, ["server"], "headless server command, never a TUI");
	assert.equal(server.env.HOME, env.HOME);
	assert.equal(server.env.USER, "test-user");
	assert.equal(server.env.LOGNAME, "test-user");
	assert.equal(server.env.SHELL, "/bin/bash");
	assert.equal(server.env.PATH, env.PATH);
	assert.equal(server.env.OPENAI_API_KEY, undefined);
	assert.equal(server.env.ANTHROPIC_API_KEY, undefined);
	assert.equal(server.env.PI_ROAM_TOKEN, undefined);
	assert.equal(server.env.RADIUS_TOKEN, undefined);
	assert.equal(server.env.HERDR_ENV, undefined);
	assert.equal(server.env.PI_HERDR_BIN, undefined);
	const second = await startLocalHerdrServer({ env, trigger: "manual" });
	assert.deepEqual(second, { ok: true, state: "already_running" });
	assert.equal((await serverCalls()).length, 1, "an online server is never replaced or spawned again");
	assert.ok((await calls()).some((row) => row.args[0] === "status"));
});

it("coalesces concurrent starts and waits for a slow server", async (t) => {
	const { env, serverCalls, setState } = await setup(t);
	await setState({ running: false, serverMode: "slow", delayMs: 220 });
	const results = await Promise.all(
		Array.from({ length: 6 }, () => startLocalHerdrServer({ env, trigger: "manual", timeoutMs: 4000, pollMs: 30 })),
	);
	for (const result of results) assert.deepEqual(result, { ok: true, state: "started" });
	assert.equal((await serverCalls()).length, 1, "one spawned server for concurrent callers");
	assert.equal((await localServerStatus(env)).kind, "running");
});

it("refuses to start on auth, permission, timeout, invalid status or a remote target", async (t) => {
	const { env, calls, serverCalls, setState } = await setup(t);
	for (const [statusMode, expected] of [
		["auth", "unauthorized"],
		["permission", "permission"],
		["timeout", "timeout"],
		["invalid", "status_invalid"],
	] as const) {
		await setState({ running: false, statusMode });
		const result = await startLocalHerdrServer({ env, trigger: "manual" });
		assert.equal(result.ok, false);
		if (!result.ok) assert.equal(result.code, expected, statusMode);
	}
	assert.equal((await serverCalls()).length, 0, "ambiguous or access errors never spawn");
	const remote = await startLocalHerdrServer({ env: { ...env, PI_HERDR_MACHINE: "saved" }, trigger: "manual" });
	assert.equal(remote.ok, false);
	if (!remote.ok) assert.equal(remote.code, "remote_target");
	assert.equal((await serverCalls()).length, 0);
	assert.ok((await calls()).some((row) => row.args[0] === "status"));
});

it("reports concrete sanitized diagnostics for an early exit, a missing CLI and a slow timeout", async (t) => {
	const { env, folder, setState } = await setup(t);
	await setState({ running: false, serverMode: "fail" });
	const failed = await startLocalHerdrServer({ env, trigger: "manual" });
	assert.equal(failed.ok, false);
	if (!failed.ok) {
		assert.equal(failed.code, "start_failed");
		assert.match(failed.diagnostic, /exited with code 3/);
		assert.doesNotMatch(failed.diagnostic, /hunter2|test-secret-key|private-user|herdr\.sock/);
	}
	const missing = await startLocalHerdrServer({
		env: { ...env, PI_HERDR_BIN: join(folder, "no-such-herdr") },
		trigger: "manual",
	});
	assert.equal(missing.ok, false);
	if (!missing.ok) assert.equal(missing.code, "cli_missing");
	await setState({ running: false, serverMode: "hang", delayMs: 260 });
	const slow = await startLocalHerdrServer({ env, trigger: "manual", timeoutMs: 100, pollMs: 20 });
	assert.equal(slow.ok, false);
	if (!slow.ok) {
		assert.equal(slow.code, "start_timeout");
		assert.match(slow.diagnostic, /did not become ready/);
	}
	await delay(300);
});

it("authorized local agents auto-start once on first use and never replay a failed call", async (t) => {
	const { env, folder, calls, serverCalls, setState } = await setup(t);
	Object.assign(process.env, {
		PI_HERDR_BIN: env.PI_HERDR_BIN,
		PI_HERDR_CONFIG_DIR: env.PI_HERDR_CONFIG_DIR,
		HOME: env.HOME,
		PI_HERDR_SESSION: "",
	});
	delete process.env.PI_HERDR_MACHINE;
	const tools = () =>
		herdrTools(
			"session:test",
			async () => ({ machine: "local", folder }) as never,
			undefined,
			async () => true,
		);
	const list = tools().find((tool) => tool.name === LIST_TOOL)!;
	await writeAutoStart(true, env);
	await setState({ running: false, serverMode: "ok", offline: true });
	const answer = await list.execute({}, { conversationId: 1 } as never, {} as never);
	assert.deepEqual(answer.structuredOutput, { shells: [] });
	assert.equal((await serverCalls()).length, 1);
	assert.equal((await localServerStatus(env)).kind, "running");
	// A later manual stop is not pulled up again by another agent call in the same worker.
	await setState({ running: false, serverMode: "ok", offline: true });
	await assert.rejects(
		list.execute({}, { conversationId: 1 } as never, {} as never),
		(error: unknown) => error instanceof Error && /Herdr is not running/.test(error.message),
	);
	assert.equal((await serverCalls()).length, 1);
	// A fresh worker honors the off switch and never starts.
	process.env.PI_HERDR_SESSION = "off";
	await writeAutoStart(false, env);
	const off = herdrTools(
		"session:off",
		async () => ({ machine: "local", folder: join(folder, "off") }) as never,
		undefined,
		async () => true,
	).find((tool) => tool.name === LIST_TOOL)!;
	await writeFile(join(folder, "off"), "");
	await assert.rejects(
		off.execute({}, { conversationId: 1 } as never, {} as never),
		(error: unknown) => error instanceof Error && /Herdr is not running/.test(error.message),
	);
	assert.equal((await serverCalls()).length, 1);
	// Ambiguous status timeout is not a start trigger.
	process.env.PI_HERDR_SESSION = "ambiguous";
	await writeAutoStart(true, env);
	await setState({ running: false, statusMode: "timeout", offline: true });
	const ambiguous = herdrTools(
		"session:ambiguous",
		async () => ({ machine: "local", folder: join(folder, "ambiguous") }) as never,
		undefined,
		async () => true,
	).find((tool) => tool.name === LIST_TOOL)!;
	await writeFile(join(folder, "ambiguous"), "");
	await assert.rejects(
		ambiguous.execute({}, { conversationId: 1 } as never, {} as never),
		(error: unknown) => error instanceof Error && /Herdr is not running/.test(error.message),
	);
	assert.equal((await serverCalls()).length, 1);
	// A failed start never replays the requested open.
	process.env.PI_HERDR_SESSION = "fresh";
	await setState({ running: false, serverMode: "fail", offline: true });
	const fresh = herdrTools(
		"session:fresh",
		async () => ({ machine: "local", folder: join(folder, "fresh") }) as never,
		undefined,
		async () => true,
	).find((tool) => tool.name === OPEN_TOOL)!;
	await writeFile(join(folder, "fresh"), "");
	await assert.rejects(
		fresh.execute({ name: "probe", cwd: join(folder, "fresh") }, { conversationId: 1 } as never, {} as never),
		(error: unknown) => error instanceof Error && /could not start the local Herdr server/.test(error.message),
	);
	const log = await calls();
	assert.equal(
		log.some((row) => row.args.includes("create")),
		false,
		"no workspace create was replayed",
	);
	// Unverified or denied access never starts the server.
	const before = (await serverCalls()).length;
	process.env.PI_HERDR_SESSION = "denied";
	await setState({ running: false, serverMode: "ok", offline: true });
	const denied = herdrTools(
		"session:denied",
		async () => ({ machine: "local", folder }) as never,
		undefined,
		async () => false,
	).find((tool) => tool.name === LIST_TOOL)!;
	await assert.rejects(denied.execute({}, { conversationId: 1 } as never, {} as never));
	process.env.PI_HERDR_SESSION = "unverified";
	const unverified = herdrTools("session:unverified", async () => ({ machine: "local", folder }) as never).find(
		(tool) => tool.name === LIST_TOOL,
	)!;
	await assert.rejects(unverified.execute({}, { conversationId: 1 } as never, {} as never));
	assert.equal((await serverCalls()).length, before);
});
