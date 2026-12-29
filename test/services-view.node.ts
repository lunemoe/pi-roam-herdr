// The Node side of test/services-view.component.test.tsx: real local service processes on disposable ports and private
// service directories for the browser page's session. Values returned to the page are plain strings and numbers.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	createServiceRecord,
	type LaunchRunner,
	launchService,
	markServiceStopped,
	readServiceRecord,
	servicesDirectory,
	stopService,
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

type Fixture = {
	readonly root: string;
	readonly cwd: string;
	readonly session: string;
	readonly shell: string;
	readonly terminal: string;
	readonly ids: string[];
};

const fixtures = new Map<string, Fixture>();

/** Creates private service storage and a temp folder for one browser page's session. */
export async function viewFixture(session: string): Promise<string> {
	const root = await servicesDirectory(session);
	const cwd = await mkdtemp(join(tmpdir(), "svc-view-cwd-"));
	const key = `fx-${randomBytes(6).toString("hex")}`;
	fixtures.set(key, { root, cwd, session, shell: "build", terminal: "term_02", ids: [] });
	return key;
}

/** A disposable loopback port for a test service. */
export async function freeDisposablePort(): Promise<number> {
	const server = createNetServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

/** A command that logs `marker` plus `repeat` x characters and serves HTTP on `port`. */
export async function serviceCommand(port: number, marker: string, repeat: number): Promise<string> {
	if (!/^[a-z0-9 -]+$/.test(marker) || !Number.isSafeInteger(repeat) || repeat < 0)
		throw new Error("invalid test command");
	return `${process.execPath} -e 'console.log("${marker} " + "x".repeat(${repeat})); require("http").createServer((q,s)=>s.end("ok")).listen(${port},"127.0.0.1")'`;
}

/** Creates and launches a real service for the fixture; answers its service id. */
export async function startViewService(key: string, name: string, command: string, port?: number): Promise<string> {
	const fx = fixtures.get(key);
	if (!fx) throw new Error("unknown fixture");
	const record = await createServiceRecord(
		fx.root,
		{ session: fx.session, shell: fx.shell, pane: "w1:p2", terminal: fx.terminal, cwd: fx.cwd },
		{ name, command, ...(port === undefined ? {} : { port }), healthPath: "/" },
	);
	const { view } = await launchService(fx.root, record, runner, { waitMs: 6000 });
	if (view.state !== "running")
		throw new Error(`view test service ${name} did not run: ${view.state} ${view.reason ?? ""}`);
	fx.ids.push(record.id);
	return record.id;
}

/** Creates a stopped record whose recorded Herdr terminal is not in the test snapshot (detached). */
export async function detachedStoppedService(key: string, name: string): Promise<string> {
	const fx = fixtures.get(key);
	if (!fx) throw new Error("unknown fixture");
	const record = await createServiceRecord(
		fx.root,
		{ session: fx.session, shell: fx.shell, pane: "w1:p9", terminal: "term_gone", cwd: fx.cwd },
		{ name, command: "echo old", healthPath: "/" },
	);
	await markServiceStopped(fx.root, record.id);
	fx.ids.push(record.id);
	return record.id;
}

/** Stops every service of the fixture and removes its private directories. */
export async function cleanupViewFixture(key: string): Promise<void> {
	const fx = fixtures.get(key);
	if (!fx) return;
	for (const id of fx.ids.splice(0)) {
		const current = await readServiceRecord(fx.root, id).catch(() => undefined);
		if (current) await stopService(fx.root, current).catch(() => {});
	}
	await rm(fx.cwd, { recursive: true, force: true });
	await rm(fx.root, { recursive: true, force: true });
	fixtures.delete(key);
}

/** Creates and launches a service expected to fail during startup; answers its service id. */
export async function failedViewService(key: string, name: string, command: string): Promise<string> {
	const fx = fixtures.get(key);
	if (!fx) throw new Error("unknown fixture");
	const record = await createServiceRecord(
		fx.root,
		{ session: fx.session, shell: fx.shell, pane: "w1:p2", terminal: fx.terminal, cwd: fx.cwd },
		{ name, command, healthPath: "/" },
	);
	await launchService(fx.root, record, runner, { waitMs: 4000 });
	fx.ids.push(record.id);
	return record.id;
}

/** Makes the fake Herdr report the pane's shell itself in front (idle), the state the service form requires. */
export async function setFakeHerdrIdle(): Promise<void> {
	const path = process.env.FAKE_HERDR_STATE;
	if (!path) throw new Error("fake Herdr state is not configured");
	const state = JSON.parse(await readFile(path, "utf8"));
	state.processInfo = { pid: 100 };
	await writeFile(path, JSON.stringify(state));
}
