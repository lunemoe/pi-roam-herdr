// The owner-only dev service routes on a real Pi test server: authentication, validation, fresh shell checks,
// verified-port listing, private log access, real Pi Ports refusal (no Radius sign-in in the isolated test Pi) and own
// process-group stop. A real local service is launched through the same helper the Herdr shell runs.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { owner, person, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { MANAGE_PATH, SERVICE_LOG_PATH, SERVICES_PATH } from "../paths.ts";
import {
	createServiceRecord,
	type LaunchRunner,
	launchService,
	readServiceRecord,
	type ServiceRecord,
	servicesDirectory,
	stopService,
	writeServiceRecord,
} from "../services.ts";

const exec = promisify(execFile);
const ROOT = fileURLToPath(new URL("../", import.meta.url));

let t: TestServer;
let dir: string;
let log: string;
let ownerToken: string;
let otherToken: string;
const saved = {
	bin: process.env.PI_HERDR_BIN,
	log: process.env.FAKE_LOG,
	session: process.env.FAKE_SESSION,
	terminal: process.env.FAKE_TERMINAL,
};
const cleanups: (() => Promise<void>)[] = [];

const runner: LaunchRunner = async (command, timeoutMs) => {
	try {
		const { stdout, stderr } = await exec("/bin/bash", ["-c", command], { timeout: timeoutMs, maxBuffer: 1 << 20 });
		return { exitCode: 0, output: stdout + stderr };
	} catch (error) {
		const failed = error as { code?: number | string; stdout?: string; stderr?: string; killed?: boolean };
		return {
			exitCode: typeof failed.code === "number" ? failed.code : null,
			timedOut: failed.killed === true,
			output: String(failed.stdout ?? "") + String(failed.stderr ?? ""),
		};
	}
};

async function freePort(): Promise<number> {
	const server = createNetServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "herdr-svc-routes-"));
	const bin = join(dir, "herdr");
	log = join(dir, "calls.log");
	await writeFile(
		bin,
		`#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "api" && args[1] === "snapshot") {
  const session = process.env.FAKE_SESSION ?? "";
  const terminal = process.env.FAKE_TERMINAL ?? "term_web";
  process.stdout.write(JSON.stringify({ id: "cli:1", result: { snapshot: { version: "test", workspaces: [{ workspace_id: "w1", label: "One" }], tabs: [{ tab_id: "w1:t1", workspace_id: "w1", label: "Main" }], panes: [{ pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", terminal_id: terminal, cwd: "/tmp", foreground_cwd: "/tmp", tokens: { pi_roam_session: session, pi_roam_shell: "dev" } }] } } }));
} else if (args[0] === "pane" && args[1] === "process-info") {
  process.stdout.write(JSON.stringify({ id: "cli:1", result: { process_info: { shell_pid: 100, foreground_processes: [{ pid: 100, name: "bash" }] } } }));
} else {
  process.stdout.write(JSON.stringify({ id: "cli:1", result: {} }));
}
`,
	);
	await chmod(bin, 0o755);
	process.env.PI_HERDR_BIN = bin;
	process.env.FAKE_LOG = log;
	process.env.PI_HERDR_MACHINE = "";
	process.env.PI_HERDR_SESSION = "";
	t = await testServer({ plugins: [ROOT] }, context);
	const who = await owner(t, context);
	const other = await person(t, { name: "Other" }, context);
	ownerToken = t.token(who);
	otherToken = t.token(other);
});

