import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	ChatBubbleIcon,
	CloseIcon,
	CommandScope,
	DescriptionIcon,
	DraftIcon,
	ErrorIcon,
	FolderOpenIcon,
	HistoryIcon,
	KeyboardIcon,
	RefreshIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { parseAnsi } from "./ansi.ts";
import { DirectInput } from "./direct-input.tsx";
import { IconButton } from "./icon-button.tsx";
import { inputQueue } from "./input-queue.ts";
import { messages } from "./messages.ts";
import { locationOf, paneName } from "./navigation.ts";
import { fileReferences } from "./output-path.ts";
import s from "./panel.module.css";
import { INPUT_PATH, PANE_PATH } from "./paths.ts";
import type { useHerdrFiles } from "./pi-files.tsx";
import { quoteText } from "./preferences.ts";
import type { Quote } from "./quote-review.tsx";
import { RunHistory } from "./run-history.tsx";
import type { HerdrPane } from "./types.ts";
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
	monitor?: boolean;
	reconnect?: number;
	originSession?: SessionId;
	runId?: string;
	clearRun?: () => void;
	files: ReturnType<typeof useHerdrFiles>;
	quote?: Quote;
	quoteRequest: number;
	pane: HerdrPane;
	visible: boolean;
	disconnected: boolean;
	size: number;
	wrap: boolean;
	find: boolean;
	closeFind: () => void;
};

