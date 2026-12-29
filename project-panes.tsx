import {
	AddIcon,
	DeleteIcon,
	ExpandLessIcon,
	ExpandMoreIcon,
	FolderIcon,
	SmartToyIcon,
	TerminalIcon,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { belongs, locationOf, paneName } from "./navigation.ts";
import { projectMessages } from "./project-messages.ts";
import s from "./project-panes.module.css";
import {
	inProject,
	layoutOf,
	localFolder,
	ProjectLayouts,
	type ProjectLayoutsValue,
	readLayouts,
	resolveLayout,
	withLayout,
	withoutLayout,
} from "./project-settings.ts";
import type { HerdrPane } from "./types.ts";

/**
 * The current project folder's Herdr panes and the person's saved layouts, as one compact collapsible line.
 * `open` is only ever called from a click: restoring hands live panes to the caller, which opens them in this
 * session. Nothing is typed into a terminal, no pane's session ownership changes, and a closed saved pane is
 * reported as closed rather than replaced by another terminal.
 */
export function ProjectPanes({
	create,
	folder,
	panes,
	selected,
	monitor,
	open,
	session,
}: {
	folder: string;
	create?: () => void;
	panes: readonly HerdrPane[];
	selected?: HerdrPane;
	monitor?: HerdrPane;
	open: (primary: HerdrPane, secondary?: HerdrPane) => void;
	/** This session's id: marks panes whose session token belongs to another session. */
	session?: string;
}) {
	const { t } = useMessages(projectMessages);
	const [stored, setStored] = usePreference(ProjectLayouts);
	const action = useAction();
	const [saved, setSaved] = useState<ProjectLayoutsValue>(stored ?? {});
	const last = useRef(stored);
	useEffect(() => {
		if (JSON.stringify(last.current) === JSON.stringify(stored)) return;
		last.current = stored;
		setSaved(stored ?? {});
	}, [stored]);
	const [expanded, setExpanded] = useState(false);
	const [failed, setFailed] = useState(false);
	const listId = useId();
	const root = localFolder(folder);
	const projectPanes = useMemo(
		() => (root ? panes.filter((pane) => inProject(pane, folder)) : []),
		[panes, folder, root],
	);
	const layouts = useMemo(() => readLayouts(saved, folder), [saved, folder]);
	const draft = layoutOf(folder, selected, monitor);
	function persist(next: ProjectLayoutsValue) {
		setSaved(next);
		setFailed(false);
		void action
			.overlap(async (ctx) => {
				await setStored(next, ctx);
			})
			.then((result) => {
				if (result.kind === "failed") {
					setSaved(stored ?? {});
					setFailed(true);
				}
			});
	}
	if (!root) return null;
	if (!projectPanes.length && !layouts.length && !create) return null;
	return (
		<section className={s.project} aria-label={t("title")}>
			<div className={s.bar}>
				<button
					type="button"
					className={s.summary}
					aria-expanded={expanded}
					aria-controls={listId}
					title={`${t("toggle")} · ${folder}`}
					onClick={() => setExpanded(!expanded)}
				>
					<FolderIcon />
					<span className={s.count}>{t("summary", projectPanes.length)}</span>
					<span className={s.chevron}>{expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}</span>
				</button>
				{create && (
					<button
						type="button"
						className={s.create}
						aria-label={t("newShell")}
						title={`${t("newShell")} · ${folder}`}
						onClick={create}
					>
						<AddIcon />
					</button>
				)}
			</div>
			{expanded && (
				<div className={s.body} id={listId}>
					<div className={s.head}>
						<strong>{t("panes")}</strong>
						{draft && (
							<button
								type="button"
								className={s.save}
								title={t("saveHint")}
								onClick={() => persist(withLayout(saved, folder, draft))}
							>
								{t("save")}
							</button>
						)}
					</div>
					{projectPanes.length ? (
						<div className={s.panes}>
							{projectPanes.map((pane) => {
								const mine = session !== undefined && belongs(pane, session);
								const other = session !== undefined && !mine && !!pane.tokens?.pi_roam_session;
								return (
									<button
										type="button"
										key={pane.pane_id}
										className={s.pane}
										aria-current={pane === selected || pane === monitor}
										title={`${pane.pane_id} · ${locationOf(pane)}`}
										onClick={() => open(pane)}
									>
										<span className={s.tile} data-state={pane.agent_status}>
											{pane.agent ? <SmartToyIcon /> : <TerminalIcon />}
										</span>
										<span className={s.name}>{paneName(pane)}</span>
										{pane === monitor && <small className={s.badge}>{t("monitor")}</small>}
										{other && (
											<small className={s.badge} data-kind="other">
												{t("otherSession")}
											</small>
										)}
									</button>
								);
							})}
						</div>
					) : (
						<p className={s.note}>{t("empty")}</p>
					)}
					<div className={s.head}>
						<strong>{t("layouts")}</strong>
					</div>
					{failed && <output className={s.failed}>{t("saveFailed")}</output>}
					{layouts.length ? (
						<ul className={s.layouts}>
							{layouts.map((layout, index) => {
								const resolved = resolveLayout(layout, panes);
								// A closed primary is never replaced, and a read-only monitor never becomes the primary.
								const primary = resolved.primary;
								const secondary = resolved.secondary;
								const names = layout.map((pane) => pane.name).join(" + ");
								return (
									<li key={`${index}:${layout.map((pane) => pane.terminal).join("|")}`} className={s.layout}>
										<span className={s.layoutName} title={names}>
											{names}
										</span>
										{resolved.closed > 0 && (
											<small className={s.closed}>{t("closed", resolved.closed)}</small>
										)}
										<button
											type="button"
											className={s.restore}
											disabled={!primary}
											title={resolved.closed > 0 ? t("noReplace") : t("restoreHint")}
											onClick={() => {
												if (primary) open(primary, secondary);
											}}
										>
											{t("restore")}
										</button>
										<button
											type="button"
											className={s.remove}
											aria-label={`${t("remove")} · ${names}`}
											title={t("remove")}
											onClick={() => persist(withoutLayout(saved, folder, index))}
										>
											<DeleteIcon />
										</button>
									</li>
								);
							})}
						</ul>
					) : (
						<p className={s.note}>{t("noLayouts")}</p>
					)}
				</div>
			)}
		</section>
	);
}
