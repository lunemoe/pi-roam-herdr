// The Herdr routes on a real server with a fake Herdr CLI: only the machine's owner reaches them, pane reads are
// verbatim text, input is ordered (a line with Enter through pane run), and bad input is refused before Herdr runs.

import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type PersonId, type SignInId } from "@earendil-works/pi-roam/v1";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { owner, person, type TestServer, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import {
	ATTACH_PATH,
	AUTOSTART_PATH,
	attachPath,
	CONTROL_PATH,
	CREATE_PATH,
	DELIVERY_PATH,
	DISCARD_PATH,
	EVENTS_PATH,
	FOCUS_PATH,
	INPUT_PATH,
	INTERRUPT_PATH,
	LINK_PATH,
	MANAGE_PATH,
	PANE_PATH,
	RECHECK_PATH,
	SERVER_PATH,
	STATE_PATH,
} from "../paths.ts";
import { ensureShellDirectory } from "../runner.ts";
import { readAutoStart, writeAutoStart } from "../server-start.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let t: TestServer;
let dir: string;
let log: string;
let out: string;
let ownerToken: string;
let otherToken: string;
type PersonWho = { kind: "person"; person: PersonId; name: string };
let ownerWho: PersonWho;
let otherWho: PersonWho;
let pidFile: string;
const saved = {
	bin: process.env.PI_HERDR_BIN,
	log: process.env.FAKE_LOG,
	out: process.env.FAKE_OUT,
	pid: process.env.FAKE_OBSERVE_PID,
	config: process.env.PI_HERDR_CONFIG_DIR,
	machine: process.env.PI_HERDR_MACHINE,
};

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "herdr-routes-"));
	const bin = join(dir, "herdr");
	log = join(dir, "calls.log");
	out = join(dir, "pane.out");
	pidFile = join(dir, "observe.pid");
	await writeFile(
		bin,
		`#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "api" && args[1] === "snapshot" && process.env.FAKE_OFFLINE === "1") {
	process.stdout.write(JSON.stringify({ id: "cli:1", error: { code: "server_not_running", message: "no herdr server is running at /home/example/.config/herdr/herdr.sock; run herdr to start or attach it" } }));
	process.exit(1);
} else if (args[0] === "status" && args[1] === "--json") {
	process.stdout.write(JSON.stringify({ server: { running: true, compatible: true, protocol: 22, socket: process.env.FAKE_OUT+".sock" } }));
} else if (args[0] === "api" && args[1] === "snapshot") {
	const panes = [{ pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", terminal_id: "term_1" }];
	if (process.env.FAKE_EXTRA_PANE === "1") panes.push({ pane_id: "w1:p9", workspace_id: "w1", tab_id: "w1:t1", terminal_id: "term_9", tokens: { pi_roam_session: "session:test", pi_roam_shell: "ci" } });
	process.stdout.write(JSON.stringify({ id: "cli:1", result: { snapshot: { version: "test", workspaces: [{ workspace_id: "w1", label: "One" }], tabs: [{ tab_id: "w1:t1", workspace_id: "w1", label: "Main" }], panes } } }));
} else if (args[0] === "workspace" && args[1] === "create" && args.includes("broken")) {
	process.stdout.write(JSON.stringify({ id: "cli:1", error: { code: "bad_label", message: "label refused" } }));
} else if (args[0] === "workspace" && args[1] === "create") {
	process.stdout.write(JSON.stringify({ id: "cli:1", result: { workspace: { workspace_id: "w2" }, tab: { tab_id: "w2:t1" }, root_pane: { pane_id: "w2:p1" } } }));
} else if (args[0] === "tab" && args[1] === "create") {
	process.stdout.write(JSON.stringify({ id: "cli:1", result: { tab: { tab_id: "w1:t2" }, root_pane: { pane_id: "w1:p3" } } }));
} else if (args[0] === "pane" && args[1] === "split") {
	process.stdout.write(JSON.stringify({ id: "cli:1", result: { pane: { pane_id: "w1:p2" } } }));
} else if (args[0] === "workspace" && args[1] === "rename" && args.includes("broken")) {
	process.stdout.write(JSON.stringify({ id: "cli:1", error: { code: "bad_label", message: "label refused" } }));
} else if (args[0] === "pane" && args[1] === "read") {
	process.stdout.write(existsSync(process.env.FAKE_OUT) ? readFileSync(process.env.FAKE_OUT, "utf8") : "");
} else if (args[0] === "terminal" && args[1] === "session" && args[2] === "observe") {
	const pane = args[3];
	if (process.env.FAKE_OBSERVE_PID) writeFileSync(process.env.FAKE_OBSERVE_PID, String(process.pid));
	if (pane === "w9:p9") {
		process.stderr.write("herdr: unknown command terminal session observe\\n");
		process.exit(2);
	}
	if (pane !== "w1:p2") {
		process.stdout.write('{"type":"terminal.frame", "seq":1, "encoding":"ansi", "width":240, "height":48, "full":true, "bytes":"aGVsbG8="}\\n');
		process.stdout.write('{"type":"terminal.frame", "seq":2, "encoding":"ansi", "width":240, "height":48, "full":false, "bytes":"IHdvcmxk"}\\n');
		process.stdout.write('{"type":"terminal.closed", "reason":"done"}\\n');
	}
	setInterval(() => {}, 1000);
} else {
	process.stdout.write(JSON.stringify({ id: "cli:1", result: {} }));
}
`,
	);
	await chmod(bin, 0o755);
	process.env.PI_HERDR_BIN = bin;
	process.env.FAKE_LOG = log;
	process.env.FAKE_OUT = out;
	process.env.FAKE_OBSERVE_PID = pidFile;
	process.env.PI_HERDR_CONFIG_DIR = join(dir, "plugin-config");
	delete process.env.PI_HERDR_MACHINE;
	t = await testServer({ plugins: [ROOT] }, context);
	ownerWho = await owner(t, context);
	otherWho = await person(t, { name: "Other" }, context);
	ownerToken = t.token(ownerWho);
	otherToken = t.token(otherWho);
});

