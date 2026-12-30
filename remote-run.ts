// Remote commands in a Herdr shell reached through the official `herdr --machine <profile>` API.
// No local file is shared with the remote shell: the command is uploaded in bounded base64 chunks through pane input,
// executes at most once behind an atomic remote `mkdir` claim, keeps its output in the remote shell's private tmp
// folder, and its result is fetched back over `pane read` in bounded chunks and kept in Pi's private local store.
// A timeout only stops waiting. A disconnect never becomes success and never resubmits an uncertain command: an
// unconfirmed submission is left pending and collect only observes the completion marker, so even a lost remote claim
// or cleared screen can never cause a second execution.
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HerdrError, herdr, herdrPrefix } from "./herdr-cli.ts";
import { activeEnv } from "./herdr-scope.ts";
import { InputRejectedError, sendPaneInput } from "./pane-input.ts";
import { stripAnsi, truncateTail } from "./shell.ts";
import { checkPrivateDirectory, shellKey } from "./shell-key.ts";
import { withShellOpenLock } from "./shell-open-lock.ts";
import type { HerdrPane, RunInfo } from "./types.ts";

const active = new Set<string>();
const RUN_ID = /^run-[a-zA-Z0-9]{1,64}$/;
const OUTPUT_LIMIT = 64_000;
const PREVIEW_LIMIT = 12_000;
const FETCH_BYTES = 6_000;
const FETCH_MAX = 262_144;
const UPLOAD_CHARS = 2_800;
const ACK_MS = 20_000;
const HISTORY_LIMIT = 8;

type RemoteState = "submitting" | "running" | "ready" | "completed" | "interrupted" | "exited" | "unknown";

export type RemoteRecord = {
	readonly id: string;
	readonly command: string;
	readonly targetHash: string;
	readonly identity: string;
	readonly conversation?: string;
	readonly startedAt: number;
	finishedAt?: number;
	submitted: boolean;
	state: RemoteState;
	exitCode: number | null;
	outputSize?: number;
	skipped?: number;
	preview?: string;
	discarded?: boolean;
	markerToken: string;
	markerTail: string;
};

type RunResult = {
	readonly runId: string;
	readonly exitCode: number | null;
	readonly timedOut: boolean;
	readonly interrupted: boolean;
	readonly exited: boolean;
	readonly output: string;
	readonly skipped: number;
};

/** Private local state folder for the remote runs of one target-scoped shell. */
export function remoteRunRoot(pane: Pick<HerdrPane, "pane_id" | "terminal_id" | "tokens">): string {
	return join(tmpdir(), `pi-herdr-remote-${shellKey(pane)}`);
}

async function ensureRoot(pane: HerdrPane): Promise<string> {
	const root = remoteRunRoot(pane);
	await mkdir(root, { mode: 0o700, recursive: true });
	await checkPrivateDirectory(root);
	return root;
}

async function optional(path: string): Promise<string> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
		throw error;
	}
}

async function writeAtomic(path: string, value: unknown) {
	const staging = `${path}.${randomBytes(6).toString("hex")}.tmp`;
	try {
		await writeFile(staging, JSON.stringify(value), { mode: 0o600 });
		await rename(staging, path);
	} catch (error) {
		await rm(staging, { force: true }).catch(() => {});
		throw error;
	}
}

async function writePending(root: string, runId: string) {
	const path = join(root, "pending");
	const staging = `${path}.${randomBytes(6).toString("hex")}.tmp`;
	try {
		await writeFile(staging, runId, { mode: 0o600 });
		await rename(staging, path);
	} catch (error) {
		await rm(staging, { force: true }).catch(() => {});
		throw error;
	}
}

