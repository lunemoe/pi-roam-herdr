// The page test's side in the test process: writes the fake Herdr's state and log files, points the plugin's CLI at the
// fake binary, and reads what the plugin asked Herdr to do.

import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT, type PersonId } from "@earendil-works/pi-roam/v1";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";

const FAKE = fileURLToPath(new URL("./fixtures/fake-herdr.mjs", import.meta.url));

/** Points the plugin at the fake CLI with a fresh snapshot and log under the run's temporary folder. */
export async function setupHerdr(session: string): Promise<void> {
	const folder = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "zero-herdr-page-"));
	const state = join(folder, "state.json");
	const log = join(folder, "log.jsonl");
	const snapshot = {
		version: "0.9.5",
		focused_pane_id: "w1:p1",
		workspaces: [
			{ workspace_id: "w1", label: "Main", focused: true, active_tab_id: "w1:t1" },
			{ workspace_id: "w2", label: "Dashboard", active_tab_id: "w2:t1" },
		],
		tabs: [
			{ workspace_id: "w1", tab_id: "w1:t1", label: "Development" },
			{ workspace_id: "w1", tab_id: "w1:t2", label: "Tests" },
			{ workspace_id: "w2", tab_id: "w2:t1", label: "Preview" },
		],
		panes: [
			{
				pane_id: "w1:p1",
				terminal_id: "term_01",
				workspace_id: "w1",
				tab_id: "w1:t1",
				title: "API service",
				cwd: "/work/server",
				focused: true,
				agent: "pi",
				agent_status: "working",
			},
			{
				pane_id: "w1:p2",
				terminal_id: "term_02",
				workspace_id: "w1",
				tab_id: "w1:t1",
				title: "Shell",
				cwd: "/work/pi-roam-herdr",
				tokens: { pi_roam_shell: "build", pi_roam_session: session },
			},
			{
				pane_id: "w1:p3",
				terminal_id: "term_03",
				workspace_id: "w1",
				tab_id: "w1:t2",
				title: "Test runner",
				agent: "codex",
				agent_status: "blocked",
				cwd: "/work/ci",
				tokens: { pi_roam_session: session },
			},
			{
				pane_id: "w2:p1",
				terminal_id: "term_04",
				workspace_id: "w2",
				tab_id: "w2:t1",
				title: "Dev server",
				cwd: "/work/dashboard",
			},
		],
	};
	const screens = {
		"w1:p1": "one\n",
		"w1:p2": [
			"\x1b[36mpi-roam-herdr\x1b[0m \x1b[35mmain\x1b[0m",
			"\x1b[32m❯\x1b[0m npm run check",
			"",
			"\x1b[2m> pi-roam-herdr@0.6.0 check\x1b[0m",
			"\x1b[2m> tsc -p . && biome check . && pi-roam plugin check .\x1b[0m",
			"",
			"\x1b[32m✓\x1b[0m Checked 34 files in 60ms.",
			"\x1b[32m✓\x1b[0m No findings",
			"",
			"\x1b[32m❯\x1b[0m npm test",
			"\x1b[32m✓\x1b[0m Restores the selected shell",
			"\x1b[32m✓\x1b[0m Preserves keyboard input order",
			"\x1b[32m✓\x1b[0m Reads formatted output",
			"",
			"\x1b[36mpi-roam-herdr\x1b[0m \x1b[35mmain\x1b[0m",
			"\x1b[32m❯\x1b[0m ",
		].join("\n"),
	};
	writeFileSync(state, JSON.stringify({ snapshot, screens, serverRunning: true }));
	writeFileSync(log, "");
	chmodSync(FAKE, 0o755);
	// The spawned headless server gets a sanitized environment, so embed the test paths in its own copy.
	const fake = join(folder, "fake-herdr.mjs");
	writeFileSync(
		fake,
		readFileSync(FAKE, "utf8")
			.replaceAll("process.env.FAKE_HERDR_STATE", JSON.stringify(state))
			.replaceAll("process.env.FAKE_HERDR_LOG", JSON.stringify(log)),
	);
	chmodSync(fake, 0o755);
	process.env.PI_HERDR_BIN = fake;
	process.env.FAKE_HERDR_STATE = state;
	process.env.FAKE_HERDR_LOG = log;
	process.env.PI_HERDR_CONFIG_DIR = join(folder, "config");
	delete process.env.HERDR_BIN_PATH;
	delete process.env.PI_HERDR_MACHINE;
	delete process.env.PI_HERDR_SESSION;
}

/** A bearer token for the case's owner, so the page's fetch reaches the owner-only routes as a signed-in page does. */
export async function ownerToken(person: PersonId): Promise<string> {
	return caseServer().host.root(async (ctx) => {
		const auth = await ctx.get(SignIns, {});
		return (
			await auth.issue(
				{ person, name: "owner", subject: person, provider: "test", kind: "browser", label: "test" },
				ctx,
			)
		).token;
	}, BACKGROUND_CONTEXT);
}

