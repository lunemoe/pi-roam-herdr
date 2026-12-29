// A fake hc stands in for Herdr Core. No server, terminal output, prompt or remote machine is touched.
import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, it } from "node:test";
import { coreList, isCoreSnapshot } from "../core-model.ts";
import { coreState, stopCore } from "../core-state.ts";

let dir: string;
let hc: string;
let log: string;
const previous = process.env.PI_HERDR_CORE_BIN;
const previousSocket = process.env.HC_SOCKET;
const socket = createServer((connection) => connection.end());

const fake = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2).join(" ");
const log = (line) => fs.appendFileSync(process.env.FAKE_CORE_LOG, line + "\\n");
const counter = process.env.FAKE_CORE_COUNT;
const readCount = (name) => { try { return Number(fs.readFileSync(name, "utf8")) || 0; } catch { return 0; } };
if (args === "server status --json") {
  log("status");
  if (process.env.FAKE_CORE_DOWN && fs.existsSync(process.env.FAKE_CORE_DOWN)) process.exit(1);
  if (process.env.FAKE_CORE_SLOW && fs.existsSync(process.env.FAKE_CORE_SLOW)) return setInterval(() => {}, 1000);
  process.stdout.write(JSON.stringify({ core: { id: "machine-secret-id", name: "private-hostname" }, version: "0.test", pid: process.pid }));
} else if (args === "ls --json") {
  log("ls");
  const n = readCount(counter) + 1;
  fs.writeFileSync(counter, String(n));
  if (process.env.FAKE_CORE_BAD_LIST && fs.existsSync(process.env.FAKE_CORE_BAD_LIST)) process.stdout.write("{bad");
  else process.stdout.write(JSON.stringify({ hidden_finished: 0, machines: [{ target: "ssh secret-user@host", name: "remote" }], terminals: [
    { address: "t7", state: "live", title: "private title", argv: ["echo", "secret-command"], cwd: "/private", labels: { secret: "label" }, cols: 80, rows: 24, created_ms: 1, screen: "exact",
      status: { state: "working", title: "private task title", msg: "secret-question", app: "private-app", progress: 42 } },
    { address: "remote/t4", state: "live", title: "other title", argv: [], cwd: "/", labels: {}, cols: 80, rows: 24, created_ms: 2, screen: "exact",
      status: { state: "blocked", msg: "Approve private question?", kind: "permission", progress: 99 } },
    { address: "remote2/t8", state: "live", title: "hidden", argv: [], cwd: "/", labels: {}, cols: 80, rows: 24, created_ms: 3, screen: "exact",
      status: { state: "idle", progress: 12, msg: "secret-idle" } },
    { address: "remote/t9", state: "live", title: "odd", argv: [], cwd: "/", labels: {}, cols: 80, rows: 24, created_ms: 4, screen: "exact",
      status: { state: "hidden-state", kind: "private-kind", progress: 120, msg: "hidden-message" } },
    { address: "remote/t10", state: "finished", title: "finished private", argv: [], cwd: "/", labels: {}, cols: 80, rows: 24, created_ms: 5, screen: "exact" }
  ] }));
} else if (args === "events --json") {
  const n = readCount(process.env.FAKE_CORE_EVENTS) + 1;
  fs.writeFileSync(process.env.FAKE_CORE_EVENTS, String(n));
  log("events" + (n > 1 ? ":" + n : ""));
  fs.writeFileSync(process.env.FAKE_CORE_EVENT_PID, String(process.pid));
  if (process.env.FAKE_CORE_REJECT_EVENTS && fs.existsSync(process.env.FAKE_CORE_REJECT_EVENTS)) { process.stderr.write("private connection error"); process.exit(1); }
  process.stdout.write("not-json\\n");
  process.stdout.write('{"type":"heartbeat"}\\n');
  const trigger = process.env.FAKE_CORE_TRIGGER;
  let sent = false;
  setInterval(() => {
    if (fs.existsSync(trigger) && !sent) {
      sent = true;
      const secret = '{"event":"status","title":"private-event-title","msg":"private-event-question"}\\n';
      process.stdout.write(secret.slice(0, 11)); setTimeout(() => process.stdout.write(secret.slice(11) + secret), 5);
    }
  }, 10);
} else {
  log("UNEXPECTED " + args);
  process.stderr.write("unsupported or private command");
  process.exit(2);
}
`;

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "herdr-core-observer-"));
	process.env.HC_SOCKET = join(dir, "hc.sock");
	socket.listen(process.env.HC_SOCKET);
	await once(socket, "listening");
	hc = join(dir, "hc");
	log = join(dir, "calls.log");
	await writeFile(hc, fake);
	await chmod(hc, 0o755);
});
after(async () => {
	stopCore();
	socket.close();
	if (previousSocket === undefined) delete process.env.HC_SOCKET;
	else process.env.HC_SOCKET = previousSocket;
	await rm(dir, { recursive: true, force: true });
});
afterEach(async () => {
	stopCore();
	if (previous === undefined) delete process.env.PI_HERDR_CORE_BIN;
	else process.env.PI_HERDR_CORE_BIN = previous;
	for (const name of ["LOG", "DOWN", "SLOW", "TRIGGER", "REJECT_EVENTS", "BAD_LIST", "COUNT", "EVENTS", "EVENT_PID"]) {
		delete process.env[`FAKE_CORE_${name}`];
	}
	await writeFile(log, "");
});

async function configure(extra: Record<string, string> = {}): Promise<void> {
	for (const file of ["trigger", "reject", "down-flag", "bad-list"]) await rm(join(dir, file), { force: true });
	log = join(dir, `calls-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	await writeFile(log, "");
	await writeFile(join(dir, "count"), "0");
	await writeFile(join(dir, "events"), "0");
	process.env.PI_HERDR_CORE_BIN = hc;
	process.env.FAKE_CORE_LOG = log;
	process.env.FAKE_CORE_COUNT = join(dir, "count");
	process.env.FAKE_CORE_EVENT_PID = join(dir, "event-pid");
	process.env.FAKE_CORE_EVENTS = join(dir, "events");
	process.env.FAKE_CORE_TRIGGER = join(dir, "trigger");
	process.env.FAKE_CORE_REJECT_EVENTS = join(dir, "reject");
	for (const [key, value] of Object.entries(extra)) process.env[`FAKE_CORE_${key}`] = value;
}
async function calls(): Promise<string[]> {
	return (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean);
}
async function waitFor<T>(work: () => T | undefined | Promise<T | undefined>, message: string): Promise<T> {
	const end = Date.now() + 8000;
	for (;;) {
		const value = await work();
		if (value !== undefined && value !== false) return value;
		if (Date.now() > end) throw new Error(`timed out: ${message}`);
		await new Promise((resolve) => setTimeout(resolve, 15));
	}
}
async function ready(): Promise<NonNullable<ReturnType<typeof coreState>>> {
	return waitFor(() => {
		const state = coreState();
		return state?.phase === "ready" ? state : undefined;
	}, "core snapshot");
}