function quote(value: string): string {
	if (/[\r\n\0]/.test(value)) throw new Error("herdr: unsupported remote path");
	return `'${value.replaceAll("'", "'\\''")}'`;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A stable target identity hash from the active Herdr prefix; a cleanup never crosses targets. */
function remoteTargetHash(): string {
	return createHash("sha256").update(JSON.stringify(herdrPrefix())).digest("hex").slice(0, 24);
}

/** The deterministic private remote directory of one shell/run; no local path is ever sent as the working folder. */
function remoteRunDirectory(runId: string): { readonly base: string; readonly run: string } {
	const base = `/tmp/pi-roam-herdr-${remoteTargetHash()}`;
	return { base, run: `${base}/${runId}` };
}

function recordPath(root: string, runId: string) {
	return join(root, `${runId}.json`);
}

async function loadRecord(root: string, runId: string): Promise<RemoteRecord> {
	const raw = await optional(recordPath(root, runId));
	if (!raw) throw new Error("herdr: remote run record is missing");
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw new Error("herdr: remote run record is corrupt");
	}
	if (!value || typeof value !== "object") throw new Error("herdr: remote run record is corrupt");
	return value as RemoteRecord;
}

async function pendingId(root: string): Promise<string> {
	const id = (await optional(join(root, "pending"))).trim();
	if (id && !RUN_ID.test(id)) throw new Error("herdr: invalid remote shell state");
	return id;
}

async function history(root: string): Promise<RunInfo[]> {
	if (activeEnv().PI_HERDR_HISTORY === "0") return [];
	const raw = await optional(join(root, "history.json"));
	if (!raw) return [];
	try {
		const value = JSON.parse(raw);
		return Array.isArray(value) ? (value as RunInfo[]).slice(0, HISTORY_LIMIT) : [];
	} catch {
		return [];
	}
}

async function archive(root: string, record: RemoteRecord, output: string, skipped: number, discarded = false) {
	if (activeEnv().PI_HERDR_HISTORY === "0") return;
	const preview = truncateTail(output, PREVIEW_LIMIT).text;
	const state: RunInfo["state"] = record.exitCode === 130 ? "interrupted" : "completed";
	const stored: RunInfo = {
		id: record.id,
		command: record.command,
		...(record.conversation ? { conversation: record.conversation } : {}),
		state,
		startedAt: record.startedAt,
		...(record.finishedAt === undefined ? {} : { finishedAt: record.finishedAt }),
		exitCode: record.exitCode,
		output: preview,
		skipped,
		...(discarded ? { discarded: true } : {}),
	};
	const saved = (await history(root)).filter((item) => item.id !== record.id);
	await writeAtomic(join(root, "history.json"), [stored, ...saved].slice(0, HISTORY_LIMIT));
}

async function release(root: string, runId: string) {
	await rm(join(root, "pending"), { force: true });
	await rm(recordPath(root, runId), { force: true });
}

async function sendLine(pane: HerdrPane, session: string, shell: string, line: string) {
	await sendPaneInput({ pane: pane.pane_id, text: line, keys: ["enter"] }, pane.terminal_id, { session, shell });
}

async function readPane(pane: HerdrPane, lines: number): Promise<string> {
	const text = await herdr(["pane", "read", pane.pane_id, "--source", "recent-unwrapped", "--lines", String(lines)], {
		timeoutMs: 10_000,
	});
	return stripAnsi(typeof text === "string" ? text : "");
}

async function waitOutput(pane: HerdrPane, token: string, timeoutMs: number): Promise<boolean> {
	try {
		await herdr(
			[
				"pane",
				"wait-output",
				pane.pane_id,
				"--match",
				token,
				"--timeout",
				String(Math.max(1, Math.floor(timeoutMs))),
			],
			{
				timeoutMs: timeoutMs + 10_000,
			},
		);
		return true;
	} catch (error) {
		if (
			error instanceof HerdrError &&
			error.code === "timeout" &&
			/timed out waiting for output match/i.test(error.message)
		)
			return false;
		throw error;
	}
}

async function markerStatus(pane: HerdrPane, token: string, timeoutMs: number): Promise<string | undefined> {
	if (!(await waitOutput(pane, token, timeoutMs))) return undefined;
	const text = await readPane(pane, 80);
	const matches = [...text.matchAll(new RegExp(`${escapeRegExp(token)}\\s+([A-Za-z0-9_-]+)`, "g"))];
	return matches.at(-1)?.[1];
}

