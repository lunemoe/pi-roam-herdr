// The Herdr shell tools' card data: the details they keep (stable terminal id, pane id fallback), their subjects and the
// lines their cards show. Pure rules and one fake-CLI execution: no live Herdr.

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { CALL_LINES, callLine, herdrDetails, usedHerdr } from "../call-line.ts";
import {
	CAPTURE_TOOL,
	CLOSE_TOOL,
	DELIVERY_TOOL,
	FOCUS_TOOL,
	LIST_TOOL,
	OPEN_TOOL,
	PEEK_TOOL,
	PROMPT_TOOL,
	READ_TOOL,
	RUN_TOOL,
	SEND_TOOL,
	SERVICE_TOOL,
	WAIT_TOOL,
} from "../tool-names.ts";
import { herdrTools } from "../tools.ts";

it("links to the stable terminal id, falling back to the pane id", () => {
	assert.deepEqual(herdrDetails({ pane_id: "w1:p2", terminal_id: "term_02" }, "build"), {
		terminal: "term_02",
		pane: "w1:p2",
		shell: "build",
	});
	assert.deepEqual(herdrDetails({ pane_id: "w1:p2" }, "build"), {
		terminal: "w1:p2",
		pane: "w1:p2",
		shell: "build",
	});
});

it("reads a call's details or subject only when they name a shell whole", () => {
	const details = { terminal: "term_02", pane: "w1:p2", shell: "build" };
	assert.deepEqual(usedHerdr(details), details);
	assert.equal(usedHerdr({ terminal: "term_02", pane: "w1:p2", shell: "" }), undefined);
	assert.equal(usedHerdr({ terminal: "", pane: "w1:p2", shell: "build" }), undefined);
	assert.equal(usedHerdr(undefined), undefined);
});

it("wires subject and details for the linked shell tools", () => {
	const tools = herdrTools("session:test", async () => undefined);
	for (const name of [OPEN_TOOL, RUN_TOOL, SEND_TOOL, READ_TOOL, CAPTURE_TOOL]) {
		const tool = tools.find((each) => each.name === name);
		assert.ok(tool, `missing ${name}`);
		assert.equal(typeof tool.subject, "function");
		const details = { terminal: "term_02", pane: "w1:p2", shell: "build" };
		assert.deepEqual(tool.subject?.({}, { structuredOutput: {}, details }), details);
		assert.deepEqual(tool.subject?.({}, undefined), {});
	}
	for (const name of [LIST_TOOL, CLOSE_TOOL]) {
		const tool = tools.find((each) => each.name === name);
		assert.ok(tool, `missing ${name}`);
		assert.equal(tool.subject, undefined);
	}
	for (const name of [PEEK_TOOL, PROMPT_TOOL, DELIVERY_TOOL, WAIT_TOOL, FOCUS_TOOL]) {
		const tool = tools.find((each) => each.name === name);
		assert.ok(tool, `missing ${name}`);
		assert.equal(typeof tool.subject, "function");
		const details = { terminal: "term_03", pane: "w1:p3", agent: "reviewer" };
		assert.deepEqual(tool.subject?.({}, { structuredOutput: {}, details }), details);
	}
});

