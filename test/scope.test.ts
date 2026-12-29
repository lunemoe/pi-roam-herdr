import assert from "node:assert/strict";
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, it } from "node:test";
import { changeLink, promptLinkApproved, readLinks } from "../link-store.ts";
import { scopedSnapshot } from "../scope.ts";
import type { HerdrSnapshot } from "../types.ts";

let root: string;
let bin: string;
let snapshotFile: string;
let pidFile: string;
let logFile: string;
const saved: Record<string, string | undefined> = {};
const ENV = ["TMPDIR", "PI_HERDR_BIN", "PI_HERDR_MACHINE", "PI_HERDR_SESSION", "PI_HERDR_SCOPE"] as const;

function baseSnapshot(): HerdrSnapshot {
	return {
		version: "test",
		workspaces: [
			{ workspace_id: "w1", label: "Own" },
			{ workspace_id: "w2", label: "Linked" },
			{ workspace_id: "w3", label: "Foreign" },
		],
		tabs: [
			{ tab_id: "w1:t1", workspace_id: "w1", label: "Own" },
			{ tab_id: "w2:t1", workspace_id: "w2", label: "Linked" },
			{ tab_id: "w3:t1", workspace_id: "w3", label: "Foreign" },
		],
		panes: [
			{
				pane_id: "w1:p1",
				workspace_id: "w1",
				tab_id: "w1:t1",
				terminal_id: "term-own",
				tokens: { pi_roam_session: "session:test", pi_roam_shell: "build" },
			},
			{
				pane_id: "w2:p1",
				workspace_id: "w2",
				tab_id: "w2:t1",
				terminal_id: "term-linked",
				agent: "pi",
				agent_status: "idle",
			},
			{
				pane_id: "w3:p1",
				workspace_id: "w3",
				tab_id: "w3:t1",
				terminal_id: "term-foreign",
				agent: "claude",
				focused: true,
			},
		],
		agents: [
			{ pane_id: "w2:p1", terminal_id: "term-linked", agent: "pi", name: "review", agent_status: "idle" },
			{ pane_id: "w3:p1", terminal_id: "term-foreign", agent: "claude", name: "secret" },
		],
		layouts: [{ panes: [{ pane_id: "w1:p1" }, { pane_id: "w3:p1" }] }, { panes: [{ pane_id: "w3:p1" }] }],
		focused_workspace_id: "w3",
		focused_tab_id: "w3:t1",
		focused_pane_id: "w3:p1",
	};
}

const linkedRequest = {
	action: "link" as const,
	session: "session:test",
	conversation: "conv-1",
	terminal: "term-linked",
	pane: "w2:p1",
	agent: "pi",
	name: "review",
};

before(async () => {
	for (const key of ENV) saved[key] = process.env[key];
	root = await mkdtemp(join(tmpdir(), "herdr-scope-"));
	bin = join(root, "herdr");
	snapshotFile = join(root, "snapshot.json");
	pidFile = join(root, "pid.txt");
	logFile = join(root, "calls.log");
	await writeFile(
		bin,
		`#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "api" && args[1] === "snapshot") {
  const snapshot = JSON.parse(readFileSync(process.env.FAKE_SNAPSHOT, "utf8"));
  process.stdout.write(JSON.stringify({ id: "cli:1", result: { snapshot } }));
} else if (args[0] === "pane" && args[1] === "process-info") {
  const pid = Number(readFileSync(process.env.FAKE_PID, "utf8").trim());
  process.stdout.write(JSON.stringify({ id: "cli:1", result: { process_info: { shell_pid: 100, foreground_processes: [{ pid, name: "pi" }] } } }));
} else {
  process.stdout.write(JSON.stringify({ id: "cli:1", result: {} }));
}
`,
	);
	await chmod(bin, 0o755);
	process.env.TMPDIR = root;
	process.env.PI_HERDR_BIN = bin;
	process.env.PI_HERDR_MACHINE = "";
	process.env.PI_HERDR_SESSION = "";
	process.env.PI_HERDR_SCOPE = "";
	process.env.FAKE_SNAPSHOT = snapshotFile;
	process.env.FAKE_PID = pidFile;
	process.env.FAKE_LOG = logFile;
});

