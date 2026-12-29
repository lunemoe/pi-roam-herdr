import {
	AddIcon,
	CheckIcon,
	CloseIcon,
	FolderIcon,
	KeyboardArrowDownIcon,
	LayersIcon,
	MoreHorizIcon,
	OpenInNewIcon,
	RefreshIcon,
	SearchIcon,
	SmartToyIcon,
	TerminalIcon,
	useMessages,
	ViewAgendaIcon,
	ViewColumn2Icon,
} from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { HerdrPane, HerdrSnapshot } from "./herdr-cli.ts";
import { IconButton } from "./icon-button.tsx";
import { messages } from "./messages.ts";
import { belongs, groupsOf, locationOf, paneKey, paneName, type Scope, selectPane } from "./navigation.ts";
import s from "./panel.module.css";
import { CREATE_PATH, FOCUS_PATH, STATE_PATH } from "./paths.ts";
import { Terminal } from "./terminal.tsx";
import { postJson, usePoll } from "./use-poll.ts";

type Props = SidePartProps<string | undefined>;
export function HerdrPaneView(props: Props) {
	return <Panel key={props.session} {...props} />;
}

function Panel({ session, route }: Props) {
	const { t } = useMessages(messages);
	const root = useRef<HTMLElement>(null);
	const [visible, setVisible] = useState(false);
	const [compact, setCompact] = useState(true);
	const [hide, setHide] = useState(false);
	const [menu, setMenu] = useState<"switch" | "new" | "more">();
	const [busy, setBusy] = useState<"focus" | "create">();
	const [problem, setProblem] = useState("");
	const [drafts] = useState(() => new Map<string, string>());
	const [size, setSize] = useState(13);
	const [enter, setEnter] = useState(true);
	const [wrap, setWrap] = useState(true);
	const [find, setFind] = useState(false);
	const [copied, setCopied] = useState(false);
	const copy = useRef("");
	const [awaiting, setAwaiting] = useState<string>();
	useLayoutEffect(() => {
		if (menu && menu !== "switch") root.current?.querySelector<HTMLElement>("[data-pop] button")?.focus();
	}, [menu]);
	const trigger = useRef<HTMLElement | null>(null);
	useLayoutEffect(() => {
		const node = root.current;
		if (!node) return;
		const resize = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width < 700));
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
		const pane = snapshot.panes?.find((p) => p.pane_id === awaiting);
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
	useEffect(() => {
		if (!copied) return;
		const id = setTimeout(() => setCopied(false), 1500);
		return () => clearTimeout(id);
	}, [copied]);
	const workspace = snapshot.workspaces?.find((w) => w.workspace_id === selected?.workspace_id);
	const tab = snapshot.tabs?.find((item) => item.tab_id === selected?.tab_id);
	const rail = !compact && !hide;
	useEffect(() => {
		if ((rail && menu === "switch") || (!selected && menu === "more")) setMenu(undefined);
	}, [rail, menu, selected]);
	function toggle(next: typeof menu) {
		trigger.current = document.activeElement as HTMLElement;
		setProblem("");
		setMenu(menu === next ? undefined : next);
	}
	function dismiss() {
		setMenu(undefined);
		requestAnimationFrame(() => trigger.current?.focus());
	}
	function pick(p: HerdrPane) {
		setMenu(undefined);
		setAwaiting(undefined);
		setProblem("");
		setFind(false);
		if (paneKey(p) !== key) route.go(paneKey(p));
	}
	async function act(payload: Record<string, unknown>, create: boolean) {
		const from = key;
		setProblem("");
		setBusy(create ? "create" : "focus");
		setMenu(undefined);
		try {
			const result = await postJson(create ? CREATE_PATH : FOCUS_PATH, payload);
			if (create && from === current.current) {
				setAwaiting(String(result.pane));
				setFind(false);
			}
			refresh.current();
		} catch (err) {
			setProblem(String(err instanceof Error ? err.message : err));
		} finally {
			setBusy(undefined);
		}
	}
	const unavailable = !!error || !!busy || !!awaiting || !body;
	const sidebar = <Navigator {...{ snapshot, session, selected, pick }} close={rail ? undefined : dismiss} />;
	return (
		<section
			className={s.panel}
			ref={root}
			data-herdr=""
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
					<button
						type="button"
						className={s.title}
						aria-label={t("switchPane")}
						aria-expanded={menu === "switch"}
						title={selected ? `${locationOf(selected)} · ${selected.pane_id}` : "Herdr"}
						onClick={() => {
							if (rail) {
								root.current?.querySelector<HTMLInputElement>("nav input")?.focus();
							} else toggle("switch");
						}}
					>
						{selected ? (
							<>
								{compact && <TerminalIcon />}
								<span className={s.crumb}>{workspace?.label || selected.workspace_id}</span>
								{tab?.label && <span className={s.tab}>{tab.label}</span>}
								<strong>{paneName(selected)}</strong>
								{!rail && <KeyboardArrowDownIcon />}
							</>
						) : (
							<strong>Herdr</strong>
						)}
					</button>
					{selected && <Status pane={selected} />}
					<IconButton label={t("search")} active={find} disabled={!selected} onClick={() => setFind(!find)}>
						<SearchIcon />
					</IconButton>
					<IconButton
						label={t("newMenu")}
						active={menu === "new"}
						disabled={unavailable}
						onClick={() => toggle("new")}
					>
						<AddIcon />
					</IconButton>
					<IconButton
						label={t("more")}
						active={menu === "more"}
						disabled={!selected}
						onClick={() => toggle("more")}
					>
						<MoreHorizIcon />
					</IconButton>
				</header>
				{(error || problem) && (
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
						{...{ size, wrap, find, copy, drafts, visible, enter, setEnter }}
						disconnected={!!error || !!awaiting || busy === "create"}
						closeFind={() => setFind(false)}
					/>
				) : (
					<div className={s.empty}>
						<TerminalIcon />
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
						<Create pane={selected} onCancel={dismiss} submit={(payload) => void act(payload, true)} />
					) : (
						selected && (
							<div className={s.pop} data-pop="">
								<button
									type="button"
									disabled={unavailable}
									onClick={() => void act({ tab: selected.tab_id }, false)}
								>
									<OpenInNewIcon />
									{t("focusTab")}
								</button>
								{selected.agent && (
									<button
										type="button"
										disabled={unavailable}
										onClick={() => void act({ agent: selected.pane_id }, false)}
									>
										<SmartToyIcon />
										{t("focusAgent")}
									</button>
								)}
								<button
									type="button"
									disabled={unavailable}
									onClick={() => void act({ workspace: selected.workspace_id }, false)}
								>
									<FolderIcon />
									{t("focusWs")}
								</button>
								<hr />
								<button
									type="button"
									onClick={async () => {
										try {
											await navigator.clipboard.writeText(copy.current);
											setCopied(true);
										} catch {
											setProblem(t("copyFailed"));
											dismiss();
										}
									}}
								>
									{copied ? <CheckIcon /> : <LayersIcon />}
									{t(copied ? "copied" : "copy")}
								</button>
								<button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
									<ViewAgendaIcon />
									{t("wrap")}
									{wrap && <CheckIcon />}
								</button>
								<div className={s.zoom}>
									<button
										type="button"
										aria-label={t("zoomOut")}
										disabled={size <= 10}
										onClick={() => setSize(size - 1)}
									>
										A−
									</button>
									<span>{size}px</span>
									<button
										type="button"
										aria-label={t("zoomIn")}
										disabled={size >= 22}
										onClick={() => setSize(size + 1)}
									>
										A+
									</button>
								</div>
								<button
									type="button"
									onClick={() => {
										refresh.current();
										dismiss();
									}}
								>
									<RefreshIcon />
									{t("refresh")}
								</button>
							</div>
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
	snapshot,
	session,
	selected,
	pick,
	close,
}: {
	snapshot: HerdrSnapshot;
	session: string;
	selected?: HerdrPane;
	pick: (pane: HerdrPane) => void;
	close?: () => void;
}) {
	const { t } = useMessages(messages);
	const [query, setQuery] = useState("");
	const [scope, setScope] = useState<Scope>("all");
	const groups = groupsOf(snapshot, session, scope, query);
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
				{(["all", "mine", "attention"] as const).map((item) =>
					item === "attention" && !blocked && scope !== item ? null : (
						<button
							type="button"
							key={item}
							aria-pressed={scope === item}
							onClick={() => setScope(item)}
							aria-label={t(item)}
							title={t(item)}
						>
							{item === "attention" ? (
								<>
									<span className={s.waiting} />
									{blocked ?? 0}
								</>
							) : (
								t(item)
							)}
						</button>
					),
				)}
			</div>
			<div className={s.tree}>
				{groups.length === 0 && <div className={s.none}>{t("noMatches")}</div>}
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
										{p.agent ? <SmartToyIcon /> : <TerminalIcon />}
										<span className={s.label}>{paneName(p)}</span>
										{p.focused && <i className={s.focus} title={t("focused")} />}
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
	pane,
	submit,
	onCancel,
}: {
	pane?: HerdrPane;
	submit: (payload: Record<string, unknown>) => void;
	onCancel: () => void;
}) {
	const { t } = useMessages(messages);
	const [kind, setKind] = useState<"tab" | "workspace">();
	const nameRef = useRef<HTMLInputElement>(null);
	useLayoutEffect(() => {
		if (kind) nameRef.current?.focus();
	}, [kind]);
	const [name, setName] = useState("");
	const [cwd, setCwd] = useState(pane ? locationOf(pane) : "");
	return (
		<div className={s.pop} data-pop="">
			{kind ? (
				<form
					onSubmit={(event) => {
						event.preventDefault();
						submit({
							kind,
							...(kind === "tab" ? { workspace: pane?.workspace_id } : {}),
							label: name.trim() || undefined,
							cwd: cwd.trim() || undefined,
						});
					}}
				>
					<strong>{t(kind)}</strong>
					<input
						aria-label={t("name")}
						ref={nameRef}
						placeholder={t("name")}
						maxLength={256}
						value={name}
						onChange={(e) => setName(e.target.value)}
					/>
					<label>
						{t("directory")}
						<input placeholder="/" maxLength={4096} value={cwd} onChange={(e) => setCwd(e.target.value)} />
					</label>
					<div>
						<button type="button" onClick={onCancel}>
							{t("cancel")}
						</button>
						<button type="submit">{t("create")}</button>
					</div>
				</form>
			) : (
				<>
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
								onClick={() => submit({ kind: "split", direction: "right", pane: pane.pane_id })}
							>
								<ViewColumn2Icon />
								{t("right")}
							</button>
							<button
								type="button"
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
