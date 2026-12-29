// Owner-approved associations of live Herdr terminals with one Pi conversation. Shared by the owner page's server
// and session workers: a private file per Herdr target, updated under a cross-process lock, atomically replaced.
// Links are read-only towards Herdr and expire on their own; an optional prompt authorization is bound to a named
// live agent and to the terminal's foreground PID, both re-checked before an agent may prompt through it.

import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorText, herdr, herdrPrefix, herdrSnapshot } from "./herdr-cli.ts";
import { freshPane, PANE_ID } from "./identity.ts";
import { linkIdentity } from "./navigation.ts";
import { withShellOpenLock, withTerminalWriteLock } from "./shell-open-lock.ts";
import type { HerdrPane, TerminalLink } from "./types.ts";

/** A link expires at most 24 hours after it was made. */
export const LINK_TTL_MS = 24 * 60 * 60_000;
/** The store holds at most this many live links. */
export const MAX_LINKS = 256;
const MAX_FIELD = 1024;
const LOCK_KEY = "pi-herdr-link-store";

type StoredLink = TerminalLink & { readonly foregroundPid?: number };

type LinkRequest = {
	readonly action: "link" | "unlink";
	readonly session: string;
	readonly conversation: string;
	readonly terminal: string;
	readonly since?: number;
	readonly pane?: string;
	readonly agent?: string;
	readonly name?: string;
	readonly prompt?: boolean;
};

function validText(value: unknown, max = MAX_FIELD): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= max && !value.includes("\0");
}

function validOptional(value: unknown): value is string | undefined {
	if (value === undefined) return true;
	return validText(value, MAX_FIELD);
}

function parseRequest(body: unknown): LinkRequest {
	if (body === null || typeof body !== "object") throw new Error("herdr: invalid link request");
	const b = body as Record<string, unknown>;
	if (b.action !== "link" && b.action !== "unlink") throw new Error("herdr: invalid link action");
	if (!validText(b.session, 256)) throw new Error("herdr: invalid link session");
	if (!validText(b.conversation, 256)) throw new Error("herdr: invalid link conversation");
	if (!validText(b.terminal)) throw new Error("herdr: invalid link terminal");
	if (b.action === "unlink") {
		if (!Number.isSafeInteger(b.since) || (b.since as number) <= 0)
			throw new Error("herdr: unlink requires the link's since value");
		return {
			action: "unlink",
			session: b.session,
			conversation: b.conversation,
			terminal: b.terminal,
			since: b.since as number,
		};
	}
	if (!validText(b.pane, 128) || !PANE_ID.test(b.pane)) throw new Error("herdr: invalid link pane");
	if (!validOptional(b.agent)) throw new Error("herdr: invalid link agent");
	if (!validOptional(b.name)) throw new Error("herdr: invalid link name");
	if (b.prompt !== undefined && typeof b.prompt !== "boolean") throw new Error("herdr: invalid link prompt flag");
	return {
		action: "link",
		session: b.session,
		conversation: b.conversation,
		terminal: b.terminal,
		pane: b.pane,
		...(b.agent === undefined ? {} : { agent: b.agent }),
		...(b.name === undefined ? {} : { name: b.name }),
		...(b.prompt === undefined ? {} : { prompt: b.prompt }),
	};
}