it("draws shell calls with their shell and arguments", () => {
	assert.equal(
		callLine(CALL_LINES[OPEN_TOOL], { kind: "object", value: { name: "build", cwd: "/work" } }),
		"open build: /work",
	);
	assert.equal(
		callLine(CALL_LINES[RUN_TOOL], { kind: "object", value: { shell: "build", command: "npm test" } }),
		"run build: npm test",
	);
	assert.equal(
		callLine(CALL_LINES[SEND_TOOL], { kind: "object", value: { shell: "build", text: "echo hi", keys: ["enter"] } }),
		'send build: "echo hi" enter',
	);
	assert.equal(callLine(CALL_LINES[READ_TOOL], { kind: "object", value: { shell: "build" } }), "read build");
	assert.equal(callLine(CALL_LINES[CAPTURE_TOOL], { kind: "object", value: { shell: "build" } }), "capture build");
	assert.equal(
		callLine(CALL_LINES[SERVICE_TOOL], {
			kind: "object",
			value: { action: "start", shell: "build", name: "web", command: "TOKEN=secret npm run dev" },
		}),
		"service start web",
	);
	assert.equal(
		callLine(CALL_LINES[SERVICE_TOOL], { kind: "object", value: { action: "status", id: "svc-0123456789abcdef" } }),
		"service status svc-0123456789abcdef",
	);
	assert.equal(callLine(CALL_LINES[SERVICE_TOOL], { kind: "object", value: { action: "list" } }), "service list");
	assert.equal(callLine(CALL_LINES[LIST_TOOL], { kind: "object", value: {} }), "list");
	assert.equal(callLine(CALL_LINES[CLOSE_TOOL], { kind: "object", value: { shell: "build" } }), "close build");
	assert.equal(callLine(CALL_LINES[READ_TOOL], { kind: "cut", text: '{"shell":"build"}' }), "read build");
	assert.equal(callLine(CALL_LINES[READ_TOOL], { kind: "cut", text: "{" }), "read ?");
});

it("keeps a capture's output and adds its card details, with pane id fallback", async () => {
	const folder = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "zero-herdr-details-"));
	const fake = join(folder, "fake.mjs");
	const state = join(folder, "state.json");
	const previous = { bin: process.env.PI_HERDR_BIN, state: process.env.FAKE_HERDR_STATE };
	writeFileSync(
		fake,
		[
			"#!/usr/bin/env node",
			'import { readFileSync } from "node:fs";',
			"const args = process.argv.slice(2);",
			"const state = JSON.parse(readFileSync(process.env.FAKE_HERDR_STATE, 'utf8'));",
			'if (args[0] === "api" && args[1] === "snapshot") {',
			'  process.stdout.write(JSON.stringify({ id: "cli:test", result: { snapshot: state.snapshot } }));',
			'} else if (args[0] === "pane" && args[1] === "read") {',
			"  process.stdout.write(state.screen);",
			"} else {",
			"  process.exit(1);",
			"}",
		].join("\n"),
	);
	chmodSync(fake, 0o755);
	const pane = (terminal_id?: string) => ({
		pane_id: "w1:p2",
		workspace_id: "w1",
		tab_id: "w1:t1",
		...(terminal_id === undefined ? {} : { terminal_id }),
		tokens: { pi_roam_session: "session:test", pi_roam_shell: "build" },
	});
	const capture = herdrTools("session:test", async () => undefined).find((each) => each.name === CAPTURE_TOOL);
	assert.ok(capture);
	try {
		process.env.PI_HERDR_BIN = fake;
		process.env.FAKE_HERDR_STATE = state;
		writeFileSync(state, JSON.stringify({ snapshot: { panes: [pane("term_02")] }, screen: "hello\n" }));
		const result = await capture.execute({ shell: "build", source: "visible" }, {} as never, {} as never);
		assert.deepEqual(result.output, [{ type: "text", text: "hello\n" }]);
		assert.deepEqual(result.structuredOutput, { shell: "build", source: "visible", text: "hello\n" });
		assert.deepEqual(result.details, { terminal: "term_02", pane: "w1:p2", shell: "build" });

		writeFileSync(state, JSON.stringify({ snapshot: { panes: [pane()] }, screen: "fallback\n" }));
		const fallback = await capture.execute({ shell: "build", source: "visible" }, {} as never, {} as never);
		assert.deepEqual(fallback.details, { terminal: "w1:p2", pane: "w1:p2", shell: "build" });
	} finally {
		if (previous.bin === undefined) delete process.env.PI_HERDR_BIN;
		else process.env.PI_HERDR_BIN = previous.bin;
		if (previous.state === undefined) delete process.env.FAKE_HERDR_STATE;
		else process.env.FAKE_HERDR_STATE = previous.state;
		rmSync(folder, { recursive: true, force: true });
	}
});

