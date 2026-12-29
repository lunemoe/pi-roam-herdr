// Experimental read-only Herdr Core observation. No CLI is selected unless PI_HERDR_CORE_BIN explicitly names one.
// The observer never shares a pane: it validates Core status first, lists only safe metadata, and uses events merely
// as a coalesced refresh hint. Raw CLI records, command text and diagnostics never enter the page snapshot.
import { type ChildProcess, spawn } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { CoreSnapshot } from "./core-model.ts";
import { coreList, isCoreSnapshot } from "./core-model.ts";

export type { CoreSnapshot } from "./core-model.ts";

const MAX_LIST_BYTES = 2 * 1024 * 1024;
const MAX_LINE_BYTES = 64 * 1024;
const SHORT_TIMEOUT = 5000;
const STALE_EVENTS = 45_000;
const RELIST = 15_000;
const BACKOFF_MIN = 1000;
const BACKOFF_MAX = 15_000;
const IDLE_STOP = 60_000;
const OFFLINE_RETRY = 3000;

type Phase = CoreSnapshot["phase"];
type Child = { process: ChildProcess; kill: () => void };
const EMPTY = { terminals: [] as CoreSnapshot["terminals"], truncated: false };
let active = false;
let stopped = true;
let current: CoreSnapshot | undefined;
let generation = 0;
let statusJob: Child | undefined;
let listJob: Child | undefined;
let eventJob: Child | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let listTimer: ReturnType<typeof setTimeout> | undefined;
let eventTimer: ReturnType<typeof setTimeout> | undefined;
let staleTimer: ReturnType<typeof setTimeout> | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let backoff = BACKOFF_MIN;
let again = false;
let relistPending = false;
let offlineUntil = 0;

function publish(phase: Phase, terminals: CoreSnapshot["terminals"] = [], truncated = false): void {
	if (!isCoreSnapshot({ phase, terminals, truncated })) return;
	current = { phase, terminals, truncated };
}

function disableTimer(timer: ReturnType<typeof setTimeout> | undefined): void {
	if (timer !== undefined) clearTimeout(timer);
}
function wait(ms: number, work: () => void): ReturnType<typeof setTimeout> {
	const timer = setTimeout(() => {
		if (active && !stopped) work();
	}, ms);
	timer.unref?.();
	return timer;
}

function stopChild(job: Child | undefined): void {
	if (!job) return;
	if (job.process.exitCode !== null || job.process.signalCode !== null) return;
	try {
		job.process.kill("SIGTERM");
	} catch {
		// Already gone.
	}
	const timer = setTimeout(() => {
		if (job.process.exitCode === null && job.process.signalCode === null) {
			try {
				job.process.kill("SIGKILL");
			} catch {
				// Already gone.
			}
		}
	}, 750);
	timer.unref?.();
	job.process.once("close", () => clearTimeout(timer));
}

function clearChildren(): void {
	disableTimer(eventTimer);
	disableTimer(listTimer);
	disableTimer(staleTimer);
	eventTimer = listTimer = staleTimer = undefined;
	eventJob?.kill();
	listJob?.kill();
	statusJob?.kill();
	eventJob = listJob = statusJob = undefined;
	relistPending = false;
	again = false;
}

/** A nonempty explicit path opts the owner in to background observation. */
function configured(): boolean {
	return Boolean(process.env.PI_HERDR_CORE_BIN?.trim());
}

export function coreState(): CoreSnapshot | undefined {
	if (!configured()) {
		if (!stopped || current || idleTimer) stopCore();
		return;
	}
	// Reads renew the lease. With no owner polling for a minute, release children and resume lazily on the next GET.
	if (idleTimer !== undefined) clearTimeout(idleTimer);
	idleTimer = setTimeout(() => stopCore(), IDLE_STOP);
	idleTimer.unref?.();
	if (stopped) start();
	else if (!active && current?.phase === "unavailable" && Date.now() >= offlineUntil) {
		// A later GET may retry a stopped Core, without tightening the normal page poll cadence.
		active = true;
		generation++;
		check();
	}
	if (!current) return;
	// The server serializes this object. Return fresh records, never the mutable snapshot or a raw CLI value.
	return { ...current, terminals: current.terminals.map((row) => ({ ...row })) };
}

