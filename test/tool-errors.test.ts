// Agent tools must explain a missing, unreachable or unauthorized Herdr without swallowing ordinary failures.
// No live Herdr: a scripted CLI answers each case, and recovery uses a fresh call.

import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { HerdrError, herdrProblem, mapHerdrToolError, sanitizeHerdrDiagnostic } from "../herdr-cli.ts";
import { InputRejectedError } from "../pane-input.ts";
import {
	CAPTURE_TOOL,
	CLOSE_TOOL,
	FOCUS_TOOL,
	LIST_TOOL,
	OPEN_TOOL,
	PEEK_TOOL,
	PROMPT_TOOL,
	READ_TOOL,
	RUN_TOOL,
	SEND_TOOL,
	TREE_TOOL,
	WAIT_TOOL,
} from "../tool-names.ts";
import { herdrTools } from "../tools.ts";

const SECRET_SOCKET =
	"no herdr server is running at /home/private-user/.config/herdr/sessions/secret/herdr.sock; run `herdr` to start or attach it";

it("sanitizes socket paths, credentials and control characters from diagnostics", () => {
	const nul = String.fromCharCode(0);
	const credUrl = ["https://", "url-user", ":", "url-pass", "@example.test"].join("");
	const raw = `Authorization: Bearer top-secret-token for ${credUrl}\n${SECRET_SOCKET}${nul}password=hunter2`;
	const clean = sanitizeHerdrDiagnostic(raw);
	assert.ok(!clean.includes("url-pass"));
	assert.doesNotMatch(clean, /top-secret-token|private-user|herdr\.sock|hunter2/);
	assert.ok(!clean.includes(nul));
	assert.match(clean, /<redacted>/);
	assert.match(clean, /<herdr-socket>/);
});

it("classifies outages, timeouts and auth or permission failures but leaves ordinary errors alone", () => {
	assert.equal(herdrProblem(new HerdrError("server_not_running", SECRET_SOCKET))?.kind, "offline");
	assert.equal(herdrProblem(new HerdrError("timeout", "herdr api timed out after 5000 ms"))?.kind, "offline");
	assert.equal(herdrProblem(new Error("no herdr server is responding for session test"))?.kind, "offline");
	assert.equal(herdrProblem(new Error("ssh: connect to host: Connection refused"))?.kind, "offline");
	assert.equal(herdrProblem(new HerdrError("unauthorized", "authentication failed"))?.kind, "auth");
	assert.equal(herdrProblem(new Error("SSH authentication failed; saved machine unchanged"))?.kind, "auth");
	assert.equal(herdrProblem(new Error("deploy@box: Permission denied (publickey)."))?.kind, "auth");
	assert.equal(herdrProblem(new HerdrError("permission_denied", "denied"))?.kind, "permission");
	assert.equal(herdrProblem(new Error("connect: Permission denied"))?.kind, "permission");
	assert.equal(herdrProblem(new HerdrError("agent_blocked", "the agent is blocked")), undefined);
	// A wait command's own timeout is a result, not an unreachable server.
	const waitTimeout = new HerdrError("timeout", "timed out waiting for agent");
	assert.equal(herdrProblem(waitTimeout), undefined);
	assert.equal(mapHerdrToolError(waitTimeout), waitTimeout);
	const promptPermission = new Error("herdr: tracked tasks require an explicit prompt permission");
	assert.equal(mapHerdrToolError(promptPermission), promptPermission);
});

it("keeps a wrapped cause's outage and explains the limited automatic start", () => {
	const wrapped = new InputRejectedError("herdr: check failed before sending", {
		cause: new HerdrError("server_not_running", SECRET_SOCKET),
	});
	const mapped = mapHerdrToolError(wrapped);
	assert.ok(mapped instanceof Error);
	assert.match(mapped.message, /Herdr is not running/);
	assert.match(mapped.message, /Automatic local start/);
	assert.match(mapped.message, /open the Herdr panel or start it in a terminal/);
	assert.match(mapped.message, /retry this call/);
	assert.match(mapped.message, /server_not_running/);
	assert.doesNotMatch(mapped.message, /private-user|herdr\.sock/);
});

