import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { inputQueue } from "./input-queue.ts";
import { INPUT_PATH, PANE_PATH } from "./paths.ts";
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

/** A key event in the mirror as Herdr keys, or `undefined` when it is not one this view sends. */
function keysOf(
	event: KeyboardEvent<HTMLTextAreaElement>,
): { readonly keys?: string[]; readonly text?: string } | undefined {
	if (event.metaKey || event.nativeEvent.isComposing || event.keyCode === 229 || event.getModifierState("AltGraph"))
		return undefined;
	if (event.shiftKey && event.key === "Tab") return undefined;
	if (
		event.ctrlKey &&
		(event.key.toLowerCase() === "v" ||
			(event.key.toLowerCase() === "c" && event.currentTarget.selectionStart !== event.currentTarget.selectionEnd))
	)
		return undefined;
	if (event.ctrlKey) {
		const letter = event.key.toLowerCase();
		if (/^[a-z]$/.test(letter)) return { keys: [`ctrl+${letter}`] };
		return undefined;
	}
	if (event.altKey) {
		const letter = event.key.toLowerCase();
		if (/^[a-z]$/.test(letter)) return { keys: [`alt+${letter}`] };
		return undefined;
	}
	switch (event.key) {
		case "Enter":
			return { keys: ["enter"] };
		case "Backspace":
			return { keys: ["backspace"] };
		case "Tab":
			return { keys: ["tab"] };
		case "Escape":
			return { keys: ["esc"] };
		case "ArrowUp":
			return { keys: ["up"] };
		case "ArrowDown":
			return { keys: ["down"] };
		case "ArrowLeft":
			return { keys: ["left"] };
		case "ArrowRight":
			return { keys: ["right"] };
		default:
			// One printable character: typed literally, so the shell's own line editing handles it.
			if (Array.from(event.key).length === 1) return { text: event.key };
			return undefined;
	}
}

const button = {
	fontSize: 12,
	padding: "4px 8px",
	cursor: "pointer",
	color: "inherit",
	background: "transparent",
	border: "1px solid #8886",
	borderRadius: 6,
};

/** Mounted with a key per pane. Input, drafts and pending responses stay bound to that terminal. */
export function Terminal({ pane, title, disconnected }: { pane: string; title?: string; disconnected: boolean }) {
	const { body, error, refresh } = usePoll(
		`${PANE_PATH}?pane=${encodeURIComponent(pane)}&source=recent&lines=200`,
		1200,
	);
	const mirror = String(body?.text ?? "");
	const screen = useRef<HTMLTextAreaElement>(null);
	const follow = useRef(true);
	const [draft, setDraft] = useState("");
	const [sendEnter, setSendEnter] = useState(true);
	const [sending, setSending] = useState(false);
	const [failure, setFailure] = useState("");
	const [queue] = useState(() =>
		inputQueue(
			async (input) => {
				await postJson(INPUT_PATH, { pane, ...input });
				refresh.current();
			},
			(err) => {
				setFailure(err instanceof Error ? err.message : String(err));
				setSending(false);
				refresh.current();
			},
		),
	);
	useLayoutEffect(() => {
		const el = screen.current;
		if (el && follow.current && mirror) el.scrollTop = el.scrollHeight;
	}, [mirror]);
	const disabled = !!failure || !!error || !body || disconnected;
	function submit() {
		if (disabled || sending || !draft) return;
		setSending(true);
		queue.push(sendEnter ? { text: draft, keys: ["enter"] } : { text: draft }, () => {
			setDraft("");
			setSending(false);
		});
	}
	return (
		<div style={{ display: "grid", gap: 8, minWidth: 0 }}>
			<div style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
				<strong>{title || "Terminal"}</strong>
				<code>{pane}</code>
			</div>
			{error && <span role="alert">{error}</span>}
			<textarea
				ref={screen}
				readOnly
				spellCheck={false}
				wrap="off"
				value={mirror || (body ? "(no output)" : "Connecting…")}
				aria-label="Herdr terminal: click and type into the pane"
				aria-disabled={disabled}
				onScroll={({ currentTarget: el }) => {
					follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
				}}
				onKeyDown={(event) => {
					if (disabled) return;
					const input = keysOf(event);
					if (!input) return;
					event.preventDefault();
					event.stopPropagation();
					queue.push(input);
				}}
				onPaste={(event) => {
					event.preventDefault();
					const text = event.clipboardData.getData("text/plain");
					if (!disabled && text) queue.push({ text });
				}}
				style={{
					width: "100%",
					minHeight: 160,
					height: "35vh",
					borderRadius: 8,
					resize: "vertical",
					boxSizing: "border-box",
					padding: 10,
					border: "1px solid #8886",
					background: "#15191f",
					color: "#e5e7eb",
					font: "12px/1.45 ui-monospace,monospace",
					outlineOffset: 2,
				}}
			/>
			{failure && (
				<div role="alert">
					{failure} · Check the pane before continuing. Unsent keys were discarded.{" "}
					<button
						type="button"
						style={button}
						onClick={() => {
							queue.resume();
							setFailure("");
						}}
					>
						Resume input
					</button>
				</div>
			)}
			<div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
				<input
					type="text"
					aria-label="Line for Herdr pane"
					placeholder="Type a line for the pane (IME welcome)…"
					readOnly={sending}
					value={draft}
					onChange={(e) => setDraft(e.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
							event.preventDefault();
							event.stopPropagation();
							submit();
						}
					}}
					style={{
						...button,
						cursor: "text",
						flex: "1 1 180px",
						minWidth: 0,
						fontFamily: "ui-monospace,monospace",
						padding: 8,
					}}
				/>
				<button
					type="button"
					style={{ ...button, padding: "7px 12px", background: "#3b82f620" }}
					disabled={disabled || sending || !draft}
					onClick={submit}
				>
					Send
				</button>
				<label style={{ fontSize: 12 }}>
					<input type="checkbox" checked={sendEnter} onChange={(e) => setSendEnter(e.target.checked)} /> Enter
					after text
				</label>
			</div>
			<div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
				{KEY_BUTTONS.map(([key, label]) => (
					<button
						type="button"
						key={key}
						style={button}
						disabled={disabled}
						onClick={() => queue.push({ keys: [key] })}
					>
						{label}
					</button>
				))}
			</div>
			<small style={{ opacity: 0.75 }}>
				Click the terminal to type or paste directly. Shift+Tab leaves it. Use the line field for IME input. Anyone
				using Herdr sees the same pane.
			</small>
		</div>
	);
}
