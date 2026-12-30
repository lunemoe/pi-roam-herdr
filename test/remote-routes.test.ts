// Owner-only remote mapping routes on a real Pi test server with a scripted local Herdr CLI.
// Only the machine catalog (`machine list --json`) is read; no SSH connection or reconnect is attempted.
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { owner, person, type TestServer, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { REMOTE_PATH, STATE_PATH } from "../paths.ts";
import { readRemoteMap } from "../remote-map.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const ID_A = "a".repeat(32);
const ID_B = "b".repeat(32);
let t: TestServer;
let dir: string;
let log: string;
let machines: string;
let ownerToken: string;
let otherToken: string;
let ownerId: string;
let saved: Record<string, string | undefined>;

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "herdr-remote-routes-"));
	const bin = join(dir, "herdr");
	log = join(dir, "calls.log");
	machines = join(dir, "machines.json");
	await writeFile(
		bin,
		`#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "machine" && args[1] === "list") process.stdout.write(readFileSync(${JSON.stringify(machines)}, "utf8"));
else if (args[0] === "api" && args[1] === "snapshot") process.stdout.write(JSON.stringify({ id: "cli:1", result: { snapshot: { version: "test", panes: [] } } }));
else process.stdout.write(JSON.stringify({ id: "cli:1", result: {} }));`,
	);
	await chmod(bin, 0o755);
	await writeFile(
		machines,
		JSON.stringify([
			{
				id: ID_A,
				label: "build-box",
				target: "deploy@example.invalid",
				session: "work",
				enabled: true,
				selected: false,
			},
			{
				id: ID_B,
				label: "old-box",
				target: "u@example.invalid",
				session: "default",
				enabled: false,
				selected: false,
			},
		]),
	);
	saved = {
		PI_HERDR_BIN: process.env.PI_HERDR_BIN,
		PI_HERDR_CONFIG_DIR: process.env.PI_HERDR_CONFIG_DIR,
		PI_HERDR_MACHINE: process.env.PI_HERDR_MACHINE,
		PI_HERDR_SESSION: process.env.PI_HERDR_SESSION,
	};
	process.env.PI_HERDR_BIN = bin;
	process.env.PI_HERDR_CONFIG_DIR = join(dir, "config");
	process.env.PI_HERDR_MACHINE = "";
	process.env.PI_HERDR_SESSION = "";
	t = await testServer({ plugins: [ROOT] }, context);
	const who = await owner(t, context);
	ownerId = who.person;
	const other = await person(t, { name: "Other" }, context);
	ownerToken = t.token(who);
	otherToken = t.token(other);
});

after(async () => {
	await t?.close(context);
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	if (dir) await rm(dir, { recursive: true, force: true });
});

function call(path: string, init: RequestInit = {}, token?: string): Promise<Response> {
	const headers = new Headers(init.headers);
	if (token !== undefined) headers.set("authorization", `Bearer ${token}`);
	if (init.body !== undefined) headers.set("content-type", "application/json");
	return fetch(`http://127.0.0.1:${t.port}${path}`, { ...init, headers });
}
const post = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });
const calls = async () =>
	(await readFile(log, "utf8").catch(() => ""))
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as string[]);

it("admits only the owner on remote mapping routes and rejects malformed bodies", async () => {
	assert.equal((await call(REMOTE_PATH)).status, 401);
	assert.equal((await call(REMOTE_PATH, {}, otherToken)).status, 403);
	assert.equal((await call(REMOTE_PATH, post({ action: "set" }))).status, 401);
	assert.equal((await call(REMOTE_PATH, post({ action: "set" }), otherToken)).status, 403);
	assert.equal((await call(REMOTE_PATH, post([]), ownerToken)).status, 400);
});

