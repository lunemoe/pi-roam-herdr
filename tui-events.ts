// Herdr 0.9.5, protocol 22. A subscription has no replay cursor. Use it solely to invalidate
// the owner snapshot, including on every acknowledgement. Never forward event data or diagnostics.
import { lstat } from "node:fs/promises";
import { createConnection } from "node:net";
import { isAbsolute } from "node:path";
import { herdr } from "./herdr-cli.ts";
import { PANE_ID } from "./identity.ts";
import type { HerdrPane } from "./types.ts";

const topics = [
	"workspace.created",
	"workspace.updated",
	"workspace.metadata_updated",
	"workspace.renamed",
	"workspace.moved",
	"workspace.reordered",
	"workspace.closed",
	"workspace.focused",
	"worktree.created",
	"worktree.opened",
	"worktree.removed",
	"tab.created",
	"tab.closed",
	"tab.renamed",
	"tab.moved",
	"tab.focused",
	"pane.created",
	"pane.closed",
	"pane.updated",
	"pane.moved",
	"pane.focused",
	"pane.exited",
	"pane.agent_detected",
	"layout.updated",
];
// Global topics yield EventEnvelope, pane filters yield SubscriptionEventEnvelope.
const kinds = new Set([...topics.map((topic) => topic.replace(".", "_")), "pane.agent_status_changed"]);
const requestId = "pi-roam-events";
const maxLine = 256 * 1024;

async function localSocket(env: NodeJS.ProcessEnv) {
	// No guessed paths or local fallback for a saved SSH machine. Ask the same CLI as `api snapshot`.
	if (env.PI_HERDR_MACHINE?.trim() || !process.getuid) return;
	const { server } = (await herdr(["status", "--json"], { env, timeoutMs: 3000 })) as {
		server?: { running?: boolean; compatible?: boolean; protocol?: number; socket?: string; session?: string | null };
	};
	if (server?.running !== true || server.compatible !== true || server.protocol !== 22) return;
	const target = env.PI_HERDR_SESSION?.trim();
	if (target && server.session !== target) return;
	const path = server.socket;
	if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) return;
	const stat = await lstat(path);
	if (stat.isSocket() && stat.uid === process.getuid() && !(stat.mode & 0o077)) return path;
}

type Listener = (signal: "live" | "refresh" | "poll") => void;

/** One local subscription per server facet, only while an authenticated page is listening. */
export function tuiEvents(
	env: NodeJS.ProcessEnv = process.env,
	timeouts: { readonly ackMs?: number; readonly retryMs?: number } = {},
) {
	const ackMs = timeouts.ackMs ?? 3000;
	const retryMs = timeouts.retryMs ?? 1000;
	const listeners = new Set<Listener>();
	let panes: string[] = [];
	let live = false;
	let subscribing = false;
	let attempt: AbortController | undefined;
	let retry: ReturnType<typeof setTimeout> | undefined;
	let pending: ReturnType<typeof setTimeout> | undefined;
	let backoff = retryMs;

	function notify(signal: Parameters<Listener>[0]) {
		for (const listen of listeners) listen(signal);
	}
	function disconnect() {
		clearTimeout(retry);
		clearTimeout(pending);
		pending = undefined;
		attempt?.abort();
		attempt = undefined;
		subscribing = false;
		if (live) {
			live = false;
			notify("poll");
		}
	}
	async function connect() {
		const controller = new AbortController();
		attempt = controller;
		const { signal } = controller;
		const started = Date.now();
		function failed() {
			if (signal.aborted) return;
			if (live && Date.now() - started > 15_000) backoff = retryMs;
			disconnect();
			retry = setTimeout(connect, backoff);
			retry.unref();
			backoff = Math.min(60_000, backoff * 2);
		}
		try {
			const path = await localSocket(env);
			if (signal.aborted) return;
			if (!path) return failed();
			const socket = createConnection({ path });
			const timeout = setTimeout(failed, ackMs);
			signal.addEventListener(
				"abort",
				() => {
					clearTimeout(timeout);
					socket.destroy();
				},
				{ once: true },
			);
			socket.on("error", failed).once("close", failed);
			subscribing = true;
			const subscriptions = [
				...topics.map((type) => ({ type })),
				...panes.map((pane_id) => ({ type: "pane.agent_status_changed", pane_id })),
			];
			socket.write(`${JSON.stringify({ id: requestId, method: "events.subscribe", params: { subscriptions } })}\n`);
			let tail = "";
			socket.setEncoding("utf8").on("data", (chunk: string) => {
				const lines = (tail + chunk).split("\n");
				tail = lines.pop() ?? "";
				if (tail.length > maxLine) return failed();
				for (const line of lines) {
					if (signal.aborted) return;
					if (!line || line.length > maxLine) return failed();
					let frame: { id?: string; result?: { type?: string }; event?: string };
					try {
						frame = JSON.parse(line);
					} catch {
						return failed();
					}
					if (!live) {
						if (frame?.id !== requestId || frame.result?.type !== "subscription_started") return failed();
						clearTimeout(timeout);
						live = true;
						notify("live");
					} else if (frame?.event && kinds.has(frame.event) && !pending) {
						// A fixed window limits bursts without starving updates during a busy build.
						pending = setTimeout(() => {
							pending = undefined;
							notify("refresh");
						}, 200);
					}
				}
			});
		} catch {
			failed();
		}
	}
	return {
		// Rebuild filters from server snapshots only. Polling still covers panes beyond this bound.
		update(rows: readonly HerdrPane[]) {
			const ids = rows
				.map((p) => p.pane_id)
				.filter((id) => typeof id === "string" && id.length <= 128 && PANE_ID.test(id))
				.sort()
				.slice(0, 256);
			const changed = ids.join() !== panes.join();
			if (changed) panes = ids;
			if (listeners.size === 0) return;
			if (subscribing) {
				if (!changed) return;
				disconnect();
				void connect();
				return;
			}
			// A snapshot is proof the server answered: retry now rather than wait out a retry backoff.
			// Panes that vanished in a Herdr restart would otherwise keep a pending subscription invalid.
			if (attempt === undefined) {
				backoff = retryMs;
				disconnect();
				void connect();
			}
		},
		watch(listen: Listener) {
			listeners.add(listen);
			if (listeners.size === 1) void connect();
			else if (live) listen("live");
			return () => {
				listeners.delete(listen);
				if (!listeners.size) {
					disconnect();
					backoff = retryMs;
				}
			};
		},
		stop() {
			listeners.clear();
			disconnect();
		},
	};
}
