import { useCommandTakes, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import type { Input } from "./input-queue.ts";
import { messages } from "./messages.ts";
import s from "./panel.module.css";
import tcss from "./terminal.module.css";
import { combineKey, combineText, type StickyModifier } from "./terminal-keys.ts";
import { typedChange } from "./typed-change.ts";

export type DirectInputProps = {
	field: RefObject<HTMLTextAreaElement | null>;
	disabled: boolean;
	onFocusChange: (active: boolean) => void;
	send: (input: Input) => void;
	multiline: (text: string) => void;
	/** A one-shot modifier armed by a touch key button; the next key or typed letter combines with it. */
	modifier?: StickyModifier | null;
	/** Called once the armed modifier has been used for a key. */
	onModifierUsed?: () => void;
};

/** macOS types characters with Option: it is Alt only for keys that type nothing. */
const APPLE = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Keys that only modify others. */
const MODIFIER_KEYS: ReadonlySet<string> = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "AltGraph"]);

/** The Herdr key `event` stands for, or `undefined` when it is not one this view sends. */
function keyOf(event: KeyboardEvent, field: HTMLTextAreaElement): string | undefined {
	if (event.metaKey || event.getModifierState("AltGraph")) return undefined;
	// The browser's own shortcuts: copy, paste, select all.
	const letter = event.key.toLowerCase();
	if (
		event.ctrlKey &&
		event.shiftKey &&
		(event.code === "KeyC" || event.code === "KeyV" || letter === "c" || letter === "v")
	)
		return undefined;
	if (event.ctrlKey) {
		if (letter === "v") return undefined;
		const selection = window.getSelection();
		const selected = field.selectionStart !== field.selectionEnd || (selection !== null && !selection.isCollapsed);
		if (letter === "c" && selected) return undefined;
	}
	// Shift+Tab leaves the screen instead of going to the pane.
	if (event.shiftKey && event.key === "Tab") return undefined;
	if (MODIFIER_KEYS.has(event.key)) return undefined;
	const named = event.key.length > 1;
	const alt = event.altKey && !(APPLE && !named);
	const ctrl = event.ctrlKey;
	// Plain characters arrive as text input, which also covers on-screen keyboards and input methods.
	if (!named && !ctrl && !alt) return undefined;
	if (ctrl) return /^[a-z]$/.test(letter) ? `ctrl+${letter}` : undefined;
	if (alt) return /^[a-z]$/.test(letter) ? `alt+${letter}` : undefined;
	switch (event.key) {
		case "Enter":
			return "enter";
		case "Backspace":
			return "backspace";
		case "Tab":
			return "tab";
		case "Escape":
			return "esc";
		case "ArrowUp":
			return "up";
		case "ArrowDown":
			return "down";
		case "ArrowLeft":
			return "left";
		case "ArrowRight":
			return "right";
		default:
			return undefined;
	}
}

/** Keep the mobile keyboard's local context until a terminal navigation, paste or focus change. */
export function DirectInput(props: DirectInputProps) {
	const { t } = useMessages(messages);
	const takes = useCommandTakes();
	const { field, disabled } = props;
	const handlers = useRef({ ...props, takes });
	useLayoutEffect(() => {
		handlers.current = { ...props, takes };
	});
	useEffect(() => {
		const node = field.current;
		if (!node || disabled) return;
		const controller = new AbortController();
		const options = { signal: controller.signal };
		let previous = "",
			composing = false;
		function reset() {
			previous = "";
			if (node) node.value = "";
		}
		function key(name: string) {
			reset();
			const modifier = handlers.current.modifier;
			if (modifier) {
				const combined = combineKey(modifier, name);
				handlers.current.onModifierUsed?.();
				if (combined) {
					handlers.current.send({ keys: [combined] });
					return;
				}
			}
			handlers.current.send({ keys: [name] });
		}
		function commit() {
			if (!node || composing || handlers.current.disabled) return;
			const { deleted, inserted } = typedChange(previous, node.value);
			previous = node.value;
			for (let remaining = deleted; remaining > 0; remaining -= 32) {
				handlers.current.send({ keys: Array<string>(Math.min(32, remaining)).fill("backspace") });
			}
			if (inserted) {
				const modifier = handlers.current.modifier;
				const combined = modifier && deleted === 0 ? combineText(modifier, inserted) : undefined;
				if (modifier) handlers.current.onModifierUsed?.();
				if (combined) {
					handlers.current.send({ keys: [combined] });
					node.value = "";
					previous = "";
				} else {
					handlers.current.send({ text: inserted });
				}
			}
			if (previous.length > 512 || inserted.includes("\r")) reset();
		}
		node.addEventListener(
			"compositionstart",
			() => {
				composing = true;
			},
			options,
		);
		node.addEventListener(
			"compositionend",
			() => {
				composing = false;
				commit();
			},
			options,
		);
		node.addEventListener(
			"input",
			(event) => {
				if (!(event as InputEvent).isComposing) commit();
			},
			options,
		);
		node.addEventListener(
			"keydown",
			(event) => {
				if (event.isComposing || composing || event.keyCode === 229) return;
				const name = keyOf(event, node);
				if (!name || handlers.current.takes(event)) return;
				event.preventDefault();
				event.stopPropagation();
				key(name);
			},
			options,
		);
		// Android can send a beforeinput without a useful keydown. React's synthetic event omits inputType.
		node.addEventListener(
			"beforeinput",
			(event) => {
				if (composing || event.isComposing) return;
				const type = event.inputType;
				if (type === "historyUndo" || type === "historyRedo") {
					event.preventDefault();
					return;
				}
				const enter = type === "insertParagraph" || type === "insertLineBreak";
				const erase = type === "deleteContentBackward" && !node.selectionStart && !node.selectionEnd;
				if (enter || erase) {
					event.preventDefault();
					key(enter ? "enter" : "backspace");
				}
			},
			options,
		);
		node.addEventListener(
			"paste",
			(event) => {
				event.preventDefault();
				const text = event.clipboardData?.getData("text/plain");
				if (!text) return;
				reset();
				if (/[\r\n]/.test(text)) handlers.current.multiline(text);
				else handlers.current.send({ text });
			},
			options,
		);
		for (const name of ["focus", "blur"])
			node.addEventListener(
				name,
				() => {
					reset();
					composing = false;
					handlers.current.onFocusChange(name === "focus");
				},
				options,
			);
		return () => {
			controller.abort();
			reset();
			handlers.current.onFocusChange(false);
		};
	}, [field, disabled]);
	return (
		<textarea
			aria-label={t("direct")}
			className={`${s.receiver} ${tcss.receiver}`}
			ref={field}
			disabled={disabled}
			autoCapitalize="off"
			autoComplete="off"
			autoCorrect="off"
			spellCheck={false}
		/>
	);
}