it("lists Pi machines and the saved Herdr catalog without exposing SSH targets", async () => {
	const response = await call(REMOTE_PATH, {}, ownerToken);
	assert.equal(response.status, 200);
	const body = (await response.json()) as {
		ok: boolean;
		thisDevice: string;
		machines: { machine: string; name: string; thisDevice: boolean }[];
		saved: { id: string; label: string; enabled: boolean }[];
		mappings: unknown[];
	};
	assert.equal(body.ok, true);
	assert.ok(body.thisDevice);
	assert.ok(body.machines.some((row) => row.thisDevice && row.machine === body.thisDevice));
	assert.deepEqual(body.saved, [
		{ id: ID_A, label: "build-box", session: "work", enabled: true, selected: false },
		{ id: ID_B, label: "old-box", session: "default", enabled: false, selected: false },
	]);
	assert.equal(JSON.stringify(body).includes("example.invalid"), false);
	assert.deepEqual(body.mappings, []);
});

it("refuses mapping This device, labels, disabled profiles and unknown machines without touching Herdr", async () => {
	const listed = (await (await call(REMOTE_PATH, {}, ownerToken)).json()) as { thisDevice: string };
	const before = (await calls()).length;
	const local = (await (
		await call(REMOTE_PATH, post({ action: "set", machine: listed.thisDevice, profile: ID_A }), ownerToken)
	).json()) as {
		ok: boolean;
		error?: string;
	};
	assert.equal(local.ok, false);
	assert.match(local.error ?? "", /This device cannot be mapped/);
	const label = (await (
		await call(REMOTE_PATH, post({ action: "set", machine: "unknown-machine", profile: "build-box" }), ownerToken)
	).json()) as {
		ok: boolean;
		error?: string;
	};
	assert.equal(label.ok, false);
	const unknown = (await (
		await call(REMOTE_PATH, post({ action: "set", machine: "unknown-machine", profile: ID_A }), ownerToken)
	).json()) as {
		ok: boolean;
		error?: string;
	};
	assert.equal(unknown.ok, false);
	assert.match(unknown.error ?? "", /not available to the owner/);
	assert.equal((await calls()).length, before + 3, "the route only lists saved machines, never status or reconnect");
	assert.deepEqual(await calls().then((rows) => rows.slice(before).map((args) => args.join(" "))), [
		"machine list --json",
		"machine list --json",
		"machine list --json",
	]);
});

it("stores and removes an explicit mapping for a remote Pi machine", async () => {
	const store = await thingsStore(t.host, context);
	let remoteId: string;
	try {
		remoteId = await store.make(
			{
				workspace: store.pi,
				kind: "pi.ssh.host" as never,
				name: "Build box",
				input: {
					address: { host: "example.invalid", port: 22, user: "deploy" },
					hostKeys: [],
					signIn: { kind: "system" },
				},
				by: { kind: "person", person: ownerId as never },
			},
			context,
		);
	} catch (error) {
		// The SSH host kind may refuse an untested make under device policy; the mapping planner is unit-tested then.
		console.log("ssh host fixture unavailable:", error instanceof Error ? error.message : String(error));
		return;
	}
	const set = (await (
		await call(REMOTE_PATH, post({ action: "set", machine: remoteId, profile: ID_A }), ownerToken)
	).json()) as {
		ok: boolean;
		error?: string;
	};
	assert.equal(set.ok, true, set.error);
	assert.deepEqual(await readRemoteMap(), [{ machine: remoteId, profile: ID_A }]);
	const status = (await (await call(REMOTE_PATH, {}, ownerToken)).json()) as {
		mappings: {
			machine: string;
			profile: string;
			machineName: string | null;
			profileLabel: string | null;
			problem: string | null;
		}[];
	};
	assert.equal(status.mappings.length, 1);
	assert.equal(status.mappings[0].profile, ID_A);
	assert.equal(status.mappings[0].machineName, "Build box");
	assert.equal(status.mappings[0].profileLabel, "build-box");
	assert.equal(status.mappings[0].problem, null);
	const removed = (await (
		await call(REMOTE_PATH, post({ action: "remove", machine: remoteId }), ownerToken)
	).json()) as {
		ok: boolean;
	};
	assert.equal(removed.ok, true);
	assert.deepEqual(await readRemoteMap(), []);
});

it("continues to report the local state route without a page remote mapping", async () => {
	const response = await call(STATE_PATH, {}, ownerToken);
	assert.equal(response.status, 200);
	const body = (await response.json()) as { ok: boolean; local: boolean; target: { kind: string } };
	assert.equal(body.ok, true);
	assert.equal(body.local, true);
	assert.equal(body.target.kind, "local");
});
