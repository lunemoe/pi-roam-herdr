// A worker owns one Pi session. Keep shell bookkeeping private and independent of scrollback.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { type HerdrPane, herdrPrefix } from "./herdr-cli.ts";
import { stripAnsi, truncateTail } from "./shell.ts";

const active = new Set<string>();
const LIMIT = 64_000;

/** A stable key for a shell's private run state: the same across plugin reloads while terminal and session stay. */
export function shellKey(pane: HerdrPane) {
	const key = JSON.stringify([herdrPrefix(), pane.tokens?.pi_roam_session, pane.terminal_id || pane.pane_id]);
	return createHash("sha256").update(key).digest("hex");
}
export function shellStateDirectory(pane: HerdrPane) {
	return join(tmpdir(), `pi-herdr-${shellKey(pane)}`);
}
export async function shellDirectory(pane: HerdrPane) {
	const dir = shellStateDirectory(pane);
	await mkdir(dir, { mode: 0o700, recursive: true });
	const info = await lstat(dir);
	if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
		throw new Error("Herdr shell requires a private directory");
	// Remove an abandoned marker left by a crashed or reloaded worker: no `started` file means the shell never
	// sourced the launch, so it cannot complete. Only clear it after a short grace period.
	const pending = await optional(join(dir, "pending"));
	if (pending && /^run-[a-zA-Z0-9]+$/.test(pending)) {
		const run = join(dir, pending);
		const started = (await optional(join(run, "started"))).trim();
		const age = await lstat(run)
			.then((entry) => Date.now() - entry.mtimeMs)
			.catch(() => 0);
		if (started === "" && age > 5000) await release(dir, run);
	}
	return dir;
}
function quote(path: string) {
	if (/[\r\n]/.test(path)) throw new Error("Unsupported temporary directory");
	return `'${path.replaceAll("'", "'\\''")}'`;
}

/** Sourcing preserves cd, functions, exports, comments and multiline syntax. Only the file path is typed. */
function runBlock(dir: string) {
	const base = quote(dir);
	return `{ command printf '%s\\n' "$$" > ${base}/started; . ${base}/command; } > ${base}/output 2>&1; command printf '%s\\n' "$?" > ${base}/status`;
}

async function optional(path: string) {
	try {
		return await readFile(path, "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return "";
		throw err;
	}
}

async function status(dir: string) {
	const raw = await optional(join(dir, "status"));
	return /^\d+\n$/.test(raw) ? Number(raw) : null;
}

/** Bash may skip the trailing printf on SIGINT. The group above holds its output descriptor
 * until completion. Require the same shell to have restored both terminal streams before reuse. */
async function returnedToTerminal(dir: string) {
	if (process.platform !== "linux") return false;
	const pid = (await optional(join(dir, "started"))).trim();
	if (!/^\d+$/.test(pid)) return false;
	const streams = await Promise.all([0, 1, 2].map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")));
	return streams[0].startsWith("/dev/pts/") && streams.every((path) => path === streams[0]);
}

async function readOutput(dir: string) {
	const path = join(dir, "output");
	const size = await stat(path).then(
		(s) => s.size,
		(err) => {
			if (err.code === "ENOENT") return 0;
			throw err;
		},
	);
	let text = "";
	let skipped = 0;
	if (size > 0) {
		// Snapshot the size even if a background process is still appending.
		for await (const chunk of createReadStream(path, { encoding: "utf8", end: size - 1 })) {
			const kept = truncateTail(text + chunk, LIMIT);
			text = kept.text;
			skipped += kept.skipped;
		}
	}
	return { output: stripAnsi(text).replace(/\r\n/g, "\n"), skipped };
}

async function release(root: string, dir: string) {
	await rm(join(root, "pending"), { force: true });
	await rm(dir, { recursive: true, force: true });
}

async function start(root: string, command: string, submit: (line: string) => Promise<void>) {
	if (command.includes("\0")) throw new Error("NUL in shell command");
	const dir = await mkdtemp(join(root, "run-"));
	try {
		await writeFile(join(dir, "command"), `${command.replaceAll("\r\n", "\n")}\n`, { mode: 0o600 });
		await writeFile(join(dir, "launch"), `${runBlock(dir)}\n`, { mode: 0o600 });
		await writeFile(join(root, "pending"), dir.slice(root.length + 1), { flag: "wx", mode: 0o600 });
	} catch (error) {
		await rm(dir, { recursive: true, force: true });
		throw error;
	}
	// Delivery errors can occur after admission. Never assume a retry is safe.
	await submit(`. ${quote(join(dir, "launch"))}`);
	return dir;
}

/** A timeout limits waiting, never the command. Omit the command to collect it without submitting again. */
export async function runCommand(
	root: string,
	command: string | undefined,
	timeoutMs: number,
	submit: (line: string) => Promise<void>,
	alive?: () => Promise<boolean>,
) {
	if (active.has(root)) throw new Error("Herdr shell is busy running another command");
	active.add(root);
	try {
		const previous = await optional(join(root, "pending"));
		if (previous && !/^run-[a-zA-Z0-9]+$/.test(previous)) throw new Error("Invalid Herdr shell state");
		let dir = join(root, previous);
		if (command === undefined) {
			if (!previous) throw new Error("No pending Herdr command to collect");
		} else {
			if (previous) {
				if ((await status(dir)) === null && !(await returnedToTerminal(dir))) {
					// A pending marker without `started` and older than a few seconds came from a worker that died
					// before the shell sourced anything. It can never complete; do not wedge a fresh shell forever.
					const started = (await optional(join(dir, "started"))).trim();
					const age = await lstat(dir)
						.then((info) => Date.now() - info.mtimeMs)
						.catch(() => 0);
					if (started !== "" || age < 5000)
						throw new Error(
							"Herdr shell is busy or completion is unconfirmed. Omit command to keep waiting, or inspect the pane.",
						);
				}
				await release(root, dir);
			}
			dir = await start(root, command, submit);
		}
		return await collect(root, dir, timeoutMs, alive);
	} finally {
		active.delete(root);
	}
}

async function collect(root: string, dir: string, timeoutMs: number, alive?: () => Promise<boolean>) {
	const deadline = performance.now() + timeoutMs;
	let checkAt = performance.now() + 300;
	let interrupted = false;
	let exited = false;
	let exitCode = await status(dir);
	while (exitCode === null && performance.now() < deadline) {
		if (performance.now() >= checkAt) {
			checkAt = performance.now() + 300;
			// `status` is written after the sourced script returns. Check it before treating the prompt as SIGINT:
			// a quick subshell or `exit N` can restore the prompt between the two reads.
			exitCode = await status(dir);
			if (exitCode !== null) break;
			const started = (await optional(join(dir, "started"))).trim();
			if (started !== "") {
				if (alive && !(await alive())) {
					exited = true;
					break;
				}
				if (await returnedToTerminal(dir)) {
					await delay(80);
					exitCode = await status(dir);
					if (exitCode === null && (await returnedToTerminal(dir))) {
						if (alive && !(await alive())) exited = true;
						else interrupted = true;
						break;
					}
				}
			}
		}
		await delay(Math.min(50, Math.max(1, deadline - performance.now())));
		exitCode = await status(dir);
	}
	const timedOut = exitCode === null && !interrupted && !exited;
	const output = await readOutput(dir);
	if (!timedOut) await release(root, dir);
	return { exitCode, timedOut, interrupted, exited, ...output };
}
