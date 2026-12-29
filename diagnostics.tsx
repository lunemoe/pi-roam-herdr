import { CloseIcon, RefreshIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useHerdrState, useSnapshotHealth } from "./alerts.ts";
import { messages } from "./messages.ts";
import s from "./panel.module.css";

/** Only snapshot metadata, even if the active terminal contains private output. */
export function Diagnostics({ onClose }: { onClose: () => void }) {
	const { t } = useMessages(messages);
	const { body, error, problem, refresh } = useHerdrState(true);
	const health = useSnapshotHealth();
	const panes = body?.snapshot.panes ?? [];
	const jobs = panes.flatMap((p) => (p.lastRun ? [p.lastRun.state] : []));
	const rows = [
		[t("snapshotUpdates"), t(health.events ? "eventUpdates" : "pollUpdates")],
		[t("snapshotTime"), health.checked ? new Date(health.checked).toLocaleTimeString() : "—"],
		[t("snapshotLatency"), health.latency !== undefined ? `${health.latency} ms` : "—"],
		[t("snapshotFailures"), health.failures],
		...(health.retry ? [[t("retryInterval"), `${health.retry / 1000} s`]] : []),
		...(body
			? [
					["Herdr", `${body.snapshot.version ?? "—"} · ${t(body.local ? "herdrLocal" : "herdrRemote")}`],
					[t("paneCount"), panes.length],
					[t("shellCount"), panes.filter((p) => p.tokens?.pi_roam_shell).length],
					[t("runningJobs"), jobs.filter((state) => state === "running" || state === "pending").length],
					[t("jobReady"), jobs.filter((state) => state === "ready").length],
					[t("jobUnknown"), jobs.filter((state) => state === "unknown").length],
					[t("holds"), panes.filter((p) => p.controlUntil).length],
				]
			: []),
	];
	return (
		<section role="dialog" aria-label={t("diagnostics")} data-pop="" className={`${s.pop} ${s.diagnostics}`}>
			<header>
				<strong>{t("diagnostics")}</strong>
				<button type="button" aria-label={t("close")} onClick={onClose}>
					<CloseIcon />
				</button>
			</header>
			<output data-error={!!error}>
				{t("snapshotHealth")} · {t(error ? "connectionDown" : body ? "connectionOK" : "connecting")}
			</output>
			{error && (
				<details className={s.diagnosticError}>
					<summary>{t("diagnosticDetails")}</summary>
					<p>{error}</p>
					{problem?.code && <code>{problem.code}</code>}
				</details>
			)}
			<dl>
				{rows.map(([label, value]) => (
					<div key={label}>
						<dt>{label}</dt>
						<dd>{value}</dd>
					</div>
				))}
			</dl>
			<button type="button" onClick={() => refresh.current()}>
				<RefreshIcon />
				{t("refresh")}
			</button>
		</section>
	);
}
