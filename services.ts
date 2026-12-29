// Owner-managed resident dev services in a Pi session's Herdr shells.
//
// A service is an explicit record (not a normal shell command): a small Node supervisor starts detached from the Herdr
// pane's shell, in its own session/process group, with the service's stdout/stderr appended to a private log. The
// supervisor writes the exit status when the service exits. Ports are never guessed from output: on Linux they are read
// from /proc as listening sockets held by processes of this service's verified process group (same uid, marker env and
// process-group/session id), and the process identity (supervisor pid, /proc starttime, marker) is checked again before
// any signal is sent. Records live in a private per-Pi-session directory, so they survive Herdr pane replacement and
// log/stop still work when the pane is gone.

import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, readlink, rename, rm, stat, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { paneForeground } from "./foreground.ts";
import { herdrPrefix } from "./herdr-cli.ts";
import type { ServiceForward, ServiceReadiness, ServiceState, ServiceView } from "./service-types.ts";
import { stripAnsi } from "./shell.ts";

export const SERVICE_ID = /^svc-[a-f0-9]{16}$/;
export const START_GRACE_MS = 15_000;
export const STOP_GRACE_MS = 4000;
export const SERVICE_LIMIT = 32;
export const SERVICE_LOG_LIMIT = 64_000;
const LAUNCH_TIMEOUT_MS = 12_000;
const DEFAULT_HEALTH_PATH = "/";
const SERVICE_MARKER = "PI_HERDR_SERVICE_ID";
const SESSION_MARKER = "PI_HERDR_SERVICE_SESSION";

/** A service's private stored record. Updated only inside the session's service lock. */
export type ServiceRecord = {
	readonly id: string;
	readonly name: string;
	readonly shell: string;
	readonly session: string;
	readonly pane: string;
	readonly terminal: string;
	readonly cwd: string;
	readonly command: string;
	readonly declaredPort?: number;
	readonly healthPath: string;
	readonly createdAt: number;
	attempt: number;
	startedAt?: number;
	readyAt?: number;
	stoppedAt?: number;
	launchError?: string;
	forward?: ServiceForward;
};

/** A validated new service definition (no shell/session identity yet). */
export type NewService = {
	readonly name: string;
	readonly command: string;
	readonly port?: number;
	readonly healthPath: string;
};

/** The shell identity a new service is recorded under. */
export type ServiceIdentity = {
	readonly session: string;
	readonly shell: string;
	readonly pane: string;
	readonly terminal: string;
	readonly cwd: string;
};

/** Runs one command in the shell (production: the Herdr shell runner; tests: a real local bash). */
export type LaunchRunner = (
	command: string,
	timeoutMs: number,
) => Promise<{ exitCode: number | null; timedOut?: boolean; interrupted?: boolean; exited?: boolean; output: string }>;

type Started = { supervisorPid: number; supervisorStart: string; childPid?: number | null; startedAt: number };
type ExitStatus = { code: number | null; signal: string | null; at: number; error?: string };

const validText = (value: unknown, min: number, max: number): value is string =>
	typeof value === "string" && value.length >= min && value.length <= max && !value.includes("\0");

/** A name people read: trimmed, 1..48 characters, no control characters. */
export function validServiceName(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const name = value.trim();
	if (name.length < 1 || name.length > 48) return undefined;
	for (let i = 0; i < name.length; i += 1) {
		const code = name.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) return undefined;
	}
	return name;
}

/** A health check path: "/" or another absolute path (no whitespace/control); "" means TCP-only readiness. */
export function validHealthPath(value: unknown): string | undefined {
	if (value === undefined) return DEFAULT_HEALTH_PATH;
	if (typeof value !== "string" || value.length > 256) return undefined;
	if (value === "") return "";
	if (!value.startsWith("/") || /\s/.test(value)) return undefined;
	for (let i = 0; i < value.length; i += 1) {
		const code = value.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) return undefined;
	}
	return value;
}

/** The body of a new service start. Returns the normalized value or undefined when malformed. */
export function validNewService(body: Record<string, unknown>): NewService | undefined {
	const name = validServiceName(body.name);
	const command = body.command;
	const healthPath = validHealthPath(body.healthPath);
	if (name === undefined || healthPath === undefined) return undefined;
	if (!validText(command, 1, 32 * 1024)) return undefined;
	let port: number | undefined;
	if (body.port !== undefined && body.port !== null && body.port !== "") {
		const raw = typeof body.port === "string" ? Number(body.port) : body.port;
		if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1 || raw > 65535) return undefined;
		port = raw;
	}
	return { name, command, ...(port === undefined ? {} : { port }), healthPath };
}

function quote(value: string): string {
	if (/[\r\n]/.test(value)) throw new Error("Unsupported service path");
	return `'${value.replaceAll("'", "'\\''")}'`;
}

function pidNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 1;
}

