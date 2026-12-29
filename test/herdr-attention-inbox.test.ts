import assert from "node:assert/strict";
import { it } from "node:test";
import {
	attentionItems,
	attentionTarget,
	awaitsCollection,
	canHandle,
	countAttention,
	runAttention,
	safeName,
} from "../attention-model.ts";
import { HANDLED_LIMIT, handledKey, isHandled, readHandled, setHandled } from "../attention-settings.ts";
import type { HerdrPane, HerdrSnapshot, TerminalLink } from "../types.ts";

const S1 = "session:s1";
const S2 = "session:s2";
const NOW = 1_700_000_000_000;

function pane(id: string, session: string, extra: Partial<HerdrPane> = {}): HerdrPane {
	return {
		pane_id: `p-${id}`,
		workspace_id: "w1",
		tab_id: "w1:t1",
		terminal_id: `term-${id}`,
		tokens: { pi_roam_session: session, pi_roam_shell: `shell-${id}` },
		...extra,
	};
}

function run(state: NonNullable<HerdrPane["lastRun"]>["state"], over: Record<string, unknown> = {}) {
	return {
		id: "run-aaa",
		state,
		startedAt: NOW - 1000,
		finishedAt: NOW - 500,
		exitCode: 0,
		...over,
	} as unknown as NonNullable<HerdrPane["lastRun"]>;
}

function link(over: Partial<TerminalLink> = {}): TerminalLink {
	return { session: S1, conversation: "42", terminal: "term-1", since: NOW, ...over };
}

const scope = (handled: string[] = [], sessions = [S1]) => ({ handled, sessions: new Set(sessions) });

it("handles keys: stable for a run, distinct for a new run or reused id with another start", () => {
	const r = { id: "run-1", startedAt: NOW };
	assert.equal(handledKey("term-1", r), handledKey("term-1", { ...r }));
	assert.notEqual(handledKey("term-1", r), handledKey("term-1", { id: "run-2", startedAt: NOW }));
	assert.notEqual(handledKey("term-1", r), handledKey("term-1", { id: "run-1", startedAt: NOW + 1 }));
	assert.equal(isHandled([handledKey("term-1", r)], "term-1", r), true);
	assert.equal(isHandled([handledKey("term-1", r)], "term-2", r), false);
});

it("marks and clears runs without mutating, deduplicates and bounds the list", () => {
	const first = setHandled([], "a");
	assert.deepEqual(first, ["a"]);
	const again = setHandled(first, "a");
	assert.deepEqual(again, ["a"]);
	assert.deepEqual(setHandled(again, "a", false), []);
	assert.deepEqual(first, ["a"]);
	assert.deepEqual(setHandled(["b"], "a"), ["b", "a"]);
	const many = Array.from({ length: HANDLED_LIMIT + 10 }, (_, i) => `k${i}`);
	const bounded = setHandled(many, "last");
	assert.equal(bounded.length, HANDLED_LIMIT);
	assert.equal(bounded.at(-1), "last");
	assert.equal(bounded[0], "k11");
	assert.deepEqual(readHandled(["a", 3, "", "a", "x".repeat(300), "b"]), ["a", "b"]);
	assert.deepEqual(readHandled(undefined), []);
});

it("filters run attention: failed, awaiting collection, stopped, completed and handled", () => {
	const handled: string[] = [];
	assert.equal(runAttention(run("exited", { exitCode: 2 }), "term-1", handled), "failed");
	assert.equal(runAttention(run("exited", { exitCode: 130 }), "term-1", handled), undefined);
	assert.equal(runAttention(run("interrupted", { exitCode: 130 }), "term-1", handled), undefined);
	assert.equal(runAttention(run("interrupted", { exitCode: 130, uncollected: true }), "term-1", handled), "ready");
	assert.equal(runAttention(run("interrupted", { exitCode: 130, uncollected: false }), "term-1", handled), undefined);
	assert.equal(
		runAttention(run("interrupted", { exitCode: 130, uncollected: true }), "term-1", [
			handledKey("term-1", run("interrupted")),
		]),
		undefined,
	);
	assert.equal(runAttention(run("completed", { exitCode: 0 }), "term-1", handled), undefined);
	assert.equal(runAttention(run("running"), "term-1", handled), undefined);
	assert.equal(runAttention(run("complete" as never, { exitCode: 0 }), "term-1", handled), undefined);
	assert.equal(runAttention(run("unknown"), "term-1", handled), undefined);
	assert.equal(runAttention(run("ready", { exitCode: 0, uncollected: true }), "term-1", handled), "ready");
	assert.equal(runAttention(run("ready", { exitCode: 0 }), "term-1", handled), "ready");
	assert.equal(runAttention(run("ready", { exitCode: 0, uncollected: false }), "term-1", handled), undefined);
	assert.equal(runAttention(run("ready", { exitCode: 2 }), "term-1", handled), "failed");
	assert.equal(runAttention(run("ready"), undefined, handled), undefined);
	const key = handledKey("term-1", run("ready"));
	assert.equal(runAttention(run("ready"), "term-1", [key]), undefined);
	assert.equal(awaitsCollection(run("ready", { uncollected: false })), false);
	assert.equal(awaitsCollection(run("ready")), true);
});

