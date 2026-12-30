// The session-scoped Agent dev service tool: list/status/start/stop/restart/log and explicit private Pi Ports previews.
// Every action works only in the calling worker's own session: its own persistent Herdr shells and its session's
// service records. Lifecycle uses the same identity-checked backend and locks as the owner panel; Pi Ports previews go
// through the session's agent Use/tool-switch boundary (never the owner API, never public). Responses carry bounded
// structured state, verified ports and bounded logs only: no environment and no full command line.

import { isAbsolute, resolve } from "node:path";
import type { Context } from "@earendil-works/pi-roam/v1";
import { described, int, type JsonObject, obj, oneOf, opt, str, unsafe } from "@earendil-works/pi-roam/v1";
import { conversationKey, type Location } from "@earendil-works/pi-roam/v1/harness";
import type { ConversationId } from "@earendil-works/pi-roam/v1/worker";
import { type CodeModeTool, defineTool, type HarnessTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { herdrDetails, usedHerdr } from "./call-line.ts";
import { assertAgentWrite, isControlError } from "./control.ts";
import { errorText, HerdrError, type HerdrPane, herdrSnapshot, sharedSnapshot, shellsOf } from "./herdr-cli.ts";
import { activeEnv, activeTarget } from "./herdr-scope.ts";
import { sendPaneInput } from "./pane-input.ts";
import { workerClosePortPreview, workerLocalDevice, workerOpenPortPreview } from "./pi-ports-worker.ts";
import { runCommand, shellDirectory } from "./runner.ts";
import type { ServiceView } from "./service-types.ts";
import {
	clearServiceForward,
	createServiceRecord,
	existingServicesDirectory,
	inspectService,
	type LaunchRunner,
	launchService,
	markServiceReady,
	readServiceLog,
	readServiceRecord,
	readServiceRecords,
	requireIdleShell,
	restartService,
	SERVICE_ID,
	type ServiceIdentity,
	type ServiceRecord,
	servicesDirectory,
	setServiceForward,
	stopService,
	validNewService,
	validServiceCwd,
	writeServiceRecord,
} from "./services.ts";
import { checkedShellName, isShellName, truncateTail } from "./shell.ts";
import { withShellOpenLock } from "./shell-open-lock.ts";
import { SERVICE_TOOL } from "./tool-names.ts";

/** Where a conversation works now (OpenHarness.location); none when it works nowhere. */
export type ServiceLocationOf = (conversation: ConversationId, context: Context) => Promise<Location | undefined>;

const ANSWER_SCHEMA = unsafe<JsonObject>();
const LOG_LIMIT = 8000;
const DEFAULT_LOG_LINES = 40;

function fail(message: string): never {
	throw new Error(message.startsWith("herdr:") ? message : `herdr: ${message}`);
}

function answer(value: JsonObject, text: string, details?: JsonObject) {
	return {
		output: [{ type: "text" as const, text }],
		structuredOutput: value,
		...(details === undefined ? {} : { details }),
	};
}

function localLinux(): void {
	if (activeTarget()?.kind === "remote" || activeEnv().PI_HERDR_MACHINE?.trim())
		fail("managed dev services are available for local Herdr shells only");
	if (process.platform !== "linux") fail("managed dev services and verified ports require Linux /proc");
}

/** Refuses service lifecycle changes while a person holds manual control of the service's shell terminal. */
async function assertServiceWrite(
	session: string,
	shell: string,
	pane: { readonly pane_id: string; readonly terminal_id?: string },
	action: string,
): Promise<void> {
	try {
		await assertAgentWrite(
			{
				pane_id: pane.pane_id,
				terminal_id: pane.terminal_id,
				tokens: { pi_roam_session: session, pi_roam_shell: shell },
			} as unknown as HerdrPane,
			action,
		);
	} catch (error) {
		if (isControlError(error)) throw error;
		fail(errorText(error));
	}
}

/** Redacts common credentials, private paths and addresses from a bounded log tail while keeping line breaks. */
function redactLog(text: string): { readonly text: string; readonly changed: boolean } {
	let out = "";
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		out += code === 10 || code === 9 || (code >= 32 && code !== 127) ? char : " ";
	}
	const before = out;
	out = out.replace(/\b(https?|ssh|wss?|ftp):\/\/[^/\s:@]+(?::[^/\s@]*)?@/gi, "$1://<credentials>@");
	out = out.replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 <redacted>");
	out = out.replace(
		/\b([A-Za-z0-9_-]*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|password|passwd|secret|passphrase))\s*([:=]\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,
		"$1$2<redacted>",
	);
	out = out.replace(/\b[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\b/g, "<user>@<host>");
	out = out.replace(/(^|[\s"'(=,])((?:\/[^\s/:;,"'()]+)+\/herdr\.sock)\b/gm, "$1<herdr-socket>");
	out = out.replace(/\/(?:home|Users)\/[^/\s:;,"'()]+/g, "~");
	out = out.replace(/\/(?:tmp|var\/folders)\/[^\s:;,"'()]+/g, "<tmp>");
	return { text: out, changed: out !== before };
}

/** The session's own live persistent shell pane (session token and shell name), fresh from Herdr. */
async function freshShell(session: string, shell: string): Promise<HerdrPane & { readonly terminal_id: string }> {
	try {
		checkedShellName(shell);
	} catch (error) {
		fail(errorText(error));
	}
	const snapshot = await herdrSnapshot();
	const matches = shellsOf(snapshot, session).filter((pane) => pane.tokens?.pi_roam_shell === shell);
	if (matches.length > 1) fail(`ambiguous shell name "${shell}" in this session`);
	const pane = matches[0];
	if (pane === undefined) {
		const names = shellsOf(snapshot, session)
			.map((row) => row.tokens?.pi_roam_shell)
			.filter((name): name is string => !!name);
		fail(
			`this session has no live shell named "${shell}"; ` +
				(names.length === 0 ? "open one with open first." : `its shells are: ${names.join(", ")}.`),
		);
	}
	if (!pane.terminal_id) fail("Herdr did not give this shell a stable terminal ID");
	return pane as HerdrPane & { readonly terminal_id: string };
}

/** Runs the private service helper in this session's shell, without writing to the shell's command history. */
function shellRunner(pane: HerdrPane, session: string, shell: string): LaunchRunner {
	const terminal = pane.terminal_id;
	if (!terminal) throw new Error("Herdr did not give this shell a stable terminal ID");
	return async (command, timeoutMs) => {
		const root = await shellDirectory(pane);
		return runCommand(
			root,
			command,
			timeoutMs,
			(line) => sendPaneInput({ pane: pane.pane_id, text: line, keys: ["enter"] }, terminal, { session, shell }),
			async () =>
				(await sharedSnapshot(5000).catch(() => ({ panes: [pane] }))).panes?.some(
					(p) => p.terminal_id === terminal,
				) === true,
			undefined,
			undefined,
			undefined,
			false,
		);
	};
}

function locked<T>(root: string, task: () => Promise<T>): Promise<T> {
	return withShellOpenLock(`services/${root}`, task);
}

async function withAttachment(record: ServiceRecord, view: ServiceView): Promise<ServiceView> {
	const snapshot = await sharedSnapshot(5000).catch(() => undefined);
	const attached =
		snapshot?.panes?.some(
			(pane) => pane.terminal_id === record.terminal && pane.tokens?.pi_roam_session === record.session,
		) === true;
	return { ...view, detached: !attached };
}

/** The structured answer for one service: state, verified ports and preview summary, never command or environment. */
function summary(view: ServiceView): JsonObject {
	return {
		id: view.id,
		name: view.name,
		shell: view.shell,
		state: view.state,
		readiness: view.readiness,
		...(view.reason === undefined ? {} : { reason: view.reason }),
		...(view.declaredPort === undefined ? {} : { declaredPort: view.declaredPort }),
		...(view.startedAt === undefined ? {} : { startedAt: view.startedAt }),
		...(view.readyAt === undefined ? {} : { readyAt: view.readyAt }),
		exit: view.exit,
		verifiedPorts: [...view.verifiedPorts],
		portVerification: view.portVerification,
		...(view.verificationNote === undefined ? {} : { verificationNote: view.verificationNote }),
		...(view.probePort === undefined ? {} : { probePort: view.probePort }),
		health: view.health,
		detached: view.detached,
		...(view.forward === undefined
			? {}
			: { forward: { port: view.forward.port, url: view.forward.url, public: false } }),
	};
}

function summaryText(view: ServiceView): string {
	const ports = view.verifiedPorts.length > 0 ? ` ports=${view.verifiedPorts.join(",")}` : "";
	const forward = view.forward === undefined ? "" : ` preview=${view.forward.url ?? "address pending"}`;
	const exit =
		view.exit === null ? "" : ` exit=${view.exit.code !== null ? view.exit.code : (view.exit.signal ?? "?")}`;
	return `${view.name} (${view.shell}) ${view.state}/${view.readiness}${exit}${ports}${forward}${view.detached ? " detached" : ""}`;
}

function detailsOf(record: ServiceRecord | undefined): JsonObject | undefined {
	return record === undefined
		? undefined
		: herdrDetails({ pane_id: record.pane, terminal_id: record.terminal }, record.shell);
}

function checkId(value: unknown): string {
	if (typeof value !== "string" || !SERVICE_ID.test(value)) fail("give a valid service id (svc-...)");
	return value;
}

async function ownedRecord(root: string, session: string, id: string): Promise<ServiceRecord> {
	let record: ServiceRecord;
	try {
		record = await readServiceRecord(root, id);
	} catch {
		fail(`no dev service ${id} in this session`);
	}
	if (record.session !== session) fail(`no dev service ${id} in this session`);
	return record;
}

async function resolveCwd(
	raw: string | undefined,
	pane: { foreground_cwd?: string; cwd?: string },
	api: { readonly conversationId: ConversationId },
	context: Context,
	locationOf: ServiceLocationOf,
	session: string,
): Promise<string> {
	let candidate: string;
	if (raw === undefined || raw === "") {
		candidate = pane.foreground_cwd || pane.cwd || "";
	} else if (isAbsolute(raw)) {
		candidate = raw;
	} else {
		const location = await locationOf(api.conversationId, context);
		if (location === undefined) {
			fail("a relative cwd needs this conversation to work in a folder; give an absolute folder");
		}
		const device = await workerLocalDevice(context, session).catch(() => undefined);
		if (device === undefined || String(device) !== String(location.machine))
			fail("this conversation works on another machine; give an absolute local folder");
		candidate = resolve(location.folder, raw);
	}
	const checked = await validServiceCwd(candidate);
	if (checked === undefined) fail("the service folder must be an absolute existing directory");
	return checked;
}

async function previewMachine(
	api: { readonly conversationId: ConversationId },
	context: Context,
	locationOf: ServiceLocationOf,
	session: string,
): Promise<Location["machine"]> {
	const location = await locationOf(api.conversationId, context);
	if (location === undefined)
		fail("this conversation works on no machine; a Pi Ports preview needs it on This device");
	const device = await workerLocalDevice(context, session).catch(() => undefined);
	if (device === undefined || String(device) !== String(location.machine))
		fail("a Pi Ports preview needs this conversation to work on This device");
	return location.machine;
}

/** The session's agent dev service tool. */
export function serviceTool(session: string, locationOf: ServiceLocationOf): HarnessTool {
	return defineTool({
		name: SERVICE_TOOL,
		subject: (_args, outcome) => usedHerdr(outcome?.details) ?? {},
		description:
			"Manage resident dev services in this session's own persistent Herdr shells: list, status, start (new name " +
			"and command in a shell, or an existing id), stop, restart, bounded log tail, and explicit private Pi Ports " +
			"preview open/close. Services run detached with private logs and verified listening ports (Linux /proc, " +
			"never parsed from output) and HTTP/TCP readiness; start waits briefly for startup but never for the " +
			"service lifetime. Only this session's shells and services are reachable; cross-session access is refused. " +
			"Previews are always private and use this session's own Pi Ports agent permission and switches (no owner " +
			"bypass, no public forwarding); they also need Pi signed in to Radius with remote access. Logs are bounded " +
			"and common credentials are redacted, but may still contain sensitive data; answers omit command lines, " +
			"environment and are available only for local Linux shells (remote targets are refused).",
		parameters: obj({
			action: described(
				oneOf("list", "status", "start", "stop", "restart", "log", "preview-open", "preview-close"),
				"The operation; start needs either an id or shell+name+command; preview actions need id (and port for open).",
			),
			id: opt(described(str({ min: 1, max: 64, pattern: "^svc-[a-f0-9]{16}$" }), "A service id from list.")),
			shell: opt(
				described(
					str({ min: 1, max: 32 }),
					"A persistent shell of this session (from open/list); required for a new service.",
				),
			),
			name: opt(described(str({ min: 1, max: 48 }), "Name for a new service (1-48 characters).")),
			command: opt(
				described(
					str({ min: 1, max: 32 * 1024 }),
					"Foreground command for a new service (no full environment is returned).",
				),
			),
			cwd: opt(
				described(
					str({ min: 1, max: 4096 }),
					"Folder for a new service: absolute, relative to your working folder, or omitted for the shell's folder.",
				),
			),
			port: opt(
				described(
					int({ min: 1, max: 65535 }),
					"Expected listening port for conflict/readiness (or verified port for preview-open).",
				),
			),
			healthPath: opt(
				described(str({ max: 256 }), "Loopback HTTP GET health path (default /); empty for TCP-only readiness."),
			),
			lines: opt(
				described(int({ min: 1, max: 120 }), "Log action: last lines to return (default 40, at most 120)."),
			),
		}),
		structuredOutputSchema: ANSWER_SCHEMA,
		execute: async (args, api, context) => {
			try {
				localLinux();
				switch (args.action) {
					case "list":
						return await listAction(session);
					case "status":
						return await statusAction(session, checkId(args.id));
					case "start":
						return await startAction(session, args, api, context, locationOf);
					case "stop":
						return await stopAction(session, checkId(args.id));
					case "restart":
						return await restartAction(session, checkId(args.id));
					case "log":
						return await logAction(session, checkId(args.id), args.lines);
					case "preview-open":
						return await previewOpenAction(session, args, api, context, locationOf);
					case "preview-close":
						return await previewCloseAction(session, checkId(args.id), api, context, locationOf);
					default:
						fail("unknown dev service action");
				}
			} catch (error) {
				if (error instanceof HerdrError || isControlError(error)) throw error;
				fail(errorText(error));
			}
		},
	});
}

async function listAction(session: string) {
	const root = await existingServicesDirectory(session);
	const views: ServiceView[] = [];
	if (root !== undefined) {
		const records = (await readServiceRecords(root)).filter((record) => record.session === session);
		const snapshot = await sharedSnapshot(5000).catch(() => undefined);
		const attached = new Set(
			snapshot?.panes
				?.filter((pane) => pane.tokens?.pi_roam_session === session && pane.terminal_id)
				.map((pane) => pane.terminal_id as string) ?? [],
		);
		for (const record of records) {
			let view = await inspectService(root, record, { attached: attached.has(record.terminal) });
			if (view.state === "running" && record.readyAt === undefined) {
				await locked(root, () => markServiceReady(root, record.id));
				view = await inspectService(root, record, { attached: attached.has(record.terminal) });
			}
			views.push(view);
		}
	}
	const services = views.map(summary);
	const text =
		views.length === 0
			? "No managed dev services in this session."
			: views.map((view) => summaryText(view)).join("\n");
	return answer({ services }, text);
}

async function statusAction(session: string, id: string) {
	const root = await existingServicesDirectory(session);
	if (root === undefined) fail(`no dev service ${id} in this session`);
	const record = await ownedRecord(root, session, id);
	let view = await inspectService(root, record, { attached: true });
	if (view.state === "running" && record.readyAt === undefined) {
		await locked(root, () => markServiceReady(root, record.id));
		view = await inspectService(root, record, { attached: true });
	}
	const attached = await withAttachment(record, view);
	return answer({ service: summary(attached) }, summaryText(attached), detailsOf(record));
}

async function startAction(
	session: string,
	args: {
		id?: string;
		shell?: string;
		name?: string;
		command?: string;
		cwd?: string;
		port?: number;
		healthPath?: string;
	},
	api: { readonly conversationId: ConversationId },
	context: Context,
	locationOf: ServiceLocationOf,
) {
	if (args.id !== undefined) {
		if (args.name !== undefined || args.command !== undefined)
			fail("give either id or a new shell+name+command, not both");
		const id = checkId(args.id);
		const root = await existingServicesDirectory(session);
		if (root === undefined) fail(`no dev service ${id} in this session`);
		return locked(root, async () => {
			const record = await ownedRecord(root, session, id);
			const before = await inspectService(root, record, { attached: true });
			if (before.state === "running" || before.state === "starting" || before.state === "unhealthy")
				fail("the service is already running; use restart or stop");
			if (before.state === "unknown") fail(before.reason ?? "cannot verify the service process");
			await assertServiceWrite(
				session,
				record.shell,
				{ pane_id: record.pane, terminal_id: record.terminal },
				"start dev service",
			);
			const pane = await freshShell(session, record.shell);
			if (pane.terminal_id !== record.terminal)
				fail("the original Herdr shell is gone; start a new service in a live shell");
			await requireIdleShell(pane.pane_id);
			await assertServiceWrite(session, record.shell, pane, "start dev service");
			const { record: next, view } = await launchService(root, record, shellRunner(pane, session, record.shell), {
				waitMs: 5000,
			}).catch(async (error) => {
				record.launchError = errorText(error);
				await writeServiceRecord(root, record);
				throw error;
			});
			const attached = await withAttachment(next, view);
			return answer({ service: summary(attached) }, `Started ${summaryText(attached)}`, detailsOf(next));
		});
	}
	if (args.shell === undefined || !isShellName(args.shell))
		fail("starting a new service needs a persistent shell of this session");
	const shell = args.shell;
	const definition = validNewService({
		name: args.name,
		command: args.command,
		...(args.port === undefined ? {} : { port: args.port }),
		...(args.healthPath === undefined ? {} : { healthPath: args.healthPath }),
	});
	if (definition === undefined) fail("give a valid name, command, and optional port and health path");
	const root = await servicesDirectory(session);
	return locked(root, async () => {
		const pane = await freshShell(session, shell);
		await requireIdleShell(pane.pane_id);
		await assertServiceWrite(session, shell, pane, "start dev service");
		const cwd = await resolveCwd(args.cwd, pane, api, context, locationOf, session);
		const identity: ServiceIdentity = {
			session,
			shell,
			pane: pane.pane_id,
			terminal: pane.terminal_id,
			cwd,
		};
		const record = await createServiceRecord(root, identity, definition);
		try {
			const { record: next, view } = await launchService(root, record, shellRunner(pane, session, shell), {
				waitMs: 5000,
			});
			const attached = await withAttachment(next, view);
			return answer({ service: summary(attached) }, `Started ${summaryText(attached)}`, detailsOf(next));
		} catch (error) {
			record.launchError = errorText(error);
			await writeServiceRecord(root, record).catch(() => {});
			throw error;
		}
	});
}

async function stopAction(session: string, id: string) {
	const root = await existingServicesDirectory(session);
	if (root === undefined) fail(`no dev service ${id} in this session`);
	return locked(root, async () => {
		const record = await ownedRecord(root, session, id);
		await assertServiceWrite(
			session,
			record.shell,
			{ pane_id: record.pane, terminal_id: record.terminal },
			"stop dev service",
		);
		const view = await stopService(root, record);
		const fresh = await readServiceRecord(root, id);
		const attached = await withAttachment(fresh, view);
		return answer({ service: summary(attached) }, `Stopped ${summaryText(attached)}`, detailsOf(fresh));
	});
}

async function restartAction(session: string, id: string) {
	const root = await existingServicesDirectory(session);
	if (root === undefined) fail(`no dev service ${id} in this session`);
	return locked(root, async () => {
		const record = await ownedRecord(root, session, id);
		await assertServiceWrite(
			session,
			record.shell,
			{ pane_id: record.pane, terminal_id: record.terminal },
			"restart dev service",
		);
		const pane = await freshShell(session, record.shell);
		if (pane.terminal_id !== record.terminal)
			fail("the original Herdr shell is gone; start a new service in a live shell");
		await requireIdleShell(pane.pane_id);
		await assertServiceWrite(session, record.shell, pane, "restart dev service");
		const { record: next, view } = await restartService(root, record, shellRunner(pane, session, record.shell), {
			waitMs: 5000,
		}).catch(async (error) => {
			const latest = await readServiceRecord(root, id).catch(() => record);
			latest.launchError = errorText(error);
			await writeServiceRecord(root, latest).catch(() => {});
			throw error;
		});
		const attached = await withAttachment(next, view);
		return answer({ service: summary(attached) }, `Restarted ${summaryText(attached)}`, detailsOf(next));
	});
}

async function logAction(session: string, id: string, askedLines?: number) {
	const root = await existingServicesDirectory(session);
	if (root === undefined) fail(`no dev service ${id} in this session`);
	const record = await ownedRecord(root, session, id);
	const raw = await readServiceLog(root, record);
	const lines = Math.min(120, Math.max(1, askedLines ?? DEFAULT_LOG_LINES));
	const all = raw.log === "" ? [""] : raw.log.replace(/\n$/, "").split("\n");
	const selected = all.slice(Math.max(0, all.length - lines)).join("\n");
	const bounded = truncateTail(selected, LOG_LIMIT);
	const skipped = Math.max(0, raw.log.length + raw.skipped - bounded.text.length);
	const redacted = redactLog(bounded.text);
	const value: JsonObject = {
		id: record.id,
		name: record.name,
		shell: record.shell,
		log: redacted.text,
		lines,
		truncated: skipped > 0,
		skipped,
		redacted: redacted.changed,
	};
	return answer(value, redacted.text === "" ? "(no log output)" : redacted.text, detailsOf(record));
}

function checkPort(value: unknown): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 65535)
		fail("give a valid verified port (1-65535)");
	return value;
}

async function previewOpenAction(
	session: string,
	args: { id?: string; port?: number },
	api: { readonly conversationId: ConversationId },
	context: Context,
	locationOf: ServiceLocationOf,
) {
	const id = checkId(args.id);
	const port = checkPort(args.port);
	const root = await existingServicesDirectory(session);
	if (root === undefined) fail(`no dev service ${id} in this session`);
	return locked(root, async () => {
		const record = await ownedRecord(root, session, id);
		const view = await inspectService(root, record, { attached: true });
		if (record.forward !== undefined)
			fail("this service already has a Pi Ports preview; close it before opening another");
		if (view.state !== "running")
			fail(`the service is ${view.state}; a preview can attach only while it is running and ready`);
		if (!view.verifiedPorts.includes(port))
			fail(
				`port ${port} is not a verified listening port of this service; only its own verified sockets can be attached`,
			);
		const machine = await previewMachine(api, context, locationOf, session);
		const conversation = conversationKey(api.conversationId);
		const forward = await workerOpenPortPreview(context, session, machine, conversation, port, record.name);
		const saved = await setServiceForward(root, id, {
			id: forward.forward,
			port: forward.port,
			name: forward.name,
			public: forward.public,
			url: forward.url,
			publicUrl: forward.publicUrl,
			openedAt: Date.now(),
		});
		const after = await inspectService(root, saved, { attached: true });
		const attached = await withAttachment(saved, after);
		const text =
			forward.url === null
				? `Private preview for port ${port} opened; address not known yet.`
				: `Private preview for port ${port}: ${forward.url}`;
		return answer({ service: summary(attached) }, text, detailsOf(saved));
	});
}

async function previewCloseAction(
	session: string,
	id: string,
	api: { readonly conversationId: ConversationId },
	context: Context,
	locationOf: ServiceLocationOf,
) {
	const root = await existingServicesDirectory(session);
	if (root === undefined) fail(`no dev service ${id} in this session`);
	return locked(root, async () => {
		const record = await ownedRecord(root, session, id);
		if (record.forward === undefined) fail("this service has no Pi Ports preview attached");
		const machine = await previewMachine(api, context, locationOf, session);
		const closed = await workerClosePortPreview(context, session, machine, record.forward.port, record.forward.id);
		const saved = await clearServiceForward(root, id);
		const view = await inspectService(root, saved, { attached: true });
		const attached = await withAttachment(saved, view);
		return answer(
			{ service: summary(attached), closed: closed.closed !== null },
			closed.closed === null
				? "The Pi Ports preview was already closed."
				: `Closed the Pi Ports preview for port ${record.forward.port}.`,
			detailsOf(saved),
		);
	});
}

/** The tools for session `session`'s agents including the dev service tool. */
export function serviceTools(session: string, locationOf: ServiceLocationOf): readonly CodeModeTool[] {
	return [serviceTool(session, locationOf)] as unknown as readonly CodeModeTool[];
}
