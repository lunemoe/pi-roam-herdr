import { CloseIcon, TerminalIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { type ComposerButtonProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import s from "./activity.module.css";
import { useHerdrState } from "./alerts.ts";
import { HerdrHandled, isHandled } from "./attention-settings.ts";
import { HerdrPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { belongs, runRoute } from "./navigation.ts";
import { failedRun, notifyWanted } from "./notify.ts";
import { notifyMessages } from "./notify-messages.ts";
import { HerdrActivity, HerdrNotify, readNotify } from "./settings.ts";
import type { HerdrSnapshot, HerdrPane as Pane } from "./types.ts";
import { useSessionNotices } from "./use-notify.ts";

/** No output in the composer. An explicit click opens the exact run in this session's area. */
export function sessionRuns(snapshot: HerdrSnapshot | undefined, session: string) {
	return (snapshot?.panes ?? [])
		.flatMap((p) => {
			const shell = p.tokens?.pi_roam_shell;
			const run = p.lastRun;
			if (!belongs(p, session) || !shell || !p.terminal_id || !run) return [];
			const target = runRoute(p.terminal_id, run.id);
			return [{ pane: p, shell, run, target }];
		})
		.sort((a, b) => b.run.startedAt - a.run.startedAt);
}

export { failedRun };

const isActive = (state: NonNullable<Pane["lastRun"]>["state"]) => state === "pending" || state === "running";

export function CommandActivity({ where }: ComposerButtonProps) {
	const side = useSessionSide();
	const [enabled] = usePreference(HerdrActivity);
	if (!where.session || !side) return null;
	return (
		<SessionActivity
			enabled={enabled}
			key={where.session}
			session={where.session}
			conversation={where.conversation}
			open={(target) => side.open(HerdrPane, target)}
		/>
	);
}
function SessionActivity({
	enabled,
	session,
	conversation,
	open,
}: {
	enabled: boolean;
	session: string;
	conversation?: string;
	open: (target: string) => void;
}) {
	const { t } = useMessages(messages);
	const { t: n } = useMessages(notifyMessages);

	const [storedNotify] = usePreference(HerdrNotify);
	const notify = readNotify(storedNotify);
	// Desktop and composer notices use the same snapshot and long-task threshold.
	const { body } = useHerdrState(enabled || (notify.enabled && notify.desktop));
	const [handled] = usePreference(HerdrHandled);
	const jobs = sessionRuns(body?.snapshot, session).filter(
		({ run, pane }) =>
			(!conversation || !run.conversation || run.conversation === conversation) &&
			!isHandled(handled, pane.terminal_id ?? "", run),
	);
	useSessionNotices(jobs, notify, { done: t("activityDone"), failed: t("activityFailed") }, open);
	const [since] = useState(() => Date.now());
	const [dismissed, setDismissed] = useState<string[]>([]);
	if (!enabled) return null;
	const notices = jobs.flatMap(({ shell, run, target }) => {
		const active = isActive(run.state);
		const unknown = run.state === "unknown";
		const ready = run.state === "ready";
		const interrupted = run.state === "interrupted";
		const failed = failedRun(run);
		// finishedAt may be missing when a run ended without a stamp (ready/unknown); fall back to its start.
		const ended = run.finishedAt ?? run.startedAt;
		// Uncollected results survive a reload. Handled items are filtered above.
		if (!active && !run.uncollected && ended < since) return [];
		if (!active && !failed && !interrupted && !ready && !unknown && !notifyWanted(run, notify)) return [];
		const id = `${target}/${active ? "active" : "result"}`;
		if (dismissed.includes(id)) return [];
		const label = t(
			active ? "activityRunning" : interrupted ? "activityStopped" : failed ? "activityFailed" : "activityDone",
		);
		const shown = unknown ? n("activityUnknown") : ready && !failed ? n("activityReady") : label;
		const state = active
			? "live"
			: failed || interrupted
				? "error"
				: unknown
					? "unknown"
					: ready
						? "ready"
						: "success";
		return [
			{
				shell,
				id,
				target,
				failed: failed || interrupted,
				state,
				label: failed && run.exitCode !== null && !unknown ? `${shown} · ${run.exitCode}` : shown,
			},
		];
	});
	if (!notices.length) return null;
	return (
		<span className={s.activity} aria-live="polite">
			{notices.slice(0, 3).map(({ shell, id, target, label, state }) => {
				const dismiss = () => setDismissed((old) => [id, ...old.slice(0, 31)]);
				return (
					<span className={s.chip} key={id} data-state={state}>
						<button
							type="button"
							title={`${shell} · ${label}`}
							onClick={() => {
								open(target);
								dismiss();
							}}
						>
							<TerminalIcon />
							<strong>{shell}</strong>
							<span>{label}</span>
						</button>
						<button type="button" aria-label={`${t("dismissRun")} · ${shell}`} onClick={dismiss}>
							<CloseIcon />
						</button>
					</span>
				);
			})}
		</span>
	);
}
