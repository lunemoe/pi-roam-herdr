import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	ChatBubbleIcon,
	ExpandLessIcon,
	ExpandMoreIcon,
	HistoryIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { usePaneConversations } from "@earendil-works/pi-roam/v1/web/sessions";
import { useOpenConversation } from "@earendil-works/pi-roam/v1/web/transcript";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { failedRun } from "./activity.tsx";
import { refreshHerdr } from "./alerts.ts";
import { DiscardResult } from "./discard-view.tsx";
import { formatDuration } from "./job-progress.ts";
import { messages } from "./messages.ts";
import { paneName } from "./navigation.ts";
import { fileReferences } from "./output-path.ts";
import { INTERRUPT_PATH, RUNS_PATH } from "./paths.ts";
import { quoteText } from "./preferences.ts";
import type { Quote } from "./quote-review.tsx";
import { earlierRuns } from "./recheck.ts";
import { recheckMessages } from "./recheck-messages.ts";
import { parseGitEvidence } from "./recheck-model.ts";
import { RecheckPanel, useRechecks } from "./recheck-view.tsx";
import { useRunFilter } from "./run-filter.tsx";
import s from "./run-history.module.css";
import { runMessages } from "./run-messages.ts";
import type { HerdrPane, RunInfo } from "./types.ts";
import { postJson, usePoll } from "./use-poll.ts";

const STATES: ReadonlySet<string> = new Set([
	"pending",
	"running",
	"ready",
	"unknown",
	"completed",
	"interrupted",
	"exited",
]);
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** Keep only well-formed runs, newest first, one per id. */
function readRuns(value: unknown): RunInfo[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	const runs: RunInfo[] = [];
	for (const item of value) {
		if (!item || typeof item !== "object") continue;
		const r = item as Record<string, unknown>;
		if (typeof r.id !== "string" || seen.has(r.id)) continue;
		if (typeof r.command !== "string" || typeof r.state !== "string" || !STATES.has(r.state)) continue;
		if (typeof r.startedAt !== "number" || !Number.isFinite(new Date(r.startedAt).getTime())) continue;
		const git = parseGitEvidence(r.git);
		seen.add(r.id);
		runs.push({
			id: r.id,
			uncollected: r.uncollected === true,
			discarded: r.discarded === true,
			command: r.command,
			...(typeof r.conversation === "string" ? { conversation: r.conversation } : {}),
			...(typeof r.cwd === "string" && r.cwd.startsWith("/") ? { cwd: r.cwd } : {}),
			state: r.state as RunInfo["state"],
			startedAt: r.startedAt,
			...(typeof r.finishedAt === "number" && Number.isFinite(r.finishedAt) ? { finishedAt: r.finishedAt } : {}),
			exitCode: typeof r.exitCode === "number" && Number.isFinite(r.exitCode) ? r.exitCode : null,
			output: typeof r.output === "string" ? r.output : "",
			skipped:
				typeof r.skipped === "number" && Number.isFinite(r.skipped) && r.skipped > 0 ? Math.floor(r.skipped) : 0,
			...(git ? { git } : {}),
		});
	}
	return runs.sort((a, b) => b.startedAt - a.startedAt);
}

function duration(run: RunInfo) {
	if (run.finishedAt === undefined) return "";
	return formatDuration(Math.max(0, run.finishedAt - run.startedAt));
}

/** The draft text for one run: its command and kept output; nothing is sent or executed. */
function runDraft(pane: HerdrPane, run: RunInfo) {
	const lines = [...(run.cwd ? [`cwd: ${run.cwd}`] : []), `$ ${run.command.replace(/\r\n/g, "\n").trimEnd()}`];
	if (run.skipped > 0) lines.push(`… ${run.skipped} earlier bytes not shown`);
	if (run.output.trim()) lines.push(run.output.trimEnd());
	if (run.exitCode !== null) lines.push(`[exit ${run.exitCode}]`);
	return quoteText(paneName(pane), pane.pane_id, lines.join("\n"));
}