after(async () => {
	await t?.close(context);
	await rm(dir, { recursive: true, force: true });
	for (const [key, value] of [
		["PI_HERDR_BIN", saved.bin],
		["FAKE_LOG", saved.log],
		["FAKE_OUT", saved.out],
		["FAKE_OBSERVE_PID", saved.pid],
		["PI_HERDR_CONFIG_DIR", saved.config],
		["PI_HERDR_MACHINE", saved.machine],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

beforeEach(async () => {
	await writeFile(log, "");
	await writeFile(out, "");
	await rm(pidFile, { force: true });
	await writeAutoStart(true, process.env);
	delete process.env.PI_HERDR_MACHINE;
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
	{ method: "GET", path: AUTOSTART_PATH },
	{ method: "POST", path: AUTOSTART_PATH, body: JSON.stringify({ enabled: true }) },
	{ method: "POST", path: SERVER_PATH, body: JSON.stringify({ trigger: "manual" }) },
	{ method: "GET", path: `${DELIVERY_PATH}?session=example&conversation=1` },
	{ method: "GET", path: `${RECHECK_PATH}?session=session:test&conversation=1` },
	{
		method: "POST",
		path: DELIVERY_PATH,
		body: JSON.stringify({ session: "example", conversation: "1", kind: "verified", taskId: "missing" }),
	},
	{ method: "GET", path: STATE_PATH },
	{ method: "POST", path: EVENTS_PATH },
	{
		method: "POST",
		path: INTERRUPT_PATH,
		body: JSON.stringify({ pane: "w1:p1", terminal: "term_1", runId: "run-a1" }),
	},
	{ method: "GET", path: `${PANE_PATH}?pane=w1:p1` },
	{
		method: "POST",
		path: CONTROL_PATH,
		body: JSON.stringify({ pane: "w1:p1", terminal: "term_1", action: "release" }),
	},
	{ method: "POST", path: INPUT_PATH, body: JSON.stringify({ pane: "w1:p1", terminal: "term_1", text: "x" }) },
	{ method: "POST", path: CREATE_PATH, body: JSON.stringify({ kind: "workspace" }) },
	{ method: "POST", path: FOCUS_PATH, body: JSON.stringify({ workspace: "w1" }) },
	{
		method: "POST",
		path: MANAGE_PATH,
		body: JSON.stringify({ action: "rename", pane: "w1:p1", terminal: "term_1", target: "workspace", label: "W" }),
	},
	{ method: "POST", path: ATTACH_PATH, body: JSON.stringify({ pane: "w1:p1", cols: 240, rows: 48 }) },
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
		// The owner reaches the interrupt handler, but this pane has no matching live job.
		assert.equal((await response.json()).ok, route.path !== INTERRUPT_PATH && route.path !== DELIVERY_PATH);
	}
	assert.ok(!(await calls()).some((args) => args.includes("ctrl+c")));
});

it("reads JSON-looking pane output verbatim", async () => {
	const raw = '{"id":"cli:1","result":{"screen":"literal"}}\n';
	await writeFile(out, raw);
	const response = await call(`${PANE_PATH}?pane=w1:p1&lines=20`, {}, ownerToken);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { ok: true, text: raw });
	assert.deepEqual(await calls(), [["pane", "read", "w1:p1", "--source", "recent", "--lines", "20"]]);
});

it("reads raw ANSI output when format=ansi, leaving plain reads unchanged", async () => {
	const raw = "\u001b[31mred\u001b[0m\r\n";
	await writeFile(out, raw);
	const response = await call(`${PANE_PATH}?pane=w1:p1&lines=20&format=ansi`, {}, ownerToken);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { ok: true, text: raw });
	assert.deepEqual(await calls(), [
		["pane", "read", "w1:p1", "--source", "recent", "--lines", "20", "--format", "ansi"],
	]);
});

it("creates workspaces, tabs and splits without focusing and answers the new pane", async () => {
	const cases = [
		{
			body: { kind: "workspace", label: "New", cwd: "/tmp" },
			pane: "w2:p1",
			args: ["workspace", "create", "--cwd", "/tmp", "--label", "New", "--no-focus"],
		},
		{
			body: { kind: "tab", workspace: "w1", label: "T", cwd: "/tmp" },
			pane: "w1:p3",
			args: ["tab", "create", "--workspace", "w1", "--cwd", "/tmp", "--label", "T", "--no-focus"],
		},
		{
			body: { kind: "split", pane: "w1:p1", terminal: "term_1", direction: "down", cwd: "/tmp" },
			pane: "w1:p2",
			args: ["pane", "split", "w1:p1", "--direction", "down", "--cwd", "/tmp", "--no-focus"],
			checks: 1,
		},
	];
	for (const one of cases) {
		await writeFile(log, "");
		const response = await call(CREATE_PATH, { method: "POST", body: JSON.stringify(one.body) }, ownerToken);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { ok: true, pane: one.pane });
		assert.deepEqual(await calls(), one.body.kind === "split" ? [["api", "snapshot"], one.args] : [one.args]);
	}
	const failed = await call(
		CREATE_PATH,
		{ method: "POST", body: JSON.stringify({ kind: "workspace", label: "broken" }) },
		ownerToken,
	);
	assert.equal(failed.status, 200);
	assert.deepEqual(await failed.json(), { ok: false, error: "label refused" });
});

it("focuses a tab while keeping workspace and agent focus", async () => {
	const tab = await call(FOCUS_PATH, { method: "POST", body: JSON.stringify({ tab: "w1:t1" }) }, ownerToken);
	assert.equal(tab.status, 200);
	assert.deepEqual(await tab.json(), { ok: true, focused: { tab: "w1:t1" } });
	await writeFile(log, "");
	const agent = await call(FOCUS_PATH, { method: "POST", body: JSON.stringify({ agent: "w1:p1" }) }, ownerToken);
	assert.equal(agent.status, 200);
	assert.deepEqual(await agent.json(), { ok: true, focused: { agent: "w1:p1" } });
	await writeFile(log, "");
	const workspace = await call(FOCUS_PATH, { method: "POST", body: JSON.stringify({ workspace: "w1" }) }, ownerToken);
	assert.equal(workspace.status, 200);
	assert.deepEqual(await workspace.json(), { ok: true, focused: { workspace: "w1" } });
});

