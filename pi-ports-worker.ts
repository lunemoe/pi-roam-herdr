// Agent-bounded Pi Ports previews from a session worker. Everything goes through the official PortsKind contract as the
// session's agents (Use tick, machine rule and the port forwards agent switches), never as the owner and never public:
// a switch off, a missing Use, another machine or an existing forward is refused honestly.

import { type Context, idOf, ThingsList, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type Forward, PortsKind } from "@earendil-works/pi-roam/v1/ports";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { getThingWith } from "@earendil-works/pi-roam/v1/worker/harness";

/** This device's thing id when the session's agents may work on it at `session`; undefined otherwise. */
export async function workerLocalDevice(context: Context, session: string): Promise<string | undefined> {
	return chord(async (ctx) => {
		const listed = await ctx.get(ThingsList, {
			workspace: session as WorkspaceId,
			kind: ThisDevice.name,
			from: "",
		});
		const watch = await listed.list.watch(ctx);
		let rows: {
			readonly hidden?: boolean;
			readonly thing: string;
			readonly kind?: string;
			readonly ticks?: readonly string[];
			readonly available?: boolean;
			readonly letIn?: boolean;
		}[] = [];
		try {
			const value = watch.value as unknown;
			rows = Array.isArray(value)
				? (value as typeof rows)
				: ((value as { rows?: typeof rows } | undefined)?.rows ?? []);
		} finally {
			await watch.stop();
		}
		const row = rows.findLast(
			(row) =>
				row.hidden !== true &&
				row.available !== false &&
				row.letIn !== false &&
				row.kind === ThisDevice.name &&
				row.ticks?.includes("work") === true,
		);
		return row?.thing;
	}, context);
}

/** Runs `task` with the session's effective port forwards Use reference (agent principal, never owner). */
async function withPortUse<T>(
	context: Context,
	session: string,
	task: (ports: {
		use: Awaited<ReturnType<typeof getThingWith<typeof PortsKind, "use">>>;
		ctx: Context;
		off: readonly string[];
	}) => Promise<T>,
): Promise<T> {
	return chord(async (ctx) => {
		const listed = await ctx.get(ThingsList, {
			workspace: session as WorkspaceId,
			kind: PortsKind.name,
			from: "",
		});
		const watch = await listed.list.watch(ctx);
		let rows: { readonly hidden?: boolean; readonly thing: string }[] = [];
		try {
			const value = watch.value as unknown;
			rows = Array.isArray(value)
				? (value as typeof rows)
				: ((value as { rows?: typeof rows } | undefined)?.rows ?? []);
		} finally {
			await watch.stop();
		}
		const nearest = rows.findLast((row) => row.hidden !== true && idOf(PortsKind, row as never) !== undefined);
		const portsThing = nearest === undefined ? undefined : idOf(PortsKind, nearest as never);
		if (portsThing === undefined)
			throw new Error(
				"Pi Ports is not available in this session: ask the owner to grant Port forwards access to this session.",
			);
		const use = await getThingWith(PortsKind, portsThing, "use", ctx);
		const off: readonly string[] = use.disabled.value;
		return task({ use, ctx, off });
	}, context);
}

/**
 * Opens a private preview for verified `port` as the session's agents. Refuses a switched-off list/open tool, an
 * existing forward (so a manual one is never modified), and the carrier's real refusal (Radius sign-in / remote access).
 */
export async function workerOpenPortPreview(
	context: Context,
	session: string,
	machine: MachineId,
	conversation: ConversationKey,
	port: number,
	name: string,
): Promise<Forward> {
	return withPortUse(context, session, async ({ use, ctx, off }) => {
		if (off.includes("list"))
			throw new Error("Pi Ports list is switched off for agents here; cannot check existing forwards safely.");
		if (off.includes("open")) throw new Error("Pi Ports open is switched off for agents here.");
		const current = await use.forwardsOn({ machine }, ctx);
		const existing = current.forwards.find((forward) => forward.port === port);
		if (existing !== undefined)
			throw new Error(
				`Port ${port} already has a Pi Ports forward "${existing.name || existing.forward}"; manage it in Port forwards settings.`,
			);
		return use.forwardPort(
			{
				machine,
				conversation,
				port,
				name: name.slice(0, 40),
				public: false,
			},
			ctx,
		);
	});
}

/**
 * Closes the private preview of `port` as the session's agents. When the list switch is on, checks that the forward is
 * still the one this service recorded before closing; answers whether Pi Ports had a forward at all.
 */
export async function workerClosePortPreview(
	context: Context,
	session: string,
	machine: MachineId,
	port: number,
	recordedForwardId?: string,
): Promise<{ readonly closed: Forward | null }> {
	return withPortUse(context, session, async ({ use, ctx, off }) => {
		if (off.includes("close")) throw new Error("Pi Ports close is switched off for agents here.");
		if (!off.includes("list")) {
			const current = await use.forwardsOn({ machine }, ctx);
			const found = current.forwards.find((forward) => forward.port === port);
			if (found === undefined) return { closed: null };
			if (recordedForwardId !== undefined && found.forward !== recordedForwardId)
				throw new Error(
					"The forward for this port was changed outside this service; manage it in Port forwards settings.",
				);
		}
		return { closed: await use.closePort({ machine, port }, ctx) };
	});
}