it("is disabled without an explicit, nonempty binary and never starts anything", async () => {
	for (const value of [undefined, "", "   "]) {
		if (value === undefined) delete process.env.PI_HERDR_CORE_BIN;
		else process.env.PI_HERDR_CORE_BIN = value;
		assert.equal(coreState(), undefined);
	}
	assert.deepEqual(await calls(), []);
});

it("reads only bounded safe metadata from own and remote terminals, retaining machine identity", async () => {
	await configure();
	const first = coreState();
	assert.equal(first?.phase, "loading");
	const state = await ready();
	const json = JSON.stringify(state);
	for (const privateText of [
		"private title",
		"private task",
		"secret-command",
		"secret-question",
		"private-app",
		"Approve private",

		"remote/t10",
		"private-kind",
		"hidden-message",
		"secret-idle",
		"/private",
		"private-hostname",
		"machine-secret-id",
		"ssh secret-user",
	]) {
		assert.equal(json.includes(privateText), false, `leaked ${privateText}`);
	}
	assert.deepEqual(state.terminals, [
		{ address: "t7", status: "working", progress: 42 },
		{ address: "remote/t4", status: "blocked", kind: "permission", progress: 99 },
		{ address: "remote2/t8", status: "idle" },
		{ address: "remote/t9", status: "live" },
	]);
	await waitFor(async () => ((await calls()).includes("events") ? true : undefined), "events subscription");
	assert.deepEqual(
		(await calls()).filter((line) => line !== "events"),
		["status", "ls"],
	);
	// Returned snapshots are copies, not the observer's mutable object.
	state.terminals.length = 0;
	assert.equal(coreState()?.terminals.length, 4);
});

