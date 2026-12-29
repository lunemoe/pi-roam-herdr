import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
// The person's Herdr settings row in Pi's Preferences. One preference has one control: a list of native rows.
import { ErrorLine, PickRow, RowList, SwitchRow, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type PreferenceControlProps, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useState } from "react";
import { messages } from "./messages.ts";
import { type Appearance, HerdrActivity, HerdrAppearance } from "./settings.ts";

const THEMES: readonly Appearance[] = ["followPi", "day", "night"];
const LABELS = { followPi: "settingsFollowPi", day: "settingsDay", night: "settingsNight" } as const;
const SIZES = Array.from({ length: 13 }, (_, i) => 10 + i);
const SIZE_OPTIONS = SIZES.map((size) => ({ value: String(size), label: `${size} px` }));

/** Native Pi rows: theme, font size, wrapping. All are persisted by the same appearance preference. */
export function AppearancePicker({ label, description }: PreferenceControlProps) {
	const { t } = useMessages(messages);
	const [activity, setActivity] = usePreference(HerdrActivity);
	const [view, setView] = usePreference(HerdrAppearance);
	const [failed, setFailed] = useState<string>();
	const save = (next: typeof view) => {
		setFailed(undefined);
		setView(next, BACKGROUND_CONTEXT).catch((error: unknown) =>
			setFailed(error instanceof Error ? error.message : String(error)),
		);
	};
	return (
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
				label={t("activity")}
				description={t("activityHint")}
				checked={activity}
				onChange={(value) => {
					setFailed(undefined);
					void setActivity(value, BACKGROUND_CONTEXT).catch((err) => setFailed(String(err)));
				}}
			/>
			{failed === undefined ? null : <ErrorLine text={failed} />}
		</RowList>
	);
}
