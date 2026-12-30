#!/usr/bin/env node
// A stand-in for the Herdr CLI in the page test: answers the snapshot and pane reads from the state file the test
// writes, and records every invocation as one JSON line in the log file. It never touches a real Herdr.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const log = process.env.FAKE_HERDR_LOG;
if (log !== undefined && log !== "") appendFileSync(log, `${JSON.stringify(args)}\n`);

const statePath = process.env.FAKE_HERDR_STATE;
const state = statePath !== undefined && statePath !== "" ? JSON.parse(readFileSync(statePath, "utf8")) : {};
const ok = () => process.stdout.write(`${JSON.stringify({ id: "cli:test", result: { type: "ok" } })}\n`);

if (args[0] === "server") {
	state.serverRunning = true;
	state.offline = false;
	writeFileSync(statePath, JSON.stringify(state));
	process.exit(0);
} else if (args[0] === "status" && args[1] === "--json") {
	const socket = process.env.FAKE_HERDR_SOCKET;
	const running = !state.offline && (state.serverRunning === true || Boolean(socket));
	const server = running
		? {
				running: true,
				compatible: process.env.FAKE_HERDR_COMPATIBLE !== "0",
				protocol: Number(process.env.FAKE_HERDR_PROTOCOL ?? 22),
				socket: socket || "/tmp/fake-herdr.sock",
				session: process.env.FAKE_HERDR_SERVER_SESSION || null,
			}
		: { running: false };
	process.stdout.write(`${JSON.stringify({ server })}\n`);
} else if (args[0] === "api" && args[1] === "snapshot" && (state.offline || state.failure)) {
	const failure = state.offline
		? {
				code: "server_not_running",
				message:
					"no herdr server is running at /home/example/.config/herdr/herdr.sock; run herdr to start or attach it",
			}
		: state.failure;
	process.stdout.write(JSON.stringify({ id: "cli:test", error: failure }));
	process.stdout.write("\n");
	process.exit(1);
} else if (args[0] === "api" && args[1] === "snapshot") {
	// A named agent row may be added by the test; the snapshot is otherwise returned verbatim.
	process.stdout.write(
		`${JSON.stringify({ id: "cli:test", result: { type: "snapshot", snapshot: state.snapshot } })}\n`,
	);
} else if (args[0] === "terminal" && args[2] === "observe" && args[3] === "w1:p3") {
	const frame = (seq, full, text) =>
		process.stdout.write(
			`${JSON.stringify({
				type: "terminal.frame",
				encoding: "ansi",
				seq,
				full,
				width: 80,
				height: 24,
				bytes: Buffer.from(text).toString("base64"),
			})}\n`,
		);
	frame(1, true, "\x1b[2J\x1b[HBuild\r\nWaiting");
	setTimeout(() => frame(2, false, "\x1b[2;1H\x1b[KFinished"), 120);
	setInterval(() => {}, 1000);
} else if (args[0] === "workspace" && args[1] === "create") {
	const workspace = { workspace_id: "w3", label: args[args.indexOf("--label") + 1] };
	const tab = { workspace_id: "w3", tab_id: "w3:t1" };
	const pane = { ...tab, pane_id: "w3:p1", terminal_id: "term_09" };
	state.snapshot.panes.push(pane);
	state.snapshot.workspaces.push(workspace);
	state.snapshot.tabs.push(tab);
	writeFileSync(statePath, JSON.stringify(state));
	process.stdout.write(JSON.stringify({ id: "test", result: { root_pane: pane, workspace, tab } }));
} else if (args[0] === "pane" && args[1] === "report-metadata") {
	state.snapshot.panes.find((p) => p.pane_id === args[2]).tokens = Object.fromEntries(
		args.filter((a) => a.startsWith("pi_roam_")).map((a) => a.split("=")),
	);
	writeFileSync(statePath, JSON.stringify(state));
	ok();
} else if (args[0] === "pane" && args[1] === "rename") {
	state.snapshot.panes.find((p) => p.pane_id === args[2]).label = args[3];
	writeFileSync(statePath, JSON.stringify(state));
	ok();
} else if (args[0] === "pane" && args[1] === "close") {
	state.snapshot.panes = state.snapshot.panes.filter((p) => p.pane_id !== args[2]);
	writeFileSync(statePath, JSON.stringify(state));
	ok();
} else if (args[0] === "pane" && args[1] === "split") {
	const pane = { ...state.snapshot.panes[1], pane_id: "w1:p4", terminal_id: "term_05", title: "New pane", tokens: {} };
	state.snapshot.panes.push(pane);
	state.screens[pane.pane_id] = "fresh shell";
	writeFileSync(statePath, JSON.stringify(state));
	process.stdout.write(JSON.stringify({ id: "test", result: { pane } }));
} else if (args[0] === "pane" && args[1] === "process-info") {
	const pid = state.processInfo?.pid ?? 301;
	const processes = state.processInfo?.empty ? [] : [{ pid, name: "codex" }];
	process.stdout.write(
		JSON.stringify({ id: "cli:test", result: { process_info: { shell_pid: 100, foreground_processes: processes } } }),
	);
} else if (args[0] === "pane" && args[1] === "read") {
	const pane = args[2] ?? "";
	process.stdout.write(String(state.screens?.[pane] ?? state.screen ?? "ready\n"));
} else if (args[0] === "pane" && (args[1] === "send-text" || args[1] === "send-keys" || args[1] === "run")) {
	ok();
} else if (args[0] === "agent" && args[1] === "prompt") {
	process.stdout.write(JSON.stringify({ id: "cli:test", result: args.includes("--wait") ? { state: "idle" } : {} }));
} else if ((args[0] === "workspace" || args[0] === "agent") && args[1] === "focus") {
	ok();
} else {
	process.stderr.write(
		`${JSON.stringify({ id: "cli:test", error: { code: "unknown_command", message: `unknown ${args.join(" ")}` } })}\n`,
	);
	process.exit(1);
}