it("validates untrusted snapshot shapes and duplicate addresses", () => {
	assert.deepEqual(
		coreList({
			terminals: [
				{ address: "t1", state: "live", status: { state: "blocked", kind: "auth" } },
				{ address: "t1", state: "live", status: { state: "done" } },
			],
		})?.terminals,
		[{ address: "t1", status: "done" }],
	);
	assert.equal(coreList({ terminals: [{ address: "title\n", state: "live" }] }), undefined);
	assert.equal(coreList(null), undefined);
	assert.equal(
		isCoreSnapshot({
			phase: "ready",
			terminals: [{ address: "a/b/t1", status: "working", progress: 101 }],
			truncated: false,
		}),
		false,
	);
	assert.equal(isCoreSnapshot({ phase: "ready", terminals: [], truncated: false }), true);
});

it("coalesces duplicated and fragmented event hints, ignores their payloads, and refreshes without leaking", async () => {
	await configure();
	await ready();
	await waitFor(async () => ((await calls()).includes("events") ? true : undefined), "events subscription");
	await writeFile(process.env.FAKE_CORE_TRIGGER!, "go");
	await waitFor(async () => (await calls()).filter((line) => line === "ls").length >= 2, "event-driven refresh");
	await new Promise((resolve) => setTimeout(resolve, 350));
	assert.equal((await calls()).filter((line) => line === "ls").length, 2);
	assert.equal(JSON.stringify(coreState()).includes("private-event"), false);
});

it("keeps stale data during retries and reconnects with fresh list and subscription calls", async () => {
	for (const file of ["trigger", "reject"]) await rm(join(dir, file), { force: true });
	await configure({ REJECT_EVENTS: join(dir, "reject") });
	await writeFile(process.env.FAKE_CORE_REJECT_EVENTS!, "reject");
	const initial = await ready();
	const retrying = await waitFor(() => {
		const state = coreState();
		return state?.phase === "retrying" ? state : undefined;
	}, "stale snapshot");
	assert.deepEqual(retrying.terminals, initial.terminals);
	await rm(process.env.FAKE_CORE_REJECT_EVENTS!, { force: true });
	await waitFor(
		async () => ((await calls()).filter((line) => line === "status").length >= 2 ? true : undefined),
		"status retry",
	);
	await waitFor(
		async () => ((await calls()).filter((line) => line === "ls").length >= 2 ? true : undefined),
		"list reconnect",
	);
	await waitFor(
		async () => ((await calls()).filter((line) => line.startsWith("events")).length >= 2 ? true : undefined),
		"events reconnect",
	);
	const state = await ready();
	assert.deepEqual(state.terminals, initial.terminals);
	assert.deepEqual(
		(await calls()).filter((line) => line === "UNEXPECTED null" || line.includes("read") || line.includes("send")),
		[],
	);
});

it("does not invoke an auto-starting CLI when its socket disappears", async () => {
	await configure();
	const previous = process.env.HC_SOCKET;
	try {
		process.env.HC_SOCKET = join(dir, "absent.sock");
		assert.equal(coreState()?.phase, "unavailable");
		assert.deepEqual(await calls(), []);
	} finally {
		process.env.HC_SOCKET = previous;
	}
});

