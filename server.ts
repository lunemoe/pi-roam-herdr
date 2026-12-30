// Owner-only HTTP routes. Herdr exposes all terminals on this machine, across Pi Roam sessions.

import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import {
	type Ctx,
	contribute,
	defineFacet,
	type JsonObject,
	type PiRoamPrincipal,
	type Principal,
} from "@earendil-works/pi-roam/v1";
import { Machines, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { callerKey, Http, type HttpResponse, OneThing, OwnerAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { MySignIns } from "@earendil-works/pi-roam/v1/sign-in";
import { HerdrHandled } from "./attention-settings.ts";
import { storedHerdr } from "./compat.ts";
import { HERDR_SWITCHES, HerdrSwitchesOptions, HerdrToolsKind } from "./contract.ts";
import { controlUntil, releaseControl, takeControl, withCheckedPane } from "./control.ts";
import { coreState, stopCore } from "./core-state.ts";
import { ownerDeliveries, ownerDelivery, ownerScope } from "./delivery.ts";
import { discardRun, validDiscard } from "./discard.ts";
import { errorText, HerdrError, herdr, herdrSnapshot, sharedSnapshot } from "./herdr-cli.ts";
import { freshPane, TAB_ID } from "./identity.ts";
import { changeLink, readLinks } from "./link-store.ts";
import { manage, validManage } from "./manage.ts";
import {
	CLOSE_BACKLOG,
	CLOSE_BAD_REQUEST,
	CLOSE_FORBIDDEN,
	CLOSE_GONE,
	closeSocket,
	type FrameSocket,
	observeFrames,
	parseSize,
	parseSizeParam,
	SOCKET_OPEN,
} from "./observer.ts";
import { openShell } from "./open-shell.ts";
import { PANE_ID, sendPageInput, validAgent, validInput, WORKSPACE_ID } from "./pane-input.ts";
import { withPaneLock } from "./pane-lock.ts";
import {
	ATTACH_PATH,
	AUTOSTART_PATH,
	attachPath,
	CONTROL_PATH,
	CREATE_PATH,
	DELIVERY_PATH,
	DISCARD_PATH,
	EVENTS_PATH,
	FOCUS_PATH,
	INPUT_PATH,
	INTERRUPT_PATH,
	LINK_PATH,
	MANAGE_PATH,
	PANE_PATH,
	RECHECK_PATH,
	REMOTE_PATH,
	RUNS_PATH,
	SERVER_PATH,
	SERVICE_LOG_PATH,
	SERVICES_PATH,
	STATE_PATH,
} from "./paths.ts";
import { herdrPlugin } from "./plugin.ts";
import { ProjectLayouts } from "./project-settings.ts";
import { ownerRecheck } from "./recheck-ops.ts";
import { listRechecks } from "./recheck-store.ts";
import { listSavedHerdrMachines, planMappingChange, readRemoteMap, writeRemoteMap } from "./remote-map.ts";
import { interruptibleRun, latestRunSummary, recentRuns } from "./runner.ts";
import { readAutoStart, startLocalHerdrServer, writeAutoStart } from "./server-start.ts";
import { listServices, serviceAction, serviceLog } from "./service-api.ts";
import { HerdrActivity, HerdrAppearance, HerdrNotify, HerdrPins } from "./settings.ts";
import { isShellName } from "./shell.ts";
import { withShellOpenLock, withTerminalWriteLock } from "./shell-open-lock.ts";
import { tuiEvents } from "./tui-events.ts";

/** The Herdr tools' switches, a value per thing; version 2 migrates stored switch lists (see `HerdrSwitchesOptions`). */
const HerdrSwitches = storedHerdr.thingValue(HerdrToolsKind, "switches", HerdrSwitchesOptions);

const validText = (value: unknown, max: number): value is string =>
	typeof value === "string" && value.length > 0 && value.length <= max && !value.includes("\0");
function requestErrorCode(error: unknown) {
	return error instanceof HerdrError ? error.code : undefined;
}
function requestErrorBody(error: unknown) {
	const code = requestErrorCode(error);
	return { ok: false, error: errorText(error), ...(code ? { errorCode: code } : {}) };
}

type NewShell = {
	kind: "shell";
	session: string;
	label?: string;
	cwd?: string;
	placement?: { pane: string; workspace: string; terminal: string };
};
type Create =
	| { kind: "workspace"; label?: string; cwd?: string }
	| { kind: "tab"; workspace: string; label?: string; cwd?: string }
	| { kind: "split"; pane: string; terminal: string; direction: "right" | "down"; cwd?: string };

function validCreate(body: unknown): body is Create | NewShell {
	if (body === null || typeof body !== "object") return false;
	const b = body as Record<string, unknown>;
	if (b.kind === "shell") {
		const place = b.placement as Record<string, unknown> | undefined;
		if (
			place !== undefined &&
			(!place ||
				typeof place !== "object" ||
				!validText(place.pane, 128) ||
				!PANE_ID.test(place.pane) ||
				!validText(place.workspace, 128) ||
				!WORKSPACE_ID.test(place.workspace) ||
				!validText(place.terminal, 1024))
		)
			return false;
		return (
			typeof b.session === "string" &&
			/^[a-zA-Z0-9_:-]{1,128}$/.test(b.session) &&
			(b.label === undefined || (typeof b.label === "string" && isShellName(b.label))) &&
			(b.cwd === undefined || (validText(b.cwd, 4096) && isAbsolute(b.cwd)))
		);
	}
	if (b.kind !== "workspace" && b.kind !== "tab" && b.kind !== "split") return false;
	if (b.label !== undefined && !validText(b.label, 256)) return false;
	if (b.cwd !== undefined && !validText(b.cwd, 4096)) return false;
	if (b.kind === "workspace") return true;
	if (b.kind === "tab") return typeof b.workspace === "string" && WORKSPACE_ID.test(b.workspace);
	return (
		typeof b.pane === "string" &&
		PANE_ID.test(b.pane) &&
		typeof b.terminal === "string" &&
		validText(b.terminal, 1024) &&
		(b.direction === "right" || b.direction === "down")
	);
}

function createArgs(body: Create): string[] {
	if (body.kind === "workspace") {
		return [
			"workspace",
			"create",
			...(body.cwd ? ["--cwd", body.cwd] : []),
			...(body.label ? ["--label", body.label] : []),
			"--no-focus",
		];
	}
	if (body.kind === "tab") {
		return [
			"tab",
			"create",
			"--workspace",
			body.workspace,
			...(body.cwd ? ["--cwd", body.cwd] : []),
			...(body.label ? ["--label", body.label] : []),
			"--no-focus",
		];
	}
	return [
		"pane",
		"split",
		body.pane,
		"--direction",
		body.direction,
		...(body.cwd ? ["--cwd", body.cwd] : []),
		"--no-focus",
	];
}

async function ownerAccess(ctx: Ctx<Principal>) {
	if (ctx.principal?.kind !== "person") return undefined;
	return ctx.get(OwnerAccess, { callerKey: callerKey(ctx.principal as PiRoamPrincipal) });
}

async function owner(ctx: Ctx<Principal>) {
	return (await ownerAccess(ctx))?.owner.value === true;
}

/** The owner's Pi machines, including This device, as the machine rule lists them at Pi. */
async function ownerMachines(ctx: Ctx<PiRoamPrincipal>) {
	const things = await ctx.get(Things, {});
	const pi = await things.pi({}, ctx);
	const watch = await (await ctx.get(Machines, { workspace: pi })).machines.watch(ctx);
	await watch.stop();
	const thisDevice = String((await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value);
	return {
		thisDevice,
		rows: watch.value.rows.map((row) => ({
			machine: row.machine,
			name: row.name,
			thisDevice: row.machine === thisDevice,
			access: row.access,
			agentsWork: row.agentsWork,
			status: row.status,
		})),
	};
}

async function watchOwner(socket: FrameSocket, ctx: Ctx<Principal>) {
	const access = await ownerAccess(ctx);
	if (access === undefined || access.owner.value !== true) {
		closeSocket(socket, CLOSE_FORBIDDEN, "forbidden");
		return false;
	}
	// Follow the owner flag for the whole connection: losing it closes the socket and its observer.
	const watch = await access.owner.watch(ctx).catch(() => undefined);
	if (watch === undefined || watch.value !== true) {
		await watch?.stop().catch(() => {});
		closeSocket(socket, CLOSE_FORBIDDEN, "forbidden");
		return false;
	}
	watch.start(async (call) => {
		if (call.kind === "failed" || call.value !== true) closeSocket(socket, CLOSE_FORBIDDEN, "forbidden");
	});
	void watch.closed.then((end) => {
		if (end.kind !== "stopped" && end.kind !== "aborted") closeSocket(socket, CLOSE_FORBIDDEN, "forbidden");
	});
	socket.once("close", () => {
		void watch.stop();
	});
	if (socket.readyState !== SOCKET_OPEN) {
		void watch.stop();
		return false;
	}
	// Plugin sockets have their own lifecycle. End this stream when its browser sign-in is revoked.
	const principal = ctx.principal as PiRoamPrincipal;
	const signIn = principal.kind === "person" ? principal.signIn : undefined;
	if (!signIn) {
		closeSocket(socket, CLOSE_FORBIDDEN, "forbidden");
		return false;
	}
	const mine = await ctx.get(MySignIns, {});
	const list = await mine.list.watch(ctx).catch(() => undefined);
	const revoked = () => closeSocket(socket, CLOSE_FORBIDDEN, "forbidden");
	if (!list || !list.value.rows.some((row) => row.signIn === signIn) || socket.readyState !== SOCKET_OPEN) {
		void list?.stop();
		mine.release();
		revoked();
		return false;
	}
	list.start(async (update) => {
		if (update.kind === "failed" || !update.value.rows.some((row) => row.signIn === signIn)) revoked();
	});
	void list.closed.then(revoked);
	socket.once("close", () => {
		void list.stop();
		mine.release();
	});
	return socket.readyState === SOCKET_OPEN;
}

type Attach = { pane: string; terminal?: string; cols: number; rows: number };

/** The body of `POST attach`: `{ pane, cols, rows }` with a pane id and positive dimensions within the bounds. */
function validAttach(body: unknown): Attach | undefined {
	if (body === null || typeof body !== "object") return undefined;
	const b = body as Record<string, unknown>;
	if (typeof b.pane !== "string" || !PANE_ID.test(b.pane)) return undefined;
	const terminal = b.terminal;
	if (terminal !== undefined && !validText(terminal, 1024)) return undefined;
	const size = parseSize(b.cols, b.rows);
	return size === undefined ? undefined : { pane: b.pane, terminal, ...size };
}

function json(value: Record<string, unknown>): HttpResponse {
	return { kind: "json", value: value as JsonObject };
}

export default defineFacet((host, self) => {
	serveToolSwitches(host, HerdrToolsKind, HERDR_SWITCHES, HerdrSwitches);
	self.contribute(Preferences, [HerdrAppearance, HerdrPins, HerdrActivity, HerdrNotify, ProjectLayouts, HerdrHandled]);
	contribute(host, herdrPlugin.id("routes"), (self) => {
		const events = tuiEvents();
		self.open(
			async () => undefined,
			async () => events.stop(),
		);
		self.open(
			async () => undefined,
			() => stopCore(),
		);
		self.contribute(Http, {
			routes: {
				[`POST ${EVENTS_PATH}`]: {
					handler: async (_request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const principal = ctx.principal as PiRoamPrincipal;
						if (principal.kind !== "person" || !principal.signIn) return { kind: "error", status: 403 };
						const signIns = await ctx.get(SignIns, {});
						const { url } = await signIns.urlToken({ signIn: principal.signIn, path: EVENTS_PATH }, ctx);
						return json({ ok: true, url });
					},
				},
				/** The live Herdr snapshot, or why it could not be read (Herdr not running, CLI not found). */
				[`GET ${STATE_PATH}`]: {
					handler: async (_request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						try {
							const snapshot = await sharedSnapshot(5000);
							events.update(snapshot.panes ?? []);
							const links = await readLinks();
							const remoteSelector = process.env.PI_HERDR_MACHINE?.trim();
							const local = !remoteSelector;
							let target: Record<string, unknown> = { kind: "local" };
							if (remoteSelector) {
								let machine: string | undefined;
								try {
									const exact = (await readRemoteMap()).filter((row) => row.profile === remoteSelector);
									if (exact.length === 1) machine = exact[0].machine;
								} catch {
									machine = undefined;
								}
								target = {
									kind: "remote",
									profile: remoteSelector,
									...(machine === undefined ? {} : { machine }),
								};
							}
							const sizes = new Map(
								snapshot.layouts?.flatMap(
									(layout) => layout.panes?.map((p) => [p.pane_id, p.rect] as const) ?? [],
								),
							);
							const panes = await Promise.all(
								(snapshot.panes ?? []).map(async (pane) => {
									const [until, run] = await Promise.all([
										pane.terminal_id ? controlUntil(pane).catch(() => null) : undefined,
										local && pane.tokens?.pi_roam_shell
											? latestRunSummary(pane).catch(() => undefined)
											: undefined,
									]);
									return {
										...pane,
										supportsInterrupt: local && process.platform === "linux",
										viewport: sizes.get(pane.pane_id),
										controlUntil: until,
										lastRun: run,
									};
								}),
							);
							return json({
								ok: true,
								snapshot: { ...snapshot, panes, links, globalAccess: process.env.PI_HERDR_SCOPE === "all" },
								local,
								target,
								core: coreState(),
							});
						} catch (error) {
							const core = coreState();
							const code = requestErrorCode(error);
							if (core)
								return json({
									ok: true,
									core,
									snapshot: {},
									local: false,
									tuiError: errorText(error),
									...(code ? { tuiErrorCode: code } : {}),
								});
							return json({ ...requestErrorBody(error), local: !process.env.PI_HERDR_MACHINE?.trim() });
						}
					},
				},
				/** Owner-only: start the default local Herdr background server if it is confirmed not running. */
				[`POST ${SERVER_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const body = await request.json(4096).catch(() => null);
						const trigger = body !== null && typeof body === "object" && (body as { trigger?: unknown }).trigger;
						if (trigger !== "auto" && trigger !== "manual") return { kind: "error", status: 400 };
						if (trigger === "auto" && !(await readAutoStart()))
							return json({ ok: true, state: "skipped", code: "autostart_disabled" });
						const result = await startLocalHerdrServer({ env: process.env, trigger });
						if (result.ok) return json({ ok: true, state: result.state });
						if (result.code === "autostart_disabled")
							return json({ ok: true, state: "skipped", code: result.code });
						return json({ ok: true, state: "failed", code: result.code, diagnostic: result.diagnostic });
					},
				},
				/** Owner-only GET/POST: the automatic local Herdr start setting shared with session workers. */
				[`GET ${AUTOSTART_PATH}`]: {
					handler: async (_request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						return json({ ok: true, enabled: await readAutoStart() });
					},
				},
				[`POST ${AUTOSTART_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const body = await request.json(4096).catch(() => null);
						const enabled = body !== null && typeof body === "object" && (body as { enabled?: unknown }).enabled;
						if (typeof enabled !== "boolean") return { kind: "error", status: 400 };
						try {
							await writeAutoStart(enabled);
							return json({ ok: true, enabled });
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				/** Owner-only: list Pi machines and saved Herdr profiles, or change one explicit mapping. */
				[`GET ${REMOTE_PATH}`]: {
					handler: async (_request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						try {
							const listed = await ownerMachines(ctx as unknown as Ctx<PiRoamPrincipal>);
							const mappings = await readRemoteMap();
							let saved: Awaited<ReturnType<typeof listSavedHerdrMachines>> = [];
							let savedError: string | undefined;
							try {
								saved = await listSavedHerdrMachines();
							} catch (error) {
								savedError = errorText(error);
							}
							const rows = mappings.map((mapping) => {
								const profile = saved.find((row) => row.id === mapping.profile);
								const machine = listed.rows.find((row) => row.machine === mapping.machine);
								return {
									...mapping,
									machineName: machine?.name ?? null,
									profileLabel: profile?.label ?? null,
									profileEnabled: profile ? profile.enabled : null,
									problem: profile === undefined ? "missing" : profile.enabled ? null : "disabled",
								};
							});
							return json({
								ok: true,
								thisDevice: listed.thisDevice,
								machines: listed.rows,
								saved,
								mappings: rows,
								...(savedError ? { savedError } : {}),
							});
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				[`POST ${REMOTE_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const body = await request.json(16384).catch(() => null);
						if (body === null || typeof body !== "object" || Array.isArray(body))
							return { kind: "error", status: 400 };
						try {
							return await withShellOpenLock("pi-herdr-remote-map", async () => {
								const listed = await ownerMachines(ctx as unknown as Ctx<PiRoamPrincipal>);
								const saved = await listSavedHerdrMachines();
								const current = await readRemoteMap();
								const next = planMappingChange(current, body, listed.rows, saved);
								await writeRemoteMap(next);
								return json({ ok: true, mappings: next });
							});
						} catch (error) {
							const code = error instanceof HerdrError ? error.code : undefined;
							return json({ ok: false, error: errorText(error), ...(code ? { errorCode: code } : {}) });
						}
					},
				},
				/** Managed dev services of one Pi session: state, verified listening ports, readiness and previews. */
				[`GET ${SERVICES_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						return json(await listServices(ctx as unknown as Ctx<PiRoamPrincipal>, request.query.get("session")));
					},
				},
				[`GET ${SERVICE_LOG_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						return json(
							await serviceLog({
								session: request.query.get("session"),
								shell: request.query.get("shell"),
								id: request.query.get("id"),
							}),
						);
					},
				},
				/** Start, stop, restart, attach or detach a private Pi Ports preview, or forget a stopped service. */
				[`POST ${SERVICES_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const body = await request.json(65536).catch(() => null);
						if (body === null || typeof body !== "object" || Array.isArray(body))
							return { kind: "error", status: 400 };
						return json(
							await serviceAction(ctx as unknown as Ctx<PiRoamPrincipal>, body as Record<string, unknown>),
						);
					},
				},
				[`GET ${DELIVERY_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						try {
							const scope = ownerScope(request.query.get("session"), request.query.get("conversation"));
							return json({ ok: true, ...(await ownerDeliveries(scope)) });
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				[`POST ${DELIVERY_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const data = await request.json(65536).catch(() => null);
						if (!data || typeof data !== "object") return { kind: "error", status: 400 };
						try {
							await ownerDelivery(data as Record<string, unknown>);
							return json({ ok: true });
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				[`POST ${LINK_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const data = await request.json(8192).catch(() => null);
						if (!data || typeof data !== "object") return { kind: "error", status: 400 };
						try {
							await changeLink(data);
							return json({ ok: true });
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				[`POST ${CONTROL_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
						const id = body?.pane,
							terminal = body?.terminal,
							action = body?.action;
						if (
							typeof id !== "string" ||
							!PANE_ID.test(id) ||
							!validText(terminal, 1024) ||
							(action !== "take" && action !== "release")
						)
							return { kind: "error", status: 400 };
						try {
							return await withCheckedPane(id, terminal, async (pane) => {
								if (action === "take") return json({ ok: true, until: await takeControl(pane) });
								await releaseControl(pane);
								return json({ ok: true, until: 0 });
							});
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				// Resolve again under both locks. A delayed confirmation must never interrupt a later plugin job.
				[`POST ${INTERRUPT_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const body = (await request.json(8192).catch(() => null)) as Record<string, unknown> | null;
						const id = body?.pane,
							terminal = body?.terminal,
							runId = body?.runId;
						if (
							!validText(id, 128) ||
							!PANE_ID.test(id) ||
							!validText(terminal, 1024) ||
							!validText(runId, 68) ||
							!/^run-[a-zA-Z0-9]+$/.test(runId)
						)
							return { kind: "error", status: 400 };
						try {
							return await withPaneLock(id, () =>
								withTerminalWriteLock(terminal, async () => {
									const pane = freshPane(await herdrSnapshot(5000), id, terminal);
									if (!pane || !(await interruptibleRun(pane, runId)))
										return json({
											ok: false,
											error: "Cannot confirm this run is still active. Refresh and check the terminal.",
										});
									await herdr(["pane", "send-keys", id, "ctrl+c"], { timeoutMs: 5000 });
									return json({ ok: true });
								}),
							);
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				[`POST ${DISCARD_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const body = await request.json(8192).catch(() => null);
						if (!validDiscard(body)) return { kind: "error", status: 400 };
						try {
							return json({ ok: true, ...(await discardRun(body, "owner")) });
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				/** Bind local command previews to the shell behind the displayed pane. */
				[`GET ${RUNS_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const id = request.query.get("pane") ?? "";
						const terminal = request.query.get("terminal");
						if (!PANE_ID.test(id) || !validText(terminal, 1024)) return { kind: "error", status: 400 };
						if (process.env.PI_HERDR_MACHINE?.trim()) return json({ ok: true, runs: [] });
						try {
							const pane = freshPane(await sharedSnapshot(5000), id, terminal);
							const runs = pane ? await recentRuns(pane) : [];
							if (request.query.get("summary") === "1") {
								return json({
									ok: true,
									summary: true,
									runs: runs.map((run, index) => ({
										id: run.id,
										state: run.state,
										uncollected: run.uncollected,
										discarded: run.discarded,
										startedAt: run.startedAt,
										finishedAt: run.finishedAt,
										exitCode: run.exitCode,
										command: index === 0 ? run.command.split("\n", 1)[0].slice(0, 256) : "",
										output: "",
									})),
								});
							}
							return json({ ok: true, runs });
						} catch (error) {
							return json(requestErrorBody(error));
						}
					},
				},
				/** Owner-only failure evidence and linked rechecks for one conversation. */
				[`GET ${RECHECK_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const session = request.query.get("session");
						const conversation = request.query.get("conversation");
						if (!validText(session, 256) || !validText(conversation, 256)) return { kind: "error", status: 400 };
						try {
							return json({ ok: true, cases: await listRechecks({ session, conversation }) });
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				[`POST ${RECHECK_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const data = await request.json(16384).catch(() => null);
						if (!data || typeof data !== "object") return { kind: "error", status: 400 };
						try {
							const value = await ownerRecheck(data as Record<string, unknown>);
							return json({ ok: true, ...("removed" in value ? { removed: value.removed } : { case: value }) });
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				/** A pane's screen text, read-only: `?pane=<pane id>&lines=<n>&source=visible|recent&format=text|ansi`. */
				[`GET ${PANE_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const pane = request.query.get("pane") ?? "";
						if (!PANE_ID.test(pane)) return { kind: "error", status: 400 };
						const terminal = request.query.get("terminal");
						if (terminal !== null && !validText(terminal, 1024)) return { kind: "error", status: 400 };
						const source = request.query.get("source") === "visible" ? "visible" : "recent";
						const ansi = request.query.get("format") === "ansi";
						const asked = Number(request.query.get("lines") ?? "120");
						const lines = Number.isSafeInteger(asked) ? Math.min(1000, Math.max(10, asked)) : 120;
						try {
							if (terminal && !freshPane(await sharedSnapshot(5000), pane, terminal))
								return json({ ok: false, error: `stale pane: ${pane}` });
							const args = ["pane", "read", pane, "--source", source];
							if (source !== "visible") args.push("--lines", String(lines));
							if (ansi) args.push("--format", "ansi");
							const text = await herdr(args, { timeoutMs: 10_000 });
							return json({ ok: true, text: typeof text === "string" ? text : "" });
						} catch (error) {
							return json(requestErrorBody(error));
						}
					},
				},
				/** Type into a Herdr pane from the page: `{ pane, text?, keys? }` (text literal, keys Herdr key names). */
				[`POST ${INPUT_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						let body: unknown;
						try {
							body = await request.json(420_000);
						} catch {
							return { kind: "error", status: 400 };
						}
						const terminal = (body as { terminal?: unknown } | null)?.terminal;
						if (
							!validInput(body) ||
							typeof terminal !== "string" ||
							!terminal.length ||
							terminal.length > 1024 ||
							terminal.includes("\0")
						)
							return { kind: "error", status: 400 };
						try {
							await sendPageInput(body, terminal);
							return json({ ok: true });
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				/** Create a workspace, tab or split pane in Herdr without focusing it. */
				[`POST ${CREATE_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						let body: unknown;
						try {
							body = await request.json();
						} catch {
							return { kind: "error", status: 400 };
						}
						if (!validCreate(body)) return { kind: "error", status: 400 };
						try {
							if (body.kind === "shell") {
								const { value, terminal } = await openShell(
									body.session,
									body.label,
									body.cwd,
									() => body.cwd ?? homedir(),
									body.placement,
								);
								return json({ ok: true, pane: value.pane, ...(terminal ? { terminal } : {}) });
							}
							const run = async () => {
								if (body.kind === "split") {
									const snap = await herdrSnapshot(10_000);
									if (!freshPane(snap, body.pane, body.terminal))
										return json({
											ok: false,
											error: `stale pane: ${body.pane} is not open with that terminal`,
										});
								}
								const result = (await herdr(createArgs(body), { timeoutMs: 10_000 })) as {
									root_pane?: { pane_id?: unknown };
									pane?: { pane_id?: unknown };
								};
								const pane = body.kind === "split" ? result?.pane?.pane_id : result?.root_pane?.pane_id;
								if (typeof pane !== "string" || pane === "")
									return json({ ok: false, error: "Herdr created no pane" });
								return json({ ok: true, pane });
							};
							return body.kind === "split" ? await withPaneLock(body.pane, run) : await run();
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				/** An owner-only, single-use WebSocket URL for a pane's read-only live frames: `{ pane, cols, rows }`. */
				[`POST ${ATTACH_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						let body: unknown;
						try {
							body = await request.json();
						} catch {
							return { kind: "error", status: 400 };
						}
						const attach = validAttach(body);
						if (attach === undefined) return { kind: "error", status: 400 };
						// A socket carries no bearer token: the URL token signs in once, for this socket path alone.
						const principal = ctx.principal as PiRoamPrincipal | undefined;
						const signIn = principal?.kind === "person" ? principal.signIn : undefined;
						if (signIn === undefined) return { kind: "error", status: 403 };
						try {
							const signIns = await ctx.get(SignIns, {});
							const issued = await signIns.urlToken({ signIn, path: attachPath(attach.pane) }, ctx);
							return json({
								ok: true,
								url: `${issued.url}&cols=${attach.cols}&rows=${attach.rows}${attach.terminal ? `&terminal=${encodeURIComponent(attach.terminal)}` : ""}`,
							});
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				/** Focus a workspace, agent or tab in Herdr: `{ workspace }`, `{ agent }` or `{ tab }`. */
				[`POST ${FOCUS_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						let body: unknown;
						try {
							body = await request.json();
						} catch {
							return { kind: "error", status: 400 };
						}
						if (body === null || typeof body !== "object") return { kind: "error", status: 400 };
						const { workspace, agent, tab } = body as { workspace?: unknown; agent?: unknown; tab?: unknown };
						try {
							if (typeof agent === "string" && validAgent(agent)) {
								await herdr(["agent", "focus", agent], { timeoutMs: 10_000 });
								return json({ ok: true, focused: { agent } });
							}
							if (typeof workspace === "string" && WORKSPACE_ID.test(workspace)) {
								await herdr(["workspace", "focus", workspace], { timeoutMs: 10_000 });
								return json({ ok: true, focused: { workspace } });
							}
							if (typeof tab === "string" && TAB_ID.test(tab)) {
								await herdr(["tab", "focus", tab], { timeoutMs: 10_000 });
								return json({ ok: true, focused: { tab } });
							}
							return { kind: "error", status: 400 };
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				/** Rename, move, resize or close in Herdr: `{ action, pane, terminal, ... }`, after a fresh pane check. */
				[`POST ${MANAGE_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						let body: unknown;
						try {
							body = await request.json();
						} catch {
							return { kind: "error", status: 400 };
						}
						if (!validManage(body)) return { kind: "error", status: 400 };
						const result = await manage(body);
						return json(result);
					},
				},
			},
			sockets: {
				[EVENTS_PATH]: async (socket, _request, ctx) => {
					if (!(await watchOwner(socket, ctx))) return;
					const stop = events.watch((signal) => {
						if (socket.readyState !== SOCKET_OPEN) return;
						if (socket.bufferedAmount > 4096) return closeSocket(socket, CLOSE_BACKLOG, "slow");
						socket.send(signal, (error?: Error) => {
							if (error) closeSocket(socket, CLOSE_BACKLOG, "send failed");
						});
					});
					socket.once("close", stop);
				},
				/** Live frames of `pane`, read-only: the URL token signed the upgrade in; the owner check runs again here. */
				[`${ATTACH_PATH}/:pane`]: async (socket, request, ctx) => {
					if (!(await watchOwner(socket, ctx))) return;
					const pane = request.params.pane ?? "";
					if (!PANE_ID.test(pane)) {
						closeSocket(socket, CLOSE_GONE, "gone");
						return;
					}
					const size = parseSize(
						parseSizeParam(request.query.get("cols")),
						parseSizeParam(request.query.get("rows")),
					);
					if (size === undefined) {
						closeSocket(socket, CLOSE_BAD_REQUEST, "bad size");
						return;
					}
					const terminal = request.query.get("terminal");
					if (terminal !== null) {
						const snapshot = await sharedSnapshot(5000).catch(() => undefined);
						if (!snapshot || !freshPane(snapshot, pane, terminal)) {
							closeSocket(socket, CLOSE_GONE, "stale pane");
							return;
						}
					}
					if (socket.readyState === SOCKET_OPEN) observeFrames(socket, pane, size.cols, size.rows);
				},
			},
		});
	});
});
