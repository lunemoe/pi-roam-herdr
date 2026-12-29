import { Terminal } from "@xterm/xterm";
import { useEffect, useState } from "react";
import { decodeFrame, screenOf } from "./live-screen.ts";
import { ATTACH_PATH } from "./paths.ts";
import { postJson } from "./use-poll.ts";

/** Observe only. No controller, PTY resizing or terminal replies. Existing Herdr clients keep their input rights. */
export function useLive(pane: string, viewportRows: number | undefined, enabled: boolean) {
	const [screen, setScreen] = useState<ReturnType<typeof screenOf>>();
	useEffect(() => {
		if (!enabled) {
			setScreen(undefined);
			return;
		}
		let disposed = false,
			stop = () => {};
		let retry: ReturnType<typeof setTimeout>;
		let delay = 2500;
		function connect() {
			if (document.hidden || disposed) return;
			let socket: WebSocket | undefined, vt: Terminal | undefined, seq: number | undefined;
			let closed = false,
				cursor = true,
				backlog = 0,
				animation = 0;
			const timeout = setTimeout(fail, 5000);
			function disconnect() {
				closed = true;
				clearTimeout(timeout);
				cancelAnimationFrame(animation);
				socket?.close();
				vt?.dispose();
				setScreen(undefined);
			}
			stop = disconnect;
			function fail() {
				if (closed) return;
				disconnect();
				retry = setTimeout(connect, delay);
				delay = Math.min(60000, delay * 2);
			}
			const rows = Math.max(1, Math.min(160, viewportRows || 48));
			postJson(ATTACH_PATH, { pane, cols: 240, rows })
				.then(({ url }) => {
					if (closed || typeof url !== "string") return;
					const address = new URL(url, location.href);
					address.protocol = address.protocol === "https:" || address.protocol === "wss:" ? "wss:" : "ws:";
					socket = new WebSocket(address);
					socket.onclose = socket.onerror = fail;
					socket.onmessage = (e) => {
						if (closed) return;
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
							if (backlog > 4 * 1024 * 1024) return fail();
							vt.write(frame.bytes, () => {
								backlog -= frame.bytes.length;
								if (closed || animation) return;
								animation = requestAnimationFrame(() => {
									animation = 0;
									if (!vt || closed) return;
									clearTimeout(timeout);
									delay = 2500;
									setScreen(screenOf(vt, cursor));
								});
							});
						} catch {
							fail();
						}
					};
				})
				.catch(fail);
		}
		function resume() {
			clearTimeout(retry);
			stop();
			connect();
		}
		document.addEventListener("visibilitychange", resume);
		window.addEventListener("online", resume);
		connect();
		return () => {
			disposed = true;
			clearTimeout(retry);
			stop();
			document.removeEventListener("visibilitychange", resume);
			window.removeEventListener("online", resume);
		};
	}, [pane, viewportRows, enabled]);
	return screen;
}
