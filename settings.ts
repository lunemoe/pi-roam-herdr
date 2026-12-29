// Per-person Herdr settings stored by Pi Roam. Pure declarations and validation; no React or server imports.
import { bool, int, obj, oneOf, str, unsafe } from "@earendil-works/pi-roam/v1";
import { storedHerdr } from "./compat.ts";
import { belongs, paneKey } from "./navigation.ts";
import type { HerdrPane } from "./types.ts";

/** Per-person Herdr display preferences, stored by Pi Roam. */
export type Appearance = "followPi" | "night" | "day";
export type ViewSettings = { readonly size: number; readonly wrap: boolean; readonly theme: Appearance };
export type Pinned = { readonly pane: string; readonly name: string };

export const defaults: ViewSettings = { size: 13, wrap: true, theme: "followPi" };

/** The person's Herdr appearance. Pi stores it, so it follows the account across tabs and devices. */
export const HerdrAppearance = storedHerdr.preference<ViewSettings>("appearance", {
	version: 1,
	schema: obj({ size: int({ min: 10, max: 22 }), wrap: bool(), theme: oneOf("followPi", "day", "night") }),
	default: defaults,
});

/** One pinned pane: stable terminal id (or pane id as a fallback) and the name it was pinned with. */
const PinnedEntry = obj({ pane: str({ min: 1, max: 128 }), name: str({ max: 256 }) });
/** Bounded per-session map, typed as its static shape: pi-schema's builder typings hide arr's bounds on map values. */
const PinsSchema = unsafe<Record<string, Pinned[]>>({
	type: "object",
	additionalProperties: { type: "array", items: PinnedEntry, maxItems: 128 },
});

/** Pinned panes by Pi session. Names are display snapshots; links use Herdr's stable terminal id. */
export const HerdrPins = storedHerdr.preference<Record<string, Pinned[]>>("pins", {
	version: 1,
	schema: PinsSchema,
	default: {},
});

export function readAppearance(value: unknown): ViewSettings {
	const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
	const size =
		typeof v.size === "number" && Number.isInteger(v.size) && v.size >= 10 && v.size <= 22 ? v.size : defaults.size;
	return { size, wrap: v.wrap !== false, theme: v.theme === "day" || v.theme === "night" ? v.theme : "followPi" };
}

export function readPins(value: unknown): Pinned[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap((entry) => {
		if (!entry || typeof entry !== "object") return [];
		const { pane, name } = entry as Record<string, unknown>;
		return typeof pane === "string" &&
			pane.length > 0 &&
			pane.length <= 128 &&
			typeof name === "string" &&
			name.length <= 256
			? [{ pane, name }]
			: [];
	});
}

export function shortcuts(
	panes: readonly HerdrPane[],
	active: HerdrPane,
	session: string,
	pins: readonly string[],
	recent: string[],
) {
	const all = new Map(panes.map((p) => [paneKey(p), p]));
	const ordered = [
		...pins,
		...recent.filter((id) => id !== paneKey(active)),
		...panes.filter((p) => belongs(p, session) || p.tab_id === active.tab_id).map(paneKey),
		...panes.filter((p) => p.agent_status === "blocked").map(paneKey),
	];
	return [...new Set(ordered)]
		.flatMap((id) => {
			const pane = all.get(id);
			return pane && pane !== active ? [pane] : [];
		})
		.slice(0, 5);
}

export function quoteText(name: string, id: string, text: string) {
	const fence = "`".repeat(Math.max(3, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length + 1)));
	return `\nHerdr · ${name.replace(/[\r\n]/g, " ")} (${id})\n${fence}text\n${text.trimEnd()}\n${fence}\n`;
}

/** Only surface activity from shells owned by the current Pi session. */
export const HerdrActivity = storedHerdr.preference<boolean>("activity", { version: 1, schema: bool(), default: true });

/** Long-task notices: switch, minimum duration in seconds, and optional desktop notices (explicit permission). */
export type NotifySettings = { readonly enabled: boolean; readonly seconds: number; readonly desktop: boolean };
export const notifyDefaults: NotifySettings = { enabled: true, seconds: 30, desktop: false };

/** Stored by Pi Roam; desktop notices stay off unless the person turns them on and the browser grants permission. */
export const HerdrNotify = storedHerdr.preference<NotifySettings>("notify", {
	version: 1,
	schema: obj({ enabled: bool(), seconds: int({ min: 5, max: 3600 }), desktop: bool() }),
	default: notifyDefaults,
});

export function readNotify(value: unknown): NotifySettings {
	const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
	const seconds =
		typeof v.seconds === "number" && Number.isInteger(v.seconds) && v.seconds >= 5 && v.seconds <= 3600
			? v.seconds
			: notifyDefaults.seconds;
	return { enabled: v.enabled !== false, seconds, desktop: v.desktop === true };
}
