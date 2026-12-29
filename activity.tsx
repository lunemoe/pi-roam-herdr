import { CloseIcon, TerminalIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { type ComposerButtonProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import s from "./activity.module.css";
import { useHerdrState } from "./alerts.ts";
import { HerdrPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { belongs, runRoute } from "./navigation.ts";
import { HerdrActivity } from "./settings.ts";
import type { HerdrSnapshot, HerdrPane as Pane } from "./types.ts";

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

export function failedRun(run: NonNullable<Pane["lastRun"]>) {
	return run.state === "exited" || (run.state !== "interrupted" && run.exitCode !== null && run.exitCode !== 0);
}

export function CommandActivity({ where }: ComposerButtonProps) {
	const side = useSessionSide();
	const [enabled] = usePreference(HerdrActivity);
	if (!where.session || !side || !enabled) return null;
	return (
		<SessionActivity key={where.session} session={where.session} open={(target) => side.open(HerdrPane, target)} />
	);
}
function SessionActivity({ session, open }: { session: string; open: (target: string) => void }) {
	const { t } = useMessages(messages);
	const { body } = useHerdrState(true);
	const [since] = useState(() => Date.now());
	const [dismissed, setDismissed] = useState<string[]>([]);
	const notices = sessionRuns(body?.snapshot, session).flatMap(({ shell, run, target }) => {
		const running = run.state === "running" || run.state === "pending";
		const interrupted = run.state === "interrupted";
		const failed = failedRun(run);
		// No backlog when the composer first opens. Quietly retire routine short successes.
		if (
			!running &&
			(!run.finishedAt ||
				run.finishedAt < since ||
				(!failed && !interrupted && run.finishedAt - run.startedAt < 10_000))
		)
			return [];
		const id = `${target}/${running ? "active" : "result"}`;
		if (dismissed.includes(id)) return [];
		const label = t(
			running ? "activityRunning" : interrupted ? "activityStopped" : failed ? "activityFailed" : "activityDone",
		);
		return [
			{
				shell,
				id,
				target,
				failed: failed || interrupted,
				running,
				label: failed && run.exitCode !== null ? `${label} · ${run.exitCode}` : label,
			},
		];
	});
	if (!notices.length) return null;
	return (
		<span className={s.activity} aria-live="polite">
			{notices.slice(0, 3).map(({ shell, id, target, label, running, failed }) => {
				const dismiss = () => setDismissed((old) => [id, ...old.slice(0, 31)]);
				return (
					<span className={s.chip} key={id} data-state={running ? "live" : failed ? "error" : "success"}>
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