async function setup(t: { after(fn: () => Promise<void>): void }) {
	const folder = await mkdtemp(join(tmpdir(), "herdr-tool-errors-"));
	const bin = join(folder, "fake-herdr.mjs");
	const stateFile = join(folder, "state.json");
	const log = join(folder, "calls.log");
	const saved = {
		TMPDIR: process.env.TMPDIR,
		PI_HERDR_BIN: process.env.PI_HERDR_BIN,
		PI_HERDR_MACHINE: process.env.PI_HERDR_MACHINE,
		PI_HERDR_SESSION: process.env.PI_HERDR_SESSION,
	};
	await writeFile(
		bin,
		`#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const state = JSON.parse(readFileSync(${JSON.stringify(stateFile)}, "utf8"));
if (state.delay) await new Promise((done) => setTimeout(done, state.delay));
const fail = (code, message) => {
  process.stdout.write(JSON.stringify({ id: "cli:test", error: { code, message } }) + "\\n");
  process.exit(1);
};
if (state.mode === "offline") fail("server_not_running", ${JSON.stringify(SECRET_SOCKET)});
if (state.mode === "auth") fail("unauthorized", "ssh authentication failed for " + ["deploy", "@box.example"].join(""));
if (state.mode === "permission") {
  process.stderr.write("connect /home/private-user/.config/herdr/herdr.sock: Permission denied\\n");
  process.exit(1);
}
if (args[0] === "api" && args[1] === "snapshot") {
  process.stdout.write(JSON.stringify({ id: "cli:test", result: { snapshot: state.snapshot ?? { panes: [] } } }) + "\\n");
} else if (args[0] === "agent" && args[1] === "prompt") {
  if (state.prompt === "blocked") fail("agent_blocked", "the agent is blocked");
  process.stdout.write(JSON.stringify({ id: "cli:test", result: { state: "working" } }) + "\\n");
} else if (args[0] === "agent" && args[1] === "wait") {
  fail("timeout", "timed out waiting for agent");
} else if (args[0] === "pane" && args[1] === "process-info") {
  if (state.processOffline) fail("server_not_running", ${JSON.stringify(SECRET_SOCKET)});
  process.stdout.write(JSON.stringify({ id: "cli:test", result: { process_info: { shell_pid: 100, foreground_processes: [{ pid: 100, name: "bash" }] } } }) + "\\n");
} else if (args[0] === "workspace" && args[1] === "create") {
  process.stdout.write(JSON.stringify({ id: "cli:test", result: { workspace: { workspace_id: "w9" }, tab: { tab_id: "w9:t1", workspace_id: "w9" }, root_pane: { pane_id: "w9:p9", terminal_id: "term_9" } } }) + "\\n");
} else if (args[0] === "pane" && args[1] === "report-metadata") {
  if (state.tagOffline) fail("server_not_running", ${JSON.stringify(SECRET_SOCKET)});
  process.stdout.write(JSON.stringify({ id: "cli:test", result: {} }) + "\\n");
} else if (args[0] === "pane" && args[1] === "read") {
  process.stdout.write("ready\\n");
} else {
  process.stdout.write(JSON.stringify({ id: "cli:test", result: {} }) + "\\n");
}
`,
	);
	await chmod(bin, 0o755);
	await writeFile(stateFile, JSON.stringify({ mode: "online" }));
	await writeFile(log, "");
	process.env.TMPDIR = folder;
	process.env.PI_HERDR_BIN = bin;
	delete process.env.PI_HERDR_MACHINE;
	delete process.env.PI_HERDR_SESSION;
	t.after(async () => {
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		await rm(folder, { recursive: true, force: true });
	});
	const setState = (state: Record<string, unknown>) => writeFile(stateFile, JSON.stringify(state));
	const calls = async () =>
		(await readFile(log, "utf8"))
			.trim()
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as string[]);
	const tools = herdrTools("session:test", async () => ({ machine: "test", folder }) as never);
	const invoke = (name: string, args: Record<string, unknown> = {}) =>
		tools.find((tool) => tool.name === name)!.execute(args, { conversationId: 1 } as never, {} as never);
	return { folder, setState, calls, invoke };
}

it("maps an offline Herdr to the same actionable error across the agent tools", async (t) => {
	const { folder, setState, invoke } = await setup(t);
	await setState({ mode: "offline" });
	const cases: [string, Record<string, unknown>][] = [
		[OPEN_TOOL, { name: "build", cwd: folder }],
		[RUN_TOOL, { shell: "build", command: "echo hi" }],
		[SEND_TOOL, { shell: "build", text: "hi" }],
		[READ_TOOL, { shell: "build" }],
		[CAPTURE_TOOL, { shell: "build" }],
		[LIST_TOOL, {}],
		[CLOSE_TOOL, { shell: "build" }],
		[TREE_TOOL, {}],
		[PEEK_TOOL, { target: "w1:p1" }],
		[PROMPT_TOOL, { target: "w1:p1", text: "check" }],
		[WAIT_TOOL, { target: "w1:p1", timeout: 1 }],
		[FOCUS_TOOL, { workspace: "w1" }],
	];
	for (const [name, args] of cases) {
		await assert.rejects(invoke(name, args), (error: unknown) => {
			assert.ok(error instanceof Error, name);
			assert.match(error.message, /Herdr is not running/, name);
			assert.match(error.message, /Automatic local start/, name);
			assert.match(error.message, /open the Herdr panel or start it in a terminal/, name);
			assert.match(error.message, /retry this call/, name);
			assert.match(error.message, /server_not_running/, name);
			assert.doesNotMatch(error.message, /private-user|herdr\.sock/, name);
			return true;
		});
	}
});