function start(): void {
	stopped = false;
	active = true;
	generation++;
	backoff = BACKOFF_MIN;
	offlineUntil = 0;
	publish("loading");
	check();
}

function fail(phase: Phase, retry: boolean): void {
	if (!active) return;
	clearChildren();
	if (retry) {
		// Once a complete snapshot existed, keep showing it as stale while reconnecting. Never surface raw errors.
		const rows = current && current.phase !== "loading" && current.phase !== "unavailable" ? current : EMPTY;
		publish(phase, rows.terminals, rows.truncated);
		retryTimer = wait(backoff, check);
		backoff = Math.min(BACKOFF_MAX, backoff * 2);
	} else {
		publish(phase);
		// No Core now: wait for a later owner GET instead of polling or requesting another command.
		active = false;
		generation++;
		clearChildren();
		if (phase === "unavailable") offlineUntil = Date.now() + OFFLINE_RETRY;
	}
}

// hc 0.1.23 can auto-start a Linux Core even for server status. Check the selected
// socket before *each* spawn, including reconnects. The CLI can still race a shutdown.
function coreSocketPresent(): boolean {
	const explicit = process.env.HC_SOCKET;
	const runtime = process.env.XDG_RUNTIME_DIR;
	const session = process.env.HC_SESSION || "default";
	const path =
		explicit ||
		(process.platform === "linux" && runtime && !process.env.HC_RUNTIME
			? join(runtime, "herdr-core", `${session}.sock`)
			: undefined);
	if (!path) return true;
	try {
		return lstatSync(path).isSocket();
	} catch {
		return false;
	}
}

/** Run one bounded child. `done` is called only for this generation's live, non-timed-out child. */
function run(
	args: string[],
	limit: number,
	timeout: number | undefined,
	done: (text: string | undefined, problem?: "timeout" | "oversize" | "failed") => void,
): Child | undefined {
	const binary = process.env.PI_HERDR_CORE_BIN?.trim();
	if (!active || !binary) return;
	if (!coreSocketPresent()) {
		fail("unavailable", false);
		return;
	}
	const id = generation;
	let child: ChildProcess;
	try {
		child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"], shell: false, windowsHide: true });
	} catch {
		// Callers close over a job variable that has not been assigned yet. Never invoke them synchronously.
		queueMicrotask(() => done(undefined, "failed"));
		return;
	}
	// stderr can hold private diagnostics. Drain it without retaining or publishing a byte.
	child.stderr?.on("data", () => {});
	const chunks: Buffer[] = [];
	let size = 0;
	let finished = false;
	const kill = () => {
		finished = true;
		child.stdout?.removeAllListeners("data");
		stopChild({ process: child, kill });
	};
	const timeoutTimer = timeout === undefined ? undefined : setTimeout(() => settle(undefined, "timeout"), timeout);
	timeoutTimer?.unref?.();
	function settle(text: string | undefined, problem?: "timeout" | "oversize" | "failed") {
		if (finished) return;
		finished = true;
		if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
		chunks.length = 0;
		if (problem) stopChild({ process: child, kill });
		if (active && !stopped && id === generation) done(text, problem);
	}
	child.once("error", () => settle(undefined, "failed"));
	child.once("close", (code) =>
		settle(code === 0 ? Buffer.concat(chunks).toString("utf8") : undefined, code === 0 ? undefined : "failed"),
	);
	child.stdout?.on("data", (chunk: Buffer | string) => {
		if (finished) return;
		const data = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
		if (Number.isFinite(limit)) {
			size += data.length;
			if (size > limit) {
				settle(undefined, "oversize");
				return;
			}
			chunks.push(data);
		}
		// Streaming calls never retain chunks; their own listener inspects framing with a bounded line buffer.
	});
	return { process: child, kill };
}

function reconnectEvents(id: number): void {
	if (!active || stopped || id !== generation || !eventJob) return;
	// Cancel any in-flight relist too. It must not overwrite a disconnected state.
	fail("retrying", true);
}

