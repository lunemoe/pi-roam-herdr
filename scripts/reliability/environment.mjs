// Isolated live environment for reliability checks: real Pi Roam server process, real Herdr 0.9.5 server,
// real Bash and a scripted local model endpoint. Every path, port, socket and session name is private to one run;
// the user's Herdr or Pi sessions are never addressed.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createHost, webSocketLink } from "@earendil-works/chord";
import {
	BACKGROUND_CONTEXT,
	LINK_PROTOCOL,
	PI_WORKSPACE,
	sessionOf,
	TOKEN_PROTOCOL,
	uuidv7,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { STATE_PATH } from "../../paths.ts";
import { parseToolOutput } from "./model.mjs";

const SOURCE = fileURLToPath(new URL("../../", import.meta.url));
const ROOT_CONVERSATION = conversationKey(ROOT_CONVERSATION_ID);

function which(name) {
	try {
		return execFileSync("which", [name], { encoding: "utf8" }).trim();
	} catch {
		throw new Error(`reliability: required executable not found on PATH: ${name}`);
	}
}

export function waitFor(predicate, { timeout = 30000, interval = 100, label = "condition" } = {}) {
	const deadline = Date.now() + timeout;
	return (async () => {
		for (;;) {
			const value = await predicate();
			if (value) return value;
			if (Date.now() >= deadline) throw new Error(`reliability: timed out waiting for ${label}`);
			await delay(interval);
		}
	})();
}

function processTree() {
	const children = new Map();
	const out = spawnSync("ps", ["-eo", "pid=,ppid="], { encoding: "utf8" }).stdout ?? "";
	for (const line of out.split("\n")) {
		const [pidText, ppidText] = line.trim().split(/\s+/);
		const pid = Number(pidText);
		const ppid = Number(ppidText);
		if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
		const list = children.get(ppid) ?? [];
		list.push(pid);
		children.set(ppid, list);
	}
	return children;
}

export function descendants(pid) {
	const tree = processTree();
	const found = [];
	const queue = [...(tree.get(pid) ?? [])];
	while (queue.length > 0) {
		const next = queue.shift();
		if (!next || found.includes(next)) continue;
		found.push(next);
		queue.push(...(tree.get(next) ?? []));
	}
	return found;
}

function alive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function cmdline(pid) {
	try {
		return readFileSync(`/proc/${pid}/cmdline`).toString("utf8").replaceAll("\0", " ").trim();
	} catch {
		return "";
	}
}

export class IsolatedEnvironment {
	constructor({ name, modelUrl, label = "rel" }) {
		this.name = name;
		this.modelUrl = modelUrl;
		this.label = label;
		this.herdrBin = which("herdr");
		this.piRoamBin = which("pi-roam");
		this.piName = "accept";
		this.markerCount = 0;
		this.clients = [];
		this.errors = [];
		this.herdrProc = undefined;
		this.piProc = undefined;
		this.piLogs = { stdout: "", stderr: "" };
		this.herdrLogs = { stdout: "", stderr: "" };
		this.info = undefined;
		this.token = undefined;
		this.client = undefined;
		this.port = 0;
	}

	get origin() {
		return `http://127.0.0.1:${this.port}`;
	}

	async start() {
		this.root = await mkdtemp(join(tmpdir(), "phr-"));
		this.dirs = {};
		for (const name of ["home", "config", "data", "state", "cache", "tmp", "runtime"]) {
			this.dirs[name] = join(this.root, name);
			await mkdir(this.dirs[name], { recursive: true });
		}
		this.herdrSession = `${this.label}-${this.root.split("-").at(-1).toLowerCase()}`;
		this.env = {
			HOME: this.dirs.home,
			TMPDIR: this.dirs.tmp,
			XDG_CONFIG_HOME: this.dirs.config,
			XDG_DATA_HOME: this.dirs.data,
			XDG_STATE_HOME: this.dirs.state,
			XDG_CACHE_HOME: this.dirs.cache,
			XDG_RUNTIME_DIR: this.dirs.runtime,
			PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
			TERM: "xterm-256color",
			LANG: "C.UTF-8",
			SHELL: "/bin/bash",
			USER: process.env.USER ?? "tester",
			PI_HERDR_SESSION: this.herdrSession,
			PI_HERDR_BIN: this.herdrBin,
		};
		this.cfgDir = join(this.dirs.config, "pi", "server", this.piName);
		const pluginDir = join(this.cfgDir, "plugins", "pi-roam-herdr");
		await mkdir(join(this.cfgDir, "plugins"), { recursive: true });
		await cp(SOURCE, pluginDir, {
			recursive: true,
			filter: (path) => {
				const base = basename(path);
				return (
					!["node_modules", ".git"].includes(base) && !/^core(?:\.\d+)?$/.test(base) && !base.startsWith(".probe")
				);
			},
		});
		await symlink(join(SOURCE, "node_modules"), join(this.cfgDir, "node_modules"), "dir");
		await writeFile(
			join(this.cfgDir, "models.json"),
			JSON.stringify({
				providers: {
					fixture: {
						baseUrl: this.modelUrl,
						api: "openai-completions",
						apiKey: "fixture",
						models: [{ id: "scripted" }],
					},
				},
			}),
		);
		await this.startHerdr();
		await this.startPi();
	}

	herdr(args, { timeout = 10000 } = {}) {
		const run = spawnSync(this.herdrBin, ["--session", this.herdrSession, ...args], {
			env: this.env,
			encoding: "utf8",
			timeout,
			maxBuffer: 16 * 1024 * 1024,
		});
		if (run.error) throw run.error;
		const out = run.stdout.trim();
		const err = run.stderr.trim();
		if (run.status !== 0) {
			let parsed;
			try {
				parsed = JSON.parse(out || err);
			} catch {}
			const code = parsed?.error?.code;
			const message = parsed?.error?.message ?? (err || out || `exit ${run.status}`);
			const error = new Error(`herdr ${args.join(" ")} failed: ${message}`);
			if (code) error.code = code;
			throw error;
		}
		if (out === "") return "";
		let parsed;
		try {
			parsed = JSON.parse(out);
		} catch {
			return out;
		}
		if (parsed && typeof parsed === "object" && parsed.error) {
			const error = new Error(`herdr ${args.join(" ")} failed: ${parsed.error.message ?? parsed.error.code}`);
			if (typeof parsed.error.code === "string") error.code = parsed.error.code;
			throw error;
		}
		if (parsed && typeof parsed === "object" && "result" in parsed) return parsed.result;
		return parsed;
	}

	snapshot() {
		return this.herdr(["api", "snapshot"]).snapshot;
	}

	async startHerdr() {
		this.herdrLogs = { stdout: "", stderr: "" };
		this.herdrProc = spawn(this.herdrBin, ["--session", this.herdrSession, "server"], {
			cwd: this.dirs.home,
			env: this.env,
			stdio: ["ignore", "pipe", "pipe"],
			detached: true,
		});
		this.herdrProc.stdout.on("data", (chunk) => {
			this.herdrLogs.stdout = (this.herdrLogs.stdout + chunk).slice(-8192);
		});
		this.herdrProc.stderr.on("data", (chunk) => {
			this.herdrLogs.stderr = (this.herdrLogs.stderr + chunk).slice(-8192);
		});
		await waitFor(
			() => {
				if (this.herdrProc.exitCode !== null)
					throw new Error(`herdr server exited early: ${this.herdrLogs.stderr}`);
				try {
					const status = this.herdr(["status", "--json"], { timeout: 3000 });
					return status?.server?.running === true;
				} catch {
					return false;
				}
			},
			{ timeout: 15000, interval: 120, label: "Herdr server ready" },
		);
		await delay(150);
	}

	async stopHerdr(signal = "SIGTERM", { cleanupOrphans = true } = {}) {
		const proc = this.herdrProc;
		if (!proc) return;
		this.herdrProc = undefined;
		const tracked = descendants(proc.pid);
		if (proc.exitCode === null && proc.signalCode === null) {
			const exited = new Promise((resolve) => proc.once("exit", resolve));
			try {
				process.kill(proc.pid, signal);
			} catch {}
			await Promise.race([exited, delay(4000)]);
			if (proc.exitCode === null && proc.signalCode === null) {
				try {
					process.kill(-proc.pid, "SIGKILL");
				} catch {}
				await Promise.race([exited, delay(2000)]);
			}
		}
		const remaining = tracked.filter(alive);
		if (cleanupOrphans) {
			if (remaining.length > 0) {
				for (const pid of remaining) {
					try {
						process.kill(pid, "SIGKILL");
					} catch {}
				}
				await delay(150);
			}
			return [];
		}
		return remaining;
	}

	async startPi() {
		const port = this.port === 0 ? 0 : this.port;
		this.piLogs = { stdout: "", stderr: "" };
		const proc = spawn(this.piRoamBin, ["--pi", this.piName, "--port", String(port), "server"], {
			cwd: this.root,
			env: this.env,
			stdio: ["ignore", "pipe", "pipe"],
			detached: true,
		});
		this.piProc = proc;
		proc.stderr.on("data", (chunk) => {
			this.piLogs.stderr = (this.piLogs.stderr + chunk).slice(-16384);
		});
		const ownerLink = await new Promise((resolve, reject) => {
			let buffer = "";
			const timer = setTimeout(() => {
				reject(
					new Error(
						`Pi server did not become ready. stdout: ${buffer.slice(-2000)} stderr: ${this.piLogs.stderr}`,
					),
				);
			}, 60000);
			proc.stdout.on("data", (chunk) => {
				const text = String(chunk);
				buffer += text;
				this.piLogs.stdout = (this.piLogs.stdout + text).slice(-8192);
				const match = /Open (http:\/\/127\.0\.0\.1:(\d+)\/_pi-roam\/sign-in\/owner\/#(\S+))/.exec(buffer);
				if (match) {
					clearTimeout(timer);
					resolve({ port: Number(match[2]), token: match[3] });
				}
			});
			proc.once("exit", (code) => {
				clearTimeout(timer);
				reject(new Error(`Pi server exited during start (${code}): ${this.piLogs.stderr}`));
			});
		});
		this.port = ownerLink.port;
		this.token = await this.#redeemOwnerLink(ownerLink.token);
		this.client = await this.#connectClient();
		await waitFor(
			async () => {
				try {
					const response = await this.route("GET", STATE_PATH);
					return response.status === 200 && typeof response.json?.ok === "boolean";
				} catch {
					return false;
				}
			},
			{ timeout: 30000, interval: 200, label: "Herdr plugin routes ready" },
		);
		return { port: this.port };
	}

	async #redeemOwnerLink(token) {
		const res = await fetch(`${this.origin}/_pi-roam/sign-in/owner/`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ token }),
		});
		const body = await res.json().catch(() => null);
		if (res.status !== 200 || typeof body?.token !== "string") {
			throw new Error(`owner sign-in failed: HTTP ${res.status} ${JSON.stringify(body)}`);
		}
		return body.token;
	}

	async #connectClient() {
		const socket = new WebSocket(`ws://127.0.0.1:${this.port}/chord`, [
			LINK_PROTOCOL,
			`${TOKEN_PROTOCOL}${this.token}`,
		]);
		const client = createHost({
			onError: (error) => {
				this.errors.push(error);
			},
		});
		client.connect(webSocketLink(socket), { principal: { kind: "server" } }, BACKGROUND_CONTEXT);
		await client.load([], BACKGROUND_CONTEXT);
		this.clients.push(client);
		return client;
	}

	async stopPi({ crash = false, keepClients = false } = {}) {
		const proc = this.piProc;
		if (!proc) return;
		const tracked = [proc.pid, ...descendants(proc.pid)];
		if (!keepClients) {
			for (const client of this.clients.splice(0)) {
				await client.close(BACKGROUND_CONTEXT).catch(() => {});
			}
			this.client = undefined;
		}
		if (proc.exitCode === null && proc.signalCode === null) {
			const exited = new Promise((resolve) => proc.once("exit", resolve));
			try {
				if (crash) process.kill(-proc.pid, "SIGKILL");
				else process.kill(proc.pid, "SIGTERM");
			} catch {}
			await Promise.race([exited, delay(crash ? 3000 : 10000)]);
			if (proc.exitCode === null && proc.signalCode === null) {
				try {
					process.kill(-proc.pid, "SIGKILL");
				} catch {}
				await Promise.race([exited, delay(2000)]);
			}
		}
		// A server stop must leave no old worker behind; clean up anything the process group did not take.
		await delay(150);
		for (const pid of tracked) {
			if (pid === proc.pid || !alive(pid)) continue;
			try {
				if (crash) process.kill(pid, "SIGKILL");
				else process.kill(pid, "SIGTERM");
			} catch {}
		}
		await waitFor(() => tracked.every((pid) => pid === proc.pid || !alive(pid)), {
			timeout: 2000,
			interval: 50,
			label: "old Pi server descendants to exit",
		}).catch(async () => {
			for (const pid of tracked) {
				if (pid !== proc.pid && alive(pid)) {
					try {
						process.kill(pid, "SIGKILL");
					} catch {}
				}
			}
			await delay(100);
		});
		this.piProc = undefined;
	}

	async restartPi({ crash = false } = {}) {
		await this.stopPi({ crash });
		await this.startPi();
	}

	async route(method, path, body, { headers: extra = {} } = {}) {
		const headers = { ...extra };
		if (this.token) headers.authorization = `Bearer ${this.token}`;
		if (body !== undefined) headers["content-type"] = "application/json";
		const response = await fetch(`${this.origin}${path}`, {
			method,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const text = await response.text();
		let json;
		try {
			json = JSON.parse(text);
		} catch {}
		return { status: response.status, json, text };
	}

	state() {
		return this.route("GET", STATE_PATH).then((response) => response.json);
	}

	async serverInfo() {
		if (this.info) return this.info;
		const client = this.client;
		if (!client) throw new Error("reliability: no Pi client");
		const piWorkspace = await waitFor(
			async () => {
				const value = await client.root(async (ctx) => {
					const ref = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
					for (let i = 0; i < 100; i += 1) {
						if (typeof ref.info.value?.workspace === "string") return ref.info.value.workspace;
						await delay(100);
					}
					return undefined;
				}, BACKGROUND_CONTEXT);
				return value;
			},
			{ timeout: 20000, interval: 150, label: "Pi workspace" },
		);
		const provider = await waitFor(
			async () => {
				const id = await client.root(async (ctx) => {
					const ref = await ctx.get(SessionModels, { workspace: piWorkspace, agents: "new" });
					for (let i = 0; i < 100; i += 1) {
						const list = [...(ref.providers.value ?? [])];
						if (list.length > 0) return list[0];
						await delay(100);
					}
					return undefined;
				}, BACKGROUND_CONTEXT);
				return id;
			},
			{ timeout: 20000, interval: 200, label: "fixture model provider" },
		);
		this.info = { piWorkspace, provider };
		return this.info;
	}

	async createSession(name) {
		const { provider } = await this.serverInfo();
		return this.client.root(async (ctx) => {
			const ref = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
			const { workspace } = await ref.makeWorkspace(
				{
					kind: SessionWorkspace.name,
					name,
					input: { model: { provider, model: "scripted", thinking: "off" } },
				},
				ctx,
			);
			return sessionOf(workspace);
		}, BACKGROUND_CONTEXT);
	}

	marker(prefix = "s") {
		this.markerCount += 1;
		return `${prefix}_${this.markerCount}_${Math.random().toString(36).slice(2, 7)}`;
	}

	async submit(session, marker) {
		await this.client.root(async (ctx) => {
			const conv = await ctx.get(AgentConversation, { session, conversation: ROOT_CONVERSATION });
			await conv.submit({ parts: [`PROBE:${marker}`], whenBusy: "followUp", requestId: uuidv7() }, ctx);
		}, BACKGROUND_CONTEXT);
	}

	async entries(session, limit = 20) {
		return this.client.root(async (ctx) => {
			const conv = await ctx.get(AgentConversation, { session, conversation: ROOT_CONVERSATION });
			return conv.entries({ order: "descending", limit }, ctx);
		}, BACKGROUND_CONTEXT);
	}

	async waitDone(session, marker, timeout = 120000) {
		await waitFor(
			async () => {
				const page = await this.entries(session).catch(() => undefined);
				const text = page ? JSON.stringify(page.items) : "";
				return text.includes(`done:${marker}`);
			},
			{ timeout, interval: 150, label: `settled run ${marker}` },
		);
	}

	async beginScript(model, session, code, { prefix = "s", timeout = 120000 } = {}) {
		const marker = this.marker(prefix);
		model.plan(marker, [code]);
		await this.submit(session, marker);
		const raw = model.waitResult(marker, timeout);
		return {
			marker,
			raw: () => raw,
			value: async () => parseToolOutput(await raw),
			done: () => this.waitDone(session, marker, timeout),
		};
	}

	async runScript(model, session, code, options = {}) {
		const script = await this.beginScript(model, session, code, options);
		const value = await script.value();
		await script.done();
		return { marker: script.marker, value, raw: await script.raw() };
	}

	workerPids() {
		if (!this.piProc) return [];
		return descendants(this.piProc.pid).filter((pid) => /worker\.js|worker\.mjs/.test(cmdline(pid)));
	}

	processDetails(pids) {
		return pids.map((pid) => ({ pid, cmd: cmdline(pid).slice(0, 200), alive: alive(pid) }));
	}

	async processTable() {
		const table = [];
		if (this.piProc) {
			for (const pid of [this.piProc.pid, ...descendants(this.piProc.pid)]) {
				const stat = spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
				table.push({
					pid,
					role: /worker\.js|worker\.mjs/.test(cmdline(pid))
						? "worker"
						: pid === this.piProc.pid
							? "server"
							: "child",
					rssKb: Number(stat) || 0,
				});
			}
		}
		if (this.herdrProc) {
			for (const pid of [this.herdrProc.pid, ...descendants(this.herdrProc.pid)]) {
				const stat = spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
				table.push({ pid, role: pid === this.herdrProc.pid ? "herdr" : "herdr-child", rssKb: Number(stat) || 0 });
			}
		}
		return table;
	}

	async pluginStateFiles() {
		const dirs = (await readdir(this.dirs.tmp).catch(() => [])).filter((entry) => entry.startsWith("pi-herdr-"));
		const files = [];
		for (const dir of dirs) {
			const full = join(this.dirs.tmp, dir);
			const walk = async (folder, prefix) => {
				for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
					const path = join(folder, entry.name);
					if (entry.isDirectory()) await walk(path, `${prefix}${entry.name}/`);
					else files.push(`${prefix}${entry.name}`);
				}
			};
			await walk(full, `${dir}/`);
		}
		return files;
	}

	async cleanup() {
		await this.stopPi({ crash: true }).catch(() => {});
		for (const client of this.clients.splice(0)) await client.close(BACKGROUND_CONTEXT).catch(() => {});
		await this.stopHerdr("SIGTERM").catch(() => {});
		if (this.root) await rm(this.root, { recursive: true, force: true }).catch(() => {});
	}
}

export { ROOT_CONVERSATION };
export { ROOT_CONVERSATION_ID };