it("uses pane run for a line with Enter, and sends other text before ordered keys", async () => {
	const line = await call(
		INPUT_PATH,
		{ method: "POST", body: JSON.stringify({ pane: "w1:p1", terminal: "term_1", text: "echo hi", keys: ["enter"] }) },
		ownerToken,
	);
	assert.equal(line.status, 200);
	assert.deepEqual(await calls(), [
		["api", "snapshot"],
		["pane", "run", "w1:p1", "echo hi"],
	]);

	await writeFile(log, "");
	const mixed = await call(
		INPUT_PATH,
		{
			method: "POST",
			body: JSON.stringify({ pane: "w1:p1", terminal: "term_1", text: "abc", keys: ["tab", "left", "enter"] }),
		},
		ownerToken,
	);
	assert.equal(mixed.status, 200);
	assert.deepEqual(await calls(), [
		["api", "snapshot"],
		["pane", "send-text", "w1:p1", "abc"],
		["api", "snapshot"],
		["pane", "send-keys", "w1:p1", "tab", "left", "enter"],
	]);
});

it("rejects malformed input, invalid pane or key, and text over 65536 UTF-8 bytes", async () => {
	const bad: { path: string; init: RequestInit }[] = [
		{ path: INPUT_PATH, init: { method: "POST", body: "{" } },
		{ path: INPUT_PATH, init: { method: "POST", body: "null" } },
		{ path: INPUT_PATH, init: { method: "POST", body: JSON.stringify({ pane: "bad pane", text: "x" }) } },
		{
			path: INPUT_PATH,
			init: { method: "POST", body: JSON.stringify({ pane: "w1:p1", terminal: "term_1", keys: ["bad key"] }) },
		},
		{
			path: INPUT_PATH,
			init: { method: "POST", body: JSON.stringify({ pane: "w1:p1", terminal: "term_1", text: "é".repeat(32769) }) },
		},
		{ path: INPUT_PATH, init: { method: "POST", body: JSON.stringify({ pane: "w1:p1", terminal: "term_1" }) } },
		{ path: INPUT_PATH, init: { method: "POST", body: JSON.stringify({ pane: "w1:p1", text: "x" }) } },
		{ path: INPUT_PATH, init: { method: "POST", body: JSON.stringify({ pane: "w1:p1", terminal: "", text: "x" }) } },
		{
			path: INPUT_PATH,
			init: { method: "POST", body: JSON.stringify({ pane: "w1:p1", terminal: "term_1\u0000", text: "x" }) },
		},
		{ path: `${PANE_PATH}?pane=bad`, init: {} },
		{ path: FOCUS_PATH, init: { method: "POST", body: JSON.stringify({ workspace: "bad workspace" }) } },
		{ path: FOCUS_PATH, init: { method: "POST", body: JSON.stringify({ tab: "w1" }) } },
		{ path: CREATE_PATH, init: { method: "POST", body: "{" } },
		{ path: CREATE_PATH, init: { method: "POST", body: JSON.stringify({ kind: "nope" }) } },
		{ path: CREATE_PATH, init: { method: "POST", body: JSON.stringify({ kind: "workspace", label: 1 }) } },
		{ path: CREATE_PATH, init: { method: "POST", body: JSON.stringify({ kind: "workspace", cwd: "" }) } },
		{ path: CREATE_PATH, init: { method: "POST", body: JSON.stringify({ kind: "tab", workspace: "bad" }) } },
		{ path: CREATE_PATH, init: { method: "POST", body: JSON.stringify({ kind: "tab" }) } },
		{
			path: CREATE_PATH,
			init: {
				method: "POST",
				body: JSON.stringify({ kind: "split", pane: "w1:p1", terminal: "term_1", direction: "left" }),
			},
		},
		{
			path: CREATE_PATH,
			init: {
				method: "POST",
				body: JSON.stringify({ kind: "split", pane: "bad", terminal: "term_1", direction: "right" }),
			},
		},
	];
	for (const one of bad) {
		assert.equal((await call(one.path, one.init, ownerToken)).status, 400, `${one.path} ${one.init.body ?? ""}`);
	}
	assert.deepEqual(await calls(), []);
});

it("renames workspaces, tabs and panes, deriving their ids from the fresh snapshot", async () => {
	const cases = [
		{
			target: "workspace",
			label: "Renamed WS",
			args: ["workspace", "rename", "w1", "Renamed WS"],
		},
		{ target: "tab", label: "Renamed tab", args: ["tab", "rename", "w1:t1", "Renamed tab"] },
		{ target: "pane", label: "Renamed pane", args: ["pane", "rename", "w1:p1", "Renamed pane"] },
	];
	for (const one of cases) {
		await writeFile(log, "");
		const response = await call(
			MANAGE_PATH,
			{
				method: "POST",
				body: JSON.stringify({
					action: "rename",
					pane: "w1:p1",
					terminal: "term_1",
					target: one.target,
					label: one.label,
				}),
			},
			ownerToken,
		);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { ok: true });
		assert.deepEqual(await calls(), [["api", "snapshot"], one.args]);
	}
	const failed = await call(
		MANAGE_PATH,
		{
			method: "POST",
			body: JSON.stringify({
				action: "rename",
				pane: "w1:p1",
				terminal: "term_1",
				target: "workspace",
				label: "broken",
			}),
		},
		ownerToken,
	);
	assert.equal(failed.status, 200);
	assert.deepEqual(await failed.json(), { ok: false, error: "label refused" });
});

