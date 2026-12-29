// A worker owns one Pi session. Keep shell bookkeeping private and independent of scrollback.
import { createHash, randomBytes } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, open, readFile, readlink, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { captureGit } from "./git-state.ts";
import { type HerdrPane, herdrPrefix } from "./herdr-cli.ts";
import { isInputRejected } from "./pane-input.ts";
import type { GitEvidence } from "./recheck-model.ts";
import { runSummary, type ShellRunSummary, stripAnsi, truncateTail } from "./shell.ts";
import { withShellOpenLock } from "./shell-open-lock.ts";
import type { RunInfo } from "./types.ts";

const active = new Set<string>();
const LIMIT = 64_000;
const RUN_ID = /^run-[a-zA-Z0-9]{1,64}$/;

/** A stable key for a shell's private run state: the same across plugin reloads while terminal and session stay. */
type ShellIdentity = Pick<HerdrPane, "pane_id" | "terminal_id" | "tokens">;
export function shellKey(pane: ShellIdentity) {
	const key = JSON.stringify([herdrPrefix(), pane.tokens?.pi_roam_session, pane.terminal_id || pane.pane_id]);
	return createHash("sha256").update(key).digest("hex");
}
export function shellStateDirectory(pane: ShellIdentity) {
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

// Only writers holding the run lock may release or archive pending launches.
export const shellDirectory = ensureShellDirectory;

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
	return /^\d{1,3}\n$/.test(raw) && Number(raw) <= 255 ? Number(raw) : null;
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

// Cache counts, never command output. Subsequent waits need only count the newly appended prefix.
const prefixes = new Map<string, { ino: number; offset: number; units: number }>();
async function readOutput(dir: string) {
	const path = join(dir, "output");
	const file = await open(path, "r").catch((error) => {
		if (error.code !== "ENOENT") throw error;
	});
	if (!file) return { output: "", skipped: 0 };
	try {
		const { size, ino } = await file.stat();
		let offset = Math.max(0, size - 4 * LIMIT - 4),
			units = 0;
		if (offset > 0) {
			const boundary = Buffer.alloc(4);
			await file.read(boundary, 0, 4, offset);
			for (const byte of boundary) {
				if ((byte & 0xc0) !== 0x80) break;
				offset++;
			}
			const old = prefixes.get(dir);
			let start = 0;
			if (old?.ino === ino && old.offset <= offset) {
				start = old.offset;
				units = old.units;
			}
			if (start < offset) {
				for await (const chunk of file.createReadStream({
					autoClose: false,
					start,
					end: offset - 1,
					encoding: "utf8",
				}))
					units += chunk.length;
			}
			if (prefixes.size >= 64) prefixes.delete(prefixes.keys().next().value!);
			prefixes.set(dir, { ino, offset, units });
		}
		const bytes = Buffer.alloc(size - offset);
		const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
		const kept = truncateTail(bytes.toString("utf8", 0, bytesRead), LIMIT);
		return { output: stripAnsi(kept.text).replace(/\r\n/g, "\n"), skipped: units + kept.skipped };
	} finally {
		await file.close();
	}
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

const START_GRACE = 15_000;
async function ownsOutput(dir: string, pid: string) {
	if (!/^[1-9]\d*$/.test(pid)) return false;
	if (process.platform !== "linux") {
		try {
			process.kill(Number(pid), 0);
			return true;
		} catch {
			return false;
		}
	}
	const output = await stat(join(dir, "output")).catch(() => undefined);
	if (!output) return false;
	const streams = await Promise.all([1, 2].map((fd) => stat(`/proc/${pid}/fd/${fd}`).catch(() => undefined)));
	return streams.some((stream) => stream?.ino === output.ino && stream.dev === output.dev);
}

/** A status file, an unrelated PID or an old run id must never authorize terminal input. */
export async function interruptibleRun(pane: HerdrPane, runId: string) {
	if (
		process.platform !== "linux" ||
		process.env.PI_HERDR_MACHINE?.trim() ||
		!pane.terminal_id ||
		!pane.tokens?.pi_roam_session ||
		!pane.tokens.pi_roam_shell ||
		!RUN_ID.test(runId)
	)
		return false;
	const root = shellStateDirectory(pane);
	try {
		await checkDirectory(root);
		if ((await optional(join(root, "pending"))) !== runId) return false;
		const dir = join(root, runId);
		if (!(await lstat(dir)).isDirectory()) return false;
		const pid = (await optional(join(dir, "started"))).trim();
		if (!(await ownsOutput(dir, pid)) || (await optional(join(dir, "status")))) return false;
		return (await optional(join(root, "pending"))) === runId;
	} catch {
		return false;
	}
}

type End = "exited" | "interrupted" | "completed";
async function liveSummary(dir: string, ended?: End): Promise<ShellRunSummary> {
	const [meta, started, exitCode] = await Promise.all([
		stat(join(dir, "command")).catch(() => undefined),
		optional(join(dir, "started")),
		status(dir),
	]);
	const startedAt = Math.floor((meta ?? (await stat(join(dir, "..", "pending")))).mtimeMs);
	const pid = started.trim();
	let state: ShellRunSummary["state"];
	if (exitCode !== null) state = exitCode === 130 ? "interrupted" : ended ? "completed" : "ready";
	else if (ended && ended !== "completed") state = ended;
	else if (!meta || (await optional(join(dir, "status")))) state = "unknown";
	else if (!pid) state = Date.now() - (await stat(dir)).mtimeMs > START_GRACE ? "unknown" : "pending";
	else if (await ownsOutput(dir, pid)) state = "running";
	else state = (await returnedToTerminal(dir)) ? "interrupted" : "unknown";
	const finishedAt = exitCode !== null ? (await stat(join(dir, "status"))).mtimeMs : ended ? Date.now() : undefined;
	return {
		id: basename(dir),
		startedAt,
		...(finishedAt !== undefined ? { finishedAt: Math.floor(finishedAt) } : {}),
		state,
		exitCode,
	};
}
async function describeRun(dir: string, ended?: End): Promise<RunInfo> {
	const [summary, command, output, cwd, conversation] = await Promise.all([
		liveSummary(dir, ended),
		optional(join(dir, "command")),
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
		const current = RUN_ID.test(pending) ? await describeRun(join(root, pending)).catch(() => undefined) : undefined;
		const saved = await history(root);
		return current
			? [{ ...current, uncollected: true }, ...saved.filter((r) => r.id !== current.id)].slice(0, HISTORY_LIMIT)
			: saved;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

// State requests cover every pane. Hold only bounded, output-free metadata between polls. History is published by rename.
type OwnerSummary = ShellRunSummary & Pick<RunInfo, "conversation" | "uncollected">;
const summaries = new Map<string, { revision: string; last: OwnerSummary }>();
export async function latestRunSummary(pane: HerdrPane): Promise<OwnerSummary | undefined> {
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
	if (RUN_ID.test(pending)) {
		const live = await liveSummary(join(root, pending)).catch(() => undefined);
		if (live) {
			const conversation = await optional(join(root, pending, "conversation"));
			return { ...live, uncollected: true, ...(conversation ? { conversation } : {}) };
		}
	}
	if (process.env.PI_HERDR_HISTORY === "0") return;
	const info = await stat(join(root, "history.json"), { bigint: true });
	const revision = `${info.ino}/${info.mtimeNs}/${info.size}`;
	const cached = summaries.get(root);
	if (cached?.revision === revision) return cached.last;
	const first = (await history(root))[0];
	if (!first) return;
	const last = { ...runSummary(first), ...(first.conversation ? { conversation: first.conversation } : {}) };
	if (summaries.size >= 256) summaries.delete(summaries.keys().next().value!);
	summaries.set(root, { revision, last });
	return last;
}

// Publish before removing pending. A reader sees either version and deduplicates by run id.
async function archive(root: string, dir: string, ended?: "exited" | "interrupted", discarded = false) {
	if (process.env.PI_HERDR_HISTORY === "0") return;
	const described = await describeRun(dir, ended ?? "completed");
	const git = await captureGit(described.cwd).catch(
		(): GitEvidence => ({ state: "unavailable", reason: "failed", observedAt: Date.now() }),
	);
	const record = { ...described, git, ...(discarded ? { discarded: true } : {}) };
	const saved = (await history(root)).filter((r) => r.id !== record.id);
	// A previous worker may have died before publishing its staging file.
	const staging = join(dir, `history-${process.pid}-${randomBytes(6).toString("hex")}.tmp`);
	try {
		await writeFile(staging, JSON.stringify([record, ...saved].slice(0, HISTORY_LIMIT)), {
			mode: 0o600,
			flag: "wx",
		});
		await rename(staging, join(root, "history.json"));
	} catch (error) {
		await rm(staging, { force: true }).catch(() => {});
		throw error;
	}
}

async function release(root: string, dir: string) {
	prefixes.delete(dir);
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
		// Publish a complete id or nothing, even if a worker dies during the write. Never overwrite another launch.
		await writeFile(join(dir, "id"), basename(dir), { mode: 0o600 });
		await link(join(dir, "id"), join(root, "pending"));
	} catch (error) {
		await rm(dir, { recursive: true, force: true });
		throw error;
	}
	// Delivery errors can occur after admission. Never assume a retry is safe.
	try {
		await submit(`. ${quote(join(dir, "launch"))}`);
	} catch (error) {
		// Release only when admission failed before the CLI saw this command.
		if (isInputRejected(error)) await release(root, dir);
		throw error;
	}
	return dir;
}

async function pendingId(root: string) {
	const id = await optional(join(root, "pending"));
	if (id && !RUN_ID.test(id)) throw new Error("Invalid Herdr shell state");
	return id;
}

// Recycle only an abandoned admission. Even an interrupted launch can have uncollected output.
async function checkPrevious(root: string, id: string) {
	const dir = join(root, id);
	const hint = `Use run({shell, collect:"${id}"}) before starting a new command.`;
	if ((await status(dir)) !== null || (await returnedToTerminal(dir)))
		throw new Error(`Herdr run ${id} has an uncollected result. ${hint}`);
	const info = await lstat(dir).catch(async (error) => {
		if (error.code !== "ENOENT") throw error;
		return stat(join(root, "pending"));
	});
	if (
		Date.now() - info.mtimeMs < START_GRACE ||
		(await optional(join(dir, "started"))).trim() ||
		(await stat(join(dir, "output")).then(
			() => true,
			(error) => error.code !== "ENOENT",
		))
	)
		throw new Error(`Herdr shell is busy or completion is unconfirmed. ${hint} Inspect the pane if needed.`);
	await release(root, dir);
}

/** Discarding requires a real exit status. A missing status after Ctrl+C is recoverable via collect only.
 * Lock in the same order as start: run first, terminal second. Check before queueing as well so that
 * a request against a running command cannot silently become valid while a worker is waiting. */
export async function discardPending(
	root: string,
	runId: string,
	conversation: string | null,
	withVerifiedShell: (commit: () => Promise<void>) => Promise<void>,
) {
	if (!RUN_ID.test(runId)) throw new Error("Invalid Herdr run ID");
	const dir = join(root, runId);
	async function verify() {
		await checkDirectory(root);
		if ((await pendingId(root)) !== runId) throw new Error("No pending Herdr command matching this run ID");
		await checkDirectory(dir);
		const owner = await optional(join(dir, "conversation"));
		if ((owner || null) !== conversation) throw new Error("Cannot discard a result from another conversation");
		if ((await status(dir)) === null || !/^[1-9]\d*$/.test((await optional(join(dir, "started"))).trim()))
			throw new Error("Cannot discard without a confirmed exit status. Inspect the run or collect by ID.");
	}
	await verify();
	await withShellOpenLock(`run/${root}`, () =>
		withVerifiedShell(async () => {
			await verify();
			// A failed archive leaves the result available to collect. No full output is read or returned.
			await archive(root, dir, undefined, true);
			await release(root, dir);
		}),
	);
}

/** A timeout limits waiting, never the command. Collect by id, or implicitly in the originating conversation. */
export async function runCommand(
	root: string,
	command: string | undefined,
	timeoutMs: number,
	submit: (line: string) => Promise<void>,
	alive?: () => Promise<boolean>,
	conversation?: string,
	collectId?: string,
	verifyCollection?: () => Promise<void>,
	keepHistory = true,
) {
	if (collectId !== undefined) {
		if (!RUN_ID.test(collectId)) throw new Error("Invalid Herdr run ID");
		if (command !== undefined) throw new Error("collect cannot be combined with command");
	}
	if (active.has(root)) throw new Error("Herdr shell is busy running another command");
	active.add(root);
	try {
		// Bind legacy waits before acquiring the cross-worker lock. Never follow a replacement while queued.
		const expected = command === undefined ? (collectId ?? (await pendingId(root))) : undefined;
		if (expected === "") throw new Error("No pending Herdr command to collect");
		// The run lock is distinct from the terminal input lock so Ctrl+C still works during a long wait.
		return await withShellOpenLock(`run/${root}`, async () => {
			const previous = await pendingId(root);
			if (command !== undefined) {
				if (previous) await checkPrevious(root, previous);
				const dir = await start(root, command, submit, conversation);
				return collect(root, dir, timeoutMs, alive, undefined, keepHistory);
			}
			if (previous !== expected) throw new Error(`No pending Herdr command matching ${expected} in this shell`);
			const dir = join(root, previous);
			if (collectId === undefined) {
				const owner = await optional(join(dir, "conversation"));
				if (owner && owner !== conversation)
					throw new Error(
						"Pending Herdr run belongs to another conversation. To take it over, verify its ID with list and explicitly specify collect.",
					);
			}
			if (
				!(await optional(join(dir, "started"))).trim() &&
				(await status(dir)) === null &&
				Date.now() - (await stat(join(root, "pending"))).mtimeMs > START_GRACE
			)
				throw new Error("Herdr command start unconfirmed. Inspect the pane before submitting a new command.");
			return collect(root, dir, timeoutMs, alive, verifyCollection, keepHistory);
		});
	} finally {
		active.delete(root);
	}
}

async function collect(
	root: string,
	dir: string,
	timeoutMs: number,
	alive?: () => Promise<boolean>,
	verifyCollection?: () => Promise<void>,
	keepHistory = true,
) {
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
	// A queued collector must still own this terminal after waiting, before consuming even partial output.
	if (!exited) await verifyCollection?.();
	const output = await readOutput(dir);
	if (!timedOut) {
		// A failed history write must never cause callers to repeat a completed command.
		if (keepHistory)
			await archive(root, dir, exited ? "exited" : interrupted ? "interrupted" : undefined).catch(() => {});
		await release(root, dir);
	}
	return { runId: basename(dir), exitCode, timedOut, interrupted, exited, ...output };
}

/** Read only private status metadata. Stop watching if the original launch was collected or superseded. */
export async function pendingResult(key: string, runId: string, conversation: string) {
	if (!/^[a-f0-9]{64}$/.test(key) || !RUN_ID.test(runId)) return;
	const root = join(tmpdir(), `pi-herdr-${key}`);
	try {
		await checkDirectory(root);
	} catch {
		return;
	}
	const dir = join(root, runId);
	if (
		(await optional(join(root, "pending"))) !== runId ||
		(await optional(join(dir, "conversation"))) !== conversation
	)
		return;
	const summary = await liveSummary(dir);
	if ((await pendingId(root)) !== runId) return;
	if (summary.state === "interrupted")
		return summary.exitCode === null ? "was interrupted without an exit code" : "was interrupted (exit code 130)";
	if (summary.state !== "ready" || summary.exitCode === null) return "retry";
	return `finished with exit code ${summary.exitCode}`;
}
