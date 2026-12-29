import { ExpandLessIcon, ExpandMoreIcon, MonitoringIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { failedRun, sessionRuns } from "./activity.tsx";
import { messages } from "./messages.ts";
import s from "./panel.module.css";
import type { HerdrPane, HerdrSnapshot } from "./types.ts";

/** Compact overview of this session only. Reads the shared snapshot and never fetches a command preview. */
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
	const [expanded, setExpanded] = useState(false);
	const jobs = sessionRuns(snapshot, session).map((job) => {
		const { run } = job;
		const active = run.state === "pending" || run.state === "running";
		const stopped = run.state === "interrupted";
		const failed = failedRun(run);
		const label = t(
			active ? "activityRunning" : stopped ? "activityStopped" : failed ? "activityFailed" : "activityDone",
		);
		return {
			...job,
			active,
			problem: failed || stopped,
			label: failed && run.exitCode !== null ? `${label} · ${run.exitCode}` : label,
		};
	});
	if (!jobs.length) return null;
	const active = jobs.filter((j) => j.active).length;
	const problems = jobs.filter((j) => j.problem).length;
	return (
		<section className={s.jobs} aria-label={t("jobs")}>
			<button
				className={s.jobsSummary}
				type="button"
				title={t("latestByShell")}
				aria-expanded={expanded}
				onClick={() => setExpanded(!expanded)}
			>
				<strong>
					{t("jobs")} · {jobs.length}
				</strong>
				{active > 0 && (
					<span data-job="live">
						{t("jobActive")} {active}
					</span>
				)}
				{problems > 0 && (
					<span data-job="error">
						{t("jobErrors")} {problems}
					</span>
				)}
				{expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
			</button>
			{expanded && (
				<div className={s.jobRows}>
					<small>{t("latestByShell")}</small>
					{jobs.map(({ pane, shell, target, active, problem, label }) => (
						<div key={target} className={s.job}>
							<button type="button" title={t("openRun")} onClick={() => open(pane, target)}>
								<strong>{shell}</strong>
								{!!pane.controlUntil && <span>{t("manual")}</span>}
								<span data-job={active ? "live" : problem ? "error" : "done"}>{label}</span>
							</button>
							{selected && selected !== pane && (
								<button
									type="button"
									aria-pressed={monitor === pane}
									title={t("watchShell")}
									aria-label={`${t("watchShell")} · ${shell}`}
									onClick={() => watch(pane)}
								>
									<MonitoringIcon />
								</button>
							)}
						</div>
					))}
				</div>
			)}
		</section>
	);
}
