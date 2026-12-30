// The agents' Herdr tools, behind code mode in the namespace `zero__herdr__tools`.
//
// Two halves. The session's own persistent shells: Herdr panes this plugin opens and tags with the session's id and
// the shell's name (`open`, `run`, `send`, `read`, `capture`, `list`, `close`). And the visible subset of Herdr
// workspaces, panes and agents (`tree`, `peek`, `prompt`, `wait`, `focus`).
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
import { Machine, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey, type Location } from "@earendil-works/pi-roam/v1/harness";
import type { ConversationId, ToolOutcome } from "@earendil-works/pi-roam/v1/worker";
import type { CodeModeTool, HarnessTool, Holding } from "@earendil-works/pi-roam/v1/worker/harness";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { herdrDetails, herdrTarget, usedHerdr, usedHerdrTarget } from "./call-line.ts";
import { HerdrToolsKind } from "./contract.ts";
import { assertAgentWrite, controlUntil, releaseControl } from "./control.ts";
import { deliveryGrant, dispatchDelivery, workerDelivery } from "./delivery.ts";
import { discardRun } from "./discard.ts";
import { paneForeground } from "./foreground.ts";
import {
	errorText,
	HerdrError,
	herdr,
	herdrProblem,
	herdrSnapshot,
	mapHerdrToolError,
	sharedSnapshot,
	shellNameOf,
	shellsOf,
	TOKEN_SHELL,
} from "./herdr-cli.ts";
import { activeEnv, activeTarget, type HerdrTarget, withHerdrTarget } from "./herdr-scope.ts";
import { freshPane } from "./identity.ts";
import { jobProgress } from "./job-progress.ts";
import { openShell } from "./open-shell.ts";
import {
	launchAgentPrompt,
	PANE_ID,
	sendPaneInput,
	serialByKey,
	validAgent,
	WORKSPACE_ID,
	withAgentLock,
} from "./pane-input.ts";
import { clearRemoteState, remoteRunCommand } from "./remote-run.ts";
import {
	ensureShellDirectory,
	latestRunSummary,
	recentRuns,
	runCommand,
	shellDirectory,
	shellKey,
	shellStateDirectory,
	stopShellSinks,
} from "./runner.ts";
import { scopedSnapshot } from "./scope.ts";
import { localServerStatus, readAutoStart, startLocalHerdrServer } from "./server-start.ts";
import { serviceTool } from "./service-tool.ts";
import { liveServicesOfTerminal } from "./services.ts";
import { checkedShellName, deltaSince, runSummary, shellRow, stripAnsi, treeRows, treeText } from "./shell.ts";
import { type MachineAccessAnswer, type MachineAccessOf, resolveHerdrTarget } from "./target.ts";
import type { HerdrPane, HerdrSnapshot } from "./types.ts";

/** Where a conversation works now (OpenHarness.location); none when it works nowhere. */
export type LocationOf = (conversation: ConversationId, context: Context) => Promise<Location | undefined>;

import type { wakeTask } from "./wake.ts";

type Completion = ReturnType<typeof wakeTask>;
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
	return usedHerdr(outcome?.details) ?? usedHerdrTarget(outcome?.details) ?? {};
}

/** The error a tool's call throws, its message prefixed with the plugin's name once. */
function fail(message: string): never {
	throw new Error(message.startsWith("herdr:") ? message : `herdr: ${message}`);
}

/** Refuse an agent write to `pane` without a stable terminal id or while a person has taken it over. */
async function agentWrite(pane: HerdrPane, action: string): Promise<void> {
	try {
		await assertAgentWrite(pane, action);
	} catch (error) {
		if (error instanceof Error && !error.message.startsWith("herdr:")) fail(error.message);
		throw error;
	}
}

const readSerial = serialByKey();
function isDirectory(path: string) {
	return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}
// Machine grants may live under an interface slot. A kind's installed part need not have been given this device.
export function hasLocalWork(holding: Pick<Holding, "things"> | null | undefined, machine: string): boolean {
	if (!holding) return false;
	for (const entries of holding.things.values()) {
		for (const { thing, kind, granted, ref } of entries) {
			if (thing !== machine || kind !== ThisDevice.name || !granted.has("work")) continue;
			if (ref.state.value.kind === "live" && ref.granted.has("work")) return true;
		}
	}
	return false;
}

/** Whether the session's agents hold a live Work grant on any machine thing `machine` (This device or remote). */
export function hasMachineWork(holding: Pick<Holding, "things"> | null | undefined, machine: string): boolean {
	if (!holding) return false;
	for (const entries of holding.things.values()) {
		for (const { thing, kind, implements: face, granted, ref } of entries) {
			if (thing !== machine || !granted.has("work")) continue;
			if (kind !== ThisDevice.name && face !== Machine.name) continue;
			if (ref.state.value.kind === "live" && ref.granted.has("work")) return true;
		}
	}
	return false;
}

