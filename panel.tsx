import {
	AddIcon,
	ChatBubbleIcon,
	CloseIcon,
	FolderIcon,
	KeepIcon,
	KeyboardArrowDownIcon,
	LayersIcon,
	MoreHorizIcon,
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
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "./icon-button.tsx";
import { messages } from "./messages.ts";
import { belongs, groupsOf, locationOf, paneKey, paneName, type Scope, selectPane } from "./navigation.ts";
import { PaneActions } from "./pane-actions.tsx";
import s from "./panel.module.css";
import { CREATE_PATH, FOCUS_PATH, MANAGE_PATH, STATE_PATH } from "./paths.ts";
import { HerdrMark, paneCommands, usePiDraft, useReturnToChat, useTabLabel } from "./pi-chat.tsx";
import { useHerdrFiles } from "./pi-files.tsx";
import { shortcuts, useAppearance, useFavorites } from "./preferences.ts";
import { Terminal } from "./terminal.tsx";
import type { HerdrPane, HerdrSnapshot } from "./types.ts";
import { postJson, usePoll } from "./use-poll.ts";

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
	const [visible, setVisible] = useState(false);
	const [compact, setCompact] = useState(true);
	const [view, update] = useAppearance();
	const { size, wrap, theme } = view;
	const [hide, setHide] = useState(false);
	const [menu, setMenu] = useState<"switch" | "new" | "more">();
	const menuButton = useRef<HTMLElement | null>(null);
	const titleButton = useRef<HTMLButtonElement>(null);
	const [busy, setBusy] = useState<"focus" | "create" | "manage">();
	const [problem, setProblem] = useState("");
	const [find, setFind] = useState(false);
	const [awaiting, setAwaiting] = useState<{ pane: string; terminal?: string }>();
	const [changed, setChanged] = useState<{ id: string; tab: string; closed: boolean }>();
	useLayoutEffect(() => {
		if (menu && menu !== "switch") root.current?.querySelector<HTMLElement>("[data-pop] button")?.focus();
	}, [menu]);

	useLayoutEffect(() => {
		const node = root.current;
		if (!node) return;
		const resize = new ResizeObserver(([entry]) => {
			setCompact(entry.contentRect.width < 700);
		});
		resize.observe(node);
		const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
		observer.observe(node);
		return () => {
			resize.disconnect();
			observer.disconnect();
		};
	}, []);
	const { body, error, refresh } = usePoll(STATE_PATH, 3000, visible);
	const snapshot = (body?.snapshot ?? {}) as HerdrSnapshot;
	const selected = selectPane(snapshot, session, route.value);
	const key = selected && paneKey(selected);
	const { pins, recent, toggle: pin } = useFavorites(session, key);
	const pinKeys = pins.map((p) => p.pane);
	const panes = snapshot.panes ?? [];
	const files = useHerdrFiles(session, conversation, body?.local === true, selected ? locationOf(selected) : "");
	const insert = usePiDraft(session, conversation);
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
	const current = useRef<string | undefined>(undefined);
	useLayoutEffect(() => {
		current.current = key;
		return () => {
			current.current = undefined;
		};
	}, [key]);
	// Pin the initial choice in Pi's route. Herdr focus changes must never retarget typed keys.
	useEffect(() => {
		if (key && route.value !== key) route.replace(key);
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
	function pick(p: HerdrPane) {
		closeMenu("title");
		setAwaiting(undefined);
		setProblem("");
		setFind(false);
		if (paneKey(p) !== key) route.go(paneKey(p));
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
			setProblem(String(err instanceof Error ? err.message : err));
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
			setProblem(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(undefined);
		}
	}
	function switcher() {
		if (rail) root.current?.querySelector<HTMLInputElement>("nav input")?.focus();
		else toggle("switch");
	}
	useCommand(paneCommands.switchCmd, visible && !menu ? switcher : undefined);
	useCommand(paneCommands.newCmd, visible && !unavailable && !menu ? () => toggle("new") : undefined);
	useCommand(paneCommands.findCmd, visible && selected && !menu ? () => setFind(true) : undefined);
	useCommand(
		paneCommands.quoteCmd,
		visible && selected && insert && !menu ? () => requestQuote((v) => v + 1) : undefined,
	);
	useCommand(paneCommands.attentionCmd, visible && next && !menu ? () => pick(next) : undefined);
	const sidebar = (
		<Navigator {...{ snapshot, session, selected, pick, pins: pinKeys }} close={rail ? undefined : dismiss} />
	);
	return (
		<section
			className={s.panel}
			ref={root}
			data-herdr=""
			data-theme={theme}
			aria-label="Herdr"
			onKeyDown={(e) => {
				if (e.key === "Escape" && menu) {
					e.stopPropagation();
					dismiss();
				}
			}}
		>
			{rail && (
				<div className={s.rail} inert={!!menu}>
					{sidebar}
				</div>
			)}
			<div className={s.main} inert={!!menu}>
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
						<IconButton label={t("backToChat")} onClick={returnToChat}>
							<ChatBubbleIcon />
						</IconButton>
					)}
					<button
						type="button"
						ref={titleButton}
						className={s.title}
						aria-label={t("switchPane")}
						aria-expanded={menu === "switch"}
						title={selected ? `${locationOf(selected)} · ${selected.pane_id}` : "Herdr"}
						onClick={switcher}
					>
						<span className={s.mark}>{selected?.agent ? <SmartToyIcon /> : <HerdrMark />}</span>
						<span className={s.identity}>
							<strong>
								{pinned && <KeepIcon />}
								<span>{label ?? "Herdr"}</span>
								<KeyboardArrowDownIcon />
							</strong>
							{selected && (
								<span className={s.path}>
									{workspace?.label || selected.workspace_id}
									<b>/</b>
									{tab?.label || selected.tab_id}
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
					<IconButton label={t("search")} active={find} disabled={!selected} onClick={() => setFind(!find)}>
						<SearchIcon />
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
						label={t("more")}
						popup="menu"
						expanded={menu === "more"}
						disabled={!selected}
						onClick={() => toggle("more")}
					>
						<MoreHorizIcon />
					</IconButton>
				</header>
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
				{(problem || (error && selected)) && (
					<div role="alert" className={s.alert}>
						<span>{error || problem}</span>
						<button
							type="button"
							onClick={() => {
								setProblem("");
								refresh.current();
							}}
						>
							{error ? t("retry") : t("close")}
						</button>
					</div>
				)}
				{selected && key ? (
					<Terminal
						key={`${selected.pane_id}/${key}`}
						pane={selected}
						{...{ size, wrap, find, visible, files, insert, quoteRequest }}
						disconnected={transitioning || !!error || !!awaiting || busy === "create" || busy === "manage"}
						closeFind={() => setFind(false)}
					/>
				) : (
					<div className={s.empty} data-loading={!body && !error ? "true" : undefined}>
						{!body && !error && <span className={s.loadingBar} aria-hidden="true" />}
						<span className={s.mark}>
							<HerdrMark />
						</span>
						{error && <span>{t("noAccess")}</span>}
						<strong>
							{error ? t("stale") : !body || awaiting ? t("connecting") : route.value ? t("gone") : t("empty")}
						</strong>
						{body &&
							!error &&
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
					</div>
				)}
			</div>
			{menu && (
				<>
					<button type="button" className={s.scrim} tabIndex={-1} aria-label={t("close")} onClick={dismiss} />
					{menu === "switch" ? (
						sidebar
					) : menu === "new" ? (
						<Create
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
								key={key}
								pane={selected}
								{...{ snapshot, view, update, dismiss, manage, pinned }}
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
	pins,
	snapshot,
	session,
	selected,
	pick,
	close,
}: {
	snapshot: HerdrSnapshot;
	pins: string[];
	session: string;
	selected?: HerdrPane;
	pick: (pane: HerdrPane) => void;
	close?: () => void;
}) {
	const { t } = useMessages(messages);
	const [query, setQuery] = useState("");
	const [scope, setScope] = useState<Scope | "pinned">("all");
	const groups =
		scope === "pinned"
			? groupsOf(
					{ ...snapshot, panes: snapshot.panes?.filter((p) => pins.includes(paneKey(p))) },
					session,
					"all",
					query,
				)
			: groupsOf(snapshot, session, scope, query);
	const search = useRef<HTMLInputElement>(null);
	const id = selected?.pane_id;
	const drawer = !!close;
	useEffect(() => {
		if (drawer && matchMedia("(pointer:fine)").matches) search.current?.focus();
	}, [drawer]);
	useEffect(() => {
		if (id)
			search.current?.closest("nav")?.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest" });
	}, [id]);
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
			<div className={s.tree}>
				{groups.length === 0 && (
					<div className={s.none}>
						{scope === "pinned" && !pins.length ? t("noPinned") : t("noMatches")}
						<button
							type="button"
							onClick={() => {
								setQuery("");
								setScope("all");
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
	session,
	splitAvailable,
	projectFolder,
	pane,
	submit,
	onCancel,
}: {
	pane?: HerdrPane;
	projectFolder?: string;
	session: string;
	splitAvailable: boolean;
	submit: (payload: Record<string, unknown>) => void;
	onCancel: () => void;
}) {
	const { t } = useMessages(messages);
	const [kind, setKind] = useState<"tab" | "workspace" | "shell">();
	const nameRef = useRef<HTMLInputElement>(null);
	useLayoutEffect(() => {
		if (kind) nameRef.current?.focus();
	}, [kind]);
	const [name, setName] = useState("");
	const [cwd, setCwd] = useState((pane && locationOf(pane)) || projectFolder || "");
	return (
		<div className={s.pop} data-pop="">
			{kind ? (
				<form
					onSubmit={(event) => {
						event.preventDefault();
						submit({
							kind,
							...(kind === "shell" ? { session } : {}),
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
						<button type="submit">{t("create")}</button>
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
