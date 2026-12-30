// A worker owns one Pi session. Keep shell bookkeeping private and independent of scrollback.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import {
	chmod,
	type FileHandle,
	link,
	lstat,
	mkdtemp,
	open,
	readdir,
	readFile,
	readlink,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { captureGit } from "./git-state.ts";
import type { HerdrPane } from "./herdr-cli.ts";
import { activeEnv } from "./herdr-scope.ts";
import { isInputRejected } from "./pane-input.ts";
import type { GitEvidence } from "./recheck-model.ts";
import { remoteLatestRunSummary, remoteRecentRuns } from "./remote-run.ts";
import { runSummary, type ShellRunSummary, stripAnsi, truncateTail } from "./shell.ts";
import {
	checkPrivateDirectory as checkDirectory,
	ensureShellDirectory,
	shellKey,
	shellStateDirectory,
} from "./shell-key.ts";
import { withShellOpenLock } from "./shell-open-lock.ts";
import type { RunInfo } from "./types.ts";

export { shellKey, shellStateDirectory, ensureShellDirectory };
const active = new Set<string>();
const readers = new Map<string, FileHandle>();
const LIMIT = 64_000;
const OUTPUT_RETENTION_BYTES = 1024 * 1024;
const OUTPUT_SEGMENT_BYTES = 128 * 1024;
const RUN_ID = /^run-[a-zA-Z0-9]{1,64}$/;
const execFileAsync = promisify(execFile);

// Only writers holding the run lock may release or archive pending launches.
export const shellDirectory = ensureShellDirectory;

function quote(path: string) {
	if (/[\r\n]/.test(path)) throw new Error("Unsupported temporary directory");
	return `'${path.replaceAll("'", "'\\''")}'`;
}

/**
 * The output sink is a small Node process started in a detached subshell by the interactive shell itself, so it
 * survives Pi worker/server restarts with the Herdr terminal. It drains the command's FIFO into bounded rolling chunk
 * files and publishes an atomic manifest (exact retained/dropped UTF-16 units and UTF-8 bytes).
 */
