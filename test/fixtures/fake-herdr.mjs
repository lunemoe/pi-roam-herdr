#!/usr/bin/env node
// A stand-in for the Herdr CLI in the page test: answers the snapshot and pane reads from the state file the test
// writes, and records every invocation as one JSON line in the log file. It never touches a real Herdr.

import { appendFileSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const log = process.env.FAKE_HERDR_LOG;
if (log !== undefined && log !== "") appendFileSync(log, `${JSON.stringify(args)}\n`);

const statePath = process.env.FAKE_HERDR_STATE;
const state = statePath !== undefined && statePath !== "" ? JSON.parse(readFileSync(statePath, "utf8")) : {};
const ok = () => process.stdout.write(`${JSON.stringify({ id: "cli:test", result: { type: "ok" } })}\n`);

if (args[0] === "api" && args[1] === "snapshot") {
	process.stdout.write(
		`${JSON.stringify({ id: "cli:test", result: { type: "snapshot", snapshot: state.snapshot } })}\n`,
	);
} else if (args[0] === "pane" && args[1] === "read") {
	const pane = args[2] ?? "";
	process.stdout.write(String(state.screens?.[pane] ?? state.screen ?? "ready\n"));
} else if (args[0] === "pane" && (args[1] === "send-text" || args[1] === "send-keys" || args[1] === "run")) {
	ok();
} else if ((args[0] === "workspace" || args[0] === "agent") && args[1] === "focus") {
	ok();
} else {
	process.stderr.write(
		`${JSON.stringify({ id: "cli:test", error: { code: "unknown_command", message: `unknown ${args.join(" ")}` } })}\n`,
	);
	process.exit(1);
}
