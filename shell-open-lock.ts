// One cross-process writer per Herdr session while a shell is named and created: the owner page's server and every
// session worker are separate processes, so the in-process queue alone lets two opens pick the same name.
import { createHash } from "node:crypto";
import { closeSync, constants, lstatSync, mkdirSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { herdrPrefix } from "./herdr-cli.ts";
import { withPaneLock } from "./pane-lock.ts";

const BUSY_MS = 15_000;

/** Another process held the lock past the bound; the guarded task never started. */
export class LockTimeoutError extends Error {
	readonly code = "lock_timeout";
	constructor() {
		super("herdr: timed out waiting for another shell operation");
		this.name = "LockTimeoutError";
	}
}

/** A private directory in tmpdir(), mode 0700, owned by us and never a symlink. */
function privateDirectory(path: string): void {
	try {
		mkdirSync(path, { mode: 0o700 });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
	const info = lstatSync(path);
	if (info.isSymbolicLink() || !info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
		throw new Error("Herdr shell lock requires a private directory");
}

/** The lock database: a regular file of ours with no group or other access, created without following a symlink. */
export function privateDatabase(path: string): void {
	try {
		const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
		closeSync(fd);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ELOOP") throw new Error("Herdr shell lock database must not be a symlink");
		if (code !== "EEXIST") throw error;
	}
	const info = lstatSync(path);
	if (info.isSymbolicLink() || !info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
		throw new Error("Herdr shell lock database must be a private regular file");
}

/** SQLite's own lock on a keyed database: free on commit or rollback, and released by the kernel on a crash. */
async function withDatabaseLockKey<T>(lockKey: string, task: () => Promise<T>, busyMs: number): Promise<T> {
	const key = createHash("sha256").update(lockKey).digest("hex");
	const dir = join(tmpdir(), `pi-herdr-lock-${key}`);
	privateDirectory(dir);
	const path = join(dir, "open.sqlite");
	privateDatabase(path);
	const db = new DatabaseSync(path);
	try {
		// Never block the event loop (the server serves pages on it): poll with async delays instead.
		db.exec("PRAGMA busy_timeout = 0");
		const until = Date.now() + busyMs;
		for (;;) {
			try {
				db.exec("BEGIN IMMEDIATE");
				break;
			} catch (error) {
				const code = (error as { errcode?: unknown }).errcode;
				const busy =
					code === 5 || code === 6 || /database is locked|SQLITE_BUSY/i.test(String((error as Error).message));
				if (!busy) throw error;
				if (Date.now() >= until) throw new LockTimeoutError();
				await delay(25 + Math.floor(Math.random() * 25));
			}
		}
		try {
			return await task();
		} finally {
			try {
				db.exec("ROLLBACK");
			} catch {
				// The transaction was already rolled back or the connection was interrupted; SQLite released the lock.
			}
		}
	} finally {
		db.close();
	}
}

/** Runs `task` holding the session's shell-open lock; waits at most ~15 s for another process to finish. */
export function withShellOpenLock<T>(session: string, task: () => Promise<T>): Promise<T> {
	return withDatabaseLockKey(JSON.stringify([herdrPrefix(), session]), task, BUSY_MS);
}

/** Shared by workers and owner routes, including per-run Ctrl+C. */
export function withTerminalWriteLock<T>(terminal: string, task: () => Promise<T>): Promise<T> {
	return withDatabaseLockKey(JSON.stringify([herdrPrefix(), `terminal/${terminal}`]), task, BUSY_MS);
}

/** One cross-process local-server start per Herdr binary, home and session; slow starts may take longer. */
export function withHerdrServerStartLock<T>(key: string, task: () => Promise<T>): Promise<T> {
	return withDatabaseLockKey(`server-start:${key}`, task, 30_000);
}

/** Always acquire the process-local queue before the cross-process lock, including for a takeover. */
export function withPaneWriteLock<T>(pane: string, terminal: string, task: () => Promise<T>): Promise<T> {
	return withPaneLock(pane, () => withTerminalWriteLock(terminal, task));
}