/** The owner-only directory for this Herdr target, shared by the server and every session worker. */
export async function linksDirectory(): Promise<string> {
	const key = createHash("sha256").update(JSON.stringify(herdrPrefix())).digest("hex").slice(0, 24);
	const dir = join(tmpdir(), `pi-herdr-links-${key}`);
	try {
		await mkdir(dir, { mode: 0o700 });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
	const info = await lstat(dir);
	if (info.isSymbolicLink() || !info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
		throw new Error("herdr: link directory is not a private directory");
	return dir;
}

function publicLink(link: StoredLink): TerminalLink {
	return {
		session: link.session,
		conversation: link.conversation,
		terminal: link.terminal,
		...(link.agent === undefined ? {} : { agent: link.agent }),
		...(link.name === undefined ? {} : { name: link.name }),
		since: link.since,
		...(link.prompt === true ? { prompt: true } : {}),
	};
}

function fresh(link: { readonly since: number }, now = Date.now()): boolean {
	return Number.isSafeInteger(link.since) && link.since > 0 && now - link.since < LINK_TTL_MS;
}

function parseStored(text: string): StoredLink[] {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new Error("herdr: link store is corrupt");
	}
	const raw = (value as { readonly links?: unknown })?.links;
	if (!Array.isArray(raw)) throw new Error("herdr: link store is corrupt");
	const links: StoredLink[] = [];
	for (const item of raw) {
		if (item === null || typeof item !== "object") continue;
		const link = item as Record<string, unknown>;
		if (
			!validText(link.session, 256) ||
			!validText(link.conversation, 256) ||
			!validText(link.terminal) ||
			!Number.isSafeInteger(link.since) ||
			(link.since as number) <= 0 ||
			!validOptional(link.agent) ||
			!validOptional(link.name) ||
			(link.prompt !== undefined && typeof link.prompt !== "boolean") ||
			(link.foregroundPid !== undefined &&
				(!Number.isSafeInteger(link.foregroundPid) || (link.foregroundPid as number) <= 0))
		)
			continue;
		links.push({
			session: link.session as string,
			conversation: link.conversation as string,
			terminal: link.terminal as string,
			...(link.agent === undefined ? {} : { agent: link.agent as string }),
			...(link.name === undefined ? {} : { name: link.name as string }),
			since: link.since as number,
			...(link.prompt === true ? { prompt: true } : {}),
			...(link.foregroundPid === undefined ? {} : { foregroundPid: link.foregroundPid as number }),
		});
	}
	return links;
}

async function loadStored(): Promise<StoredLink[]> {
	const file = join(await linksDirectory(), "links.json");
	let handle: FileHandle | undefined;
	try {
		handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw new Error(`herdr: cannot read the terminal link store (${errorText(error)})`);
	}
	try {
		const info = await handle.stat();
		if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
			throw new Error("herdr: the terminal link store is not a private file");
		return parseStored(await handle.readFile("utf8"));
	} finally {
		await handle?.close().catch(() => {});
	}
}

async function saveStored(links: readonly StoredLink[]): Promise<void> {
	const dir = await linksDirectory();
	const file = join(dir, "links.json");
	const staging = `${file}.${randomBytes(6).toString("hex")}.tmp`;
	let handle: FileHandle | undefined;
	try {
		handle = await open(staging, "wx", 0o600);
		await handle.writeFile(JSON.stringify({ version: 1, links }), "utf8");
		await handle.sync().catch(() => {});
		await handle.close();
		handle = undefined;
		await rename(staging, file);
	} catch (error) {
		await handle?.close().catch(() => {});
		await rm(staging, { force: true }).catch(() => {});
		throw error;
	}
}

/** Only the terminal's single foreground process ID; refuse when the shell PID is missing or processes are mixed. */
async function foregroundPid(paneId: string): Promise<number> {
	let result: unknown;
	try {
		result = await herdr(["pane", "process-info", "--pane", paneId], { timeoutMs: 5000 });
	} catch (error) {
		throw new Error(`herdr: cannot confirm the terminal foreground process: ${errorText(error)}`);
	}
	const info = (result as { process_info?: { shell_pid?: unknown; foreground_processes?: unknown } })?.process_info;
	if (
		info === null ||
		typeof info !== "object" ||
		!Number.isSafeInteger(info.shell_pid) ||
		(info.shell_pid as number) <= 0 ||
		!Array.isArray(info.foreground_processes)
	)
		throw new Error("herdr: cannot confirm the terminal foreground process");
	const shell = info.shell_pid as number;
	if (info.foreground_processes.length !== 1) throw new Error("herdr: cannot confirm a single foreground process");
	const pid = (info.foreground_processes[0] as { pid?: unknown } | null)?.pid;
	if (!Number.isSafeInteger(pid) || (pid as number) <= 0 || pid === shell)
		throw new Error("herdr: cannot confirm a foreground process for the terminal");
	return pid as number;
}

/** Link records this Herdr target holds, without expired entries; public fields only. */
export async function readLinks(): Promise<TerminalLink[]> {
	const now = Date.now();
	return (await loadStored()).filter((link) => fresh(link, now)).map(publicLink);
}

/** Add or replace an owner-approved link, or remove one matching its exact `since`. */
export async function changeLink(body: unknown): Promise<void> {
	const request = parseRequest(body);
	// Revocation and the final prompt check share the same lock across processes.
	await withTerminalWriteLock(request.terminal, () =>
		withShellOpenLock(LOCK_KEY, async () => {
			const now = Date.now();
			const current = (await loadStored()).filter((link) => fresh(link, now));
			if (request.action === "unlink") {
				const next = current.filter(
					(link) =>
						!(
							link.session === request.session &&
							link.conversation === request.conversation &&
							link.terminal === request.terminal &&
							link.since === request.since
						),
				);
				if (next.length !== current.length) await saveStored(next);
				return;
			}
			const snapshot = await herdrSnapshot(10_000);
			const pane = freshPane(snapshot, request.pane!, request.terminal);
			if (!pane) throw new Error(`herdr: stale pane: ${request.pane} is not open with that terminal`);
			const identity = linkIdentity(snapshot, pane);
			if (identity.agent !== request.agent || identity.name !== request.name)
				throw new Error("herdr: the link identity does not match the live terminal and named agent");
			let foreground: number | undefined;
			if (request.prompt === true) {
				if (!identity.agent || !identity.name)
					throw new Error("herdr: prompt authorization requires a verifiable named agent in this terminal");
				foreground = await foregroundPid(pane.pane_id);
			}
			const same = (link: StoredLink) =>
				link.session === request.session &&
				link.conversation === request.conversation &&
				link.terminal === request.terminal;
			const previous = current.find(same);
			const since = Math.max(now, previous ? previous.since + 1 : 0);
			const next = current.filter((link) => !same(link));
			if (next.length >= MAX_LINKS) throw new Error(`herdr: at most ${MAX_LINKS} terminal links may be stored`);
			next.push({
				session: request.session,
				conversation: request.conversation,
				terminal: request.terminal,
				...(identity.agent === undefined ? {} : { agent: identity.agent }),
				...(identity.name === undefined ? {} : { name: identity.name }),
				since,
				...(request.prompt === true ? { prompt: true } : {}),
				...(foreground === undefined ? {} : { foregroundPid: foreground }),
			});
			await saveStored(next);
		}),
	);
}

/** Whether `pane` still holds the terminal, named agent and foreground PID this prompt link was authorized for. */
export async function promptLinkApproved(link: TerminalLink, pane: HerdrPane): Promise<boolean> {
	try {
		if (link.prompt !== true || !link.agent || !link.name) return false;
		if (!pane.terminal_id || pane.terminal_id !== link.terminal) return false;
		const now = Date.now();
		const record = (await loadStored()).find(
			(stored) =>
				fresh(stored, now) &&
				stored.session === link.session &&
				stored.conversation === link.conversation &&
				stored.terminal === link.terminal &&
				stored.agent === link.agent &&
				stored.name === link.name &&
				stored.since === link.since &&
				stored.prompt === true,
		);
		if (!record || !Number.isSafeInteger(record.foregroundPid) || (record.foregroundPid as number) <= 0) return false;
		return (await foregroundPid(pane.pane_id)) === record.foregroundPid;
	} catch {
		return false;
	}
}
