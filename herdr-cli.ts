// The one way this plugin talks to Herdr: its CLI, printing JSON for every control command (the socket API's own
// envelopes). Server code (the page's routes) and session workers (the agents' tools) both use this module.
//
// Which Herdr: `PI_HERDR_BIN`, else `HERDR_BIN_PATH`, then common install paths and `PATH`. Which session
// or machine: `PI_HERDR_MACHINE` (a saved SSH machine label, `herdr --machine`) or `PI_HERDR_SESSION` (a named session,
// `herdr --session`); with neither, the default local session.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HerdrPane, HerdrSnapshot } from "./types.ts";

export type { HerdrAgent, HerdrPane, HerdrSnapshot, HerdrTab, HerdrWorkspace } from "./types.ts";

/** Herdr answered with an error envelope, or its CLI could not run. */
export class HerdrError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = "HerdrError";
		this.code = code;
	}
}

/** The Herdr binary to run. */
export function herdrBinary(env: NodeJS.ProcessEnv = process.env): string {
	const configured = [env.PI_HERDR_BIN, env.HERDR_BIN_PATH];
	for (const candidate of configured) {
		if (candidate !== undefined && candidate !== "") return candidate;
	}
	for (const candidate of [
		join(homedir(), ".local", "bin", "herdr"),
		"/usr/local/bin/herdr",
		"/opt/homebrew/bin/herdr",
	]) {
		if (existsSync(candidate)) return candidate;
	}
	return "herdr";
}

/** The global options before every Herdr command: the machine or the named session this Pi talks to. */
export function herdrPrefix(env: NodeJS.ProcessEnv = process.env): string[] {
	const machine = env.PI_HERDR_MACHINE?.trim();
	if (machine !== undefined && machine !== "") return ["--machine", machine];
	const session = env.PI_HERDR_SESSION?.trim();
	if (session !== undefined && session !== "") return ["--session", session];
	return [];
}

/** What a Herdr CLI run printed and how it ended. */
export type HerdrRun = { readonly stdout: string; readonly stderr: string; readonly code: number | null };

/** Runs the Herdr CLI with `args` and answers its raw output; a nonzero exit or timeout rejects with `HerdrError`. */
export function runHerdr(
	args: readonly string[],
	options: { readonly timeoutMs?: number; readonly env?: NodeJS.ProcessEnv } = {},
): Promise<HerdrRun> {
	const env = options.env ?? process.env;
	const full = [...herdrPrefix(env), ...args];
	return new Promise((resolve, reject) => {
		execFile(
			herdrBinary(env),
			full,
			{ timeout: options.timeoutMs ?? 20_000, maxBuffer: 32 * 1024 * 1024, encoding: "utf8", env },
			(error, stdout, stderr) => {
				const out = typeof stdout === "string" ? stdout : "";
				const err = typeof stderr === "string" ? stderr : "";
				if (error !== null) {
					// A Herdr error envelope (timeout, agent_blocked, ...) also exits nonzero: its code and message are the
					// answer, not the CLI's failure text.
					for (const text of [out, err]) {
						if (text.trim() === "") continue;
						try {
							parseHerdrAnswer(text);
						} catch (parsed) {
							if (parsed instanceof HerdrError) {
								reject(parsed);
								return;
							}
						}
					}
					const timedOut = (error as { killed?: boolean; signal?: string | null }).killed === true;
					if (timedOut) {
						reject(
							new HerdrError(
								"timeout",
								`herdr ${args[0] ?? ""} timed out after ${options.timeoutMs ?? 20_000} ms`,
							),
						);
						return;
					}
					reject(
						new HerdrError(
							"exec",
							`herdr ${args[0] ?? ""} failed: ${err.trim() || error.code || "unknown exit"}`,
						),
					);
					return;
				}
				resolve({ stdout: out, stderr: err, code: 0 });
			},
		);
	});
}

/** Parses one Herdr CLI envelope (`{ id, result }` or `{ id, error }`); plain text (a pane read) is answered as is. */
export function parseHerdrAnswer(text: string): unknown {
	const trimmed = text.trim();
	if (trimmed === "") return "";
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		return text;
	}
	if (parsed !== null && typeof parsed === "object") {
		const envelope = parsed as { error?: { code?: unknown; message?: unknown }; result?: unknown };
		if (envelope.error !== undefined && envelope.error !== null) {
			const code = typeof envelope.error.code === "string" ? envelope.error.code : "error";
			const message = typeof envelope.error.message === "string" ? envelope.error.message : code;
			throw new HerdrError(code, message);
		}
		if ("result" in envelope) return envelope.result;
	}
	return parsed;
}

/** Runs one Herdr control command and answers its `result` (or plain text for `pane read`). */
export async function herdr(
	args: readonly string[],
	options: { readonly timeoutMs?: number; readonly env?: NodeJS.ProcessEnv } = {},
): Promise<unknown> {
	const run = await runHerdr(args, options);
	// Screen contents are opaque. A command can print a complete JSON response, including an error.
	if ((args[0] === "pane" || args[0] === "agent") && args[1] === "read") return run.stdout;
	return parseHerdrAnswer(run.stdout);
}

/** The live snapshot of the Herdr session this Pi talks to. */
export async function herdrSnapshot(timeoutMs = 15_000): Promise<HerdrSnapshot> {
	const result = (await herdr(["api", "snapshot"], { timeoutMs })) as { snapshot?: HerdrSnapshot };
	const snapshot = result?.snapshot;
	if (snapshot === undefined || snapshot === null || typeof snapshot !== "object") {
		throw new HerdrError("bad_answer", "herdr api snapshot answered no snapshot");
	}
	return snapshot;
}

/** The tokens this plugin reports on the panes it opens, naming the Pi Roam session and the shell. */
export const TOKEN_SESSION = "pi_roam_session";
export const TOKEN_SHELL = "pi_roam_shell";
/** The `--source` this plugin reports metadata under. */
export const METADATA_SOURCE = "pi-roam-herdr";

/** The panes of `snapshot` this plugin opened for Pi Roam session `session`: its persistent shells. */
export function shellsOf(snapshot: HerdrSnapshot, session: string): HerdrPane[] {
	return (snapshot.panes ?? []).filter(
		(pane) => pane.tokens?.[TOKEN_SESSION] === session && (pane.tokens?.[TOKEN_SHELL] ?? "") !== "",
	);
}

/** The shell name a pane of this plugin's carries, or `undefined` for a pane it did not open. */
export function shellNameOf(pane: HerdrPane): string | undefined {
	const name = pane.tokens?.[TOKEN_SHELL];
	return name === undefined || name === "" ? undefined : name;
}

/** A short message of an error. */
export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// Read-only consumers may join the same in-flight snapshot. Writes always call herdrSnapshot directly.
const reading = new Map<string, Promise<HerdrSnapshot>>();
export function sharedSnapshot(timeoutMs: number) {
	const key = JSON.stringify([herdrBinary(), herdrPrefix(), timeoutMs]);
	const current = reading.get(key);
	if (current) return current;
	const next = herdrSnapshot(timeoutMs).finally(() => reading.delete(key));
	reading.set(key, next);
	return next;
}