it("reports a stopped Core without trying another command, then resumes on a later GET", async () => {
	await configure({ DOWN: join(dir, "down-flag") });
	await writeFile(process.env.FAKE_CORE_DOWN!, "down");
	assert.equal(coreState()?.phase, "loading");
	await waitFor(() => (coreState()?.phase === "unavailable" ? true : undefined), "unavailable state");
	assert.deepEqual(await calls(), ["status"]);
	await new Promise((resolve) => setTimeout(resolve, 80));
	assert.deepEqual(await calls(), ["status"]);
	await rm(process.env.FAKE_CORE_DOWN!, { force: true });
	const state = await waitFor(() => {
		const value = coreState();
		return value?.phase === "ready" ? value : undefined;
	}, "core to resume on a later GET");
	assert.equal(state.terminals.length, 4);
	assert.deepEqual((await calls()).slice(0, 3), ["status", "status", "ls"]);
});

it("turns invalid metadata into an error rather than exposing raw responses", async () => {
	await configure({ BAD_LIST: join(dir, "bad-list") });
	await writeFile(process.env.FAKE_CORE_BAD_LIST!, "bad");
	coreState();
	const state = await waitFor(() => {
		const value = coreState();
		return value?.phase === "invalid" ? value : undefined;
	}, "invalid state");
	assert.deepEqual(state.terminals, []);
	assert.equal(JSON.stringify(state).includes("bad"), false);
});

it("stopCore releases the observer and the next GET can start it again", async () => {
	await configure();
	await ready();
	await waitFor(async () => ((await calls()).includes("events") ? true : undefined), "events subscription");
	stopCore();
	delete process.env.PI_HERDR_CORE_BIN;
	assert.equal(coreState(), undefined);
	const count = (await calls()).length;
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.equal((await calls()).length, count);
	await configure();
	coreState();
	await ready();
	await waitFor(
		async () => ((await calls()).filter((line) => line.startsWith("events")).length >= 1 ? true : undefined),
		"resumed events",
	);
});

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

it("releases the observer after 60 seconds without a read and resumes on the next GET", async (t) => {
	await configure();
	await writeFile(join(dir, "event-pid"), "0");
	const realSetTimeout = setTimeout;
	const pause = (ms: number) => new Promise<void>((resolve) => realSetTimeout(resolve, ms));
	t.mock.timers.enable({ apis: ["setTimeout"] });
	coreState();
	let state = coreState();
	for (let i = 0; i < 100 && state?.phase !== "ready"; i++) {
		await pause(10);
		state = coreState();
	}
	assert.equal(state?.phase, "ready");
	for (let i = 0; i < 100 && !(await calls()).includes("events"); i++) await pause(10);
	assert.ok((await calls()).includes("events"));
	let pid = 0;
	for (let i = 0; i < 100 && !pid; i++) {
		await pause(10);
		pid = Number(await readFile(process.env.FAKE_CORE_EVENT_PID!, "utf8"));
	}
	assert.ok(pid > 0, "events pid written");
	assert.equal(alive(pid), true, "events child alive");

	// GETs renew the lease; many reads just short of a minute never reap the subscription.
	t.mock.timers.tick(50_000);
	coreState();
	t.mock.timers.tick(59_999);
	assert.ok(alive(pid));
	t.mock.timers.tick(1);
	for (let i = 0; i < 100 && alive(pid); i++) await pause(10);
	assert.equal(alive(pid), false);
	const before = (await calls()).length;
	await pause(80);
	assert.equal((await calls()).length, before);
	// The next GET starts a new observer rather than surfacing the previous snapshot.
	assert.equal(coreState()?.phase, "loading");
	let resumed = 0;
	for (let i = 0; i < 150 && (resumed === pid || coreState()?.phase !== "ready"); i++) {
		await pause(10);
		resumed = Number(await readFile(process.env.FAKE_CORE_EVENT_PID!, "utf8"));
	}
	assert.equal(coreState()?.phase, "ready");
	assert.ok(resumed > 0 && resumed !== pid, "a fresh subscription starts on the next GET");
	stopCore();
	delete process.env.PI_HERDR_CORE_BIN;
	assert.equal(coreState(), undefined);
});
