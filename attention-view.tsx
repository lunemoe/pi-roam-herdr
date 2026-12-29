// The Coding rail's attention inbox: waiting terminals relevant to the project open in the rail,
// with direct navigation to the terminal, run or originating conversation. Names and state only;
// terminal titles, commands and output never enter the rail.

import type { FacetSelf, SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp, Project } from "@earendil-works/pi-roam/v1/coding";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ChatBubbleIcon,
	CheckIcon,
	ErrorIcon,
	ExpandLessIcon,
	ExpandMoreIcon,
	TaskAltIcon,
	TerminalIcon,
	useAction,
	useLinks,
	useMe,
	useMessages,
	useNames,
	usePageView,
	WarningIcon,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections, type RailModel } from "@earendil-works/pi-roam/v1/web/coding";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { usePaneConversations } from "@earendil-works/pi-roam/v1/web/sessions";
import { SubagentPane } from "@earendil-works/pi-roam/v1/web/subagents";
import { useId, useMemo, useState } from "react";
import { useHerdrState } from "./alerts.ts";
import s from "./attention.module.css";
import { attentionMessages } from "./attention-messages.ts";
import {
	type AttentionItem,
	attentionItems,
	attentionTarget,
	attentionTime,
	canHandle,
	countAttention,
} from "./attention-model.ts";
import { HerdrHandled, setHandled } from "./attention-settings.ts";
import { HerdrPane } from "./contract.web.ts";
import { paneRoute } from "./navigation.ts";
import { herdrPlugin } from "./plugin.ts";
import { sessionTag } from "./session-jobs.ts";

const ICONS = { blocked: WarningIcon, failed: ErrorIcon, ready: TaskAltIcon, lost: TerminalIcon } as const;
const HINTS = { blocked: "blockedHint", failed: "failedHint", ready: "readyHint", lost: "lostHint" } as const;

function sidePiece(target?: string): string[] {
	const inner = target ? paneRoute.format(target) : undefined;
	return ["~side", HerdrPane.part, ...(inner ?? [])];
}

/** Opens a live item's exact terminal (blocked) or run (failed/awaiting collection) in its own session's Herdr pane. */
function openItem(links: ReturnType<typeof useLinks>, item: AttentionItem) {
	links.open(
		{ kind: "workspace", workspace: item.session as WorkspaceId },
		{ kind: "app", app: CodingApp, piece: item.kind === "lost" ? [] : sidePiece(attentionTarget(item)) },
	);
}

/** Opens the conversation a failed/awaiting run was started in (or a link's conversation), in its session. */
function ConversationButton({ item }: { readonly item: AttentionItem }) {
	const { t } = useMessages(attentionMessages);
	const session = item.session as SessionId;
	const conversation = item.conversation as ConversationKey;
	const links = useLinks();
	const rows = usePaneConversations(session);
	const row = rows.kind === "ready" ? rows.conversations.find((r) => r.conversation === conversation) : undefined;
	if (!row) return null;
	// The rail spans sessions. A host opener in another session could resolve the same numeric key there.
	const go = () =>
		links.open(
			{ kind: "workspace", workspace: session },
			{ kind: "app", app: CodingApp, piece: row.kind === "main" ? [] : ["~side", SubagentPane.part, conversation] },
		);
	return (
		<button type="button" className={s.secondary} aria-label={`${t("conversation")}: ${item.name}`} onClick={go}>
			<ChatBubbleIcon />
			<span>{t("conversation")}</span>
		</button>
	);
}

function ItemRow({ item }: { readonly item: AttentionItem }) {
	const { t } = useMessages(attentionMessages);
	const links = useLinks();
	const action = useAction();
	const [handled, save] = usePreference(HerdrHandled);
	const Icon = ICONS[item.kind] ?? TerminalIcon;
	const live = item.kind !== "lost";
	const label = live ? t("openTerminal") : t("openSession");
	const mark = () => {
		const key = item.handledKey;
		if (!key) return;
		void action.run(async (ctx) => {
			await save(setHandled(handled, key), ctx);
		});
	};
	return (
		<li className={s.item} data-herdr-attention-kind={item.kind}>
			<button
				type="button"
				className={s.main}
				aria-label={`${t("open")}: ${item.name} — ${t(item.kind)}`}
				title={`${t(item.kind)}\n${t(HINTS[item.kind])}`}
				onClick={() => openItem(links, item)}
			>
				<span className={s.icon}>
					<Icon />
				</span>
				<span className={s.body}>
					<span className={s.name}>{item.name}</span>
					<span className={s.kind}>{t(item.kind)}</span>
					<span className={s.meta}>
						<span>{item.sessionLabel || sessionTag(item.session)}</span>
						{attentionTime(item.at) && (
							<>
								<span aria-hidden="true"> · </span>
								<time dateTime={new Date(item.at).toISOString()}>{attentionTime(item.at)}</time>
							</>
						)}
					</span>
				</span>
				<span className={s.open}>{label}</span>
			</button>
			{(item.conversation || canHandle(item)) && (
				<div className={s.foot}>
					{item.conversation && <ConversationButton item={item} />}
					{canHandle(item) && item.handledKey && (
						<button
							type="button"
							className={s.secondary}
							disabled={action.pending}
							aria-label={`${t("handled")}: ${item.name}`}
							onClick={mark}
						>
							<CheckIcon />
							<span>{t("handled")}</span>
						</button>
					)}
				</div>
			)}
			{action.error && <p className={s.error}>{t("handledError")}</p>}
		</li>
	);
}

