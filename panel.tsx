import {
	AddIcon,
	CallSplitIcon,
	ChatBubbleIcon,
	CloseIcon,
	FolderIcon,
	KeepIcon,
	KeyboardArrowDownIcon,
	LayersIcon,
	MonitoringIcon,
	MoreHorizIcon,
	OpenInFullIcon,
	ReplyIcon,
	SearchIcon,
	SmartToyIcon,
	TerminalIcon,
	useCommand,
	useMessages,
	ViewAgendaIcon,
	ViewColumn2Icon,
} from "@earendil-works/pi-roam/v1/web";
import { FileLinks } from "@earendil-works/pi-roam/v1/web/files";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useHerdrState } from "./alerts.ts";
import { ConnectionNotice, type StartProblem } from "./connection-view.tsx";
import { CoreView } from "./core-view.tsx";
import { Deliveries } from "./delivery-view.tsx";
import { Diagnostics } from "./diagnostics.tsx";
import { IconButton } from "./icon-button.tsx";
import { LinkAction, LinkedTerminals } from "./link-view.tsx";
import { messages } from "./messages.ts";
import {
	belongs,
	groupsOf,
	locationOf,
	paneKey,
	paneName,
	parseRunRoute,
	type Scope,
	selectPane,
} from "./navigation.ts";
import { PaneActions } from "./pane-actions.tsx";
import s from "./panel.module.css";
import { CONTROL_PATH, CREATE_PATH, FOCUS_PATH, MANAGE_PATH, SERVER_PATH } from "./paths.ts";
import { HerdrMark, paneCommands, useReturnToChat, useTabLabel } from "./pi-chat.tsx";
import { useHerdrFiles } from "./pi-files.tsx";
import { placementMessages } from "./placement-messages.ts";
import { shortcuts, useAppearance, useFavorites } from "./preferences.ts";
import { ProjectPanes } from "./project-panes.tsx";
import { useQuoteReview } from "./quote-review.tsx";
import { DevServices } from "./services-view.tsx";
import { SessionJobs } from "./session-jobs.tsx";
import { Terminal } from "./terminal.tsx";
import type { HerdrPane, HerdrSnapshot } from "./types.ts";
import { useMaximize } from "./use-maximize.ts";
import { connectionProblem, postJson, serverNotRunning } from "./use-poll.ts";

type Props = SidePartProps<string | undefined>;
export function HerdrPaneView(props: Props) {
	return (
		<FileLinks session={props.session}>
			<Panel key={props.session} {...props} />
		</FileLinks>
	);
}

