// Read-only live Herdr frames for one pane: spawns `herdr [prefix] terminal session observe <pane> --cols N --rows N`
// (never control or takeover) and forwards each complete JSON line the CLI prints as a WebSocket text message,
// unchanged. `terminal.closed` closes the socket; a frame too large, a slow client's backlog, an unsupported CLI that
// exits, or the socket closing ends the child. Nothing here touches a real Herdr unless the configured binary does.

import { type ChildProcess, spawn } from "node:child_process";
import { herdrBinary, herdrPrefix } from "./herdr-cli.ts";

/** The largest pane size an observer may ask for. */
export const MAX_COLS = 400;
export const MAX_ROWS = 160;

/** The longest JSON line (bytes) forwarded as one frame; the page refuses frames larger than this. */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;

/** Unsent bytes the socket may hold before the observer closes it as too slow. */
export const MAX_BACKLOG_BYTES = 4 * 1024 * 1024;

/** The close code after `terminal.closed`. */
export const CLOSE_NORMAL = 1000;
/** The close code for an invalid size on the socket. */
export const CLOSE_BAD_REQUEST = 1008;
/** The close code for a line past `MAX_FRAME_BYTES`. */
export const CLOSE_TOO_BIG = 1009;
/** The close code when the CLI failed to start, exited, or a send failed. */
export const CLOSE_EXITED = 1011;
/** The close code when the socket's unsent backlog passed `MAX_BACKLOG_BYTES`. */
export const CLOSE_BACKLOG = 1013;
/** The close code when the caller is not (or no longer) the owner. */
export const CLOSE_FORBIDDEN = 4403;
/** The close code for a pane that is not a pane id. */
export const CLOSE_GONE = 4404;

/** The WebSocket's OPEN ready state (`ws` and the DOM agree). */
export const SOCKET_OPEN = 1;

/** What an observer needs of its socket: the `ws` WebSocket a plugin socket handler gets. */
export interface FrameSocket {
	readonly readyState: number;
	readonly bufferedAmount: number;
	send(data: string, callback?: (error?: Error) => void): void;
	close(code?: number, reason?: string): void;
	terminate(): void;
	once(event: "close", listener: () => void): unknown;
}

/** `cols` and `rows` as positive integers within `MAX_COLS` x `MAX_ROWS`, or `undefined`. */
export function parseSize(cols: unknown, rows: unknown): { cols: number; rows: number } | undefined {
	if (typeof cols !== "number" || typeof rows !== "number") return undefined;
	if (!Number.isInteger(cols) || !Number.isInteger(rows)) return undefined;
	if (cols < 1 || cols > MAX_COLS || rows < 1 || rows > MAX_ROWS) return undefined;
	return { cols, rows };
}

/** One decimal query parameter as a positive integer, or `undefined` (no sign, fraction, leading zero or exponent). */
export function parseSizeParam(value: string | null): number | undefined {
	if (value === null || !/^[1-9]\d{0,2}$/.test(value)) return undefined;
	return Number(value);
}

/** The binary and arguments the observer spawns for `pane` at `cols` x `rows`, with the Herdr CLI's own prefix. */
export function observeCommand(
	pane: string,
	cols: number,
	rows: number,
	env: NodeJS.ProcessEnv = process.env,
): { binary: string; args: string[] } {
	return {
		binary: herdrBinary(env),
		args: [
			...herdrPrefix(env),
			"terminal",
			"session",
			"observe",
			pane,
			"--cols",
			String(cols),
			"--rows",
			String(rows),
		],
	};
}

/** Closes `socket` if it is open, terminating it if `close` itself throws. */
export function closeSocket(socket: FrameSocket, code: number, reason: string): void {
	if (socket.readyState !== SOCKET_OPEN) return;
	try {
		socket.close(code, reason);
	} catch {
		try {
			socket.terminate();
		} catch {
			// Already gone.
		}
	}
}

/**
 * Spawns the read-only observer for `pane` and forwards its frames to `socket` until `terminal.closed`, the child
 * ends, a bound is hit, or the socket closes (which kills the child).
 */