it("lists a project's own blocked, failed and awaiting shells only; never leaks terminal title or command", () => {
	const snapshot: HerdrSnapshot = {
		panes: [
			pane("1", S1, {
				agent_status: "blocked",
				title: "rm -rf secret-command",
				terminal_title: "cat /etc/passwd",
				tokens: { pi_roam_session: S1, pi_roam_shell: "api shell" },
				lastRun: run("exited", { exitCode: 1, conversation: "99" }),
			}),
			pane("2", S1, { lastRun: run("exited", { exitCode: 2, conversation: "7" }) }),
			pane("3", S1, { lastRun: run("ready", { conversation: "8" }) }),
			pane("4", S1, { lastRun: run("ready", { uncollected: false }) }),
			pane("5", S2, { lastRun: run("exited", { exitCode: 2 }) }),
			pane("6", S1, { tokens: { pi_roam_shell: "orphan" }, lastRun: run("exited", { exitCode: 2 }) }),
			pane("7", S1, { lastRun: run("running") }),
		],
	};
	const items = attentionItems(snapshot, scope());
	assert.deepEqual(
		items.map((item) => [item.kind, item.name]),
		[
			["blocked", "api shell"],
			["failed", "shell-2"],
			["ready", "shell-3"],
		],
	);
	const blocked = items[0]!;
	// Blocked goes straight to the terminal: never an old run route or its conversation.
	assert.equal(blocked.target, "term-1");
	assert.equal(blocked.conversation, undefined);
	assert.equal(blocked.handledKey, undefined);
	assert.equal(canHandle(blocked), false);
	assert.equal(safeName(snapshot.panes![0]!), "api shell");
	assert.equal(JSON.stringify(items).includes("secret-command"), false);
	assert.equal(JSON.stringify(items).includes("passwd"), false);
	assert.equal(items[1]!.target, "term-2/run-aaa");
	assert.equal(items[1]!.handledKey, handledKey("term-2", run("exited")));
	assert.equal(canHandle(items[1]!), true);
	assert.equal(countAttention(items).failed, 1);
});

it("hides handled failed and ready runs, including for links", () => {
	const snapshot: HerdrSnapshot = {
		panes: [pane("1", S1, { lastRun: run("exited", { exitCode: 1 }) })],
		links: [link({ terminal: "term-1", conversation: "42" })],
	};
	const key = handledKey("term-1", run("exited"));
	assert.equal(attentionItems(snapshot, scope()).length, 1);
	assert.equal(attentionItems(snapshot, scope([key])).length, 0);
});

it("matches links by exact terminal id and identity: changed name or agent is lost", () => {
	const base: HerdrSnapshot = {
		panes: [pane("1", S1, { display_agent: "pi", agent: "pi", lastRun: run("running") })],
		agents: [{ pane_id: "p-1", terminal_id: "term-1", agent: "pi", name: "builder" }],
		links: [link({ agent: "pi", name: "builder" })],
	};
	assert.deepEqual(
		attentionItems(base, scope()).map((item) => item.kind),
		[],
	);
	const changedName: HerdrSnapshot = { ...base, agents: [{ ...base.agents![0]!, name: "other" }] };
	const lost = attentionItems(changedName, scope());
	assert.deepEqual(
		lost.map((item) => [item.kind, item.target, attentionTarget(item), item.name]),
		[["lost", undefined, undefined, "builder"]],
	);
	const changedAgent: HerdrSnapshot = {
		...base,
		agents: [{ ...base.agents![0]!, agent: "claude", name: "builder" }],
	};
	assert.equal(attentionItems(changedAgent, scope())[0]?.kind, "lost");
	// A replaced terminal at the same id is not the linked terminal.
	const missing: HerdrSnapshot = { ...base, panes: [pane("9", S1)], agents: [] };
	assert.equal(attentionItems(missing, scope())[0]?.kind, "lost");
	// A different terminal with the same shell name does not match.
	const moved: HerdrSnapshot = {
		...base,
		panes: [pane("9", S1, { tokens: { pi_roam_session: S1, pi_roam_shell: "builder" } })],
	};
	assert.equal(attentionItems(moved, scope())[0]?.kind, "lost");
});

