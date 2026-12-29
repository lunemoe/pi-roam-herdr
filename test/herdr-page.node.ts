// The page test's side in the test process: writes the fake Herdr's state and log files, points the plugin's CLI at the
// fake binary, and reads what the plugin asked Herdr to do.

import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PersonId } from "@earendil-works/pi-roam/v1";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";

const FAKE = fileURLToPath(new URL("./fixtures/fake-herdr.mjs", import.meta.url));

/** Points the plugin at the fake CLI with a fresh snapshot and log under the run's temporary folder. */
export async function setupHerdr(): Promise<void> {
	const folder = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "zero-herdr-page-"));
	const state = join(folder, "state.json");
	const log = join(folder, "log.jsonl");
	const snapshot = {
		version: "0.9.5",
		workspaces: [{ workspace_id: "w1", label: "Main", focused: true, active_tab_id: "w1:t1" }],
		panes: [
			{ pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", title: "shell one", cwd: "/tmp" },
			{ pane_id: "w1:p2", workspace_id: "w1", tab_id: "w1:t1", title: "shell two", cwd: "/tmp" },
		],
	};
	const screens = { "w1:p1": "one\n", "w1:p2": "two\n" };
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
	return caseServer().token({ kind: "person", person, name: "owner" });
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