/** An absolute path as a remote machine spells it (POSIX or Windows drive); `~` is left out on purpose. */
const REMOTE_ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\/(?!\/))/;
/** `cwd` as a folder on the target machine. Never map another machine's relative or default folder onto this one. */
async function resolveCwd(
	location: Location | undefined,
	cwd: string | undefined,
	accessOf: MachineAccessOf | undefined,
	context: Context,
): Promise<string> {
	const target = activeTarget();
	if (target?.kind === "remote") {
		if (cwd !== undefined && cwd !== "") {
			if (cwd.startsWith("~"))
				fail("`cwd` from a home folder (~) is not known here: give an absolute path on that machine");
			if (!REMOTE_ABSOLUTE.test(cwd)) fail("a remote Herdr shell needs an absolute cwd on that machine");
			return cwd;
		}
		if (location !== undefined && target.machine === location.machine && REMOTE_ABSOLUTE.test(location.folder))
			return location.folder;
		fail("a remote Herdr shell needs an absolute cwd on that machine");
	}
	if (cwd !== undefined && cwd !== "") {
		if (cwd.startsWith("~")) fail("`cwd` from a home folder (~) is not known here: give it relative or full");
		if (isAbsolute(cwd)) {
			if (!isDirectory(cwd)) fail(`the folder ${cwd} does not exist on this device`);
			return cwd;
		}
		if (location === undefined)
			fail("this conversation works in no folder, so a relative `cwd` has nothing to be relative to");
		if (accessOf === undefined) fail("cannot verify that this conversation's machine is this device");
		let local: MachineAccessAnswer;
		try {
			local = await accessOf(location, context);
		} catch (error) {
			fail(`cannot verify that this conversation's machine is this device: ${errorText(error)}`);
		}
		if (local !== true && local !== "local")
			fail("this conversation works on another machine; a relative `cwd` cannot be opened in a local shell");
		const full = resolve(location.folder, cwd);
		if (!isDirectory(full)) fail(`the folder ${full} does not exist on this device`);
		return full;
	}
	if (location !== undefined) {
		if (accessOf === undefined) fail("cannot verify that this conversation's machine is this device");
		let local: MachineAccessAnswer;
		try {
			local = await accessOf(location, context);
		} catch (error) {
			fail(`cannot verify that this conversation's machine is this device: ${errorText(error)}`);
		}
		if (local !== true && local !== "local")
			fail("this conversation works on another machine; give an absolute local `cwd` to open a shell");
		if (isDirectory(location.folder)) return location.folder;
	}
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

/** Resolve an agent name or pane ID to the snapshot row. Ambiguous names fail rather than picking an arbitrary agent. */
function uniqueAgent(snapshot: HerdrSnapshot, target: string): HerdrPane {
	if (PANE_ID.test(target)) {
		const pane = snapshot.panes?.find((p) => p.pane_id === target);
		if (!pane) fail(`no live pane ${target}`);
		return pane;
	}
	const pane = agentPane(snapshot, target);
	if (!pane) fail(`no unique live agent named ${target}; use a pane ID from tree`);
	return pane;
}

function agentPane(snapshot: HerdrSnapshot, target: string): HerdrPane | undefined {
	const panes = snapshot.panes ?? [];
	if (PANE_ID.test(target)) return panes.find((p) => p.pane_id === target);
	const names = new Map((snapshot.agents ?? []).map((agent) => [agent.pane_id, agent.name]));
	const named = panes.filter((p) => {
		const name = names.get(p.pane_id) ?? p.display_agent;
		return name !== undefined && name !== "" && name === target;
	});
	if (named.length === 1) return named[0];
	if (named.length > 1) return undefined;
	// No live agent name matched: only a pane label is a fallback, and only when it names exactly one pane.
	const labels = panes.filter((p) => p.label === target);
	return labels.length === 1 ? labels[0] : undefined;
}
/** What runs in front of a pane's shell now; throws with the plugin's prefix when Herdr cannot confirm it. */
async function foregroundOf(paneId: string): Promise<{ readonly busy: boolean; readonly names: string[] }> {
	try {
		return await paneForeground(paneId);
	} catch (err) {
		if (herdrProblem(err) !== undefined) throw err;
		fail(errorText(err));
	}
}

// One automatic local-server attempt per worker process and local target, before the first real tool call.
const agentAutoStartAttempted = new Set<string>();

/** Authorized local agents may start the local server once on first real use; never remote, never replay a call. */
async function autoStartForLocalAgent(
	target: HerdrTarget,
	location: Location | undefined,
	access: MachineAccessAnswer | undefined,
	accessOf: MachineAccessOf | undefined,
): Promise<void> {
	if (accessOf === undefined || location === undefined || target.kind !== "local") return;
	if (access !== true && access !== "local") return;
	if (target.env.PI_HERDR_MACHINE?.trim()) return;
	if (!(await readAutoStart(target.env))) return;
	const key = JSON.stringify([
		target.key,
		target.env.HOME ?? homedir(),
		target.env.PI_HERDR_SESSION ?? "",
		target.env.HERDR_CONFIG_PATH ?? "",
		target.env.PI_HERDR_CONFIG_DIR ?? "",
	]);
	if (agentAutoStartAttempted.has(key)) return;
	agentAutoStartAttempted.add(key);
	const status = await localServerStatus(target.env);
	if (status.kind !== "not_running") return;
	const outcome = await startLocalHerdrServer({ env: target.env, trigger: "auto" });
	if (outcome.ok || outcome.code === "autostart_disabled") return;
	throw new HerdrError(
		outcome.code,
		`herdr: could not start the local Herdr server (${outcome.code}): ${outcome.diagnostic}`,
	);
}

/** One tool boundary that resolves and verifies the conversation's Herdr target before any Herdr call. */
function withResolvedTarget(tool: CodeModeTool, locationOf: LocationOf, accessOf?: MachineAccessOf): CodeModeTool {
	const execute = (tool as unknown as { execute?: (...args: unknown[]) => unknown }).execute;
	if (typeof execute !== "function") return tool;
	const scoped = async (...args: unknown[]) => {
		const [, api, context] = args as [unknown, { conversationId?: ConversationId } | undefined, Context];
		let location: Location | undefined;
		try {
			location = api?.conversationId === undefined ? undefined : await locationOf(api.conversationId, context);
		} catch (error) {
			fail(`cannot verify where this conversation works: ${errorText(error)}`);
		}
		let access: MachineAccessAnswer | undefined;
		if (location !== undefined && accessOf !== undefined) {
			try {
				access = await accessOf(location, context);
			} catch (error) {
				fail(`cannot verify this conversation's machine access: ${errorText(error)}`);
			}
		}
		const target = await resolveHerdrTarget(location, access);
		return withHerdrTarget(target, async () => {
			await autoStartForLocalAgent(target, location, access, accessOf);
			return execute.apply(tool, args);
		});
	};
	return { ...(tool as unknown as object), execute: scoped } as unknown as CodeModeTool;
}

/** One tool boundary for Herdr outages, authentication and permission failures; ordinary failures pass through. */
function withHerdrErrors(tool: CodeModeTool): CodeModeTool {
	const execute = (tool as unknown as { execute?: (...args: unknown[]) => unknown }).execute;
	if (typeof execute !== "function") return tool;
	const mapped = async (...args: unknown[]) => {
		try {
			return await execute.apply(tool, args);
		} catch (error) {
			throw mapHerdrToolError(error);
		}
	};
	return { ...(tool as unknown as object), execute: mapped } as unknown as CodeModeTool;
}

/** The tools for session `session`'s agents; `locationOf` places a shell, `accessOf` checks the machine grant. */
export function herdrTools(
	session: string,
	locationOf: LocationOf,
	completion?: Completion,
	accessOf?: MachineAccessOf,
): readonly CodeModeTool[] {
	return (
		[
			openTool(session, locationOf, accessOf),
			runTool(session, completion),
			sendTool(session),
			readTool(session),
			captureTool(session),
			listTool(session),
			closeTool(session),
			treeTool(session),
			peekTool(session),
			promptTool(session),
			deliveryTool(session),
			waitTool(session),
			focusTool(session),
			serviceTool(session, locationOf),
		] as unknown as readonly CodeModeTool[]
	)
		.map((tool) => withResolvedTarget(tool, locationOf, accessOf))
		.map(withHerdrErrors);
}

/** `open`: a new persistent shell in a Herdr workspace of its own, tagged with this session's id. */
function openTool(session: string, locationOf: LocationOf, accessOf?: MachineAccessOf): HarnessTool {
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
		execute: async ({ name, cwd }, api, context) => {
			const { value, terminal } = await openShell(session, name, cwd, async () =>
				resolveCwd(await locationOf(api.conversationId, context), cwd, accessOf, context),
			);
			return answer(
				value,
				`Opened shell "${value.shell}" in Herdr pane ${value.pane} (workspace ${value.workspace}) at ${value.cwd}.`,
				herdrDetails({ pane_id: value.pane, terminal_id: terminal }, value.shell),
			);
		},
	});
}

