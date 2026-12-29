import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { tuiEvents } from "../tui-events.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-herdr.mjs", import.meta.url));
const WAIT = 4000;

before(async () => {
	await chmod(FAKE, 0o755);
});

type Request = { id?: string; method?: string; params?: { subscriptions?: { type?: string; pane_id?: string }[] } };

type FakeHerdr = {
	readonly path: string;
	readonly requests: Request[];
	readonly sockets: Socket[];
	readonly server: Server;
	readonly close: () => void;
};

/** A local Herdr socket stand-in: records each subscription request, acks by default, and lets one test break it. */
async function fakeHerdr(
	dir: string,
	answer: (socket: Socket, request: Request) => void = autoAck,
): Promise<FakeHerdr> {
	const path = join(dir, "herdr.sock");
	const requests: Request[] = [];
	const sockets: Socket[] = [];
	const server = createServer((socket) => {
		sockets.push(socket);
		socket.on("error", () => {});
		let tail = "";
		socket.setEncoding("utf8").on("data", (chunk: string) => {
			const lines = (tail + chunk).split("\n");
			tail = lines.pop() ?? "";
			for (const line of lines) {
				if (!line) continue;
				const request = JSON.parse(line) as Request;
				requests.push(request);
				answer(socket, request);
			}
		});
	});
	await new Promise<void>((resolve) => server.listen(path, resolve));
	await chmod(path, 0o600);
	return {
		path,
		requests,
		sockets,
		server,
		close() {
			for (const socket of sockets) socket.destroy();
			server.close();
		},
	};
}

function autoAck(socket: Socket, request: Request) {
	socket.write(`${JSON.stringify({ id: request.id, result: { type: "subscription_started" } })}\n`);
}

function localEnv(socket: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
	return {
		...process.env,
		PI_HERDR_MACHINE: "",
		PI_HERDR_SESSION: "",
		PI_HERDR_BIN: FAKE,
		FAKE_HERDR_SOCKET: socket,
		FAKE_HERDR_LOG: "",
		...extra,
	};
}

async function waitFor(check: () => boolean, message: string, timeout = WAIT) {
	const until = Date.now() + timeout;
	while (!check()) {
		if (Date.now() > until) throw new Error(`Timed out: ${message}`);
		await delay(10);
	}
}

