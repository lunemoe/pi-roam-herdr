import {
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	CloseIcon,
	CommandScope,
	HistoryIcon,
	KeyboardIcon,
	RefreshIcon,
	SubdirectoryArrowRightIcon,
	TerminalIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { memo, type RefObject, useLayoutEffect, useMemo, useRef, useState } from "react";
import { parseAnsi } from "./ansi.ts";
import { DirectInput } from "./direct-input.tsx";
import type { HerdrPane } from "./herdr-cli.ts";
import { IconButton } from "./icon-button.tsx";
import { inputQueue } from "./input-queue.ts";
import { messages } from "./messages.ts";
import { locationOf, paneKey } from "./navigation.ts";
import s from "./panel.module.css";
import { INPUT_PATH, PANE_PATH } from "./paths.ts";
import { useLive } from "./use-live.ts";
import { postJson, usePoll } from "./use-poll.ts";

/** The keys offered as buttons: Herdr's key names and what a person reads. */
const KEY_BUTTONS: readonly (readonly [string, string])[] = [
	["esc", "Esc"],
	["tab", "Tab"],
	["enter", "Enter"],
	["backspace", "⌫"],
	["ctrl+c", "Ctrl+C"],
	["ctrl+d", "Ctrl+D"],
	["ctrl+l", "Ctrl+L"],
	["ctrl+u", "Ctrl+U"],
	["ctrl+z", "Ctrl+Z"],
	["up", "↑"],
	["down", "↓"],
	["left", "←"],
	["right", "→"],
];

type Props = {
	pane: HerdrPane;
	visible: boolean;
	disconnected: boolean;
	size: number;
	wrap: boolean;
	find: boolean;
	closeFind: () => void;
	copy: RefObject<string>;
	drafts: Map<string, string>;
	enter: boolean;
	setEnter: (value: boolean) => void;
};

/** Paint rows as text nodes. Updating the draft or controls leaves the output selection alone. */
const Output = memo(function Output({
	screen,
	hit,
	term,
}: {
	screen: ReturnType<typeof parseAnsi>;
	hit?: number;
	term: string;
}) {
	return (
		<>
			{screen.lines.map((line, i) => {
				const match =
					term &&
					line
						.map((span) => span.text)
						.join("")
						.toLowerCase()
						.includes(term);
				return (
					// biome-ignore lint/suspicious/noArrayIndexKey: the address of a terminal row and its runs is its position
					<span key={i} data-hit={hit === i ? "current" : match ? "match" : undefined}>
						{line.map((span, j) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: styled text runs have no identity across snapshots
							<span key={j} style={span.style}>
								{span.text}
							</span>
						))}
						{i < screen.lines.length - 1 ? "\n" : null}
					</span>
				);
			})}
		</>
	);
});

