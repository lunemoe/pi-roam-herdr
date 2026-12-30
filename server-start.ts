// Starts the local Herdr background server (`herdr server`, headless) only when it is confirmed not running.
// Never starts a remote server or Core, never opens a TUI, never replaces an existing server and never touches system
// startup. The owner setting and worker processes share one private config file under PI_HERDR_CONFIG_DIR.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, open, rename, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { errorText, herdrBinary, herdrPrefix, herdrProblem, runHerdr, sanitizeHerdrDiagnostic } from "./herdr-cli.ts";
import { remoteMapDirectory } from "./remote-map.ts";
import { LockTimeoutError, withHerdrServerStartLock } from "./shell-open-lock.ts";

export const AUTOSTART_FILE = "autostart.json";
const START_TIMEOUT_MS = 12_000;
const STATUS_TIMEOUT_MS = 5_000;
const POLL_MS = 150;
const MAX_STDERR = 8192;

/** The private local setting file: on by default, only the owner's settings page or route writes it. */
export function autoStartPath(env: NodeJS.ProcessEnv = process.env): string {
	return join(remoteMapDirectory(env), AUTOSTART_FILE);
}

/** Reads the automatic local start setting. A missing file means on; unreadable, unsafe or malformed means off. */
export async function readAutoStart(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(autoStartPath(env), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return code === "ENOENT";
	}
	try {
		const info = await handle.stat();
		if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) return false;
		const parsed: unknown = JSON.parse(await handle.readFile("utf8"));
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return false;
		const file = parsed as { version?: unknown; enabled?: unknown };
		return file.version === 1 && file.enabled === true;
	} catch {
		return false;
	} finally {
		await handle.close().catch(() => {});
	}
}

/** Atomically writes the owner's automatic local start setting in a private folder and file. */
export async function writeAutoStart(enabled: boolean, env: NodeJS.ProcessEnv = process.env): Promise<void> {
	const dir = remoteMapDirectory(env);
	await mkdir(dir, { mode: 0o700, recursive: true });
	const info = await lstat(dir);
	if (info.isSymbolicLink() || !info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
		throw new Error("the plugin config folder must be a private directory owned by this user");
	const path = join(dir, AUTOSTART_FILE);
	const staging = `${path}.${randomBytes(6).toString("hex")}.tmp`;
	let handle: Awaited<ReturnType<typeof open>> | undefined;
	try {
		handle = await open(staging, "wx", 0o600);
		await handle.writeFile(JSON.stringify({ version: 1, enabled }), "utf8");
		await handle.sync().catch(() => {});
		await handle.close();
		handle = undefined;
		await rename(staging, path);
	} catch (error) {
		await handle?.close().catch(() => {});
		await rm(staging, { force: true }).catch(() => {});
		throw error;
	}
}

const SAFE_ENV_KEYS = [
	"HOME",
	"USER",
	"LOGNAME",
	"SHELL",
	"PATH",
	"LANG",
	"LANGUAGE",
	"TZ",
	"TMPDIR",
	"TMP",
	"TEMP",
	"XDG_CONFIG_HOME",
	"XDG_DATA_HOME",
	"XDG_STATE_HOME",
	"XDG_CACHE_HOME",
	"XDG_RUNTIME_DIR",
	"XDG_CONFIG_DIRS",
	"XDG_DATA_DIRS",
	"HERDR_CONFIG_PATH",
	"TERM",
	"COLORTERM",
	"SSH_AUTH_SOCK",
	"SSH_AGENT_PID",
] as const;

/** A clean environment for the local Herdr server: the user's login and shell, never Pi secrets or Pi targets. */
export function herdrServerEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const key of SAFE_ENV_KEYS) {
		if (source[key] !== undefined) env[key] = source[key];
	}
	for (const [key, value] of Object.entries(source)) {
		if (value !== undefined && /^LC_[A-Z0-9_]+$/.test(key)) env[key] = value;
	}
	return env;
}

export type LocalServerStatus =
	| { readonly kind: "running" }
	| { readonly kind: "not_running" }
	| { readonly kind: "error"; readonly code: string; readonly diagnostic: string };

