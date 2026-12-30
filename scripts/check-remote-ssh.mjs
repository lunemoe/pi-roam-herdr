// Real SSH transport acceptance on loopback only: a disposable temp HOME, temp host/client keys, an unprivileged
// sshd listening only on 127.0.0.1 at a free high port, a forced-command wrapper limited to Herdr's /bin/sh commands,
// an isolated named Herdr server and the plugin's own mapped remote tools. No user/system SSH config, keys,
// permissions, connections or services are read for writing or changed; no external host is contacted.
// If sshd/ssh-keygen/ssh-keyscan are unavailable or unprivileged sshd cannot start, it prints SKIPPED and exits 0.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer, Socket } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { writeRemoteMap } from "../remote-map.ts";
import { CAPTURE_TOOL, CLOSE_TOOL, LIST_TOOL, OPEN_TOOL, RUN_TOOL, SEND_TOOL } from "../tool-names.ts";
import { herdrTools } from "../tools.ts";

function hasCommand(name) {
	const run = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" });
	return run.status === 0 ? run.stdout.trim() : undefined;
}
const sshBin = hasCommand("ssh");
const sshdBin = hasCommand("sshd");
const keygenBin = hasCommand("ssh-keygen");
const keyscanBin = hasCommand("ssh-keyscan");
const herdrBin = hasCommand("herdr");
if (!sshBin || !sshdBin || !keygenBin || !keyscanBin || !herdrBin) {
	console.log("SKIPPED real SSH acceptance: need ssh, sshd, ssh-keygen, ssh-keyscan and herdr on PATH");
	process.exit(0);
}

const user = userInfo().username;
const profileId = randomBytes(16).toString("hex");
const sessionName = `ssh-accept-${profileId.slice(0, 8)}`;
const home = await mkdtemp(join(tmpdir(), "herdr-remote-ssh-"));
const saved = { ...process.env };
const hostKey = join(home, "hostkey");
const clientKey = join(home, ".ssh", "id_ed25519");
const authorized = join(home, "authorized_keys");
const knownHosts = join(home, ".ssh", "known_hosts");
const sshdConfig = join(home, "sshd_config");
const wrapper = join(home, "wrapper.sh");
const sshdLog = join(home, "sshd.log");
const herdrPath = dirname(herdrBin);
const remoteHash = createHash("sha256")
	.update(JSON.stringify(["--machine", profileId]))
	.digest("hex")
	.slice(0, 24);
const remoteRoot = `/tmp/pi-roam-herdr-${remoteHash}`;
let sshd;
let herdrServer;
let port;
function herdrMuxPids() {
	const listing = spawnSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" });
	if (listing.status !== 0) return [];
	return listing.stdout.split("\n").flatMap((line) => {
		const match = line.trim().match(/^(\d+)\s+(.*)$/);
		return match && /^ssh: \/tmp\/hssh-1000\//.test(match[2]) ? [Number(match[1])] : [];
	});
}
const existingMux = new Set(herdrMuxPids());

async function freePort() {
	const server = createNetServer();
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const chosen = server.address().port;
	await new Promise((resolve) => server.close(resolve));
	return chosen;
}

async function waitFor(check, timeoutMs, what) {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		try {
			if (await check()) return true;
		} catch {
			/* keep waiting */
		}
		await delay(100);
	}
	throw new Error(`timed out waiting for ${what}`);
}

