// The Herdr pane of a session view: the live Herdr session (workspaces, tabs, panes, agents) read from the server's
// routes, a mirror of the selected pane that also takes input (typing into it, a line box for IME and whole lines, and
// keys), and buttons that focus a workspace in Herdr. The same Herdr pane stays the one terminal: Herdr's TUI and this
// view both write into it; Herdr's client still decides its size.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { TerminalIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { SessionParts, type SidePartProps, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import { HERDR_SWITCHES, HerdrToolsKind } from "./contract.ts";
import { HerdrPane } from "./contract.web.ts";
import type { HerdrSnapshot as SnapshotLite } from "./herdr-cli.ts";
import { messages } from "./messages.ts";
import { FOCUS_PATH, STATE_PATH } from "./paths.ts";
import { Terminal } from "./terminal.tsx";
import { postJson, usePoll } from "./use-poll.ts";
export default defineFacet((_host, self) => {
	self.contribute(SessionParts, [
		sidePart({
			token: HerdrPane,
			title: messages.message("paneTitle"),
			icon: TerminalIcon,
			component: HerdrPaneView,
			placement: "beside",
		}),
	]);
	self.contribute(Translations, messages.translations);
	switchesPage(self, HerdrToolsKind, {
		title: messages.message("toolsTitle"),
		icon: TerminalIcon,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		switches: HERDR_SWITCHES,
		labels: {
			open: { label: messages.message("toolOpen"), line: messages.message("toolOpenLine") },
			run: { label: messages.message("toolRun"), line: messages.message("toolRunLine") },
			send: { label: messages.message("toolSend"), line: messages.message("toolSendLine") },
			read: { label: messages.message("toolRead"), line: messages.message("toolReadLine") },
			capture: { label: messages.message("toolCapture"), line: messages.message("toolCaptureLine") },
			list: { label: messages.message("toolList"), line: messages.message("toolListLine") },
			close: { label: messages.message("toolClose"), line: messages.message("toolCloseLine") },
			tree: { label: messages.message("toolTree"), line: messages.message("toolTreeLine") },
			peek: { label: messages.message("toolPeek"), line: messages.message("toolPeekLine") },
			prompt: { label: messages.message("toolPrompt"), line: messages.message("toolPromptLine") },
			wait: { label: messages.message("toolWait"), line: messages.message("toolWaitLine") },
			focus: { label: messages.message("toolFocus"), line: messages.message("toolFocusLine") },
		},
	});
});

