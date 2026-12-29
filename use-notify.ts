import { useEffect, useMemo } from "react";
import type { sessionRuns } from "./activity.tsx";
import { watchInBackground } from "./alerts.ts";
import { createSeenLog, noticeContent, noticeKey, notifyWanted, runDuration, runOutcome } from "./notify.ts";
import type { NotifySettings } from "./settings.ts";

export type NoticeLabels = { readonly done: string; readonly failed: string };

const DEDUPE_KEY = "pi-roam-herdr.notified:";
const DEDUPE_TTL = 24 * 60 * 60 * 1000;

/** Cross-tab dedupe: true while `key` was already claimed by this or another tab within a day. */
function claimed(key: string) {
	try {
		const recent: [string, number][] = JSON.parse(localStorage.getItem(DEDUPE_KEY) ?? "[]");
		const keep = recent.filter(([, timestamp]) => Date.now() - timestamp < DEDUPE_TTL);
		if (keep.some(([id]) => id === key)) return true;
		localStorage.setItem(DEDUPE_KEY, JSON.stringify([[key, Date.now()], ...keep.slice(0, 255)]));
	} catch {
		// Storage unavailable: the caller's in-memory log still deduplicates this page.
	}
	return false;
}

/** Show a desktop notice when allowed; the shell name, outcome and duration only. */
function desktopNotify(text: { title: string; body: string; tag: string }, onOpen: () => void) {
	if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
	try {
		const note = new Notification(text.title, { body: text.body, tag: text.tag });
		note.onclick = () => {
			window.focus();
			note.close();
			onOpen();
		};
	} catch {
		// Some browsers refuse construction outside a service worker; the in-page chip remains the notice.
	}
}

/** The composer is keyed by session. Suppress previous results on mount, opt-in and reload. */
export function useSessionNotices(
	jobs: ReturnType<typeof sessionRuns>,
	settings: NotifySettings,
	labels: NoticeLabels,
	open: (target: string) => void,
) {
	const armed =
		settings.enabled &&
		settings.desktop &&
		typeof Notification !== "undefined" &&
		Notification.permission === "granted";
	const watch = useMemo(() => (armed ? { since: Date.now(), seen: createSeenLog() } : undefined), [armed]);
	useEffect(() => (armed ? watchInBackground() : undefined), [armed]);
	useEffect(() => {
		if (!watch) return;
		for (const { shell, run, target } of jobs) {
			const key = noticeKey(run);
			if (
				!notifyWanted(run, settings) ||
				(run.finishedAt ?? 0) < watch.since ||
				!watch.seen.first(key) ||
				!document.hidden ||
				claimed(key)
			)
				continue;
			const outcome = runOutcome(run) === "failed" ? "failed" : "done";
			desktopNotify(
				noticeContent(
					{ name: shell, outcome, durationMs: runDuration(run) ?? 0, exitCode: run.exitCode, id: run.id },
					labels,
				),
				() => open(target),
			);
		}
	}, [jobs, watch, settings, labels, open]);
}
