// The page test's side in the test process: writes the fake Herdr's state and log files, points the plugin's CLI at the
// fake binary, and reads what the plugin asked Herdr to do.

import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
	writeFileSync(state, JSON.stringify({ snapshot, screens }));
	writeFileSync(log, "");
	chmodSync(FAKE, 0o755);
	process.env.PI_HERDR_BIN = FAKE;
	process.env.FAKE_HERDR_STATE = state;
	process.env.FAKE_HERDR_LOG = log;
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
export async function recordUncollected() {
	const { ensureShellDirectory, runCommand } = await import("../runner.ts");
	const { snapshot } = JSON.parse(readFileSync(process.env.FAKE_HERDR_STATE!, "utf8"));
	const root = await ensureShellDirectory(snapshot.panes[1]);
	const { runId } = await runCommand(root, "echo queued", 0, async () => {}, undefined, "1");
	writeFileSync(join(root, runId, "started"), "123\n");
	writeFileSync(join(root, runId, "status"), "0\n");
	return runId;
}
