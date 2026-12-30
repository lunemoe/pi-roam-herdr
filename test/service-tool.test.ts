// The session-scoped Agent dev service tool: cross-session isolation, validation, bounded logs and privacy in the
// plain tool, plus a real Pi test worker showing the switch is off by default, the official Pi Ports agent boundary
// (open switch off / real carrier refusal) is respected, and list/log/stop work on a real local service.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BACKGROUND_CONTEXT as context, type KindName, ThingsList } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { PortsKind } from "@earendil-works/pi-roam/v1/ports";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { HerdrToolsKind } from "../contract.ts";
import { releaseControl, takeControl } from "../control.ts";
import { withHerdrTarget } from "../herdr-scope.ts";
import { planPortPreviewClose } from "../pi-ports-worker.ts";
import { mappedTarget } from "../remote-map.ts";
import { serviceTool } from "../service-tool.ts";
import {
	clearServiceForward,
	createServiceRecord,
	type LaunchRunner,
	launchService,
	readServiceRecord,
	servicesDirectory,
	setServiceForward,
	stopService,
} from "../services.ts";

const exec = promisify(execFile);
const ROOT = fileURLToPath(new URL("../", import.meta.url));
// The worker needs the built-in environments facet to hold This device with Work, as production workers do.
// Resolve it through the installed package, also when this test runs from the test runner's staged plugin root.
const ENVIRONMENTS = join(
	dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-roam/v1/testing/register"))),
	"../../../..",
	"plugins/environments",
);

const runner: LaunchRunner = async (command, timeoutMs) => {
	try {
		const { stdout, stderr } = await exec("/bin/bash", ["-c", command], { timeout: timeoutMs, maxBuffer: 1 << 20 });
		return { exitCode: 0, output: stdout + stderr };
	} catch (error) {
		const failed = error as { code?: number | string; stdout?: string; stderr?: string; killed?: boolean };
		return {
			exitCode: typeof failed.code === "number" ? failed.code : null,
			timedOut: failed.killed === true,
			output: String(failed.stdout ?? "") + String(failed.stderr ?? ""),
		};
	}
};