function Interrupt({ pane, runId, refresh }: { pane: HerdrPane; runId: string; refresh: () => void }) {
	const { t } = useMessages(runMessages);
	const { t: ui } = useMessages(messages);
	const [phase, setPhase] = useState<"idle" | "confirm" | "sending" | "sent" | "error">("idle");
	async function send() {
		setPhase("sending");
		try {
			await postJson(
				INTERRUPT_PATH,
				{ pane: pane.pane_id, terminal: pane.terminal_id, runId },
				AbortSignal.timeout(15000),
			);
			setPhase("sent");
		} catch {
			setPhase("error");
		}
		refreshHerdr();
		refresh();
	}
	return (
		<div className={s.interrupt}>
			{(phase === "sent" || phase === "error") && (
				<output>{t(phase === "sent" ? "interruptSent" : "interruptFailed")}</output>
			)}
			{phase === "confirm" && (
				<button type="button" onClick={() => setPhase("idle")}>
					{ui("cancel")}
				</button>
			)}
			<button
				type="button"
				disabled={phase === "sending"}
				onClick={() => (phase === "confirm" ? void send() : setPhase("confirm"))}
			>
				{t(phase === "confirm" ? "confirmInterrupt" : "interrupt")}
			</button>
		</div>
	);
}

/**
 * Local command history for a session shell, shown inside the terminal: one compact summary line, expanded into a
 * bounded list with live output. Empty or failed requests render nothing and leave the terminal unobstructed.
 */