async function readJson<T>(path: string): Promise<T | undefined> {
	try {
		const raw = await readFile(path, "utf8");
		const parsed = JSON.parse(raw);
		return parsed !== null && typeof parsed === "object" ? (parsed as T) : undefined;
	} catch {
		return undefined;
	}
}

async function writeJsonAtomic(dir: string, name: string, value: unknown): Promise<void> {
	const target = join(dir, name);
	const tmp = join(dir, `.${name}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
	await writeFile(tmp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
	await rename(tmp, target);
}

function checkPrivate(info: { isDirectory(): boolean; isSymbolicLink(): boolean; uid: number; mode: number }) {
	if (info.isSymbolicLink() || !info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
		throw new Error("Herdr services require a private directory");
}

/** The session's private services directory (never created by path lookup alone). */
export function servicesPath(session: string): string {
	const key = createHash("sha256")
		.update(JSON.stringify([herdrPrefix(), "services", session]))
		.digest("hex");
	return join(tmpdir(), `pi-herdr-svc-${key}`);
}

/** Ensures the session's private services directory (0700, owned by us, not a symlink). */
export async function servicesDirectory(session: string): Promise<string> {
	const path = servicesPath(session);
	try {
		await mkdir(path, { mode: 0o700 });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
	return checkedServicesDirectory(session);
}

/** The private services directory only if it exists already; undefined otherwise. */
export async function existingServicesDirectory(session: string): Promise<string | undefined> {
	const path = servicesPath(session);
	const info = await lstat(path).catch((error) => {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	});
	if (info === undefined) return undefined;
	checkPrivate(info);
	return path;
}

async function checkedServicesDirectory(session: string): Promise<string> {
	const path = servicesPath(session);
	const info = await lstat(path);
	checkPrivate(info);
	return path;
}

function serviceDir(root: string, id: string): string {
	if (!SERVICE_ID.test(id)) throw new Error("Invalid Herdr service ID");
	return join(root, id);
}

/** Reads all valid service records in a session's services directory. */
export async function readServiceRecords(root: string): Promise<ServiceRecord[]> {
	const entries = await readdir(root, { withFileTypes: true }).catch((error) => {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	});
	const records: ServiceRecord[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory() || !SERVICE_ID.test(entry.name)) continue;
		const record = await readJson<ServiceRecord>(join(root, entry.name, "record.json"));
		if (record && record.id === entry.name && validText(record.name, 1, 48) && validText(record.session, 1, 128))
			records.push(record);
	}
	return records.sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name));
}

/** Reads a service record by id; throws when it is not there. */
export async function readServiceRecord(root: string, id: string): Promise<ServiceRecord> {
	const dir = serviceDir(root, id);
	const record = await readJson<ServiceRecord>(join(dir, "record.json"));
	if (!record || record.id !== id) throw new Error("No such service");
	return record;
}

/** Writes a service record atomically inside its private directory. */
export async function writeServiceRecord(root: string, record: ServiceRecord): Promise<void> {
	const dir = serviceDir(root, record.id);
	await mkdir(dir, { mode: 0o700 }).catch((error) => {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	});
	const info = await lstat(dir);
	checkPrivate(info);
	await writeJsonAtomic(dir, "record.json", record);
}

/** Marks the first observed ready time once; a later crash is then an exit, not a failed start. */
export async function markServiceReady(root: string, id: string, at = Date.now()): Promise<void> {
	const record = await readServiceRecord(root, id).catch(() => undefined);
	if (!record || record.readyAt !== undefined) return;
	record.readyAt = at;
	await writeServiceRecord(root, record);
}

/** Creates a record after enforcing the session limit, unique names, port conflicts and an unused listening port. */
export async function createServiceRecord(
	root: string,
	identity: ServiceIdentity,
	input: NewService,
): Promise<ServiceRecord> {
	const records = await readServiceRecords(root);
	if (records.length >= SERVICE_LIMIT) throw new Error(`This Pi session already has ${SERVICE_LIMIT} services`);
	if (records.some((record) => record.name.toLowerCase() === input.name.toLowerCase()))
		throw new Error(`A service named "${input.name}" already exists in this Pi session`);
	if (input.port !== undefined) {
		for (const record of records) {
			if (record.declaredPort !== input.port) continue;
			const view = await inspectService(root, record);
			if (view.state === "starting" || view.state === "running" || view.state === "unhealthy")
				throw new Error(`Port ${input.port} is declared by running service "${record.name}"`);
		}
		const listening = await systemListeningPorts();
		if (listening.has(input.port))
			throw new Error(`Port ${input.port} is already listening on this machine; stop the other process first`);
	}
	const record: ServiceRecord = {
		id: `svc-${randomBytes(8).toString("hex")}`,
		name: input.name,
		shell: identity.shell,
		session: identity.session,
		pane: identity.pane,
		terminal: identity.terminal,
		cwd: identity.cwd,
		command: input.command,
		...(input.port === undefined ? {} : { declaredPort: input.port }),
		healthPath: input.healthPath,
		createdAt: Date.now(),
		attempt: 0,
	};
	await writeServiceRecord(root, record);
	return record;
}

/** Marks a running service stopped by the owner (the supervisor's own exit record may be absent after SIGKILL). */
export async function markServiceStopped(root: string, id: string): Promise<ServiceRecord> {
	const record = await readServiceRecord(root, id);
	record.stoppedAt = Date.now();
	record.launchError = undefined;
	await writeServiceRecord(root, record);
	return record;
}

/** Clears a stored Pi Ports preview (after the official close succeeded). */
export async function clearServiceForward(root: string, id: string): Promise<ServiceRecord> {
	const record = await readServiceRecord(root, id);
	delete record.forward;
	await writeServiceRecord(root, record);
	return record;
}

/** Stores a Pi Ports preview on the record. */
export async function setServiceForward(root: string, id: string, forward: ServiceForward): Promise<ServiceRecord> {
	const record = await readServiceRecord(root, id);
	record.forward = forward;
	await writeServiceRecord(root, record);
	return record;
}

// --- process identity and ports (Linux /proc) ---------------------------------------------------------------

type ProcStat = { state: string; pgrp: number; sid: number; starttime: string };
const deadState = (state: string): boolean => state === "Z" || state === "X" || state === "x";

/** Parses /proc/<pid>/stat robustly around a comm that may contain spaces or parentheses. */
function parseStat(raw: string): ProcStat | undefined {
	const end = raw.lastIndexOf(")");
	if (end < 0) return undefined;
	const rest = raw
		.slice(end + 2)
		.trim()
		.split(/\s+/);
	// Field 3 (state) is index 0 here: pgrp is field 5 (index 2), session field 6 (index 3), starttime field 22 (19).
	const state = rest[0] ?? "";
	const pgrp = Number(rest[2]);
	const sid = Number(rest[3]);
	const starttime = rest[19];
	if (!state || !Number.isSafeInteger(pgrp) || !Number.isSafeInteger(sid) || !starttime) return undefined;
	return { state, pgrp, sid, starttime };
}

async function procStat(pid: number): Promise<ProcStat | undefined> {
	const raw = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => undefined);
	return raw === undefined ? undefined : parseStat(raw);
}

async function procMarker(pid: number): Promise<{ uid: number; env: ReadonlyMap<string, string> } | undefined> {
	const info = await lstat(`/proc/${pid}`).catch(() => undefined);
	if (!info) return undefined;
	const raw = await readFile(`/proc/${pid}/environ`, "utf8").catch(() => undefined);
	if (raw === undefined) return undefined;
	const env = new Map<string, string>();
	for (const entry of raw.split("\0")) {
		const at = entry.indexOf("=");
		if (at > 0) env.set(entry.slice(0, at), entry.slice(at + 1));
	}
	return { uid: info.uid, env };
}

/** Pids of this service's verified process group (same uid, service/session marker, session and process group). */
async function groupMembers(record: ServiceRecord, pgid: number): Promise<number[]> {
	if (process.platform !== "linux" || !pidNumber(pgid)) return [];
	const entries = await readdir("/proc").catch(() => []);
	const members: number[] = [];
	const uid = process.getuid?.();
	for (const entry of entries) {
		if (!/^[1-9]\d*$/.test(entry)) continue;
		const pid = Number(entry);
		const stat = await procStat(pid);
		if (!stat || deadState(stat.state) || stat.pgrp !== pgid || stat.sid !== pgid) continue;
		const marker = await procMarker(pid);
		if (!marker || marker.uid !== uid) continue;
		if (marker.env.get(SERVICE_MARKER) !== record.id) continue;
		if (marker.env.get(SESSION_MARKER) !== record.session) continue;
		members.push(pid);
	}
	return members.sort((a, b) => a - b);
}

type SupervisorCheck =
	| { kind: "verified"; members: number[]; supervisorPid: number; childAlive: boolean }
	| { kind: "missing"; members: number[]; supervisorPid?: number }
	| { kind: "mismatch"; reason: string; supervisorPid?: number };

async function verifyService(
	record: ServiceRecord,
	started: Started | undefined,
	status: ExitStatus | undefined,
): Promise<SupervisorCheck> {
	if (!started || !pidNumber(started.supervisorPid))
		return { kind: "missing", members: started && pidNumber(started.supervisorPid) ? [] : [] };
	const pgid = started.supervisorPid;
	if (process.platform !== "linux") {
		return { kind: "verified", members: [], supervisorPid: pgid, childAlive: false };
	}
	const stat = await procStat(pgid);
	const missing = async () => ({
		kind: "missing" as const,
		members: await groupMembers(record, pgid),
		supervisorPid: pgid,
	});
	if (!stat || deadState(stat.state)) return missing();
	const marker = await procMarker(pgid);
	const uid = process.getuid?.();
	if (!marker) {
		// The process may have exited between reading stat and environ; that is missing, not a foreign owner.
		const again = await procStat(pgid);
		if (!again || deadState(again.state)) return missing();
		return { kind: "mismatch", reason: "process identity unreadable", supervisorPid: pgid };
	}
	if (marker.uid !== uid) return { kind: "mismatch", reason: "process owner changed", supervisorPid: pgid };
	if (marker.env.get(SERVICE_MARKER) !== record.id || marker.env.get(SESSION_MARKER) !== record.session) {
		// A zombie or exiting supervisor loses its environment before being reaped: that is ended, not foreign.
		const again = await procStat(pgid);
		if (!again || deadState(again.state)) return missing();
		return { kind: "mismatch", reason: "process is not this service", supervisorPid: pgid };
	}
	if (String(stat.starttime) !== String(started.supervisorStart) || stat.pgrp !== pgid || stat.sid !== pgid)
		return { kind: "mismatch", reason: "process identity no longer matches", supervisorPid: pgid };
	const members = await groupMembers(record, pgid);
	const childAlive =
		typeof started.childPid === "number" && started.childPid > 1
			? members.includes(started.childPid)
			: members.includes(pgid);
	// An exit status file is written atomically before the supervisor exits: its presence means the service ended.
	return { kind: "verified", members, supervisorPid: pgid, childAlive: childAlive && status === undefined };
}

/** Parses /proc/net/tcp and tcp6 listening sockets into socket-inode -> port. */
async function listeningInodes(): Promise<Map<string, number>> {
	const ports = new Map<string, number>();
	for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
		const raw = await readFile(file, "utf8").catch(() => "");
		for (const line of raw.split("\n").slice(1)) {
			const fields = line.trim().split(/\s+/);
			if (fields.length < 10 || fields[3] !== "0A") continue;
			const at = fields[1].lastIndexOf(":");
			if (at < 0) continue;
			const port = Number.parseInt(fields[1].slice(at + 1), 16);
			const inode = fields[9];
			if (Number.isSafeInteger(port) && port > 0 && inode && inode !== "0") ports.set(inode, port);
		}
	}
	return ports;
}

/** Every listening TCP port on this machine (used only to refuse an obvious port conflict before starting). */
export async function systemListeningPorts(): Promise<Set<number>> {
	if (process.platform !== "linux") return new Set();
	return new Set((await listeningInodes()).values());
}

/** Listening ports whose sockets are held by one of the given (already identity-verified) processes. */
async function verifiedListeningPorts(pids: readonly number[]): Promise<number[]> {
	if (process.platform !== "linux" || pids.length === 0) return [];
	const sockets = await listeningInodes();
	if (sockets.size === 0) return [];
	const ports = new Set<number>();
	for (const pid of pids) {
		const fds = await readdir(`/proc/${pid}/fd`).catch(() => []);
		for (const fd of fds) {
			const link = await readlink(`/proc/${pid}/fd/${fd}`).catch(() => "");
			const match = /^socket:\[(\d+)\]$/.exec(link);
			if (!match) continue;
			const port = sockets.get(match[1]);
			if (port !== undefined) ports.add(port);
		}
	}
	return [...ports].sort((a, b) => a - b);
}

// --- application readiness probe ---------------------------------------------------------------------------

export type HealthProbe = { ok: boolean; status?: number; error?: string };

function httpProbe(host: string, port: number, path: string): Promise<HealthProbe> {
	return new Promise((resolve) => {
		const req = httpRequest(
			{
				host,
				port,
				path,
				method: "GET",
				timeout: 1000,
				headers: { connection: "close", "user-agent": "pi-roam-herdr-service" },
			},
			(res) => {
				const status = res.statusCode ?? 0;
				res.resume();
				resolve({ ok: status >= 200 && status < 500, status });
			},
		);
		req.on("timeout", () => req.destroy(new Error("probe timed out")));
		req.on("error", (error) => resolve({ ok: false, error: error.message }));
		req.end();
	});
}

function tcpProbe(host: string, port: number): Promise<HealthProbe> {
	return new Promise((resolve) => {
		const socket = connect({ host, port });
		const done = (result: HealthProbe) => {
			socket.destroy();
			resolve(result);
		};
		socket.setTimeout(1000, () => done({ ok: false, error: "probe timed out" }));
		socket.once("connect", () => done({ ok: true }));
		socket.once("error", (error) => done({ ok: false, error: error.message }));
	});
}

/**
 * Checks one verified service port on loopback. An empty health path is TCP readiness; otherwise an HTTP GET is
 * healthy for status 200..499 (the app answered), unhealthy for 5xx or no answer. IPv4 then IPv6 loopback.
 */
export async function probeService(port: number, healthPath: string): Promise<HealthProbe> {
	let last: HealthProbe = { ok: false, error: "unreachable" };
	for (const host of ["127.0.0.1", "::1"]) {
		const result = healthPath === "" ? await tcpProbe(host, port) : await httpProbe(host, port, healthPath);
		if (result.ok || result.status !== undefined) return result;
		last = result;
	}
	return last;
}

// --- inspection --------------------------------------------------------------------------------------------

/** Turns a stored record and live evidence into the owner-visible row. */
export async function inspectService(
	root: string,
	record: ServiceRecord,
	options: { now?: number; attached?: boolean } = {},
): Promise<ServiceView> {
	const now = options.now ?? Date.now();
	const dir = serviceDir(root, record.id);
	const [started, initialStatus] = await Promise.all([
		readJson<Started>(join(dir, "started.json")),
		readJson<ExitStatus>(join(dir, "status.json")),
	]);
	let status = initialStatus;
	let check = await verifyService(record, started, status);
	// A supervisor writes status.json atomically just before exiting; re-read once if it went away meanwhile.
	if (!(check.kind === "verified" && check.childAlive) && status === undefined) {
		status = await readJson<ExitStatus>(join(dir, "status.json"));
		if (status !== undefined) check = await verifyService(record, started, status);
	}
	// A verified supervisor without an exit record is still supervising: it writes status.json atomically just before
	// exiting, so a child that just exited must not briefly look like an unidentified dead service.
	const alive = check.kind === "verified" && status === undefined;
	let verifiedPorts: number[] = [];
	let portVerification: ServiceView["portVerification"] = process.platform === "linux" ? "verified" : "unavailable";
	let verificationNote: string | undefined;
	let probePort: number | undefined;
	let health: ServiceView["health"] = null;
	let state: ServiceState;
	let readiness: ServiceReadiness = "unknown";
	let reason: string | undefined;
	let exit: ServiceView["exit"] = null;
	let readyAt = record.readyAt;

	if (alive) {
		if (process.platform !== "linux") {
			verificationNote = "Port ownership verification requires Linux /proc.";
		} else {
			verifiedPorts = await verifiedListeningPorts(check.kind === "verified" ? check.members : []);
			if (verifiedPorts.length === 0) portVerification = "verified";
		}
		if (record.declaredPort !== undefined && verifiedPorts.includes(record.declaredPort))
			probePort = record.declaredPort;
		else if (verifiedPorts.length > 0) probePort = verifiedPorts[0];
		let ready = false;
		if (probePort !== undefined) {
			health = await probeService(probePort, record.healthPath);
			ready = health.ok;
		}
		const elapsed = now - (record.startedAt ?? started?.startedAt ?? record.createdAt);
		if (ready) {
			state = "running";
			readiness = "ready";
			readyAt ??= now;
		} else if (elapsed < START_GRACE_MS) {
			state = "starting";
			readiness = "pending";
		} else if (probePort !== undefined) {
			state = "unhealthy";
			readiness = "unhealthy";
			reason = health?.error;
		} else {
			state = "unhealthy";
			readiness = "unknown";
			reason = "No verified listening port was found for this service.";
		}
	} else {
		verifiedPorts = [];
		const stopped = record.stoppedAt !== undefined && record.stoppedAt >= (record.startedAt ?? record.createdAt);
		if (status) exit = { code: status.code, signal: status.signal, at: status.at };
		if (check.kind === "mismatch") {
			state = "unknown";
			reason = `Cannot verify the service process: ${check.reason}.`;
		} else if (record.launchError && !started) {
			state = "start_failed";
			reason = record.launchError;
		} else if (stopped) {
			state = "stopped";
		} else if (status) {
			if (status.error) {
				state = "start_failed";
				reason = status.error;
			} else if (record.readyAt !== undefined) state = "exited";
			else if (status.code === 0 && !status.signal) state = "exited";
			else state = "start_failed";
		} else if (!started) {
			state = "start_failed";
			reason = record.launchError ?? "The service start was not confirmed.";
		} else if (record.readyAt !== undefined) {
			state = "exited";
			reason = "The service ended without an exit record.";
		} else {
			state = "start_failed";
			reason = "The service ended without an exit record.";
		}
	}

	return {
		id: record.id,
		name: record.name,
		shell: record.shell,
		session: record.session,
		pane: record.pane,
		terminal: record.terminal,
		cwd: record.cwd,
		command: record.command,
		...(record.declaredPort === undefined ? {} : { declaredPort: record.declaredPort }),
		healthPath: record.healthPath,
		createdAt: record.createdAt,
		...(record.startedAt === undefined ? {} : { startedAt: record.startedAt }),
		...(readyAt === undefined ? {} : { readyAt }),
		...(record.stoppedAt === undefined ? {} : { stoppedAt: record.stoppedAt }),
		attempt: record.attempt,
		state,
		readiness,
		...(reason ? { reason } : {}),
		exit,
		verifiedPorts,
		portVerification,
		...(verificationNote ? { verificationNote } : {}),
		...(probePort === undefined ? {} : { probePort }),
		health,
		detached: options.attached === false,
		...(record.forward ? { forward: record.forward } : {}),
	};
}

// --- helper script (launcher + supervisor) -----------------------------------------------------------------

const HELPER_SOURCE = [
	'import { spawn } from "node:child_process";',
	'import { appendFileSync, closeSync, existsSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";',
	'import { join } from "node:path";',
	"const mode = process.argv[2];",
	"const dir = process.argv[3];",
	'const spec = JSON.parse(readFileSync(join(dir, "spec.json"), "utf8"));',
	"function atomic(name, value) {",
	'  const tmp = join(dir, "." + name + "." + process.pid + ".tmp");',
	'  writeFileSync(tmp, JSON.stringify(value) + "\\n", { mode: 0o600 });',
	"  renameSync(tmp, join(dir, name));",
	"}",
	"function procStart(pid) {",
	"  try {",
	'    const raw = readFileSync("/proc/" + pid + "/stat", "utf8");',
	'    const rest = raw.slice(raw.lastIndexOf(")") + 2).trim().split(/\\s+/);',
	'    return rest[19] || "";',
	'  } catch { return ""; }',
	"}",
	'if (mode === "launch") {',
	"  const marker = { ...process.env, PI_HERDR_SERVICE_ID: spec.id, PI_HERDR_SERVICE_SESSION: spec.session };",
	"  let supervisor;",
	"  try {",
	'    supervisor = spawn(process.execPath, [process.argv[1], "supervise", dir], {',
	'      detached: true, stdio: "ignore", cwd: spec.cwd, env: marker,',
	"    });",
	"    supervisor.unref();",
	"  } catch (error) {",
	'    console.error("cannot start supervisor: " + (error && error.message ? error.message : String(error)));',
	"    process.exit(1);",
	"  }",
	"  const until = Date.now() + 8000;",
	"  while (Date.now() < until) {",
	'    if (existsSync(join(dir, "started.json"))) {',
	"      try {",
	'        const started = JSON.parse(readFileSync(join(dir, "started.json"), "utf8"));',
	"        if (Number.isSafeInteger(started.supervisorPid) && started.supervisorPid > 1) process.exit(0);",
	"      } catch {}",
	"    }",
	'    if (existsSync(join(dir, "status.json"))) {',
	"      try {",
	'        const status = JSON.parse(readFileSync(join(dir, "status.json"), "utf8"));',
	'        console.error("service exited during startup (" + (status.code ?? status.signal ?? status.error ?? "unknown") + ")");',
	'      } catch { console.error("service exited during startup"); }',
	"      process.exit(1);",
	"    }",
	"    await new Promise((done) => setTimeout(done, 40));",
	"  }",
	'  console.error("service supervisor did not confirm startup in time");',
	"  process.exit(1);",
	"}",
	'if (mode === "supervise") {',
	"  // SIGTERM reaches the whole group; stay alive until the service exits so its exit is recorded.",
	"  const hold = () => {};",
	'  process.on("SIGTERM", hold);',
	'  process.on("SIGINT", hold);',
	"  let logFd;",
	'  try { logFd = openSync(join(dir, "log"), "a", 0o600); }',
	"  catch (error) {",
	'    atomic("status.json", { code: null, signal: null, at: Date.now(), error: "cannot open log: " + error.message });',
	"    process.exit(1);",
	"  }",
	'  try { appendFileSync(logFd, "\\n--- service " + spec.name + " started " + new Date().toISOString() + " ---\\n"); } catch {}',
	"  let child;",
	"  try {",
	'    child = spawn("/bin/bash", ["-c", spec.command], {',
	'      cwd: spec.cwd, stdio: ["ignore", logFd, logFd],',
	"      env: { ...process.env, PI_HERDR_SERVICE: spec.id },",
	"    });",
	"  } catch (error) {",
	'    atomic("status.json", { code: null, signal: null, at: Date.now(), error: "cannot start: " + error.message });',
	"    process.exit(1);",
	"  }",
	"  let settled = false;",
	"  const finish = (code, signal, error) => {",
	"    if (settled) return;",
	"    settled = true;",
	"    try {",
	'      atomic("status.json", {',
	'        code: typeof code === "number" ? code : null,',
	'        signal: typeof signal === "string" ? signal : null,',
	"        at: Date.now(),",
	"        ...(error ? { error } : {}),",
	"      });",
	"    } catch {}",
	"    try { closeSync(logFd); } catch {}",
	"    process.exit(0);",
	"  };",
	'  child.on("error", (error) => finish(null, null, String(error && error.message ? error.message : error)));',
	'  child.on("exit", (code, signal) => finish(code, signal));',
	'  atomic("started.json", {',
	"    supervisorPid: process.pid,",
	"    supervisorStart: procStart(process.pid),",
	"    childPid: child.pid || null,",
	"    startedAt: Date.now(),",
	"  });",
	"  setInterval(hold, 1 << 30);",
	"}",
].join("\n");

async function ensureServiceFiles(root: string, record: ServiceRecord): Promise<string> {
	const dir = serviceDir(root, record.id);
	await mkdir(dir, { mode: 0o700 }).catch((error) => {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	});
	checkPrivate(await lstat(dir));
	const helper = join(dir, "helper.mjs");
	const existing = await readFile(helper, "utf8").catch(() => "");
	if (existing !== HELPER_SOURCE) {
		const tmp = join(dir, `helper.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
		await writeFile(tmp, HELPER_SOURCE, { mode: 0o600 });
		await rename(tmp, helper);
	}
	await writeJsonAtomic(dir, "spec.json", {
		id: record.id,
		name: record.name,
		session: record.session,
		command: record.command,
		cwd: record.cwd,
	});
	return dir;
}

