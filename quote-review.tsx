import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ChatBubbleIcon, ExpandLessIcon, ExpandMoreIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { ConversationPicker, usePaneConversations } from "@earendil-works/pi-roam/v1/web/sessions";
import { useOpenConversation } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { messages } from "./messages.ts";
import s from "./panel.module.css";
import { usePiDraft } from "./pi-chat.tsx";
import { runMessages } from "./run-messages.ts";

/** An unsent review belongs to one mounted session panel. Never put terminal output in preferences or a route. */
type Review = { text: string; target: ConversationKey; expanded: boolean };
export type Quote = (text: string) => void;
export function useQuoteReview(session: SessionId, conversation: ConversationKey) {
	const { t } = useMessages(messages);
	const [review, setReview] = useState<Review>();
	const quote = useCallback<Quote>(
		(text) => {
			if (!text.trim()) return;
			setReview((old) => ({
				target: old?.target ?? conversation,
				expanded: true,
				text: old?.text.trim() ? `${old.text.trimEnd()}\n\n${text.trimStart()}` : text,
			}));
		},
		[conversation],
	);
	const expanded = review?.expanded === true;
	return {
		quote,
		expanded,
		resume: review && !expanded && (
			<button className={s.resumeQuote} type="button" onClick={() => setReview({ ...review, expanded: true })}>
				<ChatBubbleIcon />
				{t("resumeQuote")}
				<small>{t("quoteLength", review.text.length)}</small>
				<ExpandLessIcon />
			</button>
		),
		sheet: review && expanded && <QuoteReview session={session} review={review} change={setReview} />,
	};
}

function QuoteReview({
	session,
	review,
	change,
}: {
	session: SessionId;
	review: Review;
	change: (next?: Review) => void;
}) {
	const { t } = useMessages(messages);
	const { t: run } = useMessages(runMessages);
	const rows = usePaneConversations(session);
	const open = useOpenConversation();
	const { target, text } = review;
	const insert = usePiDraft(session, target);
	const row = rows.kind === "ready" ? rows.conversations.find((r) => r.conversation === target) : undefined;
	const [refused, setRefused] = useState(false);
	const preview = useRef<HTMLTextAreaElement>(null);
	const fold = () => change({ ...review, expanded: false });
	useLayoutEffect(() => {
		preview.current?.focus({ preventScroll: true });
	}, []);
	const ready = !!row && !!insert;
	return (
		<div className={s.overlay} data-quote-review="">
			<button type="button" tabIndex={-1} aria-hidden="true" className={s.scrim} onClick={fold} />
			<form
				className={`${s.review} ${s.quoteReview}`}
				aria-label={t("quote")}
				onKeyDown={(event) => {
					if (event.key === "Escape" && !event.nativeEvent.isComposing && !event.defaultPrevented) {
						event.stopPropagation();
						fold();
					}
				}}
				onSubmit={(event) => {
					event.preventDefault();
					if (!text.trim() || !ready) return;
					if (insert(text)) change();
					else setRefused(true);
				}}
			>
				<header>
					<strong>
						<ChatBubbleIcon />
						{t("quote")}
					</strong>
					<button type="button" onClick={fold} title={t("foldQuote")}>
						<ExpandMoreIcon />
						{t("foldQuote")}
					</button>
				</header>
				<div className={s.quoteTarget}>
					<span>{t("quoteTarget")}</span>
					{rows.kind === "ready" && rows.conversations.length > 1 ? (
						<ConversationPicker
							session={session}
							value={target}
							onPick={(next) => {
								setRefused(false);
								change({ ...review, target: next });
							}}
						/>
					) : (
						<strong>
							{row?.kind === "subagent"
								? row.name
								: row
									? t("mainChat")
									: rows.kind === "ready"
										? t("targetGone")
										: t("connecting")}
						</strong>
					)}
				</div>
				<textarea
					spellCheck={false}
					ref={preview}
					aria-label={run("draftText")}
					value={text}
					onChange={(event) => change({ ...review, text: event.target.value })}
				/>
				{rows.kind === "ready" && !row && rows.conversations[0] && (
					<button type="button" onClick={() => change({ ...review, target: rows.conversations[0].conversation })}>
						{t("mainChat")}
					</button>
				)}
				<p aria-live="polite">
					{rows.kind === "ready" && !row
						? t("targetGone")
						: !ready || refused
							? run("draftUnavailable")
							: run("previewHint")}
				</p>
				<footer>
					<small>{t("quoteLength", text.length)}</small>
					<button type="button" onClick={() => change()}>
						{t("cancel")}
					</button>
					{row && !insert && open ? (
						<button type="button" className={s.openTarget} onClick={() => open(target)}>
							{t("openTarget")}
						</button>
					) : (
						<button type="submit" disabled={!ready || !text.trim()}>
							{t("addDraft")}
						</button>
					)}
				</footer>
			</form>
		</div>
	);
}
