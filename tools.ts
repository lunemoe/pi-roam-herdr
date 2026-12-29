// The agents' Herdr tools, behind code mode in the namespace `zero__herdr__tools`.
//
// Two halves. The session's own persistent shells: Herdr panes this plugin opens and tags with the session's id and
// the shell's name (`open`, `run`, `send`, `read`, `capture`, `list`, `close`). And the Herdr session as it is: every
// workspace, pane and agent in it (`tree`, `peek`, `prompt`, `wait`, `focus`).
//
// A shell is addressed by its name, never by a Herdr pane id the model made up: every call lists the Herdr panes and
// takes the one whose tokens carry this session's id and that name. A pane moved in Herdr gets a new id; the name
// still finds it. `run` sources a private file and reads the resulting output and exit status.

import { statSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import {
	agentTool,
	arr,
	bool,
	type Context,
	described,
	int,
	type JsonObject,
	obj,
	oneOf,
	opt,
	str,
	unsafe,
} from "@earendil-works/pi-roam/v1";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import type { ConversationId, ToolOutcome } from "@earendil-works/pi-roam/v1/worker";
import type { CodeModeTool, HarnessTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { herdrDetails, usedHerdr } from "./call-line.ts";
import { HerdrToolsKind } from "./contract.ts";
import {
	errorText,
	type HerdrPane,
	herdr,
	herdrSnapshot,
	METADATA_SOURCE,
	shellNameOf,
	shellsOf,
	TOKEN_SESSION,
	TOKEN_SHELL,
} from "./herdr-cli.ts";
import { sendPaneInput, serialByKey, validAgent, WORKSPACE_ID } from "./pane-input.ts";
import { runCommand, shellDirectory } from "./runner.ts";
import {
	checkedShellName,
	deltaSince,
	isShellName,
	nextShellName,
	shellRow,
	stripAnsi,
	treeRows,
	treeText,
} from "./shell.ts";

/** Where a conversation works now (OpenHarness.location); none when it works nowhere. */
export type LocationOf = (conversation: ConversationId, context: Context) => Promise<Location | undefined>;

const TOOL = (short: string) => agentTool(HerdrToolsKind.name, short);

const ANSWER_SCHEMA = unsafe<JsonObject>();

/** One tool's answer: the value scripts get, its text for the model, and the card's details when it has them. */
function answer(value: JsonObject, text: string, details?: JsonObject) {
	return {
		output: [{ type: "text" as const, text }],
		structuredOutput: value,
		...(details === undefined ? {} : { details }),
	};
}

/**
 * A call's subject, for a script's list of its calls: the shell it used, from its outcome (none for a call that
 * failed or was stopped), so the card links to it after the script settled.
 */
function herdrSubject(_args: object, outcome: ToolOutcome | undefined): JsonObject {
	return usedHerdr(outcome?.details) ?? {};
}

/** The error a tool's call throws, its message prefixed with the plugin's name once. */
function fail(message: string): never {
	throw new Error(message.startsWith("herdr:") ? message : `herdr: ${message}`);
}

const openSerial = serialByKey();
const readSerial = serialByKey();
function isDirectory(path: string) {
	return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}
/** `cwd` as a folder on this device: relative to where the conversation works, or full; never from `~`. */
function resolveCwd(location: Location | undefined, cwd: string | undefined): string {
	if (cwd !== undefined && cwd !== "") {
		if (cwd.startsWith("~")) fail("`cwd` from a home folder (~) is not known here: give it relative or full");
		if (isAbsolute(cwd)) {
			if (!isDirectory(cwd)) fail(`the folder ${cwd} does not exist on this device`);
			return cwd;
		}
		if (location === undefined)
			fail("this conversation works in no folder, so a relative `cwd` has nothing to be relative to");
		const full = resolve(location.folder, cwd);
		if (!isDirectory(full)) fail(`the folder ${full} does not exist on this device`);
		return full;
	}
	if (location !== undefined && isDirectory(location.folder)) return location.folder;
	return homedir();
}

/** The live pane of this session's shell `name`, or an error naming the shells there are. */
async function resolveShell(session: string, name: string): Promise<{ readonly pane: HerdrPane }> {
	checkedShellName(name);
	const snapshot = await herdrSnapshot();
	const shells = shellsOf(snapshot, session);
	const matches = shells.filter((p) => p.tokens?.[TOKEN_SHELL] === name);
	if (matches.length > 1) fail(`ambiguous shell name "${name}" in Herdr`);
	const pane = matches[0];
	if (pane === undefined) {
		const have = shells.map((p) => shellNameOf(p)).filter((n): n is string => n !== undefined);
		fail(
			`this session has no live shell "${name}"; ` +
				(have.length === 0 ? "it has no shells yet: open one with open." : `its shells are: ${have.join(", ")}.`),
		);
	}
	return { pane };
}

/** What runs in front of a pane's shell now: whether the shell itself is idle, and the names in front of it. */
async function foregroundOf(paneId: string): Promise<{ readonly busy: boolean; readonly names: string[] }> {
	try {
		const result = (await herdr(["pane", "process-info", "--pane", paneId], { timeoutMs: 5000 })) as {
			process_info?: {
				shell_pid?: number;
				foreground_processes?: { pid?: number; name?: string; cmdline?: string }[];
			};
		};
		const info = result?.process_info;
		if (!info?.shell_pid) fail("could not verify the foreground shell");
		const processes = info.foreground_processes ?? [];
		const shell = processes.find((p) => p.pid !== undefined && p.pid === info.shell_pid);
		return {
			busy: shell === undefined || processes.length !== 1,
			names: processes.map((p) => p.name ?? p.cmdline ?? "?"),
		};
	} catch (err) {
		fail(`cannot confirm the foreground shell: ${errorText(err)}`);
	}
}

/** The twelve tools for session `session`'s agents; `locationOf` places a new shell. */
export function herdrTools(session: string, locationOf: LocationOf): readonly CodeModeTool[] {
	return [
		openTool(session, locationOf),
		runTool(session),
		sendTool(session),
		readTool(session),
		captureTool(session),
		listTool(session),
		closeTool(session),
		treeTool(),
		peekTool(),
		promptTool(),
		waitTool(),
		focusTool(),
	] as unknown as readonly CodeModeTool[];
}

/** `open`: a new persistent shell in a Herdr workspace of its own, tagged with this session's id. */
function openTool(session: string, locationOf: LocationOf): HarnessTool {
	return defineTool({
		name: TOOL("open"),
		subject: herdrSubject,
		description:
			"Open a new persistent shell: a Herdr workspace and pane of its own, tagged with this session's id and the " +
			"shell's name. It keeps running across turns, page reloads, Pi Roam server restarts and plugin applies, and " +
			"a person can see and type into it in Herdr. It does not survive a Herdr server restart (its folder comes " +
			"back as a fresh shell). Address it by its name in run, send, read, capture and close. Remote opens need an absolute cwd. Answers " +
			"{ shell, pane, workspace, tab, cwd }.",
		parameters: obj({
			name: opt(
				described(
					str({ min: 1, max: 32 }),
					"A short name for the shell (lowercase letters, digits, _ and -; shell-1, shell-2, ... by default).",
				),
			),
			cwd: opt(
				described(
					str({ min: 1, max: 4096 }),
					"The folder to start in: relative to your working directory, or full; never from ~.",
				),
			),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		execute: async ({ name, cwd }, api, context) =>
			openSerial(session, async () => {
				const snapshot = await herdrSnapshot();
				const taken = shellsOf(snapshot, session)
					.map(shellNameOf)
					.filter((n): n is string => n !== undefined);
				const shell = name === undefined ? nextShellName(taken) : name;
				if (!isShellName(shell))
					fail(
						`"${shell}" is not a shell name: lowercase letters, digits, _ and -, starting with a letter, at most 32 characters`,
					);
				if (taken.includes(shell))
					fail(`this session already has a live shell named "${shell}"; use it, close it, or pick another name`);
				const remote = process.env.PI_HERDR_MACHINE?.trim();
				if (remote && (!cwd || !isAbsolute(cwd)))
					fail("A remote Herdr shell needs an absolute cwd on that machine");
				const folder = remote && cwd ? cwd : resolveCwd(await locationOf(api.conversationId, context), cwd);
				const label = `π ${shell} · ${session.slice(0, 6)}`;
				const created = (await herdr(["workspace", "create", "--cwd", folder, "--label", label, "--no-focus"])) as {
					workspace?: { workspace_id?: string };
					tab?: { tab_id?: string };
					root_pane?: { pane_id?: string; terminal_id?: string };
				};
				const paneId = created?.root_pane?.pane_id;
				const workspace = created?.workspace?.workspace_id;
				const tab = created?.tab?.tab_id;
				if (paneId === undefined || workspace === undefined)
					fail("Herdr created no workspace and pane for the shell");
				try {
					await herdr([
						"pane",
						"report-metadata",
						paneId,
						"--source",
						METADATA_SOURCE,
						"--title",
						`pi-roam shell ${shell}`,
						"--token",
						`${TOKEN_SESSION}=${session}`,
						"--token",
						`${TOKEN_SHELL}=${shell}`,
					]);
				} catch (error) {
					// Never leave an untagged pane behind: without the tokens no call of this session can find it.
					await herdr(["pane", "close", paneId]).catch(() => undefined);
					fail(`could not tag the new pane: ${errorText(error)}`);
				}
				const value = { shell, pane: paneId, workspace, tab: tab ?? "", cwd: folder };
				return answer(
					value,
					`Opened shell "${shell}" in Herdr pane ${paneId} (workspace ${workspace}) at ${folder}.`,
					herdrDetails({ pane_id: paneId, terminal_id: created?.root_pane?.terminal_id }, shell),
				);
			}),
	});
}

/** `run`: a command line in a shell, its output and exit code; the shell's own state (folder, variables) is kept. */
function runTool(session: string): HarnessTool {
	return defineTool({
		name: TOOL("run"),
		subject: herdrSubject,
		description:
			"Run a command line in one of this session's persistent shells (bash, zsh or sh syntax) and answer " +
			"{ shell, exitCode, timedOut, interrupted, output, skipped }. The command runs in the shell itself, so cd, export and " +
			"variables persist for later calls, and its stdout and stderr are captured to a file, not the screen: the " +
			"answer is the real output (ANSI stripped, at most its last 64K characters; skipped counts those left " +
			"out). exitCode is the command's own ($?), null on timeout or interruption. Local shells only. For REPLs, editors, ssh or anything that needs " +
			"the terminal, use send instead. Refused while another program is in front of the shell.",
		parameters: obj({
			shell: described(str({ min: 1, max: 32 }), "The shell's name (from open or list)."),
			command: opt(
				described(
					str({ min: 1, max: 32 * 1024 }),
					"A Bash, zsh or sh script. Omit after timeout to collect the pending result without running it again.",
				),
			),
			timeout: opt(
				described(int({ min: 1, max: 600 }), "Seconds to wait for it to finish (default 60; at most 600)."),
			),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		execute: async ({ shell, command, timeout }) => {
			const { pane } = await resolveShell(session, shell);
			if (process.env.PI_HERDR_MACHINE?.trim())
				fail("run requires local shared files. Use send and capture on a remote machine.");
			if (command !== undefined) {
				const fg = await foregroundOf(pane.pane_id);
				if (fg.busy)
					fail(
						`shell "${shell}" is busy running ${fg.names.join(", ") || "another program"}; wait for it, or use send to type into it`,
					);
			}
			const result = await runCommand(await shellDirectory(pane), command, (timeout ?? 60) * 1000, (line) =>
				sendPaneInput({ pane: pane.pane_id, text: line, keys: ["enter"] }),
			);
			const head = result.timedOut
				? "Timed out. Omit command to collect the result"
				: result.interrupted
					? "Interrupted without an exit code"
					: `Exit code ${result.exitCode}`;
			return answer(
				{ shell, ...result },
				`${head} in shell "${shell}".\n${result.output}`,
				herdrDetails(pane, shell),
			);
		},
	});
}

/** `send`: literal text or keys typed into a shell, then its screen; for REPLs, editors and full-screen programs. */
function sendTool(session: string): HarnessTool {
	return defineTool({
		name: TOOL("send"),
		subject: herdrSubject,
		description:
			"Type into a persistent shell: `text` is sent literally, `keys` are Herdr key names (enter, esc, tab, " +
			"ctrl+c, up, down, ...). Then waits waitMs and answers { shell, screen } with the shell's recent screen text. " +
			"For running a command line and getting its output and exit code, use run.",
		parameters: obj({
			shell: described(str({ min: 1, max: 32 }), "The shell's name (from open or list)."),
			text: opt(described(str({ min: 1, max: 64 * 1024 }), "Literal text to type into the shell.")),
			keys: opt(
				described(
					arr(str({ min: 1, max: 64 }), { min: 1, max: 32 }),
					'Key names to press, one by one (for example ["enter"] or ["ctrl+c"]).',
				),
			),
			waitMs: opt(
				described(int({ min: 0, max: 10_000 }), "Milliseconds to wait before reading the screen (default 300)."),
			),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		execute: async ({ shell, text, keys, waitMs }) => {
			if ((text === undefined || text === "") && (keys === undefined || keys.length === 0))
				fail("give `text` or `keys` to send");
			const { pane } = await resolveShell(session, shell);
			await sendPaneInput({ pane: pane.pane_id, text, keys });
			await new Promise((done) => setTimeout(done, waitMs ?? 300));
			const screen = stripAnsi(
				(await herdr(["pane", "read", pane.pane_id, "--source", "recent-unwrapped", "--lines", "60"])) as string,
			);
			return answer({ shell, screen }, screen, herdrDetails(pane, shell));
		},
	});
}

/** `read`: what a shell printed since this session's agents last read it (a cursor kept per pane). */
function readTool(session: string): HarnessTool {
	return defineTool({
		name: TOOL("read"),
		subject: herdrSubject,
		description:
			"Read what a shell printed since this session's agents last read it (any of them: subagents share the " +
			"cursor). Answers { shell, output, new } where new is false when nothing was printed. For a full-screen " +
			"program use capture instead. For a command you started, run already gives its output.",
		parameters: obj({
			shell: described(str({ min: 1, max: 32 }), "The shell's name (from open or list)."),
			lines: opt(
				described(int({ min: 10, max: 4000 }), "How many recent lines of the terminal to consider (default 200)."),
			),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		execute: async ({ shell, lines }) =>
			readSerial(`${session}/${shell}`, async () => {
				const { pane } = await resolveShell(session, shell);
				const now = stripAnsi(
					(await herdr([
						"pane",
						"read",
						pane.pane_id,
						"--source",
						"recent-unwrapped",
						"--lines",
						String(lines ?? 200),
					])) as string,
				);
				const file = join(await shellDirectory(pane), "cursor");
				let prev = "";
				try {
					prev = await readFile(file, "utf8");
				} catch {
					prev = "";
				}
				const delta = deltaSince(prev, now);
				try {
					await writeFile(file, now, "utf8");
				} catch {
					// A cursor that cannot be kept only means the next read answers more; never fail the read for it.
				}
				const value = { shell, output: delta, new: delta !== "" };
				return answer(value, delta === "" ? "(no new output)" : delta, herdrDetails(pane, shell));
			}),
	});
}

/** `capture`: a shell's screen text, visible or with scrollback lines. */
function captureTool(session: string): HarnessTool {
	return defineTool({
		name: TOOL("capture"),
		subject: herdrSubject,
		description:
			"Capture a shell's screen as plain text: { shell, source, text }. source is visible (the screen as it " +
			"shows now) or recent (the last `lines` lines, scrollback included).",
		parameters: obj({
			shell: described(str({ min: 1, max: 32 }), "The shell's name (from open or list)."),
			source: opt(
				described(
					oneOf("visible", "recent"),
					"visible (default for a full-screen program) or recent (default: recent).",
				),
			),
			lines: opt(described(int({ min: 10, max: 4000 }), "Lines of scrollback for source recent (default 80).")),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		replay: "safe",
		execute: async ({ shell, source, lines }) => {
			const { pane } = await resolveShell(session, shell);
			const from = source ?? "recent";
			const args = ["pane", "read", pane.pane_id, "--source", from];
			if (from !== "visible") args.push("--lines", String(lines ?? 80));
			const text = stripAnsi((await herdr(args)) as string);
			return answer({ shell, source: from, text }, text, herdrDetails(pane, shell));
		},
	});
}

/** `list`: this session's persistent shells. */
function listTool(session: string): HarnessTool {
	return defineTool({
		name: TOOL("list"),
		description:
			"List this session's persistent shells (the Herdr panes it opened): { shells } with each shell's name, " +
			"pane, workspace, tab, folder, title and whether it is focused.",
		parameters: obj({}),
		structuredOutputSchema: ANSWER_SCHEMA,
		replay: "safe",
		execute: async () => {
			const snapshot = await herdrSnapshot();
			const shells = shellsOf(snapshot, session).map(shellRow);
			const text =
				shells.length === 0
					? "This session has no persistent shells; open one with open."
					: shells
							.map(
								(s) =>
									`${s.shell}  pane=${s.pane}  cwd=${s.cwd}  title=${JSON.stringify(s.title)}${s.focused ? " (focused)" : ""}`,
							)
							.join("\n");
			return answer({ shells }, text);
		},
	});
}

/** `close`: closes a shell's pane, killing what runs in it. */
function closeTool(session: string): HarnessTool {
	return defineTool({
		name: TOOL("close"),
		description:
			"Close one of this session's persistent shells: closes its Herdr pane and kills what runs in it. Answers { closed, pane }.",
		parameters: obj({
			shell: described(str({ min: 1, max: 32 }), "The shell's name (from open or list)."),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		execute: async ({ shell }) => {
			const { pane } = await resolveShell(session, shell);
			await herdr(["pane", "close", pane.pane_id]);
			await rm(await shellDirectory(pane), { recursive: true, force: true });
			return answer({ closed: shell, pane: pane.pane_id }, `Closed shell "${shell}" (Herdr pane ${pane.pane_id}).`);
		},
	});
}

/** `tree`: every Herdr workspace, tab, pane and agent. */
function treeTool(): HarnessTool {
	return defineTool({
		name: TOOL("tree"),
		description:
			"List the whole Herdr session as it is now: every workspace, tab, pane and recognized agent, with folders, " +
			"titles, agent kinds and states (idle, working, blocked, done, unknown), and which pane is focused. " +
			"Answers { version, focused, workspaces, tabs, panes, agents }. Panes tagged piSession/piShell are this " +
			"plugin's persistent shells.",
		parameters: obj({}),
		structuredOutputSchema: ANSWER_SCHEMA,
		replay: "safe",
		execute: async () => {
			const snapshot = await herdrSnapshot();
			return answer(treeRows(snapshot), treeText(snapshot));
		},
	});
}

/** `peek`: read another pane's or agent's screen text (read-only). */
function peekTool(): HarnessTool {
	return defineTool({
		name: TOOL("peek"),
		description:
			"Read what another pane or agent shows in Herdr, read-only: { target, text }. `target` is an agent's name " +
			"or pane id (from tree) for an agent, or a pane id for any pane. Answers the last `lines` lines (default " +
			"80) of its screen.",
		parameters: obj({
			target: described(str({ min: 1, max: 128 }), "An agent name or pane id (from tree)."),
			lines: opt(described(int({ min: 1, max: 2000 }), "How many lines to read (default 80).")),
			source: opt(described(oneOf("visible", "recent"), "visible or recent (default recent).")),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		replay: "safe",
		execute: async ({ target, lines, source }) => {
			if (!validAgent(target)) fail("invalid agent name or pane id");
			const from = source ?? "recent";
			const paneLike = /^[A-Za-z0-9_-]+:p\d+$/.test(target);
			const text = stripAnsi(
				(await herdr([
					paneLike ? "pane" : "agent",
					"read",
					target,
					"--source",
					from,
					"--lines",
					String(lines ?? 80),
				])) as string,
			);
			return answer({ target, text }, text);
		},
	});
}

/** `prompt`: submit a prompt to an agent in a Herdr pane, optionally waiting for its state. */
function promptTool(): HarnessTool {
	return defineTool({
		name: TOOL("prompt"),
		description:
			"Send a prompt to a coding agent running in a Herdr pane (any kind: pi, claude, codex, ...). `target` is " +
			"its unique live name or its pane id (from tree). With wait: true it waits for the first matching state " +
			"after submission (idle, done or blocked by default; `until` names one), up to timeout seconds. Refused " +
			"with agent_blocked while the agent is already blocked: read its screen with peek first. Waiting does not " +
			"prove background work finished. Answers { target, result }.",
		parameters: obj({
			target: described(str({ min: 1, max: 128 }), "The agent's live name or pane id (from tree)."),
			text: described(str({ min: 1, max: 64 * 1024 }), "The prompt to submit."),
			wait: opt(described(bool(), "Wait for the agent to reach a state after submission (default false).")),
			until: opt(
				described(oneOf("idle", "working", "blocked", "done", "unknown"), "The state to wait for (implies wait)."),
			),
			timeout: opt(described(int({ min: 1, max: 600 }), "Seconds to wait when waiting (default 60).")),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		execute: async ({ target, text, wait, until, timeout }) => {
			if (!validAgent(target)) fail("invalid agent name or pane id");
			const waiting = wait === true || until !== undefined;
			const args = ["agent", "prompt", target, text];
			if (waiting) args.push("--wait");
			if (until !== undefined) args.push("--until", until);
			const ms = (timeout ?? 60) * 1000;
			if (waiting) args.push("--timeout", String(ms));
			const result = await herdr(args, { timeoutMs: waiting ? ms + 10_000 : 20_000 });
			const value =
				typeof result === "object" && result !== null ? (result as JsonObject) : { value: result as JsonObject };
			return answer({ target, result: value }, JSON.stringify(value));
		},
	});
}

/** `wait`: wait until an agent in a Herdr pane reaches one of the states. */
function waitTool(): HarnessTool {
	return defineTool({
		name: TOOL("wait"),
		description:
			"Wait until an agent in a Herdr pane reaches a state. `target` is its live name or pane id (from tree). " +
			"Without until it matches idle, done or blocked. Answers the wait's result.",
		parameters: obj({
			target: described(str({ min: 1, max: 128 }), "The agent's live name or pane id (from tree)."),
			until: opt(described(oneOf("idle", "working", "blocked", "done", "unknown"), "The state to wait for.")),
			timeout: opt(described(int({ min: 1, max: 600 }), "Seconds to wait (default 120; at most 600).")),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		replay: "safe",
		execute: async ({ target, until, timeout }) => {
			if (!validAgent(target)) fail("invalid agent name or pane id");
			const ms = (timeout ?? 120) * 1000;
			const args = ["agent", "wait", target];
			if (until !== undefined) args.push("--until", until);
			args.push("--timeout", String(ms));
			const result = await herdr(args, { timeoutMs: ms + 10_000 });
			const value =
				typeof result === "object" && result !== null ? (result as JsonObject) : { value: result as JsonObject };
			return answer({ target, result: value }, JSON.stringify(value));
		},
	});
}

/** `focus`: focus a workspace or agent in Herdr (where the person's Herdr client looks). */
function focusTool(): HarnessTool {
	return defineTool({
		name: TOOL("focus"),
		description:
			"Focus a workspace or an agent in Herdr, so a person looking at Herdr sees it: { workspace } (an id from " +
			"tree) or { agent } (a live agent name or pane id). Answers { focused }.",
		parameters: obj({
			workspace: opt(described(str({ min: 1, max: 64 }), "A workspace id (from tree), e.g. w1.")),
			agent: opt(described(str({ min: 1, max: 128 }), "An agent's live name or pane id (from tree).")),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		execute: async ({ workspace, agent }) => {
			if ((workspace === undefined || workspace === "") && (agent === undefined || agent === ""))
				fail("give `workspace` or `agent` to focus");
			if (agent !== undefined && agent !== "") {
				if (!validAgent(agent)) fail("invalid target");
				await herdr(["agent", "focus", agent]);
				return answer({ focused: { agent } }, `Focused agent ${agent} in Herdr.`);
			}
			const id = workspace ?? "";
			if (!WORKSPACE_ID.test(id)) fail("invalid workspace");
			await herdr(["workspace", "focus", id]);
			return answer({ focused: { workspace: id } }, `Focused workspace ${id} in Herdr.`);
		},
	});
}