async function withDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
	const dir = await mkdtemp(join(tmpdir(), "tui-events-"));
	try {
		return await run(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

it("subscribes to global and per-pane topics, shares acknowledgement, and coalesces bursts", async () => {
	await withDir(async (dir) => {
		const herdr = await fakeHerdr(dir);
		const events = tuiEvents(localEnv(herdr.path), { ackMs: 300, retryMs: 20 });
		try {
			events.update([
				{ pane_id: "w1:p2" },
				{ pane_id: "bad id" },
				{ pane_id: "w1:p1" },
				{ pane_id: "x".repeat(129) },
			] as never);
			const first: string[] = [];
			const second: string[] = [];
			events.watch((signal) => first.push(signal));
			await waitFor(() => herdr.requests.length === 1, "first subscribe");
			const subscription = herdr.requests[0]!;
			assert.equal(subscription.method, "events.subscribe");
			const topics = subscription.params?.subscriptions ?? [];
			assert.ok(topics.some((item) => item.type === "layout.updated"));
			assert.ok(topics.some((item) => item.type === "pane.agent_detected"));
			assert.deepEqual(
				topics.filter((item) => item.pane_id),
				[
					{ type: "pane.agent_status_changed", pane_id: "w1:p1" },
					{ type: "pane.agent_status_changed", pane_id: "w1:p2" },
				],
			);
			await waitFor(() => first.includes("live"), "live acknowledgement");
			events.watch((signal) => second.push(signal));
			assert.deepEqual(second, ["live"], "a later listener learns the stream is live");
			herdr.sockets[0]!.write(
				'{"event":"pane.agent_status_changed","data":{"title":"secret"}}\n' +
					'{"event":"pane_created","data":{}}\n' +
					'{"event":"layout_updated","data":{}}\n',
			);
			await waitFor(() => first.includes("refresh"), "coalesced refresh");
			assert.deepEqual(first, ["live", "refresh"]);
			await delay(260);
			assert.deepEqual(first, ["live", "refresh"], "one signal for a burst, without event data");
			herdr.sockets[0]!.write('{"event":"unrelated_event","data":{}}\n{"result":{"type":"ok"}}\n');
			await delay(60);
			assert.deepEqual(first, ["live", "refresh"], "only known event envelopes invalidate");
		} finally {
			events.stop();
			herdr.close();
		}
	});
});

it("notifies polling on loss, resubscribes after malformed or oversized frames, and stops pending refreshes", async () => {
	await withDir(async (dir) => {
		const herdr = await fakeHerdr(dir);
		const events = tuiEvents(localEnv(herdr.path), { ackMs: 200, retryMs: 20 });
		const seen: string[] = [];
		try {
			events.watch((signal) => seen.push(signal));
			await waitFor(() => seen.includes("live"), "initial live");
			herdr.sockets[0]!.destroy();
			await waitFor(() => seen.includes("poll"), "poll on loss");
			await waitFor(() => herdr.requests.length === 2, "second subscribe");
			await waitFor(() => seen.filter((s) => s === "live").length === 2, "live after first resync");
			assert.deepEqual(seen, ["live", "poll", "live"]);

			// Split a malformed frame and an oversized tail across chunks; each forces a fresh subscription.
			herdr.sockets[1]!.write('{"event":');
			await delay(15);
			herdr.sockets[1]!.write("not-json}\n");
			await waitFor(() => herdr.requests.length === 3, "malformed resync");
			await waitFor(() => seen.filter((s) => s === "live").length === 3, "live after malformed");
			herdr.sockets[2]!.write("x".repeat(256 * 1024 + 1));
			await waitFor(() => herdr.requests.length === 4, "oversized resync");
			await waitFor(() => seen.filter((s) => s === "live").length === 4, "live after oversized");
			assert.equal(seen.filter((s) => s === "poll").length, 3);

			// A pending coalesced refresh is cleared when the stream closes.
			const before = seen.length;
			herdr.sockets[3]!.write('{"event":"pane_created","data":{}}\n');
			events.stop();
			await delay(260);
			assert.equal(seen.length, before, "stop cancels a pending refresh");
		} finally {
			events.stop();
			herdr.close();
		}
	});
});

it("retries when a subscription is not acknowledged in time", async () => {
	await withDir(async (dir) => {
		let silent = true;
		const herdr = await fakeHerdr(dir, (socket, request) => {
			if (silent) {
				silent = false;
				return;
			}
			autoAck(socket, request);
		});
		const events = tuiEvents(localEnv(herdr.path), { ackMs: 40, retryMs: 15 });
		const seen: string[] = [];
		try {
			events.watch((signal) => seen.push(signal));
			await waitFor(() => herdr.requests.length === 2, "resubscribe after acknowledgement timeout");
			await waitFor(() => seen.includes("live"), "live on the second attempt");
			assert.deepEqual(seen, ["live"], "an unacknowledged attempt never looked live");
		} finally {
			events.stop();
			herdr.close();
		}
	});
});

it("rebuilds pane filters from bounded snapshots and unsubscribes when the last page leaves", async () => {
	await withDir(async (dir) => {
		const herdr = await fakeHerdr(dir);
		const events = tuiEvents(localEnv(herdr.path), { ackMs: 300, retryMs: 20 });
		const a: string[] = [];
		const b: string[] = [];
		try {
			const many = Array.from({ length: 300 }, (_, index) => ({ pane_id: `w1:p${index}` }));
			events.update(many as never);
			const stopA = events.watch((signal) => a.push(signal));
			await waitFor(() => a.includes("live"), "live for the first page");
			const filters = (herdr.requests[0]!.params?.subscriptions ?? []).filter((item) => item.pane_id);
			const ids = filters.map((item) => item.pane_id ?? "");
			assert.equal(ids.length, 256);
			assert.deepEqual(ids, [...ids].sort(), "pane filters are ordered for stable subscriptions");
			assert.equal(ids[0], "w1:p0");
			const stopB = events.watch((signal) => b.push(signal));
			assert.deepEqual(b, ["live"]);
			events.update([{ pane_id: "w2:p9" }] as never);
			await waitFor(() => herdr.requests.length === 2, "filters changed");
			assert.deepEqual(
				(herdr.requests[1]!.params?.subscriptions ?? []).filter((item) => item.pane_id),
				[{ type: "pane.agent_status_changed", pane_id: "w2:p9" }],
			);
			await waitFor(() => a.filter((s) => s === "live").length === 2, "relive after filter change");
			assert.deepEqual(a, ["live", "poll", "live"]);
			stopA();
			await delay(30);
			assert.equal(herdr.requests.length, 2, "one page leaving keeps the shared subscription");
			stopB();
			await waitFor(() => herdr.sockets[1]?.destroyed === true, "last page closes the socket");
			await delay(60);
			assert.equal(herdr.requests.length, 2, "no reconnect after the last page leaves");
		} finally {
			events.stop();
			herdr.close();
		}
	});
});

it("reconnects immediately with fresh pane filters when a snapshot arrives during retry backoff", async () => {
	await withDir(async (dir) => {
		// A Herdr restart rejects subscriptions filtered to panes that no longer exist, until a snapshot retargets them.
		const herdr = await fakeHerdr(dir, (socket, request) => {
			const stale = (request.params?.subscriptions ?? []).some((item) => item.pane_id === "w1:p1");
			if (stale) socket.destroy();
			else autoAck(socket, request);
		});
		const events = tuiEvents(localEnv(herdr.path), { ackMs: 100, retryMs: 3000 });
		const seen: string[] = [];
		try {
			events.update([{ pane_id: "w1:p1" }] as never);
			events.watch((signal) => seen.push(signal));
			await waitFor(() => herdr.requests.length === 1, "first subscription with stale pane");
			await waitFor(() => herdr.sockets[0]?.destroyed === true, "rejected stale subscription closed");
			events.update([{ pane_id: "w1:p2" }] as never);
			await waitFor(() => herdr.requests.length === 2, "immediate resubscribe after snapshot", 1000);
			assert.deepEqual(
				(herdr.requests[1]?.params?.subscriptions ?? []).filter((item) => item.pane_id),
				[{ type: "pane.agent_status_changed", pane_id: "w1:p2" }],
			);
			await waitFor(() => seen.includes("live"), "live with fresh filters");
		} finally {
			events.stop();
			herdr.close();
		}
	});
});

it("retries promptly after a snapshot even when pane filters did not change", async () => {
	await withDir(async (dir) => {
		// A graceful Herdr restart may restore the same pane ids after the socket was lost during backoff.
		let rejected = false;
		const herdr = await fakeHerdr(dir, (socket, request) => {
			if (!rejected) {
				rejected = true;
				socket.destroy();
				return;
			}
			autoAck(socket, request);
		});
		const events = tuiEvents(localEnv(herdr.path), { ackMs: 100, retryMs: 3000 });
		const seen: string[] = [];
		try {
			events.update([{ pane_id: "w1:p1" }] as never);
			events.watch((signal) => seen.push(signal));
			await waitFor(() => herdr.sockets[0]?.destroyed === true, "first subscription closed");
			events.update([{ pane_id: "w1:p1" }] as never);
			await waitFor(() => herdr.requests.length === 2, "immediate retry after snapshot", 1000);
			await waitFor(() => seen.includes("live"), "live after retry");
		} finally {
			events.stop();
			herdr.close();
		}
	});
});

it("refuses remote, stale, inaccessible and mismatched local sockets", async () => {
	await withDir(async (dir) => {
		const herdr = await fakeHerdr(dir);
		const socket = herdr.path;
		const regular = join(dir, "not-a-socket");
		await writeFile(regular, "");
		const log = join(dir, "log.jsonl");
		const cases: [string, Record<string, string>][] = [
			["saved machine", { PI_HERDR_MACHINE: "ssh-box", FAKE_HERDR_LOG: log }],
			["protocol mismatch", { FAKE_HERDR_PROTOCOL: "21", FAKE_HERDR_LOG: log }],
			["incompatible server", { FAKE_HERDR_COMPATIBLE: "0", FAKE_HERDR_LOG: log }],
			["session mismatch", { PI_HERDR_SESSION: "other", FAKE_HERDR_SERVER_SESSION: "mine", FAKE_HERDR_LOG: log }],
		];
		for (const [name, extra] of cases) {
			const events = tuiEvents(localEnv(socket, extra), { ackMs: 100, retryMs: 20 });
			const seen: string[] = [];
			try {
				events.watch((signal) => seen.push(signal));
				await delay(120);
				assert.equal(herdr.requests.length, 0, name);
				assert.deepEqual(seen, []);
			} finally {
				events.stop();
			}
		}
		for (const [name, target] of [
			["regular file", regular],
			["missing path", join(dir, "absent.sock")],
		] as const) {
			const events = tuiEvents(localEnv(target), { ackMs: 100, retryMs: 20 });
			try {
				events.watch(() => {});
				await delay(120);
				assert.equal(herdr.requests.length, 0, name);
			} finally {
				events.stop();
			}
		}
		await chmod(herdr.path, 0o644);
		const shared = tuiEvents(localEnv(socket), { ackMs: 100, retryMs: 20 });
		try {
			shared.watch(() => {});
			await delay(120);
			assert.equal(herdr.requests.length, 0, "shared socket permissions");
		} finally {
			shared.stop();
		}
		herdr.close();
	});
});