/** The rail section body: nothing when no relevant item waits in this reader's project. */
export function AttentionSection({ root, model }: { readonly root: WorkspaceId; readonly model: RailModel }) {
	const { t } = useMessages(attentionMessages);
	const me = useMe();
	// The rail may be rooted at the whole installation while a project session is selected.
	const page = usePageView();
	const rows = page.kind === "app" || page.kind === "target" ? page.path : undefined;
	const owner = me?.kind === "person" && me.owner === true;
	// The snapshot route is owner-only: never subscribe a non-owner page to it.

	const names = useNames();
	const [handled] = usePreference(HerdrHandled);
	const listId = useId();
	const [collapsed, setCollapsed] = useState(false);
	const project = rows?.findLast((row) => row.kind === Project.name)?.workspace;
	const path = useMemo(() => {
		if (!project || !rows) return [];
		const ids = rows.map((part) => part.workspace);
		return ids.slice(0, ids.indexOf(project) + 1);
	}, [rows, project]);
	const level = model.source.useLevel(owner ? project : undefined, path);
	const sessions = useMemo(() => {
		if (!rows?.some((row) => row.workspace === root)) return undefined;
		const ids = new Set<string>();
		const labels: Record<string, string> = {};
		for (const row of rows) {
			if (row.kind !== SessionWorkspace.name) continue;
			ids.add(row.workspace);
			labels[row.workspace] = row.name;
		}
		// A project's sessions are its children; a session root is the single session on the path.
		if (project && level.kind === "ready") {
			for (const child of level.value.children ?? []) {
				if (child.kind !== SessionWorkspace.name) continue;
				ids.add(child.workspace);
				labels[child.workspace] = names.place(child.kind, child.name);
			}
		}
		return { ids, labels };
	}, [root, rows, project, level, names]);
	const { body } = useHerdrState(owner && !!sessions?.ids.size);
	const items = useMemo(
		() =>
			!owner || !sessions || sessions.ids.size === 0
				? []
				: attentionItems(body?.snapshot, {
						sessions: sessions.ids,
						names: sessions.labels,
						handled,
					}),
		[owner, sessions, body, handled],
	);
	if (!items.length) return null;
	const counts = countAttention(items);
	const summary = (Object.keys(counts) as (keyof typeof counts)[])
		.filter((kind) => counts[kind] > 0)
		.map((kind) => `${t(kind)} ${counts[kind]}`)
		.join(" · ");
	return (
		<div className={s.wrap} data-herdr-attention="">
			<button
				type="button"
				className={s.head}
				aria-expanded={!collapsed}
				aria-controls={listId}
				aria-label={`${t("title")}: ${summary}. ${collapsed ? t("expand") : t("collapse")}`}
				onClick={() => setCollapsed((value) => !value)}
			>
				<span className={s.headTitle}>{t("title")}</span>
				<span className={s.count} aria-hidden="true">
					{items.length}
				</span>
				<span className={s.chevron} aria-hidden="true">
					{collapsed ? <ExpandMoreIcon /> : <ExpandLessIcon />}
				</span>
			</button>
			{!collapsed && (
				<ul className={s.list} id={listId}>
					{items.map((item) => (
						<ItemRow key={item.key} item={item} />
					))}
				</ul>
			)}
		</div>
	);
}

/** Register the Herdr attention inbox in the Coding rail. Called from the plugin's web facet. */
export function registerAttention(self: FacetSelf) {
	self.contribute(CodingRailSections, [
		{
			slot: "body",
			part: herdrPlugin.id("attention"),
			order: 12,
			component: AttentionSection,
		},
	]);
}
