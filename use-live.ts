import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import { decodeFrame, screenOf } from "./live-screen.ts";
import { ATTACH_PATH } from "./paths.ts";
import { postJson } from "./use-poll.ts";

const MIN_DELAY = 2500;
const MAX_DELAY = 60000;
/** Bound the wait for the first decoded frame. A quiet pane with a screen never times out. */
const CONNECT_TIMEOUT = 5000;
const MAX_BACKLOG = 4 * 1024 * 1024;

type Screen = ReturnType<typeof screenOf>;

/** One connection's lifetime: the socket, its VT, its size and its handover state. */
type Live = {
	readonly cols: number;
	readonly rows: number;
	readonly gen: number;
	connected: boolean;
	dispose: () => void;
};

/**
 * Observe only. No controller, PTY resizing or terminal replies. Existing Herdr clients keep their input rights.
 * `reconnect` (any change while > 0) restarts the connection by hand; `terminal` pins the attach to that terminal.
 * Changing `cols`/`rows` keeps the current connection and picture, opens a second observer at the new size and
 * swaps to it once it delivers a screen. A resize (window, maximized panel, soft keyboard) therefore never blanks
 * the terminal and never interrupts an existing connection.
 */
export function useLive(pane: string, cols: number, rows: number, enabled: boolean, reconnect = 0, terminal?: string) {
	const [screen, setScreen] = useState<Screen>();
	const target = useRef({ cols, rows });
	const manager = useRef<{ resize: () => void } | null>(null);

	// A size change is handled by the live manager without tearing down the connection effect. Primitive
	// dependencies only, so a fresh object each render does not retrigger anything.
	const key = `${Math.max(1, Math.min(400, Math.round(cols)))}x${Math.max(1, Math.min(160, Math.round(rows)))}`;

	useEffect(() => {
		// `reconnect` is only a trigger: changing it re-runs this effect for a fresh connection.
		void reconnect;
		if (!enabled) {
			manager.current = null;
			setScreen(undefined);
			return;
		}
		let disposed = false;
		let retry: ReturnType<typeof setTimeout> | undefined;
		let delay = MIN_DELAY;
		// Bumped on every teardown: a superseded connection never delivers or retries.
		let generation = 0;
		let shownConn: Live | undefined; // the connection whose frames are shown (once it has a screen)
		let handover: Live | undefined; // a handover connection at a new size, taking over on its first screen
		let shown = false; // whether `shownConn` has drawn a screen yet

		function start(size: { cols: number; rows: number }): Live {
			const gen = generation;
			const attach = new AbortController();
			let closed = false;
			let cursor = true;
			let backlog = 0;
			let animation = 0;
			let socket: WebSocket | undefined;
			let vt: Terminal | undefined;
			let seq: number | undefined;
			const timer = setTimeout(fail, CONNECT_TIMEOUT);
			const conn: Live = {
				cols: size.cols,
				rows: size.rows,
				gen,
				connected: false,
				dispose,
			};
			function dispose() {
				if (closed) return;
				closed = true;
				clearTimeout(timer);
				cancelAnimationFrame(animation);
				attach.abort();
				const old = socket;
				socket = undefined;
				if (old) {
					old.onopen = old.onmessage = old.onerror = old.onclose = null;
					try {
						old.close();
					} catch {
						// Already gone.
					}
				}
				vt?.dispose();
				vt = undefined;
			}
			function fail() {
				if (closed || disposed || gen !== generation) return;
				dispose();
				if (conn === handover) {
					handover = undefined;
					return;
				}
				if (conn !== shownConn) return;
				// A failed shownConn connection hands over to a waiting one instead of leaving the pane blank.
				if (handover) {
					shownConn = handover;
					handover = undefined;
					shown = false;
					return;
				}
				shownConn = undefined;
				shown = false;
				setScreen(undefined);
				schedule();
			}
			postJson(ATTACH_PATH, { pane, cols: size.cols, rows: size.rows, terminal }, attach.signal)
				.then(({ url }) => {
					if (closed || disposed || gen !== generation) return;
					if (typeof url !== "string") return fail();
					const address = new URL(url, location.href);
					address.protocol = address.protocol === "https:" || address.protocol === "wss:" ? "wss:" : "ws:";
					const ws = new WebSocket(address);
					socket = ws;
					ws.onopen = () => {
						if (closed || socket !== ws) return;
						conn.connected = true;
					};
					// Ignore anything an older, replaced socket still delivers.
					ws.onclose = ws.onerror = () => {
						if (socket === ws) fail();
					};
					ws.onmessage = (e) => {
						if (closed || socket !== ws) return;
						try {
							const frame = decodeFrame(e.data, seq);
							if (!vt) {
								vt = new Terminal({
									cols: frame.cols,
									rows: frame.rows,
									disableStdin: true,
									scrollback: 0,
									allowProposedApi: true,
								});
								for (const [final, visible] of [
									["h", true],
									["l", false],
								] as const) {
									vt.parser.registerCsiHandler({ prefix: "?", final }, (params) => {
										if (params.includes(25)) cursor = visible;
										return false;
									});
								}
							}
							if (vt.cols !== frame.cols || vt.rows !== frame.rows) return fail();
							seq = frame.seq;
							backlog += frame.bytes.length;
							if (backlog > MAX_BACKLOG) return fail();
							vt.write(frame.bytes, () => {
								backlog -= frame.bytes.length;
								if (closed || animation) return;
								animation = requestAnimationFrame(() => {
									animation = 0;
									if (!vt || closed) return;
									try {
										const next = screenOf(vt, cursor);
										clearTimeout(timer);
										delay = MIN_DELAY;
										deliver(conn, next);
									} catch {
										fail();
									}
								});
							});
						} catch {
							fail();
						}
					};
				})
				.catch(fail);
			return conn;
		}

		/** A connection drew a screen: handover connection retires its predecessor; a superseded one is ignored. */
		function deliver(conn: Live, next: Screen) {
			if (disposed || conn.gen !== generation) return;
			if (conn === handover) {
				shownConn?.dispose();
				shownConn = conn;
				handover = undefined;
			} else if (conn !== shownConn) return;
			shown = true;
			setScreen(next);
		}

		/** Open a connection for the wanted size, or replace a handover that was superseded. */
		function attemptConnect() {
			if (disposed || document.hidden || navigator.onLine === false) return;
			const want = target.current;
			if (shownConn) {
				if (!shown) {
					if (shownConn.cols === want.cols && shownConn.rows === want.rows) return;
					// Nothing displayed yet: restart cold at the wanted size instead of keeping two connections.
					clearTimeout(retry);
					retry = undefined;
					shownConn.dispose();
					shownConn = undefined;
				} else if (shownConn.cols === want.cols && shownConn.rows === want.rows) {
					handover?.dispose();
					handover = undefined;
					return;
				} else {
					if (handover?.cols === want.cols && handover.rows === want.rows) return;
					handover?.dispose();
					handover = start(want);
					return;
				}
			}
			handover?.dispose();
			handover = undefined;
			shown = false;
			shownConn = start(want);
		}

		/** One handover retry at most; backoff doubles on every failure, and pauses while hidden or offline. */
		function schedule() {
			if (disposed || retry !== undefined || document.hidden || navigator.onLine === false) return;
			const wait = delay;
			delay = Math.min(MAX_DELAY, delay * 2);
			retry = setTimeout(() => {
				retry = undefined;
				attemptConnect();
			}, wait);
		}

		function cancel() {
			clearTimeout(retry);
			retry = undefined;
			generation++;
			shownConn?.dispose();
			handover?.dispose();
			shownConn = undefined;
			handover = undefined;
			shown = false;
			setScreen(undefined);
		}

		function resume() {
			if (disposed) return;
			// Already live: a repeated `online` or visibility event must not tear down a working socket.
			if (shownConn?.connected) return;
			cancel();
			attemptConnect();
		}

		const visibility = () => {
			if (document.hidden) cancel();
			else resume();
		};
		const online = () => resume();
		const offline = () => cancel();
		const pagehide = (e: PageTransitionEvent) => {
			if (e.persisted) cancel();
		};
		const pageshow = (e: PageTransitionEvent) => {
			if (e.persisted) resume();
		};
		document.addEventListener("visibilitychange", visibility);
		window.addEventListener("online", online);
		window.addEventListener("offline", offline);
		window.addEventListener("pagehide", pagehide);
		window.addEventListener("pageshow", pageshow);
		manager.current = {
			// Debounced by the caller; this only decides whether a new observer is needed.
			resize: () => {
				if (disposed || document.hidden || navigator.onLine === false) return;
				const want = target.current;
				if (shownConn && shown && shownConn.cols === want.cols && shownConn.rows === want.rows) {
					handover?.dispose();
					handover = undefined;
					return;
				}
				if (shownConn && shown && handover && handover.cols === want.cols && handover.rows === want.rows) return;
				if (!shownConn || !shown) {
					clearTimeout(retry);
					retry = undefined;
				}
				attemptConnect();
			},
		};
		attemptConnect();
		return () => {
			disposed = true;
			manager.current = null;
			cancel();
			document.removeEventListener("visibilitychange", visibility);
			window.removeEventListener("online", online);
			window.removeEventListener("offline", offline);
			window.removeEventListener("pagehide", pagehide);
			window.removeEventListener("pageshow", pageshow);
		};
	}, [pane, enabled, reconnect, terminal]);

	useEffect(() => {
		const match = /^(\d+)x(\d+)$/.exec(key);
		if (!match) return;
		target.current = { cols: Number(match[1]), rows: Number(match[2]) };
		manager.current?.resize();
	}, [key]);

	return screen;
}
