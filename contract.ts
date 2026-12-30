// The Herdr plugin's contract: the agent tools kind (`zero.herdr.tools`), one switch per tool. Data only: every facet
// imports it.

import { bool, obj } from "@earendil-works/pi-roam/v1";
import { switchSchemas, toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { storedHerdr } from "./compat.ts";

/**
 * The Herdr tools' switches in version 1 of the kind, in the order Settings showed them. Version 2 adds `delivery`
 * after `prompt`; stored switch lists and the kind's own input move with `HerdrToolsKind`'s version 2.
 */
export const HERDR_SWITCHES_V1 = [
	"open",
	"run",
	"send",
	"read",
	"capture",
	"list",
	"close",
	"tree",
	"peek",
	"prompt",
	"wait",
	"focus",
] as const;

/** The version 2 switches (before dev services): the order Settings showed them. */
export const HERDR_SWITCHES_V2 = [
	"open",
	"run",
	"send",
	"read",
	"capture",
	"list",
	"close",
	"tree",
	"peek",
	"prompt",
	"delivery",
	"wait",
	"focus",
] as const;

/**
 * The Herdr tools' switches, in the order Settings shows them: each the last part of its tool's name. The first seven
 * are the session's own persistent shells (Herdr panes this plugin opens and tags with the session's id); the remaining
 * tools use the session’s own shells and authorized links, subject to the configured collaboration scope. `service`
 * manages this session's resident dev services and private previews; it is off by default until the owner turns it on.
 */
export const HERDR_SWITCHES = [...HERDR_SWITCHES_V2, "service"] as const;

const HerdrToolsV1 = storedHerdr.thing("tools", toolSwitches(HERDR_SWITCHES_V1, "Herdr tools"));

/** The version 2 switch schemas: every switch including `delivery`, and the switches off. */
export const HerdrSwitchesV2 = switchSchemas(HERDR_SWITCHES_V2);

/**
 * The Herdr tools (`zero.herdr.tools`) at version 2: every tool on by default, including `delivery`.
 */
export const HerdrToolsV2 = HerdrToolsV1.evolve(
	(e) =>
		e
			.state("disabled", HerdrSwitchesV2.Disabled)
			.method("switchTool", obj({ tool: HerdrSwitchesV2.Tool, on: bool() }), HerdrSwitchesV2.Disabled),
	{ input: obj({ disabled: HerdrSwitchesV2.Disabled }) },
);

/** The version 3 switch schemas: every switch including `service`, and the switches off. */
export const HerdrSwitchesV3 = switchSchemas(HERDR_SWITCHES);

/**
 * The Herdr tools (`zero.herdr.tools`): one switch per tool. Version 3 adds `service`, which is off by default
 * (the seed's input and a fresh value disable it; stored version 2 values migrate by adding it to their disabled list
 * while keeping every earlier choice). The stored data shape is still a list of switch names.
 */
export const HerdrToolsKind = HerdrToolsV2.evolve(
	(e) =>
		e
			.state("disabled", HerdrSwitchesV3.Disabled)
			.method("switchTool", obj({ tool: HerdrSwitchesV3.Tool, on: bool() }), HerdrSwitchesV3.Disabled),
	{
		input: obj({ disabled: HerdrSwitchesV3.Disabled }),
		seed: { name: "Herdr tools", input: { disabled: ["service"] } },
	},
);

/** The switches off of a stored list, kept to the switches version 3 knows (an older list holds only older names). */
export function migrateSwitches(old: unknown): string[] {
	if (!Array.isArray(old)) return [];
	const known = new Set<string>([...HERDR_SWITCHES, "manage"]);
	return old.filter((name): name is string => typeof name === "string" && known.has(name));
}

/**
 * Version 2 to version 3: keep the owner's disabled switches and add `service` (new tools start off until enabled).
 */
export function migrateSwitchesV3(old: unknown): string[] {
	const kept = migrateSwitches(old);
	return kept.includes("service") ? kept : [...kept, "service"];
}

/** Options of the switches value per thing, version 3 (see `switchesValue` for version 1). */
export const HerdrSwitchesOptions = {
	version: 3,
	schema: HerdrSwitchesV3.Disabled,
	empty: ["service"] as string[],
	migrate: migrateSwitchesV3,
};
