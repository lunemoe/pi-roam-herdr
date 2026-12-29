// Pi Ports integration through the official built-in contracts only. Nothing here fakes a carrier or an address: the
// methods are called as the signed-in owner's server context, so Pi Ports' own owner check, machine rule and carrier
// (Radius sign-in and remote access for This device) decide whether a private preview can be opened.

import {
	type Ctx,
	idOf,
	type PiRoamPrincipal,
	type ThingId,
	ThingsList,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { type Forward, type ForwardId, ForwardsOn, type PortsId, PortsKind } from "@earendil-works/pi-roam/v1/ports";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";

type PortsPlace = {
	readonly workspace: WorkspaceId;
	readonly portsThing: ThingId;
	readonly device: MachineId;
};

/** Finds the port forwards thing in effect at the session or Pi place, and This device's machine id. */
async function portsPlace(ctx: Ctx<PiRoamPrincipal>, session: string): Promise<PortsPlace> {
	const things = await ctx.get(Things, {});
	let pi: WorkspaceId;
	try {
		pi = await things.pi({}, ctx);
	} catch (error) {
		throw new Error(`Pi Ports is not reachable: ${error instanceof Error ? error.message : String(error)}`);
	}
	const places: WorkspaceId[] = [];
	if (typeof session === "string" && session.length > 0 && session.length <= 128) places.push(session as WorkspaceId);
	if (!places.includes(pi)) places.push(pi);
	let lastError = "no port forwards thing is in effect here";
	for (const workspace of places) {
		try {
			const listed = await ctx.get(ThingsList, { workspace, kind: PortsKind.name, from: "" });
			const watch = await listed.list.watch(ctx);
			let rows: { readonly hidden?: boolean; readonly thing: string; readonly kind?: string }[] = [];
			try {
				const value = watch.value as unknown;
				rows = Array.isArray(value)
					? (value as typeof rows)
					: ((value as { rows?: typeof rows } | undefined)?.rows ?? []);
			} finally {
				await watch.stop();
			}
			const nearest = rows.findLast((row) => row.hidden !== true && idOf(PortsKind, row as never) !== undefined);
			if (nearest === undefined) continue;
			const device = (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value as MachineId;
			return { workspace, portsThing: nearest.thing as ThingId, device };
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		}
	}
	throw new Error(`Pi Ports is not available here: ${lastError}`);
}

/** Runs `task` with the effective PortsKind reference as the caller, releasing it afterwards. */
async function withPortsKind<T>(
	ctx: Ctx<PiRoamPrincipal>,
	session: string,
	task: (ports: {
		ref: Awaited<ReturnType<typeof ctx.get<typeof PortsKind.contract>>>;
		place: PortsPlace;
	}) => Promise<T>,
): Promise<T> {
	const place = await portsPlace(ctx, session);
	const ref = await ctx.get(PortsKind.contract, { workspace: place.workspace, thing: place.portsThing });
	try {
		return await task({ ref, place });
	} finally {
		ref.release();
	}
}

/** The machine's current forwards as Pi Ports lists them (the owner's Read on the thing backs this). */
export async function readPortPreviews(
	ctx: Ctx<PiRoamPrincipal>,
	session: string,
): Promise<{ readonly forwards: readonly Forward[]; readonly workspace: WorkspaceId }> {
	const place = await portsPlace(ctx, session);
	const ref = await ctx.get(ForwardsOn, {
		workspace: place.workspace,
		forwards: place.portsThing as PortsId,
		machine: place.device,
	});
	try {
		const watch = await ref.forwards.watch(ctx);
		try {
			const value = watch.value as unknown;
			const rows = Array.isArray(value)
				? (value as readonly Forward[])
				: ((value as { rows?: readonly Forward[] } | undefined)?.rows ?? []);
			return { forwards: rows, workspace: place.workspace };
		} finally {
			await watch.stop();
		}
	} finally {
		ref.release();
	}
}

/** The port's current forward, if any; an unreadable list refuses rather than risk changing an existing forward. */
export async function existingForward(
	ctx: Ctx<PiRoamPrincipal>,
	session: string,
	port: number,
): Promise<Forward | undefined> {
	const { forwards } = await readPortPreviews(ctx, session);
	return forwards.find((forward) => forward.port === port);
}

/**
 * Opens a private preview for `port` through Pi Ports' official method as the owner. Refuses when the port already
 * has a forward (opening would modify its name) so a manual forward is never taken over. The returned address may be
 * null until the carrier (Radius relay) knows it.
 */
export async function openPortPreview(
	ctx: Ctx<PiRoamPrincipal>,
	session: string,
	port: number,
	name: string,
): Promise<Forward> {
	// Check first: Pi Ports keeps one forward per port and opening an existing port applies the given name.
	const preexisting = await existingForward(ctx, session, port);
	if (preexisting !== undefined)
		throw new Error(
			`Port ${port} already has a Pi Ports forward "${preexisting.name || preexisting.forward}"; manage it in Port forwards settings.`,
		);
	return withPortsKind(ctx, session, async ({ ref, place }) => {
		if (ref.open === undefined)
			throw new Error("Pi Ports does not give this account permission to open a forward here.");
		return ref.open(
			{
				machine: place.device,
				port,
				name: name.slice(0, 40),
				public: false,
			},
			ctx,
		);
	});
}

/** Closes the exact forward this plugin opened; safe for one already gone. */
export async function closePortPreview(ctx: Ctx<PiRoamPrincipal>, session: string, forward: ForwardId): Promise<void> {
	await withPortsKind(ctx, session, async ({ ref, place }) => {
		if (ref.close === undefined)
			throw new Error("Pi Ports does not give this account permission to close a forward here.");
		await ref.close({ machine: place.device, forward }, ctx);
	});
}
