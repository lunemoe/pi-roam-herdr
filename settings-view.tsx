// The Herdr settings row in Pi's Preferences: appearance, command activity and long-task notices.

import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { ErrorLine, PickRow, RowList, SwitchRow, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type PreferenceControlProps, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useEffect, useState } from "react";
import { messages } from "./messages.ts";
import { notifyMessages } from "./notify-messages.ts";
import { AUTOSTART_PATH } from "./paths.ts";
import { RemoteMachines } from "./remote-view.tsx";
import {
	type Appearance,
	HerdrActivity,
	HerdrAppearance,
	HerdrNotify,
	type NotifySettings,
	readNotify,
} from "./settings.ts";
import { postJson, readJson } from "./use-poll.ts";

const THEMES: readonly Appearance[] = ["followPi", "day", "night"];
const LABELS = { followPi: "settingsFollowPi", day: "settingsDay", night: "settingsNight" } as const;
const SIZES = Array.from({ length: 13 }, (_, i) => 10 + i);
const SIZE_OPTIONS = SIZES.map((size) => ({ value: String(size), label: `${size} px` }));
const DELAYS = [10, 15, 30, 60, 120, 300, 600, 1800, 3600];
const DELAY_OPTIONS = DELAYS.map((seconds) => ({
	value: String(seconds),
	label: seconds < 60 ? `${seconds} s` : seconds < 3600 ? `${seconds / 60} min` : `${seconds / 3600} h`,
}));

type DesktopState = "unsupported" | "default" | "granted" | "denied" | "blocked";

function desktopState(): DesktopState {
	if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
	if (!window.isSecureContext) return "blocked";
	const permission = window.Notification.permission;
	return permission === "granted" || permission === "denied" ? permission : "default";
}

/** Native Pi rows: theme, size, wrapping, activity chips and long-task notices. */
export function AppearancePicker({ label, description }: PreferenceControlProps) {
	const { t } = useMessages(messages);
	const { t: n } = useMessages(notifyMessages);
	const [activity, setActivity] = usePreference(HerdrActivity);
	const [view, setView] = usePreference(HerdrAppearance);
	const [storedNotify, setStoredNotify] = usePreference(HerdrNotify);
	const notify: NotifySettings = readNotify(storedNotify);
	const [failed, setFailed] = useState<string>();
	const [desktop, setDesktop] = useState<DesktopState>(() => desktopState());
	const [autoStart, setAutoStart] = useState(true);
	const [autoReady, setAutoReady] = useState(false);
	useEffect(() => {
		const controller = new AbortController();
		void readJson(AUTOSTART_PATH, controller.signal)
			.then((body) => {
				if (controller.signal.aborted) return;
				if (typeof body.enabled === "boolean") setAutoStart(body.enabled);
				if (!controller.signal.aborted) setAutoReady(true);
			})
			.catch(() => {
				if (!controller.signal.aborted) setAutoReady(true);
			});
		return () => controller.abort();
	}, []);
	const saveAutoStart = (enabled: boolean) => {
		setFailed(undefined);
		setAutoStart(enabled);
		void postJson(AUTOSTART_PATH, { enabled })
			.then((body) => {
				if (body.ok !== true) throw new Error(typeof body.error === "string" ? body.error : "Could not save");
			})
			.catch((error: unknown) => {
				setAutoStart(!enabled);
				setFailed(error instanceof Error ? error.message : String(error));
			});
	};
	const save = (next: typeof view) => {
		setFailed(undefined);
		setView(next, BACKGROUND_CONTEXT).catch((error: unknown) =>
			setFailed(error instanceof Error ? error.message : String(error)),
		);
	};
	const saveNotify = (next: NotifySettings) => {
		setFailed(undefined);
		void setStoredNotify(next, BACKGROUND_CONTEXT).catch((error: unknown) =>
			setFailed(error instanceof Error ? error.message : String(error)),
		);
	};
	// Turning desktop notices on requires a permission the person grants right then; nothing is asked on load.
	const toggleDesktop = (on: boolean) => {
		setFailed(undefined);
		if (!on) {
			saveNotify({ ...notify, desktop: false });
			return;
		}
		const state = desktopState();
		setDesktop(state);
		if (state !== "default") {
			saveNotify({ ...notify, desktop: state === "granted" });
			return;
		}
		void window.Notification.requestPermission()
			.catch(() => "denied" as const)
			.then((permission) => {
				const next: DesktopState =
					permission === "granted" ? "granted" : permission === "denied" ? "denied" : "default";
				setDesktop(next);
				saveNotify({ ...notify, desktop: next === "granted" });
			});
	};
	const desktopNote =
		desktop === "unsupported"
			? n("notifyDesktopUnsupported")
			: desktop === "denied"
				? n("notifyDesktopDenied")
				: desktop === "blocked"
					? n("notifyDesktopBlocked")
					: undefined;
	return (
		<>
			<RowList>
				<PickRow
					data={{ "data-preference-choice": HerdrAppearance.name }}
					label={label}
					description={description}
					value={view.theme}
					options={THEMES.map((value) => ({ value, label: t(LABELS[value]) }))}
					onPick={(theme) => void save({ ...view, theme: theme as Appearance })}
				/>
				<PickRow
					data={{ "data-preference-choice": "pi-roam-herdr.size" }}
					label={t("settingsSize")}
					description={t("settingsSizeHint")}
					value={String(view.size)}
					options={SIZE_OPTIONS}
					onPick={(size) => void save({ ...view, size: Number(size) })}
				/>
				<SwitchRow
					label={t("settingsWrap")}
					description={t("settingsWrapHint")}
					checked={view.wrap}
					onChange={(wrap) => void save({ ...view, wrap })}
					data={{ "data-herdr-preference": "wrap" }}
				/>
				<SwitchRow
					label={t("settingsAutoStart")}
					description={t("settingsAutoStartHint")}
					checked={autoStart}
					disabled={!autoReady}
					onChange={saveAutoStart}
					data={{ "data-herdr-setting": "autostart" }}
				/>
				<SwitchRow
					label={t("activity")}
					description={t("activityHint")}
					checked={activity}
					onChange={(value) => {
						setFailed(undefined);
						void setActivity(value, BACKGROUND_CONTEXT).catch((err) => setFailed(String(err)));
					}}
				/>
				<SwitchRow
					label={n("notify")}
					description={n("notifyHint")}
					checked={notify.enabled}
					onChange={(enabled) => saveNotify({ ...notify, enabled })}
					data={{ "data-herdr-preference": "notify" }}
				/>
				<PickRow
					label={n("notifyAfter")}
					description={n("notifyAfterHint")}
					value={String(notify.seconds)}
					options={DELAY_OPTIONS}
					onPick={notify.enabled ? (seconds) => saveNotify({ ...notify, seconds: Number(seconds) }) : undefined}
					data={{ "data-preference-choice": "pi-roam-herdr.notify.seconds" }}
				/>
				<SwitchRow
					label={n("notifyDesktop")}
					description={n("notifyDesktopHint")}
					checked={notify.desktop && desktop === "granted"}
					disabled={!notify.enabled || desktop === "unsupported" || desktop === "denied" || desktop === "blocked"}
					onChange={toggleDesktop}
					data={{ "data-herdr-preference": "notify-desktop" }}
				/>
				{desktopNote ? <output>{desktopNote}</output> : null}
				{failed === undefined ? null : <ErrorLine text={failed} />}
			</RowList>
			<RemoteMachines />
		</>
	);
}
