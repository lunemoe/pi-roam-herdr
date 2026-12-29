import {
	ArrowBackIcon,
	CheckIcon,
	CloseIcon,
	EditIcon,
	InfoIcon,
	KeepIcon,
	KeepOffIcon,
	KeyboardIcon,
	MoveUpIcon,
	OpenInFullIcon,
	OpenInNewIcon,
	RefreshIcon,
	SettingsIcon,
	useMessages,
	ViewAgendaIcon,
} from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useRef, useState } from "react";
import { messages } from "./messages.ts";
import { paneName } from "./navigation.ts";

const TOKEN_SHELL = "pi_roam_shell";

import s from "./panel.module.css";
import { type Appearance, defaults } from "./preferences.ts";
import type { HerdrPane, HerdrSnapshot } from "./types.ts";

type Page = "main" | "rename" | "move" | "resize" | "closePane" | "appearance" | "useClient";
type Props = {
	linkAction?: React.ReactNode;
	pane: HerdrPane;
	snapshot: HerdrSnapshot;
	disabled: boolean;
	pinned: boolean;
	togglePin: () => void;
	control: (action: "take" | "release") => void;
	dismiss: () => void;
	manage: (payload: Record<string, string>) => void;
	focus: (payload: Record<string, string>) => void;
	refresh: () => void;
	reconnect: () => void;
	diagnostics: () => void;
	view: typeof defaults;
	update: (changes: Partial<typeof defaults>) => void;
};
export function PaneActions({
	linkAction,
	pane,
	snapshot,
	disabled,
	pinned,
	togglePin,
	control,
	dismiss,
	manage,
	focus,
	refresh,
	reconnect,
	diagnostics,
	view,
	update,
}: Props) {
	const { t } = useMessages(messages);
	const [page, go] = useState<Page>("main");
	const [target, setTarget] = useState<"pane" | "tab" | "workspace">("pane");
	const tabs = snapshot.tabs?.filter((tab) => tab.tab_id !== pane.tab_id) ?? [];
	const workspace = (id: string) => snapshot.workspaces?.find((w) => w.workspace_id === id)?.label || id;
	const name =
		target === "pane"
			? paneName(pane)
			: target === "tab"
				? snapshot.tabs?.find((tab) => tab.tab_id === pane.tab_id)?.label || pane.tab_id
				: workspace(pane.workspace_id);
	const [label, setLabel] = useState(name);
	const [direction, setDirection] = useState<"right" | "down">("right");
	const menu = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		menu.current?.querySelector<HTMLElement>(page === "rename" ? "input" : "button")?.focus();
	}, [page]);
	const { size, wrap, theme } = view;
	const namedShell = pane.tokens?.[TOKEN_SHELL];
	return (
		<div className={s.pop} data-pop="" ref={menu}>
			{page !== "main" && (
				<>
					<button type="button" onClick={() => go("main")} title={t("back")}>
						<ArrowBackIcon />
						<strong>{t(page)}</strong>
					</button>
					<hr />
				</>
			)}
			{page === "main" && (
				<>
					{pane.terminal_id && (
						<>
							<button type="button" title={t("takeHint")} disabled={disabled} onClick={() => control("take")}>
								<KeyboardIcon />
								{t(pane.controlUntil ? "extend" : "take")}
							</button>
							{!!pane.controlUntil && (
								<button type="button" disabled={disabled} onClick={() => control("release")}>
									{t("release")}
								</button>
							)}
							<hr />
						</>
					)}
					{linkAction}
					<button type="button" onClick={togglePin}>
						{pinned ? <KeepOffIcon /> : <KeepIcon />}
						{t(pinned ? "unpin" : "pin")}
					</button>
					<button type="button" onClick={() => go("appearance")}>
						<SettingsIcon />
						{t("appearance")}
					</button>
					<button type="button" onClick={reconnect}>
						<RefreshIcon />
						{t("reconnectNow")}
					</button>
					<button type="button" onClick={diagnostics}>
						<InfoIcon />
						{t("diagnostics")}
					</button>
					<button type="button" onClick={refresh}>
						<RefreshIcon />
						{t("refresh")}
					</button>
					<hr />
					<button type="button" disabled={disabled} onClick={() => go("useClient")}>
						<OpenInNewIcon />
						{t("useClient")}
					</button>
					{pane.terminal_id && (
						<>
							<button type="button" disabled={disabled} onClick={() => go("rename")}>
								<EditIcon />
								{t("rename")}
							</button>
							<button type="button" disabled={disabled} onClick={() => go("move")}>
								<MoveUpIcon />
								{t("move")}
							</button>
							<button type="button" disabled={disabled} onClick={() => go("resize")}>
								<OpenInFullIcon />
								{t("resize")}
							</button>
							<hr />
							<button className={s.danger} type="button" disabled={disabled} onClick={() => go("closePane")}>
								<CloseIcon />
								{t("closePane")}
							</button>
						</>
					)}
				</>
			)}
			{page === "useClient" && (
				<>
					{pane.agent && (
						<button type="button" disabled={disabled} onClick={() => focus({ agent: pane.pane_id })}>
							{t("focusAgent")}
						</button>
					)}
					<button type="button" disabled={disabled} onClick={() => focus({ tab: pane.tab_id })}>
						{t("focusTab")}
					</button>
					<button type="button" disabled={disabled} onClick={() => focus({ workspace: pane.workspace_id })}>
						{t("focusWs")}
					</button>
				</>
			)}
			{page === "appearance" && (
				<>
					<div className={s.segments}>
						{(["followPi", "day", "night"] as Appearance[]).map((key) => (
							<button
								key={key}
								type="button"
								aria-pressed={theme === key}
								onClick={() => update({ theme: key })}
							>
								{t(key)}
							</button>
						))}
					</div>
					<button type="button" aria-pressed={wrap} onClick={() => update({ wrap: !wrap })}>
						<ViewAgendaIcon />
						{t("wrap")}
						{wrap && <CheckIcon />}
					</button>
					<div className={s.zoom}>
						<button
							type="button"
							aria-label={t("zoomOut")}
							disabled={size <= 10}
							onClick={() => update({ size: size - 1 })}
						>
							A−
						</button>
						<span>{size}px</span>
						<button
							type="button"
							aria-label={t("zoomIn")}
							disabled={size >= 22}
							onClick={() => update({ size: size + 1 })}
						>
							A+
						</button>
					</div>
					<hr />
					<button type="button" onClick={() => update({ ...defaults })}>
						{t("resetView")}
					</button>
				</>
			)}
			{page === "rename" && (
				<form
					onSubmit={(event) => {
						event.preventDefault();
						if (label.trim() && !disabled) manage({ action: "rename", target, label: label.trim() });
					}}
				>
					<div className={s.segments}>
						{(["pane", "tab", "workspace"] as const).map((item) => (
							<button
								key={item}
								type="button"
								aria-pressed={target === item}
								onClick={() => {
									setTarget(item);
									setLabel(
										item === "pane"
											? paneName(pane)
											: item === "tab"
												? snapshot.tabs?.find((tab) => tab.tab_id === pane.tab_id)?.label || pane.tab_id
												: workspace(pane.workspace_id),
									);
								}}
							>
								{t(`${item}Label` as const)}
							</button>
						))}
					</div>
					<label>
						{t("newName")}
						<input
							aria-label={t("newName")}
							value={label}
							maxLength={256}
							onChange={(e) => setLabel(e.target.value)}
						/>
					</label>
					<div>
						<button type="button" onClick={dismiss}>
							{t("cancel")}
						</button>
						<button type="submit" disabled={disabled || !label.trim() || label.trim() === name}>
							{t("save")}
						</button>
					</div>
				</form>
			)}
			{page === "move" &&
				(tabs.length ? (
					<>
						<div className={s.segments}>
							{(["right", "down"] as const).map((item) => (
								<button
									key={item}
									type="button"
									aria-pressed={direction === item}
									onClick={() => setDirection(item)}
								>
									{t(item)}
								</button>
							))}
						</div>
						{tabs.map((tab) => (
							<button
								key={tab.tab_id}
								type="button"
								disabled={disabled}
								onClick={() => manage({ action: "move", tab: tab.tab_id, direction })}
							>
								{workspace(tab.workspace_id)} / {tab.label || tab.tab_id}
							</button>
						))}
					</>
				) : (
					<p>{t("noOtherTab")}</p>
				))}
			{page === "resize" && (
				<div className={s.grid}>
					{(["left", "right", "up", "down"] as const).map((direction, i) => (
						<button
							key={direction}
							type="button"
							disabled={disabled}
							onClick={() => manage({ action: "resize", direction })}
						>
							{"←→↑↓"[i]} {t(`${direction}Side` as const)}
						</button>
					))}
				</div>
			)}
			{page === "closePane" && (
				<form
					onSubmit={(event) => {
						event.preventDefault();
						if (!disabled) manage({ action: "close" });
					}}
				>
					<strong>
						{paneName(pane)} · {pane.pane_id}
					</strong>
					{namedShell && <span className={s.shellWarn}>{t("closeShellWarn", namedShell)}</span>}
					<span>{t("closeWarn")}</span>
					<div>
						<button type="button" onClick={dismiss}>
							{t("cancel")}
						</button>
						<button type="submit" className={s.destructive} disabled={disabled}>
							{t("closeConfirm")}
						</button>
					</div>
				</form>
			)}
		</div>
	);
}
