import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { isControlError, releaseControl, takeControl } from "../control.ts";
import { ownerDeliveries, ownerDelivery, workerDelivery } from "../delivery.ts";
import { canDispatch, type Delivery, liveStatus, phase } from "../delivery-model.ts";
import { listDeliveries } from "../delivery-store.ts";
import { herdrSnapshot } from "../herdr-cli.ts";
import { changeLink, readLinks } from "../link-store.ts";
import { DELIVERY_TOOL, PROMPT_TOOL } from "../tool-names.ts";
import { herdrTools } from "../tools.ts";
import type { HerdrPane, HerdrSnapshot } from "../types.ts";

const ENV = [
	"TMPDIR",
	"PI_HERDR_BIN",
	"PI_HERDR_MACHINE",
	"PI_HERDR_SESSION",
	"PI_HERDR_SCOPE",
	"FAKE_SNAPSHOT",
	"FAKE_PID",
	"FAKE_PROMPT",
	"FAKE_LOG",
] as const;

function baseSnapshot(): HerdrSnapshot {
	return {
		version: "test",
		workspaces: [{ workspace_id: "w2", label: "Linked" }],
		tabs: [{ tab_id: "w2:t1", workspace_id: "w2" }],
		panes: [
			{
				pane_id: "w2:p1",
				workspace_id: "w2",
				tab_id: "w2:t1",
				terminal_id: "term-linked",
				agent: "codex",
				agent_status: "idle",
			},
		],
		agents: [
			{
				pane_id: "w2:p1",
				terminal_id: "term-linked",
				agent: "codex",
				name: "review",
				agent_status: "idle",
			},
		],
	};
}

const session = "session:test";
const conversation = "123";
const scope = { session, conversation };
const linkedRequest = {
	action: "link" as const,
	session,
	conversation,
	terminal: "term-linked",
	pane: "w2:p1",
	agent: "codex",
	name: "review",
};

async function setup(t: { after(fn: () => Promise<void>): void }) {
	const saved: Record<string, string | undefined> = {};
	for (const key of ENV) saved[key] = process.env[key];
	const root = await mkdtemp(join(tmpdir(), "herdr-delivery-"));
	const bin = join(root, "herdr");
	const snapshotFile = join(root, "snapshot.json");
	const pidFile = join(root, "pid.txt");
	const promptFile = join(root, "prompt.txt");
	const logFile = join(root, "calls.log");
	await writeFile(
		bin,
		`#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\\n");
const out = (result) => process.stdout.write(JSON.stringify({ id: "cli:test", result }));
if (args[0] === "api" && args[1] === "snapshot") {
  out({ snapshot: JSON.parse(readFileSync(process.env.FAKE_SNAPSHOT, "utf8")) });
} else if (args[0] === "pane" && args[1] === "process-info") {
  const raw = readFileSync(process.env.FAKE_PID, "utf8").trim();
  const processes = raw === "empty" ? [] : [{ pid: Number(raw), name: "codex" }];
  out({ process_info: { shell_pid: 100, foreground_processes: processes } });
} else if (args[0] === "agent" && args[1] === "prompt") {
  if (readFileSync(process.env.FAKE_PROMPT, "utf8").trim() === "error") {
    process.stdout.write(JSON.stringify({ id: "cli:test", error: { code: "agent_blocked", message: "agent is blocked" } }));
    process.exit(1);
  }
  out({ state: "idle" });
} else out({});
`,
	);
	await chmod(bin, 0o755);
	Object.assign(process.env, {
		TMPDIR: root,
		PI_HERDR_BIN: bin,
		PI_HERDR_MACHINE: "",
		PI_HERDR_SESSION: "",
		PI_HERDR_SCOPE: "",
		FAKE_SNAPSHOT: snapshotFile,
		FAKE_PID: pidFile,
		FAKE_PROMPT: promptFile,
		FAKE_LOG: logFile,
	});
	await writeFile(snapshotFile, JSON.stringify(baseSnapshot()));
	await writeFile(pidFile, "200\n");
	await writeFile(promptFile, "ok\n");
	await writeFile(logFile, "");
	t.after(async () => {
		for (const key of ENV) {
			const value = saved[key];
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		await rm(root, { recursive: true, force: true });
	});
	const tools = herdrTools(session, async () => undefined);
	const invoke = async (tool: string, args: Record<string, unknown>) => {
		const result = await tools
			.find((entry) => entry.name === tool)!
			.execute(args, { conversationId: 123 } as never, {} as never);
		return result.structuredOutput as Record<string, unknown>;
	};
	const calls = async () => {
		const text = await readFile(logFile, "utf8");
		return text
			.trim()
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as string[]);
	};
	const prompts = async () => (await calls()).filter((args) => args[0] === "agent" && args[1] === "prompt");
	return { invoke, calls, prompts, snapshotFile, pidFile, promptFile, root };
}

