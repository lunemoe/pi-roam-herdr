// What a Herdr tool's card reads: shell links, target agent/pane links and short lines of the calls.
import {
	checkValue,
	int,
	type JsonObject,
	type JsonValue,
	obj,
	oneOf,
	opt,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import type { CardArgs } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	CAPTURE_TOOL,
	CLOSE_TOOL,
	DELIVERY_TOOL,
	FOCUS_TOOL,
	LIST_TOOL,
	OPEN_TOOL,
	PEEK_TOOL,
	PROMPT_TOOL,
	READ_TOOL,
	RUN_TOOL,
	SEND_TOOL,
	SERVICE_TOOL,
	TREE_TOOL,
	WAIT_TOOL,
} from "./tool-names.ts";

/** The shell a call used: its link target (the stable terminal id, or the pane id), pane id and shell name. */
export const HerdrSubject = obj({
	terminal: str({ min: 1, max: 128 }),
	pane: str({ min: 1, max: 128 }),
	shell: str({ min: 1, max: 32 }),
	runId: opt(str({ max: 68, pattern: "^run-[a-zA-Z0-9]+$" })),
	state: opt(
		oneOf("running", "pending", "ready", "unknown", "timedOut", "interrupted", "exited", "completed", "failed"),
	),
	exitCode: opt(int({ min: 0, max: 255 })),
});
export type HerdrSubject = Static<typeof HerdrSubject>;

/** A collaboration call's target: stable terminal when known, pane id and agent name. No title or tokens are stored. */
export const HerdrTarget = obj({
	terminal: str({ min: 1, max: 128 }),
	pane: str({ min: 1, max: 128 }),
	agent: str({ max: 64 }),
});
export type HerdrTarget = Static<typeof HerdrTarget>;

export function herdrDetails(
	pane: { readonly pane_id: string; readonly terminal_id?: string },
	shell: string,
	result?: { runId: string; interrupted: boolean; exited: boolean; timedOut: boolean; exitCode: number | null },
): HerdrSubject {
	const subject = { terminal: pane.terminal_id || pane.pane_id, pane: pane.pane_id, shell };
	if (!result || !pane.terminal_id) return subject;
	return {
		...subject,
		runId: result.runId,
		state: result.timedOut
			? "timedOut"
			: result.interrupted
				? "interrupted"
				: result.exited
					? "exited"
					: result.exitCode === 0
						? "completed"
						: "failed",
		...(result.exitCode !== null ? { exitCode: result.exitCode } : {}),
	};
}

export function herdrTarget(
	pane: { readonly pane_id: string; readonly terminal_id?: string },
	agent?: string,
): HerdrTarget {
	return { terminal: pane.terminal_id || pane.pane_id, pane: pane.pane_id, agent: agent ?? "" };
}

export type LineOf = (args: JsonObject) => string;
export const CALL_LINES = {
	[OPEN_TOOL]: (args) => `open${prefixed(" ", args.name)}${prefixed(": ", args.cwd)}`,
	[RUN_TOOL]: (args) =>
		args.discard
			? `discard ${shellOf(args)}${prefixed(" ", args.discard)}`
			: args.collect
				? `collect ${shellOf(args)}${prefixed(" ", args.collect)}`
				: args.preview
					? `preview ${shellOf(args)}${prefixed(" ", args.preview)}`
					: `run ${shellOf(args)}${prefixed(": ", args.command)}`,
	[SEND_TOOL]: (args) => `send ${shellOf(args)}: ${sentOf(args)}`,
	[READ_TOOL]: (args) => `read ${shellOf(args)}`,
	[CAPTURE_TOOL]: (args) => `capture ${shellOf(args)}`,
	[LIST_TOOL]: () => "list",
	[CLOSE_TOOL]: (args) => `close ${shellOf(args)}`,
	[TREE_TOOL]: () => "tree",
	[PEEK_TOOL]: (args) => `peek ${targetOf(args)}`,
	[PROMPT_TOOL]: (args) => `prompt ${targetOf(args)}${prefixed(": ", args.text)}`,
	[DELIVERY_TOOL]: (args) => `delivery${prefixed(" ", args.taskId)}${prefixed(" · ", args.kind)}`,
	[WAIT_TOOL]: (args) => `wait ${targetOf(args)}${prefixed(" → ", args.until)}`,
	[FOCUS_TOOL]: (args) => `focus ${targetOf(args, "workspace")}`,
	[SERVICE_TOOL]: (args) => {
		const action = typeof args.action === "string" ? args.action : "service";
		const target =
			typeof args.name === "string" && args.name !== ""
				? args.name
				: typeof args.id === "string" && args.id !== ""
					? args.id
					: typeof args.shell === "string" && args.shell !== ""
						? args.shell
						: "";
		return `service ${action}${target === "" ? "" : ` ${target}`}`;
	},
} as const satisfies Record<string, LineOf>;

export function callLine(line: LineOf, args: CardArgs): string {
	return line(args.kind === "object" ? args.value : (parsedCut(args.text) ?? {}));
}

export function usedHerdr(value: JsonValue | undefined): HerdrSubject | undefined {
	return checkValue(HerdrSubject, value) === undefined ? (value as HerdrSubject) : undefined;
}

export function usedHerdrTarget(value: JsonValue | undefined): HerdrTarget | undefined {
	return checkValue(HerdrTarget, value) === undefined ? (value as HerdrTarget) : undefined;
}

function parsedCut(text: string): JsonObject | undefined {
	try {
		const value: unknown = JSON.parse(text);
		return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : undefined;
	} catch {
		return undefined;
	}
}

function prefixed(prefix: string, value: JsonValue | undefined): string {
	return typeof value === "string" ? `${prefix}${value}` : "";
}

function shellOf(args: JsonObject): string {
	return typeof args.shell === "string" && args.shell !== "" ? args.shell : "?";
}

function targetOf(args: JsonObject, fallback = "agent"): string {
	const value = args.target ?? args.agent ?? args.workspace;
	return typeof value === "string" && value !== "" ? value : fallback;
}

function sentOf(args: JsonObject): string {
	const parts: string[] = [];
	if (typeof args.text === "string" && args.text !== "") parts.push(quoted(args.text));
	if (Array.isArray(args.keys)) {
		for (const key of args.keys) if (typeof key === "string") parts.push(key);
	}
	return parts.join(" ");
}

function quoted(text: string): string {
	return /[\s"]/.test(text) ? JSON.stringify(text) : text;
}
