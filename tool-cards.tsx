import { CodeSnippet } from "@earendil-works/elanor-react";
import type { FacetSelf, JsonObject, JsonValue } from "@earendil-works/pi-roam/v1";
import { OpenInFullIcon, SmartToyIcon, TerminalIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ToolCard, toolCard, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { CALL_LINES, callLine, usedHerdr, usedHerdrTarget } from "./call-line.ts";
import { HerdrPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import s from "./tool-cards.module.css";
import {
	CAPTURE_TOOL,
	CLOSE_TOOL,
	FOCUS_TOOL,
	LIST_TOOL,
	OPEN_TOOL,
	PEEK_TOOL,
	PROMPT_TOOL,
	READ_TOOL,
	RUN_TOOL,
	SEND_TOOL,
	TREE_TOOL,
	WAIT_TOOL,
} from "./tool-names.ts";

type LinkedCall = { readonly details?: JsonValue; readonly subject?: JsonObject | null };
function subject(call: LinkedCall) {
	return usedHerdr(call.details) ?? usedHerdr(call.subject);
}

function ShellLink({ call }: { call: LinkedCall }) {
	const side = useSessionSide();
	const { t } = useMessages(messages);
	const target = subject(call);
	if (!side || !target) return null;
	return (
		<button
			type="button"
			className={s.link}
			title={t("openHerdr")}
			data-herdr-open={target.terminal}
			onClick={() => side.open(HerdrPane, target.terminal)}
		>
			<TerminalIcon />
			<strong>{t("cardTerminalTitle", target.shell)}</strong>
			<code>{target.pane}</code>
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
/** Only opening a shell needs a separate transcript row. Later reads and writes keep the link inside their step. */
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
		toolCard(
			self,
			tool,
			tool === OPEN_TOOL
				? { ...card, standalone: true, item: ShellLink, hasResult: (call) => !!subject(call), result: ShellLink }
				: card,
		);
	}
	for (const tool of [PEEK_TOOL, PROMPT_TOOL, WAIT_TOOL, FOCUS_TOOL, TREE_TOOL] as const) {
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