it("requires an explicit prompt grant, sends only the prompt text and records criteria locally", async (t) => {
	const { invoke, prompts, calls } = await setup(t);
	await assert.rejects(
		invoke(PROMPT_TOOL, { target: "review", text: "continue", taskId: "t1", criteria: "acceptance" }),
		/no unique/,
	);
	await changeLink(linkedRequest);
	await assert.rejects(
		invoke(PROMPT_TOOL, { target: "review", text: "continue", taskId: "t1", criteria: "acceptance" }),
		/unavailable/,
	);
	assert.equal((await prompts()).length, 0);
	assert.deepEqual(await listDeliveries(scope), []);
	await changeLink({ ...linkedRequest, prompt: true });
	await assert.rejects(
		invoke(PROMPT_TOOL, { target: "review", text: "continue", taskId: "t1" }),
		/both taskId and criteria/,
	);
	const result = await invoke(PROMPT_TOOL, {
		target: "review",
		text: "continue the work",
		taskId: "t1",
		criteria: "private acceptance",
		wait: true,
		until: "idle",
		timeout: 5,
	});
	assert.equal(result.taskId, "t1");
	assert.deepEqual(await prompts(), [
		["agent", "prompt", "w2:p1", "continue the work", "--wait", "--until", "idle", "--timeout", "5000"],
	]);
	assert.equal(
		(await calls()).some((args) => args.some((value) => value.includes("private acceptance"))),
		false,
	);
	const [task] = await listDeliveries(scope);
	assert.equal(task?.submission, "sent");
	assert.equal(task?.text, "continue the work");
	assert.equal(task?.criteria, "private acceptance");
	assert.equal(task?.by, "pi");
	assert.equal(phase(task!), "sent");
	await assert.rejects(
		invoke(PROMPT_TOOL, { target: "review", text: "again", taskId: "t1", criteria: "x" }),
		/already recorded/,
	);
	assert.equal((await prompts()).length, 1);
});

it("refuses tracked prompts while the agent is busy, blocked or its state disagrees", async (t) => {
	const { invoke, prompts, snapshotFile } = await setup(t);
	await changeLink({ ...linkedRequest, prompt: true });
	const write = async (status: { pane?: string; agent?: string }) => {
		const base = baseSnapshot();
		const snapshot: HerdrSnapshot = {
			...base,
			...(status.pane ? { panes: base.panes!.map((pane) => ({ ...pane, agent_status: status.pane })) } : {}),
			...(status.agent ? { agents: base.agents!.map((agent) => ({ ...agent, agent_status: status.agent })) } : {}),
		};
		await writeFile(snapshotFile, JSON.stringify(snapshot));
	};
	for (const [name, status] of [
		["busy", { pane: "working", agent: "working" }],
		["blocked", { pane: "blocked", agent: "blocked" }],
		["unknown", { pane: "working", agent: "idle" }],
	] as const) {
		await write(status);
		await assert.rejects(
			invoke(PROMPT_TOOL, { target: "review", text: "go", taskId: name, criteria: "done" }),
			/idle or done/,
		);
	}
	assert.equal((await prompts()).length, 0);
	assert.deepEqual(await listDeliveries(scope), []);
	await write({ pane: "done", agent: "done" });
	await invoke(PROMPT_TOOL, { target: "review", text: "go", taskId: "finished", criteria: "done" });
	assert.equal((await prompts()).length, 1);
	assert.equal((await listDeliveries(scope))[0]?.taskId, "finished");
});