it("moves a pane into a tab, resizes it, and closes it after the fresh pane check", async () => {
	const cases = [
		{
			body: { action: "move", pane: "w1:p1", terminal: "term_1", tab: "w2:t2", direction: "down" },
			args: ["pane", "move", "w1:p1", "--tab", "w2:t2", "--split", "down", "--no-focus"],
		},
		{
			body: { action: "move", pane: "w1:p1", terminal: "term_1", tab: "w1:t2", direction: "right" },
			args: ["pane", "move", "w1:p1", "--tab", "w1:t2", "--split", "right", "--no-focus"],
		},
		{
			body: { action: "resize", pane: "w1:p1", terminal: "term_1", direction: "left" },
			args: ["pane", "resize", "--direction", "left", "--pane", "w1:p1"],
		},
		{
			body: { action: "resize", pane: "w1:p1", terminal: "term_1", direction: "up" },
			args: ["pane", "resize", "--direction", "up", "--pane", "w1:p1"],
		},
		{
			body: { action: "close", pane: "w1:p1", terminal: "term_1" },
			args: ["pane", "close", "w1:p1"],
		},
	];
	for (const one of cases) {
		await writeFile(log, "");
		const response = await call(MANAGE_PATH, { method: "POST", body: JSON.stringify(one.body) }, ownerToken);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { ok: true });
		assert.deepEqual(await calls(), [["api", "snapshot"], one.args]);
	}
});

it("rejects a stale pane or replaced terminal before any Herdr write", async () => {
	for (const body of [
		{ action: "close", pane: "w9:p9", terminal: "term_1" },
		{ action: "close", pane: "w1:p1", terminal: "term_other" },
		{ action: "close", pane: "w1:p1", terminal: "term_1 " },
		{ action: "rename", pane: "w1:p1", terminal: "term_other", target: "workspace", label: "X" },
		{ action: "move", pane: "w1:p1", terminal: "term_other", tab: "w2:t2", direction: "right" },
		{ action: "resize", pane: "w1:p1", terminal: "term_other", direction: "down" },
	]) {
		await writeFile(log, "");
		const response = await call(MANAGE_PATH, { method: "POST", body: JSON.stringify(body) }, ownerToken);
		assert.equal(response.status, 200, JSON.stringify(body));
		const answer = (await response.json()) as { ok: boolean; error?: string };
		assert.equal(answer.ok, false, JSON.stringify(body));
		assert.match(answer.error ?? "", /stale/i);
		assert.deepEqual(await calls(), [["api", "snapshot"]], JSON.stringify(body));
	}
});

it("rejects malformed manage requests before reading Herdr", async () => {
	const bad = [
		"{",
		"null",
		"[]",
		JSON.stringify({}),
		JSON.stringify({ action: "nope", pane: "w1:p1", terminal: "term_1" }),
		JSON.stringify({ action: "close", pane: "bad", terminal: "term_1" }),
		JSON.stringify({ action: "close", pane: "w1:p1" }),
		JSON.stringify({ action: "close", pane: "w1:p1", terminal: "" }),
		JSON.stringify({ action: "close", pane: "w1:p1", terminal: 1 }),
		JSON.stringify({ action: "rename", pane: "w1:p1", terminal: "term_1", target: "workspace" }),
		JSON.stringify({ action: "rename", pane: "w1:p1", terminal: "term_1", target: "window", label: "X" }),
		JSON.stringify({ action: "rename", pane: "w1:p1", terminal: "term_1", target: "pane", label: "" }),
		JSON.stringify({ action: "rename", pane: "w1:p1", terminal: "term_1", target: "pane", label: "--clear" }),
		JSON.stringify({ action: "rename", pane: "w1:p1", terminal: "term_1", target: "tab", label: 1 }),
		JSON.stringify({ action: "rename", pane: "w1:p1", terminal: "term_1", target: "tab", label: "x".repeat(257) }),
		JSON.stringify({ action: "move", pane: "w1:p1", terminal: "term_1", tab: "w1", direction: "right" }),
		JSON.stringify({ action: "move", pane: "w1:p1", terminal: "term_1", tab: "w2:t2", direction: "left" }),
		JSON.stringify({ action: "move", pane: "w1:p1", terminal: "term_1", tab: "w2:t2" }),
		JSON.stringify({ action: "resize", pane: "w1:p1", terminal: "term_1", direction: "diagonal" }),
		JSON.stringify({ action: "resize", pane: "w1:p1", terminal: "term_1" }),
	];
	for (const body of bad) {
		const response = await call(MANAGE_PATH, { method: "POST", body }, ownerToken);
		assert.equal(response.status, 400, body);
	}
	assert.deepEqual(await calls(), []);
});

type Conn = {
	socket: WebSocket;
	messages: string[];
	opened: Promise<boolean>;
	closed: Promise<{ code: number; reason: string }>;
};

/** A browser-like WebSocket client for `url` (a path on this test server). */
function connect(url: string): Conn {
	const socket = new WebSocket(`ws://127.0.0.1:${t.port}${url}`);
	const messages: string[] = [];
	const opened = new Promise<boolean>((resolve) => {
		socket.addEventListener("open", () => resolve(true));
		socket.addEventListener("close", () => resolve(false));
		socket.addEventListener("error", () => resolve(false));
	});
	const closed = new Promise<{ code: number; reason: string }>((resolve) => {
		socket.addEventListener("close", (event) => resolve({ code: event.code, reason: event.reason }));
	});
	socket.addEventListener("message", (event) => {
		messages.push(typeof event.data === "string" ? event.data : String(event.data));
	});
	return { socket, messages, opened, closed };
}

async function within<T>(promise: Promise<T>, label: string, ms = 5000): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), ms);
			}),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

