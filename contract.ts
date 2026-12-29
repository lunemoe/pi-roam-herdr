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

/**
 * The Herdr tools' switches, in the order Settings shows them: each the last part of its tool's name. The first seven
 * are the session's own persistent shells (Herdr panes this plugin opens and tags with the session's id); the remaining tools
 * use the session’s own shells and authorized links, subject to the configured collaboration scope.
 */
export const HERDR_SWITCHES = [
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

const HerdrToolsV1 = storedHerdr.thing("tools", toolSwitches(HERDR_SWITCHES_V1, "Herdr tools"));

/** The version 2 switch schemas: every switch including `delivery`, and the switches off. */
export const HerdrSwitchesV2 = switchSchemas(HERDR_SWITCHES);

/**
 * The Herdr tools (`zero.herdr.tools`): one switch per tool, seeded in Pi with every tool on. Version 2 widens the
 * `disabled` state, the `switchTool` method and the make input with the `delivery` switch; the stored data is the
 * same shape (a list of switch names), so it carries over without a data migration.
 */
export const HerdrToolsKind = HerdrToolsV1.evolve(
	(e) =>
		e
			.state("disabled", HerdrSwitchesV2.Disabled)
			.method("switchTool", obj({ tool: HerdrSwitchesV2.Tool, on: bool() }), HerdrSwitchesV2.Disabled),
	{ input: obj({ disabled: HerdrSwitchesV2.Disabled }) },
);

/** The switches off of a stored list, kept to the switches version 2 knows (an older list holds only version 1 names). */
export function migrateSwitches(old: unknown): string[] {
	if (!Array.isArray(old)) return [];
	const known = new Set<string>([...HERDR_SWITCHES, "manage"]);
	return old.filter((name): name is string => typeof name === "string" && known.has(name));
}

/** Options of the switches value per thing, version 2 (see `switchesValue` for version 1). */
export const HerdrSwitchesOptions = {
	version: 2,
	schema: HerdrSwitchesV2.Disabled,
	empty: [] as string[],
	migrate: migrateSwitches,
};
