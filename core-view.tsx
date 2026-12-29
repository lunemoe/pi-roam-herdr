import { ExpandLessIcon, ExpandMoreIcon, TerminalIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import s from "./core.module.css";
import { coreMessages } from "./core-messages.ts";
import { type CoreSnapshot, isCoreSnapshot } from "./core-model.ts";

type Row = CoreSnapshot["terminals"][number];

/** Read-only Core metadata beside the pane switcher. Disabled/malformed state hides the entire view. */
export function CoreView({ state }: { state: unknown }) {
	const { t } = useMessages(coreMessages);
	const [expanded, setExpanded] = useState(false);
	if (!isCoreSnapshot(state)) return null;
	const snapshot = state;
	const working = snapshot.terminals.filter((row) => row.status === "working").length;
	const blocked = snapshot.terminals.filter((row) => row.status === "blocked").length;
	const problem = snapshot.phase !== "ready" && snapshot.phase !== "loading";
	const label = (status: Row["status"]) => {
		switch (status) {
			case "idle":
				return t("idle");
			case "working":
				return t("working");
			case "blocked":
				return t("blocked");
			case "done":
				return t("done");
			case "error":
				return t("error");
			default:
				return t("live");
		}
	};
	const phase = () => {
		switch (snapshot.phase) {
			case "loading":
				return t("loading");
			case "retrying":
				return t("stale");
			case "unavailable":
				return t("unavailable");
			case "invalid":
				return t("invalid");
			case "timeout":
				return t("timeout");
			case "oversize":
				return t("oversize");
			default:
				return t("otherProblem");
		}
	};
	const reason = (kind: NonNullable<Row["kind"]>) =>
		kind === "permission" ? t("permission") : kind === "question" ? t("question") : t("auth");
	return (
		<section className={s.core} data-core={snapshot.phase} aria-label={t("title")} title={t("coreHint")}>
			<button
				type="button"
				className={s.head}
				aria-expanded={expanded}
				aria-label={`${t("show")} · ${t("title")}`}
				onClick={() => setExpanded(!expanded)}
			>
				<strong>{t("title")}</strong>
				<span className={s.badge}>{t("experimental")}</span>
				<span className={s.live}>{snapshot.terminals.length}</span>
				{working > 0 && (
					<span className={s.working}>
						{t("working")} {working}
					</span>
				)}
				{blocked > 0 && (
					<span className={s.blocked}>
						{t("blocked")} {blocked}
					</span>
				)}
				{snapshot.phase === "loading" && <em className={s.waiting}>{t("loading")}</em>}
				{problem && snapshot.phase !== "retrying" && <output className={s.problem}>{phase()}</output>}
				<span className={s.chevron}>{expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}</span>
			</button>
			{expanded && (
				<div className={s.body}>
					{snapshot.phase === "loading" && <p className={s.note}>{t("loading")}</p>}
					{problem && (
						<output className={s.problemText}>
							{phase()}
							{snapshot.phase === "retrying" && ` · ${t("stale")}`}
						</output>
					)}
					{snapshot.truncated && <p className={s.note}>{t("truncated")}</p>}
					{!snapshot.terminals.length && snapshot.phase !== "loading" && <p className={s.note}>{t("empty")}</p>}
					{snapshot.terminals.length > 0 && (
						<ul className={s.rows}>
							{snapshot.terminals.map((row) => (
								<li key={row.address} className={s.row}>
									<TerminalIcon />
									<span className={s.address}>{row.address}</span>
									<span className={s.state} data-state={row.status}>
										{label(row.status)}
									</span>
									{row.kind && <span className={s.kind}>{reason(row.kind)}</span>}
									{row.progress !== undefined && (
										<span
											className={s.progress}
											role="progressbar"
											aria-label={`${t("progress")} · ${row.address}`}
											aria-valuemin={0}
											aria-valuemax={100}
											aria-valuenow={row.progress}
										>
											<span className={s.track}>
												<span className={s.fill} style={{ width: `${row.progress}%` }} />
											</span>
											<small>{row.progress}%</small>
										</span>
									)}
								</li>
							))}
						</ul>
					)}
				</div>
			)}
		</section>
	);
}
