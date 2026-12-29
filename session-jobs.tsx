import {
	ChatBubbleIcon,
	ExpandLessIcon,
	ExpandMoreIcon,
	MonitoringIcon,
	TerminalIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { jobMessages } from "./job-messages.ts";
import { messages } from "./messages.ts";
import s from "./session-jobs.module.css";
import { countJobs, type JobEntry, type JobScope, type JobStatus, jobTime, sessionJobs } from "./session-jobs.ts";
import type { HerdrPane, HerdrSnapshot } from "./types.ts";

/**
 * Overview of session shell jobs. "This session" only lists shells whose session token is this session; "All
 * sessions" lists every Pi session's shells, marking the ones that belong elsewhere. Nothing here fetches output or
 * changes ownership: an explicit click opens a run's record in this session's area, or monitors a shell read-only.
 */
export function SessionJobs({
	snapshot,
	session,
	selected,
	monitor,
	open,
	watch,
}: {
	snapshot: HerdrSnapshot;
	session: string;
	selected?: HerdrPane;
	monitor?: HerdrPane;
	open: (pane: HerdrPane, target: string) => void;
	watch: (pane: HerdrPane) => void;
}) {
	const { t } = useMessages(messages);
	const { t: j } = useMessages(jobMessages);
	const [expanded, setExpanded] = useState(false);
	const [scope, setScope] = useState<JobScope>("mine");
	const now = Date.now();
	const all = sessionJobs(snapshot, session, "all", now);
	if (!all.length) return null;
	const entries = scope === "all" ? all : all.filter((job) => job.mine);
	const counts = countJobs(entries);
	const total = countJobs(all);
	const label = (job: JobEntry) => {
		const base = t(
			job.status === "running"
				? "activityRunning"
				: job.status === "pending"
					? "jobPending"
					: job.status === "stopped"
						? "activityStopped"
						: job.status === "ready"
							? "jobReady"
							: job.status === "unknown"
								? "jobUnknown"
								: job.status === "failed"
									? "activityFailed"
									: "activityDone",
		);
		const outcome = job.status === "failed" && job.run.exitCode !== null ? `${base} · ${job.run.exitCode}` : base;
		return job.problem && job.run.uncollected ? `${outcome} · ${t("jobReady")}` : outcome;
	};
	const tone = (job: JobEntry): JobStatus => (job.active ? "running" : job.problem ? "failed" : job.status);
	return (
		<section className={s.jobs} aria-label={t("jobs")} data-scope={scope}>
			<div className={s.head}>
				<button
					className={s.summary}
					type="button"
					title={scope === "all" ? j("latestAll") : t("latestByShell")}
					aria-expanded={expanded}
					onClick={() => setExpanded(!expanded)}
				>
					<strong>
						{t("jobs")} · {counts.total}
					</strong>
					{counts.active > 0 && (
						<span data-job="live">
							{t("jobActive")} {counts.active}
						</span>
					)}
					{counts.problems > 0 && (
						<span data-job="error">
							{t("jobErrors")} {counts.problems}
						</span>
					)}
					{counts.ready > 0 && (
						<span data-job="ready">
							{t("jobReady")} {counts.ready}
						</span>
					)}
					{counts.unknown > 0 && (
						<span data-job="unknown">
							{t("jobUnknown")} {counts.unknown}
						</span>
					)}
					{(counts.held > 0 || counts.holdErrors > 0) && (
						<span data-job={counts.holdErrors > 0 ? "error" : "manual"} title={t("takeHint")}>
							{counts.holdErrors > 0 ? j("holdError") : t("manual")}
							{counts.held > 0 ? ` ${counts.held}` : ""}
						</span>
					)}
					{expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
				</button>
				<section className={s.scopes} aria-label={j("scope")}>
					<button type="button" aria-pressed={scope === "mine"} onClick={() => setScope("mine")}>
						{j("scopeMine")} {total.mine}
					</button>
					<button type="button" aria-pressed={scope === "all"} onClick={() => setScope("all")}>
						{j("scopeAll")} {total.total}
					</button>
				</section>
			</div>
			{expanded && (
				<div className={s.rows}>
					<small>{scope === "all" ? j("latestAll") : t("latestByShell")}</small>
					{!entries.length && <p className={s.none}>{scope === "all" ? j("none") : j("noneMine")}</p>}
					{entries.map((job) => {
						const other = !job.mine;
						const shell = job.shell;
						return (
							<div
								key={job.pane.terminal_id || job.pane.pane_id}
								className={s.job}
								data-other={other || undefined}
							>
								<button
									type="button"
									className={s.open}
									title={`${other ? j("openOther") : t("openRun")} · ${job.run.id}`}
									onClick={() => open(job.pane, job.target)}
								>
									<span className={s.tile}>{other ? <ChatBubbleIcon /> : <TerminalIcon />}</span>
									<span className={s.main}>
										<strong>{shell}</strong>
										<span className={s.meta}>
											{other && (
												<span className={s.other} title={`${j("fromOther")} · ${job.session}`}>
													{j("fromOther")} {job.sessionTag}
												</span>
											)}
											{job.hold !== "auto" && (
												<span
													className={s.hold}
													data-hold={job.hold}
													title={job.hold === "error" ? j("holdErrorHint") : t("takeHint")}
												>
													{job.hold === "error"
														? j("holdError")
														: `${t("manual")}${
																job.holdUntil
																	? ` ${new Date(job.holdUntil).toLocaleTimeString(undefined, {
																			hour: "2-digit",
																			minute: "2-digit",
																		})}`
																	: ""
															}`}
												</span>
											)}
											{job.hold === "auto" && (
												<span className={s.hold} data-hold="auto" title={j("holdAutoHint")}>
													{j("holdAuto")}
												</span>
											)}
										</span>
									</span>
									<span data-job={tone(job)} className={s.state}>
										{label(job)}
									</span>
									<time className={s.time} dateTime={new Date(job.at).toISOString()}>
										{jobTime(job.run, now)}
									</time>
								</button>
								{selected && selected !== job.pane && (
									<button
										type="button"
										className={s.watch}
										aria-pressed={monitor === job.pane}
										title={other ? j("watchOther") : t("watchShell")}
										aria-label={`${other ? j("watchOther") : t("watchShell")} · ${shell}`}
										onClick={() => watch(job.pane)}
									>
										<MonitoringIcon />
									</button>
								)}
							</div>
						);
					})}
				</div>
			)}
		</section>
	);
}