it("keeps takeover refusals clear without false uncertain tasks and records real failures as uncertain", async (t) => {
	const { invoke, calls, promptFile } = await setup(t);
	await changeLink({ ...linkedRequest, prompt: true });
	const link = (await readLinks())[0]!;
	const pane = (await herdrSnapshot()).panes![0]!;
	await takeControl(pane);
	await assert.rejects(
		invoke(PROMPT_TOOL, { target: "review", text: "continue", taskId: "blocked-by-human", criteria: "done" }),
		(error) => isControlError(error) || (error as Error).message.includes("manual control"),
	);
	assert.equal(
		(await calls()).some((args) => args[0] === "agent" && args[1] === "prompt"),
		false,
	);
	assert.deepEqual(await listDeliveries(scope), []);
	await assert.rejects(
		ownerDelivery({
			...scope,
			kind: "dispatch",
			taskId: "owner-under-control",
			text: "go",
			criteria: "done",
			terminal: "term-linked",
			pane: "w2:p1",
			since: link.since,
		}),
		/manual control/,
	);
	assert.deepEqual(await listDeliveries(scope), []);
	await releaseControl(pane);
	// Nothing was sent while taken over; the same task ID can be dispatched once after release.
	await invoke(PROMPT_TOOL, { target: "review", text: "continue", taskId: "blocked-by-human", criteria: "done" });
	assert.equal((await calls()).filter((args) => args[0] === "agent" && args[1] === "prompt").length, 1);
	// A native refusal or timeout leaves an ambiguous receipt instead of inviting a blind retry.
	await writeFile(promptFile, "error\n");
	await assert.rejects(
		invoke(PROMPT_TOOL, { target: "review", text: "risky", taskId: "uncertain-one", criteria: "done" }),
		/uncertain for uncertain-one/,
	);
	const tasks = await listDeliveries(scope);
	const uncertain = tasks.find((task) => task.taskId === "uncertain-one");
	assert.equal(uncertain?.submission, "uncertain");
	assert.equal(uncertain && phase(uncertain), "uncertain");
	const read = await invoke(DELIVERY_TOOL, { taskId: "uncertain-one" });
	assert.equal(read.submission, "uncertain");
	assert.equal(read.phase, "uncertain");
	await assert.rejects(
		invoke(PROMPT_TOOL, { target: "review", text: "risky", taskId: "uncertain-one", criteria: "done" }),
		/already recorded/,
	);
	assert.equal((await calls()).filter((args) => args[0] === "agent" && args[1] === "prompt").length, 2);
});