function statusError(error: unknown): LocalServerStatus {
	const raw = errorText(error);
	if (/\bENOENT\b/.test(raw))
		return { kind: "error", code: "cli_missing", diagnostic: "the Herdr command could not be found" };
	if (/\bEACCES\b/.test(raw))
		return { kind: "error", code: "permission", diagnostic: "the Herdr command is not executable" };
	const problem = herdrProblem(error);
	const code = problem?.kind === "offline" && /timed out/i.test(raw) ? "timeout" : (problem?.code ?? "status_failed");
	return {
		kind: "error",
		code,
		diagnostic: sanitizeHerdrDiagnostic(problem?.diagnostic ?? raw),
	};
}

/** Reads `herdr status --json` without starting anything; only an explicit boolean running state is accepted. */
export async function localServerStatus(
	env: NodeJS.ProcessEnv = process.env,
	timeoutMs = STATUS_TIMEOUT_MS,
): Promise<LocalServerStatus> {
	try {
		const run = await runHerdr(["status", "--json"], { env, timeoutMs });
		let parsed: unknown;
		try {
			parsed = JSON.parse(run.stdout.trim());
		} catch {
			return { kind: "error", code: "status_invalid", diagnostic: "herdr status --json did not answer JSON" };
		}
		const server =
			parsed !== null && typeof parsed === "object" ? (parsed as { server?: unknown }).server : undefined;
		if (
			server !== null &&
			typeof server === "object" &&
			typeof (server as { running?: unknown }).running === "boolean"
		) {
			return (server as { running: boolean }).running ? { kind: "running" } : { kind: "not_running" };
		}
		return { kind: "error", code: "status_invalid", diagnostic: "herdr status --json answered no server state" };
	} catch (error) {
		return statusError(error);
	}
}

export type StartOutcome =
	| { readonly ok: true; readonly state: "started" | "already_running" }
	| { readonly ok: false; readonly code: string; readonly diagnostic: string };

function failed(code: string, diagnostic: string): StartOutcome {
	return { ok: false, code, diagnostic: sanitizeHerdrDiagnostic(diagnostic) || code };
}

function serverCwd(env: NodeJS.ProcessEnv): string | undefined {
	const home = env.HOME;
	return home !== undefined && home !== "" && existsSync(home) ? home : undefined;
}

async function stderrTail(path: string): Promise<string> {
	try {
		const info = await stat(path);
		const size = Math.min(info.size, MAX_STDERR);
		const handle = await open(path, "r");
		try {
			const buffer = Buffer.alloc(size);
			await handle.read(buffer, 0, size, Math.max(0, info.size - size));
			return buffer.toString("utf8");
		} finally {
			await handle.close().catch(() => {});
		}
	} catch {
		return "";
	}
}

