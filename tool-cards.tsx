import { CodeSnippet } from "@earendil-works/elanor-react";
import type { FacetSelf, JsonObject, JsonValue } from "@earendil-works/pi-roam/v1";
import { OpenInFullIcon, SmartToyIcon, TerminalIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type CardArgs, type ToolCard, toolCard, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { refreshHerdr, useHerdrState } from "./alerts.ts";
import { CALL_LINES, callLine, usedHerdr, usedHerdrTarget } from "./call-line.ts";
import { HerdrPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { runRoute } from "./navigation.ts";
import { failedRun } from "./notify.ts";
import s from "./tool-cards.module.css";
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

const stateMessages = {
	running: "activityRunning",
	pending: "jobPending",
	ready: "jobReady",
	unknown: "jobUnknown",
	timedOut: "waitTimedOut",
	completed: "activityDone",
	failed: "activityFailed",
	interrupted: "activityStopped",
	exited: "shellExited",
} as const;

// Distinguish jobs in the same shell without surfacing command arguments, paths or environment values.
function jobName(args: CardArgs, runId: string) {
	const command = args.kind === "object" ? args.value.command : undefined;
	if (typeof command !== "string") return runId;
	const [program, verb] = command.trimStart().split(/\s+/, 2);
	const executable = program.split("/").at(-1);
	if (!executable || !/^[a-zA-Z][a-zA-Z0-9_.+-]{0,39}$/.test(executable)) return runId;
	if (
		["git", "npm", "pnpm", "cargo", "pi-roam", "docker"].includes(executable) &&
		verb &&
		/^[a-z][-a-z]{0,24}$/.test(verb)
	)
		return `${executable} ${verb}`;
	return executable;
}

type LinkedCall = { readonly args: CardArgs; readonly details?: JsonValue; readonly subject?: JsonObject | null };
function subject(call: LinkedCall) {
	return usedHerdr(call.details) ?? usedHerdr(call.subject);
}

function ShellLink({ call }: { call: LinkedCall }) {
	const side = useSessionSide();
	const { t } = useMessages(messages);
	const target = subject(call);
	const { body, error } = useHerdrState(!!side && target?.state === "timedOut");
	if (!side || !target) return null;
	const { runId, state, exitCode } = target;
	const live =
		!error && runId ? body?.snapshot.panes?.find((p) => p.terminal_id === target.terminal)?.lastRun : undefined;
	const current = live && live.id === runId ? live : undefined;
	const route = runId ? runRoute(target.terminal, runId) : target.terminal;
	const label = state ? t(stateMessages[state]) : undefined;
	return (
		<button
			type="button"
			className={s.link}
			title={runId ? `${t("openRun")} · ${runId}` : t("openHerdr")}
			data-herdr-open={target.terminal}
			data-herdr-run={runId}
			onClick={() => side.open(HerdrPane, route)}
		>
			<TerminalIcon />
			<strong>{t("cardTerminalTitle", target.shell)}</strong>
			{runId && <code className={s.job}>{jobName(call.args, runId)}</code>}
			{label ? (
				<span className={s.status} data-state={state}>
					{label}
					{exitCode !== undefined ? ` · ${exitCode}` : ""}
					{current &&
						` → ${t(stateMessages[failedRun(current) ? "failed" : current.state])}${current.exitCode === null ? "" : ` · ${current.exitCode}`}`}
				</span>
			) : (
				<code>{target.pane}</code>
			)}
			<OpenInFullIcon />
		</button>
	);
}

/** A target in Herdr: opens the pane through its stable terminal id, never by a guessed name. */
function TargetLink({ call }: { call: LinkedCall }) {
	const side = useSessionSide();
	const target = usedHerdrTarget(call.details) ?? usedHerdrTarget(call.subject);
	if (!side || !target) return null;
	return (
		<button
			type="button"
			className={s.link}
			data-herdr-target={target.pane}
			onClick={() => side.open(HerdrPane, target.terminal)}
		>
			<SmartToyIcon />
			<strong>{target.agent || target.pane}</strong>
			{target.agent && <code>{target.pane}</code>}
			<OpenInFullIcon />
		</button>
	);
}
/** Show a row for each new local command. Waiting again keeps the same link inside the step. */
export function herdrToolCards(self: FacetSelf) {
	const shared = (tool: keyof typeof CALL_LINES): ToolCard => ({
		describe: (call) => {
			const object = callLine(CALL_LINES[tool], call.args);
			return { kind: "command", object, verb: messages.message("cardTerminal", object) };
		},
		summary: (count, place) => ({ count, message: messages.message("cardTerminals", count, place) }),
		detail: ({ call }) => {
			const text =
				call.output || call.diagnostics.flatMap((d) => (d.severity === "error" ? [d.message] : [])).join("\n");
			return (
				<>
					{tool !== OPEN_TOOL && <ShellLink call={call} />}
					{text && <CodeSnippet>{text}</CodeSnippet>}
				</>
			);
		},
		callDetail: ({ call }) => (
			<>
				{tool !== OPEN_TOOL && <ShellLink call={call} />}
				{(call.output || call.error) && <CodeSnippet>{call.output || call.error}</CodeSnippet>}
			</>
		),
	});
	for (const tool of [OPEN_TOOL, RUN_TOOL, SEND_TOOL, READ_TOOL, CAPTURE_TOOL, LIST_TOOL, CLOSE_TOOL] as const) {
		const card = shared(tool);
		if (tool === RUN_TOOL) {
			toolCard(self, tool, {
				...card,
				standalone: (args) => args.kind === "object" && typeof args.value.command === "string",
				item: ShellLink,
				arrived: refreshHerdr,
			});
			continue;
		}
		toolCard(
			self,
			tool,
			tool === OPEN_TOOL
				? { ...card, standalone: true, item: ShellLink, hasResult: (call) => !!subject(call), result: ShellLink }
				: card,
		);
	}
	for (const tool of [
		PEEK_TOOL,
		PROMPT_TOOL,
		DELIVERY_TOOL,
		WAIT_TOOL,
		FOCUS_TOOL,
		TREE_TOOL,
		SERVICE_TOOL,
	] as const) {
		const card = shared(tool);
		toolCard(self, tool, {
			...card,
			...(tool === PROMPT_TOOL || tool === WAIT_TOOL || tool === FOCUS_TOOL ? { standalone: true as const } : {}),
			detail: ({ call }) => {
				const text =
					call.output || call.diagnostics.flatMap((d) => (d.severity === "error" ? [d.message] : [])).join("\n");
				return (
					<>
						<TargetLink call={call} />
						{text && <CodeSnippet>{text}</CodeSnippet>}
					</>
				);
			},
			callDetail: ({ call }) => (
				<>
					<TargetLink call={call} />
					{(call.output || call.error) && <CodeSnippet>{call.output || call.error}</CodeSnippet>}
				</>
			),
		});
	}
}