function parseCompletion(text: string, token: string): { exitCode: number; size: number } | undefined {
	const match = [...text.matchAll(new RegExp(`${escapeRegExp(token)}\\s+(-?\\d+)\\s+(\\d+)`, "g"))].at(-1);
	if (!match) return undefined;
	const exitCode = Number(match[1]);
	const size = Number(match[2]);
	if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255 || !Number.isSafeInteger(size) || size < 0)
		return undefined;
	return { exitCode, size };
}

function mainLine(record: RemoteRecord): string {
	const { base, run } = remoteRunDirectory(record.id);
	const qb = quote(base);
	const qr = quote(run);
	const statusTail = `${record.id}_${record.markerTail}`;
	return [
		"umask 077;",
		`mkdir -p ${qb} ${qr} && chmod 700 ${qb} ${qr};`,
		`if mkdir ${qr}/claim 2>/dev/null; then`,
		`if cat ${qr}/c-* | base64 -d > ${qr}/cmd 2>${qr}/decode.err; then`,
		`{ eval "$(cat ${qr}/cmd)"; } > ${qr}/output 2>&1; __pi_c=$?;`,
		`else printf '%s\\n' 'cannot decode command' > ${qr}/output; __pi_c=125; fi;`,
		`printf '%s\\n' "$__pi_c" > ${qr}/status;`,
		`rm -f ${qr}/c-* ${qr}/cmd ${qr}/decode.err;`,
		`__pi_s=$(wc -c < ${qr}/output | tr -d ' ');`,
		`printf '%s%s %s %s\\n' 'PIH_END_' ${quote(statusTail)} "$__pi_c" "$__pi_s";`,
		"else",
		`if [ -f ${qr}/status ]; then`,
		`__pi_c=$(cat ${qr}/status); __pi_s=$(wc -c < ${qr}/output | tr -d ' ');`,
		`printf '%s%s %s %s\\n' 'PIH_END_' ${quote(statusTail)} "$__pi_c" "$__pi_s";`,
		`else printf '%s%s\\n' 'PIH_CLAIMED_' ${quote(statusTail)}; fi;`,
		"fi",
	].join(" ");
}

async function uploadCommand(pane: HerdrPane, session: string, shell: string, record: RemoteRecord, command: string) {
	const { base, run } = remoteRunDirectory(record.id);
	const ack = randomBytes(8).toString("hex");
	const prepValue = `${ack}-prep`;
	const prepToken = `PIH_PREP_${prepValue}`;
	const expected = `${record.targetHash}:${record.id}:${record.identity}`;
	await sendLine(
		pane,
		session,
		shell,
		`umask 077; if [ -L ${quote(base)} ] || [ -L ${quote(run)} ] || [ -e ${quote(run)} ]; then printf '%s%s %s\\n' 'PIH_PREP_' ${quote(prepValue)} 'refused'; else mkdir -p ${quote(base)} ${quote(run)} && chmod 700 ${quote(base)} ${quote(run)} && printf '%s' ${quote(expected)} > ${quote(`${run}/meta`)} && printf '%s%s %s\\n' 'PIH_PREP_' ${quote(prepValue)} 'ok'; fi`,
	);
	const prepStatus = await markerStatus(pane, prepToken, ACK_MS);
	if (prepStatus === undefined)
		throw new Error("herdr: remote shell did not acknowledge preparation; the command was not started");
	if (prepStatus !== "ok")
		throw new Error(
			"herdr: remote run directory already exists or is unsafe; refusing to overwrite another identity",
		);
	const encoded = Buffer.from(command, "utf8").toString("base64");
	const chunks: string[] = [];
	for (let index = 0; index < encoded.length; index += UPLOAD_CHARS)
		chunks.push(encoded.slice(index, index + UPLOAD_CHARS));
	for (const [index, part] of chunks.entries()) {
		const name = `c-${String(index).padStart(3, "0")}`;
		const value = `${ack}-u${index}`;
		const token = `PIH_ACK_${value}`;
		await sendLine(
			pane,
			session,
			shell,
			`printf '%s' ${quote(part)} > ${quote(`${run}/${name}`)} && printf '%s%s\\n' 'PIH_ACK_' ${quote(value)}`,
		);
		if (!(await waitOutput(pane, token, ACK_MS)))
			throw new Error("herdr: remote shell did not acknowledge command upload; the command was not started");
	}
}