async function spawnLocalServer(env: NodeJS.ProcessEnv, timeoutMs: number, pollMs: number): Promise<StartOutcome> {
	const binary = herdrBinary(env);
	const args = [...herdrPrefix(env), "server"];
	let folder: string | undefined;
	let errPath: string | undefined;
	let fd: Awaited<ReturnType<typeof open>> | undefined;
	try {
		folder = await mkdtemp(join(tmpdir(), "pi-herdr-start-"));
		await chmod(folder, 0o700);
		errPath = join(folder, "stderr.log");
		fd = await open(errPath, "wx", 0o600);
		const child = spawn(binary, args, {
			env: herdrServerEnv(env),
			cwd: serverCwd(env),
			detached: true,
			stdio: ["ignore", "ignore", fd.fd],
		});
		let spawnError: NodeJS.ErrnoException | undefined;
		let exited: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | undefined;
		const spawned = new Promise<boolean>((resolve) => {
			let settled = false;
			child.once("spawn", () => {
				if (settled) return;
				settled = true;
				resolve(true);
			});
			child.once("error", (error) => {
				spawnError = error as NodeJS.ErrnoException;
				if (settled) return;
				settled = true;
				resolve(false);
			});
		});
		child.once("exit", (code, signal) => {
			exited = { code, signal };
		});
		await fd.close();
		fd = undefined;
		const ok = await spawned;
		if (!ok) {
			const error = spawnError;
			const code =
				error?.code === "ENOENT" ? "cli_missing" : error?.code === "EACCES" ? "permission" : "start_failed";
			const detail = error?.message ?? "the Herdr server process could not be started";
			await rm(folder, { recursive: true, force: true }).catch(() => {});
			return failed(code, detail);
		}
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			const status = await localServerStatus(env, Math.min(STATUS_TIMEOUT_MS, Math.max(500, deadline - Date.now())));
			if (status.kind === "running") {
				child.unref();
				await rm(folder, { recursive: true, force: true }).catch(() => {});
				return { ok: true, state: "started" };
			}
			if (exited !== undefined) {
				// Give a daemonizing wrapper one brief chance to publish its socket, then report the exit.
				await delay(Math.min(pollMs, 100));
				const again = await localServerStatus(env, Math.min(STATUS_TIMEOUT_MS, 2000));
				if (again.kind === "running") {
					child.unref();
					await rm(folder, { recursive: true, force: true }).catch(() => {});
					return { ok: true, state: "started" };
				}
				const tail = errPath ? await stderrTail(errPath) : "";
				const how =
					exited.code !== null
						? `Herdr server exited with code ${exited.code}`
						: `Herdr server exited on signal ${exited.signal ?? "unknown"}`;
				await rm(folder, { recursive: true, force: true }).catch(() => {});
				return failed("start_failed", `${how}${tail.trim() ? `: ${tail.trim()}` : ""}`);
			}
			await delay(pollMs);
		}
		const tail = errPath ? await stderrTail(errPath) : "";
		child.unref();
		await rm(folder, { recursive: true, force: true }).catch(() => {});
		return failed(
			"start_timeout",
			`Herdr server did not become ready within ${Math.round(timeoutMs / 100) / 10} s${tail.trim() ? `: ${tail.trim()}` : ""}`,
		);
	} catch (error) {
		await fd?.close().catch(() => {});
		if (folder) await rm(folder, { recursive: true, force: true }).catch(() => {});
		return failed("start_failed", errorText(error));
	}
}

export type StartOptions = {
	readonly env?: NodeJS.ProcessEnv;
	readonly trigger?: "auto" | "manual";
	readonly timeoutMs?: number;
	readonly pollMs?: number;
};

const starting = new Map<string, Promise<StartOutcome>>();

/**
 * Starts the default local Herdr background server if it is confirmed not running. Concurrent callers in this process
 * share one attempt and processes serialize through a lock; an already running server is never replaced.
 */
export function startLocalHerdrServer(options: StartOptions = {}): Promise<StartOutcome> {
	const env = options.env ?? process.env;
	const trigger = options.trigger ?? "manual";
	const timeoutMs = options.timeoutMs ?? START_TIMEOUT_MS;
	const pollMs = options.pollMs ?? POLL_MS;
	if (env.PI_HERDR_MACHINE?.trim()) {
		return Promise.resolve(
			failed(
				"remote_target",
				"this Pi uses a configured remote Herdr machine; local auto-start never starts a remote server",
			),
		);
	}
	const key = JSON.stringify([
		herdrBinary(env),
		env.HOME ?? homedir(),
		env.XDG_CONFIG_HOME ?? "",
		env.HERDR_CONFIG_PATH ?? "",
		herdrPrefix(env),
	]);
	const current = starting.get(key);
	if (current) return current;
	const next = (async (): Promise<StartOutcome> => {
		if (trigger === "auto" && !(await readAutoStart(env)))
			return { ok: false, code: "autostart_disabled", diagnostic: "automatic local Herdr start is turned off" };
		const before = await localServerStatus(env, STATUS_TIMEOUT_MS);
		if (before.kind === "running") return { ok: true, state: "already_running" };
		if (before.kind === "error") return failed(before.code, before.diagnostic);
		try {
			return await withHerdrServerStartLock(key, async () => {
				const again = await localServerStatus(env, STATUS_TIMEOUT_MS);
				if (again.kind === "running") return { ok: true, state: "already_running" };
				if (again.kind === "error") return failed(again.code, again.diagnostic);
				return spawnLocalServer(env, timeoutMs, pollMs);
			});
		} catch (error) {
			if (error instanceof LockTimeoutError) return failed("lock_timeout", error.message);
			return failed("start_failed", errorText(error));
		}
	})();
	starting.set(key, next);
	return next.finally(() => {
		if (starting.get(key) === next) starting.delete(key);
	});
}
