import { ChatBubbleIcon, CloseIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { refreshHerdr } from "./alerts.ts";
import { linkMessages } from "./link-messages.ts";
import s from "./link-view.module.css";
import { messages } from "./messages.ts";
import { belongs, linkedPane, linkIdentity } from "./navigation.ts";
import { LINK_PATH } from "./paths.ts";
import type { HerdrPane, HerdrSnapshot, TerminalLink } from "./types.ts";
import { postJson } from "./use-poll.ts";

type Context = { snapshot: HerdrSnapshot; session: string; conversation: string };
function forConversation({ snapshot, session, conversation }: Context) {
	return snapshot.links?.filter((link) => link.session === session && link.conversation === conversation) ?? [];
}
function useUpdate(dismiss?: () => void) {
	const [phase, set] = useState<"idle" | "busy" | "failed">("idle");
	async function update(payload: Record<string, unknown>) {
		set("busy");
		try {
			await postJson(LINK_PATH, payload, AbortSignal.timeout(22000));
			set("idle");
			dismiss?.();
		} catch {
			set("failed");
		} finally {
			refreshHerdr();
		}
	}
	return { busy: phase === "busy", failed: phase === "failed", update };
}
function release({ session, conversation, terminal, since }: TerminalLink) {
	return { action: "unlink", session, conversation, terminal, since };
}
export function LinkAction(props: Context & { pane: HerdrPane; disabled: boolean; dismiss: () => void }) {
	const { snapshot, session, conversation, pane, disabled, dismiss } = props;
	const { t } = useMessages(linkMessages);
	const { t: ui } = useMessages(messages);
	const { busy, failed, update } = useUpdate(dismiss);
	// Freeze the presented identity for the whole review, even if a new agent appears while it is open.
	const [review, setReview] = useState<ReturnType<typeof linkIdentity>>();
	const [allow, setAllow] = useState(false);
	const terminal = pane.terminal_id;
	if (!terminal || belongs(pane, session)) return null;
	const current = forConversation(props).find((link) => link.terminal === terminal);
	const identity = linkIdentity(snapshot, pane);
	const changed = review && (review.name !== identity.name || review.agent !== identity.agent);
	const message = failed && (
		<output role="alert" className={s.error}>
			{t("error")}
		</output>
	);
	if (current)
		return (
			<>
				<button type="button" disabled={busy || disabled} onClick={() => void update(release(current))}>
					<CloseIcon />
					{t("release")}
				</button>
				{message}
			</>
		);
	if (!review)
		return (
			<button type="button" disabled={disabled} onClick={() => setReview(identity)}>
				<ChatBubbleIcon />
				{t("link")}
			</button>
		);
	return (
		<div className={s.review}>
			<strong>
				{review.name || review.agent || pane.pane_id} · {terminal}
			</strong>
			<p>{t(snapshot.globalAccess ? "global" : "read")}</p>
			{!snapshot.globalAccess && review.name && review.agent && (
				<label>
					<input type="checkbox" checked={allow} onChange={(e) => setAllow(e.target.checked)} />
					{t("allow")}
				</label>
			)}
			{changed && <output role="alert">{t("gone")}</output>}
			{message}
			<div>
				<button type="button" disabled={busy} onClick={dismiss}>
					{ui("cancel")}
				</button>
				<button
					type="button"
					disabled={busy || disabled || changed}
					onClick={() =>
						void update({
							action: "link",
							session,
							conversation,
							pane: pane.pane_id,
							terminal,
							...review,
							prompt: allow,
						})
					}
				>
					{t("confirm")}
				</button>
			</div>
		</div>
	);
}
export function LinkedTerminals(props: Context & { open: (pane: HerdrPane) => void }) {
	const { t } = useMessages(linkMessages);
	const { busy, failed, update } = useUpdate();
	const links = forConversation(props);
	if (!links.length && !props.snapshot.globalAccess) return null;
	return (
		<section className={s.links} aria-label={t("linked")}>
			<strong>
				{t("linked")} · {links.length}
			</strong>
			{props.snapshot.globalAccess && <p>{t("global")}</p>}
			{links.map((link) => {
				const pane = linkedPane(props.snapshot, link);
				const title = link.name || link.agent || link.terminal;
				return (
					<div className={s.row} key={link.terminal}>
						<button type="button" disabled={!pane} onClick={() => pane && props.open(pane)}>
							<span>
								{title} {pane && `· ${pane.pane_id}`}
							</span>
							<small>
								{pane
									? `${props.snapshot.globalAccess ? "" : `${t(link.prompt ? "prompt" : "readOnly")} · `}${t("until")} ${new Date(link.since + 86400000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`
									: t("gone")}
							</small>
						</button>
						<button
							type="button"
							title={t("release")}
							disabled={busy}
							aria-label={`${t("release")} · ${title}`}
							onClick={() => void update(release(link))}
						>
							<CloseIcon />
						</button>
					</div>
				);
			})}
			{failed && (
				<output role="alert" className={s.error}>
					{t("error")}
				</output>
			)}
		</section>
	);
}
