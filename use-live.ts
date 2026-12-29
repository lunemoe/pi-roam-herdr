import { Terminal } from "@xterm/xterm";
import { useEffect, useState } from "react";
import { decodeFrame, screenOf } from "./live-screen.ts";
import { ATTACH_PATH } from "./paths.ts";
import { postJson } from "./use-poll.ts";

const MIN_DELAY = 2500;
const MAX_DELAY = 60000;
/** Bound the wait for the first decoded frame. A quiet pane with a screen never times out. */
const CONNECT_TIMEOUT = 5000;
const MAX_BACKLOG = 4 * 1024 * 1024;

/**
 * Observe only. No controller, PTY resizing or terminal replies. Existing Herdr clients keep their input rights.
 * `reconnect` (any change while > 0) restarts the connection by hand; `terminal` pins the attach to that terminal.
 */
export function useLive(
	pane: string,
	viewportRows: number | undefined,
	enabled: boolean,
	reconnect = 0,
	terminal?: string,
) {
	const [screen, setScreen] = useState<ReturnType<typeof screenOf>>();
	useEffect(() => {
		// `reconnect` is only a trigger: changing it re-runs this effect for a fresh connection.
		void reconnect;
		if (!enabled) {
			setScreen(undefined);
			return;
		}
		let disposed = false;
		let stop = () => {};
		let retry: ReturnType<typeof setTimeout> | undefined;
		let delay = MIN_DELAY;
		// Latest session wins: `attempt` is compared so a superseded or unmounted session never acts or retries.
		let attempt = 0;
		// Ignore duplicate resume events on a connected socket.
		let connected = false;

		function connect() {
			if (disposed || document.hidden || navigator.onLine === false) return;
			const mine = ++attempt;
			let socket: WebSocket | undefined, vt: Terminal | undefined, seq: number | undefined;
			let closed = false,
				cursor = true,
				backlog = 0,
				animation = 0;
			const attach = new AbortController();
			const timer = setTimeout(fail, CONNECT_TIMEOUT);
			function disconnect() {
				if (closed) return;
				closed = true;
				attempt++;
				connected = false;
				attach.abort();
				clearTimeout(timer);
				cancelAnimationFrame(animation);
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
				setScreen(undefined);
			}
			stop = disconnect;
			function fail() {
				if (closed || disposed || attempt !== mine) return;
				disconnect();
				schedule();
			}
			const rows = Math.max(1, Math.min(160, viewportRows || 48));
			postJson(ATTACH_PATH, { pane, cols: 240, rows, terminal }, attach.signal)
				.then(({ url }) => {
					if (closed || disposed || attempt !== mine) return;
					if (typeof url !== "string") return fail();
					const address = new URL(url, location.href);
					address.protocol = address.protocol === "https:" || address.protocol === "wss:" ? "wss:" : "ws:";
					const ws = new WebSocket(address);
					socket = ws;
					ws.onopen = () => {
						if (closed || attempt !== mine || socket !== ws) return;
						connected = true;
					};
					// Ignore anything an older, replaced socket still delivers.
					ws.onclose = ws.onerror = () => {
						if (socket === ws && attempt === mine) fail();
					};
					ws.onmessage = (e) => {
						if (closed || attempt !== mine || socket !== ws) return;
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
								for (const [final, shown] of [
									["h", true],
									["l", false],
								] as const) {
									vt.parser.registerCsiHandler({ prefix: "?", final }, (params) => {
										if (params.includes(25)) cursor = shown;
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
										setScreen(screenOf(vt, cursor));
										clearTimeout(timer);
										delay = MIN_DELAY;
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
		}

		/** One pending retry at most; backoff doubles on every failure, and pauses while hidden or offline. */
		function schedule() {
			if (disposed || retry !== undefined || document.hidden || navigator.onLine === false) return;
			const wait = delay;
			delay = Math.min(MAX_DELAY, delay * 2);
			retry = setTimeout(() => {
				retry = undefined;
				connect();
			}, wait);
		}

		function cancel() {
			clearTimeout(retry);
			retry = undefined;
			stop();
		}

		function resume() {
			if (disposed) return;
			// Already live: a repeated `online` or visibility event must not tear down a working socket.
			if (connected) return;
			cancel();
			connect();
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
		connect();
		return () => {
			disposed = true;
			cancel();
			document.removeEventListener("visibilitychange", visibility);
			window.removeEventListener("online", online);
			window.removeEventListener("offline", offline);
			window.removeEventListener("pagehide", pagehide);
			window.removeEventListener("pageshow", pageshow);
		};
	}, [pane, viewportRows, enabled, reconnect, terminal]);
	return screen;
}