/** `run`: a command line in a shell, its output and exit code; the shell's own state (folder, variables) is kept. */
function runTool(session: string, completion?: Completion): HarnessTool {
	return defineTool({
		name: TOOL("run"),
		subject: herdrSubject,
		description:
			"Run a command line in one of this session's persistent shells (bash, zsh or sh syntax) and answer " +
			"{ shell, runId, exitCode, timedOut, interrupted, exited, output, skipped, truncated? }. runId names this run " +
			"(as list's lastRun does); the command runs in the shell itself, so cd, export and " +
			"variables persist for later calls, and its stdout and stderr are captured to a file, not the screen: the " +
			"answer is the real output (ANSI stripped, at most its last 64K characters; skipped counts those left " +
			"out). For new local runs, running output keeps only the newest 1 MiB on disk; earlier output is dropped, " +
			"counted in skipped, and marks truncated: true. exitCode is the command's own ($?), null on timeout or missing status. Works on local shells and explicitly mapped remote Pi machines; wake is local-only. For REPLs, editors, ssh or anything that needs " +
			"the terminal, use send instead. Refused while another program is in front of the shell. " +
			"For a read-only check, supply preview with a run ID from list({recent:true}) instead of command or timeout. " +
			"This answers {shell,runId,state,command,cwd?,startedAt,finishedAt?,exitCode,output,skipped,truncated?} with the latest 12,000 bytes of output. " +
			"A preview never collects a job. After a timeout, pass collect:runId to wait for that exact result. " +
			"Without an ID only the originating conversation can collect. To give up your own finished result, call " +
			"run({shell,discard:runId}) separately before a new command. A retained preview may remain.",
		parameters: obj({
			shell: described(str({ min: 1, max: 32 }), "The shell's name (from open or list)."),
			wake: opt(
				described(
					bool(),
					"Opt in with a new command. On timeout, wake this conversation once when the job ends, up to 24 hours. Collecting it cancels the watch.",
				),
			),
			collect: opt(
				described(
					str({ max: 68, pattern: "^run-[a-zA-Z0-9]+$" }),
					"Wait for and collect this exact pending run ID. Verify the ID before taking over another conversation’s result.",
				),
			),
			discard: opt(
				described(
					str({ max: 68, pattern: "^run-[a-zA-Z0-9]+$" }),
					"Permanently give up collection of this conversation’s finished run by ID. Requires a confirmed exit code. Supply only shell and discard.",
				),
			),
			preview: opt(
				described(
					str({ max: 68, pattern: "^run-[a-zA-Z0-9]+$" }),
					"Read only the retained preview for this run ID. Omit command and timeout.",
				),
			),
			command: opt(
				described(
					str({ min: 1, max: 32 * 1024 }),
					"A Bash, zsh or sh script. After timeout, use collect with the returned run ID.",
				),
			),
			timeout: opt(
				described(int({ min: 1, max: 600 }), "Seconds to wait for it to finish (default 60; at most 600)."),
			),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		execute: async ({ shell, command, timeout, preview, wake, collect, discard }, api, context) => {
			if (discard !== undefined && [command, timeout, preview, wake, collect].some((value) => value !== undefined))
				fail("discard cannot be combined with command, timeout, preview, wake or collect");
			if (collect !== undefined && (command !== undefined || preview !== undefined || wake))
				fail("collect cannot be combined with command, preview or wake");
			if (wake && (!command || preview !== undefined || !completion))
				fail("wake requires a new local command and an available completion watcher");
			const remote = activeTarget()?.kind === "remote" || Boolean(activeEnv().PI_HERDR_MACHINE?.trim());
			if (wake && remote)
				fail("wake requires a local shared-file command; use collect with the returned run ID for remote runs");
			const { pane } = await resolveShell(session, shell);
			const terminal = pane.terminal_id;
			if (!terminal) fail("run requires a stable terminal ID");
			if (discard !== undefined) {
				const result = await discardRun(
					{
						pane: pane.pane_id,
						terminal,
						session,
						shell,
						conversation: conversationKey(api.conversationId),
						runId: discard,
					},
					"agent",
				);
				return answer({ shell, ...result }, `Discarded result ${discard} in shell "${shell}".`, {
					...herdrDetails(pane, shell),
					runId: discard,
				});
			}
			if (preview !== undefined) {
				if (command !== undefined || timeout !== undefined)
					fail("preview cannot be combined with command or timeout");
				const run = (await recentRuns(pane)).find((item) => item.id === preview);
				if (!run) fail(`no retained preview for ${preview} in shell "${shell}"`);
				const {
					id,
					state,
					exitCode,
					startedAt,
					finishedAt,
					cwd,
					command: script,
					output,
					skipped,
					truncated,
				} = run;
				const value = {
					shell,
					runId: id,
					...(run.discarded ? { discarded: true } : {}),
					state,
					command: script,
					startedAt,
					...(cwd ? { cwd } : {}),
					...(finishedAt === undefined ? {} : { finishedAt }),
					exitCode,
					output,
					skipped,
					...(truncated ? { truncated: true } : {}),
				};
				const details = herdrDetails(pane, shell);
				return answer(value, JSON.stringify(value), {
					...details,
					runId: id,
					state: state === "completed" && exitCode !== 0 ? "failed" : state,
					...(exitCode !== null ? { exitCode } : {}),
				});
			}
			if (command !== undefined) {
				// Refuse before runner writes a pending marker; waiting for an existing run (no command) stays allowed.
				await agentWrite(pane, "run");
				const fg = await foregroundOf(pane.pane_id);
				if (fg.busy)
					fail(
						`shell "${shell}" is busy running ${fg.names.join(", ") || "another program"}; wait for it, or use send to type into it`,
					);
			}
			const timeoutMs = (timeout ?? 60) * 1000;
			const conversation = conversationKey(api.conversationId);
			const result = remote
				? await remoteRunCommand({
						pane,
						session,
						shell,
						...(command === undefined ? {} : { command }),
						...(collect === undefined ? {} : { collectId: collect }),
						timeoutMs,
						conversation,
					})
				: await runCommand(
						await shellDirectory(pane),
						command,
						timeoutMs,
						// Bind the submission to this session even if another client has replaced the ownership tags.
						(line) =>
							sendPaneInput({ pane: pane.pane_id, text: line, keys: ["enter"] }, terminal, { session, shell }),
						async () =>
							(await sharedSnapshot(5000).catch(() => ({ panes: [pane] }))).panes?.some((p) =>
								terminal ? p.terminal_id === terminal : p.pane_id === pane.pane_id,
							) === true,
						conversation,
						collect,
						async () => {
							const fresh = await resolveShell(session, shell);
							if (fresh.pane.terminal_id !== terminal) fail("shell changed before collection");
						},
					);
			let watching = false;
			if (wake && result.timedOut && completion) {
				try {
					await api.commit(
						(tx) =>
							tx.createTask(
								completion,
								{
									conversation: api.conversationId,
									key: shellKey(pane),
									runId: result.runId,
									since: Date.now(),
								},
								{ ownership: { kind: "conversation" }, conversationId: api.conversationId, background: true },
							),
						context,
					);
					watching = true;
				} catch {
					/* The command was submitted. Always report its id even if scheduling failed. */
				}
			}
			const head = result.exited
				? "The shell exited before reporting an exit code"
				: result.timedOut
					? `Timed out. Collect with run({shell:"${shell}", collect:"${result.runId}"})`
					: result.interrupted
						? result.exitCode === null
							? "Interrupted without an exit code"
							: `Interrupted (exit code ${result.exitCode})`
						: `Exit code ${result.exitCode}`;
			const boundedNote =
				"truncated" in result && result.truncated === true
					? `Output capture was incomplete or truncated; output was omitted (skipped ${result.skipped} characters counted).\n`
					: "";
			return answer(
				{ shell, ...result, ...(wake && result.timedOut ? { watching } : {}) },
				`${wake && result.timedOut ? (watching ? "Completion wake scheduled. " : "Wake unavailable. ") : ""}${boundedNote}${head} in shell "${shell}" (${result.runId}).\n${result.output}`,
				herdrDetails(pane, shell, result),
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
			await sendPaneInput({ pane: pane.pane_id, text, keys }, pane.terminal_id, { session, shell });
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
				// Read only the cursor in the private folder.
				const file = join(await ensureShellDirectory(pane), "cursor");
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
			"pane, workspace, tab, folder, title and whether it is focused, plus lastRun (id, state, startedAt, " +
			"finishedAt, durationMs, exitCode, source (self/other/unknown), awaitingCollection, discarded?; no command or output) for each target shell with a run. During manual control, " +
			"controlUntil gives the expiry in Unix milliseconds (null if unknown). Read or collect only while held. " +
			"With recent:true, each row includes recentRuns summaries for run({shell, preview:id}).",
		parameters: obj({
			recent: opt(described(bool(), "Include up to eight recent run IDs, times and statuses per local shell.")),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		replay: "safe",
		execute: async ({ recent }, api) => {
			const origin = typeof api.conversationId === "number" ? conversationKey(api.conversationId) : "";
			const snapshot = await sharedSnapshot(15000);
			const shells = await Promise.all(
				shellsOf(snapshot, session).map(async (pane) => {
					const [runs, until] = await Promise.all([
						recent
							? recentRuns(pane).catch(() => [])
							: latestRunSummary(pane)
									.then((last) => (last ? [last] : []))
									.catch(() => []),
						controlUntil(pane).catch(() => null),
					]);
					const now = Date.now();
					const summaries = runs.map((run) => ({ ...runSummary(run), ...jobProgress(run, origin, now) }));
					return {
						...shellRow(pane),
						...(summaries.length ? { lastRun: summaries[0] } : {}),
						...(recent ? { recentRuns: summaries } : {}),
						...(until !== 0 ? { controlUntil: until } : {}),
					};
				}),
			);
			const text =
				shells.length === 0
					? "This session has no persistent shells; open one with open."
					: shells
							.map(
								(s) =>
									`${s.shell}  pane=${s.pane}  cwd=${s.cwd}  title=${JSON.stringify(s.title)}${s.focused ? " (focused)" : ""}${s.controlUntil === undefined ? "" : ` controlUntil=${s.controlUntil}`}`,
							)
							.join("\n");
			return answer({ shells }, recent ? JSON.stringify({ shells }) : text);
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
			if (pane.terminal_id) {
				const live = await liveServicesOfTerminal(session, pane.terminal_id);
				if (live.length > 0) fail(`stop managed dev services first: ${live.join(", ")}`);
			}
			await withAgentLock(
				{ pane: pane.pane_id, terminal: pane.terminal_id },
				"close",
				{ session, shell },
				async () => {
					await herdr(["pane", "close", pane.pane_id]);
					await releaseControl(pane).catch(() => {});
					await clearRemoteState(pane);
					const root = shellStateDirectory(pane);
					await stopShellSinks(root).catch(() => {});
					await rm(root, { recursive: true, force: true });
				},
			);
			return answer({ closed: shell, pane: pane.pane_id }, `Closed shell "${shell}" (Herdr pane ${pane.pane_id}).`);
		},
	});
}

/** `tree`: visible Herdr workspaces, tabs, panes and agents. */
function treeTool(session: string): HarnessTool {
	return defineTool({
		name: TOOL("tree"),
		description:
			"List the Herdr panes visible to this conversation: workspaces, tabs, panes and recognized agents, with folders, " +
			"titles, agent kinds and states (idle, working, blocked, done, unknown), and which pane is focused. " +
			"Answers { version, focused, workspaces, tabs, panes, agents }. Panes tagged piSession/piShell are this " +
			"plugin's persistent shells.",
		parameters: obj({}),
		structuredOutputSchema: ANSWER_SCHEMA,
		replay: "safe",
		execute: async (_args, api) => {
			const snapshot = await scopedSnapshot(
				await sharedSnapshot(15000),
				session,
				typeof api.conversationId === "number" ? conversationKey(api.conversationId) : "",
				"tree",
			);
			return answer(treeRows(snapshot), treeText(snapshot), { kind: "tree" });
		},
	});
}

/** `peek`: read another pane's or agent's screen text (read-only). */
function peekTool(session: string): HarnessTool {
	return defineTool({
		name: TOOL("peek"),
		subject: herdrSubject,
		description:
			"Read what another pane or agent visible in this conversation's scope shows in Herdr, read-only: { target, text }. " +
			"`target` is an agent's name or pane id (from tree) for an agent, or a pane id for any pane. Answers the last `lines` lines (default " +
			"80) of its screen.",
		parameters: obj({
			target: described(str({ min: 1, max: 128 }), "An agent name or pane id (from tree)."),
			lines: opt(described(int({ min: 1, max: 2000 }), "How many lines to read (default 80).")),
			source: opt(described(oneOf("visible", "recent"), "visible or recent (default recent).")),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		replay: "safe",
		execute: async ({ target, lines, source }, api) => {
			if (!validAgent(target)) fail("invalid agent name or pane id");
			const from = source ?? "recent";
			const snapshot = await scopedSnapshot(
				await sharedSnapshot(15000),
				session,
				typeof api.conversationId === "number" ? conversationKey(api.conversationId) : "",
				"peek",
			);
			const pane = uniqueAgent(snapshot, target);
			const text = stripAnsi(
				(await herdr(["pane", "read", pane.pane_id, "--source", from, "--lines", String(lines ?? 80)])) as string,
			);
			return answer({ target, text }, text, herdrTarget(pane, target));
		},
	});
}

/** `prompt`: submit a prompt to an agent in a Herdr pane, optionally waiting for its state. */
function promptTool(session: string): HarnessTool {
	return defineTool({
		name: TOOL("prompt"),
		subject: herdrSubject,
		description:
			"Send a prompt to a coding agent running in a Herdr pane (any kind: pi, claude, codex, ...). `target` is " +
			"its pane id from tree (or its unique live name). With wait: true it waits for the first matching state " +
			"after submission (idle, done or blocked by default; `until` names one), up to timeout seconds. Refused " +
			"with agent_blocked while the agent is already blocked: read its screen with peek first. Waiting does not " +
			"prove background work finished. The target must be visible in this conversation's current scope. Answers { target, result }. " +
			"For tracked work on a named, explicitly prompt-authorized link, check the screen first, then give a fresh taskId and criteria. " +
			"Only text is sent. Use delivery to track reports and evidence. If submission is uncertain inspect first, never resend blindly.",
		parameters: obj({
			target: described(str({ min: 1, max: 128 }), "The agent's live name or pane id (from tree)."),
			text: described(str({ min: 1, max: 64 * 1024 }), "The prompt to submit."),
			taskId: opt(
				described(
					str({ min: 1, max: 64 }),
					"Unique task ID in this conversation (letters, digits, - and _). Tracked prompts allow 8192 characters.",
				),
			),
			criteria: opt(
				described(
					str({ min: 1, max: 1024 }),
					"Acceptance criteria for the owner's review. Stored locally with the prompt.",
				),
			),
			wait: opt(described(bool(), "Wait for the agent to reach a state after submission (default false).")),
			until: opt(
				described(oneOf("idle", "working", "blocked", "done", "unknown"), "The state to wait for (implies wait)."),
			),
			timeout: opt(described(int({ min: 1, max: 600 }), "Seconds to wait when waiting (default 60).")),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		execute: async ({ target, text, wait, until, timeout, taskId, criteria }, api) => {
			if (!validAgent(target)) fail("invalid agent name or pane id");
			const conversation = typeof api.conversationId === "number" ? conversationKey(api.conversationId) : "";
			// Resolve against all visible names first. A read-only namesake must not redirect a prompt.
			const initial = await scopedSnapshot(await herdrSnapshot(), session, conversation, "resolvePrompt");
			const pane = uniqueAgent(initial, target);
			const waiting = wait === true || until !== undefined;
			const ms = (timeout ?? 60) * 1000;
			if ((taskId === undefined) !== (criteria === undefined))
				fail("tracked tasks require both taskId and criteria");
			if (taskId !== undefined || criteria !== undefined) {
				const grant = initial.links?.find((link) => link.terminal === pane.terminal_id);
				if (!grant && process.env.PI_HERDR_SCOPE !== "all")
					fail("tracked tasks require an explicit prompt permission");
				const link = await deliveryGrant({ session, conversation }, pane.terminal_id, grant?.since);
				const sent = await dispatchDelivery(
					link,
					pane.pane_id,
					{ taskId, criteria, text },
					"pi",
					waiting ? { ms, until } : undefined,
				);
				const value = { target, taskId: sent.taskId, result: sent.result as JsonObject };
				return answer(value, JSON.stringify(value), herdrTarget(sent.pane, target));
			}
			const started = await withAgentLock(
				{ pane: pane.pane_id, terminal: pane.terminal_id },
				"prompt",
				undefined,
				async () => {
					const fresh = await scopedSnapshot(
						await herdrSnapshot(),
						session,
						conversation,
						"prompt",
						pane.terminal_id,
					);
					const same = freshPane(fresh, pane.pane_id, pane.terminal_id ?? "");
					const grant = initial.links?.find((link) => link.terminal === pane.terminal_id);
					const current = fresh.links?.find((link) => link.terminal === pane.terminal_id);
					if (
						!same ||
						grant?.since !== current?.since ||
						uniqueAgent(fresh, target).terminal_id !== pane.terminal_id
					)
						fail(`stale pane or prompt permission unavailable: ${pane.pane_id}`);
					await agentWrite(same, "prompt");
					const args = ["agent", "prompt", same.pane_id, text];
					if (waiting) args.push("--wait");
					if (until !== undefined) args.push("--until", until);
					if (waiting) args.push("--timeout", String(ms));
					// Start the single native command under the lock, then await its submission/state wait outside it.
					return { pane: same, pending: launchAgentPrompt(args, waiting ? ms + 10_000 : 20_000) };
				},
			);
			const result = await started.pending;
			const value =
				typeof result === "object" && result !== null ? (result as JsonObject) : { value: result as JsonObject };
			return answer({ target, result: value }, JSON.stringify(value), herdrTarget(started.pane, target));
		},
	});
}

function deliveryTool(session: string): HarnessTool {
	return defineTool({
		name: TOOL("delivery"),
		subject: herdrSubject,
		description:
			"Read a tracked prompt's live agent status, submission and review phase by taskId. Requires the original conversation, grant and foreground agent. " +
			"Idle/done never prove delivery. To record a blocker, an explicit completion claim (reported), or an artifact you inspected (evidence), include kind, note, created and revision from the latest read. " +
			"Only owners can verify. Never approve dialogs. No screen text is fetched, use peek separately.",
		parameters: obj({
			taskId: str({ min: 1, max: 64 }),
			kind: opt(oneOf("blocked", "reported", "evidence")),
			note: opt(str({ min: 1, max: 2048 })),
			created: opt(int({ min: 1 })),
			revision: opt(int({ min: 0 })),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		execute: async (args, api) => {
			const conversation = typeof api.conversationId === "number" ? conversationKey(api.conversationId) : "";
			const { pane, value } = await workerDelivery({ session, conversation }, args);
			return answer(value, JSON.stringify(value), herdrTarget(pane, value.agent));
		},
	});
}

/** `wait`: wait until an agent in a Herdr pane reaches one of the states. */
function waitTool(session: string): HarnessTool {
	return defineTool({
		name: TOOL("wait"),
		subject: herdrSubject,
		description:
			"Wait until an agent visible in this conversation's scope reaches a state. `target` is its pane id (from tree) or unique live name. " +
			"Without until it matches idle, done or blocked. Answers the wait's result.",
		parameters: obj({
			target: described(str({ min: 1, max: 128 }), "The agent's live name or pane id (from tree)."),
			until: opt(described(oneOf("idle", "working", "blocked", "done", "unknown"), "The state to wait for.")),
			timeout: opt(described(int({ min: 1, max: 600 }), "Seconds to wait (default 120; at most 600).")),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		replay: "safe",
		execute: async ({ target, until, timeout }, api) => {
			if (!validAgent(target)) fail("invalid agent name or pane id");
			const ms = (timeout ?? 120) * 1000;
			const snapshot = await scopedSnapshot(
				await herdrSnapshot(),
				session,
				typeof api.conversationId === "number" ? conversationKey(api.conversationId) : "",
				"wait",
			);
			const pane = uniqueAgent(snapshot, target);
			const args = ["agent", "wait", pane.pane_id];
			if (until !== undefined) args.push("--until", until);
			args.push("--timeout", String(ms));
			const result = await herdr(args, { timeoutMs: ms + 10_000 });
			const value =
				typeof result === "object" && result !== null ? (result as JsonObject) : { value: result as JsonObject };
			return answer({ target, result: value }, JSON.stringify(value), herdrTarget(pane, target));
		},
	});
}

/** `focus`: focus a workspace or agent in Herdr (where the person's Herdr client looks). */
function focusTool(session: string): HarnessTool {
	return defineTool({
		name: TOOL("focus"),
		subject: herdrSubject,
		description:
			"Focus a workspace or an agent visible in this conversation's scope in Herdr, so a person looking at Herdr sees it: { workspace } (an id from " +
			"tree) or { agent } (a live agent name or pane id). Answers { focused }.",
		parameters: obj({
			workspace: opt(described(str({ min: 1, max: 64 }), "A workspace id (from tree), e.g. w1.")),
			agent: opt(described(str({ min: 1, max: 128 }), "An agent's live name or pane id (from tree).")),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		execute: async ({ workspace, agent }, api) => {
			if ((workspace === undefined || workspace === "") && (agent === undefined || agent === ""))
				fail("give `workspace` or `agent` to focus");
			if (agent !== undefined && agent !== "") {
				if (!validAgent(agent)) fail("invalid target");
				const snapshot = await scopedSnapshot(
					await herdrSnapshot(),
					session,
					typeof api.conversationId === "number" ? conversationKey(api.conversationId) : "",
					"focus",
				);
				const pane = uniqueAgent(snapshot, agent);
				await herdr(["agent", "focus", pane.pane_id]);
				return answer({ focused: { agent } }, `Focused agent ${agent} in Herdr.`, herdrTarget(pane, agent));
			}
			const id = workspace ?? "";
			if (!WORKSPACE_ID.test(id)) fail("invalid workspace");
			const snapshot = await scopedSnapshot(
				await herdrSnapshot(),
				session,
				typeof api.conversationId === "number" ? conversationKey(api.conversationId) : "",
				"focus",
			);
			if (!snapshot.workspaces?.some((w) => w.workspace_id === id)) fail(`no live workspace ${id}`);
			const focused = snapshot.panes?.find((p) => p.workspace_id === id);
			await herdr(["workspace", "focus", id]);
			return answer(
				{ focused: { workspace: id } },
				`Focused workspace ${id} in Herdr.`,
				focused ? herdrTarget(focused) : undefined,
			);
		},
	});
}