async function freePort(): Promise<number> {
	const server = createNetServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

function tool(session: string, folder: string) {
	return serviceTool(session, async () => ({ machine: "local", folder }) as never);
}

function outputText(result: { output?: readonly { type: string; text?: string }[] }): string {
	return result.output?.map((part) => part.text ?? "").join("") ?? "";
}

function parsed(result: { structuredOutput?: unknown }): Record<string, unknown> {
	return result.structuredOutput as Record<string, unknown>;
}

it("scopes service actions to the calling session, hides commands and bounds logs", async () => {
	const dir = await mkdtemp(join(tmpdir(), "svc-tool-"));
	const sessionA = `tool-a-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
	const sessionB = `tool-b-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
	const rootA = await servicesDirectory(sessionA);
	const rootB = await servicesDirectory(sessionB);
	const savedBin = process.env.PI_HERDR_BIN;
	try {
		const record = await createServiceRecord(
			rootA,
			{ session: sessionA, shell: "dev", pane: "w1:p1", terminal: "term_a", cwd: dir },
			{ name: "web", command: "SECRET_COMMAND_TOKEN=hidden echo hi", port: 4321, healthPath: "/" },
		);
		await setServiceForward(rootA, record.id, {
			id: "abc123",
			port: 4321,
			name: "web",
			public: false,
			url: "https://private.example/x",
			publicUrl: null,
			openedAt: Date.now(),
		});
		const a = tool(sessionA, dir);
		const b = tool(sessionB, dir);
		const listed = parsed(await a.execute({ action: "list" }, {} as never, {} as never));
		const services = listed.services as Record<string, unknown>[];
		assert.equal(services.length, 1);
		const row = services[0]!;
		assert.equal(row.id, record.id);
		assert.equal(row.name, "web");
		assert.equal(row.shell, "dev");
		assert.equal(row.state, "start_failed");
		assert.deepEqual(row.verifiedPorts, []);
		assert.deepEqual(row.forward, { port: 4321, url: "https://private.example/x", public: false });
		// The summary omits the command line, cwd, session/pane/terminal and environment.
		assert.equal("command" in row, false);
		assert.equal("cwd" in row, false);
		assert.equal("session" in row, false);
		assert.equal("pane" in row, false);
		assert.equal("terminal" in row, false);
		assert.doesNotMatch(JSON.stringify(row), /SECRET_COMMAND_TOKEN|echo hi/);
		assert.equal(
			outputText(await a.execute({ action: "list" }, {} as never, {} as never)).includes("echo hi"),
			false,
		);

		// The other session sees nothing and cannot operate the id across sessions.
		assert.deepEqual(parsed(await b.execute({ action: "list" }, {} as never, {} as never)).services, []);
		for (const action of ["status", "stop", "restart", "log", "preview-open", "preview-close"] as const) {
			await assert.rejects(
				() =>
					b.execute(
						action === "preview-open" ? { action, id: record.id, port: 4321 } : { action, id: record.id },
						{} as never,
						{} as never,
					),
				/no dev service .* in this session/,
			);
		}
		// A shell from another session is refused even if another session's pane has that name.
		const fake = join(dir, "herdr");
		await writeFile(
			fake,
			`#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "api" && args[1] === "snapshot") {
  process.stdout.write(JSON.stringify({ id: "t", result: { snapshot: { panes: [{ pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", terminal_id: "term_a", cwd: ${JSON.stringify(dir)}, tokens: { pi_roam_session: ${JSON.stringify(sessionA)}, pi_roam_shell: "dev" } }] } } }));
} else if (args[0] === "pane" && args[1] === "process-info") {
  process.stdout.write(JSON.stringify({ id: "t", result: { process_info: { shell_pid: 100, foreground_processes: [{ pid: 100, name: "bash" }] } } }));
} else {
  process.stdout.write(JSON.stringify({ id: "t", result: {} }));
}`,
		);
		await chmod(fake, 0o755);
		process.env.PI_HERDR_BIN = fake;
		await assert.rejects(
			() => b.execute({ action: "start", shell: "dev", name: "x", command: "echo x" }, {} as never, {} as never),
			/no live shell named "dev"/,
		);
		assert.deepEqual(parsed(await b.execute({ action: "list" }, {} as never, {} as never)).services, []);
		// A record of session A is still untouched after all refused calls from B.
		assert.ok(await readServiceRecord(rootA, record.id));
		await clearServiceForward(rootA, record.id);
		assert.equal((await readServiceRecord(rootA, record.id)).forward, undefined);

		// Validation and failures before any Pi Ports access.
		await assert.rejects(
			() => a.execute({ action: "preview-close", id: record.id }, {} as never, {} as never),
			/no Pi Ports preview attached/,
		);
		assert.equal(
			parsed(await a.execute({ action: "status", id: record.id }, {} as never, {} as never)).service !== undefined,
			true,
		);
		await assert.rejects(
			() => a.execute({ action: "preview-open", id: record.id, port: 4321 }, {} as never, {} as never),
			/not a verified listening port|can attach only while it is running/,
		);
		await assert.rejects(
			() => a.execute({ action: "start", id: record.id, name: "x" }, {} as never, {} as never),
			/give either id or a new shell\+name\+command/,
		);
		await assert.rejects(
			() => a.execute({ action: "start", shell: "dev" }, {} as never, {} as never),
			/give a valid name, command/,
		);
		await assert.rejects(
			() => a.execute({ action: "status", id: "bad" }, {} as never, {} as never),
			/give a valid service id/,
		);
		await assert.rejects(() => a.execute({ action: "nope" }, {} as never, {} as never), /unknown dev service action/);

		// Logs are bounded by requested lines and by 8000 characters, with truncation reported.
		const logFile = join(rootA, record.id, "log");
		await writeFile(
			logFile,
			`${Array.from({ length: 300 }, (_, index) => `line-${index} ${"x".repeat(40)}`).join("\n")}\n`,
		);
		const log = parsed(await a.execute({ action: "log", id: record.id, lines: 5 }, {} as never, {} as never));
		const text = String(log.log);
		assert.equal(text.split("\n").length, 5);
		assert.match(text, /line-299/);
		assert.doesNotMatch(text, /line-1 /);
		assert.equal(log.truncated, true);
		assert.ok(Number(log.skipped) > 0);
		await writeFile(logFile, `head ${"y".repeat(12000)}`);
		const huge = parsed(await a.execute({ action: "log", id: record.id, lines: 1 }, {} as never, {} as never));
		assert.ok(String(huge.log).length <= 8000);
		assert.equal(huge.truncated, true);
		assert.ok(Number(huge.skipped) >= 4000);

		// Common credentials and private paths are redacted while useful log lines and line breaks remain.
		await writeFile(
			logFile,
			[
				"normal service line",
				"Authorization: Bearer dummy-token-abc",
				"API_KEY=dummy-api-abc",
				"DATABASE_PASSWORD='dummy-db-abc'",
				"url https://user:dummy-url-abc@example.invalid/path",
				"path /home/zero/private/file.js and /tmp/private-dir/file",
				"mail dev@example.com",
				"socket /home/zero/.config/herdr/herdr.sock",
			].join("\n") + "\n",
		);
		const safe = parsed(await a.execute({ action: "log", id: record.id, lines: 20 }, {} as never, {} as never));
		const safeLog = String(safe.log);
		assert.equal(safe.redacted, true);
		assert.equal(safeLog.split("\n").length, 8);
		assert.match(safeLog, /normal service line/);
		assert.doesNotMatch(
			safeLog,
			/dummy-token-abc|dummy-api-abc|dummy-db-abc|dummy-url-abc|\/home\/zero|dev@example\.com|herdr\.sock/,
		);
		assert.match(safeLog, /<credentials>@example\.invalid/);
		assert.match(safeLog, /<redacted>/);

		// Manual takeover of the service's shell pauses mutating actions but keeps read-only status/list available.
		await takeControl({
			pane_id: "w1:p1",
			terminal_id: "term_a",
			tokens: { pi_roam_session: sessionA, pi_roam_shell: "dev" },
		} as never);
		try {
			for (const action of ["stop", "restart"] as const) {
				await assert.rejects(
					() => a.execute({ action, id: record.id }, {} as never, {} as never),
					/manual control/,
				);
			}
			await assert.rejects(
				() => a.execute({ action: "start", id: record.id }, {} as never, {} as never),
				/manual control/,
			);
			assert.equal(
				parsed(await a.execute({ action: "status", id: record.id }, {} as never, {} as never)).service !==
					undefined,
				true,
			);
		} finally {
			await releaseControl({
				pane_id: "w1:p1",
				terminal_id: "term_a",
				tokens: { pi_roam_session: sessionA, pi_roam_shell: "dev" },
			} as never);
		}
	} finally {
		if (savedBin === undefined) delete process.env.PI_HERDR_BIN;
		else process.env.PI_HERDR_BIN = savedBin;
		await rm(rootA, { recursive: true, force: true });
		await rm(rootB, { recursive: true, force: true });
		await rm(dir, { recursive: true, force: true });
	}
});

it("refuses the service tool for a remote target before touching services", async () => {
	const dir = await mkdtemp(join(tmpdir(), "svc-tool-remote-"));
	try {
		const remote = tool("tool-remote", dir);
		await withHerdrTarget(mappedTarget("m-remote", "a".repeat(32)), async () => {
			for (const args of [{ action: "list" }, { action: "status", id: "svc-0000000000000000" }] as const) {
				await assert.rejects(() => remote.execute(args, {} as never, {} as never), /local Herdr shells only/);
			}
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("plans Pi Ports preview closes only for the recorded private forward of this session", () => {
	const session = "session-a";
	const port = 4311;
	const forward = (overrides: Record<string, unknown> = {}) =>
		({
			forward: "forward-1",
			port,
			name: "web",
			public: false,
			opened: { kind: "agent", session, conversation: "c1" },
			url: null,
			publicUrl: null,
			...overrides,
		}) as never;
	assert.equal(planPortPreviewClose([forward()], session, port, "forward-1").kind, "close");
	assert.equal(planPortPreviewClose([], session, port, "forward-1").kind, "none");
	assert.equal(planPortPreviewClose([forward({ forward: "forward-2" })], session, port, "forward-1").kind, "refuse");
	assert.equal(planPortPreviewClose([forward()], session, port, undefined).kind, "refuse");
	assert.equal(
		planPortPreviewClose(
			[forward({ opened: { kind: "agent", session: "session-b", conversation: "c1" } })],
			session,
			port,
			"forward-1",
		).kind,
		"refuse",
	);
	assert.equal(
		planPortPreviewClose([forward({ opened: { kind: "person", person: "p1" } })], session, port, "forward-1").kind,
		"refuse",
	);
	assert.equal(planPortPreviewClose([forward({ opened: null })], session, port, "forward-1").kind, "refuse");
	assert.equal(planPortPreviewClose([forward({ public: true })], session, port, "forward-1").kind, "refuse");
	assert.equal(planPortPreviewClose([forward({ port: port + 1 })], session, port, "forward-1").kind, "refuse");
});

it("is off by default, respects the Pi Ports agent switches, and runs list/log/stop from a real Pi worker", async () => {
	const folder = await mkdtemp(join(tmpdir(), "svc-harness-"));
	const server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	let h: Awaited<ReturnType<typeof testHarness>> | undefined;
	let running: { root: string; id: string } | undefined;
	try {
		const info = await server.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const pi = await things.pi({}, ctx);
			const device = (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value;
			const findThing = async (kind: KindName) => {
				const listed = await ctx.get(ThingsList, { workspace: pi, kind, from: "" });
				const watch = await listed.list.watch(ctx);
				const rows = watch.value.rows;
				await watch.stop();
				return rows.findLast((row) => !row.hidden)!.thing;
			};
			const toolThing = await findThing(HerdrToolsKind.name);
			const portsThing = await findThing(PortsKind.name);
			return { pi, device, toolThing, portsThing };
		}, context);
		const harness = await testHarness(
			server,
			{ plugins: [ROOT, ENVIRONMENTS], location: { machine: info.device, folder } as never },
			context,
		);
		h = harness;
		let call = 0;
		const ask = async (code: string) => {
			harness.respond([
				fauxAssistantMessage([fauxToolCall("codemode", { code }, { id: `probe-${++call}` })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxText("ok")]),
			]);
			await harness.ask("probe", context);
			return harness.results().at(-1)!;
		};
		// Off by default: the seeded Herdr tools switch disables service.
		const absent = await ask(
			"try { const t = tools.zero__herdr__tools__service; return { has: typeof t }; } catch (e) { return { absent: String(e) }; }",
		);
		assert.equal(absent.isError, false);
		assert.match(absent.text, /absent/);
		assert.match(absent.text, /does not exist/);

		// Enable in the real Herdr tools thing and wait for the worker to see the switch.
		await server.host.root(async (ctx) => {
			const ref = await ctx.get(HerdrToolsKind.contract, { workspace: info.pi, thing: info.toolThing });
			await ref.switchTool!({ tool: "service", on: true }, ctx);
		}, context);
		await harness.held(
			info.toolThing as never,
			(entry) => !(entry.ref as unknown as { disabled: { value: string[] } }).disabled.value.includes("service"),
			context,
		);

		const port = await freePort();
		const root = await servicesDirectory(String(harness.session));
		const marker = "agent-log-marker";
		const command = `${process.execPath} -e 'console.log("${marker}"); require("http").createServer((q,s)=>s.end("ok")).listen(${port},"127.0.0.1")'`;
		const record = await createServiceRecord(
			root,
			{ session: String(harness.session), shell: "build", pane: "w9:p1", terminal: "term_harness", cwd: folder },
			{ name: "web", command, port, healthPath: "/" },
		);
		const launched = await launchService(root, record, runner, { waitMs: 6000 });
		assert.equal(launched.view.state, "running");
		running = { root, id: record.id };

		const listed = await ask('const r = await tools.zero__herdr__tools__service({ action: "list" }); return r;');
		assert.equal(listed.isError, false, listed.text);
		assert.match(listed.text, /"state":"running"/);
		assert.match(listed.text, new RegExp(`"verifiedPorts":\\[${port}\\]`));
		assert.doesNotMatch(listed.text, /require\("http"\)/);

		const wrongPort = await ask(
			`const r = await tools.zero__herdr__tools__service({ action: "preview-open", id: ${JSON.stringify(record.id)}, port: ${port + 1} }); return r;`,
		);
		assert.equal(wrongPort.isError, true);
		assert.match(wrongPort.text, /not a verified listening port/);
		// The verified port reaches the official Pi Ports agent boundary; this isolated Pi is not signed in to Radius.
		const refusal = await ask(
			`const r = await tools.zero__herdr__tools__service({ action: "preview-open", id: ${JSON.stringify(record.id)}, port: ${port} }); return r;`,
		);
		assert.equal(refusal.isError, true);
		assert.match(refusal.text, /Radius|signed in|forward ports/i);
		assert.equal((await readServiceRecord(root, record.id)).forward, undefined);

		// Turning off Pi Ports' agent open tool refuses the preview without bypassing to the owner API.
		await server.host.root(async (ctx) => {
			const ref = await ctx.get(PortsKind.contract, { workspace: info.pi, thing: info.portsThing });
			await ref.switchTool!({ tool: "open", on: false }, ctx);
		}, context);
		await new Promise((resolve) => setTimeout(resolve, 400));
		const switchedOff = await ask(
			`const r = await tools.zero__herdr__tools__service({ action: "preview-open", id: ${JSON.stringify(record.id)}, port: ${port} }); return r;`,
		);
		assert.equal(switchedOff.isError, true);
		assert.match(switchedOff.text, /switched off/);

		// With the Ports list switch off, the port-only close cannot verify the recorded forward and must refuse.
		await setServiceForward(root, record.id, {
			id: "abc123def456",
			port,
			name: "web",
			public: false,
			url: null,
			publicUrl: null,
			openedAt: Date.now(),
		});
		await server.host.root(async (ctx) => {
			const ref = await ctx.get(PortsKind.contract, { workspace: info.pi, thing: info.portsThing });
			await ref.switchTool!({ tool: "list", on: false }, ctx);
		}, context);
		await new Promise((resolve) => setTimeout(resolve, 400));
		const refusedClose = await ask(
			`const r = await tools.zero__herdr__tools__service({ action: "preview-close", id: ${JSON.stringify(record.id)} }); return r;`,
		);
		assert.equal(refusedClose.isError, true);
		assert.match(refusedClose.text, /list is switched off.*refusing to close/i);
		assert.equal((await readServiceRecord(root, record.id)).forward?.id, "abc123def456");
		// Re-enabled list sees no matching forward on the port: safe no-op clears only the local stale record.
		await server.host.root(async (ctx) => {
			const ref = await ctx.get(PortsKind.contract, { workspace: info.pi, thing: info.portsThing });
			await ref.switchTool!({ tool: "list", on: true }, ctx);
		}, context);
		await new Promise((resolve) => setTimeout(resolve, 400));
		const alreadyClosed = await ask(
			`const r = await tools.zero__herdr__tools__service({ action: "preview-close", id: ${JSON.stringify(record.id)} }); return r;`,
		);
		assert.equal(alreadyClosed.isError, false, alreadyClosed.text);
		assert.match(alreadyClosed.text, /"closed":false/);
		assert.equal((await readServiceRecord(root, record.id)).forward, undefined);

		const log = await ask(
			`const r = await tools.zero__herdr__tools__service({ action: "log", id: ${JSON.stringify(record.id)}, lines: 5 }); return r;`,
		);
		assert.equal(log.isError, false, log.text);
		assert.match(log.text, /agent-log-marker/);
		const logJson = JSON.parse(log.text.slice(log.text.indexOf("Output:\n") + 8).trim()) as {
			log: string;
			truncated: boolean;
		};
		assert.match(logJson.log, /agent-log-marker/);
		assert.equal(typeof logJson.truncated, "boolean");

		const stopped = await ask(
			`const r = await tools.zero__herdr__tools__service({ action: "stop", id: ${JSON.stringify(record.id)} }); return r;`,
		);
		assert.equal(stopped.isError, false, stopped.text);
		assert.match(stopped.text, /"state":"stopped"/);
		assert.ok((await readServiceRecord(root, record.id)).stoppedAt !== undefined);
	} finally {
		if (running) {
			const current = await readServiceRecord(running.root, running.id).catch(() => undefined);
			if (current) await stopService(running.root, current).catch(() => {});
			await rm(running.root, { recursive: true, force: true }).catch(() => {});
		}
		await h?.close(context).catch(() => {});
		await server.close(context);
		await rm(folder, { recursive: true, force: true });
	}
});