try {
	await chmod(home, 0o700);
	await mkdir(join(home, "tmp"), { recursive: true });
	await mkdir(join(home, "run"), { recursive: true });
	await mkdir(join(home, ".ssh"), { recursive: true, mode: 0o700 });
	await mkdir(join(home, ".config", "herdr"), { recursive: true });
	await mkdir(join(home, ".local", "state", "herdr", "client"), { recursive: true });
	const keygen = (path) => {
		const run = spawnSync(keygenBin, ["-q", "-t", "ed25519", "-N", "", "-f", path], { encoding: "utf8" });
		if (run.status !== 0) throw new Error(`ssh-keygen failed: ${run.stderr}`);
	};
	keygen(hostKey);
	keygen(clientKey);
	await writeFile(authorized, await readFile(`${clientKey}.pub`, "utf8"), { mode: 0o600 });
	await writeFile(join(home, ".config", "herdr", "config.toml"), "onboarding = false\n");
	port = await freePort();
	await writeFile(
		wrapper,
		`#!/bin/sh
set -e
export HOME=${JSON.stringify(home)}
export TMPDIR=${JSON.stringify(join(home, "tmp"))}
export XDG_RUNTIME_DIR=${JSON.stringify(join(home, "run"))}
export XDG_CONFIG_HOME=${JSON.stringify(join(home, ".config"))}
export XDG_STATE_HOME=${JSON.stringify(join(home, ".local", "state"))}
export HERDR_CONFIG_PATH=${JSON.stringify(join(home, ".config", "herdr", "config.toml"))}
export PATH=${JSON.stringify(`${herdrPath}:/usr/bin:/bin`)}
cd ${JSON.stringify(home)}
case "$SSH_ORIGINAL_COMMAND" in
  "/bin/sh -s"|"/bin/sh -c "*) ;;
  *) echo "refused command" >&2; exit 126 ;;
esac
exec /bin/sh -c "$SSH_ORIGINAL_COMMAND"
`,
	);
	await chmod(wrapper, 0o755);
	await writeFile(
		sshdConfig,
		`Port ${port}\nListenAddress 127.0.0.1\nHostKey ${hostKey}\nPidFile ${join(home, "sshd.pid")}\nAuthorizedKeysFile ${authorized}\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPubkeyAuthentication yes\nUsePAM no\nStrictModes no\nUseDNS no\nPermitRootLogin no\nAllowUsers ${user}\nLogLevel VERBOSE\nForceCommand ${wrapper}\n`,
	);
	sshd = spawn(sshdBin, ["-D", "-f", sshdConfig, "-E", sshdLog], { stdio: "ignore" });
	let sshdExited = false;
	sshd.once("exit", () => {
		sshdExited = true;
	});
	await waitFor(
		async () => {
			if (sshdExited) return true;
			return await new Promise((resolve) => {
				const client = new Socket();
				client.once("connect", () => {
					client.destroy();
					resolve(true);
				});
				client.once("error", () => resolve(false));
				client.connect(port, "127.0.0.1");
			});
		},
		4000,
		"loopback sshd",
	);
	if (sshdExited) {
		const log = await readFile(sshdLog, "utf8").catch(() => "");
		console.log(
			`SKIPPED real SSH acceptance: unprivileged loopback sshd did not start (${log.trim().split("\n").at(-1) ?? "no log"})`,
		);
		process.exit(0);
	}
	const scanned = spawnSync(keyscanBin, ["-p", String(port), "127.0.0.1"], { encoding: "utf8" });
	if (scanned.status !== 0 || !scanned.stdout.includes("ssh-ed25519"))
		throw new Error("ssh-keyscan of the loopback test sshd failed");
	await writeFile(knownHosts, scanned.stdout, { mode: 0o600 });
	await writeFile(
		join(home, ".ssh", "config"),
		`Host loopbox\n  HostName 127.0.0.1\n  Port ${port}\n  User ${user}\n  IdentityFile ${clientKey}\n  UserKnownHostsFile ${knownHosts}\n  StrictHostKeyChecking yes\n`,
		{ mode: 0o600 },
	);
	for (const key of Object.keys(process.env)) delete process.env[key];
	Object.assign(process.env, saved, {
		HOME: home,
		TMPDIR: join(home, "tmp"),
		XDG_RUNTIME_DIR: join(home, "run"),
		XDG_CONFIG_HOME: join(home, ".config"),
		XDG_STATE_HOME: join(home, ".local", "state"),
		HERDR_CONFIG_PATH: join(home, ".config", "herdr", "config.toml"),
		PI_HERDR_BIN: herdrBin,
		PI_HERDR_CONFIG_DIR: join(home, "plugin-config"),
		PI_HERDR_SESSION: "",
		PI_HERDR_MACHINE: "",
	});
	herdrServer = spawn(herdrBin, ["--session", sessionName, "server"], {
		env: process.env,
		stdio: "ignore",
	});
	await waitFor(
		() => {
			const status = spawnSync(herdrBin, ["--session", sessionName, "status", "--json"], {
				env: process.env,
				encoding: "utf8",
				timeout: 5000,
			});
			if (status.status !== 0) return false;
			try {
				return JSON.parse(status.stdout).server?.running === true;
			} catch {
				return false;
			}
		},
		8000,
		"isolated remote Herdr server",
	);
	await writeFile(
		join(home, ".local", "state", "herdr", "client", "endpoints.json"),
		JSON.stringify({
			version: 1,
			selected_profile: null,
			ssh: [{ id: profileId, label: "loopbox", target: "loopbox", session: sessionName, enabled: true }],
		}),
	);
	await writeRemoteMap([{ machine: "m-ssh", profile: profileId }]);

	const tools = herdrTools(
		"session:ssh-accept",
		async () => ({ machine: "m-ssh", folder: home }),
		undefined,
		async () => "remote",
	);
	const invoke = async (name, args = {}) => {
		const tool = tools.find((each) => each.name === name);
		if (!tool) throw new Error(`missing tool ${name}`);
		return (await tool.execute(args, { conversationId: 1 }, {})).structuredOutput;
	};

	const opened = await invoke(OPEN_TOOL, { name: "probe", cwd: home });
	assert.equal(opened.shell, "probe");
	assert.equal(opened.cwd, home);
	const listed = await invoke(LIST_TOOL);
	assert.equal(listed.shells[0]?.shell, "probe");

	const failed = await invoke(RUN_TOOL, {
		shell: "probe",
		command: "cd /tmp; export SSH_VAR=real; printf ssh-ok; printf ssh-err >&2; false",
	});
	assert.equal(failed.exitCode, 1);
	assert.match(String(failed.output), /ssh-ok/);
	assert.match(String(failed.output), /ssh-err/);
	const runDir = join(remoteRoot, String(failed.runId));
	assert.equal((await readFile(join(runDir, "meta"), "utf8")).includes(String(failed.runId)), true);
	assert.equal(existsSync(join(runDir, "claim")), true);
	assert.equal(existsSync(join(runDir, "output")), false, "successful collect cleans remote output");
	assert.equal(existsSync(join(runDir, "status")), false, "successful collect cleans remote status");
	const kept = await invoke(RUN_TOOL, { shell: "probe", command: 'printf \'%s:%s\' "$PWD" "$SSH_VAR"' });
	assert.equal(kept.exitCode, 0);
	assert.equal(kept.output, "/tmp:real");

	const counterFile = join(home, "counter");
	const started = await invoke(RUN_TOOL, {
		shell: "probe",
		command: `printf x >> ${counterFile}; sleep 1.4; printf ssh-late`,
		timeout: 1,
	});
	assert.equal(started.timedOut, true);
	assert.equal(await readFile(counterFile, "utf8"), "x");
	const pendingDir = join(remoteRoot, String(started.runId));
	assert.equal(existsSync(join(pendingDir, "output")), true, "a timed-out remote run keeps its output");
	await waitFor(
		() => existsSync(join(pendingDir, "status")),
		4000,
		"timed-out remote command to finish writing status",
	);
	assert.equal(existsSync(join(pendingDir, "status")), true, "a timed-out remote run keeps its status");
	const collected = await invoke(RUN_TOOL, { shell: "probe", collect: started.runId, timeout: 6 });
	assert.equal(collected.exitCode, 0);
	assert.equal(collected.output, "ssh-late");
	assert.equal(await readFile(counterFile, "utf8"), "x");
	assert.equal(existsSync(join(pendingDir, "output")), false, "collecting persists and cleans remote output");
	assert.equal(existsSync(join(pendingDir, "status")), false, "collecting persists and cleans remote status");
	assert.equal(existsSync(join(pendingDir, "claim")), true, "collecting keeps the idempotent claim");
	assert.equal(existsSync(join(pendingDir, "meta")), true, "collecting keeps the identity file");

	const sent = await invoke(SEND_TOOL, { shell: "probe", text: "printf screen-ssh", keys: ["enter"], waitMs: 600 });
	assert.match(String(sent.screen), /screen-ssh/);
	const captured = await invoke(CAPTURE_TOOL, { shell: "probe", source: "recent", lines: 80 });
	assert.match(String(captured.text), /screen-ssh/);
	await invoke(CLOSE_TOOL, { shell: "probe" });

	const sshdText = await readFile(sshdLog, "utf8");
	assert.match(sshdText, /Accepted publickey for /);
	assert.match(sshdText, /Connection from 127\.0\.0\.1 /);
	console.log(
		`real SSH loopback acceptance ok (temp HOME/keys, sshd 127.0.0.1:${port}, isolated Herdr session, mapped remote tools open/list/run/timeout-collect/send/capture/close)`,
	);
} finally {
	// Close only the OpenSSH multiplexer processes this test spawned (Herdr keeps ControlPersist=600).
	for (const pid of herdrMuxPids()) {
		if (existingMux.has(pid)) continue;
		try {
			process.kill(pid, "SIGTERM");
		} catch {
			/* already gone */
		}
	}
	if (herdrMuxPids().some((pid) => !existingMux.has(pid))) await delay(300);
	if (herdrServer && herdrServer.exitCode === null) {
		herdrServer.kill("SIGTERM");
		await Promise.race([once(herdrServer, "exit"), delay(2000)]).catch(() => {});
		if (herdrServer.exitCode === null) herdrServer.kill("SIGKILL");
	}
	if (sshd && sshd.exitCode === null) {
		sshd.kill("SIGTERM");
		await Promise.race([once(sshd, "exit"), delay(2000)]).catch(() => {});
		if (sshd.exitCode === null) sshd.kill("SIGKILL");
	}
	await rm(remoteRoot, { recursive: true, force: true }).catch(() => {});
	await rm(home, { recursive: true, force: true }).catch(() => {});
	for (const key of Object.keys(process.env)) delete process.env[key];
	Object.assign(process.env, saved);
}
