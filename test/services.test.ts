// Real local dev-service lifecycle: helper/supervisor processes, private logs, /proc-verified listening ports and
// identity-checked stop/restart. No Herdr is needed here: the launcher runs through a real local bash, the same helper
// a Herdr pane's shell runs. The misleading output and unrelated listener prove ports come from verified sockets only.

import assert from "node:assert/strict";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { serviceMessages } from "../service-messages.ts";
import {
	createServiceRecord,
	forgetService,
	inspectService,
	type LaunchRunner,
	launchService,
	liveServicesOfTerminal,
	readServiceLog,
	readServiceRecord,
	restartService,
	type ServiceRecord,
	servicesDirectory,
	stopService,
	validNewService,
	writeServiceRecord,
} from "../services.ts";

const exec = promisify(execFile);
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

const cleanup: (() => Promise<void>)[] = [];
after(async () => {
	for (const step of cleanup.reverse()) await step().catch(() => {});
});

async function freePorts(count = 1): Promise<number[]> {
	const servers: ReturnType<typeof createNetServer>[] = [];
	for (let i = 0; i < count; i += 1) {
		const server = createNetServer();
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		servers.push(server);
	}
	const ports = servers.map((server) => (server.address() as { port: number }).port);
	for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
	return ports;
}
async function freePort(): Promise<number> {
	return (await freePorts(1))[0]!;
}

async function listen(port: number, body = "neighbour"): Promise<Server> {
	const server = createServer((_req, res) => res.end(body));
	await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
	cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
	return server;
}

async function session(): Promise<{ session: string; root: string; cwd: string }> {
	const cwd = await mkdtemp(join(tmpdir(), "svc-test-"));
	const name = `test-${Date.now()}-${Math.random().toString(16).slice(2)}`;
	const root = await servicesDirectory(name);
	cleanup.push(async () => {
		await rm(cwd, { recursive: true, force: true });
		await rm(root, { recursive: true, force: true });
	});
	return { session: name, root, cwd };
}

const httpCommand = (port: number) =>
	`${process.execPath} -e 'require("http").createServer((q,s)=>s.end("ok")).listen(${port},"127.0.0.1")'`;

it("runs a detached service, verifies its own port (never output numbers), stops and restarts it", async () => {
	const { session: name, root, cwd } = await session();
	const [ownPort, otherPort, declaredWrong] = (await freePorts(3)) as [number, number, number];
	await listen(otherPort);
	// The service prints a misleading port number; only its actual listening socket may be reported.
	const command = `${process.execPath} -e 'console.log("listening on http://localhost:${otherPort}"); require("http").createServer((q,s)=>s.end("ok")).listen(${ownPort},"127.0.0.1")'`;
	const record = await createServiceRecord(
		root,
		{ session: name, shell: "dev", pane: "w1:p1", terminal: "term_dev", cwd },
		{ name: "web", command, port: declaredWrong, healthPath: "/" },
	);
	try {
		const first = await launchService(root, record, runner, { waitMs: 6000 });
		assert.equal(first.view.state, "running");
		assert.equal(first.view.readiness, "ready");
		assert.deepEqual(first.view.verifiedPorts, [ownPort]);
		assert.equal(first.view.probePort, ownPort);
		assert.equal(first.view.health?.ok, true);
		assert.equal(first.view.health?.status, 200);
		assert.equal(first.view.exit, null);
		assert.equal(first.view.detached, false);
		assert.ok(first.record.readyAt !== undefined && first.record.readyAt > 0);
		const log = await readServiceLog(root, first.record);
		assert.match(log.log, /listening on http:\/\/localhost:/);
		assert.equal(await liveServicesOfTerminal(name, "term_dev").then((rows) => rows.includes("web")), true);

		const stopped = await stopService(root, first.record);
		assert.equal(stopped.state, "stopped");
		assert.deepEqual(stopped.verifiedPorts, []);
		assert.equal(await liveServicesOfTerminal(name, "term_dev").then((rows) => rows.length), 0);
		// The unrelated listener on another port was never touched by the service's process-group signal.
		const answer = await fetch(`http://127.0.0.1:${otherPort}/`).then((response) => response.text());
		assert.equal(answer, "neighbour");

		const restarted = await restartService(root, await readServiceRecord(root, record.id), runner, { waitMs: 6000 });
		assert.equal(restarted.view.state, "running");
		assert.deepEqual(restarted.view.verifiedPorts, [ownPort]);
		assert.equal(restarted.record.attempt, 2);
		assert.equal((await stopService(root, restarted.record)).state, "stopped");
	} finally {
		const current = await readServiceRecord(root, record.id).catch(() => undefined);
		if (current) await stopService(root, current).catch(() => {});
	}
});