it("recognizes target calls by stable terminal id and keeps agent names in the card line", async () => {
	const { CALL_LINES: lines, herdrTarget, usedHerdrTarget } = await import("../call-line.ts");
	const { PEEK_TOOL, PROMPT_TOOL, WAIT_TOOL, FOCUS_TOOL, TREE_TOOL } = await import("../tool-names.ts");
	assert.equal(callLine(lines[PEEK_TOOL], { kind: "object", value: { target: "reviewer" } }), "peek reviewer");
	assert.equal(
		callLine(lines[PROMPT_TOOL], { kind: "object", value: { target: "reviewer", text: "check tests" } }),
		"prompt reviewer: check tests",
	);
	assert.equal(
		callLine(lines[WAIT_TOOL], { kind: "object", value: { target: "w1:p3", until: "done" } }),
		"wait w1:p3 → done",
	);
	assert.equal(callLine(lines[FOCUS_TOOL], { kind: "object", value: { workspace: "w1" } }), "focus w1");
	assert.equal(callLine(lines[TREE_TOOL], { kind: "object", value: {} }), "tree");
	const details = herdrTarget({ pane_id: "w1:p3", terminal_id: "term_03" }, "reviewer");
	assert.deepEqual(details, { terminal: "term_03", pane: "w1:p3", agent: "reviewer" });
	assert.deepEqual(usedHerdrTarget(details), details);
	assert.equal(usedHerdrTarget({ terminal: "term_03", pane: "w1:p3", agent: 7 }), undefined);
});

it("resolves an agent name through the snapshot before peek and prompt, keeping the pane identity in details", async () => {
	const folder = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "zero-herdr-agent-"));
	const fake = join(folder, "fake.mjs");
	const log = join(folder, "calls.log");
	const previous = {
		bin: process.env.PI_HERDR_BIN,
		state: process.env.FAKE_HERDR_STATE,
		log: process.env.FAKE_HERDR_LOG,
	};
	writeFileSync(
		fake,
		[
			"#!/usr/bin/env node",
			"import { appendFileSync, readFileSync } from 'node:fs';",
			"const args=process.argv.slice(2);",
			"appendFileSync(process.env.FAKE_HERDR_LOG, JSON.stringify(args)+'\\n');",
			"if(args[0]==='api')process.stdout.write(JSON.stringify({id:'t',result:{snapshot:JSON.parse(readFileSync(process.env.FAKE_HERDR_STATE,'utf8'))}}));",
			"else if(args[0]==='pane'&&args[1]==='read')process.stdout.write('review output\\n');",
			"else if(args[0]==='agent'&&args[1]==='prompt')process.stdout.write(JSON.stringify({id:'t',result:{state:'working'}}));",
			"else process.exit(1);",
		].join("\n"),
	);
	chmodSync(fake, 0o755);
	const snapshot = {
		panes: [
			{
				pane_id: "w2:p3",
				terminal_id: "term_33",
				tokens: { pi_roam_session: "session:test", pi_roam_shell: "review" },
				workspace_id: "w2",
				tab_id: "w2:t1",
				agent: "codex",
				display_agent: "reviewer",
				agent_status: "idle",
			},
		],
	};
	writeFileSync(log, "");
	writeFileSync(join(folder, "state.json"), JSON.stringify(snapshot));
	try {
		process.env.PI_HERDR_BIN = fake;
		process.env.FAKE_HERDR_STATE = join(folder, "state.json");
		process.env.FAKE_HERDR_LOG = log;
		const tools = herdrTools("session:test", async () => undefined);
		const peek = tools.find((tool) => tool.name === PEEK_TOOL)!;
		const prompt = tools.find((tool) => tool.name === PROMPT_TOOL)!;
		const peeked = await peek.execute({ target: "reviewer" }, {} as never, {} as never);
		assert.deepEqual(peeked.details, { terminal: "term_33", pane: "w2:p3", agent: "reviewer" });
		assert.equal(peeked.output?.[0]?.type === "text" ? peeked.output[0].text : "", "review output\n");
		const prompted = await prompt.execute({ target: "reviewer", text: "check tests" }, {} as never, {} as never);
		assert.deepEqual(prompted.details, { terminal: "term_33", pane: "w2:p3", agent: "reviewer" });
		const calls = readFileSync(log, "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		assert.deepEqual(calls.at(-1), ["agent", "prompt", "w2:p3", "check tests"]);
		assert.deepEqual(calls.at(-2), ["api", "snapshot"]);
	} finally {
		if (previous.bin === undefined) delete process.env.PI_HERDR_BIN;
		else process.env.PI_HERDR_BIN = previous.bin;
		if (previous.state === undefined) delete process.env.FAKE_HERDR_STATE;
		else process.env.FAKE_HERDR_STATE = previous.state;
		if (previous.log === undefined) delete process.env.FAKE_HERDR_LOG;
		else process.env.FAKE_HERDR_LOG = previous.log;
		rmSync(folder, { recursive: true, force: true });
	}
});

