// Session worker, Pi Durable and Bash in a temporary home; the CLI admits commands without real Herdr.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { releaseControl, takeControl } from "../control.ts";

const SOURCE = fileURLToPath(new URL("../", import.meta.url));

const pane = (session: string, turn: string) => ({
	pane_id: "w9:p1",
	workspace_id: "w9",
	tab_id: "w9:t1",
	terminal_id: `test-restart-${turn}`,
	tokens: { pi_roam_session: session, pi_roam_shell: "build" },
	agent_status: "idle",
});
it("collects a pending job after a worker restart and shares manual control across processes", async (t) => {
	const home = await mkdtemp(join(tmpdir(), "herdr-restart-"));
	const bin = join(home, "herdr");
	const log = join(home, "calls.jsonl");
	const saved = { ...process.env };
	t.after(async () => {
		for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
		Object.assign(process.env, saved);
		await rm(home, { recursive: true, force: true });
	});
	await writeFile(
		bin,
		[
			"#!/usr/bin/env node",
			'const fs=require("node:fs");const a=process.argv.slice(2);',
			'fs.appendFileSync(process.env.FAKE_LOG,JSON.stringify(a)+"\\n");',
			'const session=process.env.HERDR_FAKE_SESSION; if(!session)throw Error("worker not ready");',
			`const p=${JSON.stringify(pane("SESSION_PLACEHOLDER", "9"))};p.tokens.pi_roam_session=session;`,
			"let result={};",
			'if(a[0]==="api")result={snapshot:{panes:[p],agents:[],workspaces:[{workspace_id:"w9"}],tabs:[{tab_id:"w9:t1",workspace_id:"w9"}]}};',
			'if(a[0]==="pane"&&a[1]==="process-info")result={process_info:{shell_pid:1000,foreground_processes:[{pid:1000,name:"bash"}]}};',
			'console.log(JSON.stringify({id:"test",result}));',
		].join("\n"),
	);
	await chmod(bin, 0o700);
	for (const key of ["PI_HERDR_MACHINE", "PI_HERDR_SCOPE", "PI_HERDR_HISTORY", "PI_HERDR_CORE_BIN"])
		delete process.env[key];
	Object.assign(process.env, { TMPDIR: home, PI_HERDR_BIN: bin, FAKE_LOG: log });
	const stage = join(home, "stage");
	const ROOT = join(stage, "pi-roam-herdr");
	await mkdir(stage);
	await cp(SOURCE, ROOT, {
		recursive: true,
		filter: (path) => !["node_modules", ".git"].includes(basename(path)) && !/^core(?:\.\d+)?$/.test(basename(path)),
	});
	await symlink(join(SOURCE, "node_modules"), join(stage, "node_modules"), "dir");
	const server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	const h = await testHarness(server, { plugins: [ROOT] }, context);
	t.after(async () => {
		await h.close(context).catch(() => {});
		await server.close(context);
	});
	process.env.HERDR_FAKE_SESSION = String(h.session);
	let call = 0;
	const script = (code: string) => fauxToolCall("codemode", { code }, { id: `probe-${++call}` });
	const answer = async (code: string, text = "done") => {
		h.respond([
			fauxAssistantMessage([script(code)], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText(text)]),
		]);
		return h.ask(text, context);
	};
	const launch = async () => {
		const lines = await readFile(log, "utf8");
		const row = lines
			.trim()
			.split("\n")
			.map((line): string[] => JSON.parse(line))
			.find((a) => a[0] === "pane" && a[1] === "run");
		assert.ok(row);
		const proc = spawn("/bin/bash", ["-c", row[3]], { env: process.env, stdio: "ignore" });
		const exit = new Promise<number | null>((resolve) => proc.once("exit", (code) => resolve(code)));
		await delay(250);
		return exit;
	};
	const finish = await answer(
		'return await tools.zero__herdr__tools__run({shell:"build",command:"echo job; /usr/bin/sleep 3",timeout:1});',
	);
	assert.equal(finish.status, "done");
	const result = h
		.results()
		.filter((r) => r.tool === "codemode")
		.at(-1);
	assert.ok(result && !result.isError, JSON.stringify(h.results()));
	const runId = /run-[a-zA-Z0-9]+/.exec(result.text)?.[0];
	assert.ok(runId);
	const exited = await launch();
	process.env.HERDR_FAKE_SESSION = String(h.session);
	await h.restart(context);
	process.env.HERDR_FAKE_SESSION = String(h.session);
	const collect = await answer(
		`const r = await tools.zero__herdr__tools__run({shell:"build",collect:${JSON.stringify(runId)}}); return {marker:"after-restart", r};`,
		"collect after restart",
	);
	assert.equal(await exited, 0);
	assert.equal(collect.status, "done");
	const collected = h
		.results()
		.filter((r) => r.tool === "codemode")
		.at(-1);
	assert.ok(collected && !collected.isError, JSON.stringify(h.results()));
	assert.match(collected.text, /after-restart/);
	assert.match(collected.text, /job/);
	assert.match(collected.text, new RegExp(runId));
	const p = pane(String(h.session), "9");
	await takeControl(p);
	const blocked = await answer(
		`return {err:(await tools.zero__herdr__tools__run({shell:"build",command:"printf unexpected"}).catch(e=>String(e)))};`,
		"manual control check",
	);
	assert.equal(blocked.status, "done");
	const last = h
		.results()
		.filter((r) => r.tool === "codemode")
		.at(-1);
	assert.ok(last);
	assert.match(last.text, /manual control/i);
	const calls = await readFile(log, "utf8");
	assert.doesNotMatch(calls, /unexpected/);
	await releaseControl(p);
});
