// A worker owns one Pi session. Keep shell bookkeeping private and independent of scrollback.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, readlink, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isControlError } from "./control.ts";
import { type HerdrPane, herdrPrefix } from "./herdr-cli.ts";
import { runSummary, type ShellRunSummary, stripAnsi, truncateTail } from "./shell.ts";
import type { RunInfo } from "./types.ts";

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
async function checkDirectory(dir: string) {
	const info = await lstat(dir);
	if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
		throw new Error("Herdr shell requires a private directory");
}

export async function ensureShellDirectory(pane: HerdrPane) {
	const dir = shellStateDirectory(pane);
	await mkdir(dir, { mode: 0o700, recursive: true });
	await checkDirectory(dir);
	return dir;
}

export async function shellDirectory(pane: HerdrPane) {
	const dir = await ensureShellDirectory(pane);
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
	return `{ command printf '%s\\n' "$$" > ${base}/started; command pwd > ${base}/cwd; . ${base}/command; } > ${base}/output 2>&1; command printf '%s\\n' "$?" > ${base}/status`;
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
 * until completion. Require the same shell to have restored its interactive streams before reuse. */
async function returnedToTerminal(dir: string) {
	if (process.platform !== "linux") return false;
	const pid = (await optional(join(dir, "started"))).trim();
	if (!/^\d+$/.test(pid)) return false;
	const streams = await Promise.all([0, 1, 2].map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")));
	const [stdin, stdout, stderr] = streams;
	if (!stdin.startsWith("/dev/pts/") || stdout !== stdin) return false;
	// At an interactive prompt ble.sh redirects stderr to its per-shell file. During a run it points at output.
	return stderr === stdin || stderr.endsWith(`/blesh/${pid}.stderr`);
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

// Read the tail directly so polling a long-running command costs a bounded amount of I/O.
async function preview(dir: string) {
	const file = await open(join(dir, "output"), "r").catch((error) => {
		if (error.code !== "ENOENT") throw error;
	});
	if (!file) return { output: "", skipped: 0 };
	try {
		const { size } = await file.stat();
		const length = Math.min(size, 12_000);
		const bytes = Buffer.alloc(length);
		const skipped = size - length;
		const { bytesRead } = await file.read(bytes, 0, length, skipped);
		// Advance past an incomplete leading UTF-8 character after truncation.
		let offset = 0;
		while (skipped && offset < bytesRead && (bytes[offset] & 0xc0) === 0x80) offset++;
		return {
			output: stripAnsi(bytes.toString("utf8", offset, bytesRead)).replace(/\r\n/g, "\n"),
			skipped: skipped + offset,
		};
	} finally {
		await file.close();
	}
}

const HISTORY_LIMIT = 8;
async function history(root: string): Promise<RunInfo[]> {
	if (process.env.PI_HERDR_HISTORY === "0") return [];
	const data = await optional(join(root, "history.json"));
	if (!data) return [];
	try {
		const records = JSON.parse(data);
		return Array.isArray(records) ? records.slice(0, HISTORY_LIMIT) : [];
	} catch {
		return [];
	}
}

async function liveSummary(dir: string, ended?: "exited" | "interrupted"): Promise<ShellRunSummary> {
	const [meta, started, exitCode] = await Promise.all([
		stat(join(dir, "command")),
		optional(join(dir, "started")),
		status(dir),
	]);
	const state =
		exitCode === 130
			? "interrupted"
			: exitCode !== null
				? "completed"
				: (ended ?? (started.trim() ? "running" : "pending"));
	const finishedAt = exitCode !== null ? (await stat(join(dir, "status"))).mtimeMs : ended ? Date.now() : undefined;
	return {
		id: basename(dir),
		startedAt: Math.floor(meta.mtimeMs),
		...(finishedAt !== undefined ? { finishedAt: Math.floor(finishedAt) } : {}),
		state,
		exitCode,
	};
}
async function describeRun(dir: string, ended?: "exited" | "interrupted"): Promise<RunInfo> {
	const [summary, command, output, cwd, conversation] = await Promise.all([
		liveSummary(dir, ended),
		readFile(join(dir, "command"), "utf8"),
		preview(dir),
		optional(join(dir, "cwd")),
		optional(join(dir, "conversation")),
	]);
	return {
		...summary,
		...output,
		...(conversation ? { conversation } : {}),
		...(cwd.startsWith("/") ? { cwd: cwd.replace(/\n$/, "") } : {}),
		command: command.replace(/\n$/, ""),
	};
}

/** Snapshot a pending job without collecting it or affecting the session's read cursor. */
export async function recentRuns(pane: HerdrPane): Promise<RunInfo[]> {
	if (
		process.env.PI_HERDR_MACHINE?.trim() ||
		!pane.terminal_id ||
		!pane.tokens?.pi_roam_session ||
		!pane.tokens.pi_roam_shell
	)
		return [];
	const root = shellStateDirectory(pane);
	try {
		await checkDirectory(root);
		const pending = await optional(join(root, "pending"));
		const current = /^run-[a-zA-Z0-9]+$/.test(pending)
			? await describeRun(join(root, pending)).catch(() => undefined)
			: undefined;
		const saved = await history(root);
		return current ? [current, ...saved.filter((r) => r.id !== current.id)].slice(0, HISTORY_LIMIT) : saved;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

// State requests cover every pane. Hold only bounded, output-free metadata between polls. History is published by rename.
const summaries = new Map<string, { revision: string; last: ShellRunSummary }>();
export async function latestRunSummary(pane: HerdrPane): Promise<ShellRunSummary | undefined> {
	if (
		process.env.PI_HERDR_MACHINE?.trim() ||
		!pane.terminal_id ||
		!pane.tokens?.pi_roam_session ||
		!pane.tokens.pi_roam_shell
	)
		return;
	const root = shellStateDirectory(pane);
	await checkDirectory(root);
	const pending = await optional(join(root, "pending"));
	if (/^run-[a-zA-Z0-9]+$/.test(pending)) {
		const live = await liveSummary(join(root, pending)).catch(() => undefined);
		if (live) return live;
	}
	if (process.env.PI_HERDR_HISTORY === "0") return;
	const info = await stat(join(root, "history.json"), { bigint: true });
	const revision = `${info.ino}/${info.mtimeNs}/${info.size}`;
	const cached = summaries.get(root);
	if (cached?.revision === revision) return cached.last;
	const first = (await history(root))[0];
	if (!first) return;
	const last = runSummary(first);
	if (summaries.size >= 256) summaries.delete(summaries.keys().next().value!);
	summaries.set(root, { revision, last });
	return last;
}

// Publish before removing pending. A reader sees either version and deduplicates by run id.
async function archive(root: string, dir: string, ended?: "exited" | "interrupted") {
	if (process.env.PI_HERDR_HISTORY === "0") return;
	const record = await describeRun(dir, ended);
	const saved = (await history(root)).filter((r) => r.id !== record.id);
	const staging = join(dir, "history.tmp");
	await writeFile(staging, JSON.stringify([record, ...saved].slice(0, HISTORY_LIMIT)), { mode: 0o600, flag: "wx" });
	await rename(staging, join(root, "history.json"));
}

async function release(root: string, dir: string) {
	await rm(join(root, "pending"), { force: true });
	await rm(dir, { recursive: true, force: true });
}

async function start(root: string, command: string, submit: (line: string) => Promise<void>, conversation?: string) {
	if (command.includes("\0")) throw new Error("NUL in shell command");
	const dir = await mkdtemp(join(root, "run-"));
	try {
		await writeFile(join(dir, "command"), `${command.replaceAll("\r\n", "\n")}\n`, { mode: 0o600 });
		if (conversation) await writeFile(join(dir, "conversation"), conversation, { mode: 0o600 });
		await writeFile(join(dir, "launch"), `${runBlock(dir)}\n`, { mode: 0o600 });
		await writeFile(join(root, "pending"), dir.slice(root.length + 1), { flag: "wx", mode: 0o600 });
	} catch (error) {
		await rm(dir, { recursive: true, force: true });
		throw error;
	}
	// Delivery errors can occur after admission. Never assume a retry is safe.
	try {
		await submit(`. ${quote(join(dir, "launch"))}`);
	} catch (error) {
		// Manual control rejected admission before the CLI saw this command.
		if (isControlError(error)) await release(root, dir);
		throw error;
	}
	return dir;
}

/** A timeout limits waiting, never the command. Omit the command to collect it without submitting again. */
export async function runCommand(
	root: string,
	command: string | undefined,
	timeoutMs: number,
	submit: (line: string) => Promise<void>,
	alive?: () => Promise<boolean>,
	conversation?: string,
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
				if ((await optional(join(dir, "started"))).trim()) {
					await archive(root, dir, "interrupted").catch(() => {});
				}
				await release(root, dir);
			}
			dir = await start(root, command, submit, conversation);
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
	// Bash may write a status even after SIGINT. Preserve the shell's real code.
	if (exitCode === 130) interrupted = true;
	const timedOut = exitCode === null && !interrupted && !exited;
	const output = await readOutput(dir);
	if (!timedOut) {
		// A failed history write must never cause callers to repeat a completed command.
		await archive(root, dir, exited ? "exited" : interrupted ? "interrupted" : undefined).catch(() => {});
		await release(root, dir);
	}
	return { runId: basename(dir), exitCode, timedOut, interrupted, exited, ...output };
}