export function observeFrames(
	socket: FrameSocket,
	pane: string,
	cols: number,
	rows: number,
	env: NodeJS.ProcessEnv = process.env,
): void {
	if (socket.readyState !== SOCKET_OPEN) return;
	const { binary, args } = observeCommand(pane, cols, rows, env);
	let child: ChildProcess;
	try {
		child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"], env, windowsHide: true });
	} catch {
		closeSocket(socket, CLOSE_EXITED, "unavailable");
		return;
	}
	let stopped = false;
	let pending: Buffer[] = [];
	let pendingBytes = 0;
	let killTimer: ReturnType<typeof setTimeout> | undefined;

	const stopChild = () => {
		if (child.exitCode !== null || child.signalCode !== null) return;
		try {
			child.kill("SIGTERM");
		} catch {
			// Gone already.
		}
		killTimer = setTimeout(() => {
			if (child.exitCode === null && child.signalCode === null) {
				try {
					child.kill("SIGKILL");
				} catch {
					// Gone already.
				}
			}
		}, 1000);
		killTimer.unref?.();
		child.once("exit", () => clearTimeout(killTimer));
	};
	const forget = () => {
		stopped = true;
		pending = [];
		pendingBytes = 0;
	};
	const finish = (code: number, reason: string) => {
		if (stopped) return;
		forget();
		stopChild();
		closeSocket(socket, code, reason);
	};
	// The client closed (or its scope aborted): kill the child, no frame to send.
	socket.once("close", () => {
		if (stopped) return;
		forget();
		stopChild();
	});

	const handleLine = (line: Buffer) => {
		const text = line.toString("utf8");
		let message: unknown;
		try {
			message = JSON.parse(text);
		} catch {
			return;
		}
		if (message === null || typeof message !== "object") return;
		const type = (message as { type?: unknown }).type;
		if (type === "terminal.closed") {
			finish(CLOSE_NORMAL, "closed");
			return;
		}
		if (type !== "terminal.frame") return;
		if (socket.readyState !== SOCKET_OPEN) {
			finish(CLOSE_EXITED, "closed");
			return;
		}
		if (socket.bufferedAmount > MAX_BACKLOG_BYTES) {
			finish(CLOSE_BACKLOG, "slow");
			return;
		}
		try {
			// The line as the CLI printed it (no re-encoding): the page decodes `bytes` itself.
			socket.send(text, (error?: Error) => {
				if (error) finish(CLOSE_EXITED, "send failed");
			});
		} catch {
			finish(CLOSE_EXITED, "send failed");
		}
	};

	const readChunk = (chunk: Buffer) => {
		let start = 0;
		while (start < chunk.length) {
			if (stopped) return;
			const newline = chunk.indexOf(0x0a, start);
			if (newline === -1) {
				const rest = chunk.subarray(start);
				if (pendingBytes + rest.length > MAX_FRAME_BYTES) {
					finish(CLOSE_TOO_BIG, "frame too large");
					return;
				}
				pending.push(rest);
				pendingBytes += rest.length;
				return;
			}
			const part = chunk.subarray(start, newline);
			if (pendingBytes === 0) {
				if (part.length > MAX_FRAME_BYTES) {
					finish(CLOSE_TOO_BIG, "frame too large");
					return;
				}
				handleLine(part);
			} else {
				if (pendingBytes + part.length > MAX_FRAME_BYTES) {
					finish(CLOSE_TOO_BIG, "frame too large");
					return;
				}
				pending.push(part);
				const line = Buffer.concat(pending);
				pending = [];
				pendingBytes = 0;
				handleLine(line);
			}
			start = newline + 1;
		}
	};

	child.stdout?.on("data", (chunk: Buffer | string) => {
		if (stopped) return;
		readChunk(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
	});
	// Drain diagnostics so the child never blocks on a full stderr pipe; its exit closes the socket.
	child.stderr?.on("data", () => {});
	child.once("error", () => finish(CLOSE_EXITED, "unavailable"));
	child.once("close", () => finish(CLOSE_EXITED, "observer exited"));
}