function HerdrPaneView({ session }: SidePartProps<undefined>) {
	const { t } = useMessages(messages);
	const [selected, setSelected] = useState<string>();
	const [focusNote, setFocusNote] = useState("");
	const { body, error } = usePoll(STATE_PATH, 2500);
	const snapshot = body?.snapshot as SnapshotLite | undefined;
	const workspaces = snapshot?.workspaces ?? [];
	const panes = snapshot?.panes ?? [];
	const agents = panes.filter((p) => !!p.agent);
	const chosen = panes.find((p) => p.pane_id === selected);

	const focus = async (workspace: string) => {
		setFocusNote("");
		try {
			await postJson(FOCUS_PATH, { workspace });
			setFocusNote(`Focused ${workspace} in Herdr.`);
		} catch (error) {
			setFocusNote(error instanceof Error ? error.message : String(error));
		}
	};

	return (
		<div
			style={{
				padding: "12px 14px",
				display: "flex",
				flexDirection: "column",
				gap: 10,
				fontSize: 13,
				color: "inherit",
				overflow: "auto",
				overflowWrap: "anywhere",
				minHeight: 0,
				maxHeight: "100%",
			}}
		>
			<div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
				<strong style={{ fontSize: 14 }}>{t("paneTitle")}</strong>
				{snapshot !== undefined && (
					<span style={{ opacity: 0.7 }}>
						Herdr {snapshot.version ?? "?"} · {workspaces.length} workspace(s) · {panes.length} pane(s) ·{" "}
						{agents.length} agent(s)
					</span>
				)}
			</div>
			{!snapshot && !error && <span style={{ opacity: 0.7 }}>Reading Herdr…</span>}
			{error && <div style={{ color: "#c2410c", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{error}</div>}
			{snapshot && workspaces.length === 0 && <span style={{ opacity: 0.7 }}>No Herdr workspaces yet.</span>}
			<div
				style={{ display: "grid", gap: 6, maxHeight: chosen ? "28vh" : undefined, overflow: "auto", flexShrink: 0 }}
			>
				{workspaces.map((workspace) => {
					const mine = panes.filter((p) => p.workspace_id === workspace.workspace_id);
					return (
						<div
							key={workspace.workspace_id}
							style={{
								border: "1px solid rgba(127,127,127,0.3)",
								borderRadius: 8,
								padding: "8px 10px",
								display: "flex",
								flexDirection: "column",
								gap: 6,
							}}
						>
							<div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
								<strong>{workspace.label ?? "(unnamed)"}</strong>
								<span style={{ opacity: 0.6 }}>{workspace.workspace_id}</span>
								{workspace.focused === true && <span style={{ opacity: 0.6 }}>· focused</span>}
								<span style={{ flex: 1 }} />
								<button
									type="button"
									onClick={() => void focus(workspace.workspace_id)}
									style={{
										fontSize: 12,
										padding: "2px 8px",
										cursor: "pointer",
										color: "inherit",
										background: "transparent",
										border: "1px solid rgba(127,127,127,0.4)",
										borderRadius: 6,
									}}
								>
									Focus in Herdr
								</button>
							</div>
							{mine.length === 0 && <span style={{ opacity: 0.6 }}>No panes in the snapshot.</span>}
							{mine.map((pane) => {
								const isSelected = pane.pane_id === selected;
								const shell = pane.tokens?.pi_roam_shell;
								const thisSession = pane.tokens?.pi_roam_session === session;
								return (
									<button
										key={pane.pane_id}
										type="button"
										aria-pressed={isSelected}
										onClick={() => setSelected(pane.pane_id)}
										style={{
											textAlign: "left",
											font: "inherit",
											color: "inherit",
											cursor: "pointer",
											padding: "5px 8px",
											borderRadius: 6,
											border: isSelected ? "1px solid #3b82f6" : "1px solid transparent",
											background: isSelected ? "rgba(59,130,246,0.12)" : "rgba(127,127,127,0.08)",
											display: "flex",
											flexDirection: "column",
											gap: 2,
										}}
									>
										<span style={{ display: "flex", gap: 6, alignItems: "baseline", flexWrap: "wrap" }}>
											<span style={{ fontFamily: "ui-monospace, monospace", opacity: 0.7 }}>
												{pane.pane_id}
											</span>
											<span>
												{pane.title ?? pane.terminal_title_stripped ?? pane.terminal_title ?? "(no title)"}
											</span>
											{pane.focused === true && <span style={{ opacity: 0.6 }}>· focused</span>}
										</span>
										<span
											style={{
												display: "flex",
												gap: 6,
												alignItems: "baseline",
												flexWrap: "wrap",
												opacity: 0.75,
											}}
										>
											{!!pane.agent && (
												<span>
													agent <strong>{pane.agent}</strong> · {pane.agent_status ?? "unknown"}
												</span>
											)}
											{shell !== undefined && (
												<span>
													π shell <strong>{shell}</strong>
													{thisSession ? " · this session" : ""}
												</span>
											)}
											<span style={{ fontFamily: "ui-monospace, monospace" }}>
												{pane.foreground_cwd ?? pane.cwd ?? ""}
											</span>
										</span>
									</button>
								);
							})}
						</div>
					);
				})}
			</div>
			{focusNote !== "" && <span style={{ opacity: 0.8 }}>{focusNote}</span>}
			{chosen && <Terminal key={chosen.pane_id} pane={chosen.pane_id} title={chosen.title} disconnected={!!error} />}
		</div>
	);
}