it("fences worker updates to the live grant while owner review survives a replacement process", async (t) => {
	const { invoke, prompts, pidFile, snapshotFile } = await setup(t);
	await changeLink({ ...linkedRequest, prompt: true });
	await invoke(PROMPT_TOOL, { target: "review", text: "first task", taskId: "t1", criteria: "check output" });
	await invoke(PROMPT_TOOL, { target: "review", text: "second task", taskId: "t2", criteria: "check files" });
	const first = await invoke(DELIVERY_TOOL, { taskId: "t1" });
	assert.equal(first.agent, "review");
	assert.equal(first.status, "idle");
	assert.equal(first.submission, "sent");
	assert.equal(first.phase, "sent");
	assert.deepEqual(first.notes, []);
	const created = first.created as number;
	const reported = await invoke(DELIVERY_TOOL, {
		taskId: "t1",
		kind: "reported",
		note: "I think it works",
		revision: 0,
		created,
	});
	assert.equal(reported.phase, "reported");
	await assert.rejects(
		invoke(DELIVERY_TOOL, { taskId: "t1", kind: "evidence", note: "late", revision: 0, created }),
		/task changed/,
	);
	await assert.rejects(
		invoke(DELIVERY_TOOL, { taskId: "t1", kind: "verified", note: "self approve", revision: 1, created }),
		/only an owner/,
	);
	const evidenced = await invoke(DELIVERY_TOOL, {
		taskId: "t1",
		kind: "evidence",
		note: "ran the test suite",
		revision: 1,
		created,
	});
	assert.equal(evidenced.phase, "evidence");
	await assert.rejects(
		ownerDelivery({ ...scope, kind: "verified", taskId: "t1", created, revision: 1, note: "stale" }),
		/task changed/,
	);
	await ownerDelivery({
		...scope,
		kind: "verified",
		taskId: "t1",
		created,
		revision: 2,
		note: "checked the test output",
	});
	assert.equal((await invoke(DELIVERY_TOOL, { taskId: "t1" })).phase, "verified");
	await assert.rejects(
		ownerDelivery({ ...scope, kind: "blocked", taskId: "t1", created, revision: 3, note: "late" }),
		/already verified/,
	);
	await assert.rejects(
		ownerDelivery({ ...scope, conversation: "999", kind: "blocked", taskId: "t1", created, revision: 3, note: "x" }),
		/unavailable/,
	);
	const second = await invoke(DELIVERY_TOOL, { taskId: "t2" });
	const secondCreated = second.created as number;
	await invoke(DELIVERY_TOOL, {
		taskId: "t2",
		kind: "evidence",
		note: "files changed",
		revision: 0,
		created: secondCreated,
	});
	await writeFile(pidFile, "201\n");
	await assert.rejects(invoke(DELIVERY_TOOL, { taskId: "t2" }), /unavailable/);
	await assert.rejects(
		invoke(PROMPT_TOOL, { target: "review", text: "next", taskId: "t3", criteria: "done" }),
		/unavailable/,
	);
	assert.equal((await prompts()).length, 2);
	const overview = await ownerDeliveries(scope);
	assert.equal(overview.live.length, 0);
	assert.equal(overview.tasks.length, 2);
	assert.equal(overview.tasks.find((task) => task.taskId === "t1")?.notes.at(-1)?.kind, "verified");
	assert.equal(overview.tasks.find((task) => task.taskId === "t2")?.notes.at(-1)?.kind, "evidence");
	await ownerDelivery({
		...scope,
		kind: "verified",
		taskId: "t2",
		created: secondCreated,
		revision: 1,
		note: "reviewed saved evidence after exit",
	});
	assert.equal(
		(await ownerDeliveries(scope)).tasks.find((task) => task.taskId === "t2")?.notes.at(-1)?.kind,
		"verified",
	);
	await writeFile(pidFile, "200\n");
	const renamed: HerdrSnapshot = {
		...baseSnapshot(),
		agents: baseSnapshot().agents!.map((agent) => ({ ...agent, name: "replacement" })),
	};
	await writeFile(snapshotFile, JSON.stringify(renamed));
	await assert.rejects(invoke(DELIVERY_TOOL, { taskId: "t2" }), /unavailable/);
	assert.equal((await ownerDeliveries(scope)).live.length, 0);
	await assert.rejects(workerDelivery(scope, { taskId: "t2" }), /unavailable/);
});

it("requires current evidence for owner review and allows new evidence after requesting changes", async (t) => {
	const { invoke } = await setup(t);
	await changeLink({ ...linkedRequest, prompt: true });
	await invoke(PROMPT_TOOL, { target: "review", text: "work", taskId: "review-flow", criteria: "works" });
	const read = await invoke(DELIVERY_TOOL, { taskId: "review-flow" });
	const created = read.created as number;
	await invoke(DELIVERY_TOOL, {
		taskId: "review-flow",
		kind: "reported",
		note: "done",
		revision: 0,
		created,
	});
	await assert.rejects(
		ownerDelivery({ ...scope, kind: "verified", taskId: "review-flow", created, revision: 1, note: "too early" }),
		/review requires current delivery evidence/,
	);
	await invoke(DELIVERY_TOOL, {
		taskId: "review-flow",
		kind: "evidence",
		note: "artifact one",
		revision: 1,
		created,
	});
	await ownerDelivery({
		...scope,
		kind: "rejected",
		taskId: "review-flow",
		created,
		revision: 2,
		note: "missing edge case",
	});
	assert.equal((await invoke(DELIVERY_TOOL, { taskId: "review-flow" })).phase, "rejected");
	await assert.rejects(
		ownerDelivery({
			...scope,
			kind: "verified",
			taskId: "review-flow",
			created,
			revision: 3,
			note: "no new evidence",
		}),
		/review requires current delivery evidence/,
	);
	await invoke(DELIVERY_TOOL, {
		taskId: "review-flow",
		kind: "evidence",
		note: "artifact two with edge case",
		revision: 3,
		created,
	});
	await ownerDelivery({
		...scope,
		kind: "verified",
		taskId: "review-flow",
		created,
		revision: 4,
		note: "confirmed edge case",
	});
	assert.equal((await invoke(DELIVERY_TOOL, { taskId: "review-flow" })).phase, "verified");
});