function parseChunk(text: string, begin: string, end: string): string | undefined {
	const re = new RegExp(
		`(?:^|\\n)${escapeRegExp(begin)}\\r?\\n([\\s\\S]*?)\\r?\\n?${escapeRegExp(end)}(?=\\r?\\n|$)`,
		"g",
	);
	return [...text.matchAll(re)].at(-1)?.[1];
}

async function fetchOutput(
	pane: HerdrPane,
	session: string,
	shell: string,
	record: RemoteRecord,
): Promise<{ readonly output: string; readonly skipped: number }> {
	const size = record.outputSize ?? 0;
	if (size === 0) return { output: "", skipped: 0 };
	const { run } = remoteRunDirectory(record.id);
	const keep = Math.min(size, FETCH_MAX);
	const start = size - keep;
	const pieces: Buffer[] = [];
	let fetched = 0;
	const nonce = randomBytes(8).toString("hex");
	for (let index = 0; fetched < keep; index++) {
		const offset = start + fetched;
		const count = Math.min(FETCH_BYTES, keep - fetched);
		const value = `${nonce}-${index}`;
		const begin = `PIH_B_${value}`;
		const end = `PIH_E_${value}`;
		const line = [
			`printf '%s%s\\n' 'PIH_B_' ${quote(value)};`,
			`tail -c +${offset + 1} ${quote(`${run}/output`)} | head -c ${count} | base64;`,
			`printf '%s%s\\n' 'PIH_E_' ${quote(value)}`,
		].join(" ");
		await sendLine(pane, session, shell, line);
		if (!(await waitOutput(pane, end, ACK_MS)))
			throw new Error("herdr: remote output fetch timed out; the command was not repeated; retry collect");
		const text = await readPane(pane, 600);
		const content = parseChunk(text, begin, end);
		if (content === undefined)
			throw new Error(
				"herdr: remote output chunk markers were missing; the command was not repeated; retry collect",
			);
		const b64 = content.replace(/\s+/g, "");
		if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0)
			throw new Error(
				"herdr: remote output chunk was not valid base64; the command was not repeated; retry collect",
			);
		const bytes = Buffer.from(b64, "base64");
		if (bytes.length !== count)
			throw new Error(
				`herdr: remote output chunk was ${bytes.length} bytes instead of ${count}; the command was not repeated; retry collect`,
			);
		pieces.push(bytes);
		fetched += count;
	}
	const decoded = Buffer.concat(pieces).toString("utf8");
	const clean = stripAnsi(decoded).replace(/\r\n/g, "\n");
	const tail = truncateTail(clean, OUTPUT_LIMIT);
	const omittedBefore = size - keep;
	return { output: tail.text, skipped: omittedBefore + tail.skipped };
}

function toRunInfo(record: RemoteRecord, pending: boolean): RunInfo {
	const state: RunInfo["state"] =
		record.state === "submitting"
			? "pending"
			: record.state === "running" || record.state === "ready" || record.state === "unknown"
				? record.state
				: record.exitCode === 130
					? "interrupted"
					: record.exitCode === null
						? "unknown"
						: "ready";
	return {
		id: record.id,
		command: record.command,
		...(record.conversation ? { conversation: record.conversation } : {}),
		state,
		startedAt: record.startedAt,
		...(record.finishedAt === undefined ? {} : { finishedAt: record.finishedAt }),
		exitCode: record.exitCode,
		output: record.preview ?? "",
		skipped: record.skipped ?? 0,
		...(pending ? { uncollected: true } : {}),
		...(record.discarded ? { discarded: true } : {}),
	};
}