it("explains authentication and permission failures without losing ordinary command failures", async (t) => {
	const { setState, invoke } = await setup(t);
	await setState({ mode: "auth" });
	await assert.rejects(invoke(LIST_TOOL), (error: unknown) => {
		assert.ok(error instanceof Error);
		assert.match(error.message, /authentication or sign-in/);
		assert.match(error.message, /does not start Herdr/);
		assert.doesNotMatch(error.message, /deploy@box/);
		return true;
	});
	await setState({ mode: "permission" });
	await assert.rejects(invoke(LIST_TOOL), (error: unknown) => {
		assert.ok(error instanceof Error);
		assert.match(error.message, /permission was denied/);
		assert.match(error.message, /retry this call/);
		assert.doesNotMatch(error.message, /private-user|herdr\.sock/);
		return true;
	});
	const snapshot = {
		panes: [
			{
				pane_id: "w1:p1",
				terminal_id: "term_1",
				workspace_id: "w1",
				tab_id: "w1:t1",
				agent: "codex",
				display_agent: "reviewer",
				agent_status: "idle",
				tokens: { pi_roam_session: "session:test", pi_roam_shell: "build" },
			},
		],
	};
	await setState({ mode: "online", snapshot, prompt: "blocked" });
	await assert.rejects(invoke(PROMPT_TOOL, { target: "w1:p1", text: "check" }), (error: unknown) => {
		assert.ok(error instanceof Error);
		assert.match(error.message, /the agent is blocked/);
		assert.doesNotMatch(error.message, /Herdr is not running/);
		return true;
	});
	await assert.rejects(invoke(WAIT_TOOL, { target: "w1:p1", timeout: 1 }), (error: unknown) => {
		assert.ok(error instanceof Error);
		assert.match(error.message, /timed out waiting for agent/);
		assert.doesNotMatch(error.message, /Herdr is not running/);
		return true;
	});
});

it("maps wrapped outages in foreground checks and uncertain tagging without claiming success", async (t) => {
	const { folder, setState, calls, invoke } = await setup(t);
	const pane = {
		pane_id: "w1:p1",
		terminal_id: "term_1",
		workspace_id: "w1",
		tab_id: "w1:t1",
		tokens: { pi_roam_session: "session:test", pi_roam_shell: "build" },
	};
	await setState({ mode: "online", snapshot: { panes: [pane] }, processOffline: true });
	await assert.rejects(invoke(RUN_TOOL, { shell: "build", command: "echo hi" }), (error: unknown) => {
		assert.ok(error instanceof Error);
		assert.match(error.message, /Herdr is not running/);
		assert.match(error.message, /retry this call/);
		assert.doesNotMatch(error.message, /private-user|herdr\.sock/);
		return true;
	});
	assert.ok(!(await calls()).some((args) => args[0] === "pane" && args[1] === "run"));
	await setState({ mode: "online", snapshot: { panes: [] }, tagOffline: true });
	await assert.rejects(invoke(OPEN_TOOL, { name: "fresh", cwd: folder }), (error: unknown) => {
		assert.ok(error instanceof Error);
		assert.match(error.message, /Herdr is not running/);
		assert.match(error.message, /Inspect the pane before retrying/);
		assert.match(error.message, /w9:p9/);
		return true;
	});
	assert.ok(!(await calls()).some((args) => args[0] === "pane" && args[1] === "close"));
});

it("shares concurrent reads, does not cache an outage and recovers on the next call", async (t) => {
	const { setState, calls, invoke } = await setup(t);
	await setState({ mode: "offline", delay: 120 });
	const failures = await Promise.allSettled([invoke(LIST_TOOL), invoke(TREE_TOOL)]);
	for (const result of failures) {
		assert.equal(result.status, "rejected");
		if (result.status === "rejected") assert.match(String((result.reason as Error).message), /Herdr is not running/);
	}
	assert.equal((await calls()).length, 1, "concurrent read-only calls share one snapshot attempt");
	await setState({ mode: "online" });
	const recovered = await invoke(LIST_TOOL);
	assert.deepEqual(recovered.structuredOutput, { shells: [] });
	assert.deepEqual(await invoke(TREE_TOOL).then((result) => result.structuredOutput), {
		version: "",
		focused: { workspace: "", tab: "", pane: "" },
		workspaces: [],
		tabs: [],
		panes: [],
		agents: [],
	});
	await setState({ mode: "offline" });
	await assert.rejects(invoke(LIST_TOOL), /Herdr is not running/);
	await setState({ mode: "online" });
	assert.deepEqual(await invoke(LIST_TOOL).then((result) => result.structuredOutput), { shells: [] });
});