export function RunHistory({
	canInterrupt,
	originSession,
	conversation,
	runId,
	clearRun,
	openFile,
	pane,
	visible,
	quote,
}: {
	pane: HerdrPane;
	canInterrupt?: boolean;
	originSession?: SessionId;
	conversation?: string;
	runId?: string;
	clearRun?: () => void;
	openFile?: (path: string, line?: number, origin?: Element) => void;
	visible: boolean;
	quote?: Quote;
}) {
	const { t } = useMessages(runMessages);
	const { t: rt } = useMessages(recheckMessages);
	const { t: ui } = useMessages(messages);
	const listId = useId();
	const [open, setOpen] = useState(!!runId);
	const terminal = pane.terminal_id ?? "";
	const address = terminal
		? `${RUNS_PATH}?pane=${encodeURIComponent(pane.pane_id)}&terminal=${encodeURIComponent(terminal)}`
		: "";
	// Terminal remounts on pane or terminal change. Only request command output while expanded.
	// The shared snapshot already tells us when the latest run changes. Read a collapsed summary only on change.
	const latestRun = pane.lastRun;
	const revision = latestRun
		? `${latestRun.id}-${latestRun.state}-${!!latestRun.uncollected}-${!!latestRun.discarded}`
		: "";
	const { body, error, refresh } = usePoll(
		`${address}&rev=${encodeURIComponent(revision)}${open ? "" : "&summary=1"}`,
		open && (latestRun?.state === "running" || latestRun?.state === "pending") ? 1200 : 0,
		visible && !!terminal && (open || !!revision),
	);
	const runs = useMemo(() => readRuns(body?.runs), [body]);
	const canTrack = visible && !!originSession && !!conversation && !!terminal;
	const recheck = useRechecks(originSession, conversation, canTrack);
	const recordedRuns = useMemo(() => new Set(recheck.cases.map((item) => item.failure.runId)), [recheck.cases]);
	const filter = useRunFilter(runs);
	const match = useRef<HTMLElement>(null);
	const matchId = filter.current?.id;
	useLayoutEffect(() => {
		if (matchId) match.current?.scrollIntoView({ block: "nearest" });
	}, [matchId]);
	const linked = runId ? runs.find((r) => r.id === runId) : undefined;
	if (runId && body && !linked && !error)
		return (
			<div className={s.missing}>
				<span>{ui("missingRun")}</span>
				<button type="button" onClick={clearRun}>
					{ui("close")}
				</button>
			</div>
		);
	if (!runs.length || error || (!open && !latestRun)) return null;
	const ordered =
		!filter.current && linked && filter.filtered.includes(linked)
			? [linked, ...filter.filtered.filter((r) => r !== linked)]
			: filter.filtered;
	const latest = ordered[0];
	const stateLabel = (run: RunInfo) =>
		[
			failedRun(run) ? ui("activityFailed") : t(run.state),
			run.discarded ? t("discarded") : "",
			run.uncollected && (failedRun(run) || run.state === "interrupted") ? t("ready") : "",
		]
			.filter(Boolean)
			.join(" · ");
	const exitText = (run: RunInfo) => (run.exitCode === null ? "" : t("exit", run.exitCode));
	return (
		<section className={s.history} aria-label={t("title")}>
			<div className={s.bar}>
				<button
					type="button"
					className={s.summary}
					aria-expanded={open}
					aria-controls={listId}
					title={t("toggle")}
					onClick={() => {
						if (runId && open) clearRun?.();
						if (open) filter.clear();
						setOpen(!open);
					}}
				>
					<HistoryIcon />
					<span className={s.count}>
						{linked && latest === linked ? ui("linkedRun") : t("summary", ordered.length)}
					</span>
					{latest && (
						<>
							<code className={s.command} title={latest.command}>
								{latest.command.split("\n")[0]}
							</code>
							<span className={s.state} data-state={failedRun(latest) ? "failed" : latest.state}>
								{stateLabel(latest)}
							</span>
							<time className={s.time} dateTime={new Date(latest.startedAt).toISOString()}>
								{CLOCK.format(new Date(latest.startedAt))}
							</time>
							{latest.exitCode !== null && (
								<span className={s.exit} data-ok={latest.exitCode === 0}>
									{exitText(latest)}
								</span>
							)}
						</>
					)}
					<span className={s.chevron}>{open ? <ExpandLessIcon /> : <ExpandMoreIcon />}</span>
				</button>
			</div>
			{open && body?.summary !== true && (runs.length > 1 || filter.active) && filter.controls}
			{open && body?.summary !== true && (recheck.cases.length > 0 || recheck.error) && (
				<RecheckPanel
					cases={recheck.cases}
					runs={runs}
					busy={recheck.busy}
					error={recheck.error}
					act={recheck.act}
					openFile={openFile}
					pane={pane.pane_id}
					terminal={terminal}
				/>
			)}
			{open && body?.summary !== true && (
				<div className={s.list} id={listId}>
					{ordered.map((run) => {
						const spent = duration(run);
						const earlier = earlierRuns(runs, run);
						const failed = failedRun(run);
						const refs = openFile
							? fileReferences(run.output)
									.filter((f) => f.line && (f.path.startsWith("/") || run.cwd))
									.slice(0, 4)
							: [];
						const exit = exitText(run);
						return (
							<article
								className={s.run}
								key={run.id}
								ref={run === filter.current ? match : undefined}
								data-match={run === filter.current || undefined}
								data-run={run.id}
								data-linked={run === linked}
								data-failed={failed}
							>
								<div className={s.head}>
									<code className={s.command}>{run.command}</code>
									<span className={s.state} data-state={failed ? "failed" : run.state}>
										{stateLabel(run)}
									</span>
									<time className={s.time} dateTime={new Date(run.startedAt).toISOString()}>
										{CLOCK.format(new Date(run.startedAt))}
									</time>
									{spent && (
										<span className={s.duration}>
											{t("duration")} {spent}
										</span>
									)}
									{exit && (
										<span className={s.exit} data-ok={run.exitCode === 0}>
											{exit}
										</span>
									)}
									{canInterrupt &&
										run.state === "running" &&
										latestRun?.id === run.id &&
										latestRun.state === "running" && (
											<Interrupt pane={pane} runId={run.id} refresh={() => refresh.current()} />
										)}
									{visible &&
										originSession &&
										pane.tokens?.pi_roam_session === originSession &&
										pane.tokens.pi_roam_shell &&
										terminal &&
										run.uncollected &&
										run.exitCode !== null &&
										(run.state === "ready" || run.state === "interrupted") &&
										latestRun?.id === run.id &&
										latestRun.uncollected &&
										latestRun.state === run.state &&
										latestRun.conversation === run.conversation && (
											<DiscardResult
												key={JSON.stringify([
													originSession,
													pane.tokens.pi_roam_shell,
													terminal,
													run.id,
													run.conversation,
												])}
												target={{
													pane: pane.pane_id,
													terminal,
													session: originSession,
													shell: pane.tokens.pi_roam_shell,
													conversation: run.conversation ?? null,
													runId: run.id,
												}}
												refresh={() => refresh.current()}
											/>
										)}
									{originSession && run.conversation && (
										<SourceConversation session={originSession} id={run.conversation} />
									)}
									{quote && failed && (
										<button
											type="button"
											className={s.quote}
											onClick={() =>
												quote(
													`${ui("diagnosePrompt")}\n${run.id} · ${stateLabel(run)} · ${new Date(run.startedAt).toISOString()}${spent ? ` · ${spent}` : ""}\n${runDraft(pane, run)}`,
												)
											}
										>
											{ui("diagnose")}
										</button>
									)}
									{canTrack &&
										failed &&
										run.exitCode !== null &&
										run.exitCode !== 0 &&
										run.cwd &&
										(recordedRuns.has(run.id) ? (
											<span className={s.tracked}>{rt("recorded")}</span>
										) : (
											<button
												type="button"
												className={s.quote}
												disabled={!!recheck.busy}
												onClick={() =>
													void recheck.act({
														action: "record",
														pane: pane.pane_id,
														terminal,
														runId: run.id,
													})
												}
											>
												{rt("recordFailure")}
											</button>
										))}
									{quote && originSession && failed && run.cwd && (
										<button
											type="button"
											className={s.quote}
											onClick={() =>
												quote(
													[
														t("recheckPrompt"),
														run.uncollected ? t("collectFirst") : "",
														quoteText(
															pane.tokens?.pi_roam_shell ?? pane.pane_id,
															run.id,
															`cwd: ${run.cwd}\n$ ${run.command}\n[${stateLabel(run)} ${exitText(run)}]`,
														),
													]
														.filter(Boolean)
														.join("\n"),
												)
											}
										>
											{t("recheck")}
										</button>
									)}
									{quote && (
										<button
											type="button"
											className={s.quote}
											aria-label={ui("quote")}
											title={ui("quote")}
											onClick={() => quote(runDraft(pane, run))}
										>
											<ChatBubbleIcon />
											<span>{ui("quote")}</span>
										</button>
									)}
								</div>
								{earlier.length > 0 && (
									<details className={s.comparison}>
										<summary>
											{t("earlier")} · {earlier.length}
										</summary>
										{earlier.map((previous) => (
											<div key={previous.id}>
												<time dateTime={new Date(previous.startedAt).toISOString()}>
													{new Date(previous.startedAt).toLocaleString()}
												</time>
												<code>{previous.id}</code>
												<span className={s.exit} data-ok={previous.exitCode === 0}>
													{exitText(previous)}
												</span>
											</div>
										))}
									</details>
								)}
								{run.state === "unknown" && <p className={s.skipped}>{t("unknownHint")}</p>}
								{run.skipped > 0 && <p className={s.skipped}>{t("skipped", run.skipped)}</p>}
								{run.output.trim() ? (
									<pre className={s.output}>{run.output.trimEnd()}</pre>
								) : (
									<p className={s.note}>{t("noOutput")}</p>
								)}
								{refs.length > 0 && (
									<div className={s.files}>
										{refs.map(({ path, line }) => {
											const full = path.startsWith("/") ? path : `${run.cwd}/${path}`;
											return (
												<button
													key={`${path}:${line}`}
													type="button"
													title={full}
													onClick={(event) => openFile?.(full, line, event.currentTarget)}
												>
													{path.split("/").at(-1)}:{line}
												</button>
											);
										})}
									</div>
								)}
							</article>
						);
					})}
				</div>
			)}
		</section>
	);
}

/** A run may have been started in a subagent's tab. Never resolve conversation IDs across sessions. */
function SourceConversation({ session, id }: { session: SessionId; id: string }) {
	const { t } = useMessages(messages);
	const open = useOpenConversation();
	const rows = usePaneConversations(session);
	const row = rows.kind === "ready" ? rows.conversations.find((c) => c.conversation === id) : undefined;
	if (!row || !open) return null;
	return (
		<button type="button" className={s.source} onClick={() => open(row.conversation)}>
			<ChatBubbleIcon />
			{row.kind === "main" ? t("backToChat") : row.name}
		</button>
	);
}
