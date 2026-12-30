// Real Herdr 0.9.5 saved-machine catalog and --machine selector contract, with an isolated state directory and a
// fake ssh that is never allowed to connect. No network, no saved user machine, no credential or server is touched.
// Verifies profile fields, exact-id/disabled/unknown errors and that forwarding starts non-interactive ssh only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ID_A = "a".repeat(32);
const ID_B = "b".repeat(32);
const home = await mkdtemp(join(tmpdir(), "herdr-remote-cli-"));
const stateDir = join(home, "state");
const configDir = join(home, "config");
const binDir = join(home, "bin");
const log = join(home, "ssh.log");
const endpoints = join(stateDir, "herdr", "client", "endpoints.json");
await mkdir(join(stateDir, "herdr", "client"), { recursive: true });
await mkdir(join(configDir, "herdr"), { recursive: true });
await mkdir(binDir, { recursive: true });
await writeFile(join(configDir, "herdr", "config.toml"), "onboarding = false\n");
const catalog = {
	version: 1,
	selected_profile: null,
	ssh: [
		{ id: ID_A, label: "alpha", target: "user@example.invalid", session: "work", enabled: true },
		{ id: ID_B, label: "beta", target: "other@example.invalid", session: "work", enabled: false },
	],
};
await writeFile(endpoints, JSON.stringify(catalog));
await writeFile(
	join(home, "bin", "ssh"),
	`#!/bin/sh\necho "$*" >> ${JSON.stringify(log)}\necho "ssh: faux connection refused" >&2\nexit 255\n`,
);
await chmod(join(home, "bin", "ssh"), 0o755);
const env = {
	HOME: home,
	XDG_STATE_HOME: stateDir,
	XDG_CONFIG_HOME: configDir,
	HERDR_CONFIG_PATH: join(configDir, "herdr", "config.toml"),
	PATH: `${binDir}:${process.env.PATH}`,
	LANG: "C.UTF-8",
};
const herdr = (args) => spawnSync("herdr", args, { env, encoding: "utf8", timeout: 15_000 });
try {
	const listed = herdr(["machine", "list", "--json"]);
	assert.equal(listed.status, 0, listed.stderr);
	const rows = JSON.parse(listed.stdout);
	assert.equal(rows.length, 2);
	assert.equal(rows[0].id, ID_A);
	assert.equal(rows[0].label, "alpha");
	assert.equal(rows[0].target, "user@example.invalid");
	assert.equal(rows[0].session, "work");
	assert.equal(rows[0].enabled, true);
	assert.equal(rows[1].enabled, false);

	const disabled = herdr(["machine", "status", ID_B, "--json"]);
	assert.notEqual(disabled.status, 0);
	assert.match(`${disabled.stdout}${disabled.stderr}`, new RegExp(`machine '(${ID_B}|beta)' is disabled`));
	const unknown = herdr(["--machine", "missing", "pane", "list"]);
	assert.notEqual(unknown.status, 0);
	assert.match(`${unknown.stdout}${unknown.stderr}`, /unknown machine 'missing'/);
	const disabledRun = herdr(["--machine", ID_B, "pane", "list"]);
	assert.notEqual(disabledRun.status, 0);
	assert.match(`${disabledRun.stdout}${disabledRun.stderr}`, new RegExp(`machine '(${ID_B}|beta)' is disabled`));
	assert.equal(await readFile(log, "utf8").catch(() => ""), "", "catalog and refusals never spawn ssh");

	const forwarded = herdr(["--machine", ID_A, "pane", "list"]);
	assert.notEqual(forwarded.status, 0);
	assert.match(`${forwarded.stdout}${forwarded.stderr}`, /remote platform detection failed.*faux connection refused/i);
	const ssh = await readFile(log, "utf8");
	assert.match(ssh, /BatchMode=yes/);
	assert.match(ssh, /NumberOfPasswordPrompts=0/);
	assert.match(ssh, /StrictHostKeyChecking=yes/);
	assert.match(ssh, /user@example\.invalid/);
	const after = JSON.parse(await readFile(endpoints, "utf8"));
	assert.deepEqual(after, catalog, "a failed forwarding attempt never edits the saved machine catalog");
	console.log("real Herdr 0.9.5 machine catalog/selector contract ok (fake ssh; no network, no catalog changes)");
} finally {
	await rm(home, { recursive: true, force: true });
}
