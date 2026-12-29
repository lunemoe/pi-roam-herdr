import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type Command, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import {
	type ComposerButtonProps,
	type SideTabNameProps,
	useOpenConversation,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { useHerdrPresence } from "./alerts.ts";
import { HerdrPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { parseRunRoute } from "./navigation.ts";
import s from "./panel.module.css";
import { herdrPlugin } from "./plugin.ts";

export function HerdrMark() {
	return (
		<svg
			viewBox="0 0 24 24"
			width="20"
			height="20"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<rect x="2.25" y="3.75" width="19.5" height="16.5" rx="3.5" />
			<path d="M7 9l3 3-3 3m6 0h4M15 4v4m0 0h6" />
		</svg>
	);
}
export const paneCommands = Object.fromEntries(
	(
		[
			"switchCmd",
			"maximizeCmd",
			"diagnosticsCmd",
			"attentionCmd",
			"newCmd",
			"shellCmd",
			"findCmd",
			"quoteCmd",
			"takeCmd",
			"releaseCmd",
			"monitorCmd",
			"recentCmd",
			"failedCmd",
			"reconnectCmd",
			"swapCmd",
			"previousCmd",
		] as const
	).map((key) => [key, { id: herdrPlugin.id(key.toLowerCase()), title: messages.message(key), icon: HerdrMark }]),
) as Record<string, Command>;

// Scope actions to this page's Pi area, session and conversation. No output is saved in this registry.
const editors = new Map<string, Set<ComposerButtonProps>>();
const labels = new Map<string, string>();
const listeners = new Set<() => void>();
function notify() {
	for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
function scope(area: string | undefined, session?: SessionId, conversation?: ConversationKey) {
	return area && session && conversation ? JSON.stringify([area, session, conversation]) : "";
}
export function ComposerHerdr(props: ComposerButtonProps) {
	const side = useSessionSide();
	const { t } = useMessages(messages);
	const key = scope(side?.area, props.where.session, props.where.conversation);
	useLayoutEffect(() => {
		if (!key) return;
		const entries = editors.get(key) ?? new Set();
		entries.add(props);
		editors.set(key, entries);
		notify();
		return () => {
			entries.delete(props);
			if (!entries.size) editors.delete(key);
			notify();
		};
	}, [key, props]);
	const presence = useHerdrPresence(props.where.session ?? "");
	if (!key || !side) return null;
	const blocked = presence.blocked.length;
	const title = blocked
		? `${t("openHerdr")} · ${t("attention")} ${blocked}${presence.ownBlocked.length ? ` · ${t("ownShells")} ${presence.ownBlocked.length}` : ""}`
		: t("openHerdr");
	return (
		<button
			type="button"
			className={s.chatLaunch}
			title={title}
			aria-label={title}
			data-herdr-attention={blocked || undefined}
			data-herdr-own-attention={presence.ownBlocked.length || undefined}
			onClick={() => {
				// Clicking the waiting badge prefers this session's own blocked shell before other panes.
				const waiting = presence.ownBlocked[0] ?? presence.blocked[0];
				side.open(HerdrPane, blocked && waiting ? waiting.terminal_id || waiting.pane_id : undefined);
			}}
		>
			<HerdrMark />
			{blocked > 0 && (
				<span className={s.chatBadge} aria-hidden="true">
					{blocked}
				</span>
			)}
		</button>
	);
}
export function usePiDraft(session: SessionId, conversation: ConversationKey) {
	const side = useSessionSide();
	const open = useOpenConversation();
	const key = scope(side?.area, session, conversation);
	const ready = useSyncExternalStore(subscribe, () => editors.get(key)?.size === 1);
	const insert = useCallback(
		(value: string) => {
			const entries = editors.get(key);
			if (entries?.size !== 1) return false;
			const target = entries.values().next().value;
			if (!target) return false;
			target.insert(value);
			open?.(conversation);
			requestAnimationFrame(() => target.focus());
			return true;
		},
		[key, open, conversation],
	);
	return ready ? insert : undefined;
}
export function useTabLabel(session: SessionId, id: string | undefined, name: string | undefined) {
	const side = useSessionSide();
	const key = JSON.stringify([side?.area, session, id]);
	useEffect(() => {
		if (!name || !id) return;
		labels.set(key, name);
		notify();
		return () => {
			labels.delete(key);
			notify();
		};
	}, [key, name, id]);
}
export function HerdrTabName({ session, value, onName }: SideTabNameProps<string | undefined>) {
	const side = useSessionSide();
	const key = JSON.stringify([side?.area, session, parseRunRoute(value).terminal]);
	const name = useSyncExternalStore(subscribe, () => labels.get(key));
	useEffect(() => {
		onName(name ? `Herdr · ${name.slice(0, 36)}` : undefined);
	}, [name, onName]);
	return null;
}

/** A way back from Herdr to the session's conversation, when the area shows a tab other than the transcript. */
export function useReturnToChat(): (() => void) | undefined {
	const tabs = useSessionTabs();
	if (!tabs) return undefined;
	const chat = tabs.views.find((view) => view.kind === "transcript");
	if (!chat || chat.shown) return undefined;
	return () => tabs.show(chat.pane);
}