const OUTPUT_SINK_SOURCE = `// Bounded output sink: reads a FIFO, keeps a byte/UTF-16 bounded tail in rolling chunk files,
// and publishes an atomic manifest for readers while the command keeps running.
import { closeSync, constants, existsSync, mkdirSync, openSync, read, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

const dir = process.argv[2];
const cap = Math.max(64 * 1024, Number(process.argv[3]) || 1024 * 1024);
const segment = Math.max(8 * 1024, Math.min(Number(process.argv[4]) || 128 * 1024, cap / 2));
const chunksDir = join(dir, "chunks");
const manifestPath = join(dir, "sink.json");
const manifest = {
	version: 1,
	capBytes: cap,
	segmentBytes: segment,
	chunks: [],
	retainedBytes: 0,
	retainedUnits: 0,
	totalBytes: 0,
	totalUnits: 0,
	droppedBytes: 0,
	droppedUnits: 0,
	complete: false,
	error: null,
};
let sequence = 0;
let manifestSequence = 0;
let active = null;
let activeFd = null;
let timer = null;
let lastFlush = 0;
let droppedFiles = [];
let finalized = false;
let draining = false;
let fd = -1;
let doneSeenAt = 0;
let eofSeenAt = 0;
let eofDone = 0;

function writeManifest(final = false) {
	if (timer) {
		clearTimeout(timer);
		timer = null;
	}
	lastFlush = Date.now();
	if (final) manifest.complete = true;
	const temp = join(dir, "sink-" + process.pid + "-" + manifestSequence++ + ".tmp");
	writeFileSync(temp, JSON.stringify(manifest), { mode: 0o600 });
	renameSync(temp, manifestPath);
	for (const name of droppedFiles.splice(0)) {
		try {
			unlinkSync(join(chunksDir, name));
		} catch {}
	}
}

function soon() {
	if (timer || finalized) return;
	const now = Date.now();
	if (now - lastFlush >= 25) {
		try {
			writeManifest();
		} catch (error) {
			fail(error);
		}
		return;
	}
	timer = setTimeout(() => {
		timer = null;
		try {
			writeManifest();
		} catch (error) {
			fail(error);
		}
	}, 25);
}

function commandShellAlive() {
	try {
		const pid = readFileSync(join(dir, "started"), "utf8").trim();
		if (!/^[1-9][0-9]*$/.test(pid)) return undefined;
		try {
			process.kill(Number(pid), 0);
			return true;
		} catch (error) {
			return Boolean(error && error.code === "EPERM");
		}
	} catch {
		return undefined;
	}
}

function startDrain() {
	if (draining || fd < 0) return;
	draining = true;
	setImmediate(pump);
}

function fail(error) {
	if (finalized) return;
	finalized = true;
	manifest.error = String((error && error.message) || error);
	if (activeFd !== null) {
		try {
			closeSync(activeFd);
		} catch {}
		activeFd = null;
	}
	active = null;
	try {
		writeManifest(true);
	} catch {}
	process.exitCode = 1;
	startDrain();
}

function ensureActive() {
	if (active) return;
	const entry = { name: "chunk-" + String(sequence++).padStart(8, "0"), bytes: 0, units: 0 };
	activeFd = openSync(join(chunksDir, entry.name), "w", 0o600);
	active = entry;
	manifest.chunks.push(entry);
}

function dropOld() {
	let changed = false;
	while (manifest.retainedBytes > cap && manifest.chunks.length > 0) {
		if (manifest.chunks.length === 1 && manifest.chunks[0] === active) break;
		const old = manifest.chunks.shift();
		manifest.retainedBytes -= old.bytes;
		manifest.retainedUnits -= old.units;
		manifest.droppedBytes += old.bytes;
		manifest.droppedUnits += old.units;
		droppedFiles.push(old.name);
		changed = true;
	}
	if (changed) writeManifest();
}

function append(text) {
	if (!text || finalized) return;
	const buffer = Buffer.from(text, "utf8");
	ensureActive();
	writeSync(activeFd, buffer);
	active.bytes += buffer.length;
	active.units += text.length;
	manifest.retainedBytes += buffer.length;
	manifest.retainedUnits += text.length;
	manifest.totalBytes += buffer.length;
	manifest.totalUnits += text.length;
	if (active.bytes >= segment) {
		closeSync(activeFd);
		activeFd = null;
		active = null;
		writeManifest();
	}
	dropOld();
	soon();
}

function finish(error) {
	if (finalized) return;
	if (error) return fail(error);
	try {
		const tail = decoder.end();
		if (tail) append(tail);
	} catch (appendError) {
		return fail(appendError);
	}
	finalized = true;
	if (activeFd !== null) {
		try {
			closeSync(activeFd);
		} catch {}
		activeFd = null;
	}
	active = null;
	try {
		writeManifest(true);
	} catch (writeError) {
		finalized = false;
		return fail(writeError);
	}
	startDrain();
}

process.on("SIGINT", () => {});
process.on("SIGHUP", () => {});
process.on("SIGTSTP", () => {});
process.on("SIGQUIT", () => {});
process.on("SIGUSR2", () => finish(null));

const decoder = new StringDecoder("utf8");
const donePath = join(dir, "command.done");
const startedPath = join(dir, "started");
try {
	mkdirSync(chunksDir, { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, "sink.pid"), String(process.pid), { mode: 0o600 });
	writeManifest();
	fd = openSync(join(dir, "pipe"), constants.O_RDONLY | constants.O_NONBLOCK);
	writeFileSync(join(dir, "sink.ready"), "1", { mode: 0o600 });
} catch (error) {
	fail(error);
	process.exit();
}
const buffer = Buffer.alloc(64 * 1024);
function closeDrain() {
	if (fd >= 0) {
		try {
			closeSync(fd);
		} catch {}
		fd = -1;
	}
}

function pump() {
	if (fd < 0) return;
	if (draining) {
		// A returned command may leave background children writing to the FIFO. Keep draining and discarding until
		// every writer closes, so late writes never hit EPIPE or block the child after the result was collected.
		read(fd, buffer, 0, buffer.length, null, (error, bytesRead) => {
			if (fd < 0) return;
			if (error) {
				const code = error.code;
				if (code === "EAGAIN" || code === "EWOULDBLOCK") {
					setTimeout(pump, 50);
					return;
				}
				closeDrain();
				return;
			}
			if (bytesRead <= 0) {
				closeDrain();
				return;
			}
			setImmediate(pump);
		});
		return;
	}
	if (finalized) return;
	read(fd, buffer, 0, buffer.length, null, (error, bytesRead) => {
		if (finalized || fd < 0) return;
		if (error) {
			const code = error.code;
			if (code === "EAGAIN" || code === "EWOULDBLOCK") {
				eofSeenAt = 0;
				eofDone = 0;
				if (existsSync(donePath)) {
					if (!doneSeenAt) doneSeenAt = Date.now();
					if (Date.now() - doneSeenAt >= 300) return finish(null);
				} else doneSeenAt = 0;
				setTimeout(pump, 10);
				return;
			}
			finish(error);
			return;
		}
		if (bytesRead > 0) {
			doneSeenAt = 0;
			eofSeenAt = 0;
			eofDone = 0;
			try {
				append(decoder.write(buffer.subarray(0, bytesRead)));
			} catch (appendError) {
				fail(appendError);
				return;
			}
			setImmediate(pump);
			return;
		}
		// A read that returned EOF just before a writer appeared can race with files written right after it. Read once
		// more before trusting donePath so buffered output is never skipped.
		if (existsSync(donePath)) {
			if (eofDone >= 1) return finish(null);
			eofDone += 1;
			setImmediate(pump);
			return;
		}
		eofDone = 0;
		if (existsSync(startedPath)) {
			const alive = commandShellAlive();
			if (alive === false) return finish(null);
			if (!eofSeenAt) eofSeenAt = Date.now();
			if (Date.now() - eofSeenAt >= 5000) return finish(null);
		} else eofSeenAt = 0;
		setTimeout(pump, 10);
	});
}
pump();
`;

