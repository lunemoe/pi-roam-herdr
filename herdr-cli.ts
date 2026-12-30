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
import { activeEnv } from "./herdr-scope.ts";
import type { HerdrPane, HerdrSnapshot } from "./types.ts";

export type { HerdrAgent, HerdrPane, HerdrSnapshot, HerdrTab, HerdrWorkspace } from "./types.ts";

/** Herdr answered with an error envelope, or its CLI could not run. */
export class HerdrError extends Error {
	readonly code: string;

	constructor(code: string, message: string, options?: { readonly cause?: unknown }) {
		super(message);
		this.name = "HerdrError";
		this.code = code;
		if (options?.cause !== undefined) (this as { cause?: unknown }).cause = options.cause;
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
export function herdrPrefix(env: NodeJS.ProcessEnv = activeEnv()): string[] {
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
	const env = options.env ?? activeEnv();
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
export async function herdrSnapshot(timeoutMs = 15_000, env: NodeJS.ProcessEnv = activeEnv()): Promise<HerdrSnapshot> {
	const result = (await herdr(["api", "snapshot"], { timeoutMs, env })) as { snapshot?: HerdrSnapshot };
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

export type HerdrProblemKind = "offline" | "auth" | "permission" | "config" | "remote";
export type HerdrProblem = { readonly kind: HerdrProblemKind; readonly code: string; readonly diagnostic: string };

const OFFLINE_CODES = new Set([
	"server_not_running",
	"herdr_not_running",
	"offline",
	"disconnected",
	"socket_closed",
	"connection_closed",
	"connection_lost",
	"connection_refused",
	"connection_reset",
	"connection_aborted",
	"server_unreachable",
	"econnrefused",
	"econnreset",
	"econnaborted",
	"epipe",
	"ehostunreach",
	"enetunreach",
	"enotconn",
]);
const AUTH_CODES = new Set([
	"unauthorized",
	"unauthenticated",
	"auth_required",
	"authentication_required",
	"authentication_failed",
	"auth_failed",
	"invalid_token",
	"token_expired",
	"session_expired",
	"not_signed_in",
	"sign_in_required",
	"not_authenticated",
	"login_required",
]);
const PERMISSION_CODES = new Set([
	"permission_denied",
	"access_denied",
	"forbidden",
	"not_owner",
	"not_authorized",
	"owner_only",
	"eacces",
	"eperm",
]);
const AUTH_MESSAGE =
	/\b(unauthori[sz]ed|unauthenticated|not authenticated|authentication (?:failed|required|needed)|auth(?:entication)? failed|sign[ -]?in (?:required|expired|failed)|login (?:required|expired|failed)|invalid (?:api |access |bearer )?token|token (?:expired|invalid|revoked)|requires authentication|ssh authentication failed|host key verification failed|too many authentication failures)\b|permission denied \(publickey/i;
const PERMISSION_MESSAGE =
	/\b(permission denied|operation not permitted|access denied|access is denied|forbidden|not authori[sz]ed|insufficient permissions?|owner only|eacces|eperm)\b/i;
const CONFIG_CODES = new Set([
	"machine_disabled",
	"remote_profile_missing",
	"remote_profile_ambiguous",
	"remote_profile_invalid",
	"remote_profile_in_use",
	"remote_machine_unknown",
	"remote_machine_local",
	"remote_map_invalid",
	"remote_map_unreadable",
	"remote_map_write",
	"remote_list_failed",
]);
const REMOTE_CODES = new Set(["remote_forwarding_unsupported", "remote_not_ready", "remote_startup_failed"]);
const CONFIG_MESSAGE =
	/no configured herdr remote connection mapping|marked as this device but mapped|is disabled|is not among the saved machines|matches more than one saved machine|herdr machine list --json|remote machine mapping/i;
const REMOTE_MESSAGE =
	/does not support machine api forwarding|remote server is not ready for saved machines|remote server startup failed|remote platform detection failed|remote ssh connection failed/i;
const OFFLINE_MESSAGE =
	/no herdr server is (?:running|responding)|server_not_running|failed to connect to (?:the )?(?:running )?server|failed to connect to (?:remote )?herdr|herdr (?:server|service) (?:is )?(?:not running|stopped|unavailable)|connection (?:refused|reset|closed|aborted|lost|timed out)|broken pipe|socket hang up|timed out while connecting|not connected|disconnected\b|\bherdr .* timed out after \d+ ?ms\b/i;
const EXEC_TIMEOUT = /\bherdr .* timed out after \d+ ?ms\b/i;

function errorParts(error: unknown): { codes: string[]; messages: string[] } {
	const codes: string[] = [];
	const messages: string[] = [];
	const seen = new Set<unknown>();
	let current: unknown = error;
	for (let depth = 0; depth < 8 && current !== null && current !== undefined; depth++) {
		if (typeof current === "string") {
			messages.push(current);
			break;
		}
		if (typeof current !== "object") break;
		if (seen.has(current)) break;
		seen.add(current);
		const item = current as { code?: unknown; message?: unknown; cause?: unknown };
		if (typeof item.code === "string" && item.code !== "") codes.push(item.code);
		if (typeof item.message === "string" && item.message !== "") messages.push(item.message);
		current = item.cause;
	}
	return { codes, messages };
}

/** A diagnostic safe to show to agents and keep in conversation history: no credentials, home paths or sockets. */
export function sanitizeHerdrDiagnostic(text: string): string {
	let out = text.replace(/\p{Cc}+/gu, " ");
	out = out.replace(/\b(https?|ssh|wss?|ftp):\/\/[^/\s:@]+(?::[^/\s@]*)?@/gi, "$1://<credentials>@");
	out = out.replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 <redacted>");
	out = out.replace(
		/\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|password|passwd|secret)\s*([:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
		"$1$2<redacted>",
	);
	out = out.replace(/\b[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\b/g, "<user>@<host>");
	out = out.replace(/(^|[\s"'(=,])((?:\/[^\s/:;,"'()]+)+\/herdr\.sock)\b/g, "$1<herdr-socket>");
	out = out.replace(/\/(?:home|Users)\/[^/\s:;,"'()]+/g, "~");
	out = out.replace(/\/(?:tmp|var\/folders)\/[^\s:;,"'()]+/g, "<tmp>");
	out = out.replace(/\s+/g, " ").trim();
	return out.length > 360 ? `${out.slice(0, 357)}...` : out;
}

/** Classifies a Herdr tool failure as an outage, an authentication failure or a permission refusal, or undefined. */
export function herdrProblem(error: unknown): HerdrProblem | undefined {
	const { codes, messages } = errorParts(error);
	const text = messages.join(" | ");
	const offlineCode = codes.find((code) => OFFLINE_CODES.has(code) || /^(?:connection|socket|network)_/.test(code));
	const authCode = codes.find((code) => AUTH_CODES.has(code));
	const permissionCode = codes.find((code) => PERMISSION_CODES.has(code));
	const configCode = codes.find((code) => CONFIG_CODES.has(code));
	const remoteCode = codes.find((code) => REMOTE_CODES.has(code));
	let kind: HerdrProblemKind | undefined;
	let code: string | undefined;
	if (offlineCode !== undefined) [kind, code] = ["offline", offlineCode];
	else if (authCode !== undefined) [kind, code] = ["auth", authCode];
	else if (permissionCode !== undefined) [kind, code] = ["permission", permissionCode];
	else if (configCode !== undefined) [kind, code] = ["config", configCode];
	else if (remoteCode !== undefined) [kind, code] = ["remote", remoteCode];
	else if (AUTH_MESSAGE.test(text)) kind = "auth";
	else if (PERMISSION_MESSAGE.test(text)) kind = "permission";
	else if (CONFIG_MESSAGE.test(text)) kind = "config";
	else if (REMOTE_MESSAGE.test(text)) kind = "remote";
	else if (OFFLINE_MESSAGE.test(text) || (codes.includes("timeout") && EXEC_TIMEOUT.test(text))) kind = "offline";
	if (kind === undefined) return undefined;
	const raw = [...new Set(messages.map((message) => message.trim()).filter(Boolean))].join(" | ");
	const diagnostic = sanitizeHerdrDiagnostic(raw || codes.join(", ") || "unknown error");
	return { kind, code: code ?? kind, diagnostic };
}

/** Maps a Herdr outage, authentication or permission error to an actionable tool error; ordinary errors stay as is. */
export function mapHerdrToolError(error: unknown): unknown {
	const problem = herdrProblem(error);
	if (problem === undefined) return error;
	const detail = `[${problem.code}] ${problem.diagnostic}`;
	const message =
		problem.kind === "offline"
			? "herdr: Herdr is not running, stopped responding, or the connection was interrupted. Automatic local start runs only for an authorized local agent's first use when enabled and the server is confirmed not running; if it did not start, open the Herdr panel or start it in a terminal (run 'herdr'), then retry this call. Details: " +
				detail
			: problem.kind === "auth"
				? "herdr: Herdr refused the request because authentication or sign-in failed or is missing. This plugin does not start Herdr, change credentials or reconnect saved machines: ask the user to sign in or run herdr machine reconnect in their terminal, then retry this call. Details: " +
					detail
				: problem.kind === "permission"
					? "herdr: Herdr refused the request because permission was denied. Check that this user can access the Herdr service and its socket, or ask the owner to grant access, then retry this call. This plugin does not start Herdr automatically. Details: " +
						detail
					: problem.kind === "config"
						? "herdr: the Herdr remote mapping or saved machine is not usable. Ask the owner to check the mapped, enabled Herdr SSH connection in Settings; this plugin does not guess by hostname or label, change credentials, enable machines or reconnect. Details: " +
							detail
						: "herdr: the remote Herdr server is not ready or cannot be reached for this saved machine. This plugin never installs, starts, restarts or upgrades a remote server and never falls back to local: check Herdr on that machine, then retry this call. Details: " +
							detail;
	return new HerdrError(problem.code, message, { cause: error });
}

// Read-only consumers may join the same in-flight snapshot. Writes always call herdrSnapshot directly.
const reading = new Map<string, Promise<HerdrSnapshot>>();
export function sharedSnapshot(timeoutMs: number, env: NodeJS.ProcessEnv = activeEnv()) {
	const key = JSON.stringify([herdrBinary(env), herdrPrefix(env), timeoutMs]);
	const current = reading.get(key);
	if (current) return current;
	const next = herdrSnapshot(timeoutMs, env).finally(() => reading.delete(key));
	reading.set(key, next);
	return next;
}
