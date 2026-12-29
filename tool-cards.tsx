import { CodeSnippet } from "@earendil-works/elanor-react";
import type { FacetSelf, JsonObject, JsonValue } from "@earendil-works/pi-roam/v1";
import { OpenInFullIcon, TerminalIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ToolCard, toolCard, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { CALL_LINES, callLine, usedHerdr } from "./call-line.ts";
import { HerdrPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import s from "./tool-cards.module.css";
import { CAPTURE_TOOL, CLOSE_TOOL, LIST_TOOL, OPEN_TOOL, READ_TOOL, RUN_TOOL, SEND_TOOL } from "./tool-names.ts";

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

/** Only opening a shell needs a separate transcript row. Later reads and writes keep the link inside their step. */
export function herdrToolCards(self: FacetSelf) {
	for (const tool of [OPEN_TOOL, RUN_TOOL, SEND_TOOL, READ_TOOL, CAPTURE_TOOL, LIST_TOOL, CLOSE_TOOL] as const) {
		const card: ToolCard = {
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
					<ShellLink call={call} />
					{(call.output || call.error) && <CodeSnippet>{call.output || call.error}</CodeSnippet>}
				</>
			),
		};
		toolCard(
			self,
			tool,
			tool === OPEN_TOOL
				? { ...card, standalone: true, item: ShellLink, hasResult: (call) => !!subject(call), result: ShellLink }
				: card,
		);
	}
}