/** Every invocation of the fake CLI so far, in the order it ran. */
export async function herdrCalls(): Promise<string[][]> {
	const log = process.env.FAKE_HERDR_LOG;
	if (log === undefined) return [];
	const text = readFileSync(log, "utf8");
	return text
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => JSON.parse(line) as string[]);
}

/** Adds an unrelated pane to the fake snapshot, to prove per-session UI ignores it. */
export async function addPane(pane: Record<string, unknown>) {
	const file = process.env.FAKE_HERDR_STATE!;
	const data = JSON.parse(readFileSync(file, "utf8"));
	data.snapshot.panes.push(pane);
	writeFileSync(file, JSON.stringify(data));
}

/** Changes one pane and the named agents in the fake snapshot before the next poll. */
export async function patchHerdrSnapshot(patch: {
	pane?: { id: string; changes: Record<string, unknown> };
	agents?: Record<string, unknown>[];
}): Promise<void> {
	const file = process.env.FAKE_HERDR_STATE!;
	const data = JSON.parse(readFileSync(file, "utf8"));
	if (patch.pane) {
		const pane = data.snapshot.panes.find((entry: { pane_id: string }) => entry.pane_id === patch.pane!.id);
		if (!pane) throw new Error(`missing fake pane ${patch.pane.id}`);
		Object.assign(pane, patch.pane.changes);
	}
	if (patch.agents) data.snapshot.agents = patch.agents;
	writeFileSync(file, JSON.stringify(data));
}

export async function removePane(id: string) {
	const file = process.env.FAKE_HERDR_STATE!;
	const data = JSON.parse(readFileSync(file, "utf8"));
	data.snapshot.panes = data.snapshot.panes.filter((pane: { pane_id: string }) => pane.pane_id !== id);
	writeFileSync(file, JSON.stringify(data));
}

/** A retained failure plus a previous matching success in the isolated test shell. */
export async function recordFailure() {
	const { ensureShellDirectory } = await import("../runner.ts");
	const { snapshot } = JSON.parse(readFileSync(process.env.FAKE_HERDR_STATE!, "utf8"));
	const root = await ensureShellDirectory(snapshot.panes[1]);
	const now = Date.now();
	const check = {
		command: "npm run verify",
		state: "completed",
		cwd: "/work/package",
		output: "private test output",
		skipped: 0,
	};
	writeFileSync(
		join(root, "history.json"),
		JSON.stringify([
			{ ...check, id: "run-failed", startedAt: now - 2000, finishedAt: now - 1000, exitCode: 1 },
			{ ...check, id: "run-past", startedAt: now - 5000, finishedAt: now - 4000, exitCode: 0 },
		]),
	);
}

/** A retained failure and later runs in the isolated test shell, with recorded Git snapshots unless disabled. */
export async function recordRecheckRuns(options: { git?: boolean } = {}) {
	const { ensureShellDirectory } = await import("../runner.ts");
	const { snapshot } = JSON.parse(readFileSync(process.env.FAKE_HERDR_STATE!, "utf8"));
	const root = await ensureShellDirectory(snapshot.panes[1]);
	const now = Date.now();
	const base = { command: "npm run verify", state: "completed", cwd: "/work/package", skipped: 0 };
	const git = (branch: string, commit: string, digest: string, at: number) =>
		options.git === false
			? {}
			: {
					git: {
						state: "repo",
						worktree: "/work/package",
						branch,
						commit: commit.repeat(40),
						dirty: false,
						statusDigest: digest,
						observedAt: at,
					},
				};
	const failOutput =
		"starting check\n" +
		"Error: boom: expected 2\n" +
		"    at check (/work/package/src/app.js:12:4)\n" +
		"Error at /work/package/src/no-line.ts\n";
	writeFileSync(
		join(root, "history.json"),
		JSON.stringify([
			{
				...base,
				...git("fix", "c", "status-c", now - 500),
				id: "run-pass",
				startedAt: now - 1000,
				finishedAt: now - 600,
				exitCode: 0,
				output: "ok",
			},
			{
				...base,
				...git("main", "b", "status-b", now - 1500),
				id: "run-retry",
				startedAt: now - 2500,
				finishedAt: now - 1600,
				exitCode: 1,
				output: failOutput,
			},
			{
				...base,
				...git("main", "a", "status-a", now - 3500),
				id: "run-failed",
				startedAt: now - 4500,
				finishedAt: now - 3600,
				exitCode: 1,
				output: failOutput,
			},
		]),
	);
}
export async function recordUncollected() {
	const { ensureShellDirectory, runCommand } = await import("../runner.ts");
	const { snapshot } = JSON.parse(readFileSync(process.env.FAKE_HERDR_STATE!, "utf8"));
	const root = await ensureShellDirectory(snapshot.panes[1]);
	const { runId } = await runCommand(root, "echo queued", 0, async () => {}, undefined, "1");
	writeFileSync(join(root, runId, "started"), "123\n");
	writeFileSync(join(root, runId, "status"), "0\n");
	return runId;
}

type EventServer = {
	folder: string;
	server: Server;
	sockets: Set<Socket>;
	requests: { id?: string; method?: string }[];
};
let eventServer: EventServer | undefined;
let activeRun: { root: string; id: string } | undefined;

