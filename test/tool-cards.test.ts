// The Herdr shell tools' card data: the details they keep (stable terminal id, pane id fallback), their subjects and the
// lines their cards show. Pure rules and one fake-CLI execution: no live Herdr.

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { CALL_LINES, callLine, herdrDetails, usedHerdr } from "../call-line.ts";
import { CAPTURE_TOOL, CLOSE_TOOL, LIST_TOOL, OPEN_TOOL, READ_TOOL, RUN_TOOL, SEND_TOOL } from "../tool-names.ts";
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