/** True when the cwd is an absolute existing directory, usable for a service. */
export async function validServiceCwd(cwd: unknown): Promise<string | undefined> {
	if (typeof cwd !== "string" || !validText(cwd, 1, 4096) || !isAbsolute(cwd)) return undefined;
	const info = await stat(cwd).catch(() => undefined);
	return info?.isDirectory() ? cwd : undefined;
}

/**
 * Starts (or starts again) a record: clears the previous attempt's markers, writes the private helper and spec, runs
 * the launcher through `run` (inside the Herdr shell in production, or local bash in tests), then waits a bounded
 * time for a ready or ended state. Never treats a guessed output number as a listening port.
 */
export async function launchService(
	root: string,
	record: ServiceRecord,
	run: LaunchRunner,
	options: { waitMs?: number } = {},
): Promise<{ record: ServiceRecord; view: ServiceView }> {
	if (process.platform !== "linux")
		throw new Error("Managed dev services and verified ports require Linux /proc on this machine");
	const dir = serviceDir(root, record.id);
	await ensureServiceFiles(root, record);
	if (record.declaredPort !== undefined) {
		const listening = await systemListeningPorts();
		if (listening.has(record.declaredPort)) {
			throw new Error(
				`Port ${record.declaredPort} is already listening on this machine; stop the other process first`,
			);
		}
	}
	await rm(join(dir, "started.json"), { force: true });
	await rm(join(dir, "status.json"), { force: true });
	record.attempt += 1;
	record.startedAt = Date.now();
	delete record.readyAt;
	delete record.stoppedAt;
	delete record.launchError;
	await writeServiceRecord(root, record);
	const command = `${quote(process.execPath)} ${quote(join(dir, "helper.mjs"))} launch ${quote(dir)}`;
	const result = await run(command, LAUNCH_TIMEOUT_MS);
	if (result.exitCode !== 0 || result.timedOut) {
		record.launchError = result.timedOut
			? "Starting the service helper timed out in the shell."
			: result.output.trim().slice(-2000) || `Service launcher exited with code ${result.exitCode ?? "unknown"}.`;
		await writeServiceRecord(root, record);
		return { record, view: await inspectService(root, record) };
	}
	const started = await readJson<Started>(join(dir, "started.json"));
	if (started?.startedAt) record.startedAt = started.startedAt;
	await writeServiceRecord(root, record);
	let view = await inspectService(root, record);
	const deadline = Date.now() + (options.waitMs ?? 6000);
	while (Date.now() < deadline && view.state === "starting") {
		await delay(100);
		view = await inspectService(root, record);
	}
	if (view.state === "running" && record.readyAt === undefined) {
		record.readyAt = view.readyAt ?? Date.now();
		await writeServiceRecord(root, record);
		view = await inspectService(root, record);
	}
	return { record, view };
}