it("does not pick an arbitrary agent when a name matches more than one pane", async () => {
	const folder = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "zero-herdr-ambiguous-"));
	const fake = join(folder, "fake.mjs");
	const log = join(folder, "calls.log");
	const previous = {
		bin: process.env.PI_HERDR_BIN,
		state: process.env.FAKE_HERDR_STATE,
		log: process.env.FAKE_HERDR_LOG,
	};
	writeFileSync(
		fake,
		[
			"#!/usr/bin/env node",
			"import { appendFileSync, readFileSync } from 'node:fs';",
			"const args = process.argv.slice(2);",
			"appendFileSync(process.env.FAKE_HERDR_LOG, JSON.stringify(args) + '\\n');",
			"if (args[0] === 'api' && args[1] === 'snapshot') {",
			"  process.stdout.write(JSON.stringify({ id: 't', result: { snapshot: JSON.parse(readFileSync(process.env.FAKE_HERDR_STATE, 'utf8')) } }));",
			"} else process.exit(1);",
		].join("\n"),
	);
	chmodSync(fake, 0o755);
	const pane = (id: string) => ({
		pane_id: id,
		terminal_id: `term_${id}`,
		tokens: { pi_roam_session: "session:test", pi_roam_shell: "review" },
		workspace_id: "w1",
		tab_id: "w1:t1",
		agent: "pi",
		display_agent: "reviewer",
		agent_status: "idle",
	});
	writeFileSync(
		join(folder, "state.json"),
		JSON.stringify({
			panes: [pane("w1:p1"), pane("w1:p2")],
			agents: [
				{ pane_id: "w1:p1", agent: "pi", name: "reviewer", agent_status: "idle" },
				{ pane_id: "w1:p2", agent: "pi", name: "reviewer", agent_status: "idle" },
			],
		}),
	);
	writeFileSync(log, "");
	try {
		process.env.PI_HERDR_BIN = fake;
		process.env.FAKE_HERDR_STATE = join(folder, "state.json");
		process.env.FAKE_HERDR_LOG = log;
		const peek = herdrTools("session:test", async () => undefined).find((tool) => tool.name === PEEK_TOOL)!;
		await assert.rejects(
			peek.execute({ target: "reviewer" }, {} as never, {} as never),
			/no unique live agent named reviewer/,
		);
		const calls = readFileSync(log, "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		assert.deepEqual(calls, [["api", "snapshot"]]);
	} finally {
		if (previous.bin === undefined) delete process.env.PI_HERDR_BIN;
		else process.env.PI_HERDR_BIN = previous.bin;
		if (previous.state === undefined) delete process.env.FAKE_HERDR_STATE;
		else process.env.FAKE_HERDR_STATE = previous.state;
		if (previous.log === undefined) delete process.env.FAKE_HERDR_LOG;
		else process.env.FAKE_HERDR_LOG = previous.log;
		rmSync(folder, { recursive: true, force: true });
	}
});