/** Points the fake CLI at a private local socket and acknowledges event subscriptions, recording their count. */
export async function startEventSocket(): Promise<void> {
	const folder = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "zero-herdr-events-"));
	const path = join(folder, "herdr.sock");
	const sockets = new Set<Socket>();
	const requests: { id?: string; method?: string }[] = [];
	const server = createServer((socket) => {
		sockets.add(socket);
		socket.on("error", () => {});
		socket.on("close", () => sockets.delete(socket));
		let tail = "";
		socket.setEncoding("utf8").on("data", (chunk: string) => {
			const lines = (tail + chunk).split("\n");
			tail = lines.pop() ?? "";
			for (const line of lines) {
				if (!line) continue;
				const request = JSON.parse(line) as { id?: string; method?: string };
				requests.push(request);
				socket.write(`${JSON.stringify({ id: request.id, result: { type: "subscription_started" } })}\n`);
			}
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(path, () => {
			server.off("error", reject);
			resolve();
		});
	});
	await chmod(path, 0o600);
	process.env.FAKE_HERDR_SOCKET = path;
	eventServer = { folder, server, sockets, requests };
}

export async function eventSubscriptions(): Promise<number> {
	return eventServer?.requests.filter((request) => request.method === "events.subscribe").length ?? 0;
}

export async function sendHerdrEvent(event: string, data: Record<string, unknown> = {}): Promise<void> {
	const socket = [...(eventServer?.sockets ?? [])].at(-1);
	if (!socket) throw new Error("No local Herdr event socket is connected");
	socket.write(`${JSON.stringify({ event, data })}\n`);
}

export async function stopEventSocket(): Promise<void> {
	const current = eventServer;
	eventServer = undefined;
	delete process.env.FAKE_HERDR_SOCKET;
	if (!current) return;
	for (const socket of current.sockets) socket.destroy();
	await new Promise<void>((resolve) => current.server.close(() => resolve()));
	await rm(current.folder, { recursive: true, force: true });
}

export async function setPaneTokens(paneId: string, tokens: Record<string, string>): Promise<void> {
	const file = process.env.FAKE_HERDR_STATE!;
	const data = JSON.parse(readFileSync(file, "utf8"));
	const pane = data.snapshot.panes.find((item: { pane_id: string }) => item.pane_id === paneId);
	if (!pane) throw new Error(`missing fake pane ${paneId}`);
	pane.tokens = tokens;
	writeFileSync(file, JSON.stringify(data));
}

/** Creates a pending local shell run in the plugin's own private state folder, as the runner publishes it. */
export async function startLocalRun(paneId: string, runId: string, command: string): Promise<void> {
	if (!/^run-[a-zA-Z0-9]+$/.test(runId)) throw new Error("invalid run id");
	const data = JSON.parse(readFileSync(process.env.FAKE_HERDR_STATE!, "utf8"));
	const pane = data.snapshot.panes.find((item: { pane_id: string }) => item.pane_id === paneId);
	const { ensureShellDirectory } = await import("../runner.ts");
	const root = await ensureShellDirectory(pane);
	const dir = join(root, runId);
	await mkdir(dir, { mode: 0o700 });
	await writeFile(join(dir, "command"), `${command}\n`, { mode: 0o600 });
	await writeFile(join(root, "pending"), runId, { mode: 0o600 });
	activeRun = { root, id: runId };
}

export async function finishLocalRun(runId: string, exitCode = 0): Promise<void> {
	if (!activeRun || activeRun.id !== runId) throw new Error("no active local run");
	await writeFile(join(activeRun.root, runId, "status"), `${exitCode}\n`, { mode: 0o600 });
}

export async function clearLocalRun(): Promise<void> {
	const run = activeRun;
	activeRun = undefined;
	if (run) await rm(run.root, { recursive: true, force: true });
}

/** Makes the fake Herdr CLI behave like a stopped (or freshly started) local server. */
export async function setHerdrOffline(offline: boolean): Promise<void> {
	const file = process.env.FAKE_HERDR_STATE!;
	const data = JSON.parse(readFileSync(file, "utf8"));
	data.offline = offline;
	data.serverRunning = !offline;
	writeFileSync(file, JSON.stringify(data));
}

/** Writes the local automatic start setting the server route and settings row share. */
export async function setAutoStart(enabled: boolean): Promise<void> {
	const { writeAutoStart } = await import("../server-start.ts");
	await writeAutoStart(enabled, process.env);
}

export async function autoStartSetting(): Promise<boolean> {
	const { readAutoStart } = await import("../server-start.ts");
	return readAutoStart(process.env);
}

/** Makes snapshot reads fail with an ordinary (non-offline) Herdr error envelope. */
export async function setHerdrFailure(failure: { code: string; message: string } | null): Promise<void> {
	const file = process.env.FAKE_HERDR_STATE!;
	const data = JSON.parse(readFileSync(file, "utf8"));
	if (failure) data.failure = failure;
	else delete data.failure;
	writeFileSync(file, JSON.stringify(data));
}
