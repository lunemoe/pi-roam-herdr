// What a Herdr shell tool's card reads from a call: its short line ("run build: npm test") and the shell it used.
// Both are a model's or a stored result's data: checked before they are read.

import { checkValue, type JsonObject, type JsonValue, obj, type Static, str } from "@earendil-works/pi-roam/v1";
import type { CardArgs } from "@earendil-works/pi-roam/v1/web/transcript";
import { CAPTURE_TOOL, CLOSE_TOOL, LIST_TOOL, OPEN_TOOL, READ_TOOL, RUN_TOOL, SEND_TOOL } from "./tool-names.ts";

/**
 * The shell a call used: its link target (the stable terminal id, or the pane id when Herdr gave none), its pane id and
 * its shell name. What the open, run, send, read and capture tools keep as a script's call's subject (and a call's
 * details), so its card links to the pane also after the script settled.
 */
export const HerdrSubject = obj({
	terminal: str({ min: 1, max: 128 }),
	pane: str({ min: 1, max: 128 }),
	shell: str({ min: 1, max: 32 }),
});

/** The shell a call used (see `HerdrSubject`). */
export type HerdrSubject = Static<typeof HerdrSubject>;

/** The details a shell tool keeps for its card: the stable terminal id, falling back to the pane id. */
export function herdrDetails(
	pane: { readonly pane_id: string; readonly terminal_id?: string },
	shell: string,
): HerdrSubject {
	return { terminal: pane.terminal_id || pane.pane_id, pane: pane.pane_id, shell };
}

/** A call's line from its arguments. */
export type LineOf = (args: JsonObject) => string;

/** Each shell tool's line, by its name. */
export const CALL_LINES = {
	[OPEN_TOOL]: (args) => `open${prefixed(" ", args.name)}${prefixed(": ", args.cwd)}`,
	[RUN_TOOL]: (args) => `run ${shellOf(args)}${prefixed(": ", args.command)}`,
	[SEND_TOOL]: (args) => `send ${shellOf(args)}: ${sentOf(args)}`,
	[READ_TOOL]: (args) => `read ${shellOf(args)}`,
	[CAPTURE_TOOL]: (args) => `capture ${shellOf(args)}`,
	[LIST_TOOL]: () => "list",
	[CLOSE_TOOL]: (args) => `close ${shellOf(args)}`,
} as const satisfies Record<string, LineOf>;

/** A call's line: from its arguments when whole, or when a cut left them whole JSON; else as with none. */
export function callLine(line: LineOf, args: CardArgs): string {
	return line(args.kind === "object" ? args.value : (parsedCut(args.text) ?? {}));
}

/**
 * The shell a call's details or subject name (a stored result's or a model's data: checked against `HerdrSubject`), if
 * they name one.
 */
export function usedHerdr(value: JsonValue | undefined): HerdrSubject | undefined {
	return checkValue(HerdrSubject, value) === undefined ? (value as HerdrSubject) : undefined;
}

/** A cut argument text as an object, when the cut left it whole JSON. */
function parsedCut(text: string): JsonObject | undefined {
	try {
		const value: unknown = JSON.parse(text);
		// Parsed JSON: an object is a `JsonObject`.
		return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : undefined;
	} catch {
		return undefined;
	}
}

/** `value` after `prefix` when it is text, else nothing. */
function prefixed(prefix: string, value: JsonValue | undefined): string {
	return typeof value === "string" ? `${prefix}${value}` : "";
}

/** The shell a call names, as written; `?` when the arguments don't say. */
function shellOf(args: JsonObject): string {
	return typeof args.shell === "string" && args.shell !== "" ? args.shell : "?";
}

/** Send's text and keys, space separated; a text with a space or a quote, or an empty one, quoted so its bounds show. */
function sentOf(args: JsonObject): string {
	const parts: string[] = [];
	if (typeof args.text === "string" && args.text !== "") parts.push(quoted(args.text));
	if (Array.isArray(args.keys)) {
		for (const key of args.keys) if (typeof key === "string") parts.push(key);
	}
	return parts.join(" ");
}

/** Text quoted when it has whitespace or a quote, so its bounds show. */
function quoted(text: string): string {
	return /[\s"]/.test(text) ? JSON.stringify(text) : text;
}