it("collects an exact failed result via the worker tool and keeps conversation metadata out of list", async (t) => {
	const folder = mkdtempSync(join(tmpdir(), "herdr-collect-"));
	const bin = join(folder, "herdr.mjs");
	const pane = {
		pane_id: "w1:p1",
		terminal_id: "test-collect",
		tab_id: "w1:t1",
		workspace_id: "w1",
		tokens: { pi_roam_session: "session:collect", pi_roam_shell: "ci" },
	};
	const previous = { TMPDIR: process.env.TMPDIR, PI_HERDR_BIN: process.env.PI_HERDR_BIN };
	t.after(() => {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		rmSync(folder, { recursive: true, force: true });
	});
	process.env.TMPDIR = folder;
	process.env.PI_HERDR_BIN = bin;
	writeFileSync(
		bin,
		`#!/usr/bin/env node
if (process.argv[2]!=='api'||process.argv[3]!=='snapshot') process.exit(1);
console.log(JSON.stringify({id:'cli:1',result:{snapshot:{panes:[${JSON.stringify(pane)}]}}}));`,
		{ mode: 0o700 },
	);
	const { runCommand, shellDirectory } = await import("../runner.ts");
	const { execFileSync } = await import("node:child_process");
	const tools = herdrTools("session:collect", async () => undefined);
	const invoke = (name: string, args: Record<string, string | boolean>, conversationId = 2) =>
		tools.find((tool) => tool.name === name)!.execute(args, { conversationId } as never, {} as never);
	const run = (extra: Record<string, string | boolean>) => invoke(RUN_TOOL, { shell: "ci", ...extra });
	const root = await shellDirectory(pane);
	let launch = "";
	const { runId } = await runCommand(
		root,
		"echo first; false",
		1,
		async (line) => {
			launch = line;
		},
		undefined,
		"1",
	);
	execFileSync("/bin/bash", ["-c", `${launch}; true`]);
	const list = await invoke(LIST_TOOL, {});
	assert.doesNotMatch(JSON.stringify(list.structuredOutput), /conversation|echo first|uncollected/);
	assert.match(JSON.stringify(list.structuredOutput), new RegExp(runId));
	await assert.rejects(run({}), /another conversation/);
	await assert.rejects(run({ collect: runId, preview: runId }), /cannot be combined/);
	await assert.rejects(run({ collect: runId, command: "true" }), /cannot be combined/);
	await assert.rejects(run({ collect: "run-stale" }), /matching/);
	assert.equal(
		callLine(CALL_LINES[RUN_TOOL], { kind: "object", value: { shell: "ci", collect: runId } }),
		`collect ci ${runId}`,
	);
	const result = await run({ collect: runId });
	assert.deepEqual(result.details, {
		terminal: pane.terminal_id,
		pane: pane.pane_id,
		shell: "ci",
		runId,
		state: "failed",
		exitCode: 1,
	});
	await assert.rejects(run({ collect: runId }), /matching/);
	const second = await runCommand(
		root,
		"echo second; false",
		1,
		async (line) => {
			launch = line;
		},
		undefined,
		"1",
	);
	execFileSync("/bin/bash", ["-c", `${launch}; true`]);
	await assert.rejects(run({ discard: second.runId, command: "true" }), /cannot be combined/);
	await assert.rejects(run({ discard: "run-stale" }), /matching/);
	await assert.rejects(run({ discard: second.runId }), /another conversation/);
	assert.equal(
		callLine(CALL_LINES[RUN_TOOL], { kind: "object", value: { shell: "ci", discard: second.runId } }),
		`discard ci ${second.runId}`,
	);
	const discarded = await invoke(RUN_TOOL, { shell: "ci", discard: second.runId }, 1);
	assert.deepEqual(discarded.structuredOutput, { shell: "ci", runId: second.runId, discarded: true });
	const after = await invoke(LIST_TOOL, {}, 1);
	const shell = (after.structuredOutput as { shells: { lastRun?: Record<string, unknown> }[] }).shells[0];
	assert.equal(shell.lastRun?.id, second.runId);
	assert.equal(shell.lastRun?.discarded, true);
	assert.equal(shell.lastRun?.awaitingCollection, false);
	assert.equal(shell.lastRun?.source, "self");
	assert.doesNotMatch(JSON.stringify(after.structuredOutput), /echo second|conversation/);
	const other = await invoke(LIST_TOOL, {});
	const otherShell = (other.structuredOutput as { shells: { lastRun?: Record<string, unknown> }[] }).shells[0];
	assert.equal(otherShell.lastRun?.source, "other");
});