function scheduleEvents(id: number): void {
	disableTimer(staleTimer);
	if (!active || stopped || id !== generation) return;
	eventJob?.kill();
	eventJob = run(["events", "--json"], Number.POSITIVE_INFINITY, undefined, () => {});
	if (!eventJob) return;
	// Parse framing only. Payloads are discarded; hints trigger a coalesced list, never a snapshot of the event.
	let pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);
	const proc = eventJob.process;
	staleTimer = wait(STALE_EVENTS, () => reconnectEvents(id));
	proc.stdout?.on("data", (chunk: Buffer | string) => {
		if (!active || stopped || id !== generation || eventJob?.process !== proc) return;
		let hint = false;
		const data = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
		pending = pending.length ? Buffer.concat([pending, data]) : data;
		let end = pending.indexOf(0x0a);
		while (end >= 0) {
			const line = pending.subarray(0, end);
			pending = pending.subarray(end + 1);
			if (line.length > MAX_LINE_BYTES) {
				reconnectEvents(id);
				return;
			}
			try {
				const message: unknown = JSON.parse(line.toString("utf8"));
				if (message !== null && typeof message === "object") {
					const kind = message as {
						type?: unknown;
						method?: unknown;
						event?: unknown;
						params?: { type?: unknown };
					};
					const heartbeat =
						kind.type === "heartbeat" ||
						kind.method === "heartbeat" ||
						kind.event === "heartbeat" ||
						(kind.method === "event" && kind.params?.type === "heartbeat");
					if (!heartbeat) hint = true;
					backoff = BACKOFF_MIN;
					// Any well-formed notification renews the watchdog. Reconnecting first checks Core status.
					disableTimer(staleTimer);
					staleTimer = wait(STALE_EVENTS, () => reconnectEvents(id));
				}
			} catch {
				// Ignore malformed notifications; a fresh list on reconnect is the authority.
			}
			end = pending.indexOf(0x0a);
		}
		if (pending.length > MAX_LINE_BYTES) {
			reconnectEvents(id);
			return;
		}
		if (hint && !again) {
			again = true;
			disableTimer(eventTimer);
			eventTimer = wait(200, () => {
				again = false;
				if (listJob) relistPending = true;
				else list();
			});
		}
	});
	proc.once("close", () => {
		if (!active || stopped || id !== generation || eventJob?.process !== proc) return;
		reconnectEvents(id);
	});
}

function list(): void {
	if (!active || stopped || listJob) return;
	disableTimer(listTimer);
	const id = generation;
	const job = run(["ls", "--json"], MAX_LIST_BYTES, SHORT_TIMEOUT, (text, problem) => {
		if (listJob === job) listJob = undefined;
		if (!active || stopped || id !== generation) return;
		if (text !== undefined) {
			try {
				const parsed = coreList(JSON.parse(text));
				if (!parsed) return fail("invalid", true);
				publish("ready", parsed.terminals, parsed.truncated);
				if (!eventJob) scheduleEvents(id);
				if (!active || id !== generation) return;
				listTimer = wait(relistPending ? 200 : RELIST, list);
				relistPending = false;
				return;
			} catch {
				return fail("invalid", true);
			}
		}
		fail(problem === "oversize" ? "oversize" : problem === "timeout" ? "timeout" : "retrying", true);
	});
	if (job) listJob = job;
}

function check(): void {
	if (!active || stopped || statusJob) return;
	disableTimer(retryTimer);
	const id = generation;
	const job = run(["server", "status", "--json"], MAX_LINE_BYTES, SHORT_TIMEOUT, (text, problem) => {
		if (statusJob === job) statusJob = undefined;
		if (!active || stopped || id !== generation) return;
		if (text === undefined) {
			if (problem === "timeout") return fail("timeout", true);
			// `server status` only reports a running core with exit 0. Any other exit means it is not available.
			return fail("unavailable", false);
		}
		try {
			const status: unknown = JSON.parse(text);
			const running =
				status !== null &&
				typeof status === "object" &&
				typeof (status as { pid?: unknown }).pid === "number" &&
				typeof (status as { version?: unknown }).version === "string" &&
				(status as { core?: { id?: unknown } }).core?.id !== undefined;
			if (!running) return fail("unavailable", false);
			list();
		} catch {
			fail("invalid", true);
		}
	});
	if (job) statusJob = job;
}

/** Called when the server facet closes. Kills only this module's children and timers. Safe to call repeatedly. */
export function stopCore(): void {
	active = false;
	stopped = true;
	generation++;
	disableTimer(idleTimer);
	disableTimer(retryTimer);
	idleTimer = retryTimer = undefined;
	clearChildren();
	backoff = BACKOFF_MIN;
	current = undefined;
}