/**
 * Stops a service after re-verifying its process identity (marker, uid, starttime, own session/group). Refuses to
 * signal a pid that no longer matches; never kills by port or by command text. Escalates to SIGKILL only within the
 * verified group after the grace period.
 */
export async function stopService(root: string, record: ServiceRecord): Promise<ServiceView> {
	const dir = serviceDir(root, record.id);
	const [started, status] = await Promise.all([
		readJson<Started>(join(dir, "started.json")),
		readJson<ExitStatus>(join(dir, "status.json")),
	]);
	if (!started || !pidNumber(started.supervisorPid)) return inspectService(root, record);
	const check = await verifyService(record, started, status);
	if (check.kind === "mismatch")
		throw new Error(`Cannot verify the service process identity (${check.reason}); refusing to signal it`);
	if (check.kind === "verified" && check.childAlive) {
		// Verified supervisor and child in the service's own session/group: signal the group.
		const pgid = started.supervisorPid;
		try {
			process.kill(-pgid, "SIGTERM");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
		}
		let members = await groupMembers(record, pgid);
		const deadline = Date.now() + STOP_GRACE_MS;
		while (members.length > 0 && Date.now() < deadline) {
			await delay(80);
			members = await groupMembers(record, pgid);
		}
		if (members.length > 0) {
			// Re-scan found only marker-verified members of the same group; escalate once.
			try {
				process.kill(-pgid, "SIGKILL");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
			}
			const killDeadline = Date.now() + 1000;
			while (members.length > 0 && Date.now() < killDeadline) {
				await delay(60);
				members = await groupMembers(record, pgid);
			}
		}
		if (members.length > 0) throw new Error("The service process group did not stop");
	} else if (check.kind === "missing" && check.members.length > 0) {
		// Supervisor gone but verified group members remain (for example after a crash): clean only that verified group.
		const pgid = started.supervisorPid;
		try {
			process.kill(-pgid, "SIGTERM");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
		}
		await delay(300);
		const members = await groupMembers(record, pgid);
		if (members.length > 0) {
			try {
				process.kill(-pgid, "SIGKILL");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
			}
		}
	} else {
		// Already ended: keep an exit's status (exited/start_failed) rather than rewriting it as stopped.
		return inspectService(root, record);
	}
	const updated = await markServiceStopped(root, record.id);
	return inspectService(root, updated);
}

