import assert from "node:assert/strict";
import { it } from "node:test";
import { groupsOf, linkedPane, linkedPanes, paneKey, paneRoute, selectPane } from "../navigation.ts";

import { quoteText, shortcuts } from "../preferences.ts";

const other = {
	workspace_id: "w1",
	tab_id: "w1:t1",
	pane_id: "w1:p1",
	terminal_id: "first",
	focused: true,
	agent: "pi",
	agent_status: "blocked",
};
const mine = {
	...other,
	focused: false,
	agent_status: "idle",
	terminal_id: "second",
	pane_id: "w1:p2",
	tokens: { pi_roam_session: "test", pi_roam_shell: "build" },
	foreground_cwd: "/work/repo",
};
const snapshot = { workspaces: [{ workspace_id: "w1", label: "Bench" }], panes: [other, mine] };
it("starts in the current session, then follows its stable terminal across moves", () => {
	assert.equal(selectPane(snapshot, "test"), mine);
	assert.equal(selectPane(snapshot, "other"), other);
	const moved = { ...mine, pane_id: "w2:p1", workspace_id: "w2" };
	assert.equal(selectPane({ panes: [other, moved] }, "test", paneKey(mine)), moved);
	assert.equal(selectPane(snapshot, "test", "w1:p1"), undefined);
	assert.equal(selectPane({ panes: [other] }, "test", paneKey(mine)), undefined);
	assert.deepEqual(paneRoute.parse(["second"]), { value: "second", inner: [] });
	assert.equal(paneRoute.parse(["x", "y"]), undefined);
});
it("combines session and attention filters with workspace, shell and foreground path search", () => {
	assert.deepEqual(groupsOf(snapshot, "test", "mine", "bench build Repo")[0].rows[0].panes, [mine]);
	assert.deepEqual(groupsOf(snapshot, "test", "attention", "pi")[0].rows[0].panes, [other]);
	assert.deepEqual(groupsOf(snapshot, "test", "mine", "blocked"), []);
});

it("prioritizes pins, then recent panes, skipping duplicates, missing and active terminals", () => {
	const pinned = { ...other, pane_id: "w1:p4", terminal_id: "four" };
	assert.deepEqual(shortcuts([other, mine, pinned], mine, "test", ["four", "gone"], ["second", "first", "four"]), [
		pinned,
		other,
	]);
});
it("fences output with literal backticks and keeps a title on one line", () => {
	assert.equal(
		quoteText("build\nnow", "w1:p1", "```\ntest"),
		"\nHerdr · build now (w1:p1)\n````text\n```\ntest\n````\n",
	);
});

it("follows a linked terminal across moves but does not silently adopt a different agent or conversation", () => {
	const link = { session: "owner", conversation: "1", terminal: "first", agent: "pi", name: "review", since: 1 };
	const moved = { ...other, pane_id: "w2:p3", workspace_id: "w2" };
	const agent = { pane_id: moved.pane_id, terminal_id: "first", agent: "pi", name: "review" };
	const foreign = { ...mine, focused: true };
	const here = { panes: [foreign, moved], agents: [agent], links: [link] };
	assert.equal(linkedPane(here, link), moved);
	assert.equal(selectPane(here, "owner", undefined, "1"), moved);
	assert.deepEqual(linkedPanes(here, "owner", "2"), []);
	assert.deepEqual(linkedPanes(here, "other", "1"), []);
	assert.equal(linkedPane({ ...here, agents: [{ ...agent, name: "new" }] }, link), undefined);
	assert.equal(linkedPane({ ...here, agents: [] }, link), undefined);
	assert.equal(linkedPane({ ...here, panes: [{ ...moved, terminal_id: "replacement" }] }, link), undefined);
	assert.equal(linkedPane(here, { ...link, agent: undefined, name: undefined }), undefined);
});
