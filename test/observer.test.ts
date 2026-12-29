// Unit tests for the read-only observer: the command it spawns, line reassembly, unchanged forwarding, the frame and
// backlog bounds, quick close when the CLI lacks observe, and killing the child when the socket closes. A fake CLI in
// a temporary folder stands in for Herdr; no real Herdr runs.

import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, it } from "node:test";
import {
	CLOSE_BACKLOG,
	CLOSE_EXITED,
	CLOSE_NORMAL,
	CLOSE_TOO_BIG,
	type FrameSocket,
	MAX_BACKLOG_BYTES,
	MAX_FRAME_BYTES,
	observeCommand,
	observeFrames,
	parseSize,
	parseSizeParam,
	SOCKET_OPEN,
} from "../observer.ts";

const RAW1 =
	'{"type":"terminal.frame", "seq":1, "encoding":"ansi", "width":80, "height":24, "full":true, "bytes":"aGk="}';
const RAW2 =
	'{"type":"terminal.frame", "seq":2, "encoding":"ansi", "width":80, "height":24, "full":false, "bytes":"dGhlcmU="}';

let dir: string;
let log: string;
let pidFile: string;
const scripts: Record<string, string> = {};

class FakeSocket implements FrameSocket {
	readyState = SOCKET_OPEN;
	bufferedAmount = 0;
	sent: string[] = [];
	closed: { code?: number; reason?: string } | undefined;
	terminated = false;
	#listeners: (() => void)[] = [];

	send(data: string, callback?: (error?: Error) => void): void {
		if (this.readyState !== SOCKET_OPEN) {
			callback?.(new Error("closed"));
			return;
		}
		this.sent.push(data);
		callback?.();
	}

	close(code?: number, reason?: string): void {
		if (this.readyState !== SOCKET_OPEN) return;
		this.closed = { code, reason };
		this.readyState = 3;
		for (const listener of this.#listeners.splice(0)) listener();
	}

	terminate(): void {
		this.terminated = true;
		this.readyState = 3;
		for (const listener of this.#listeners.splice(0)) listener();
	}

	once(event: "close", listener: () => void): this {
		if (event === "close") {
			if (this.readyState === 3) listener();
			else this.#listeners.push(listener);
		}
		return this;
	}

	/** The client went away without a close frame. */
	clientClose(): void {
		this.readyState = 3;
		for (const listener of this.#listeners.splice(0)) listener();
	}
}

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "herdr-observer-"));
	log = join(dir, "calls.log");
	pidFile = join(dir, "observer.pid");
	scripts.frames = `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(process.env.OBSERVER_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
if (process.env.OBSERVER_PID) fs.writeFileSync(process.env.OBSERVER_PID, String(process.pid));
process.stdout.on("error", () => process.exit(0));
const raw1 = ${JSON.stringify(RAW1)};
const raw2 = ${JSON.stringify(RAW2)};
const line1 = raw1 + "\\n";
const line2 = raw2 + "\\n";
process.stdout.write("not json\\n");
process.stdout.write(line1.slice(0, 7));
setTimeout(() => {
	process.stdout.write(line1.slice(7));
	process.stdout.write('{"type":"terminal.graphics"}\\n');
	process.stdout.write(line2.slice(0, 13));
	setTimeout(() => {
		process.stdout.write(line2.slice(13));
		process.stdout.write('{"type":"terminal.closed", "reason":"bye"}\\n');
	}, 10);
}, 10);
setInterval(() => {}, 1000);
`;
	scripts.exit = `#!/usr/bin/env node
process.stderr.write("herdr: unknown command\\n");
process.exit(2);
`;
	scripts.silent = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.env.OBSERVER_LOG) fs.appendFileSync(process.env.OBSERVER_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
if (process.env.OBSERVER_PID) fs.writeFileSync(process.env.OBSERVER_PID, String(process.pid));
setInterval(() => {}, 1000);
`;
	scripts.huge = `#!/usr/bin/env node
const fs = require("node:fs");
process.stdout.on("error", () => process.exit(0));
if (process.env.OBSERVER_PID) fs.writeFileSync(process.env.OBSERVER_PID, String(process.pid));
process.stdout.write(Buffer.alloc(${MAX_FRAME_BYTES + 1}, 0x78));
setInterval(() => {}, 1000);
`;
	scripts.frame = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.env.OBSERVER_PID) fs.writeFileSync(process.env.OBSERVER_PID, String(process.pid));
process.stdout.write(${JSON.stringify(RAW1)} + "\\n");
setInterval(() => {}, 1000);
`;
	for (const [name, body] of Object.entries(scripts)) {
		const path = join(dir, name);
		await writeFile(path, body);
		await chmod(path, 0o755);
	}
});

after(async () => {
	await rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
	await writeFile(log, "");
	await rm(pidFile, { force: true });
});