/** Stops a live attempt if any, then starts the same definition again. Refuses an unverifiable identity. */
export async function restartService(
	root: string,
	record: ServiceRecord,
	run: LaunchRunner,
	options: { waitMs?: number } = {},
): Promise<{ record: ServiceRecord; view: ServiceView }> {
	const before = await inspectService(root, record);
	if (before.state === "unknown") throw new Error(before.reason ?? "Cannot verify the running service process");
	if (before.state === "starting" || before.state === "running" || before.state === "unhealthy") {
		await stopService(root, record);
	} else {
		const dir = serviceDir(root, record.id);
		const started = await readJson<Started>(join(dir, "started.json"));
		if (started && pidNumber(started.supervisorPid)) {
			// Any left-over verified members are cleaned by stopService; mismatch refuses here.
			const check = await verifyService(record, started, await readJson<ExitStatus>(join(dir, "status.json")));
			if (check.kind === "mismatch")
				throw new Error(`Cannot verify the service process identity (${check.reason}); refusing to restart it`);
			if (check.kind === "missing" && check.members.length > 0) await stopService(root, record);
		}
	}
	const fresh = await readServiceRecord(root, record.id);
	return launchService(root, fresh, run, options);
}

/** Removes a stopped/ended record and its private files; refuses while process is alive or a preview is attached. */
export async function forgetService(root: string, record: ServiceRecord): Promise<void> {
	const view = await inspectService(root, record);
	if (view.state === "starting" || view.state === "running" || view.state === "unhealthy")
		throw new Error("Stop the service before removing it");
	if (view.state === "unknown")
		throw new Error(view.reason ?? "Cannot verify the service process; refusing to remove it");
	if (record.forward) throw new Error("Close its Pi Ports preview before removing the service");
	await rm(serviceDir(root, record.id), { recursive: true, force: true });
}