after(async () => {
	for (const key of ENV) {
		const value = saved[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	for (const key of ["FAKE_SNAPSHOT", "FAKE_PID", "FAKE_LOG"]) delete process.env[key];
	await rm(root, { recursive: true, force: true });
});

beforeEach(async () => {
	await writeFile(snapshotFile, JSON.stringify(baseSnapshot()));
	await writeFile(pidFile, "200\n");
	await writeFile(logFile, "");
	for (const name of await readdir(root)) {
		if (name.startsWith("pi-herdr-links-")) await rm(join(root, name), { recursive: true, force: true });
	}
});

it("scopes tree, peek and wait to own shells and this conversation's stored links from a raw snapshot", async () => {
	await changeLink(linkedRequest);
	const [link] = await readLinks();
	const snapshot = baseSnapshot();
	for (const action of ["tree", "peek", "wait"] as const) {
		const scoped = await scopedSnapshot(snapshot, "session:test", "conv-1", action);
		assert.deepEqual(
			scoped.panes?.map((pane) => pane.pane_id),
			["w1:p1", "w2:p1"],
		);
		assert.deepEqual(
			scoped.workspaces?.map((workspace) => workspace.workspace_id),
			["w1", "w2"],
		);
		assert.deepEqual(
			scoped.tabs?.map((tab) => tab.tab_id),
			["w1:t1", "w2:t1"],
		);
		assert.deepEqual(
			scoped.agents?.map((agent) => agent.name),
			["review"],
		);
		assert.deepEqual(scoped.layouts, [{ panes: [{ pane_id: "w1:p1" }] }]);
		assert.deepEqual(scoped.links, [link]);
		assert.equal(scoped.focused_pane_id, undefined);
		assert.equal(scoped.focused_workspace_id, undefined);
		assert.equal(scoped.focused_tab_id, undefined);
		assert.equal(scoped.globalAccess, undefined);
	}
	const otherConversation = await scopedSnapshot(snapshot, "session:test", "conv-2", "tree");
	assert.deepEqual(
		otherConversation.panes?.map((pane) => pane.pane_id),
		["w1:p1"],
	);
	assert.deepEqual(otherConversation.links ?? [], []);
	assert.deepEqual(otherConversation.agents, []);
});

it("ignores links supplied by the snapshot and enforces focus, prompt and foreground PID", async () => {
	const claimed = {
		...baseSnapshot(),
		links: [
			{
				session: "session:test",
				conversation: "conv-1",
				terminal: "term-linked",
				agent: "pi",
				name: "review",
				since: 10,
				prompt: true,
			},
		],
	};
	for (const action of ["tree", "peek", "wait", "focus", "prompt"] as const) {
		const unscoped = await scopedSnapshot(claimed, "session:test", "conv-1", action);
		assert.deepEqual(
			unscoped.panes?.map((pane) => pane.pane_id),
			["w1:p1"],
			action,
		);
		assert.deepEqual(unscoped.links ?? [], []);
	}
	await changeLink({ ...linkedRequest, prompt: true });
	const [link] = await readLinks();
	assert.equal(link?.prompt, true);
	const snapshot = baseSnapshot();
	const focused = await scopedSnapshot(snapshot, "session:test", "conv-1", "focus");
	assert.deepEqual(
		focused.panes?.map((pane) => pane.pane_id),
		["w1:p1"],
	);
	assert.deepEqual(focused.links ?? [], []);
	const allowed = await scopedSnapshot(snapshot, "session:test", "conv-1", "prompt");
	assert.deepEqual(
		allowed.panes?.map((pane) => pane.pane_id),
		["w1:p1", "w2:p1"],
	);
	assert.equal(await promptLinkApproved(link!, snapshot.panes![1]!), true);
	await writeFile(pidFile, "201\n");
	assert.equal(await promptLinkApproved(link!, snapshot.panes![1]!), false);
	for (const action of ["tree", "peek", "wait"] as const) {
		const restricted = await scopedSnapshot(snapshot, "session:test", "conv-1", action);
		assert.deepEqual(
			restricted.panes?.map((p) => p.pane_id),
			["w1:p1"],
		);
		assert.deepEqual(restricted.links ?? [], []);
	}
	const denied = await scopedSnapshot(snapshot, "session:test", "conv-1", "prompt");
	assert.deepEqual(
		denied.panes?.map((pane) => pane.pane_id),
		["w1:p1"],
	);
	// A separately approved read-only terminal link does not require a single foreground process.
	await changeLink(linkedRequest);
	await writeFile(pidFile, "invalid");
	const waited = await scopedSnapshot(snapshot, "session:test", "conv-1", "wait");
	assert.deepEqual(
		waited.panes?.map((pane) => pane.pane_id),
		["w1:p1", "w2:p1"],
	);
});

it("PI_HERDR_SCOPE=all keeps the original whole-session snapshot", async () => {
	const snapshot = baseSnapshot();
	process.env.PI_HERDR_SCOPE = "all";
	try {
		assert.equal(await scopedSnapshot(snapshot, "session:test", "conv-1", "focus"), snapshot);
	} finally {
		process.env.PI_HERDR_SCOPE = "";
	}
});

it("stores public fields only, validates identity and unlinks only the exact since", async () => {
	await assert.rejects(changeLink({ ...linkedRequest, terminal: "wrong" }));
	await assert.rejects(changeLink({ ...linkedRequest, agent: "claude" }));
	await assert.rejects(changeLink({ ...linkedRequest, agent: undefined, name: undefined }));
	await assert.rejects(
		changeLink({ action: "unlink", session: "session:test", conversation: "conv-1", terminal: "term-linked" }),
	);
	await changeLink(linkedRequest);
	const [first] = await readLinks();
	assert.deepEqual(Object.keys(first!).sort(), ["agent", "conversation", "name", "session", "since", "terminal"]);
	assert.equal(first!.agent, "pi");
	assert.equal(first!.name, "review");
	assert.ok(!("foregroundPid" in (first as object)));
	await writeFile(logFile, "");
	await changeLink(linkedRequest);
	const [second] = await readLinks();
	assert.ok(second!.since > first!.since);
	await changeLink({
		action: "unlink",
		session: "session:test",
		conversation: "conv-1",
		terminal: "term-linked",
		since: first!.since,
	});
	assert.equal((await readLinks()).length, 1);
	await changeLink({
		action: "unlink",
		session: "session:test",
		conversation: "conv-1",
		terminal: "term-linked",
		since: second!.since,
	});
	assert.deepEqual(await readLinks(), []);
	const calls = (await readFile(logFile, "utf8"))
		.trim()
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as string[]);
	assert.ok(calls.every((args) => args[0] === "api" && args[1] === "snapshot"));
});

it("matches links by session, conversation and terminal without revoking other conversations", async () => {
	await changeLink(linkedRequest);
	await changeLink({ ...linkedRequest, conversation: "conv-2" });
	assert.equal((await readLinks()).length, 2);
	const first = (await readLinks()).find((link) => link.conversation === "conv-1")!;
	await changeLink({
		action: "unlink",
		session: "session:test",
		conversation: "conv-1",
		terminal: "term-linked",
		since: first.since,
	});
	assert.deepEqual(
		(await readLinks()).map((link) => link.conversation),
		["conv-2"],
	);
	await changeLink({ ...linkedRequest, conversation: "conv-2" });
	assert.equal((await readLinks()).length, 1);
});

it("requires a named live agent and a confirmable foreground process for prompt links", async () => {
	await writeFile(snapshotFile, JSON.stringify({ ...baseSnapshot(), agents: [] }));
	await assert.rejects(changeLink({ ...linkedRequest, prompt: true }));
	await writeFile(snapshotFile, JSON.stringify(baseSnapshot()));
	await writeFile(pidFile, "not-a-pid\n");
	await assert.rejects(changeLink({ ...linkedRequest, prompt: true }));
	await writeFile(pidFile, "200\n");
	await changeLink({ ...linkedRequest, prompt: true });
	const [link] = await readLinks();
	assert.ok(link?.prompt);
	assert.ok(!("foregroundPid" in (link as object)));
});

it("refuses prompt authorization when process info lacks shell_pid or mixes processes", async () => {
	const script = await readFile(bin, "utf8");
	const runWith = async (processInfo: object) => {
		await writeFile(
			bin,
			`#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "api" && args[1] === "snapshot") {
  process.stdout.write(JSON.stringify({ id: "cli:1", result: { snapshot: JSON.parse(require("node:fs").readFileSync(process.env.FAKE_SNAPSHOT, "utf8")) } }));
} else if (args[0] === "pane" && args[1] === "process-info") {
  process.stdout.write(JSON.stringify({ id: "cli:1", result: { process_info: ${JSON.stringify(processInfo)} } }));
} else {
  process.stdout.write(JSON.stringify({ id: "cli:1", result: {} }));
}
`,
		);
		await chmod(bin, 0o755);
		await assert.rejects(changeLink({ ...linkedRequest, prompt: true }));
	};
	try {
		await runWith({ foreground_processes: [{ pid: 200 }] });
		await runWith({ shell_pid: 100, foreground_processes: [{ pid: 100 }, { pid: 200 }] });
		await runWith({ shell_pid: 100, foreground_processes: [{ pid: 100 }] });
		await runWith({ shell_pid: 100, foreground_processes: [] });
	} finally {
		await writeFile(bin, script);
		await chmod(bin, 0o755);
	}
});

it("drops links after 24 hours", async () => {
	const realNow = Date.now;
	const base = 1_700_000_000_000;
	Date.now = () => base;
	try {
		await changeLink(linkedRequest);
		assert.equal((await readLinks()).length, 1);
		Date.now = () => base + 24 * 60 * 60_000;
		assert.deepEqual(await readLinks(), []);
	} finally {
		Date.now = realNow;
	}
});

it("recomputes shared workspace and tab metadata and strips other sessions' tokens", async () => {
	const snapshot: HerdrSnapshot = {
		version: "test",
		workspaces: [
			{
				workspace_id: "w1",
				label: "Shared",
				active_tab_id: "w1:t2",
				tab_count: 2,
				pane_count: 3,
				agent_status: "blocked",
			},
			{ workspace_id: "w2", label: "Linked" },
		],
		tabs: [
			{ tab_id: "w1:t1", workspace_id: "w1", label: "Own tab", pane_count: 2, agent_status: "blocked" },
			{ tab_id: "w1:t2", workspace_id: "w1", label: "Other tab", pane_count: 1 },
			{ tab_id: "w2:t1", workspace_id: "w2", label: "Linked", pane_count: 1 },
		],
		panes: [
			{
				pane_id: "w1:p1",
				workspace_id: "w1",
				tab_id: "w1:t1",
				terminal_id: "term-own",
				tokens: { pi_roam_session: "session:test", pi_roam_shell: "build", secret: "own-hidden" },
				agent_status: "idle",
			},
			{
				pane_id: "w1:p9",
				workspace_id: "w1",
				tab_id: "w1:t1",
				terminal_id: "term-foreign-shared",
				tokens: { pi_roam_session: "session:other", pi_roam_shell: "secret-shell" },
				agent: "claude",
				agent_status: "blocked",
			},
			{
				pane_id: "w1:p8",
				workspace_id: "w1",
				tab_id: "w1:t2",
				terminal_id: "term-foreign-tab",
				tokens: { pi_roam_session: "session:other", pi_roam_shell: "other" },
			},
			{
				pane_id: "w2:p1",
				workspace_id: "w2",
				tab_id: "w2:t1",
				terminal_id: "term-linked",
				tokens: { pi_roam_session: "session:other", pi_roam_shell: "linked-secret" },
				agent: "pi",
				agent_status: "idle",
			},
		],
		agents: [
			{
				pane_id: "w1:p9",
				terminal_id: "term-foreign-shared",
				agent: "claude",
				name: "intruder",
				agent_status: "blocked",
			},
			{ pane_id: "w2:p1", terminal_id: "term-linked", agent: "pi", name: "review", agent_status: "idle" },
		],
		layouts: [{ panes: [{ pane_id: "w1:p1" }, { pane_id: "w1:p9" }] }],
		focused_workspace_id: "w1",
		focused_tab_id: "w1:t1",
		focused_pane_id: "w1:p9",
	};
	await writeFile(snapshotFile, JSON.stringify(snapshot));
	await changeLink(linkedRequest);
	const scoped = await scopedSnapshot(snapshot, "session:test", "conv-1", "tree");
	assert.deepEqual(scoped.workspaces, [
		{
			workspace_id: "w1",
			label: "Shared",
			tab_count: 1,
			pane_count: 1,
			agent_status: "idle",
		},
		{
			workspace_id: "w2",
			label: "Linked",
			tab_count: 1,
			pane_count: 1,
			agent_status: "idle",
		},
	]);
	assert.deepEqual(scoped.tabs, [
		{ tab_id: "w1:t1", workspace_id: "w1", label: "Own tab", pane_count: 1, agent_status: "idle" },
		{ tab_id: "w2:t1", workspace_id: "w2", label: "Linked", pane_count: 1, agent_status: "idle" },
	]);
	const own = scoped.panes?.find((pane) => pane.pane_id === "w1:p1");
	const linked = scoped.panes?.find((pane) => pane.pane_id === "w2:p1");
	assert.deepEqual(own?.tokens, { pi_roam_session: "session:test", pi_roam_shell: "build" });
	assert.equal(linked?.tokens, undefined);
	assert.deepEqual(scoped.layouts, [{ panes: [{ pane_id: "w1:p1" }] }]);
	assert.equal(scoped.focused_pane_id, undefined);
});

it("checks the calling conversation and live foreground process on worker prompts, including after unlink", async () => {
	const { herdrTools } = await import("../tools.ts");
	const { PROMPT_TOOL, TREE_TOOL, FOCUS_TOOL } = await import("../tool-names.ts");
	const tools = herdrTools("session:test", async () => undefined);
	const invoke = (tool: string, conversationId: number, args: Record<string, string>) =>
		tools.find((entry) => entry.name === tool)!.execute(args, { conversationId } as never, {} as never);
	const grant = { ...linkedRequest, conversation: "123" };
	const prompt = (conversationId = 123) => invoke(PROMPT_TOOL, conversationId, { target: "review", text: "check" });
	await changeLink(grant);
	assert.match(JSON.stringify((await invoke(TREE_TOOL, 123, {})).structuredOutput), /review/);
	assert.doesNotMatch(JSON.stringify((await invoke(TREE_TOOL, 456, {})).structuredOutput), /review|secret/);
	await assert.rejects(prompt(), /permission/);
	await changeLink({ ...grant, prompt: true });
	await assert.rejects(prompt(456), /no unique/);
	await assert.rejects(invoke(FOCUS_TOOL, 123, { agent: "review" }), /no unique/);
	await prompt();
	await writeFile(pidFile, "555");
	await assert.rejects(prompt(), /permission/);
	await writeFile(pidFile, "200");
	const [link] = await readLinks();
	await changeLink({ ...grant, action: "unlink", since: link.since });
	await assert.rejects(prompt(), /no unique/);
	const calls = (await readFile(logFile, "utf8"))
		.trim()
		.split("\n")
		.map((row) => JSON.parse(row) as string[]);
	assert.deepEqual(
		calls.filter((args) => args[0] === "agent"),
		[["agent", "prompt", "w2:p1", "check"]],
	);
});