it("still requires an explicit prompt grant for tracked tasks in global scope", async (t) => {
	const { invoke, prompts } = await setup(t);
	process.env.PI_HERDR_SCOPE = "all";
	await assert.rejects(
		invoke(PROMPT_TOOL, { target: "review", text: "go", taskId: "global-no-grant", criteria: "done" }),
		/unavailable/,
	);
	assert.equal((await prompts()).length, 0);
	assert.deepEqual(await listDeliveries(scope), []);
	await changeLink(linkedRequest);
	await assert.rejects(
		invoke(PROMPT_TOOL, { target: "review", text: "go", taskId: "global-read-only", criteria: "done" }),
		/unavailable/,
	);
	assert.equal((await prompts()).length, 0);
	await changeLink({ ...linkedRequest, prompt: true });
	await invoke(PROMPT_TOOL, { target: "review", text: "go", taskId: "global-allowed", criteria: "done" });
	assert.equal((await prompts()).length, 1);
	assert.equal((await listDeliveries(scope))[0]?.taskId, "global-allowed");
});

it("stops workers after the grant is revoked but lets the owner review saved evidence", async (t) => {
	const { invoke } = await setup(t);
	await changeLink({ ...linkedRequest, prompt: true });
	const link = (await readLinks())[0]!;
	await invoke(PROMPT_TOOL, { target: "review", text: "work", taskId: "revoked", criteria: "works" });
	const read = await invoke(DELIVERY_TOOL, { taskId: "revoked" });
	const created = read.created as number;
	await invoke(DELIVERY_TOOL, {
		taskId: "revoked",
		kind: "evidence",
		note: "artifact before unlink",
		revision: 0,
		created,
	});
	await changeLink({
		action: "unlink",
		session,
		conversation,
		terminal: "term-linked",
		since: link.since,
	});
	await assert.rejects(invoke(DELIVERY_TOOL, { taskId: "revoked" }), /unavailable/);
	await assert.rejects(
		invoke(PROMPT_TOOL, { target: "review", text: "again", taskId: "after-unlink", criteria: "done" }),
		/no unique/,
	);
	const overview = await ownerDeliveries(scope);
	assert.equal(overview.live.length, 0);
	assert.equal(overview.tasks.length, 1);
	await ownerDelivery({
		...scope,
		kind: "verified",
		taskId: "revoked",
		created,
		revision: 1,
		note: "reviewed saved artifact",
	});
	assert.equal((await ownerDeliveries(scope)).tasks[0]?.notes.at(-1)?.kind, "verified");
	await assert.rejects(invoke(DELIVERY_TOOL, { taskId: "revoked" }), /unavailable/);
});

it("treats disagreeing live status as unknown and derives phases in order", () => {
	const pane: HerdrPane = {
		pane_id: "w2:p1",
		workspace_id: "w2",
		tab_id: "w2:t1",
		terminal_id: "term-linked",
		agent_status: "done",
	};
	const snapshot: HerdrSnapshot = {
		panes: [pane],
		agents: [{ pane_id: "w2:p1", terminal_id: "term-linked", agent_status: "idle" }],
	};
	assert.equal(liveStatus(snapshot, pane), "unknown");
	assert.equal(liveStatus({ panes: [pane], agents: [] }, pane), "done");
	const blocked: HerdrPane = { ...pane, agent_status: "blocked" };
	assert.equal(liveStatus({ panes: [blocked], agents: [] }, blocked), "blocked");
	for (const status of ["idle", "done"]) assert.equal(canDispatch(status), true);
	for (const status of ["working", "blocked", "unknown"]) assert.equal(canDispatch(status), false);
	const task: Delivery = {
		taskId: "t",
		link: { session, conversation, terminal: "term-linked", since: 1 },
		text: "go",
		criteria: "done",
		created: 1,
		by: "pi",
		submission: "uncertain",
		notes: [],
	};
	assert.equal(phase(task), "uncertain");
	task.submission = "sent";
	assert.equal(phase(task), "sent");
	task.notes.push({ kind: "reported", by: "pi", text: "done", at: 2 });
	assert.equal(phase(task), "reported");
	assert.equal(phase({ ...task, notes: [] }), "sent");
});