/** The tail of a service's log, ANSI-free, bounded to SERVICE_LOG_LIMIT UTF-16 units. */
export async function readServiceLog(root: string, record: ServiceRecord): Promise<{ log: string; skipped: number }> {
	const raw = await readFile(join(serviceDir(root, record.id), "log"), "utf8").catch((error) => {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
		throw error;
	});
	const plain = stripAnsi(raw).replace(/\r\n/g, "\n");
	if (plain.length <= SERVICE_LOG_LIMIT) return { log: plain, skipped: 0 };
	return { log: plain.slice(plain.length - SERVICE_LOG_LIMIT), skipped: plain.length - SERVICE_LOG_LIMIT };
}

// --- shell/route helpers ------------------------------------------------------------------------------------

/** Refuses a shell write unless the pane is at its prompt (used before launching a service). */
export async function requireIdleShell(paneId: string): Promise<void> {
	const foreground = await paneForeground(paneId);
	if (foreground.busy)
		throw new Error(
			`The shell is busy running ${foreground.names.join(", ") || "another program"}; wait for it or use another shell`,
		);
}

/** Names of services of this terminal shell whose supervised process is still alive (blocks pane close). */
export async function liveServicesOfTerminal(session: string, terminal: string): Promise<string[]> {
	const root = await existingServicesDirectory(session);
	if (root === undefined) return [];
	const records = await readServiceRecords(root);
	const live: string[] = [];
	for (const record of records) {
		if (record.session !== session || record.terminal !== terminal) continue;
		const view = await inspectService(root, record, { attached: true });
		if (view.state === "starting" || view.state === "running" || view.state === "unhealthy") live.push(record.name);
	}
	return live;
}
