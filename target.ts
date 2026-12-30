// Resolves which Herdr target one conversation's tool call may use. Local conversations use local Herdr (or an
// explicit deployment-wide PI_HERDR_MACHINE), a remote Pi machine needs Work for the agents and an explicit owner
// mapping to a saved, enabled Herdr profile, and nothing falls back to guesses, labels or a different machine.
import type { Context } from "@earendil-works/pi-roam/v1";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import type { ConversationId } from "@earendil-works/pi-roam/v1/worker";
import type { HerdrTarget } from "./herdr-scope.ts";
import {
	findSavedMachine,
	listSavedHerdrMachines,
	localTarget,
	mappedTarget,
	readRemoteMap,
	verifyMappedProfile,
} from "./remote-map.ts";

export type MachineAccess = "local" | "remote" | "none";
export type MachineAccessAnswer = MachineAccess | boolean;
export type MachineAccessOf = (location: Location, context: Context) => Promise<MachineAccessAnswer>;
export type LocationOf = (conversation: ConversationId, context: Context) => Promise<Location | undefined>;

function fail(message: string): never {
	throw new Error(message.startsWith("herdr:") ? message : `herdr: ${message}`);
}

/** Resolves and verifies the Herdr target for `location`; `access` undefined keeps unit-level local behavior. */
export async function resolveHerdrTarget(
	location: Location | undefined,
	access: MachineAccessAnswer | undefined,
	env: NodeJS.ProcessEnv = process.env,
): Promise<HerdrTarget> {
	const legacy = env.PI_HERDR_MACHINE?.trim();
	const answer: MachineAccess | undefined =
		access === undefined ? undefined : access === true ? "local" : access === false ? "remote" : access;
	if (answer === "none")
		fail(
			location
				? `agents do not have Work on Pi machine ${location.machine}, so its Herdr tools are refused`
				: "this conversation is not allowed to use Herdr here",
		);
	if (location === undefined) {
		if (legacy) {
			const saved = findSavedMachine(await listSavedHerdrMachines(env), legacy);
			return localTarget(null, { profile: saved.id, label: saved.label }, env);
		}
		return localTarget(null, undefined, env);
	}
	// Unit calls without a machine resolver behave as local calls; the production worker always passes one.
	const resolved = answer ?? "local";
	const mappings = await readRemoteMap(env);
	const mapping = mappings.find((row) => row.machine === location.machine);
	if (resolved === "local") {
		if (mapping)
			fail(
				`Pi machine ${location.machine} is marked as This device but mapped to a remote Herdr connection; remove the mapping instead of mixing local and remote terminals`,
			);
		if (legacy) {
			const saved = findSavedMachine(await listSavedHerdrMachines(env), legacy);
			return localTarget(location.machine, { profile: saved.id, label: saved.label }, env);
		}
		return localTarget(location.machine, undefined, env);
	}
	if (!mapping)
		fail(
			`this conversation works on another machine (${location.machine}) that has no configured Herdr remote connection mapping. Ask the owner to map it explicitly in Herdr settings; this plugin does not guess by hostname or label, change SSH settings or reconnect`,
		);
	const saved = await verifyMappedProfile(mapping.profile, env);
	return mappedTarget(location.machine, saved.id, saved.label, env);
}
