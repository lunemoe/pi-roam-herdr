// The shell tools' installed names: named under the Herdr tools kind (`zero.herdr.tools`), for the worker facet that
// installs them and the web facet whose cards draw their calls. Data only.

import { agentTool } from "@earendil-works/pi-roam/v1";
import { HerdrToolsKind } from "./contract.ts";

/** `zero__herdr__tools__open`: a new persistent shell. */
export const OPEN_TOOL = agentTool(HerdrToolsKind.name, "open");

/** `zero__herdr__tools__run`: run a command line in a shell. */
export const RUN_TOOL = agentTool(HerdrToolsKind.name, "run");

/** `zero__herdr__tools__send`: type text or keys into a shell. */
export const SEND_TOOL = agentTool(HerdrToolsKind.name, "send");

/** `zero__herdr__tools__read`: read what a shell printed since the last read. */
export const READ_TOOL = agentTool(HerdrToolsKind.name, "read");

/** `zero__herdr__tools__capture`: read a shell's screen. */
export const CAPTURE_TOOL = agentTool(HerdrToolsKind.name, "capture");

/** `zero__herdr__tools__list`: the session's persistent shells. */
export const LIST_TOOL = agentTool(HerdrToolsKind.name, "list");

/** `zero__herdr__tools__close`: close a shell's Herdr pane. */
export const CLOSE_TOOL = agentTool(HerdrToolsKind.name, "close");
