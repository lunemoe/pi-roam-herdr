import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { PAGE_SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { EVENTS_PATH } from "../paths.ts";
import { tuiRefresh } from "../tui-refresh.ts";

const OPEN = { timeout: 1500 };

type FetchCall = { readonly address: string; readonly init?: RequestInit };

class FakeWebSocket {
	static instances: FakeWebSocket[] = [];
	readonly url: string;
	onopen: (() => void) | null = null;
	onerror: ((event: Event) => void) | null = null;
	onclose: ((event: CloseEvent) => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	closed = false;

	constructor(url: string | URL) {
		this.url = typeof url === "string" ? url : url.href;
		FakeWebSocket.instances.push(this);
	}
	close() {
		this.closed = true;
	}
	open() {
		this.onopen?.();
	}
	message(data: string) {
		this.onmessage?.({ data } as MessageEvent);
	}
	remoteClose(code: number) {
		this.onclose?.({ code } as CloseEvent);
	}
}

type BrowserOptions = {
	readonly url?: string;
	readonly body?: Record<string, unknown>;
	readonly status?: number;
	readonly fetchError?: Error;
	readonly defer?: boolean;
};

/** Installs the browser globals tuiRefresh uses and restores them even when an assertion fails. */
function browser(options: BrowserOptions = {}) {
	const globals = globalThis as unknown as Record<string, unknown>;
	const keys = ["location", "sessionStorage", "fetch", "WebSocket"] as const;
	const saved = new Map<string, unknown>(keys.map((key) => [key, globals[key]]));
	const fetches: FetchCall[] = [];
	FakeWebSocket.instances = [];
	globals.location = { href: "http://pi.test/app", origin: "http://pi.test", protocol: "http:" };
	globals.sessionStorage = { getItem: (key: string) => (key === PAGE_SIGN_IN_STORAGE ? "token" : null) };
	globals.WebSocket = FakeWebSocket;
	globals.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const address = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		fetches.push({ address, init });
		if (options.fetchError) throw options.fetchError;
		if (options.defer) {
			await new Promise<never>((_, reject) => {
				const abort = () => reject(new DOMException("Aborted", "AbortError"));
				if (init?.signal?.aborted) abort();
				else init?.signal?.addEventListener("abort", abort, { once: true });
			});
		}
		const status = options.status ?? 200;
		const body = options.status
			? { ok: false, error: "forbidden" }
			: { ok: true, ...(options.body ?? { url: options.url ?? `http://pi.test${EVENTS_PATH}` }) };
		return new Response(JSON.stringify(body), { status });
	};
	return {
		fetches,
		restore() {
			for (const [key, value] of saved) {
				if (value === undefined) delete globals[key];
				else globals[key] = value;
			}
		},
	};
}

async function waitFor(check: () => boolean, message: string, timeout = OPEN.timeout) {
	const until = Date.now() + timeout;
	while (!check()) {
		if (Date.now() > until) throw new Error(`Timed out: ${message}`);
		await delay(5);
	}
}

it("opens the event socket after a snapshot request, reports live state, and coalesces signals", async () => {
	const b = browser();
	try {
		const status: boolean[] = [];
		let refreshed = 0;
		const refresh = tuiRefresh(
			() => refreshed++,
			(live) => status.push(live),
		);
		void refresh.start();
		void refresh.start();
		await waitFor(() => b.fetches.length === 1 && FakeWebSocket.instances.length === 1, "event socket");
		assert.equal(b.fetches[0]!.address, EVENTS_PATH);
		assert.equal(b.fetches[0]!.init?.method, "POST");
		assert.equal(new Headers(b.fetches[0]!.init?.headers).get("Authorization"), "Bearer token");
		const ws = FakeWebSocket.instances[0]!;
		assert.equal(ws.url, `ws://pi.test${EVENTS_PATH}`);
		ws.open();
		ws.message("live");
		assert.deepEqual(status, [true]);
		assert.equal(refreshed, 1);
		ws.message("refresh");
		assert.equal(refreshed, 2);
		ws.message("poll");
		assert.deepEqual(status, [true, false]);
		assert.equal(refreshed, 2);
		ws.message("ignored");
		assert.equal(refreshed, 2);
		ws.remoteClose(1000);
		assert.equal(status.at(-1), false);
		const before = b.fetches.length;
		void refresh.start();
		await delay(40);
		assert.equal(b.fetches.length, before, "a failed socket backs off before retrying");
		const now = Date.now;
		try {
			Date.now = () => now() + 4000;
			void refresh.start();
			await waitFor(() => b.fetches.length === before + 1 && FakeWebSocket.instances.length === 2, "retry");
		} finally {
			Date.now = now;
		}
		refresh.stop();
		assert.equal(FakeWebSocket.instances[1]!.closed, true);
	} finally {
		b.restore();
	}
});

it("asks for a snapshot check after a 4403 close without retrying immediately", async () => {
	const b = browser();
	try {
		const status: boolean[] = [];
		let refreshed = 0;
		const refresh = tuiRefresh(
			() => refreshed++,
			(live) => status.push(live),
		);
		void refresh.start();
		await waitFor(() => FakeWebSocket.instances.length === 1, "event socket");
		const ws = FakeWebSocket.instances[0]!;
		ws.open();
		ws.message("live");
		assert.deepEqual(status, [true]);
		ws.remoteClose(4403);
		assert.deepEqual(status, [true, false]);
		assert.equal(refreshed, 2, "a forbidden close rechecks owner access through the snapshot route");
		const before = b.fetches.length;
		void refresh.start();
		await delay(40);
		assert.equal(b.fetches.length, before, "revocation does not hammer the event route");
		refresh.stop();
	} finally {
		b.restore();
	}
});

it("treats foreign URLs, rejected requests and network failures as offline without opening a socket", async () => {
	const cases: [string, BrowserOptions][] = [
		["foreign origin", { url: `http://evil.test${EVENTS_PATH}` }],
		["other path", { url: "http://pi.test/elsewhere" }],
		["missing URL", { body: {} }],
		["forbidden", { status: 403 }],
		["network failure", { fetchError: new Error("offline") }],
	];
	for (const [name, options] of cases) {
		const b = browser(options);
		try {
			const status: boolean[] = [];
			let refreshed = 0;
			const refresh = tuiRefresh(
				() => refreshed++,
				(live) => status.push(live),
			);
			void refresh.start();
			await waitFor(() => b.fetches.length === 1, name);
			await delay(30);
			assert.equal(FakeWebSocket.instances.length, 0, name);
			assert.deepEqual(status, [false], name);
			assert.equal(refreshed, 0, name);
			refresh.stop();
		} finally {
			b.restore();
		}
	}
});

it("aborts an in-flight event request and closes a live socket on stop", async () => {
	const pending = browser({ defer: true });
	try {
		const status: boolean[] = [];
		const refresh = tuiRefresh(
			() => {},
			(live) => status.push(live),
		);
		void refresh.start();
		await waitFor(() => pending.fetches.length === 1, "pending request");
		refresh.stop();
		await delay(30);
		assert.deepEqual(status, [false]);
		assert.equal(FakeWebSocket.instances.length, 0);
	} finally {
		pending.restore();
	}
	const live = browser();
	try {
		const status: boolean[] = [];
		const refresh = tuiRefresh(
			() => {},
			(live) => status.push(live),
		);
		void refresh.start();
		await waitFor(() => FakeWebSocket.instances.length === 1, "live socket");
		const ws = FakeWebSocket.instances[0]!;
		ws.open();
		ws.message("live");
		assert.deepEqual(status, [true]);
		refresh.stop();
		assert.equal(ws.closed, true);
		assert.deepEqual(status, [true, false]);
		ws.remoteClose(1000);
		assert.deepEqual(status, [true, false], "a close after stop is ignored");
	} finally {
		live.restore();
	}
});