function Panel({ session, conversation, route }: Props) {
	const { t } = useMessages(messages);
	const root = useRef<HTMLElement>(null);
	const { maximized, toggleMaximize, restore } = useMaximize(root);
	const [visible, setVisible] = useState(false);
	const [width, setWidth] = useState(0);
	const compact = width < 700;
	const [view, update] = useAppearance();
	const { size, wrap, theme } = view;
	const [hide, setHide] = useState(false);
	const [menu, setMenu] = useState<"switch" | "new" | "more" | "projectShell" | "diagnostics">();
	const menuButton = useRef<HTMLElement | null>(null);
	const titleButton = useRef<HTMLButtonElement>(null);
	const [busy, setBusy] = useState<"focus" | "create" | "manage" | "control">();
	const [problem, setProblem] = useState("");
	const [find, setFind] = useState(false);
	const [awaiting, setAwaiting] = useState<{ pane: string; terminal?: string }>();
	const [changed, setChanged] = useState<{ id: string; tab: string; closed: boolean }>();
	const [connection, restart] = useState(0);
	const [mirrorKey, setMirrorKey] = useState<string>();
	const split = mirrorKey !== undefined;
	useLayoutEffect(() => {
		if (menu && menu !== "switch" && menu !== "projectShell")
			root.current?.querySelector<HTMLElement>("[data-pop] button")?.focus();
	}, [menu]);

	useLayoutEffect(() => {
		const node = root.current;
		if (!node) return;
		const resize = new ResizeObserver(([entry]) => {
			setWidth(Math.round(entry.contentRect.width));
		});
		resize.observe(node);
		const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
		observer.observe(node);
		return () => {
			resize.disconnect();
			observer.disconnect();
		};
	}, []);
	const { body, error, problem: snapshotProblemState, local: stateLocal, refresh } = useHerdrState(visible);
	const snapshotProblem = snapshotProblemState ?? (error ? connectionProblem(new Error(error)) : undefined);
	const localTarget = stateLocal ?? body?.local;
	const canStartLocal =
		localTarget === true && snapshotProblem?.kind === "offline" && serverNotRunning(snapshotProblem);
	const [starting, setStarting] = useState(false);
	const [startError, setStartError] = useState<StartProblem>();
	const startingRef = useRef(false);
	const startServer = useCallback(
		async (trigger: "auto" | "manual") => {
			if (startingRef.current) return;
			startingRef.current = true;
			setStarting(true);
			setStartError(undefined);
			try {
				const result = await postJson(SERVER_PATH, { trigger });
				if (result.ok !== true) {
					setStartError({ code: "start_failed", diagnostic: String(result.error ?? "Unexpected response") });
				} else if (result.state === "failed") {
					setStartError({
						code: typeof result.code === "string" ? result.code : "start_failed",
						diagnostic: typeof result.diagnostic === "string" ? result.diagnostic : "",
					});
				} else if (result.state === "started" || result.state === "already_running") {
					refresh.current();
				}
			} catch (err) {
				setStartError({
					code: connectionProblem(err).code ?? "start_failed",
					diagnostic: err instanceof Error ? err.message : String(err),
				});
			} finally {
				startingRef.current = false;
				setStarting(false);
			}
		},
		[refresh],
	);
	const autoChecked = useRef(false);
	useEffect(() => {
		if (!visible || autoChecked.current) return;
		if (!body && !error) return;
		autoChecked.current = true;
		if (canStartLocal) void startServer("auto");
	}, [visible, body, error, canStartLocal, startServer]);
	useEffect(() => {
		if (!snapshotProblem) setStartError(undefined);
	}, [snapshotProblem]);
	const failureText = (err: unknown) => {
		const info = connectionProblem(err);
		if (info.kind === "offline") return t("offlineTitleLost");
		if (info.kind === "auth") return info.reason === "forbidden" ? t("authForbiddenTitle") : t("authSignInTitle");
		return err instanceof Error ? err.message : String(err);
	};
	const snapshot: HerdrSnapshot = body?.snapshot ?? {};
	const target = parseRunRoute(route.value);
	const selected = selectPane(snapshot, session, target.terminal, conversation);
	const key = selected && paneKey(selected);
	const { pins, recent, toggle: pin } = useFavorites(session, key);
	const pinKeys = pins.map((p) => p.pane);
	const panes = snapshot.panes ?? [];
	const files = useHerdrFiles(
		session,
		conversation,
		body?.local === true,
		selected ? locationOf(selected) : "",
		body?.target,
	);
	const { quote, expanded, resume, sheet } = useQuoteReview(session, conversation);
	const returnToChat = useReturnToChat();
	const [quoteRequest, requestQuote] = useState(0);
	const waiting = panes.filter((p) => p.agent_status === "blocked");
	const ownWaiting = waiting.filter((p) => belongs(p, session));
	const queue = [...ownWaiting, ...waiting.filter((p) => !ownWaiting.includes(p))];
	const next =
		queue.find((p) => p !== selected && queue.indexOf(p) > queue.indexOf(selected!)) ??
		queue.find((p) => p !== selected);
	const fast = selected ? shortcuts(panes, selected, session, pinKeys, recent) : [];
	const previous = recent.map((id) => panes.find((p) => paneKey(p) === id)).find((p) => p && p !== selected);
	const pinned = !!key && pinKeys.includes(key);
	const label = selected ? paneName(selected) : undefined;
	useTabLabel(session, key, label);
	const monitored = mirrorKey ? panes.find((p) => p !== selected && paneKey(p) === mirrorKey) : undefined;
	const [agent, setAgent] = useState<string>();
	// A tool card or a composer notice can promote the monitor without calling pick().
	const lastPrimary = useRef<string | undefined>(undefined);
	useLayoutEffect(() => {
		if (!key) return;
		const old = lastPrimary.current;
		if (key === mirrorKey && key !== old) setMirrorKey(old);
		lastPrimary.current = key;
	}, [key, mirrorKey]);
	const current = useRef<string | undefined>(undefined);
	useLayoutEffect(() => {
		current.current = key;
		return () => {
			current.current = undefined;
		};
	}, [key]);
	// A tool card can navigate while a drawer is open. Drop stale menus and unfinished creation jumps.
	const previousRoute = useRef(route.value);
	useLayoutEffect(() => {
		if (previousRoute.current === route.value) return;
		previousRoute.current = route.value;
		setMenu(undefined);
		setProblem("");
		setAwaiting(undefined);
		setFind(false);
	}, [route.value]);
	// Pin the initial choice in Pi's route. Herdr focus changes must never retarget typed keys.
	useEffect(() => {
		if (key && !route.value) route.replace(key);
	}, [key, route]);
	useEffect(() => {
		if (!awaiting) return;
		const pane = snapshot.panes?.find((p) =>
			awaiting.terminal ? p.terminal_id === awaiting.terminal : p.pane_id === awaiting.pane,
		);
		if (pane) {
			setAwaiting(undefined);
			route.go(paneKey(pane));
			return;
		}
	}, [awaiting, snapshot.panes, route]);
	const gone = t("gone");
	useEffect(() => {
		if (!awaiting) return;
		const timer = setTimeout(() => {
			setAwaiting(undefined);
			setProblem(gone);
		}, 7000);
		return () => clearTimeout(timer);
	}, [awaiting, gone]);
	const job = selected?.lastRun;
	const jobLabel =
		job?.state === "running"
			? t("activityRunning")
			: job?.state === "pending"
				? t("jobPending")
				: job?.state === "ready"
					? t("jobReady")
					: job?.state === "unknown"
						? t("jobUnknown")
						: undefined;
	const workspace = snapshot.workspaces?.find((w) => w.workspace_id === selected?.workspace_id);
	const tab = snapshot.tabs?.find((item) => item.tab_id === selected?.tab_id);
	const rail = !compact && !hide;
	useEffect(() => {
		if ((rail && menu === "switch") || (!selected && menu === "more")) setMenu(undefined);
	}, [rail, menu, selected]);
	function toggle(next: typeof menu) {
		menuButton.current = document.activeElement as HTMLElement;
		setProblem("");
		setMenu(menu === next ? undefined : next);
	}
	function closeMenu(focus: "button" | "title" | "none" = "button") {
		setMenu(undefined);
		requestAnimationFrame(() => {
			if (focus === "title") titleButton.current?.focus();
			else if (focus === "button") menuButton.current?.focus();
		});
	}
	function dismiss() {
		closeMenu("button");
	}
	function pick(p: HerdrPane, destination = paneKey(p)) {
		closeMenu("title");
		setAwaiting(undefined);
		setProblem("");
		setFind(false);
		// Choosing the monitored pane as primary hands the old primary to the monitor instead of mirroring one pane.
		if (p === monitored && key) setMirrorKey(key);
		if (destination !== route.value) route.go(destination);
	}
	function openMonitor() {
		const other =
			panes.find((p) => p !== selected && belongs(p, session)) ??
			panes.find((p) => p !== selected && (p.agent_status === "blocked" || p.agent)) ??
			panes.find((p) => p !== selected);
		if (!other) return;
		setMirrorKey(paneKey(other));
		setFind(false);
	}
	async function act(payload: Record<string, unknown>, create: boolean) {
		const from = key;
		setProblem("");
		setBusy(create ? "create" : "focus");
		closeMenu("none");
		try {
			const result = await postJson(
				create ? CREATE_PATH : FOCUS_PATH,
				create && payload.kind === "split" ? { ...payload, terminal: selected?.terminal_id } : payload,
			);
			if (create && from === current.current) {
				setAwaiting({
					pane: String(result.pane),
					terminal: typeof result.terminal === "string" ? result.terminal : undefined,
				});
				setFind(false);
			}
			refresh.current();
		} catch (err) {
			setProblem(failureText(err));
		} finally {
			setBusy(undefined);
		}
	}
	const transitioning = !!changed && changed.id === key && (changed.closed || changed.tab === selected?.tab_id);
	const splitAvailable = !!selected?.terminal_id;
	useEffect(() => {
		if (changed && !changed.closed && changed.id === key && selected?.tab_id !== changed.tab) setChanged(undefined);
	}, [changed, key, selected?.tab_id]);
	const unavailable = transitioning || !!error || !!busy || !!awaiting || !body;
	async function control(action: "take" | "release") {
		if (!selected?.terminal_id || unavailable) return;
		setBusy("control");
		setProblem("");
		closeMenu("title");
		try {
			await postJson(CONTROL_PATH, { pane: selected.pane_id, terminal: selected.terminal_id, action });
			refresh.current();
		} catch (err) {
			if (current.current === key) setProblem(failureText(err));
		} finally {
			setBusy(undefined);
		}
	}
	async function manage(payload: Record<string, string>) {
		if (!selected?.terminal_id || unavailable) return;
		setBusy("manage");
		setProblem("");
		if (payload.action !== "resize") closeMenu(payload.action === "close" ? "title" : "none");
		try {
			await postJson(MANAGE_PATH, { ...payload, pane: selected.pane_id, terminal: selected.terminal_id });
			if (key && (payload.action === "close" || payload.action === "move"))
				setChanged({ id: key, tab: selected.tab_id, closed: payload.action === "close" });
			if (payload.action === "close" && key && pinned) pin(key);
			if (payload.action === "resize") closeMenu("button");
			refresh.current();
		} catch (err) {
			closeMenu("button");
			setProblem(failureText(err));
		} finally {
			setBusy(undefined);
		}
	}
	function switcher() {
		if (rail) root.current?.querySelector<HTMLInputElement>("nav input")?.focus();
		else toggle("switch");
	}
	function reconnect() {
		closeMenu("title");
		refresh.current();
		restart((n) => n + 1);
	}
	const canNavigate = visible && !expanded && !menu;
	useCommand(paneCommands.maximizeCmd, canNavigate ? toggleMaximize : undefined);
	useCommand(paneCommands.diagnosticsCmd, canNavigate ? () => toggle("diagnostics") : undefined);
	useCommand(paneCommands.reconnectCmd, canNavigate ? reconnect : undefined);
	useCommand(paneCommands.swapCmd, canNavigate && monitored && key ? () => pick(monitored) : undefined);
	useCommand(paneCommands.previousCmd, canNavigate && previous ? () => pick(previous) : undefined);
	const canControl = canNavigate && !unavailable && !!selected?.terminal_id;
	useCommand(paneCommands.takeCmd, canControl && !selected?.controlUntil ? () => void control("take") : undefined);
	useCommand(
		paneCommands.releaseCmd,
		canControl && selected?.controlUntil ? () => void control("release") : undefined,
	);
	useCommand(
		paneCommands.monitorCmd,
		canNavigate && (split || (!!selected && panes.length > 1))
			? () => (split ? setMirrorKey(undefined) : openMonitor())
			: undefined,
	);
	useCommand(paneCommands.switchCmd, canNavigate ? switcher : undefined);
	useCommand(
		paneCommands.shellCmd,
		canNavigate && files.projectFolder && !unavailable ? () => toggle("projectShell") : undefined,
	);
	useCommand(paneCommands.newCmd, canNavigate && !unavailable ? () => toggle("new") : undefined);
	useCommand(paneCommands.findCmd, canNavigate && selected ? () => setFind(true) : undefined);
	useCommand(paneCommands.quoteCmd, canNavigate && selected ? () => requestQuote((v) => v + 1) : undefined);
	useCommand(paneCommands.attentionCmd, canNavigate && next ? () => pick(next) : undefined);
	const sidebar = (
		<Navigator
			{...{ snapshot, session, selected, pick, pins: pinKeys, agent, setAgent }}
			project={
				<>
					<LinkedTerminals {...{ snapshot, session, conversation }} open={pick} />
					<Deliveries
						key={JSON.stringify([session, conversation])}
						{...{ snapshot, session, conversation }}
						open={pick}
					/>
					<CoreView state={body?.core} />
					<DevServices session={session} snapshot={snapshot} />
					<SessionJobs
						{...{ snapshot, session, selected, monitor: monitored, open: pick }}
						watch={(p) => {
							setMirrorKey(p === monitored ? undefined : paneKey(p));
							closeMenu("title");
						}}
					/>
					{files.projectFolder && (
						<ProjectPanes
							create={unavailable ? undefined : () => toggle("projectShell")}
							folder={files.projectFolder}
							panes={panes}
							selected={selected}
							monitor={monitored}
							session={session}
							open={(primary, secondary) => {
								pick(primary);
								setMirrorKey(secondary && paneKey(secondary));
							}}
						/>
					)}
				</>
			}
			close={rail ? undefined : dismiss}
		/>
	);
	return (
		<section
			className={s.panel}
			ref={root}
			data-herdr=""
			data-maximized={maximized || undefined}
			data-theme={theme}
			aria-label={t("paneTitle")}
			onKeyDown={(e) => {
				if (e.key === "Escape" && menu) {
					e.stopPropagation();
					dismiss();
				} else if (
					e.key === "Escape" &&
					maximized &&
					!expanded &&
					!find &&
					!e.defaultPrevented &&
					!(e.target instanceof HTMLTextAreaElement)
				) {
					e.stopPropagation();
					restore();
				}
			}}
		>
			{rail && (
				<div className={s.rail} inert={!!menu || expanded}>
					{sidebar}
				</div>
			)}
			<div className={s.main} inert={!!menu || expanded}>
				<header className={s.bar}>
					{!compact && (
						<IconButton
							label={rail ? t("fit") : t("show")}
							active={rail || menu === "switch"}
							onClick={() => setHide(!hide)}
						>
							<ViewColumn2Icon />
						</IconButton>
					)}
					{returnToChat && (
						<IconButton
							label={t("backToChat")}
							onClick={() => {
								restore();
								returnToChat();
							}}
						>
							<ChatBubbleIcon />
						</IconButton>
					)}
					<button
						type="button"
						ref={titleButton}
						className={s.title}
						aria-label={t("switchPane")}
						aria-expanded={menu === "switch"}
						title={selected ? `${locationOf(selected)} · ${selected.pane_id}` : t("paneTitle")}
						onClick={switcher}
					>
						<span className={s.mark}>{selected?.agent ? <SmartToyIcon /> : <HerdrMark />}</span>
						<span className={s.identity}>
							<strong>
								{pinned && <KeepIcon />}
								<span>{label ?? t("paneTitle")}</span>
								<KeyboardArrowDownIcon />
							</strong>
							{selected && (
								<span className={s.path} title={selected.controlUntil ? t("takeHint") : t("runControlHint")}>
									{jobLabel && selected.controlUntil !== null ? (
										<>
											{t(selected.controlUntil ? "manualControl" : "sharedControl")} · {jobLabel} · {job?.id}
										</>
									) : (
										<>
											{workspace?.label || selected.workspace_id}
											<b>/</b>
											{tab?.label || selected.tab_id}
										</>
									)}
								</span>
							)}
						</span>
					</button>
					{selected && <Status pane={selected} />}
					{next && (
						<button
							className={s.attention}
							title={`${t("nextAgent")} · ${paneName(next)}${ownWaiting.length ? ` · ${t("ownShells")} ${ownWaiting.length}` : ""}`}
							aria-label={`${t("nextAgent")}${ownWaiting.length ? `, ${ownWaiting.length} ${t("ownShells")}` : ""}`}
							type="button"
							data-own={ownWaiting.length ? "true" : undefined}
							onClick={() => pick(next)}
						>
							<i />
							{waiting.length}
						</button>
					)}
					<IconButton
						label={maximized ? t("restorePanel") : t("maximize")}
						active={maximized}
						onClick={toggleMaximize}
					>
						{maximized ? <ViewColumn2Icon /> : <OpenInFullIcon />}
					</IconButton>
					<IconButton label={t("search")} active={find} disabled={!selected} onClick={() => setFind(!find)}>
						<SearchIcon />
					</IconButton>
					<IconButton
						label={split ? t("closeMonitor") : t("monitor")}
						title={t("monitorHint")}
						active={split}
						disabled={!split && (!selected || panes.length < 2)}
						onClick={() => (split ? setMirrorKey(undefined) : openMonitor())}
					>
						<CallSplitIcon />
					</IconButton>
					<IconButton
						label={t("newMenu")}
						popup="menu"
						expanded={menu === "new"}
						disabled={unavailable}
						onClick={() => toggle("new")}
					>
						<AddIcon />
					</IconButton>
					<IconButton
						label={t(selected ? "more" : "diagnostics")}
						popup={selected ? "menu" : "dialog"}
						expanded={menu === "more" || menu === "diagnostics"}
						onClick={() => toggle(selected ? "more" : "diagnostics")}
					>
						<MoreHorizIcon />
					</IconButton>
				</header>
				{selected?.controlUntil === null && (
					<div className={s.controlNotice} role="alert">
						{t("controlError")}
					</div>
				)}
				{!!selected?.controlUntil && (
					<div className={s.controlNotice} title={t("takeHint")}>
						<span>
							{t("held")}{" "}
							<strong>
								{new Date(selected.controlUntil).toLocaleTimeString(undefined, {
									hour: "2-digit",
									minute: "2-digit",
								})}
							</strong>
						</span>
						<button type="button" disabled={unavailable} onClick={() => void control("release")}>
							{t("release")}
						</button>
					</div>
				)}
				{!rail && selected && fast.length > 0 && (
					<section className={s.fast} aria-label={t("quickPanes")}>
						{previous && (
							<IconButton label={t("previousPane")} onClick={() => pick(previous)}>
								<ReplyIcon />
							</IconButton>
						)}
						{fast.map((p) => (
							<button
								type="button"
								key={paneKey(p)}
								onClick={() => pick(p)}
								title={`${paneName(p)} · ${locationOf(p)}`}
								data-state={p.agent_status}
							>
								{pinKeys.includes(paneKey(p)) ? <KeepIcon /> : p.agent ? <SmartToyIcon /> : <TerminalIcon />}
								<span>{paneName(p)}</span>
							</button>
						))}
					</section>
				)}
				{problem && !snapshotProblem && (
					<div role="alert" className={s.alert}>
						<span>{problem}</span>
						<button
							type="button"
							onClick={() => {
								setProblem("");
								refresh.current();
							}}
						>
							{t("close")}
						</button>
					</div>
				)}
				{snapshotProblem && selected && (
					<ConnectionNotice
						problem={snapshotProblem}
						hadBody={!!body}
						onRetry={reconnect}
						start={
							canStartLocal
								? {
										available: true,
										starting,
										error: startError,
										onStart: () => void startServer("manual"),
									}
								: undefined
						}
						banner
					/>
				)}
				<div className={s.stage} data-split={split ? (width < (rail ? 940 : 660) ? "stack" : "row") : undefined}>
					<div className={s.primary}>
						{selected && key ? (
							<Terminal
								reconnect={connection}
								key={`${selected.pane_id}/${key}`}
								pane={selected}
								originSession={belongs(selected, session) ? session : undefined}
								conversation={conversation}
								runId={target.runId}
								clearRun={() => route.replace(key)}
								{...{ size, wrap, find, visible, files, quote, quoteRequest }}
								disconnected={transitioning || !!error || !!awaiting || busy === "create" || busy === "manage"}
								closeFind={() => setFind(false)}
							/>
						) : (
							<div className={s.empty} data-loading={!body && !error ? "true" : undefined}>
								{!body && !error && <span className={s.loadingBar} aria-hidden="true" />}
								<span className={s.mark}>
									<HerdrMark />
								</span>
								{snapshotProblem ? (
									<ConnectionNotice
										problem={snapshotProblem}
										hadBody={!!body}
										onRetry={reconnect}
										start={
											canStartLocal
												? {
														available: true,
														starting,
														error: startError,
														onStart: () => void startServer("manual"),
													}
												: undefined
										}
									/>
								) : (
									<>
										<strong>
											{!body || awaiting ? t("connecting") : route.value ? t("gone") : t("empty")}
										</strong>
										{body &&
											!awaiting &&
											(snapshot.panes?.length ? (
												<button
													type="button"
													onClick={() =>
														rail
															? root.current?.querySelector<HTMLInputElement>("nav input")?.focus()
															: toggle("switch")
													}
												>
													{t("select")}
												</button>
											) : (
												<>
													<span>{t("newHint")}</span>
													<button type="button" onClick={() => toggle("new")}>
														{t("workspace")}
													</button>
												</>
											))}
									</>
								)}
							</div>
						)}
					</div>
					{split && (
						<section className={s.monitor} aria-label={t("monitor")}>
							<div className={s.monitorBar}>
								<span className={s.monitorTag} title={t("monitorHint")}>
									<MonitoringIcon />
									{t("monitorReadOnly")}
								</span>
								<select
									aria-label={t("monitorTarget")}
									title={t("monitorTarget")}
									value={mirrorKey}
									onChange={(e) => setMirrorKey(e.target.value || undefined)}
								>
									{!monitored && <option value={mirrorKey}>{t("monitorGone")}</option>}
									{panes
										.filter((p) => p !== selected)
										.map((p) => (
											<option key={paneKey(p)} value={paneKey(p)}>
												{paneName(p)}
												{" · "}
												{locationOf(p).split("/").filter(Boolean).at(-1) || p.pane_id}
											</option>
										))}
								</select>
								<IconButton
									label={t("swapPanes")}
									disabled={!monitored || !key}
									onClick={() => monitored && pick(monitored)}
								>
									<ViewAgendaIcon />
								</IconButton>
								<IconButton label={t("closeMonitor")} onClick={() => setMirrorKey(undefined)}>
									<CloseIcon />
								</IconButton>
							</div>
							{monitored ? (
								<Terminal
									reconnect={connection}
									key={`${monitored.pane_id}/${paneKey(monitored)}`}
									pane={monitored}
									{...{ size, wrap, find: false, visible, files, quoteRequest: 0 }}
									monitor
									disconnected={!!error || !!busy}
									closeFind={() => {}}
								/>
							) : (
								<div className={s.monitorEmpty}>{t("monitorGone")}</div>
							)}
						</section>
					)}
				</div>
				{resume}
			</div>
			{sheet}
			{menu && (
				<>
					<button type="button" className={s.scrim} tabIndex={-1} aria-label={t("close")} onClick={dismiss} />
					{menu === "diagnostics" ? (
						<Diagnostics onClose={dismiss} />
					) : menu === "switch" ? (
						sidebar
					) : menu === "new" || menu === "projectShell" ? (
						<Create
							initialShell={menu === "projectShell"}
							panes={panes}
							pick={pick}
							session={session}
							splitAvailable={splitAvailable}
							key={key}
							projectFolder={files.projectFolder}
							pane={selected}
							onCancel={dismiss}
							submit={(payload) => void act(payload, true)}
						/>
					) : (
						selected && (
							<PaneActions
								linkAction={
									<LinkAction
										key={`${session}/${conversation}/${key}`}
										{...{ snapshot, session, conversation, dismiss }}
										pane={selected}
										disabled={unavailable}
									/>
								}
								key={key}
								pane={selected}
								diagnostics={() => setMenu("diagnostics")}
								{...{ snapshot, view, update, dismiss, manage, pinned, control, reconnect }}
								disabled={unavailable}
								togglePin={() => {
									if (key) pin(key, label);
									dismiss();
								}}
								focus={(payload) => void act(payload, false)}
								refresh={() => {
									refresh.current();
									closeMenu("button");
								}}
							/>
						)
					)}
				</>
			)}
		</section>
	);
}

