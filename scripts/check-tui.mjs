// Run with node --import @earendil-works/pi-roam/v1/testing/register scripts/check-tui.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { releaseControl, takeControl } from "../control.ts";
import { ownerDeliveries, ownerDelivery } from "../delivery.ts";
import { herdr, herdrPrefix, herdrSnapshot } from "../herdr-cli.ts";
import { changeLink } from "../link-store.ts";
import { DELIVERY_TOOL, OPEN_TOOL, PEEK_TOOL, PROMPT_TOOL, RUN_TOOL, TREE_TOOL } from "../tool-names.ts";
import { herdrTools } from "../tools.ts";

const home = await mkdtemp(join(tmpdir(), "ha-"));
const bin = execFileSync("which", ["herdr"], { encoding: "utf8" }).trim();
const kind = process.argv[2] ?? "codex";
assert.ok(["codex", "claude"].includes(kind));
const env = {
	HOME: home,
	TMPDIR: join(home, "tmp"),
	SHELL: "/bin/bash",
	USER: "tester",
	LANG: "C.UTF-8",
	TERM: "xterm-256color",
	PATH: process.env.PATH,
	XDG_RUNTIME_DIR: home,
	PI_HERDR_SESSION: `test-${home.split("-").at(-1).toLowerCase()}`,
	PI_HERDR_BIN: bin,
};
const calls = [];
const api = createServer(async (req, res) => {
	const chunks = [];
	for await (const data of req) chunks.push(data);
	if (!req.url.startsWith("/v1/messages") && !req.url.startsWith("/v1/responses")) {
		res.writeHead(404);
		res.end();
		return;
	}
	const data = Buffer.concat(chunks);
	const body = JSON.parse(
		(req.headers["content-encoding"] === "zstd"
			? (await import("node:zlib")).zstdDecompressSync(data)
			: data
		).toString(),
	);
	const text = JSON.stringify(body.input ?? body.messages);
	const follow = text.includes("second-turn");
	if (!text.includes("first-turn") && !follow) {
		res.writeHead(404);
		res.end();
		return;
	}
	calls.push(text);
	const reply = follow ? "receipt-two" : "receipt-one";
	res.writeHead(200, { "Content-Type": "text/event-stream" });
	const send = (type, fields = {}) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
	const id = `msg_${calls.length}`;
	const usage = { input_tokens: 100, output_tokens: 10 };
	if (kind === "codex") {
		const item = { id, type: "message", role: "assistant", content: [{ type: "output_text", text: reply }] };
		const response = {
			id: `resp_${calls.length}`,
			model: body.model,
			output: [item],
			usage: { ...usage, total_tokens: 110 },
		};
		send("response.created", { response: { ...response, output: [] } });
		send("response.output_item.done", { output_index: 0, item });
		send("response.completed", { response: { ...response, status: "completed" } });
	} else {
		send("message_start", {
			message: {
				id,
				type: "message",
				role: "assistant",
				model: body.model,
				content: [],
				usage,
				stop_reason: null,
				stop_sequence: null,
			},
		});
		send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
		send("content_block_delta", { index: 0, delta: { type: "text_delta", text: reply } });
		send("content_block_stop", { index: 0 });
		send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage });
		send("message_stop");
	}
	res.end();
});
api.listen(0, "127.0.0.1");
await once(api, "listening");
const url = `http://127.0.0.1:${api.address().port}`;
Object.assign(env, {
	ANTHROPIC_BASE_URL: url,
	ANTHROPIC_API_KEY: "fixture",
	CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
	DISABLE_AUTOUPDATER: "1",
});
await mkdir(env.TMPDIR);
await mkdir(join(home, ".codex"));
await writeFile(
	join(home, ".codex/config.toml"),
	`model_provider = "fixture"
model = "gpt-5.4"
check_for_update_on_startup = false
[model_providers.fixture]
name = "Fixture"
base_url = "${url}/v1"
wire_api = "responses"
[projects."${home}"]
trust_level = "trusted"
`,
);
await writeFile(
	join(home, ".claude.json"),
	JSON.stringify({
		customApiKeyResponses: { approved: ["fixture"], rejected: [] },
		hasCompletedOnboarding: true,
		theme: "dark",
		projects: { [home]: { hasTrustDialogAccepted: true } },
	}),
);
for (const key of Object.keys(process.env)) if (/^(HERDR_|PI_HERDR_|XDG_)/.test(key)) delete process.env[key];
Object.assign(process.env, env);
const server = spawn(bin, [...herdrPrefix(), "server"], { cwd: home, env, stdio: ["ignore", "ignore", "inherit"] });
const exit = once(server, "exit");
try {
	await delay(500);
	const { root_pane: p } = await herdr(["workspace", "create", "--cwd", home, "--no-focus"]);
	const pane = p.pane_id;
	const screen = async () => herdr(["pane", "read", pane, "--source", "visible"]);
	await delay(350);
	const start = async () =>
		herdr([
			"agent",
			"start",
			"review",
			"--kind",
			kind,
			"--pane",
			pane,
			"--timeout",
			"12000",
			"--",
			...(kind === "claude" ? ["--bare", "--tools", ""] : ["--no-daemon", "--no-alt-screen", "-s", "read-only"]),
		]);
	const eventually = async (test) => {
		for (let i = 0; i < 60; i++) {
			if (await test()) return;
			await delay(180);
		}
		throw Error(`Timed out: ${await screen()}`);
	};
	await start();
	const terminal = p.terminal_id;
	const session = "pi-test";
	const invoke = async (tool, args = {}, conversationId = 1, owner = session) =>
		(
			await herdrTools(owner, async () => undefined)
				.find((t) => t.name === tool)
				.execute(args, { conversationId }, {})
		).structuredOutput;
	const target = "review";
	const prompt = (conversationId, owner) =>
		invoke(PROMPT_TOOL, { target, text: "second-turn" }, conversationId, owner);
	const link = { action: "link", session, conversation: "1", terminal, pane, agent: kind, name: target };
	await herdr(["agent", "prompt", target, "first-turn"]);
	await eventually(async () => (await screen()).includes("receipt-one"));
	await changeLink(link);
	assert.match(JSON.stringify(await invoke(PEEK_TOOL, { target })), /receipt-one/);
	await assert.rejects(prompt(), /permission/);
	await changeLink({ ...link, prompt: true });
	for (const [conv, owner] of [
		[2, session],
		[1, "other"],
	]) {
		assert.doesNotMatch(JSON.stringify(await invoke(TREE_TOOL, {}, conv, owner)), /review/);
		await assert.rejects(prompt(conv, owner), /no unique/);
	}
	await eventually(async () => ["idle", "done"].includes((await herdrSnapshot()).agents[0]?.agent_status));
	const scope = { session, conversation: "1" };
	await takeControl(p);
	await assert.rejects(prompt(), /manual control/);
	await assert.rejects(
		invoke(PROMPT_TOOL, { target, text: "second-turn", taskId: "under-control", criteria: "none" }),
		/manual control/,
	);
	assert.equal((await ownerDeliveries(scope)).tasks.length, 0);
	assert.match(JSON.stringify(await invoke(PEEK_TOOL, { target })), /receipt-one/);
	await releaseControl(p);
	const taskId = "continue";
	const job = { target, text: "second-turn", taskId, criteria: "receipt-two only" };
	const delivery = (extra = {}) => invoke(DELIVERY_TOOL, { taskId, ...extra });
	await invoke(PROMPT_TOOL, job);
	await eventually(async () => (await screen()).includes("receipt-two"));
	assert.ok(calls.some((text) => ["first-turn", "receipt-one", "second-turn"].every((s) => text.includes(s))));
	assert.equal(
		calls.some((text) => text.includes(job.criteria)),
		false,
	);
	const first = await delivery();
	assert.equal(first.phase, "sent");
	await assert.rejects(invoke(DELIVERY_TOOL, { taskId }, 2), /unavailable/);
	const { created } = first;
	await delivery({ kind: "reported", note: "receipt-two", revision: 0, created });
	const observed = await invoke(PEEK_TOOL, { target });
	assert.match(observed.text, /receipt-two/);
	await delivery({ kind: "evidence", note: "observed receipt-two", revision: 1, created });
	await ownerDelivery({
		...scope,
		kind: "verified",
		taskId,
		created,
		revision: 2,
		note: "matched receipt-two against local SSE response and observed second turn context",
	});
	assert.equal((await delivery()).phase, "verified");
	assert.equal((await ownerDeliveries(scope)).tasks[0].notes.length, 3);
	console.log(kind, "isolated, continued, evidence and owner verification retained");
	await herdr(["agent", "prompt", target, "/exit"]);
	const foreground = async () => (await herdr(["pane", "process-info", "--pane", pane])).process_info;
	await eventually(async () => {
		const info = await foreground();
		return info.shell_pid === info.foreground_process_group_id;
	});
	await assert.rejects(prompt(), /permission|no unique/);
	// The agent row can linger after /exit, even with an idle badge. Only restart once Bash has the foreground.
	await delay(900);
	try {
		await start();
	} catch (e) {
		console.log(await screen(), (await herdrSnapshot()).agents);
		throw e;
	}
	const replacement = (await herdrSnapshot()).agents.find((a) => a.name === target);
	assert.equal(replacement?.agent, kind);
	assert.equal(replacement?.terminal_id, terminal);
	await assert.rejects(prompt(), /permission/);
	await assert.rejects(invoke(PEEK_TOOL, { target }), /no unique/);
	await assert.rejects(delivery(), /unavailable/);
	const archive = await ownerDeliveries(scope);
	assert.equal(archive.live.length, 0);
	assert.equal(archive.tasks[0].notes.at(-1).kind, "verified");
	console.log(kind, "replacement refused, evidence retained");
	const shell = "same";
	const workers = Array.from({ length: 5 }, (_, i) => `session-${i}`);
	const panes = await Promise.all(
		workers.map(async (owner) => {
			const opened = await invoke(OPEN_TOOL, { name: shell, cwd: home }, 1, owner);
			const run = await invoke(RUN_TOOL, { shell, command: `echo ${owner}` }, 1, owner);
			assert.equal(run.output.trim(), owner);
			return opened.pane;
		}),
	);
	assert.equal(new Set(panes).size, workers.length);
	console.log("five same-name shells isolated");
} finally {
	api.close();
	api.closeAllConnections();
	server.kill("SIGTERM");
	await Promise.race([exit, delay(1500, {}, { ref: false })]);
	if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
	await rm(home, { recursive: true, force: true });
}
