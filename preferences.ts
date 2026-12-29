import { useEffect, useState } from "react";
import type { HerdrPane } from "./herdr-cli.ts";
import { belongs, paneKey } from "./navigation.ts";
export type Appearance = "followPi" | "night" | "day";
export const defaults = { size: 13, wrap: true, theme: "followPi" as Appearance, hide: false };
function read(key: string) {
	try {
		return JSON.parse(sessionStorage.getItem(key) ?? "null") ?? {};
	} catch {
		return {};
	}
}
function save(key: string, value: unknown) {
	try {
		sessionStorage.setItem(key, JSON.stringify(value));
	} catch {
		/* Private browsing may disable storage. */
	}
}
export function useAppearance() {
	const key = "zero.herdr.view";
	const [view, set] = useState(() => {
		const value = read(key);
		return {
			...defaults,
			size: Number.isInteger(value.size) && value.size >= 10 && value.size <= 22 ? Number(value.size) : 13,
			wrap: value.wrap !== false,
			hide: value.hide === true,
			theme: (value.theme === "day" || value.theme === "night" ? value.theme : "followPi") as Appearance,
		};
	});
	useEffect(() => save(key, view), [view]);
	return [view, (patch: Partial<typeof defaults>) => set((old) => ({ ...old, ...patch }))] as const;
}
export function useFavorites(session: string, active?: string) {
	const key = `zero.herdr.pins.${session}`;
	const [pins, set] = useState<string[]>(() => {
		const items = read(key);
		return Array.isArray(items) ? items.filter((x) => typeof x === "string") : [];
	});
	const [recent, setRecent] = useState<string[]>([]);
	useEffect(() => save(key, pins), [key, pins]);
	useEffect(() => {
		if (active) setRecent((prev) => [active, ...prev.filter((id) => id !== active)].slice(0, 12));
	}, [active]);
	return {
		pins,
		recent,
		toggle: (id: string) => set((items) => (items.includes(id) ? items.filter((x) => x !== id) : [id, ...items])),
	};
}
export function shortcuts(
	panes: readonly HerdrPane[],
	active: HerdrPane,
	session: string,
	pins: string[],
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
