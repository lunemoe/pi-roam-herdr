// The Herdr plugin's contract: the agent tools kind (`zero.herdr.tools`), one switch per tool. Data only: every facet
// imports it.

import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { storedHerdr } from "./compat.ts";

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

/** The Herdr tools (`zero.herdr.tools`): one switch per tool, seeded in Pi with every tool on. */
export const HerdrToolsKind = storedHerdr.thing("tools", toolSwitches(HERDR_SWITCHES, "Herdr tools"));
