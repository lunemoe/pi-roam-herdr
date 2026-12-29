// The plugin's pure rules: the Herdr CLI envelope, read deltas, shell tokens and the tree.

import assert from "node:assert/strict";
import { it } from "node:test";
import {
	HerdrError,
	type HerdrSnapshot,
	herdrPrefix,
	parseHerdrAnswer,
	shellsOf,
	TOKEN_SESSION,
	TOKEN_SHELL,
} from "../herdr-cli.ts";
import {
	deltaSince,
	isShellName,
	nextShellName,
	shellRow,
	stripAnsi,
	treeRows,
	treeText,
	truncateTail,
} from "../shell.ts";

it("parses a Herdr CLI envelope: its result, its error, or plain text", () => {
	assert.deepEqual(parseHerdrAnswer('{"id":"cli:x","result":{"type":"x","n":1}}'), { type: "x", n: 1 });
	assert.equal(parseHerdrAnswer("plain screen text\n"), "plain screen text\n");
	assert.equal(parseHerdrAnswer(""), "");
	assert.throws(
		() => parseHerdrAnswer('{"id":"cli:x","error":{"code":"agent_blocked","message":"the agent is blocked"}}'),
		(error: unknown) =>
			error instanceof HerdrError && error.code === "agent_blocked" && /blocked/.test(error.message),
	);
});

it("prefixes the machine or the named session, and neither by default", () => {
	assert.deepEqual(herdrPrefix({}), []);
	assert.deepEqual(herdrPrefix({ PI_HERDR_SESSION: "work" }), ["--session", "work"]);
	assert.deepEqual(herdrPrefix({ PI_HERDR_MACHINE: "box", PI_HERDR_SESSION: "work" }), ["--machine", "box"]);
	assert.deepEqual(herdrPrefix({ PI_HERDR_SESSION: "  " }), []);
});

it("answers only what is new since the last read, also when the screen scrolled", () => {
	assert.equal(deltaSince("", "one\ntwo\n"), "one\ntwo\n");
	assert.equal(deltaSince("one\ntwo\n", "one\ntwo\n"), "");
	assert.equal(deltaSince("one\ntwo\n", "one\ntwo\nthree\n"), "three\n");
	// The top scrolled away: the largest overlap is the previous tail at the new head.
	assert.equal(deltaSince("one\ntwo\nthree\n", "two\nthree\nfour\n"), "four\n");
	assert.equal(deltaSince(`${"z".repeat(40000)}tail`, `tail${"x".repeat(40000)}`), "x".repeat(40000));
	// Rewritten from scratch: everything is new.
	assert.equal(deltaSince("old screen", "completely different"), "completely different");
});

it("does not replay older rows when a read widens its scrollback window", () => {
	const previous = "sample-34\nsample-35\n$\n";
	const wider = `sample-33\n${previous}`;
	assert.equal(deltaSince(previous, wider), "");
	assert.equal(deltaSince(previous, `${wider}delta-test\n`), "delta-test\n");
	assert.equal(deltaSince(previous, `other-${previous}`), `other-${previous}`);
});

it("keeps visible text between OSC hyperlinks terminated by ST or BEL", () => {
	for (const end of ["\u001b\\", "\u0007"]) {
		const link = `\u001b]8;;https://example.org${end}链接\u001b]8;;${end}`;
		assert.equal(stripAnsi(`before${link} and ${link}after`), "before链接 and 链接after");
	}
});

it("keeps whole Unicode code points at the output limit and counts omitted UTF-16 units", () => {
	assert.deepEqual(truncateTail("🧪!", 2), { text: "!", skipped: 2 });
	assert.deepEqual(truncateTail("a🧪", 2), { text: "🧪", skipped: 1 });
});

it("strips ANSI escapes and truncates to the tail with a count", () => {
	assert.equal(stripAnsi("\u001b[31mred\u001b[0m and \u001b]0;title\u0007plain"), "red and plain");
	assert.deepEqual(truncateTail("abcdef", 10), { text: "abcdef", skipped: 0 });
	assert.deepEqual(truncateTail("abcdef", 2), { text: "ef", skipped: 4 });
});

it("names shells and picks the lowest free default", () => {
	assert.equal(isShellName("shell-1"), true);
	assert.equal(isShellName("build_db"), true);
	assert.equal(isShellName("Build"), false);
	assert.equal(isShellName("1shell"), false);
	assert.equal(isShellName(""), false);
	assert.equal(nextShellName([]), "shell-1");
	assert.equal(nextShellName(["shell-1", "shell-3"]), "shell-2");
});

it("finds this plugin's shells by their tokens, and no others", () => {
	const pane = (id: string, tokens?: Record<string, string>) => ({
		pane_id: id,
		workspace_id: "w1",
		tab_id: "w1:t1",
		...(tokens === undefined ? {} : { tokens }),
	});
	const snapshot: HerdrSnapshot = {
		panes: [
			pane("w1:p1"),
			pane("w1:p2", { [TOKEN_SESSION]: "s1", [TOKEN_SHELL]: "build", title: "x" }),
			pane("w1:p3", { [TOKEN_SESSION]: "s2", [TOKEN_SHELL]: "build" }),
		],
	};
	const mine = shellsOf(snapshot, "s1");
	assert.deepEqual(
		mine.map((p) => p.pane_id),
		["w1:p2"],
	);
	const row = shellRow({ ...mine[0], title: "pi-roam shell build", cwd: "/tmp", focused: true });
	assert.equal(row.shell, "build");
	assert.equal(row.session, "s1");
	assert.equal(row.cwd, "/tmp");
	assert.equal(row.focused, true);
});

it("makes compact tree rows from a snapshot", () => {
	const rows = treeRows({
		version: "0.9.5",
		focused_workspace_id: "w1",
		workspaces: [{ workspace_id: "w1", label: "probe", focused: true, active_tab_id: "w1:t1" }],
		panes: [
			{
				pane_id: "w1:p1",
				workspace_id: "w1",
				tab_id: "w1:t1",
				agent: "pi",
				agent_status: "idle",
				tokens: { [TOKEN_SHELL]: "s" },
			},
		],
	});
	assert.equal(rows.version, "0.9.5");
	assert.deepEqual(
		(rows.workspaces as { workspace: string }[]).map((w) => w.workspace),
		["w1"],
	);
	assert.equal((rows.panes as { piShell: string }[])[0].piShell, "s");
	assert.equal((rows.agents as unknown[]).length, 0);
});

it("includes live agent names in tree text and rows", () => {
	const snapshot = {
		version: "0.9.5",
		panes: [
			{
				pane_id: "wA:p1",
				workspace_id: "wA",
				tab_id: "wA:t1",
				display_agent: "pi",
				agent: "pi",
				agent_status: "idle",
			},
		],
		agents: [{ pane_id: "wA:p1", agent: "pi", name: "reviewer", agent_status: "idle" }],
	};
	const rows = treeRows(snapshot);
	assert.equal((rows.agents as { name: string }[])[0].name, "reviewer");
	assert.match(treeText(snapshot), /name="reviewer"/);
});
