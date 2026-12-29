import {
	AddIcon,
	ChatBubbleIcon,
	CheckIcon,
	FolderOpenIcon,
	HistoryIcon,
	KeyboardIcon,
	LayersIcon,
	ReplyIcon,
	SearchIcon,
	SmartToyIcon,
	TerminalIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, type RefObject, useId, useLayoutEffect, useState } from "react";
import { IconButton } from "./icon-button.tsx";
import { messages } from "./messages.ts";
import s from "./panel.module.css";

export type PaneShortcuts = {
	switcher: () => void;
	openFind: () => void;
	create: () => void;
	nextAgent?: () => void;
	previousPane?: () => void;
};
type Props = PaneShortcuts & {
	composer: RefObject<HTMLTextAreaElement | null>;
	draft: string;
	changeDraft: (value: string) => void;
	enter: boolean;
	setEnter: (value: boolean) => void;
	keys: boolean;
	setKeys: (value: boolean) => void;
	disabled: boolean;
	sending: boolean;
	agent?: string;
	submit: () => void;
	nativeSlash: () => void;
	quote?: () => void;
	folder?: () => void;
	history?: () => void;
};
// A short list from Pi's documented TUI commands. The running TUI owns extension and skill completions.
const PI_COMMANDS = [
	["model", "piModel"],
	["thinking", "piThinking"],
	["session", "piSession"],
	["compact", "piCompact"],
	["tree", "piTree"],
	["settings", "piSettings"],
	["resume", "piResume"],
	["hotkeys", "piHotkeys"],
	["reload", "piReload"],
	["name", "piName"],
] as const;
type Item = { name: string; label: string; icon?: ReactNode; run?: () => void };
export function CommandField({
	composer,
	draft,
	changeDraft,
	enter,
	setEnter,
	keys,
	setKeys,
	disabled,
	sending,
	agent,
	submit,
	nativeSlash,
	quote,
	folder,
	history,
	switcher,
	openFind,
	create,
	nextAgent,
	previousPane,
}: Props) {
	const { t } = useMessages(messages);
	const [automaticSlash, setAutomaticSlash] = useState(false);
	const [manual, show] = useState(false);
	const [suggesting, suggest] = useState(false);
	const [highlight, highlightItem] = useState("");

	const id = useId();
	const prefix = /^\/[^\s/]*$/u.test(draft);
	const query = prefix && !manual ? draft.slice(1).toLowerCase() : "";
	const isPi = agent?.toLowerCase() === "pi";
	const options: Item[] = [];
	const open = manual || (suggesting && prefix);
	function add(name: string, label: string, icon: ReactNode, run?: () => void) {
		if (run) options.push({ name, label, icon, run });
	}
	if (open) {
		if (isPi && (!draft || (prefix && !manual) || draft === "/"))
			for (const [name, key] of PI_COMMANDS) options.push({ name: `/${name}`, label: t(key) });
		add("/quote", t("quote"), <ChatBubbleIcon />, quote);
		add("/find", t("search"), <SearchIcon />, openFind);
		add("/switch", t("switchPane"), <LayersIcon />, switcher);
		add("/next", t("nextAgent"), <SmartToyIcon />, nextAgent);
		add("/back", t("previousPane"), <ReplyIcon />, previousPane);
		add("/folder", t("openFolder"), <FolderOpenIcon />, folder);
		add("/history", t("history"), <HistoryIcon />, history);
		add("/keys", t("keys"), <KeyboardIcon />, () => setKeys(!keys));
		if (!disabled) add("/create", t("newMenu"), <AddIcon />, create);
	}
	const items = options.filter(
		(item) => !query || item.name.startsWith(`/${query}`) || item.label.toLowerCase().includes(query),
	);
	const active = items.findIndex((item) => item.name === highlight);
	const visible = !!items.length && !sending;
	const native = !disabled && (!draft || draft === "/");
	function cancel() {
		if (automaticSlash && draft === "/") changeDraft("");
		close();
	}
	function close() {
		setAutomaticSlash(false);
		show(false);
		suggest(false);
		highlightItem("");
	}
	function choose(item: Item) {
		close();
		if (item.run) {
			if (prefix && (!manual || draft === "/")) changeDraft("");
			item.run();
			return;
		}
		changeDraft(item.name);
		composer.current?.focus();
	}
	useLayoutEffect(() => {
		if (visible) {
			const list = document.getElementById(id);
			if (active === -1) {
				if (list) list.scrollTop = 0;
			} else document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: "nearest" });
		}
	}, [id, active, visible]);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: close suggestions only when focus leaves the whole composer.
		<div
			className={s.compose}
			onBlur={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget)) cancel();
			}}
		>
			<div className={s.field}>
				{visible && (
					<div className={s.suggestions}>
						{native && (
							<button
								type="button"
								className={s.rawSlash}
								onMouseDown={(e) => e.preventDefault()}
								onClick={() => {
									close();
									changeDraft("");
									nativeSlash();
								}}
							>
								<TerminalIcon />
								{t("rawSlash")}
							</button>
						)}
						<div id={id} className={s.choices} aria-label={t("slashMenu")} role="listbox">
							{items.map((item, index) => {
								const heading = item.run ? "Herdr" : t("completePi");
								const previous = items[index - 1];
								return (
									<div key={item.name} role="presentation">
										{(!previous || !!previous.run !== !!item.run) && (
											<div className={s.suggestHeading}>
												{heading}
												<span>{t("chooseAction")}</span>
											</div>
										)}
										<button
											type="button"
											role="option"
											tabIndex={-1}
											id={`${id}-${index}`}
											aria-selected={index === active}
											onMouseDown={(event) => event.preventDefault()}
											onClick={() => choose(item)}
										>
											{item.icon}
											<b>{item.name}</b>
											<span>{item.label}</span>
										</button>
									</div>
								);
							})}
						</div>
					</div>
				)}
				<textarea
					ref={composer}
					rows={Math.min(4, draft.split("\n").length)}
					aria-label={t("composer")}
					title={t("multiline")}
					placeholder={t(agent ? "agentHint" : "cmdHint")}
					aria-autocomplete="list"
					aria-controls={visible ? id : undefined}
					aria-activedescendant={visible && active >= 0 ? `${id}-${active}` : undefined}
					value={draft}
					spellCheck={false}
					autoCapitalize="off"
					autoComplete="off"
					readOnly={sending}
					onChange={(event) => {
						setAutomaticSlash(false);
						changeDraft(event.target.value);
						show(false);
						suggest(true);
						highlightItem("");
					}}
					onKeyDown={(event) => {
						if (event.nativeEvent.isComposing || event.keyCode === 229) return;
						const key = event.key;
						if (visible && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
							if (
								key === "Escape" ||
								key === "ArrowUp" ||
								key === "ArrowDown" ||
								key === "Tab" ||
								(key === "Enter" && active >= 0)
							) {
								event.preventDefault();
								event.stopPropagation();
								if (key === "Escape") cancel();
								else if (key === "Tab" || key === "Enter") {
									if (!event.repeat) choose(items[Math.max(0, active)]);
								} else
									highlightItem(
										items[
											key === "ArrowDown"
												? (active + 1) % items.length
												: active <= 0
													? items.length - 1
													: active - 1
										].name,
									);
								return;
							}
						}
						// Enter without a selection always belongs to the terminal, even for a literal /path or a custom agent command.
						if (key === "Enter" && !event.shiftKey) {
							event.preventDefault();
							event.stopPropagation();
							if (!event.repeat) {
								close();
								submit();
							}
						}
					}}
				/>
				<div className={s.fieldBar}>
					<button
						type="button"
						className={s.slash}
						disabled={sending}
						aria-label={t("slashMenu")}
						title={t("slashMenu")}
						aria-expanded={visible}
						onMouseDown={(event) => event.preventDefault()}
						onClick={() => {
							if (visible) cancel();
							else {
								if (!draft) {
									setAutomaticSlash(true);
									changeDraft("/");
									suggest(true);
								} else show(true);
								highlightItem("");
							}
							composer.current?.focus();
						}}
					>
						<b>/</b>
						<span>{t("actions")}</span>
					</button>
					<IconButton
						label={t("keys")}
						active={keys}
						onClick={() => {
							close();
							setKeys(!keys);
						}}
					>
						<KeyboardIcon />
					</IconButton>
					<button
						type="button"
						className={s.append}
						aria-label={t("enterAfter")}
						title={t("enterAfter")}
						aria-pressed={enter}
						onClick={() => {
							close();
							setEnter(!enter);
						}}
					>
						<i>{enter && <CheckIcon />}</i>
						{t("appendEnter")}
					</button>
					<button
						type="button"
						className={s.submit}
						disabled={sending || disabled || !draft}
						onClick={() => {
							close();
							submit();
						}}
						aria-label={t(enter ? "send" : "insert")}
					>
						{sending ? "…" : t(enter ? "send" : "insert")}
					</button>
				</div>
			</div>
		</div>
	);
}