function envFor(name: string): NodeJS.ProcessEnv {
	return {
		...process.env,
		PI_HERDR_BIN: join(dir, name),
		PI_HERDR_MACHINE: "remote-box",
		PI_HERDR_SESSION: "",
		OBSERVER_LOG: log,
		OBSERVER_PID: pidFile,
	};
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

async function waitFor<T>(check: () => T | undefined | Promise<T | undefined>, label: string): Promise<T> {
	const end = Date.now() + 5000;
	for (;;) {
		const value = await check();
		if (value !== undefined) return value;
		if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

async function closedOf(socket: FakeSocket): Promise<{ code?: number; reason?: string }> {
	return waitFor(() => socket.closed, "socket close");
}

async function pidOf(): Promise<number> {
	const text = await waitFor(async () => {
		const read = await readFile(pidFile, "utf8").catch(() => "");
		return read.trim() === "" ? undefined : read.trim();
	}, "observer pid");
	return Number(text);
}

async function calls(): Promise<string[][]> {
	const text = await readFile(log, "utf8").catch(() => "");
	return text
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as string[]);
}

it("validates positive dimensions within 400 x 160", () => {
	assert.deepEqual(parseSize(1, 1), { cols: 1, rows: 1 });
	assert.deepEqual(parseSize(400, 160), { cols: 400, rows: 160 });
	for (const [cols, rows] of [
		[0, 24],
		[80, 0],
		[-1, 24],
		[80, -1],
		[401, 24],
		[80, 161],
		[80.5, 24],
		[80, 24.5],
		[Number.NaN, 24],
		[Number.POSITIVE_INFINITY, 24],
		["80", 24],
		[80, "24"],
		[true, 24],
		[null, 24],
	]) {
		assert.equal(parseSize(cols, rows), undefined, `${String(cols)} x ${String(rows)}`);
	}
	assert.equal(parseSizeParam("240"), 240);
	assert.equal(parseSizeParam("1"), 1);
	for (const value of ["0", "01", "1.5", "-1", "+1", "1e2", " 24", "24 ", "", "abc", null]) {
		assert.equal(parseSizeParam(value), undefined, String(value));
	}
});

it("spawns herdr with its machine or session prefix and the read-only observe command", () => {
	assert.deepEqual(observeCommand("w1:p1", 240, 48, { PI_HERDR_BIN: "/opt/herdr", PI_HERDR_MACHINE: "box" }), {
		binary: "/opt/herdr",
		args: ["--machine", "box", "terminal", "session", "observe", "w1:p1", "--cols", "240", "--rows", "48"],
	});
	assert.deepEqual(observeCommand("w2:p3", 80, 24, { PI_HERDR_BIN: "/opt/herdr", PI_HERDR_SESSION: "work" }).args, [
		"--session",
		"work",
		"terminal",
		"session",
		"observe",
		"w2:p3",
		"--cols",
		"80",
		"--rows",
		"24",
	]);
});

it("reassembles lines, forwards terminal.frame lines unchanged, ignores other lines, and closes on terminal.closed", async () => {
	const socket = new FakeSocket();
	observeFrames(socket, "w1:p1", 80, 24, envFor("frames"));
	const closed = await closedOf(socket);
	assert.deepEqual(socket.sent, [RAW1, RAW2]);
	assert.equal(closed.code, CLOSE_NORMAL);
	assert.equal(closed.reason, "closed");
	assert.deepEqual(await calls(), [
		["--machine", "remote-box", "terminal", "session", "observe", "w1:p1", "--cols", "80", "--rows", "24"],
	]);
	const pid = await pidOf();
	await waitFor(() => (alive(pid) ? undefined : true), "observer child to exit");
});

it("closes quickly when the CLI does not support observe", async () => {
	const socket = new FakeSocket();
	const started = Date.now();
	observeFrames(socket, "w1:p1", 80, 24, envFor("exit"));
	const closed = await closedOf(socket);
	assert.equal(closed.code, CLOSE_EXITED);
	assert.deepEqual(socket.sent, []);
	assert.ok(Date.now() - started < 3000, "closed promptly");
});

it("closes quickly when the binary cannot be spawned", async () => {
	const socket = new FakeSocket();
	observeFrames(socket, "w1:p1", 80, 24, {
		...process.env,
		PI_HERDR_BIN: join(dir, "missing-binary"),
		PI_HERDR_MACHINE: "",
		PI_HERDR_SESSION: "",
	});
	const closed = await closedOf(socket);
	assert.equal(closed.code, CLOSE_EXITED);
	assert.deepEqual(socket.sent, []);
});

it("closes with 1009 when a line exceeds the frame bound", async () => {
	const socket = new FakeSocket();
	observeFrames(socket, "w1:p1", 80, 24, envFor("huge"));
	const closed = await closedOf(socket);
	assert.equal(closed.code, CLOSE_TOO_BIG);
	assert.deepEqual(socket.sent, []);
	const pid = await pidOf();
	await waitFor(() => (alive(pid) ? undefined : true), "oversized observer child to exit");
});

it("closes with 1013 when the socket's backlog is past the bound", async () => {
	const socket = new FakeSocket();
	socket.bufferedAmount = MAX_BACKLOG_BYTES + 1;
	observeFrames(socket, "w1:p1", 80, 24, envFor("frame"));
	const closed = await closedOf(socket);
	assert.equal(closed.code, CLOSE_BACKLOG);
	assert.deepEqual(socket.sent, []);
	const pid = await pidOf();
	await waitFor(() => (alive(pid) ? undefined : true), "slow observer child to exit");
});

it("kills the observer child when the client closes the socket", async () => {
	const socket = new FakeSocket();
	observeFrames(socket, "w1:p1", 80, 24, envFor("silent"));
	const pid = await pidOf();
	assert.equal(alive(pid), true);
	socket.clientClose();
	await waitFor(() => (alive(pid) ? undefined : true), "observer child to exit");
	assert.equal(socket.closed, undefined);
	assert.deepEqual(socket.sent, []);
	assert.deepEqual(await calls(), [
		["--machine", "remote-box", "terminal", "session", "observe", "w1:p1", "--cols", "80", "--rows", "24"],
	]);
});