it("lists blocked and failed linked terminals for the project, and ignores links of other sessions", () => {
	const snapshot: HerdrSnapshot = {
		panes: [
			pane("1", S1, { agent: "pi", agent_status: "blocked", lastRun: run("exited", { exitCode: 1 }) }),
			pane("2", S1, { agent: "pi", lastRun: run("exited", { exitCode: 3 }) }),
			pane("3", S2, { agent: "pi", lastRun: run("exited", { exitCode: 4 }) }),
		],
		agents: [
			{ pane_id: "p-1", terminal_id: "term-1", agent: "pi", name: "build shell" },
			{ pane_id: "p-2", terminal_id: "term-2", agent: "pi", name: "tests" },
		],
		links: [
			link({ terminal: "term-1", agent: "pi", name: "build shell", conversation: "11" }),
			link({ terminal: "term-2", agent: "pi", name: "tests", conversation: "12" }),
			link({ session: S2, terminal: "term-3", agent: "pi", name: "other", conversation: "13" }),
		],
	};
	const items = attentionItems(snapshot, scope());
	assert.deepEqual(
		items.map((item) => [item.kind, item.session, item.target]),
		[
			["blocked", S1, "term-1"],
			["failed", S1, "term-2/run-aaa"],
		],
	);
	assert.equal(items[1]!.name, "shell-2");
	assert.equal(items[1]!.conversation, "12");
	// A linked terminal outside this reader's own tokens keeps the link's name.
	const linkedOnly = attentionItems({ ...snapshot, panes: [{ ...snapshot.panes![1]!, tokens: {} }] }, scope());
	assert.equal(linkedOnly[0]!.name, "tests");
	assert.equal(linkedOnly[0]!.mine, false);
});

it("deduplicates a terminal linked and owned by a session, preferring the owned item", () => {
	const snapshot: HerdrSnapshot = {
		panes: [pane("1", S1, { lastRun: run("ready") })],
		links: [link({ terminal: "term-1", conversation: "42" })],
	};
	const items = attentionItems(snapshot, scope());
	assert.equal(items.length, 1);
	assert.equal(items[0]!.mine, true);
	assert.equal(items[0]!.kind, "ready");
	assert.equal(items[0]!.key, "ready:term-1:run-aaa");
});

it("orders by kind, then newest first, and tolerates missing snapshots", () => {
	const snapshot: HerdrSnapshot = {
		panes: [
			pane("1", S1, { lastRun: run("ready", { startedAt: NOW }) }),
			pane("2", S1, { agent_status: "blocked" }),
			pane("3", S1, {
				lastRun: run("exited", { exitCode: 1, startedAt: NOW + 10, finishedAt: NOW + 10 }),
			}),
			pane("4", S1, {
				lastRun: run("exited", { exitCode: 1, startedAt: NOW + 20, finishedAt: NOW + 20 }),
			}),
		],
	};
	assert.deepEqual(
		attentionItems(snapshot, scope()).map((item) => item.terminal),
		["term-2", "term-4", "term-3", "term-1"],
	);
	assert.deepEqual(attentionItems(undefined, scope()), []);
	assert.deepEqual(attentionItems({}, scope()), []);
});

it("never pairs a linked conversation ID with a different owning session", () => {
	const snapshot: HerdrSnapshot = {
		panes: [pane("1", S1, { agent_status: "blocked" })],
		links: [link({ session: S2, conversation: "42" })],
	};
	const items = attentionItems(snapshot, scope([], [S1, S2]));
	assert.equal(items.length, 1);
	assert.equal(items[0].session, S1);
	assert.equal(items[0].conversation, undefined);
});