async function waitFor<T>(check: () => T | undefined | Promise<T | undefined>, label: string): Promise<T> {
	const end = Date.now() + 5000;
	for (;;) {
		const value = await check();
		if (value !== undefined) return value;
		if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

async function observerPid(): Promise<number> {
	const text = await waitFor(async () => {
		const read = await readFile(pidFile, "utf8").catch(() => "");
		return read.trim() === "" ? undefined : read.trim();
	}, "observer pid");
	return Number(text);
}

/** A real sign-in of the sign-in plugin (so its URL tokens authenticate a socket upgrade as this person). */
async function realSignIn(who: PersonWho, label: string): Promise<{ token: string; signIn: SignInId }> {
	return t.host.root(async (ctx) => {
		const signIns = await ctx.get(SignIns, {});
		const issued = await signIns.issue(
			{ person: who.person, name: who.name, provider: "test", subject: who.person, label, kind: "browser" },
			ctx,
		);
		return { token: issued.token, signIn: issued.signIn };
	}, context);
}

async function urlTokenFor(signIn: SignInId, path: string): Promise<string> {
	const issued = await t.host.root(
		async (ctx) => (await ctx.get(SignIns, {})).urlToken({ signIn, path }, ctx),
		context,
	);
	return issued.url;
}

it("validates attach pane and positive dimensions before issuing a URL", async () => {
	const bad = [
		"{",
		JSON.stringify({ pane: "bad", cols: 80, rows: 24 }),
		JSON.stringify({ pane: "w1:p1", cols: 0, rows: 24 }),
		JSON.stringify({ pane: "w1:p1", cols: -1, rows: 24 }),
		JSON.stringify({ pane: "w1:p1", cols: 401, rows: 24 }),
		JSON.stringify({ pane: "w1:p1", cols: 80.5, rows: 24 }),
		JSON.stringify({ pane: "w1:p1", cols: "80", rows: 24 }),
		JSON.stringify({ pane: "w1:p1", cols: 80, rows: 0 }),
		JSON.stringify({ pane: "w1:p1", cols: 80, rows: 161 }),
		JSON.stringify({ pane: "w1:p1", cols: 80 }),
		JSON.stringify({ pane: "w1:p1", rows: 24 }),
		JSON.stringify({ pane: "w1:p1", cols: 80, rows: "24" }),
		JSON.stringify({ pane: "w1:p1", cols: true, rows: 24 }),
	];
	for (const body of bad) {
		const response = await call(ATTACH_PATH, { method: "POST", body }, ownerToken);
		assert.equal(response.status, 400, body);
	}
	assert.deepEqual(await calls(), []);
});

it("streams read-only live frames over a single-use URL scoped to the pane's exact path", async () => {
	const signed = await realSignIn(ownerWho, "owner live frames");
	const response = await call(
		ATTACH_PATH,
		{ method: "POST", body: JSON.stringify({ pane: "w1:p1", cols: 240, rows: 48 }) },
		signed.token,
	);
	assert.equal(response.status, 200);
	const body = (await response.json()) as { ok: boolean; url: string };
	assert.equal(body.ok, true);
	assert.ok(body.url.startsWith(`${attachPath("w1:p1")}?`), body.url);
	const parsed = new URL(body.url, "http://127.0.0.1");
	assert.equal(parsed.pathname, attachPath("w1:p1"));
	assert.equal(parsed.searchParams.get("cols"), "240");
	assert.equal(parsed.searchParams.get("rows"), "48");

	// The same token on another pane's path is refused before the handler runs, and is not used up there.
	const wrong = connect(body.url.replace(attachPath("w1:p1"), attachPath("w1:p2")));
	assert.equal(await within(wrong.opened, "wrong path refused"), false);
	await within(wrong.closed, "wrong path closed");
	assert.deepEqual(await calls(), []);

	const live = connect(body.url);
	assert.equal(await within(live.opened, "socket opened"), true);
	const closed = await within(live.closed, "socket closed");
	assert.equal(closed.code, 1000);
	assert.equal(closed.reason, "closed");
	assert.deepEqual(live.messages, [
		'{"type":"terminal.frame", "seq":1, "encoding":"ansi", "width":240, "height":48, "full":true, "bytes":"aGVsbG8="}',
		'{"type":"terminal.frame", "seq":2, "encoding":"ansi", "width":240, "height":48, "full":false, "bytes":"IHdvcmxk"}',
	]);
	assert.deepEqual(await calls(), [["terminal", "session", "observe", "w1:p1", "--cols", "240", "--rows", "48"]]);

	// A URL token lasts once: the same address a second time is refused.
	const again = connect(body.url);
	assert.equal(await within(again.opened, "reused url refused"), false);
	await within(again.closed, "reused url closed");
	assert.equal((await calls()).length, 1);
});

it("refuses a socket whose sign-in is not an owner, even with a valid URL token", async () => {
	const signed = await realSignIn(otherWho, "other live frames");
	const url = await urlTokenFor(signed.signIn, attachPath("w1:p1"));
	const conn = connect(`${url}&cols=80&rows=24`);
	const closed = await within(conn.closed, "non-owner closed");
	assert.equal(closed.code, 4403);
	assert.equal(closed.reason, "forbidden");
	assert.deepEqual(await calls(), []);
});

it("validates the pane and dimensions again on the socket", async () => {
	const signed = await realSignIn(ownerWho, "owner bad socket");
	for (const query of [
		"&cols=0&rows=24",
		"&cols=401&rows=24",
		"&cols=80&rows=161",
		"&cols=80",
		"&cols=80.5&rows=24",
		"&cols=080&rows=24",
	]) {
		const url = await urlTokenFor(signed.signIn, attachPath("w1:p1"));
		const conn = connect(`${url}${query}`);
		const closed = await within(conn.closed, `bad size ${query}`);
		assert.equal(closed.code, 1008, query);
	}
	const badPane = await urlTokenFor(signed.signIn, attachPath("bad"));
	const conn = connect(`${badPane}&cols=80&rows=24`);
	const closed = await within(conn.closed, "bad pane");
	assert.equal(closed.code, 4404);
	assert.deepEqual(await calls(), []);
});

it("closes the live socket and stops the observer when the owner flag is lost", async () => {
	const second = await person(t, { name: "Second owner" }, context);
	const store = await thingsStore(t.host, context);
	await store.setOwner({ person: second.person, owner: true }, context);
	const signed = await realSignIn(second, "second owner");
	const response = await call(
		ATTACH_PATH,
		{ method: "POST", body: JSON.stringify({ pane: "w1:p2", cols: 80, rows: 24 }) },
		signed.token,
	);
	assert.equal(response.status, 200);
	const { url } = (await response.json()) as { url: string };
	const live = connect(url);
	assert.equal(await within(live.opened, "socket opened"), true);
	const pid = await observerPid();
	assert.equal(alive(pid), true);
	await store.setOwner({ person: second.person, owner: false }, context);
	const closed = await within(live.closed, "owner loss closed");
	assert.equal(closed.code, 4403);
	assert.equal(closed.reason, "forbidden");
	await waitFor(() => (alive(pid) ? undefined : true), "observer child to exit");
});

it("stops the observer child when the client closes the socket", async () => {
	const signed = await realSignIn(ownerWho, "owner cleanup");
	const response = await call(
		ATTACH_PATH,
		{ method: "POST", body: JSON.stringify({ pane: "w1:p2", cols: 80, rows: 24 }) },
		signed.token,
	);
	assert.equal(response.status, 200);
	const { url } = (await response.json()) as { url: string };
	const live = connect(url);
	assert.equal(await within(live.opened, "socket opened"), true);
	const pid = await observerPid();
	assert.equal(alive(pid), true);
	live.socket.close(1000);
	await within(live.closed, "client closed");
	await waitFor(() => (alive(pid) ? undefined : true), "observer child to exit");
});

it("closes quickly when the CLI does not support observe", async () => {
	const signed = await realSignIn(ownerWho, "owner unsupported");
	const response = await call(
		ATTACH_PATH,
		{ method: "POST", body: JSON.stringify({ pane: "w9:p9", cols: 80, rows: 24 }) },
		signed.token,
	);
	assert.equal(response.status, 200);
	const { url } = (await response.json()) as { url: string };
	const live = connect(url);
	const closed = await within(live.closed, "unsupported closed");
	assert.equal(closed.code, 1011);
	assert.deepEqual(live.messages, []);
	assert.deepEqual(await calls(), [["terminal", "session", "observe", "w9:p9", "--cols", "80", "--rows", "24"]]);
});

it("disconnects an observer if the specific browser sign-in is revoked", async () => {
	const login = await realSignIn(ownerWho, "revoked owner device");
	const url = await urlTokenFor(login.signIn, attachPath("w1:p2"));
	const live = connect(`${url}&cols=80&rows=24`);
	const pid = await observerPid();
	await t.host.root(async (ctx) => {
		const auth = await ctx.get(SignIns, {});
		await auth.revoke({ person: ownerWho.person, signIn: login.signIn }, ctx);
	}, context);
	assert.equal((await within(live.closed, "revocation")).code, 4403);
	await waitFor(() => (alive(pid) ? undefined : true), "observer child to exit");
});

it("creates a named Pi session shell with both ownership tokens and validates the request before calling Herdr", async () => {
	const body = { kind: "shell", label: "build", session: "session:test", cwd: "/tmp" };
	for (const invalid of [{ label: "Mixed" }, { session: "" }, { cwd: "relative" }, { label: "-bad" }])
		assert.equal(
			(await call(CREATE_PATH, { method: "POST", body: JSON.stringify({ ...body, ...invalid }) }, ownerToken))
				.status,
			400,
		);
	const response = await call(CREATE_PATH, { method: "POST", body: JSON.stringify(body) }, ownerToken);
	assert.deepEqual(await response.json(), { ok: true, pane: "w2:p1" });
	assert.deepEqual(await calls(), [
		["api", "snapshot"],
		["workspace", "create", "--cwd", "/tmp", "--label", "π build · test", "--no-focus"],
		[
			"pane",
			"report-metadata",
			"w2:p1",
			"--source",
			"pi-roam-herdr",
			"--title",
			"pi-roam shell build",
			"--token",
			"pi_roam_session=session:test",
			"--token",
			"pi_roam_shell=build",
		],
	]);
});

it("refuses input and split creation after the terminal behind the pane ID is replaced", async () => {
	for (const one of [
		{ path: INPUT_PATH, body: { pane: "w1:p1", terminal: "term_replaced", text: "x" } },
		{ path: INPUT_PATH, body: { pane: "w9:p9", terminal: "term_1", keys: ["enter"] } },
		{ path: CREATE_PATH, body: { kind: "split", pane: "w1:p1", terminal: "term_replaced", direction: "right" } },
	]) {
		await writeFile(log, "");
		const response = await call(one.path, { method: "POST", body: JSON.stringify(one.body) }, ownerToken);
		assert.equal(response.status, 200);
		const value = (await response.json()) as { ok: boolean; error?: string };
		assert.equal(value.ok, false);
		assert.match(value.error ?? "", /stale/i);
		assert.deepEqual(await calls(), [["api", "snapshot"]]);
	}
});

it("links only an owner-confirmed terminal, can release it later and never closes it", async () => {
	const post = (body: object, token = ownerToken) =>
		call(LINK_PATH, { method: "POST", body: JSON.stringify(body) }, token);
	const data = { session: "session:test", conversation: "1", terminal: "term_1" };
	const body = { action: "link", ...data, pane: "w1:p1" };
	assert.equal((await post(body, otherToken)).status, 403);
	assert.equal((await post(body, "")).status, 401);
	assert.deepEqual(await calls(), []);
	const snapshot = async () => (await (await call(STATE_PATH, {}, ownerToken)).json()).snapshot;
	assert.equal((await (await post({ ...body, terminal: "wrong" })).json()).ok, false);
	assert.equal((await (await post(body)).json()).ok, true);
	const links = (await snapshot()).links;
	const current = links.find((link: { terminal: string }) => link.terminal === data.terminal);
	assert.equal(current?.session, data.session);
	assert.equal(current?.conversation, "1");
	assert.ok(!current.prompt);
	assert.ok(current.since > 0);
	const release = { ...data, action: "unlink", since: current.since };
	await post({ ...release, since: current.since - 1 });
	assert.deepEqual((await snapshot()).links, links);
	assert.equal((await (await post(release)).json()).ok, true);
	assert.deepEqual((await snapshot()).links, []);
	assert.ok((await calls()).every((args) => args[0] === "api" && args[1] === "snapshot"));
});

it("adds a session shell as a background tab only while its selected terminal still matches", async () => {
	const create = async (terminal: string) =>
		(
			await call(
				CREATE_PATH,
				{
					method: "POST",
					body: JSON.stringify({
						kind: "shell",
						session: "session:test",
						label: "checks",
						cwd: "/tmp",
						placement: { workspace: "w1", pane: "w1:p1", terminal },
					}),
				},
				ownerToken,
			)
		).json();
	assert.equal((await create("replaced")).ok, false);
	assert.deepEqual(await calls(), [["api", "snapshot"]]);
	assert.deepEqual(await create("term_1"), { ok: true, pane: "w1:p3" });
	const log = await calls();
	assert.deepEqual(log[2], [
		"tab",
		"create",
		"--workspace",
		"w1",
		"--cwd",
		"/tmp",
		"--label",
		"π checks · test",
		"--no-focus",
	]);
	assert.equal(log[3]?.[2], "w1:p3");
	assert.ok(log[3]?.includes("pi_roam_shell=checks"));
});
it("requires the owner and an exact session shell identity for discard", async () => {
	const request = {
		pane: "w1:p1",
		terminal: "term_1",
		session: "session:test",
		shell: "ci",
		conversation: "1",
		runId: "run-old",
	};
	const post = (data: unknown, token?: string) =>
		call(DISCARD_PATH, { method: "POST", body: JSON.stringify(data) }, token);
	assert.equal((await post(request)).status, 401);
	assert.equal((await post(request, otherToken)).status, 403);
	for (const key of Object.keys(request))
		assert.equal((await post({ ...request, [key]: undefined }, ownerToken)).status, 400);
	assert.equal((await post({ ...request, runId: "../pending" }, ownerToken)).status, 400);
	assert.equal((await (await post(request, ownerToken)).json()).ok, false);
	assert.deepEqual(await calls(), []);
});

it("records failure evidence, links a passing recheck and lets only the owner confirm it", async (t) => {
	process.env.FAKE_EXTRA_PANE = "1";
	t.after(() => {
		delete process.env.FAKE_EXTRA_PANE;
	});
	const pane = {
		pane_id: "w1:p9",
		terminal_id: "term_9",
		workspace_id: "w1",
		tab_id: "w1:t1",
		tokens: { pi_roam_session: "session:test", pi_roam_shell: "ci" },
	};
	const root = await ensureShellDirectory(pane);
	const now = Date.now();
	await writeFile(
		join(root, "history.json"),
		JSON.stringify([
			{
				id: "run-pass",
				conversation: "1",
				command: "npm test",
				cwd: "/work/package",
				state: "completed",
				startedAt: now - 1000,
				finishedAt: now - 900,
				exitCode: 0,
				output: "ok",
				skipped: 0,
				git: {
					state: "repo",
					worktree: "/work/package",
					branch: "fix",
					commit: "b".repeat(40),
					dirty: false,
					statusDigest: "s2",
					observedAt: now - 900,
				},
			},
			{
				id: "run-failed",
				conversation: "1",
				command: "npm test",
				cwd: "/work/package",
				state: "completed",
				startedAt: now - 5000,
				finishedAt: now - 4000,
				exitCode: 1,
				output: "SECRET-FULL-OUTPUT\nError: boom\n    at check (/work/package/src/app.ts:12:4)\n",
				skipped: 0,
				git: {
					state: "repo",
					worktree: "/work/package",
					branch: "main",
					commit: "a".repeat(40),
					dirty: false,
					statusDigest: "s1",
					observedAt: now - 4000,
				},
			},
		]),
	);
	const post = (body: unknown, token = ownerToken) =>
		call(RECHECK_PATH, { method: "POST", body: JSON.stringify(body) }, token);
	const scope = { session: "session:test", conversation: "1" };
	const source = { pane: "w1:p9", terminal: "term_9" };
	assert.equal((await post({ action: "record", ...scope, ...source, runId: "run-failed" }, "")).status, 401);
	assert.equal((await post({ action: "record", ...scope, ...source, runId: "run-failed" }, otherToken)).status, 403);
	assert.equal((await call(RECHECK_PATH, { method: "POST", body: "null" }, ownerToken)).status, 400);
	assert.equal((await call(`${RECHECK_PATH}?session=session:test`, {}, ownerToken)).status, 400);
	const malformed = await (await post({ action: "record", session: "session:test", conversation: "1" })).json();
	assert.equal(malformed.ok, false);
	assert.equal((await (await post({ action: "record", ...scope, ...source, runId: "run-pass" })).json()).ok, false);
	assert.equal(
		(await (await post({ action: "record", ...scope, ...source, runId: "run-failed", conversation: "2" })).json()).ok,
		false,
	);
	assert.equal(
		(
			await (
				await post({ action: "record", ...scope, ...source, runId: "run-failed", session: "session:other" })
			).json()
		).ok,
		false,
	);
	const recordedResponse = await post({ action: "record", ...scope, ...source, runId: "run-failed" });
	const recordedText = await recordedResponse.text();
	assert.doesNotMatch(recordedText, /SECRET-FULL-OUTPUT/);
	const recorded = JSON.parse(recordedText);
	assert.equal(recorded.ok, true);
	const id = recorded.case.id;
	assert.equal(recorded.case.failure.exitCode, 1);
	assert.ok(recorded.case.failure.errors.some((line: string) => line.includes("Error: boom")));
	assert.deepEqual(recorded.case.failure.locations, [{ path: "/work/package/src/app.ts", line: 12 }]);
	assert.equal((await (await post({ action: "record", ...scope, ...source, runId: "run-failed" })).json()).ok, false);
	assert.equal((await (await post({ action: "accept", ...scope, caseId: id })).json()).ok, false);
	const linked = await (await post({ action: "link", ...scope, ...source, caseId: id, runId: "run-pass" })).json();
	assert.equal(linked.ok, true);
	assert.equal(linked.case.checks.length, 1);
	assert.equal(linked.case.decision, undefined);
	const accepted = await (await post({ action: "accept", ...scope, caseId: id })).json();
	assert.equal(accepted.ok, true);
	assert.equal(accepted.case.decision.checkRunId, "run-pass");
	const listed = await (await call(`${RECHECK_PATH}?session=session:test&conversation=1`, {}, ownerToken)).json();
	assert.equal(listed.ok, true);
	assert.equal(listed.cases.length, 1);
	assert.equal(listed.cases[0].id, id);
	const other = await (await call(`${RECHECK_PATH}?session=session:test&conversation=2`, {}, ownerToken)).json();
	assert.deepEqual(other.cases, []);
	const callsNow = await calls();
	assert.ok(
		!callsNow.some((args) => args[0] === "pane" && ["run", "send-text", "send-keys", "close"].includes(args[1])),
	);
	await rm(join(root, "history.json"), { force: true });
});

it("reports a stopped Herdr as a structured offline error and keeps owner refusals distinct", async () => {
	process.env.FAKE_OFFLINE = "1";
	try {
		const response = await call(STATE_PATH, {}, ownerToken);
		assert.equal(response.status, 200);
		const body = await response.json();
		assert.equal(body.ok, false);
		assert.equal(body.errorCode, "server_not_running");
		assert.match(body.error, /no herdr server is running/);
	} finally {
		delete process.env.FAKE_OFFLINE;
	}
	const denied = await call(STATE_PATH, {}, otherToken);
	assert.equal(denied.status, 403);
});

it("shares a read-only subscription, resyncs after loss and closes on sign-in revocation", async () => {
	const other = await realSignIn(otherWho, "other events");
	const denied = connect(await urlTokenFor(other.signIn, EVENTS_PATH));
	assert.equal((await within(denied.closed, "non-owner")).code, 4403);
	assert.deepEqual(await calls(), []);
	const login = await realSignIn(ownerWho, "owner events");
	const issue = async () => (await (await call(EVENTS_PATH, { method: "POST" }, login.token)).json()).url;
	const path = `${out}.sock`;
	const sockets: Socket[] = [];
	const server = createServer((socket) => {
		sockets.push(socket);
		socket.once("data", (data) => {
			const request = JSON.parse(data.toString());
			assert.equal(request.method, "events.subscribe");
			const topics = request.params.subscriptions;
			assert.ok(topics.some((item: { type: string }) => item.type === "layout.updated"));
			assert.deepEqual(
				topics.filter((item: { pane_id?: string }) => item.pane_id),
				[{ type: "pane.agent_status_changed", pane_id: "w1:p1" }],
			);
			socket.write(`${JSON.stringify({ id: request.id, result: { type: "subscription_started" } })}\n`);
		});
	});
	await new Promise<void>((resolve) => server.listen(path, resolve));
	await chmod(path, 0o600);
	const pages: Conn[] = [];
	try {
		await call(STATE_PATH, {}, login.token);
		const url = await issue();
		const a = connect(url);
		pages.push(a);
		await waitFor(() => a.messages[0], "subscription");
		assert.equal(await within(connect(url).opened, "single use"), false);
		const b = connect(await issue());
		pages.push(b);
		await waitFor(() => b.messages[0], "shared subscription");
		assert.equal(sockets.length, 1);
		sockets[0]!.write('{"event":"pane.agent_');
		sockets[0]!.write('status_changed","data":{"title":"secret"}}\n{"event":"pane_created","data":{}}\n');
		await waitFor(() => b.messages[1], "coalesced refresh");
		assert.deepEqual(b.messages, ["live", "refresh"]);
		sockets[0]!.destroy();
		await waitFor(() => a.messages[3], "reconnected");
		assert.deepEqual(a.messages, ["live", "refresh", "poll", "live"]);
		assert.equal(sockets.length, 2);
		b.socket.close();
		await within(b.closed, "second page closed");
		await t.host.root(async (ctx) => {
			const auth = await ctx.get(SignIns, {});
			await auth.revoke({ person: ownerWho.person, signIn: login.signIn }, ctx);
		}, context);
		assert.equal((await within(a.closed, "revoked")).code, 4403);
		await waitFor(() => sockets[1]!.destroyed || undefined, "subscription closed");
	} finally {
		for (const page of pages) page.socket.close();
		for (const socket of sockets) socket.destroy();
		server.close();
	}
});

it("persists the local auto-start setting and refuses disabled or remote starts without spawning", async () => {
	let response = await call(AUTOSTART_PATH, {}, ownerToken);
	assert.deepEqual(await response.json(), { ok: true, enabled: true });
	response = await call(AUTOSTART_PATH, { method: "POST", body: JSON.stringify({ enabled: false }) }, ownerToken);
	assert.deepEqual(await response.json(), { ok: true, enabled: false });
	assert.equal(await readAutoStart(process.env), false);
	response = await call(AUTOSTART_PATH, {}, ownerToken);
	assert.deepEqual(await response.json(), { ok: true, enabled: false });
	await writeFile(log, "");
	response = await call(SERVER_PATH, { method: "POST", body: JSON.stringify({ trigger: "auto" }) }, ownerToken);
	assert.deepEqual(await response.json(), { ok: true, state: "skipped", code: "autostart_disabled" });
	assert.deepEqual(await calls(), []);
	response = await call(SERVER_PATH, { method: "POST", body: JSON.stringify({ trigger: "manual" }) }, ownerToken);
	assert.deepEqual(await response.json(), { ok: true, state: "already_running" });
	assert.ok(!(await calls()).some((args) => args[0] === "server"));
	process.env.PI_HERDR_MACHINE = "saved-machine";
	try {
		response = await call(SERVER_PATH, { method: "POST", body: JSON.stringify({ trigger: "manual" }) }, ownerToken);
		const body = await response.json();
		assert.equal(body.ok, true);
		assert.equal(body.state, "failed");
		assert.equal(body.code, "remote_target");
	} finally {
		delete process.env.PI_HERDR_MACHINE;
	}
	assert.ok(!(await calls()).some((args) => args[0] === "server"));
	response = await call(SERVER_PATH, { method: "POST", body: JSON.stringify({ trigger: "other" }) }, ownerToken);
	assert.equal(response.status, 400);
	response = await call(AUTOSTART_PATH, { method: "POST", body: JSON.stringify({ enabled: "yes" }) }, ownerToken);
	assert.equal(response.status, 400);
});