async function makeFifo(path: string) {
	try {
		await execFileAsync("mkfifo", ["-m", "600", path], { timeout: 5000 });
	} catch (error) {
		throw new Error(
			`Herdr shell requires mkfifo for bounded output: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	await chmod(path, 0o600);
}

/** Sourcing preserves cd, functions, exports, comments and multiline syntax. Only the file path is typed. */
function runBlock(dir: string) {
	const base = quote(dir);
	const node = quote(process.execPath);
	const sink = quote(join(dir, "sink.mjs"));
	return [
		`( ${node} ${sink} ${base} ${OUTPUT_RETENTION_BYTES} ${OUTPUT_SEGMENT_BYTES} </dev/null >${base}/sink.log 2>&1 & )`,
		`__herdr_wait=0; while [ ! -f ${base}/sink.ready ] && [ "$__herdr_wait" -lt 40 ]; do sleep 0.05; __herdr_wait=$((__herdr_wait+1)); done`,
		`if [ -f ${base}/sink.ready ]; then __herdr_out=${base}/pipe; else __herdr_out=${base}/output; command printf 'fallback\\n' > ${base}/sink-fallback; fi`,
		`{ command printf '%s\n' "$$" > ${base}/started; command pwd > ${base}/cwd; . ${base}/command; } > "$__herdr_out" 2>&1`,
		`__herdr_status=$?; command printf '%s\n' "$__herdr_status" > ${base}/status; command printf '1\n' > ${base}/command.done`,
	].join("\n");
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

type SinkChunk = { readonly name: string; readonly bytes: number; readonly units: number };
type SinkManifest = {
	readonly version: number;
	readonly capBytes: number;
	readonly segmentBytes: number;
	readonly chunks: readonly SinkChunk[];
	readonly retainedBytes: number;
	readonly retainedUnits: number;
	readonly totalBytes: number;
	readonly totalUnits: number;
	readonly droppedBytes: number;
	readonly droppedUnits: number;
	readonly complete: boolean;
	readonly error: string | null;
};
const SINK_CHUNK_NAME = /^chunk-\d{8,}$/;

function validSinkManifest(value: unknown): value is SinkManifest {
	if (value === null || typeof value !== "object") return false;
	const manifest = value as Record<string, unknown>;
	if (manifest.version !== 1) return false;
	if (typeof manifest.capBytes !== "number" || typeof manifest.segmentBytes !== "number") return false;
	for (const key of ["retainedBytes", "retainedUnits", "totalBytes", "totalUnits", "droppedBytes", "droppedUnits"]) {
		if (!Number.isSafeInteger(manifest[key]) || (manifest[key] as number) < 0) return false;
	}
	if (typeof manifest.complete !== "boolean") return false;
	if (manifest.error !== null && typeof manifest.error !== "string") return false;
	if (!Array.isArray(manifest.chunks)) return false;
	for (const raw of manifest.chunks) {
		if (raw === null || typeof raw !== "object") return false;
		const chunk = raw as Record<string, unknown>;
		if (
			typeof chunk.name !== "string" ||
			!SINK_CHUNK_NAME.test(chunk.name) ||
			!Number.isSafeInteger(chunk.bytes) ||
			(chunk.bytes as number) < 0 ||
			!Number.isSafeInteger(chunk.units) ||
			(chunk.units as number) < 0
		)
			return false;
	}
	return true;
}

async function hasSink(dir: string) {
	try {
		if ((await stat(join(dir, "sink-fallback"))).isFile()) return false;
	} catch {}
	try {
		return (await stat(join(dir, "sink.mjs"))).isFile();
	} catch {
		return false;
	}
}

async function readSinkManifest(dir: string): Promise<SinkManifest | undefined> {
	let raw: string;
	try {
		raw = await readFile(join(dir, "sink.json"), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new Error("Herdr run output state is corrupt");
	}
	if (!validSinkManifest(parsed)) throw new Error("Herdr run output state is corrupt");
	return parsed;
}

/** Read the retained chunks named by one manifest snapshot; retry when a concurrent drop removed an old chunk. */
async function readSink(dir: string): Promise<{ readonly manifest: SinkManifest; readonly text: string } | undefined> {
	if (!(await hasSink(dir))) return undefined;
	for (let attempt = 0; attempt < 6; attempt += 1) {
		let manifest: SinkManifest | undefined;
		try {
			manifest = await readSinkManifest(dir);
		} catch (error) {
			if (attempt === 5) throw error;
			await delay(15);
			continue;
		}
		if (!manifest) {
			if (attempt < 5) {
				await delay(15);
				continue;
			}
			return undefined;
		}
		const buffers: Buffer[] = [];
		let retry = false;
		for (const chunk of manifest.chunks) {
			let handle: FileHandle;
			try {
				handle = await open(join(dir, "chunks", chunk.name), "r");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") {
					retry = true;
					break;
				}
				throw error;
			}
			try {
				const buffer = Buffer.alloc(chunk.bytes);
				if (chunk.bytes > 0) {
					const { bytesRead } = await handle.read(buffer, 0, chunk.bytes, 0);
					if (bytesRead < chunk.bytes) {
						retry = true;
						break;
					}
				}
				buffers.push(buffer);
			} finally {
				await handle.close();
			}
		}
		if (retry) {
			if (attempt < 5) {
				await delay(15);
				continue;
			}
			throw new Error("Herdr run output chunks are unavailable");
		}
		return { manifest, text: Buffer.concat(buffers).toString("utf8") };
	}
	return undefined;
}

async function waitSink(dir: string, timeoutMs = 1500) {
	if (!(await hasSink(dir))) return;
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const manifest = await readSinkManifest(dir).catch(() => undefined);
		if (manifest && (manifest.complete || manifest.error)) return;
		if (Date.now() >= deadline) return;
		await delay(20);
	}
}

/** A timed-out collection still benefits from waiting briefly for the sink to start and flush what was written. */
async function waitSinkReady(dir: string, timeoutMs = 500) {
	if (!(await hasSink(dir))) return;
	const ready = join(dir, "sink.ready");
	const deadline = Date.now() + timeoutMs;
	let exists = await stat(ready)
		.then(() => true)
		.catch(() => false);
	while (!exists && Date.now() < deadline) {
		await delay(10);
		exists = await stat(ready)
			.then(() => true)
			.catch(() => false);
	}
	if (exists) await delay(20);
}

async function ownsSinkPid(dir: string): Promise<number | undefined> {
	if (process.platform !== "linux") return;
	const pid = (await optional(join(dir, "sink.pid"))).trim();
	if (!/^[1-9]\d*$/.test(pid)) return;
	try {
		const cmdline = (await readFile(`/proc/${pid}/cmdline`)).toString("utf8");
		if (cmdline.includes(join(dir, "sink.mjs"))) return Number(pid);
	} catch {}
}

/** Stop a sink that is being abandoned or whose shell is closing; a completed sink is left draining its FIFO. */
async function stopSink(dir: string) {
	const pid = await ownsSinkPid(dir);
	if (pid === undefined) return;
	const owns = async () => (await ownsSinkPid(dir)) === pid;
	try {
		process.kill(pid, "SIGTERM");
	} catch {
		return;
	}
	for (let i = 0; i < 5; i += 1) {
		await delay(20);
		if (!(await owns())) return;
	}
	try {
		process.kill(pid, "SIGKILL");
	} catch {}
}

/** Finalize the manifest before removing the run folder; a completed sink keeps draining late background writes. */
async function settleSinkForRelease(dir: string) {
	await closeReader(dir);
	if (!(await hasSink(dir))) {
		await stopSink(dir);
		return;
	}
	let manifest = await readSinkManifest(dir).catch(() => undefined);
	if (!manifest?.complete) {
		const pid = await ownsSinkPid(dir);
		if (pid !== undefined) {
			try {
				process.kill(pid, "SIGUSR2");
			} catch {}
		}
		for (let i = 0; i < 30 && !manifest?.complete; i += 1) {
			await delay(10);
			manifest = await readSinkManifest(dir).catch(() => undefined);
		}
	}
	if (!manifest?.complete) await stopSink(dir);
}

/** Stop any still-running output sinks under a shell's private state directory (used before deleting it). */
export async function stopShellSinks(root: string) {
	for (const entry of await readdir(root).catch(() => [] as string[])) {
		if (!entry.startsWith("run-")) continue;
		const dir = join(root, entry);
		await closeReader(dir);
		await stopSink(dir);
	}
}

async function hasOutputArtifacts(dir: string) {
	for (const name of ["output", "sink.json", "chunks"]) {
		if (await stat(join(dir, name)).catch(() => undefined)) return true;
	}
	return false;
}

// Legacy direct-output reader for pending runs created before bounded output capture, or by older workers.
const prefixes = new Map<string, { ino: number; offset: number; units: number }>();
async function readLegacyOutput(dir: string) {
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

async function readOutput(
	dir: string,
	final = false,
): Promise<{ output: string; skipped: number; truncated?: boolean }> {
	const sink = await readSink(dir);
	if (sink) {
		const { manifest, text } = sink;
		const kept = truncateTail(text, LIMIT);
		const truncated = manifest.droppedUnits > 0 || Boolean(manifest.error) || (final && !manifest.complete);
		return {
			output: stripAnsi(kept.text).replace(/\r\n/g, "\n"),
			skipped: manifest.droppedUnits + kept.skipped,
			...(truncated ? { truncated: true } : {}),
		};
	}
	return readLegacyOutput(dir);
}

// Read the retained tail directly so polling a long-running command costs a bounded amount of I/O.
async function preview(dir: string) {
	if (await hasSink(dir)) {
		const doneStatus = await status(dir);
		if (doneStatus !== null) await waitSink(dir, 1000);
		const sink = await readSink(dir);
		if (!sink) return { output: "", skipped: 0 };
		const { manifest, text } = sink;
		const full = Buffer.from(text, "utf8");
		const length = Math.min(full.length, 12_000);
		const start = full.length - length;
		let offset = 0;
		while (offset < length && (full[start + offset]! & 0xc0) === 0x80) offset++;
		const returnedBytes = length - offset;
		const truncated =
			manifest.droppedBytes > 0 || Boolean(manifest.error) || (doneStatus !== null && !manifest.complete);
		return {
			output: stripAnsi(full.subarray(start + offset).toString("utf8")).replace(/\r\n/g, "\n"),
			skipped: Math.max(0, manifest.totalBytes - returnedBytes),
			...(truncated ? { truncated: true } : {}),
		};
	}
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
	const streams = await Promise.all([1, 2].map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")));
	if (streams.some((target) => target === join(dir, "pipe"))) return true;
	const targets = await Promise.all(["pipe", "output"].map((name) => stat(join(dir, name)).catch(() => undefined)));
	const present = targets.filter((target): target is NonNullable<typeof target> => target !== undefined);
	if (present.length === 0) return false;
	const descriptors = await Promise.all([1, 2].map((fd) => stat(`/proc/${pid}/fd/${fd}`).catch(() => undefined)));
	return descriptors.some(
		(stream) =>
			stream !== undefined && present.some((target) => stream.ino === target.ino && stream.dev === target.dev),
	);
}

/** A status file, an unrelated PID or an old run id must never authorize terminal input. */
export async function interruptibleRun(pane: HerdrPane, runId: string) {
	if (
		process.platform !== "linux" ||
		activeEnv().PI_HERDR_MACHINE?.trim() ||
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
	if (!pane.terminal_id || !pane.tokens?.pi_roam_session || !pane.tokens.pi_roam_shell) return [];
	if (activeEnv().PI_HERDR_MACHINE?.trim()) return remoteRecentRuns(pane);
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
	if (!pane.terminal_id || !pane.tokens?.pi_roam_session || !pane.tokens.pi_roam_shell) return;
	if (activeEnv().PI_HERDR_MACHINE?.trim()) return remoteLatestRunSummary(pane);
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
	await waitSink(dir, 300);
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

async function closeReader(dir: string) {
	const reader = readers.get(dir);
	if (!reader) return;
	readers.delete(dir);
	await reader.close().catch(() => {});
}

/** The worker keeps a nonblocking reader open only until the sink reports ready or falls back to direct output. */
async function watchReader(dir: string, reader: FileHandle) {
	for (let i = 0; i < 100; i += 1) {
		if (readers.get(dir) !== reader) return;
		const ready = await stat(join(dir, "sink.ready"))
			.then(() => true)
			.catch(() => false);
		const fallback = await stat(join(dir, "sink-fallback"))
			.then(() => true)
			.catch(() => false);
		if (ready || fallback) {
			if (readers.get(dir) === reader) {
				readers.delete(dir);
				await reader.close().catch(() => {});
			}
			return;
		}
		await delay(50);
	}
}

async function release(root: string, dir: string) {
	prefixes.delete(dir);
	await settleSinkForRelease(dir);
	await rm(join(root, "pending"), { force: true });
	await rm(dir, { recursive: true, force: true });
}

async function start(root: string, command: string, submit: (line: string) => Promise<void>, conversation?: string) {
	if (command.includes("\0")) throw new Error("NUL in shell command");
	const dir = await mkdtemp(join(root, "run-"));
	try {
		await writeFile(join(dir, "command"), `${command.replaceAll("\r\n", "\n")}\n`, { mode: 0o600 });
		if (conversation) await writeFile(join(dir, "conversation"), conversation, { mode: 0o600 });
		await writeFile(join(dir, "sink.mjs"), OUTPUT_SINK_SOURCE, { mode: 0o600 });
		await makeFifo(join(dir, "pipe"));
		const reader = await open(join(dir, "pipe"), constants.O_RDONLY | constants.O_NONBLOCK);
		readers.set(dir, reader);
		await writeFile(join(dir, "launch"), `${runBlock(dir)}\n`, { mode: 0o600 });
		// Publish a complete id or nothing, even if a worker dies during the write. Never overwrite another launch.
		await writeFile(join(dir, "id"), basename(dir), { mode: 0o600 });
		await link(join(dir, "id"), join(root, "pending"));
	} catch (error) {
		await closeReader(dir);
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
	const reader = readers.get(dir);
	if (reader) void watchReader(dir, reader);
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
		(await hasOutputArtifacts(dir))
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
	if (timedOut) await waitSinkReady(dir);
	else await waitSink(dir, interrupted && exitCode === null ? 150 : 1500);
	const output = await readOutput(dir, !timedOut);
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
