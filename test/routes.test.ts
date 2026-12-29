// The Herdr routes on a real server with a fake Herdr CLI: only the machine's owner reaches them, pane reads are
// verbatim text, input is ordered (a line with Enter through pane run), and bad input is refused before Herdr runs.

import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { owner, person, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { FOCUS_PATH, INPUT_PATH, PANE_PATH, STATE_PATH } from "../paths.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let t: TestServer;
let dir: string;
let log: string;
let out: string;
let ownerToken: string;
let otherToken: string;
const saved = { bin: process.env.PI_HERDR_BIN, log: process.env.FAKE_LOG, out: process.env.FAKE_OUT };

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "herdr-routes-"));
	const bin = join(dir, "herdr");
	log = join(dir, "calls.log");
	out = join(dir, "pane.out");
	await writeFile(
		bin,
		`#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "api" && args[1] === "snapshot") {
	process.stdout.write(JSON.stringify({ id: "cli:1", result: { snapshot: { version: "test", workspaces: [] } } }));
} else if (args[0] === "pane" && args[1] === "read") {
	process.stdout.write(existsSync(process.env.FAKE_OUT) ? readFileSync(process.env.FAKE_OUT, "utf8") : "");
} else {
	process.stdout.write(JSON.stringify({ id: "cli:1", result: {} }));
}
`,
	);
	await chmod(bin, 0o755);
	process.env.PI_HERDR_BIN = bin;
	process.env.FAKE_LOG = log;
	process.env.FAKE_OUT = out;
	t = await testServer({ plugins: [ROOT] }, context);
	ownerToken = t.token(await owner(t, context));
	otherToken = t.token(await person(t, { name: "Other" }, context));
});

after(async () => {
	await t?.close(context);
	await rm(dir, { recursive: true, force: true });
	for (const [key, value] of [
		["PI_HERDR_BIN", saved.bin],
		["FAKE_LOG", saved.log],
		["FAKE_OUT", saved.out],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

beforeEach(async () => {
	await writeFile(log, "");
	await writeFile(out, "");
});

function call(path: string, init: RequestInit = {}, token?: string): Promise<Response> {
	const headers = new Headers(init.headers);
	if (token !== undefined) headers.set("authorization", `Bearer ${token}`);
	if (init.body !== undefined) headers.set("content-type", "application/json");
	return fetch(`http://127.0.0.1:${t.port}${path}`, { ...init, headers });
}

async function calls(): Promise<string[][]> {
	const text = await readFile(log, "utf8").catch(() => "");
	return text
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as string[]);
}

const routes = [
	{ method: "GET", path: STATE_PATH },
	{ method: "GET", path: `${PANE_PATH}?pane=w1:p1` },
	{ method: "POST", path: INPUT_PATH, body: JSON.stringify({ pane: "w1:p1", text: "x" }) },
	{ method: "POST", path: FOCUS_PATH, body: JSON.stringify({ workspace: "w1" }) },
];

it("admits only the owner on every route", async () => {
	for (const route of routes) {
		const init = { method: route.method, body: route.body };
		assert.equal((await call(route.path, init)).status, 401, `unsigned ${route.method} ${route.path}`);
		assert.equal((await call(route.path, init, otherToken)).status, 403, `non-owner ${route.method} ${route.path}`);
	}
	assert.deepEqual(await calls(), []);
	for (const route of routes) {
		const response = await call(route.path, { method: route.method, body: route.body }, ownerToken);
		assert.equal(response.status, 200, `owner ${route.method} ${route.path}`);
		assert.equal((await response.json()).ok, true);
	}
});

it("reads JSON-looking pane output verbatim", async () => {
	const raw = '{"id":"cli:1","result":{"screen":"literal"}}\n';
	await writeFile(out, raw);
	const response = await call(`${PANE_PATH}?pane=w1:p1&lines=20`, {}, ownerToken);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { ok: true, text: raw });
	assert.deepEqual(await calls(), [["pane", "read", "w1:p1", "--source", "recent", "--lines", "20"]]);
});

it("uses pane run for a line with Enter, and sends other text before ordered keys", async () => {
	const line = await call(
		INPUT_PATH,
		{ method: "POST", body: JSON.stringify({ pane: "w1:p1", text: "echo hi", keys: ["enter"] }) },
		ownerToken,
	);
	assert.equal(line.status, 200);
	assert.deepEqual(await calls(), [["pane", "run", "w1:p1", "echo hi"]]);

	await writeFile(log, "");
	const mixed = await call(
		INPUT_PATH,
		{ method: "POST", body: JSON.stringify({ pane: "w1:p1", text: "abc", keys: ["tab", "left", "enter"] }) },
		ownerToken,
	);
	assert.equal(mixed.status, 200);
	assert.deepEqual(await calls(), [
		["pane", "send-text", "w1:p1", "abc"],
		["pane", "send-keys", "w1:p1", "tab", "left", "enter"],
	]);
});

it("rejects malformed input, invalid pane or key, and text over 65536 UTF-8 bytes", async () => {
	const bad: { path: string; init: RequestInit }[] = [
		{ path: INPUT_PATH, init: { method: "POST", body: "{" } },
		{ path: INPUT_PATH, init: { method: "POST", body: JSON.stringify({ pane: "bad pane", text: "x" }) } },
		{ path: INPUT_PATH, init: { method: "POST", body: JSON.stringify({ pane: "w1:p1", keys: ["bad key"] }) } },
		{
			path: INPUT_PATH,
			init: { method: "POST", body: JSON.stringify({ pane: "w1:p1", text: "é".repeat(32769) }) },
		},
		{ path: INPUT_PATH, init: { method: "POST", body: JSON.stringify({ pane: "w1:p1" }) } },
		{ path: `${PANE_PATH}?pane=bad`, init: {} },
		{ path: FOCUS_PATH, init: { method: "POST", body: JSON.stringify({ workspace: "bad workspace" }) } },
	];
	for (const one of bad) {
		assert.equal((await call(one.path, one.init, ownerToken)).status, 400, `${one.path} ${one.init.body ?? ""}`);
	}
	assert.deepEqual(await calls(), []);
});