// Adjust foreground-only ANSI output for a paper background. Preserve explicit background pairs.
function adaptiveStyle(style: React.CSSProperties | undefined) {
	if (!style?.color || style.backgroundColor || !/^#[0-9a-f]{6}$/i.test(style.color)) return style;
	return { ...style, color: `light-dark(oklch(from ${style.color} min(l,0.48) min(c,0.17) h),${style.color})` };
}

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
							<span key={j} style={adaptiveStyle(span.style)}>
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
	monitor = false,
	reconnect = 0,
	originSession,
	runId,
	clearRun,
	files,
	quote,
	quoteRequest,
	pane,
	visible,
	disconnected,
	size,
	wrap,
	find,
	closeFind,
}: Props) {
	const { t } = useMessages(messages);
	const id = pane.pane_id;
	const [history, setHistory] = useState(false);
	const [attempt, retry] = useState(0);
	const live = useLive(
		id,
		pane.scroll?.viewport_rows,
		visible && !disconnected,
		reconnect + attempt,
		pane.terminal_id,
	);
	const showLive = !!live && !history && !find;
	const {
		body,
		error: pollError,
		refresh,
	} = usePoll(
		`${PANE_PATH}?pane=${encodeURIComponent(id)}&source=recent&lines=500&format=ansi${pane.terminal_id ? `&terminal=${encodeURIComponent(pane.terminal_id)}` : ""}`,
		1500,
		visible && !disconnected && !showLive,
	);
	const error = showLive ? "" : pollError;
	const latest = String(body?.text ?? "");
	const [frozen, setFrozen] = useState<ReturnType<typeof parseAnsi>>();
	const recent = useMemo(() => parseAnsi(latest), [latest]);
	const screen = frozen ?? (showLive ? live : recent);
	const scroll = useRef<HTMLPreElement>(null);
	const direct = useRef<HTMLTextAreaElement>(null);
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
	const [showKeys, setShowKeys] = useState(() => matchMedia("(pointer: coarse)").matches);
	const [failure, setFailure] = useState("");
	const [notice, setNotice] = useState("");
	const [capturing, setCapturing] = useState(false);
	const [queue] = useState(() =>
		inputQueue(
			async (input) => {
				if (!pane.terminal_id) throw new Error(t("identityRequired"));
				await postJson(INPUT_PATH, { pane: id, terminal: pane.terminal_id, ...input });
				refresh.current();
			},
			(err) => {
				setFailure(err instanceof Error ? err.message : String(err));
				refresh.current();
			},
		),
	);
	// A queued Enter must never outlive the pane it was typed in.
	useLayoutEffect(() => () => queue.discard(), [queue]);
	const disabled = monitor || !!failure || !!error || (!body && !live) || disconnected || !visible;
	useEffect(() => {
		if (disabled) queue.discard();
	}, [disabled, queue]);
	function jump() {
		setHistory(false);
		setFrozen(undefined);
		if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
	}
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
	const dir = locationOf(pane) || files.projectFolder || "";
	const [selection, setSelection] = useState("");
	const [paste, setPaste] = useState<string>();
	const [references, setReferences] = useState(false);
	const preview = useRef<HTMLTextAreaElement>(null);
	const refFiles = useMemo(
		() => (files.openFile ? fileReferences(screen.plain.slice(-16384)).slice(-8) : []),
		[screen.plain, files.openFile],
	);
	useLayoutEffect(() => {
		if (!quote || !visible) return;
		const changed = () => {
			const sel = window.getSelection();
			setSelection(
				sel &&
					!sel.isCollapsed &&
					scroll.current?.contains(sel.anchorNode) &&
					scroll.current.contains(sel.focusNode)
					? sel.toString()
					: "",
			);
		};
		document.addEventListener("selectionchange", changed);
		return () => document.removeEventListener("selectionchange", changed);
	}, [quote, visible]);
	function reviewQuote(fromHistory = false) {
		const text = (
			selection || (fromHistory ? historyText : screen.plain.trimEnd().split("\n").slice(-24).join("\n"))
		).slice(-12000);
		if (!text.trim()) return;
		quote?.(quoteText(paneName(pane), id, text));
		setReferences(false);
	}
	const handled = useRef(quoteRequest);
	useLayoutEffect(() => {
		if (quoteRequest !== handled.current) {
			handled.current = quoteRequest;
			reviewQuote();
		}
	});
	const reviewing = paste !== undefined;
	useLayoutEffect(() => {
		if (reviewing) preview.current?.focus();
	}, [reviewing]);
	const historyText = useMemo(() => {
		const lines = screen.plain.trimEnd().split("\n");
		const filtered = term ? lines.filter((line) => line.toLowerCase().includes(term)) : lines;
		return filtered.join("\n").slice(-12000);
	}, [screen.plain, term]);
	const selectedLines = selection ? selection.split("\n").length : 0;
	const overlay = reviewing || references;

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
		<div
			className={s.terminal}
			data-direct={capturing}
			data-frozen={frozen !== undefined && !term ? "true" : undefined}
		>
			<div className={s.surface} inert={overlay}>
				{pane.terminal_id && pane.tokens?.pi_roam_shell && pane.tokens.pi_roam_session && !disconnected && (
					<RunHistory
						key={runId}
						originSession={originSession}
						pane={pane}
						visible={visible}
						quote={monitor ? undefined : quote}
						runId={runId}
						clearRun={clearRun}
						openFile={monitor ? undefined : files.openFile}
					/>
				)}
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
				{history && (
					<div className={s.historyBar}>
						<HistoryIcon />
						<span>
							{t("historyLines").replace("%d", String(screen.plain ? screen.plain.split("\n").length : 0))}
						</span>
						{term && <span>· {hits.length}</span>}
						{quote && (
							<button type="button" disabled={!historyText.trim()} onClick={() => reviewQuote(true)}>
								{term ? t("quoteHistory") : t("quote")}
							</button>
						)}
						<button type="button" onClick={jump}>
							{t("clearHistory")}
						</button>
					</div>
				)}
				{notice && (
					<output className={s.alert}>
						<span>{notice}</span>
						<button type="button" onClick={() => setNotice("")}>
							{t("close")}
						</button>
					</output>
				)}
				{(error || failure) && (
					<div className={s.alert} role="alert">
						<ErrorIcon />
						<span>
							{failure || error} {failure && t("delivery")}
						</span>
						<button
							type="button"
							onClick={() => {
								queue.resume();
								if (!live) retry((n) => n + 1);
								setFailure("");
								refresh.current();
								direct.current?.focus({ preventScroll: true });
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
						title={monitor ? undefined : t("direct")}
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
					{!monitor && (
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
									setReferences(false);
									setPaste(text);
								}}
							/>
						</CommandScope>
					)}
					{selection && quote && (
						<button
							className={s.quoteSelection}
							type="button"
							onPointerDown={(e) => e.preventDefault()}
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => reviewQuote()}
						>
							<ChatBubbleIcon />
							{t("quoteSelected")}
							{selectedLines > 1 && <small>{t("selectionLines").replace("%d", String(selectedLines))}</small>}
						</button>
					)}
					{(frozen !== undefined || history) && !term && !selection && (
						<button type="button" className={s.latest} onClick={() => jump()}>
							<ArrowDownwardIcon />
							{t("latest")}
						</button>
					)}
				</div>
				<div className={s.meta}>
					<span
						className={s.signal}
						data-offline={disconnected || !!error}
						data-state={status}
						title={t(status)}
					/>
					<span className={s.sync} data-state={status}>
						{t(status)}
					</span>
					<code>{id}</code>
					{!monitor && files.openFolder ? (
						<button
							className={s.cwd}
							type="button"
							aria-label={t("openFolder")}
							title={dir}
							onClick={files.openFolder}
						>
							<FolderOpenIcon />
							<span>{dir.split("/").filter(Boolean).at(-1) || dir}</span>
						</button>
					) : (
						<span className={s.cwd} title={dir}>
							{dir}
						</span>
					)}
					{!monitor && refFiles.length > 0 && (
						<IconButton label={t("openFile")} onClick={() => setReferences(true)}>
							<DescriptionIcon />
						</IconButton>
					)}
					{quote && (
						<button
							className={s.quoteButton}
							type="button"
							title={t("quote")}
							aria-label={t("quote")}
							disabled={!screen.plain.trim()}
							onClick={() => reviewQuote()}
						>
							<ChatBubbleIcon />
							<span>{t("quote")}</span>
						</button>
					)}
					{capturing && <span className={s.direct}>{t("direct")}</span>}
					{!monitor && (
						<IconButton
							label={t("keys")}
							title={t("keysHint")}
							active={showKeys}
							onClick={() => setShowKeys(!showKeys)}
						>
							<KeyboardIcon />
						</IconButton>
					)}
					<IconButton
						label={t("copy")}
						title={t("copyOutputHint")}
						disabled={!screen.plain.trim()}
						onClick={async () => {
							try {
								await navigator.clipboard.writeText(screen.plain);
								setNotice("");
							} catch {
								setNotice(t("copyFailed"));
							}
						}}
					>
						<DraftIcon />
					</IconButton>
					{live ? (
						<IconButton
							label={t("history")}
							title={t("historyHint")}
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
						<IconButton
							label={t("refreshOutput")}
							title={t("refreshHint")}
							onClick={() => {
								refresh.current();
								retry((n) => n + 1);
							}}
						>
							<RefreshIcon />
						</IconButton>
					)}
				</div>
				{!monitor && <p className={s.directHint}>{t("terminalDirectHint")}</p>}
				{!monitor && showKeys && (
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
			</div>
			{overlay && (
				// biome-ignore lint/a11y/noStaticElementInteractions: Escape from the review controls dismisses their containing sheet.
				<div
					className={s.overlay}
					role="presentation"
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							event.stopPropagation();
							setPaste(undefined);
							setReferences(false);
						}
					}}
				>
					<button
						type="button"
						tabIndex={-1}
						className={s.scrim}
						aria-label={t("close")}
						onClick={() => {
							setPaste(undefined);
							setReferences(false);
						}}
					/>
					{paste !== undefined ? (
						<form
							className={s.review}
							onSubmit={(e) => {
								e.preventDefault();
								if (!paste.trim() || disabled) return;
								jump();
								queue.push({ text: paste });
								setPaste(undefined);
								direct.current?.focus({ preventScroll: true });
							}}
						>
							<strong>
								<KeyboardIcon />
								{t("pasteTitle")}
							</strong>
							<p>{t("pasteHint")}</p>
							<textarea
								value={paste}
								aria-label={t("pasteText")}
								ref={preview}
								onChange={(e) => setPaste(e.target.value)}
								spellCheck={false}
							/>
							<div>
								<button type="button" onClick={() => setPaste(undefined)}>
									{t("cancel")}
								</button>
								<button type="submit" disabled={!paste.trim() || disabled}>
									{t("pasteInsert")}
								</button>
							</div>
						</form>
					) : (
						<div className={s.review}>
							<strong>{t("openFile")}</strong>
							{refFiles.map(({ path, line }) => (
								<button
									type="button"
									key={`${path}:${line}`}
									onClick={() => {
										setReferences(false);
										files.openFile?.(path, line);
									}}
								>
									<DescriptionIcon />
									{path}
									{line && `:${line}`}
								</button>
							))}
							<button type="button" onClick={() => setReferences(false)}>
								{t("cancel")}
							</button>
						</div>
					)}
				</div>
			)}
		</div>
	);
}
