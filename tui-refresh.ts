import { EVENTS_PATH } from "./paths.ts";
import { postJson } from "./use-poll.ts";

/** Open after a successful local snapshot. A later successful poll retries a failed socket. */
export function tuiRefresh(refresh: () => void, status: (live: boolean) => void) {
	let connection: AbortController | undefined;
	let retryAfter = 0;
	function stop() {
		connection?.abort();
		connection = undefined;
		status(false);
	}
	async function start() {
		if (connection || Date.now() < retryAfter) return;
		const request = new AbortController();
		connection = request;
		const { signal } = request;
		function failed() {
			if (signal.aborted) return;
			retryAfter = Date.now() + 3000;
			stop();
		}
		const timeout = setTimeout(failed, 5000);
		signal.addEventListener("abort", () => clearTimeout(timeout), { once: true });
		try {
			const { url } = await postJson(EVENTS_PATH, {}, signal);
			if (signal.aborted || typeof url !== "string") return failed();
			const address = new URL(url, location.href);
			if (address.origin !== location.origin || address.pathname !== EVENTS_PATH) return failed();
			address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
			const ws = new WebSocket(address);
			signal.addEventListener("abort", () => ws.close(), { once: true });
			ws.onopen = () => clearTimeout(timeout);
			ws.onerror = failed;
			ws.onclose = (event) => {
				if (signal.aborted) return;
				failed();
				if (event.code === 4403) refresh();
			};
			ws.onmessage = ({ data }) => {
				if (signal.aborted) return;
				if (data === "live" || data === "poll") status(data === "live");
				if (data === "live" || data === "refresh") refresh();
			};
		} catch {
			failed();
		}
	}
	return { start, stop };
}
