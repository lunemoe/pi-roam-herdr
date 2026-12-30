// Explicit remote machine mapping and target resolution: owner catalog validation, strict files, no fuzzy guesses.
// A scripted CLI stands in for Herdr's local `machine list --json`; no SSH connection, credential or real Herdr
// server is touched.
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { HerdrError, herdrProblem } from "../herdr-cli.ts";
import {
	listSavedHerdrMachines,
	planMappingChange,
	readRemoteMap,
	remoteMapPath,
	writeRemoteMap,
} from "../remote-map.ts";
import { resolveHerdrTarget } from "../target.ts";
import { hasMachineWork } from "../tools.ts";

const ID_A = "a".repeat(32);
const ID_B = "b".repeat(32);

const loc = (machine: string, folder = "/srv/app") => ({ machine, folder }) as never;

async function setup(t: { after(fn: () => Promise<void>): void }, machines: unknown) {
	const dir = await mkdtemp(join(tmpdir(), "herdr-remote-map-test-"));
	const bin = join(dir, "herdr");
	const log = join(dir, "calls.log");
	await writeFile(
		bin,
		`#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "machine" && args[1] === "list") {
  process.stdout.write(readFileSync(${JSON.stringify(join(dir, "machines.json"))}, "utf8"));
} else {
  process.stdout.write(JSON.stringify({ id: "test", error: { code: "unexpected", message: "unexpected command" } }));
  process.exit(1);
}`,
	);
	await chmod(bin, 0o755);
	await writeFile(join(dir, "machines.json"), JSON.stringify(machines));
	const saved = {
		PI_HERDR_BIN: process.env.PI_HERDR_BIN,
		PI_HERDR_CONFIG_DIR: process.env.PI_HERDR_CONFIG_DIR,
		PI_HERDR_MACHINE: process.env.PI_HERDR_MACHINE,
		PI_HERDR_SESSION: process.env.PI_HERDR_SESSION,
	};
	process.env.PI_HERDR_BIN = bin;
	process.env.PI_HERDR_CONFIG_DIR = join(dir, "config");
	delete process.env.PI_HERDR_MACHINE;
	delete process.env.PI_HERDR_SESSION;
	t.after(async () => {
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		await rm(dir, { recursive: true, force: true });
	});
	const calls = async () =>
		(await readFile(log, "utf8").catch(() => ""))
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as string[]);
	return { dir, bin, log, calls };
}

const MACHINES = [
	{ id: ID_A, label: "build-box", target: "deploy@example.invalid", session: "work", enabled: true, selected: false },
	{ id: ID_B, label: "old-box", target: "u@example.invalid", session: "default", enabled: false, selected: false },
];

it("reads only whitelisted saved machine fields and never returns SSH targets", async (t) => {
	const { calls } = await setup(t, MACHINES);
	const saved = await listSavedHerdrMachines();
	assert.deepEqual(saved, [
		{ id: ID_A, label: "build-box", session: "work", enabled: true, selected: false },
		{ id: ID_B, label: "old-box", session: "default", enabled: false, selected: false },
	]);
	assert.equal(JSON.stringify(saved).includes("example.invalid"), false);
	assert.deepEqual(await calls(), [["machine", "list", "--json"]]);
});

it("stores strict private mappings and rejects malformed, insecure or duplicate files", async (t) => {
	const { dir } = await setup(t, MACHINES);
	assert.deepEqual(await readRemoteMap(), []);
	await writeRemoteMap([{ machine: "m1", profile: ID_A }]);
	assert.deepEqual(await readRemoteMap(), [{ machine: "m1", profile: ID_A }]);
	const path = remoteMapPath();
	await chmod(path, 0o644);
	await assert.rejects(readRemoteMap(), /private regular file/);
	await chmod(path, 0o600);
	await writeFile(path, JSON.stringify({ version: 1, mappings: [{ machine: "m1", profile: "build-box" }] }));
	await assert.rejects(readRemoteMap(), /invalid Pi machine or Herdr profile id/);
	await writeFile(
		path,
		JSON.stringify({
			version: 1,
			mappings: [
				{ machine: "m1", profile: ID_A },
				{ machine: "m2", profile: ID_A },
			],
		}),
	);
	await assert.rejects(readRemoteMap(), /more than once/);
	await writeFile(path, "not json");
	await assert.rejects(readRemoteMap(), /not valid JSON/);
	// A symlink is refused, never followed.
	await rm(path);
	await writeFile(join(dir, "real.json"), JSON.stringify({ version: 1, mappings: [] }), { mode: 0o600 });
	const { symlink } = await import("node:fs/promises");
	await symlink(join(dir, "real.json"), path);
	await assert.rejects(readRemoteMap(), /must not be a symbolic link/);
});