function Status({ pane }: { pane: HerdrPane }) {
	const { t } = useMessages(messages);
	const state = pane.agent_status;
	if (!pane.agent || !(state === "working" || state === "blocked" || state === "idle" || state === "done"))
		return null;
	return (
		<span className={s.status} data-state={state} title={`${pane.agent} · ${t(state)}`}>
			<i />
			{t(state)}
		</span>
	);
}
function Navigator({
	project,
	pins,
	snapshot,
	session,
	selected,
	pick,
	close,
	agent,
	setAgent,
}: {
	snapshot: HerdrSnapshot;
	project?: React.ReactNode;
	pins: string[];
	session: string;
	selected?: HerdrPane;
	pick: (pane: HerdrPane) => void;
	close?: () => void;
	agent?: string;
	setAgent: (agent: string | undefined) => void;
}) {
	const { t } = useMessages(messages);
	const [query, setQuery] = useState("");
	const [scope, setScope] = useState<Scope | "pinned">("all");
	const all = snapshot.panes ?? [];
	const agents = Array.from(new Set(all.map((p) => p.agent).filter((a): a is string => !!a))).sort((a, b) =>
		a.localeCompare(b),
	);
	const activeAgent = agent && agents.includes(agent) ? agent : undefined;
	const scoped = scope === "pinned" ? all.filter((p) => pins.includes(paneKey(p))) : all;
	const counts = { working: 0, blocked: 0, idle: 0, done: 0 };
	const states = ["blocked", "working", "idle", "done"] as const;
	const filtered = activeAgent ? scoped.filter((p) => p.agent === activeAgent) : scoped;
	const groups = groupsOf({ ...snapshot, panes: filtered }, session, scope === "pinned" ? "all" : scope, query);
	const results = groups.flatMap((group) => group.rows.flatMap((row) => row.panes));
	for (const p of results) {
		if (!p.agent) continue;
		const state = p.agent_status;
		if (state === "working" || state === "blocked" || state === "idle" || state === "done") counts[state]++;
	}
	const quick = states
		.flatMap((state) => results.filter((p) => p.agent && p.agent_status === state))
		.sort((a, b) => Number(belongs(b, session)) - Number(belongs(a, session)));
	const search = useRef<HTMLInputElement>(null);
	const id = selected?.pane_id;
	const drawer = !!close;
	useEffect(() => {
		if (drawer && matchMedia("(pointer:fine)").matches) search.current?.focus();
	}, [drawer]);
	useEffect(() => {
		if (id) {
			const tree = search.current?.closest("nav")?.querySelector<HTMLElement>("[data-pane-tree]");
			const selectedRow = tree?.querySelector<HTMLElement>("[data-pane-row][aria-current=true]");
			if (tree && selectedRow && !drawer) {
				const rect = selectedRow.getBoundingClientRect(),
					bounds = tree.getBoundingClientRect();
				if (rect.top < bounds.top) tree.scrollTop += rect.top - bounds.top;
				else if (rect.bottom > bounds.bottom) tree.scrollTop += rect.bottom - bounds.bottom;
			}
		}
	}, [id, drawer]);
	const blocked = snapshot.panes?.filter((p) => p.agent_status === "blocked").length;
	function step(event: React.KeyboardEvent<HTMLElement>) {
		if (event.nativeEvent.isComposing || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
		const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[aria-current]"));
		if (!buttons.length) return;
		event.preventDefault();
		event.stopPropagation();
		const now = buttons.indexOf(document.activeElement as HTMLButtonElement);
		if (now === 0 && event.key === "ArrowUp") search.current?.focus();
		else if (now === -1 && event.key === "ArrowUp") buttons.at(-1)?.focus();
		else buttons[event.key === "ArrowUp" ? now - 1 : (now + 1) % buttons.length]?.focus();
	}
	return (
		<nav className={s.nav} onKeyDown={step} data-drawer={!!close} aria-label={t("switchPane")}>
			<div className={s.filter}>
				<SearchIcon />
				<input
					type="search"
					ref={search}
					placeholder={t("searchPanes")}
					aria-label={t("searchPanes")}
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.nativeEvent.isComposing && groups.length)
							pick(groups[0].rows[0].panes[0]);
						if (e.key === "Escape" && query) {
							e.stopPropagation();
							setQuery("");
						}
					}}
				/>
				{activeAgent && (
					<button
						type="button"
						className={s.agentChip}
						aria-label={`${t("agentFilter")}: ${activeAgent}`}
						title={t("clearAgent")}
						onClick={() => setAgent(undefined)}
					>
						<SmartToyIcon />
						<span>{activeAgent}</span>
						<CloseIcon />
					</button>
				)}
				{close && (
					<IconButton label={t("close")} onClick={close}>
						<CloseIcon />
					</IconButton>
				)}
			</div>
			<div className={s.scopes}>
				{(["all", "mine", "attention", "pinned"] as const).map((item) =>
					((item === "attention" && !blocked) || (item === "pinned" && !pins.length)) && scope !== item ? null : (
						<button
							type="button"
							key={item}
							aria-pressed={scope === item}
							data-scope={item}
							onClick={() => setScope(item)}
							aria-label={t(item)}
							title={t(item)}
						>
							{item === "pinned" ? (
								<KeepIcon />
							) : item === "attention" ? (
								<>
									<i />
									{t("attention")} <span>{blocked ?? 0}</span>
								</>
							) : (
								t(item)
							)}
						</button>
					),
				)}
			</div>
			{agents.length > 0 && (
				<div className={s.agentBar}>
					<div className={s.agents} role="toolbar" aria-label={t("agentFilter")}>
						<button type="button" aria-pressed={!activeAgent} onClick={() => setAgent(undefined)}>
							{t("allAgents")}
						</button>
						{agents.map((name) => (
							<button
								type="button"
								key={name}
								aria-pressed={activeAgent === name}
								title={`${t("agentFilter")}: ${name}`}
								onClick={() => setAgent(activeAgent === name ? undefined : name)}
							>
								{name}
							</button>
						))}
					</div>
					<div className={s.states} role="toolbar" aria-label={t("agentOverview")}>
						{states.map((state) =>
							counts[state] > 0 || state === "blocked" ? (
								<button
									type="button"
									key={state}
									data-state={state}
									disabled={counts[state] === 0}
									aria-label={`${t(state)} ${counts[state]}`}
									title={t(state)}
									onClick={() => {
										const target =
											quick.slice(quick.indexOf(selected!) + 1).find((p) => p.agent_status === state) ??
											quick.find((p) => p.agent_status === state);
										if (target) pick(target);
									}}
								>
									<i />
									{t(state)}
									<span>{counts[state]}</span>
								</button>
							) : null,
						)}
					</div>
				</div>
			)}
			<div className={s.tree} data-pane-tree="">
				{!query && !activeAgent && scope === "all" && project}
				{groups.length === 0 && (
					<div className={s.none}>
						{scope === "pinned" && !pins.length ? t("noPinned") : t("noMatches")}
						<button
							type="button"
							onClick={() => {
								setQuery("");
								setScope("all");
								setAgent(undefined);
							}}
						>
							{t("clearFilter")}
						</button>
					</div>
				)}
				{groups.map(({ workspace, rows }) => (
					<div key={workspace.workspace_id} className={s.group}>
						<div className={s.folder}>
							<FolderIcon />
							<strong>{workspace.label || workspace.workspace_id}</strong>
							<span>{rows.reduce((n, g) => n + g.panes.length, 0)}</span>
						</div>
						{rows.map(({ id, tab, panes }) => (
							<div key={id}>
								{(rows.length > 1 || !!tab?.label) && <div className={s.tabLabel}>{tab?.label || id}</div>}
								{panes.map((p) => (
									<button
										type="button"
										key={p.pane_id}
										className={s.row}
										data-pane-row=""
										aria-current={p === selected}
										aria-label={`${paneName(p)} · ${p.pane_id}`}
										title={`${p.pane_id} · ${locationOf(p)}`}
										onClick={() => pick(p)}
									>
										<span className={s.tile} data-state={p.agent_status}>
											{pins.includes(paneKey(p)) ? (
												<KeepIcon />
											) : p.agent ? (
												<SmartToyIcon />
											) : (
												<TerminalIcon />
											)}
										</span>
										<span className={s.label}>
											<strong>{paneName(p)}</strong>
											<span>{p.agent || locationOf(p).split("/").at(-1) || p.pane_id}</span>
										</span>
										{p.focused && (
											<span className={s.focus} title={t("focused")}>
												⌖
											</span>
										)}
										<Status pane={p} />
										{belongs(p, session) && <small>{t("mine")}</small>}
									</button>
								))}
							</div>
						))}
					</div>
				))}
			</div>
		</nav>
	);
}
function Create({
	initialShell,
	panes,
	pick,
	session,
	splitAvailable,
	projectFolder,
	pane,
	submit,
	onCancel,
}: {
	initialShell: boolean;
	panes: readonly HerdrPane[];
	pick: (p: HerdrPane) => void;
	pane?: HerdrPane;
	projectFolder?: string;
	session: string;
	splitAvailable: boolean;
	submit: (payload: Record<string, unknown>) => void;
	onCancel: () => void;
}) {
	const { t } = useMessages(messages);
	const [kind, setKind] = useState<"tab" | "workspace" | "shell" | undefined>(initialShell ? "shell" : undefined);
	const { t: placementText } = useMessages(placementMessages);
	const [inWorkspace, setInWorkspace] = useState(false);
	const nameRef = useRef<HTMLInputElement>(null);
	useLayoutEffect(() => {
		if (kind) nameRef.current?.focus();
	}, [kind]);
	const [name, setName] = useState("");
	const [cwd, setCwd] = useState(
		initialShell ? (projectFolder ?? "") : (pane && locationOf(pane)) || projectFolder || "",
	);
	const matching =
		kind === "shell" && name.trim()
			? panes.filter((p) => belongs(p, session) && p.tokens?.pi_roam_shell === name.trim())
			: [];
	const existing = matching.length === 1 ? matching[0] : undefined;
	return (
		<div className={s.pop} data-pop="">
			{kind ? (
				<form
					onSubmit={(event) => {
						event.preventDefault();
						if (matching.length) return;
						submit({
							kind,
							...(kind === "shell" ? { session } : {}),
							...(kind === "shell" && inWorkspace && pane?.terminal_id
								? {
										placement: {
											pane: pane.pane_id,
											terminal: pane.terminal_id,
											workspace: pane.workspace_id,
										},
									}
								: {}),
							...(kind === "tab" ? { workspace: pane?.workspace_id } : {}),
							label: name.trim() || undefined,
							cwd: cwd.trim() || undefined,
						});
					}}
				>
					<strong>{t(kind)}</strong>
					{kind === "shell" && <span className={s.muted}>{t("shellHint")}</span>}
					<input
						aria-label={t("name")}
						ref={nameRef}
						placeholder={t("name")}
						maxLength={kind === "shell" ? 32 : 256}
						pattern={kind === "shell" ? "[a-z][a-z0-9_\\-]{0,31}" : undefined}
						value={name}
						onChange={(e) => setName(e.target.value)}
					/>
					{kind === "shell" && pane?.terminal_id && (
						<label className={s.placement}>
							<input
								type="checkbox"
								checked={inWorkspace}
								onChange={(event) => setInWorkspace(event.target.checked)}
							/>
							<span>
								{placementText("inWorkspace")} · {pane.workspace_id}
							</span>
						</label>
					)}
					{matching.length > 0 && (
						<output className={s.shellWarn}>
							{t("shellTaken")} {existing && locationOf(existing)}
						</output>
					)}
					<label>
						{t("directory")}
						<input placeholder="/" maxLength={4096} value={cwd} onChange={(e) => setCwd(e.target.value)} />
					</label>
					{projectFolder && cwd !== projectFolder && (
						<button type="button" title={projectFolder} onClick={() => setCwd(projectFolder)}>
							<FolderIcon />
							{t("projectFolder")}
						</button>
					)}
					<div>
						<button type="button" onClick={onCancel}>
							{t("cancel")}
						</button>
						{existing && (
							<button type="button" title={locationOf(existing)} onClick={() => pick(existing)}>
								{t("useExisting")}
							</button>
						)}
						<button type="submit" disabled={matching.length > 0}>
							{t("create")}
						</button>
					</div>
				</form>
			) : (
				<>
					<button
						type="button"
						onClick={() => {
							setKind("shell");
							if (projectFolder) setCwd(projectFolder);
						}}
					>
						<HerdrMark />
						{t("shell")}
					</button>
					<button type="button" onClick={() => setKind("workspace")}>
						<FolderIcon />
						{t("workspace")}
					</button>
					{pane && (
						<>
							<button type="button" onClick={() => setKind("tab")}>
								<LayersIcon />
								{t("tab")}
							</button>
							<hr />
							<button
								type="button"
								disabled={!splitAvailable}
								onClick={() => submit({ kind: "split", direction: "right", pane: pane.pane_id })}
							>
								<ViewColumn2Icon />
								{t("right")}
							</button>
							<button
								type="button"
								disabled={!splitAvailable}
								onClick={() => submit({ kind: "split", direction: "down", pane: pane.pane_id })}
							>
								<ViewAgendaIcon />
								{t("down")}
							</button>
						</>
					)}
				</>
			)}
		</div>
	);
}