it("classifies a failed start, keeps its private log, and classifies an exit after readiness", async () => {
	const { session: name, root, cwd } = await session();
	const broken = await createServiceRecord(
		root,
		{ session: name, shell: "dev", pane: "w1:p1", terminal: "term_bad", cwd },
		{ name: "broken", command: "echo startup-broken >&2; exit 7", healthPath: "/" },
	);
	const failed = await launchService(root, broken, runner, { waitMs: 4000 });
	assert.equal(failed.view.state, "start_failed");
	assert.equal(failed.view.exit?.code, 7);
	assert.equal(failed.view.readyAt, undefined);
	assert.deepEqual(failed.view.verifiedPorts, []);
	assert.match((await readServiceLog(root, failed.record)).log, /startup-broken/);
	await forgetService(root, await readServiceRecord(root, broken.id));
	await assert.rejects(() => readServiceRecord(root, broken.id));

	const port = await freePort();
	const exiting = await createServiceRecord(
		root,
		{ session: name, shell: "dev", pane: "w1:p1", terminal: "term_exit", cwd },
		{
			name: "short",
			command: `${process.execPath} -e 'require("http").createServer((q,s)=>s.end("ok")).listen(${port},"127.0.0.1"); setTimeout(()=>process.exit(0), 1500)'`,
			port,
			healthPath: "/",
		},
	);
	try {
		const started = await launchService(root, exiting, runner, { waitMs: 5000 });
		assert.equal(started.view.state, "running");
		const until = Date.now() + 5000;
		let view = await inspectService(root, await readServiceRecord(root, exiting.id));
		while (view.state !== "exited" && Date.now() < until) {
			await delay(100);
			view = await inspectService(root, await readServiceRecord(root, exiting.id));
		}
		assert.equal(view.state, "exited");
		assert.equal(view.exit?.code, 0);
		assert.ok(view.readyAt !== undefined);
	} finally {
		const current = await readServiceRecord(root, exiting.id).catch(() => undefined);
		if (current) await stopService(root, current).catch(() => {});
	}
});

it("refuses duplicate names, declared-port conflicts and an already listening port", async () => {
	const { session: name, root, cwd } = await session();
	const [ownPort, taken] = (await freePorts(2)) as [number, number];
	await listen(taken);
	await assert.rejects(
		() =>
			createServiceRecord(
				root,
				{ session: name, shell: "dev", pane: "w1:p1", terminal: "term_dup", cwd },
				{ name: "web", command: "sleep 1", port: taken, healthPath: "/" },
			),
		/already listening/,
	);
	const record = await createServiceRecord(
		root,
		{ session: name, shell: "dev", pane: "w1:p1", terminal: "term_dup", cwd },
		{ name: "web", command: httpCommand(ownPort), port: ownPort, healthPath: "/" },
	);
	try {
		const started = await launchService(root, record, runner, { waitMs: 6000 });
		assert.equal(started.view.state, "running");
		await assert.rejects(
			() =>
				createServiceRecord(
					root,
					{ session: name, shell: "dev", pane: "w1:p1", terminal: "term_dup", cwd },
					{ name: "WEB", command: "sleep 1", healthPath: "/" },
				),
			/already exists/,
		);
		await assert.rejects(
			() =>
				createServiceRecord(
					root,
					{ session: name, shell: "dev", pane: "w1:p1", terminal: "term_dup", cwd },
					{ name: "other", command: "sleep 1", port: ownPort, healthPath: "/" },
				),
			/already listening|declared by running/,
		);
	} finally {
		const current = await readServiceRecord(root, record.id).catch(() => undefined);
		if (current) await stopService(root, current).catch(() => {});
	}
});

it("refuses to signal a pid whose identity does not match the service record", async () => {
	const { session: name, root, cwd } = await session();
	const outsider: ChildProcess = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
		stdio: "ignore",
	});
	cleanup.push(async () => {
		outsider.kill("SIGKILL");
	});
	assert.ok(outsider.pid !== undefined && outsider.pid > 1);
	const record: ServiceRecord = {
		id: `svc-${"a".repeat(16)}`,
		name: "foreign",
		shell: "dev",
		session: name,
		pane: "w1:p1",
		terminal: "term_foreign",
		cwd,
		command: "sleep 100",
		healthPath: "/",
		createdAt: Date.now(),
		attempt: 1,
		startedAt: Date.now(),
	};
	await writeServiceRecord(root, record);
	await writeFile(
		join(root, record.id, "started.json"),
		JSON.stringify({
			supervisorPid: outsider.pid,
			supervisorStart: "0",
			childPid: outsider.pid,
			startedAt: Date.now(),
		}),
	);
	const view = await inspectService(root, record);
	assert.equal(view.state, "unknown");
	assert.match(view.reason ?? "", /Cannot verify/);
	await assert.rejects(() => stopService(root, record), /Cannot verify the service process identity/);
	assert.doesNotThrow(() => process.kill(outsider.pid as number, 0));
});

it("validates service definitions and keeps the three message catalogs complete", () => {
	assert.deepEqual(validNewService({ name: " web ", command: "npm run dev" }), {
		name: "web",
		command: "npm run dev",
		healthPath: "/",
	});
	assert.deepEqual(validNewService({ name: "api", command: "node a.js", port: "5173", healthPath: "" }), {
		name: "api",
		command: "node a.js",
		port: 5173,
		healthPath: "",
	});
	assert.equal(validNewService({ name: "", command: "x" }), undefined);
	assert.equal(validNewService({ name: "x", command: "x\0y" }), undefined);
	assert.equal(validNewService({ name: "x", command: "x", port: 0 }), undefined);
	assert.equal(validNewService({ name: "x", command: "x", port: 70000 }), undefined);
	assert.equal(validNewService({ name: "x", command: "x", healthPath: "health" }), undefined);
	const catalogs = (
		serviceMessages.translations as unknown as { locale: string; messages: Record<string, string> }[]
	).map((entry) => ({ locale: entry.locale, keys: Object.keys(entry.messages).sort() }));
	assert.equal(catalogs.length, 3);
	for (const catalog of catalogs) assert.deepEqual(catalog.keys, catalogs[0]!.keys, catalog.locale);
});