it("plans owner mappings by exact profile id without enabling or guessing", () => {
	const machines = [
		{ machine: "m-remote", name: "Build box", thisDevice: false },
		{ machine: "m-local", name: "This device", thisDevice: true },
	];
	const saved = [
		{ id: ID_A, label: "build-box", session: "work", enabled: true, selected: false },
		{ id: ID_B, label: "old-box", session: "default", enabled: false, selected: false },
	];
	assert.deepEqual(planMappingChange([], { action: "set", machine: "m-remote", profile: ID_A }, machines, saved), [
		{ machine: "m-remote", profile: ID_A },
	]);
	assert.throws(
		() => planMappingChange([], { action: "set", machine: "m-local", profile: ID_A }, machines, saved),
		/This device cannot be mapped/,
	);
	assert.throws(
		() => planMappingChange([], { action: "set", machine: "missing", profile: ID_A }, machines, saved),
		/not available to the owner/,
	);
	assert.throws(
		() => planMappingChange([], { action: "set", machine: "m-remote", profile: "build-box" }, machines, saved),
		/choose a saved Herdr machine by its profile id/,
	);
	assert.throws(
		() => planMappingChange([], { action: "set", machine: "m-remote", profile: ID_B }, machines, saved),
		/disabled/,
	);
	assert.throws(
		() =>
			planMappingChange(
				[{ machine: "other", profile: ID_A }],
				{ action: "set", machine: "m-remote", profile: ID_A },
				machines,
				saved,
			),
		/already mapped to another Pi machine/,
	);
	assert.deepEqual(
		planMappingChange(
			[{ machine: "m-remote", profile: ID_A }],
			{ action: "remove", machine: "m-remote" },
			machines,
			saved,
		),
		[],
	);
});

it("resolves a mapped remote target only with Work and a saved enabled exact profile", async (t) => {
	const { calls } = await setup(t, MACHINES);
	const location = loc("m-remote");
	await assert.rejects(resolveHerdrTarget(location, "remote"), /no configured Herdr remote connection mapping/);
	await writeRemoteMap([{ machine: "m-remote", profile: ID_A }]);
	const target = await resolveHerdrTarget(location, "remote", process.env);
	assert.equal(target.kind, "remote");
	if (target.kind === "remote") {
		assert.equal(target.profile, ID_A);
		assert.equal(target.machine, "m-remote");
		assert.equal(target.label, "build-box");
		assert.equal(target.env.PI_HERDR_MACHINE, ID_A);
		assert.equal(target.env.PI_HERDR_SESSION, "");
		assert.match(target.key, new RegExp(ID_A));
	}
	assert.deepEqual(await calls(), [["machine", "list", "--json"]]);
	await assert.rejects(resolveHerdrTarget(location, "none"), /do not have Work/);
	await writeRemoteMap([
		{ machine: "m-remote", profile: ID_A },
		{ machine: "m-local", profile: ID_B },
	]);
	await assert.rejects(resolveHerdrTarget(loc("m-local", "/tmp"), "local"), /marked as This device but mapped/);
	await writeRemoteMap([{ machine: "m-remote", profile: ID_B }]);
	await assert.rejects(resolveHerdrTarget(location, "remote"), /is disabled/);
});

it("keeps the legacy PI_HERDR_MACHINE explicit and never falls back to local on a remote mapping", async (t) => {
	await setup(t, [
		...MACHINES,
		{ ...MACHINES[0], id: "c".repeat(32), label: "dup" },
		{ ...MACHINES[0], id: "d".repeat(32), label: "dup" },
	]);
	const legacy = await resolveHerdrTarget(undefined, undefined, { ...process.env, PI_HERDR_MACHINE: "build-box" });
	assert.equal(legacy.kind, "remote");
	if (legacy.kind === "remote") assert.equal(legacy.profile, ID_A);
	const local = await resolveHerdrTarget(loc("m-local", "/tmp"), "local", process.env);
	assert.equal(local.kind, "local");
	if (local.kind === "local") assert.equal(local.env.PI_HERDR_MACHINE, "");
	await assert.rejects(
		resolveHerdrTarget(undefined, undefined, { ...process.env, PI_HERDR_MACHINE: "dup" }),
		/matches more than one saved machine/,
	);
	await assert.rejects(
		resolveHerdrTarget(undefined, undefined, { ...process.env, PI_HERDR_MACHINE: "old-box" }),
		/is disabled/,
	);
});

it("classifies remote mapping and forwarding failures clearly without claiming a reconnect", () => {
	const disabled = herdrProblem(new HerdrError("machine_disabled", "machine 'build' is disabled"));
	assert.equal(disabled?.kind, "config");
	const forwarding = herdrProblem(
		new Error("remote Herdr does not support machine API forwarding; update Herdr on this machine"),
	);
	assert.equal(forwarding?.kind, "remote");
	const auth = herdrProblem(new Error("SSH authentication failed; host key verification failed"));
	assert.equal(auth?.kind, "auth");
	const noMap = herdrProblem(
		new Error(
			"herdr: this conversation works on another machine (m) that has no configured Herdr remote connection mapping",
		),
	);
	assert.equal(noMap?.kind, "config");
});

it("recognizes a live Work grant on a remote machine thing and not a stale or local one", () => {
	const remote = {
		thing: "remote-machine",
		kind: "pi.ssh.host",
		implements: "pi.environments.machine",
		granted: new Set(["work"]),
		ref: { state: { value: { kind: "live" } }, granted: new Set(["work"]) },
	};
	const held = { things: new Map([["machine@interface", [remote as never]]]) };
	assert.equal(hasMachineWork(held, "remote-machine"), true);
	remote.ref.granted.clear();
	assert.equal(hasMachineWork(held, "remote-machine"), false);
	remote.ref.granted.add("work");
	remote.ref.state.value.kind = "loading";
	assert.equal(hasMachineWork(held, "remote-machine"), false);
});
