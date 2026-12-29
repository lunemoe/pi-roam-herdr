// The owner-only HTTP logic for managed dev services: validation, fresh Herdr shell checks, service locks, the
// Pi Ports preview calls, and truthful state rows. Routes in server.ts check the owner before calling here.

import type { Ctx, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import type { ForwardId } from "@earendil-works/pi-roam/v1/ports";
import { type HerdrPane, sharedSnapshot } from "./herdr-cli.ts";
import { sendPaneInput } from "./pane-input.ts";
import { closePortPreview, openPortPreview, readPortPreviews } from "./pi-ports.ts";
import { runCommand, shellDirectory } from "./runner.ts";
import type { ServiceView } from "./service-types.ts";
import {
	clearServiceForward,
	createServiceRecord,
	existingServicesDirectory,
	forgetService,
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
import { isShellName } from "./shell.ts";
import { withShellOpenLock } from "./shell-open-lock.ts";

type Json = Record<string, unknown>;

const localOnly = () => !process.env.PI_HERDR_MACHINE?.trim();
const text = (value: unknown, max: number): string | undefined =>
	typeof value === "string" && value.length > 0 && value.length <= max && !value.includes("\0") ? value : undefined;

async function shellPane(session: string, shell: string): Promise<HerdrPane> {
	const snapshot = await sharedSnapshot(5000);
	const matches = (snapshot.panes ?? []).filter(
		(pane) => pane.tokens?.pi_roam_session === session && pane.tokens?.pi_roam_shell === shell,
	);
	if (matches.length === 0) throw new Error(`This Pi session has no live shell named "${shell}".`);
	if (matches.length > 1) throw new Error(`The shell name "${shell}" is ambiguous in Herdr.`);
	const pane = matches[0]!;
	if (!pane.terminal_id) throw new Error("Herdr did not give this shell a stable terminal ID.");
	return pane;
}

function locked<T>(root: string, task: () => Promise<T>): Promise<T> {
	return withShellOpenLock(`services/${root}`, task);
}

function runnerFor(pane: HerdrPane, session: string, shell: string): LaunchRunner {
	const terminal = pane.terminal_id;
	if (!terminal) throw new Error("Herdr did not give this shell a stable terminal ID.");
	return async (command, timeoutMs) => {
		const root = await shellDirectory(pane);
		const result = await runCommand(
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
		return result;
	};
}

function failure(error: unknown): { ok: false; error: string } {
	return { ok: false, error: error instanceof Error ? error.message : String(error) };
}

/** Adds whether the recorded shell pane is still open with the same terminal. */
async function withAttachment(record: ServiceRecord, view: ServiceView): Promise<ServiceView> {
	if (process.env.PI_HERDR_MACHINE?.trim()) return { ...view, detached: true };
	const snapshot = await sharedSnapshot(5000).catch(() => undefined);
	const attached = snapshot?.panes?.some((pane) => pane.terminal_id === record.terminal) === true;
	return { ...view, detached: !attached };
}

async function attachView(root: string, record: ServiceRecord, view: ServiceView): Promise<ServiceView> {
	// Callers that mutate a service already hold its lock; marking ready is a single atomic record update.
	if (view.state === "running" && record.readyAt === undefined) await markServiceReady(root, record.id);
	return withAttachment(record, view);
}

/** GET services for one Pi session: all stored services, their live status and verified ports. */
export async function listServices(ctx: Ctx<PiRoamPrincipal>, sessionInput: unknown): Promise<Json> {
	const session = text(sessionInput, 128);
	if (session === undefined) return failure(new Error("Invalid session"));
	if (!localOnly()) return { ok: true, local: false, supported: false, services: [] };
	const root = await existingServicesDirectory(session);
	if (root === undefined) return { ok: true, local: true, supported: process.platform === "linux", services: [] };
	const records = await readServiceRecords(root);
	const snapshot = await sharedSnapshot(5000).catch(() => undefined);
	const attached = new Set(
		snapshot?.panes
			?.filter((pane) => pane.tokens?.pi_roam_session === session && pane.terminal_id)
			.map((pane) => pane.terminal_id as string) ?? [],
	);
	const services: ServiceView[] = [];
	for (const record of records) {
		let view = await inspectService(root, record, { attached: attached.has(record.terminal) });
		if (view.state === "running" && record.readyAt === undefined) {
			await locked(root, () => markServiceReady(root, record.id));
			view = await inspectService(root, record, { attached: attached.has(record.terminal) });
		}
		services.push(view);
	}
	// Refresh an attached forward's address (or drop an attachment closed in Pi Ports settings). Failures keep the
	// stored attachment: an unreachable Pi Ports must not erase what the owner already attached.
	if (records.some((record) => record.forward !== undefined)) {
		try {
			const { forwards } = await readPortPreviews(ctx, session);
			for (const record of records) {
				const attached = record.forward;
				if (!attached) continue;
				const live = forwards.find((forward) => forward.forward === attached.id);
				const index = services.findIndex((view) => view.id === record.id);
				if (live === undefined) {
					await locked(root, () => clearServiceForward(root, record.id)).catch(() => {});
					if (index >= 0) {
						const { forward: _removed, ...withoutForward } = services[index]!;
						services[index] = withoutForward;
					}
					continue;
				}
				const updated = {
					...attached,
					name: live.name,
					public: live.public,
					url: live.url,
					publicUrl: live.publicUrl,
				};
				if (
					updated.name !== attached.name ||
					updated.public !== attached.public ||
					updated.url !== attached.url ||
					updated.publicUrl !== attached.publicUrl
				) {
					await locked(root, async () => {
						const fresh = await readServiceRecord(root, record.id);
						if (fresh.forward?.id === updated.id) {
							fresh.forward = updated;
							await writeServiceRecord(root, fresh);
						}
					}).catch(() => {});
					if (index >= 0) services[index] = { ...services[index]!, forward: updated };
				}
			}
		} catch {
			// The stored attachment stays visible when Pi Ports cannot be read now.
		}
	}
	return { ok: true, local: true, supported: process.platform === "linux", services };
}

/** GET the tail of one service's log, bound to its session and shell name. */
export async function serviceLog(query: { session: unknown; shell: unknown; id: unknown }): Promise<Json> {
	const session = text(query.session, 128);
	const shell = typeof query.shell === "string" && isShellName(query.shell) ? query.shell : undefined;
	const id = typeof query.id === "string" && SERVICE_ID.test(query.id) ? query.id : undefined;
	if (session === undefined || shell === undefined || id === undefined)
		return failure(new Error("Invalid service log request"));
	const root = await existingServicesDirectory(session);
	if (root === undefined) return failure(new Error("No such service"));
	try {
		const record = await readServiceRecord(root, id);
		if (record.session !== session || record.shell !== shell) return failure(new Error("No such service"));
		const { log, skipped } = await readServiceLog(root, record);
		return { ok: true, log, skipped };
	} catch (error) {
		return failure(error);
	}
}

/** POST services: start, stop, restart, preview-open, preview-close, forget. */
export async function serviceAction(ctx: Ctx<PiRoamPrincipal>, body: Json): Promise<Json> {
	const session = text(body.session, 128);
	const shell = typeof body.shell === "string" && isShellName(body.shell) ? body.shell : undefined;
	if (session === undefined || shell === undefined) return failure(new Error("Invalid session or shell"));
	try {
		switch (body.action) {
			case "start":
				return await startAction(body, session, shell);
			case "stop":
				return await stopAction(body, session, shell);
			case "restart":
				return await restartAction(body, session, shell);
			case "preview-open":
				return await previewOpenAction(ctx, body, session, shell);
			case "preview-close":
				return await previewCloseAction(ctx, body, session, shell);
			case "forget":
				return await forgetAction(body, session, shell);
			default:
				return failure(new Error("Unknown service action"));
		}
	} catch (error) {
		return failure(error);
	}
}

function serviceId(value: unknown): string {
	if (typeof value !== "string" || !SERVICE_ID.test(value)) throw new Error("Invalid service ID");
	return value;
}

async function startAction(body: Json, session: string, shell: string): Promise<Json> {
	if (!localOnly()) return failure(new Error("Managed dev services are available for local Herdr shells only."));
	if (process.platform !== "linux")
		return failure(new Error("Managed dev services and verified ports require Linux /proc."));
	const id = body.id === undefined ? undefined : serviceId(body.id);
	const pane = await shellPane(session, shell);
	const root = await servicesDirectory(session);
	return locked(root, async () => {
		// Re-read the fresh pane and idle state inside the service lock so two starts cannot race.
		const fresh = await shellPane(session, shell);
		if (fresh.terminal_id !== pane.terminal_id) throw new Error("The shell changed while starting the service.");
		await requireIdleShell(fresh.pane_id);
		if (id !== undefined) {
			const existing = await readServiceRecord(root, id);
			if (existing.session !== session || existing.shell !== shell) throw new Error("No such service");
			if (existing.terminal !== fresh.terminal_id)
				throw new Error("The original Herdr shell is gone; start a new service in a live shell.");
			const view = await inspectService(root, existing, { attached: true });
			if (view.state === "running" || view.state === "starting" || view.state === "unhealthy")
				throw new Error("The service is already running; use restart or stop.");
			if (view.state === "unknown") throw new Error(view.reason ?? "Cannot verify the service process.");
			try {
				const { record, view: after } = await launchService(root, existing, runnerFor(fresh, session, shell));
				return { ok: true, service: await attachView(root, record, after) };
			} catch (error) {
				existing.launchError = error instanceof Error ? error.message : String(error);
				await writeServiceRecord(root, existing);
				return failure(error);
			}
		}
		const definition = validNewService(body);
		if (definition === undefined)
			return failure(new Error("Give the service a name, a command, and valid optional port and health path."));
		const cwdInput = body.cwd === undefined || body.cwd === "" ? fresh.foreground_cwd || fresh.cwd || "" : body.cwd;
		const cwd = await validServiceCwd(cwdInput);
		if (cwd === undefined) throw new Error("The service folder must be an absolute existing directory.");
		const identity: ServiceIdentity = {
			session,
			shell,
			pane: fresh.pane_id,
			terminal: fresh.terminal_id!,
			cwd,
		};
		const record = await createServiceRecord(root, identity, definition);
		try {
			const { record: started, view } = await launchService(root, record, runnerFor(fresh, session, shell));
			return { ok: true, service: await attachView(root, started, view) };
		} catch (error) {
			record.launchError = error instanceof Error ? error.message : String(error);
			await writeServiceRecord(root, record);
			return failure(error);
		}
	});
}

async function stopAction(body: Json, session: string, shell: string): Promise<Json> {
	const id = serviceId(body.id);
	const root = await existingServicesDirectory(session);
	if (root === undefined) return failure(new Error("No such service"));
	return locked(root, async () => {
		const record = await readServiceRecord(root, id);
		if (record.session !== session || record.shell !== shell) throw new Error("No such service");
		const view = await stopService(root, record);
		const fresh = await readServiceRecord(root, id);
		return { ok: true, service: await attachView(root, fresh, view) };
	});
}

async function restartAction(body: Json, session: string, shell: string): Promise<Json> {
	if (!localOnly()) return failure(new Error("Managed dev services are available for local Herdr shells only."));
	if (process.platform !== "linux")
		return failure(new Error("Managed dev services and verified ports require Linux /proc."));
	const id = serviceId(body.id);
	const root = await existingServicesDirectory(session);
	if (root === undefined) return failure(new Error("No such service"));
	const pane = await shellPane(session, shell);
	return locked(root, async () => {
		const record = await readServiceRecord(root, id);
		if (record.session !== session || record.shell !== shell) throw new Error("No such service");
		if (record.terminal !== pane.terminal_id)
			throw new Error("The original Herdr shell is gone; start a new service in a live shell.");
		const fresh = await shellPane(session, shell);
		if (fresh.terminal_id !== pane.terminal_id) throw new Error("The shell changed while restarting the service.");
		// Check the shell is idle before stopping: never stop a working service and then fail to relaunch it.
		await requireIdleShell(fresh.pane_id);
		try {
			const { record: next, view } = await restartService(root, record, runnerFor(fresh, session, shell));
			return { ok: true, service: await attachView(root, next, view) };
		} catch (error) {
			const latest = await readServiceRecord(root, id).catch(() => record);
			latest.launchError = error instanceof Error ? error.message : String(error);
			await writeServiceRecord(root, latest).catch(() => {});
			return failure(error);
		}
	});
}

async function previewOpenAction(ctx: Ctx<PiRoamPrincipal>, body: Json, session: string, shell: string): Promise<Json> {
	const id = serviceId(body.id);
	const rawPort = typeof body.port === "string" ? Number(body.port) : body.port;
	if (typeof rawPort !== "number" || !Number.isSafeInteger(rawPort) || rawPort < 1 || rawPort > 65535)
		throw new Error("Invalid port");
	const port = rawPort;
	const root = await existingServicesDirectory(session);
	if (root === undefined) return failure(new Error("No such service"));
	return locked(root, async () => {
		const record = await readServiceRecord(root, id);
		if (record.session !== session || record.shell !== shell) throw new Error("No such service");
		const view = await inspectService(root, record, { attached: true });
		if (record.forward) throw new Error("This service already has a Pi Ports preview; detach it first.");
		if (view.state !== "running")
			throw new Error(`The service is ${view.state}; a preview can attach only while it is running and ready.`);
		if (!view.verifiedPorts.includes(port))
			throw new Error(
				`Port ${port} is not a verified listening port of this service; only sockets owned by its process group can be attached.`,
			);
		const forward = await openPortPreview(ctx, session, port, record.name);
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
		return { ok: true, service: await withAttachment(saved, after) };
	});
}

async function previewCloseAction(
	ctx: Ctx<PiRoamPrincipal>,
	body: Json,
	session: string,
	shell: string,
): Promise<Json> {
	const id = serviceId(body.id);
	const root = await existingServicesDirectory(session);
	if (root === undefined) return failure(new Error("No such service"));
	return locked(root, async () => {
		const record = await readServiceRecord(root, id);
		if (record.session !== session || record.shell !== shell) throw new Error("No such service");
		if (!record.forward) throw new Error("This service has no Pi Ports preview attached.");
		await closePortPreview(ctx, session, record.forward.id as ForwardId);
		const saved = await clearServiceForward(root, id);
		const view = await inspectService(root, saved, { attached: true });
		return { ok: true, service: await withAttachment(saved, view) };
	});
}

async function forgetAction(body: Json, session: string, shell: string): Promise<Json> {
	const id = serviceId(body.id);
	const root = await existingServicesDirectory(session);
	if (root === undefined) return failure(new Error("No such service"));
	return locked(root, async () => {
		const record = await readServiceRecord(root, id);
		if (record.session !== session || record.shell !== shell) throw new Error("No such service");
		await forgetService(root, record);
		return { ok: true, forgotten: id };
	});
}