export function Terminal({
	pane,
	visible,
	disconnected,
	size,
	wrap,
	find,
	closeFind,
	copy,
	drafts,
	enter,
	setEnter,
}: Props) {
	const { t } = useMessages(messages);
	const id = pane.pane_id;
	const terminal = paneKey(pane);
	const [history, setHistory] = useState(false);
	const live = useLive(id, pane.scroll?.viewport_rows, visible && !disconnected);
	const showLive = !!live && !history && !find;
	const {
		body,
		error: pollError,
		refresh,
	} = usePoll(
		`${PANE_PATH}?pane=${encodeURIComponent(id)}&source=recent&lines=500&format=ansi`,
		1500,
		visible && !showLive,
	);
	const error = showLive ? "" : pollError;
	const latest = String(body?.text ?? "");
	const [frozen, setFrozen] = useState<ReturnType<typeof parseAnsi>>();
	const recent = useMemo(() => parseAnsi(latest), [latest]);
	const screen = frozen ?? (showLive ? live : recent);
	const scroll = useRef<HTMLPreElement>(null);
	const direct = useRef<HTMLTextAreaElement>(null);
	const composer = useRef<HTMLTextAreaElement>(null);
	const search = useRef<HTMLInputElement>(null);
	const [query, setQuery] = useState("");
	const [match, setMatch] = useState(0);
	const term = find ? query.toLowerCase() : "";
	const hits = useMemo(
		() => (term ? screen.plain.split("\n").flatMap((line, i) => (line.toLowerCase().includes(term) ? [i] : [])) : []),
		[term, screen],
	);
	const index = match % Math.max(1, hits.length);
	const hit = hits[index];
	const [draft, setDraft] = useState(() => drafts.get(terminal) ?? "");
	const [keys, setKeys] = useState(() => matchMedia("(pointer: coarse)").matches);
	const [sending, setSending] = useState(false);
	const [failure, setFailure] = useState("");
	const [capturing, setCapturing] = useState(false);
	const [queue] = useState(() =>
		inputQueue(
			async (input) => {
				await postJson(INPUT_PATH, { pane: id, ...input });
				refresh.current();
			},
			(err) => {
				setFailure(err instanceof Error ? err.message : String(err));
				setSending(false);
				refresh.current();
			},
		),
	);
	// A queued Enter must never outlive the pane it was typed in.
	useLayoutEffect(() => () => queue.discard(), [queue]);
	const disabled = !!failure || !!error || (!body && !live) || disconnected || !visible;
	function jump() {
		setHistory(false);
		setFrozen(undefined);
		if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
	}
	function changeDraft(text: string) {
		setDraft(text);
		if (text) drafts.set(terminal, text);
		else drafts.delete(terminal);
	}
	function submit() {
		if (disabled || sending || !draft) return;
		setSending(true);
		jump();
		queue.push(enter ? { text: draft, keys: ["enter"] } : { text: draft }, () => {
			if (drafts.get(terminal) === draft) changeDraft("");
			setSending(false);
		});
		composer.current?.focus();
	}
	useLayoutEffect(() => {
		copy.current = screen.plain;
		return () => {
			copy.current = "";
		};
	}, [screen, copy]);
	useLayoutEffect(() => {
		if (find) search.current?.focus();
	}, [find]);
	useLayoutEffect(() => {
		const el = scroll.current;
		if (!el) return;
		if (hit !== undefined) {
			el.querySelector("[data-hit=current]")?.scrollIntoView({ block: "center" });
			return;
		}
		if (frozen === undefined && screen.lines.length) el.scrollTop = el.scrollHeight;
	}, [screen, hit, frozen]);
	useLayoutEffect(() => {
		const el = scroll.current;
		if (!el) return;
		const resize = new ResizeObserver(() => {
			if (frozen === undefined && !find) el.scrollTop = el.scrollHeight;
		});
		resize.observe(el);
		return () => resize.disconnect();
	}, [frozen, find]);
	function step(by: number) {
		if (hits.length) setMatch((index + by + hits.length) % hits.length);
	}
	function key(name: string) {
		if (!disabled) {
			jump();
			queue.push({ keys: [name] });
		}
	}
	const dir = locationOf(pane);
	const status =
		disconnected || error
			? "stale"
			: failure || frozen
				? "paused"
				: showLive
					? "live"
					: !body
						? "connecting"
						: history
							? "history"
							: "snapshot";
	return (
		<div className={s.terminal} data-direct={capturing}>
			{find && (
				<div className={s.find}>
					<input
						type="search"
						ref={search}
						value={query}
						aria-label={t("search")}
						placeholder={t("search")}
						onChange={(e) => {
							setQuery(e.target.value);
							setMatch(0);
						}}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing) return;
							if (event.key === "Enter") step(event.shiftKey ? -1 : 1);
							if (event.key === "Escape") {
								event.stopPropagation();
								closeFind();
							}
						}}
					/>
					<span>
						{hits.length ? index + 1 : 0}/{hits.length}
					</span>
					<IconButton label={t("previous")} disabled={!hits.length} onClick={() => step(-1)}>
						<ArrowUpwardIcon />
					</IconButton>
					<IconButton label={t("next")} disabled={!hits.length} onClick={() => step(1)}>
						<ArrowDownwardIcon />
					</IconButton>
					<IconButton label={t("close")} onClick={closeFind}>
						<CloseIcon />
					</IconButton>
				</div>
			)}
			{(error || failure) && (
				<div className={s.alert} role="alert">
					<span>
						{failure || error} {failure && t("delivery")}
					</span>
					<button
						type="button"
						onClick={() => {
							queue.resume();
							setFailure("");
							refresh.current();
						}}
					>
						{failure ? t("resume") : t("retry")}
					</button>
				</div>
			)}
			<div className={s.viewport}>
				<pre
					ref={scroll}
					data-stream={showLive}
					onWheel={(e) => {
						if (showLive && e.deltaY < 0 && e.currentTarget.scrollTop === 0 && !frozen) {
							setHistory(true);
						}
					}}
					title={t("direct")}
					className={s.output}
					data-output=""
					data-wrap={wrap}
					style={{ fontSize: size }}
					onScroll={({ currentTarget: el }) => {
						if (term || (!live && !body)) return;
						const far = el.scrollHeight - el.clientHeight - el.scrollTop > 24;
						setFrozen(far ? screen : undefined);
					}}
					onPointerDown={() => {
						if (!disabled && !term && screen.plain) setFrozen(screen);
					}}
					onClick={() => {
						if (disabled || !window.getSelection()?.isCollapsed) return;
						jump();
						direct.current?.focus({ preventScroll: true });
					}}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !disabled) direct.current?.focus();
					}}
				>
					{screen.plain || showLive ? (
						<Output screen={screen} term={term} hit={hit} />
					) : (
						<span className={s.muted}>{body ? t("noOutput") : t("connecting")}</span>
					)}
				</pre>
				<CommandScope keeps="control-keys">
					<DirectInput
						field={direct}
						disabled={disabled}
						onFocusChange={setCapturing}
						send={(input) => {
							if (!disabled) {
								jump();
								queue.push(input);
							}
						}}
						multiline={(text) => {
							changeDraft(draft + text);
							composer.current?.focus();
						}}
					/>
				</CommandScope>
				{(frozen !== undefined || history) && !term && (
					<button type="button" className={s.latest} onClick={jump}>
						<ArrowDownwardIcon />
						{t("latest")}
					</button>
				)}
			</div>
			<div className={s.meta}>
				<span className={s.signal} data-offline={disabled} title={t(status)} />
				<span>{t(status)}</span>
				<code>{id}</code>
				<span className={s.cwd} title={dir}>
					{dir}
				</span>
				{capturing && <span className={s.direct}>{t("direct")}</span>}
				{live ? (
					<IconButton
						label={t("history")}
						active={history}
						onClick={() => {
							if (history) jump();
							else {
								setFrozen(undefined);
								setHistory(true);
							}
						}}
					>
						<HistoryIcon />
					</IconButton>
				) : (
					<IconButton label={t("refreshOutput")} onClick={() => refresh.current()}>
						<RefreshIcon />
					</IconButton>
				)}
			</div>
			{keys && (
				<div className={s.keys}>
					{KEY_BUTTONS.map(([name, label]) => (
						<button
							type="button"
							disabled={disabled}
							key={name}
							aria-label={label}
							onPointerDown={(e) => e.preventDefault()}
							onClick={() => {
								key(name);
								if (capturing) direct.current?.focus({ preventScroll: true });
							}}
						>
							{label}
						</button>
					))}
				</div>
			)}
			<div className={s.compose}>
				<IconButton label={t("keys")} active={keys} onClick={() => setKeys(!keys)}>
					<KeyboardIcon />
				</IconButton>
				<div className={s.field}>
					<TerminalIcon />
					<textarea
						ref={composer}
						rows={Math.min(4, draft.split("\n").length)}
						aria-label={t("composer")}
						title={t("multiline")}
						placeholder={t("composer")}
						value={draft}
						spellCheck={false}
						autoCapitalize="off"
						autoComplete="off"
						readOnly={sending}
						onChange={(e) => changeDraft(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
								e.preventDefault();
								e.stopPropagation();
								if (!draft && enter && !e.repeat) key("enter");
								else submit();
							}
						}}
					/>
					<IconButton label={t("enterAfter")} active={enter} onClick={() => setEnter(!enter)}>
						<SubdirectoryArrowRightIcon />
					</IconButton>
					<button
						className={s.submit}
						type="button"
						disabled={sending || disabled || !draft}
						onClick={submit}
						aria-label={t(enter ? "send" : "insert")}
						title={t(enter ? "send" : "insert")}
					>
						{sending ? "…" : enter ? <ArrowUpwardIcon /> : t("insert")}
					</button>
				</div>
			</div>
		</div>
	);
}