/** Recent remote runs for this target-scoped shell (pending first, then history). */
export async function remoteRecentRuns(pane: HerdrPane): Promise<RunInfo[]> {
	const root = remoteRunRoot(pane);
	try {
		await checkPrivateDirectory(root);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	const id = await pendingId(root);
	const current = id
		? await loadRecord(root, id)
				.then((record) => toRunInfo(record, true))
				.catch(() => undefined)
		: undefined;
	const saved = await history(root);
	return current ? [current, ...saved.filter((item) => item.id !== current.id)].slice(0, HISTORY_LIMIT) : saved;
}

/** Latest remote run metadata without output, matching the local runner's owner summary. */
export async function remoteLatestRunSummary(pane: HerdrPane) {
	const root = remoteRunRoot(pane);
	try {
		await checkPrivateDirectory(root);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
	const id = await pendingId(root);
	if (id) {
		const record = await loadRecord(root, id).catch(() => undefined);
		if (record) {
			const info = toRunInfo(record, true);
			return {
				id: info.id,
				state: info.state,
				startedAt: info.startedAt,
				...(info.finishedAt === undefined ? {} : { finishedAt: info.finishedAt }),
				exitCode: info.exitCode,
				uncollected: true,
				...(info.conversation ? { conversation: info.conversation } : {}),
			};
		}
	}
	const first = (await history(root))[0];
	if (!first) return undefined;
	return {
		id: first.id,
		state: first.state,
		startedAt: first.startedAt,
		...(first.finishedAt === undefined ? {} : { finishedAt: first.finishedAt }),
		exitCode: first.exitCode,
		...(first.discarded ? { discarded: true } : {}),
		...(first.conversation ? { conversation: first.conversation } : {}),
	};
}

/** Rejects a cleanup for another target, an invalid run ID or an old record without its identity. */
export type RemoteCleanupIdentity = { readonly id: string; readonly targetHash?: unknown; readonly identity?: unknown };
export function assertCleanupTarget(record: RemoteCleanupIdentity): void {
	if (typeof record.id !== "string" || !RUN_ID.test(record.id))
		throw new Error("herdr: refusing remote cleanup with an invalid run ID");
	if (typeof record.targetHash !== "string" || record.targetHash !== remoteTargetHash())
		throw new Error("herdr: refusing remote cleanup for a different Herdr target or an old identity");
	if (typeof record.identity !== "string" || !/^[a-f0-9]{16,64}$/.test(record.identity))
		throw new Error("herdr: refusing remote cleanup without a valid run identity");
}

/** Removes only the confirmed run's output/uploads after local persistence; the atomic claim and meta stay. */
export async function cleanupRemoteRun(
	pane: HerdrPane,
	session: string,
	shell: string,
	record: RemoteRecord,
): Promise<void> {
	assertCleanupTarget(record);
	const { base, run } = remoteRunDirectory(record.id);
	const qb = quote(base);
	const qr = quote(run);
	const nonce = randomBytes(8).toString("hex");
	const token = `PIH_CLEAN_DONE_${nonce}`;
	const expected = `${record.targetHash}:${record.id}:${record.identity}`;
	const meta = quote(`${run}/meta`);
	const files = [`${run}/output`, `${run}/status`, `${run}/cmd`, `${run}/decode.err`].map(quote).join(" ");
	const chunks = `${quote(`${run}/c-`)}*`;
	const line = [
		`if [ -d ${qr} ] && [ ! -L ${qb} ] && [ ! -L ${qr} ] && [ -f ${meta} ] && [ ! -L ${meta} ] && [ "$(cat ${meta})" = ${quote(expected)} ]; then`,
		`rm -f ${files} ${chunks};`,
		`printf '%s%s %s\\n' 'PIH_CLEAN_DONE_' ${quote(nonce)} 'ok';`,
		`else printf '%s%s %s\\n' 'PIH_CLEAN_DONE_' ${quote(nonce)} 'refused'; fi`,
	].join(" ");
	await sendLine(pane, session, shell, line);
	const status = await markerStatus(pane, token, ACK_MS);
	if (status === undefined)
		throw new Error("herdr: remote cleanup was not confirmed; nothing was repeated or deleted by this plugin");
	if (status !== "ok") throw new Error("herdr: remote cleanup refused the target identity; nothing was deleted");
}

async function persistAndFinish(
	root: string,
	pane: HerdrPane,
	session: string,
	shell: string,
	record: RemoteRecord,
	fetched: { readonly output: string; readonly skipped: number },
): Promise<RunResult> {
	let persisted = false;
	try {
		await archive(root, record, fetched.output, fetched.skipped);
		persisted = true;
	} catch {
		persisted = false;
	}
	await release(root, record.id);
	if (persisted) await cleanupRemoteRun(pane, session, shell, record).catch(() => {});
	return {
		runId: record.id,
		exitCode: record.exitCode,
		timedOut: false,
		interrupted: record.exitCode === 130,
		exited: false,
		output: fetched.output,
		skipped: fetched.skipped,
	};
}

async function finishRuns(
	root: string,
	pane: HerdrPane,
	session: string,
	shell: string,
	record: RemoteRecord,
	timeoutMs: number,
): Promise<RunResult> {
	const token = record.markerToken;
	const done = await waitOutput(pane, token, timeoutMs);
	if (!done) return timedOut(record);
	const text = await readPane(pane, 160);
	const completed = parseCompletion(text, token);
	if (!completed)
		throw new Error("herdr: remote completion marker was not readable; the command was not repeated; retry collect");
	record.exitCode = completed.exitCode;
	record.outputSize = completed.size;
	record.finishedAt = Date.now();
	record.state = "ready";
	record.submitted = true;
	await writeAtomic(recordPath(root, record.id), record);
	const fetched = await fetchOutput(pane, session, shell, record);
	record.preview = truncateTail(fetched.output, PREVIEW_LIMIT).text;
	record.skipped = fetched.skipped;
	return persistAndFinish(root, pane, session, shell, record, fetched);
}

function timedOut(record: RemoteRecord): RunResult {
	return {
		runId: record.id,
		exitCode: null,
		timedOut: true,
		interrupted: false,
		exited: false,
		output: record.preview ?? "",
		skipped: record.skipped ?? 0,
	};
}

export type RemoteRunInput = {
	readonly pane: HerdrPane;
	readonly session: string;
	readonly shell: string;
	readonly command?: string;
	readonly collectId?: string;
	readonly timeoutMs: number;
	readonly conversation?: string;
};

/** Runs a new remote command, or waits for/collects one by ID in the same target-scoped shell. */
export async function remoteRunCommand(input: RemoteRunInput): Promise<RunResult> {
	const { pane, session, shell, command, collectId, timeoutMs, conversation } = input;
	if (!pane.terminal_id) throw new Error("herdr: remote runs require a stable terminal ID");
	if (command?.includes("\0")) throw new Error("herdr: NUL in shell command");
	if (collectId !== undefined && !RUN_ID.test(collectId)) throw new Error("herdr: invalid remote run ID");
	const root = await ensureRoot(pane);
	if (active.has(root)) throw new Error("herdr: remote shell is busy running another command");
	active.add(root);
	try {
		return await withShellOpenLock(`remote-run/${root}`, async () => {
			const previous = await pendingId(root);
			if (command !== undefined) {
				if (previous) {
					const old = await loadRecord(root, previous).catch(() => undefined);
					const confirmed = old?.state === "ready" && old.exitCode !== null;
					throw new Error(
						confirmed
							? `Herdr remote run ${previous} has an uncollected result. Use run({shell:"${shell}",collect:"${previous}"}) before starting a new command.`
							: `Herdr remote run ${previous} is unconfirmed or running. Use run({shell:"${shell}",collect:"${previous}"}) to inspect before starting a new command.`,
					);
				}
				const runId = `run-${randomBytes(12).toString("hex")}`;
				const nonce = randomBytes(8).toString("hex");
				const markerToken = `PIH_END_${runId}_${nonce}`;
				const record: RemoteRecord = {
					id: runId,
					command: command,
					targetHash: remoteTargetHash(),
					identity: randomBytes(8).toString("hex"),
					...(conversation ? { conversation } : {}),
					startedAt: Date.now(),
					submitted: false,
					state: "submitting",
					exitCode: null,
					markerToken,
					markerTail: nonce,
				};
				await uploadCommand(pane, session, shell, record, command);
				await writeAtomic(recordPath(root, runId), record);
				await writePending(root, runId);
				try {
					await sendLine(pane, session, shell, mainLine(record));
				} catch (error) {
					if (error instanceof InputRejectedError) {
						// Refused before the CLI saw the submission: nothing ran and the remote claim was not made.
						await release(root, runId).catch(() => {});
						throw error;
					}
					// Admission is uncertain. Keep the record pending; collect only observes the completion marker and
					// never resubmits the command, even if the remote claim is later missing.
					throw error;
				}
				record.submitted = true;
				record.state = "running";
				await writeAtomic(recordPath(root, runId), record);
				return await finishRuns(root, pane, session, shell, record, timeoutMs);
			}
			if (!previous) throw new Error("herdr: no pending remote Herdr command to collect");
			if (collectId !== undefined && previous !== collectId)
				throw new Error(`herdr: no pending remote Herdr command matching ${collectId} in this shell`);
			const record = await loadRecord(root, previous);
			if (collectId === undefined && record.conversation && record.conversation !== conversation)
				throw new Error(
					"herdr: pending remote run belongs to another conversation; verify its ID with list and pass collect explicitly",
				);
			if (record.state === "submitting" || record.state === "running") {
				return await finishRuns(root, pane, session, shell, record, timeoutMs);
			}
			if (record.state === "ready" && record.exitCode !== null) {
				const fetched = await fetchOutput(pane, session, shell, record);
				record.preview = truncateTail(fetched.output, PREVIEW_LIMIT).text;
				record.skipped = fetched.skipped;
				return persistAndFinish(root, pane, session, shell, record, fetched);
			}
			throw new Error("herdr: remote run state is unknown; inspect the pane before retrying");
		});
	} finally {
		active.delete(root);
	}
}

/** Explicitly discards a confirmed finished remote run without fetching its full output; never repeats the command. */
export async function remoteDiscardPending(
	root: string,
	runId: string,
	conversation: string | null,
	withVerifiedShell: (commit: () => Promise<void>) => Promise<void>,
): Promise<{ readonly record: RemoteRecord; readonly persisted: boolean }> {
	if (!RUN_ID.test(runId)) throw new Error("Invalid Herdr run ID");
	async function verify() {
		await checkPrivateDirectory(root);
		if ((await pendingId(root)) !== runId) throw new Error("No pending Herdr command matching this run ID");
		const record = await loadRecord(root, runId);
		if ((record.conversation || null) !== conversation)
			throw new Error("Cannot discard a result from another conversation");
		if (record.exitCode === null || record.state !== "ready")
			throw new Error("Cannot discard without a confirmed exit status. Inspect the run or collect by ID.");
		return record;
	}
	await verify();
	let saved: RemoteRecord | undefined;
	let persisted = false;
	await withShellOpenLock(`remote-run/${root}`, () =>
		withVerifiedShell(async () => {
			const record = await verify();
			saved = record;
			try {
				await archive(root, record, record.preview ?? "", record.skipped ?? 0, true);
				persisted = true;
			} catch {
				persisted = false;
			}
			await release(root, record.id);
		}),
	);
	if (!saved) throw new Error("herdr: remote discard did not confirm the run");
	return { record: saved, persisted };
}

/** Removes the private local remote-run state of a shell whose pane is being closed. */
export async function clearRemoteState(pane: HerdrPane) {
	if (!activeEnv().PI_HERDR_MACHINE?.trim()) return;
	await rm(remoteRunRoot(pane), { recursive: true, force: true }).catch(() => {});
}
