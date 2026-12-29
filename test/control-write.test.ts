// Coordination uses stable terminal IDs for identity and separate owner/agent checks for permission.
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { assertAgentWrite, releaseControl, takeControl } from "../control.ts";
import { herdrSnapshot } from "../herdr-cli.ts";
import { freshPane } from "../identity.ts";
import {
	InputRejectedError,
	isInputRejected,
	launchAgentPrompt,
	sendPageInput,
	sendPaneInput,
	withAgentLock,
} from "../pane-input.ts";

async function setup(t: { after(fn: () => Promise<void>): void }) {
	const root = await mkdtemp(join(tmpdir(), "herdr-write-"));
	const log = join(root, "calls.log");
	const bin = join(root, "fake-herdr.mjs");
	const previous = {
		TMPDIR: process.env.TMPDIR,
		BIN: process.env.PI_HERDR_BIN,
		MACHINE: process.env.PI_HERDR_MACHINE,
		SESSION: process.env.PI_HERDR_SESSION,
	};
	process.env.TMPDIR = root;
	process.env.PI_HERDR_BIN = bin;
	delete process.env.PI_HERDR_MACHINE;
	delete process.env.PI_HERDR_SESSION;
	await writeFile(log, "");
	await writeFile(
		bin,
		`#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "api") console.log(JSON.stringify({ id: "t", result: { snapshot: { panes: [{ pane_id: "w1:p1", terminal_id: "term_1", workspace_id: "w1", tab_id: "w1:t1", tokens: { pi_roam_session: "session:s", pi_roam_shell: "build" } }] } } }));
else if (args[0] === "agent" && args[1] === "prompt" && args.includes("--wait")) {
  await new Promise((done) => setTimeout(done, 450));
  appendFileSync(${JSON.stringify(log)}, JSON.stringify(["prompt-done"]) + "\\n");
  console.log(JSON.stringify({ id: "t", result: { state: "idle" } }));
} else console.log(JSON.stringify({ id: "t", result: {} }));
`,
	);
	await chmod(bin, 0o755);
	t.after(async () => {
		for (const [env, value] of [
			["TMPDIR", previous.TMPDIR],
			["PI_HERDR_BIN", previous.BIN],
			["PI_HERDR_MACHINE", previous.MACHINE],
			["PI_HERDR_SESSION", previous.SESSION],
		] as const) {
			if (value === undefined) delete process.env[env];
			else process.env[env] = value;
		}
		await rm(root, { recursive: true, force: true });
	});
	const calls = async () =>
		(await readFile(log, "utf8"))
			.trim()
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as string[]);
	return { calls };
}

it("refuses agent input before sending after takeover or tag replacement, while page input stays available", async (t) => {
	const { calls } = await setup(t);
	const pane = freshPane(await herdrSnapshot(), "w1:p1", "term_1")!;
	await takeControl(pane);
	await assert.rejects(
		sendPaneInput({ pane: "w1:p1", text: "agent" }, "term_1", { session: "session:s", shell: "build" }),
		(error) => isInputRejected(error) && (error as Error).message.includes("manual control"),
	);
	assert.ok(!(await calls()).some((args) => args[0] === "pane"));
	await sendPageInput({ pane: "w1:p1", text: "owner" }, "term_1");
	assert.ok((await calls()).some((args) => args[0] === "pane" && args[1] === "send-text" && args[3] === "owner"));
	await releaseControl(pane);
	await assert.rejects(
		sendPaneInput({ pane: "w1:p1", text: "wrong" }, "term_1", { session: "session:s", shell: "other" }),
		(error) => error instanceof InputRejectedError && isInputRejected(error),
	);
	await assert.rejects(assertAgentWrite({ ...pane, terminal_id: undefined }, "send"), /stable terminal id/);
});

it("keeps native agent prompt waiting semantics but releases locks before the wait ends", async (t) => {
	const { calls } = await setup(t);
	const owner = { session: "session:s", shell: "build" };
	const { pending } = await withAgentLock({ pane: "w1:p1", terminal: "term_1" }, "prompt", owner, () => ({
		pending: launchAgentPrompt(["agent", "prompt", "w1:p1", "hello", "--wait", "--timeout", "5000"], 6000),
	}));
	await sendPaneInput({ pane: "w1:p1", text: "owner" }, "term_1", owner);
	const result = await pending;
	assert.deepEqual(result, { state: "idle" });
	const log = await calls();
	assert.equal(log.filter((args) => args[0] === "agent").length, 1);
	assert.ok(log.some((args) => args[0] === "agent" && args.includes("--wait") && args.includes("5000")));
	const promptAt = log.findIndex((args) => args[0] === "agent");
	const inputAt = log.findIndex((args) => args[0] === "pane" && args[1] === "send-text");
	const doneAt = log.findIndex((args) => args[0] === "prompt-done");
	assert.ok(promptAt >= 0 && inputAt > promptAt && doneAt > inputAt, JSON.stringify(log));
});