after(async () => {
	for (const step of cleanups.reverse()) await step().catch(() => {});
	await t?.close(context);
	await rm(dir, { recursive: true, force: true });
	for (const [key, value] of [
		["PI_HERDR_BIN", saved.bin],
		["FAKE_LOG", saved.log],
		["FAKE_SESSION", saved.session],
		["FAKE_TERMINAL", saved.terminal],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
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

async function runningService(): Promise<{
	session: string;
	shell: string;
	record: ServiceRecord;
	port: number;
	root: string;
}> {
	const session = `routes-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
	const terminal = `term_${Math.random().toString(16).slice(2, 10)}`;
	process.env.FAKE_SESSION = session;
	process.env.FAKE_TERMINAL = terminal;
	const port = await freePort();
	const cwd = await mkdtemp(join(tmpdir(), "svc-route-cwd-"));
	const root = await servicesDirectory(session);
	cleanups.push(async () => {
		await rm(cwd, { recursive: true, force: true });
		await rm(root, { recursive: true, force: true });
	});
	const command = `${process.execPath} -e 'console.log("service-route-log"); require("http").createServer((q,s)=>s.end("ok")).listen(${port},"127.0.0.1")'`;
	const created = await createServiceRecord(
		root,
		{ session, shell: "dev", pane: "w1:p1", terminal, cwd },
		{ name: "web", command, port, healthPath: "/" },
	);
	const { record, view } = await launchService(root, created, runner, { waitMs: 6000 });
	assert.equal(view.state, "running");
	cleanups.push(async () => {
		const current = await readServiceRecord(root, record.id).catch(() => undefined);
		if (current) await stopService(root, current).catch(() => {});
	});
	return { session, shell: "dev", record, port, root };
}

it("admits only the owner on service routes and rejects malformed bodies", async () => {
	const path = `${SERVICES_PATH}?session=routes-auth`;
	assert.equal((await call(path)).status, 401);
	assert.equal((await call(path, {}, otherToken)).status, 403);
	assert.equal((await call(`${SERVICE_LOG_PATH}?session=routes-auth&shell=dev&id=svc-0000000000000000`)).status, 401);
	assert.equal(
		(await call(`${SERVICE_LOG_PATH}?session=routes-auth&shell=dev&id=svc-0000000000000000`, {}, otherToken)).status,
		403,
	);
	const post = (body: string) => ({ method: "POST", body });
	assert.equal((await call(SERVICES_PATH, post(JSON.stringify({ action: "stop" })))).status, 401);
	assert.equal((await call(SERVICES_PATH, post(JSON.stringify({ action: "stop" })), otherToken)).status, 403);
	const ownerList = await call(path, {}, ownerToken);
	assert.equal(ownerList.status, 200);
	assert.deepEqual(await ownerList.json(), { ok: true, local: true, supported: true, services: [] });
	const bad = await call(SERVICES_PATH, post("[]"), ownerToken);
	assert.equal(bad.status, 400);
	const unknown = await call(
		SERVICES_PATH,
		post(JSON.stringify({ action: "nope", session: "x", shell: "dev" })),
		ownerToken,
	);
	assert.equal(unknown.status, 200);
	assert.equal((await unknown.json()).ok, false);
	// Invalid requests never reach Herdr for a write or launch.
	assert.ok(!(await calls()).some((args) => args[0] === "pane" && args[1] === "run"));
});

it("lists a real service with verified ports, serves its private log, and refuses a wrong-shell log read", async () => {
	const { session, shell, record, port } = await runningService();
	const list = await call(`${SERVICES_PATH}?session=${encodeURIComponent(session)}`, {}, ownerToken);
	assert.equal(list.status, 200);
	const body = (await list.json()) as { ok: true; services: Record<string, unknown>[] };
	assert.equal(body.ok, true);
	assert.equal(body.services.length, 1);
	const row = body.services[0]!;
	assert.equal(row.id, record.id);
	assert.equal(row.state, "running");
	assert.equal(row.readiness, "ready");
	assert.deepEqual(row.verifiedPorts, [port]);
	assert.equal(row.detached, false);
	assert.equal(row.portVerification, "verified");
	const logResponse = await call(
		`${SERVICE_LOG_PATH}?${new URLSearchParams({ session, shell, id: record.id })}`,
		{},
		ownerToken,
	);
	const logBody = (await logResponse.json()) as { ok: true; log: string };
	assert.equal(logBody.ok, true);
	assert.match(logBody.log, /service-route-log/);
	const wrongShell = await call(
		`${SERVICE_LOG_PATH}?${new URLSearchParams({ session, shell: "other", id: record.id })}`,
		{},
		ownerToken,
	);
	assert.equal((await wrongShell.json()).ok, false);
	const traversal = await call(
		`${SERVICE_LOG_PATH}?${new URLSearchParams({ session, shell, id: "../etc" })}`,
		{},
		ownerToken,
	);
	assert.equal((await traversal.json()).ok, false);
});

it("reaches the official Pi Ports API only for a verified port and reports its real refusal honestly", async () => {
	const { session, shell, record, port, root } = await runningService();
	const unverified = await call(
		SERVICES_PATH,
		{
			method: "POST",
			body: JSON.stringify({ action: "preview-open", session, shell, id: record.id, port: port + 1 }),
		},
		ownerToken,
	);
	const unverifiedBody = (await unverified.json()) as { ok: boolean; error?: string };
	assert.equal(unverifiedBody.ok, false);
	assert.match(unverifiedBody.error ?? "", /not a verified listening port/);
	// The official method is reached and its real carrier refusal (no Radius sign-in in this isolated Pi) is returned.
	const refused = await call(
		SERVICES_PATH,
		{ method: "POST", body: JSON.stringify({ action: "preview-open", session, shell, id: record.id, port }) },
		ownerToken,
	);
	const refusedBody = (await refused.json()) as { ok: boolean; error?: string };
	assert.equal(refusedBody.ok, false);
	assert.match(refusedBody.error ?? "", /Radius|signed in|forward ports/i);
	assert.equal((await readServiceRecord(root, record.id)).forward, undefined);
	const none = await call(
		SERVICES_PATH,
		{ method: "POST", body: JSON.stringify({ action: "preview-close", session, shell, id: record.id }) },
		ownerToken,
	);
	assert.equal(((await none.json()) as { ok: boolean }).ok, false);
	// Cancellation goes through the official PortsKind close method and clears the stored attachment.
	const stored = await readServiceRecord(root, record.id);
	stored.forward = {
		id: "testpreview",
		port,
		name: "web",
		public: false,
		url: null,
		publicUrl: null,
		openedAt: Date.now(),
	};
	await writeServiceRecord(root, stored);
	const closed = await call(
		SERVICES_PATH,
		{ method: "POST", body: JSON.stringify({ action: "preview-close", session, shell, id: record.id }) },
		ownerToken,
	);
	const closedBody = (await closed.json()) as { ok: boolean; service?: { forward?: unknown }; error?: string };
	assert.equal(closedBody.ok, true, String(closedBody.error));
	assert.equal(closedBody.service?.forward, undefined);
	assert.equal((await readServiceRecord(root, record.id)).forward, undefined);
});

it("blocks closing a shell with a live managed service, stops only that service, then allows the close", async () => {
	const { session, shell, record, root } = await runningService();
	const closeBody = { action: "close", pane: "w1:p1", terminal: process.env.FAKE_TERMINAL };
	const blocked = await call(MANAGE_PATH, { method: "POST", body: JSON.stringify(closeBody) }, ownerToken);
	const blockedBody = (await blocked.json()) as { ok: boolean; error?: string };
	assert.equal(blockedBody.ok, false);
	assert.match(blockedBody.error ?? "", /Stop managed dev services first: web/);
	assert.ok(!(await calls()).some((args) => args[0] === "pane" && args[1] === "close"));

	const stopped = await call(
		SERVICES_PATH,
		{ method: "POST", body: JSON.stringify({ action: "stop", session, shell, id: record.id }) },
		ownerToken,
	);
	const stoppedBody = (await stopped.json()) as { ok: true; service: Record<string, unknown> };
	assert.equal(stoppedBody.ok, true);
	assert.equal(stoppedBody.service.state, "stopped");
	assert.deepEqual((await readServiceRecord(root, record.id)).stoppedAt !== undefined, true);
	const allowed = await call(MANAGE_PATH, { method: "POST", body: JSON.stringify(closeBody) }, ownerToken);
	assert.equal(((await allowed.json()) as { ok: boolean }).ok, true);
	assert.ok((await calls()).some((args) => args[0] === "pane" && args[1] === "close"));
});

it("refuses service starts when remote, malformed, or using a shell that is not this session's", async () => {
	const session = "routes-invalid";
	process.env.FAKE_SESSION = session;
	process.env.FAKE_TERMINAL = "term_invalid";
	const badName = await call(
		SERVICES_PATH,
		{
			method: "POST",
			body: JSON.stringify({ action: "start", session, shell: "dev", name: "", command: "sleep 5" }),
		},
		ownerToken,
	);
	assert.equal(((await badName.json()) as { ok: boolean }).ok, false);
	const noShell = await call(
		SERVICES_PATH,
		{
			method: "POST",
			body: JSON.stringify({ action: "start", session, shell: "other", name: "x", command: "sleep 5" }),
		},
		ownerToken,
	);
	const noShellBody = (await noShell.json()) as { ok: boolean; error?: string };
	assert.equal(noShellBody.ok, false);
	assert.match(noShellBody.error ?? "", /no live shell named "other"/);
	assert.ok(!(await calls()).some((args) => args[0] === "pane" && args[1] === "run"));
	process.env.PI_HERDR_MACHINE = "remote-host";
	try {
		const remote = await call(`${SERVICES_PATH}?session=${session}`, {}, ownerToken);
		assert.deepEqual(await remote.json(), { ok: true, local: false, supported: false, services: [] });
		const remoteStart = await call(
			SERVICES_PATH,
			{ method: "POST", body: JSON.stringify({ action: "start", session, shell: "dev", name: "x", command: "x" }) },
			ownerToken,
		);
		const remoteBody = (await remoteStart.json()) as { ok: boolean; error?: string };
		assert.equal(remoteBody.ok, false);
		assert.match(remoteBody.error ?? "", /local Herdr shells only/);
	} finally {
		process.env.PI_HERDR_MACHINE = "";
	}
});
