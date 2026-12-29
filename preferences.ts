// Hooks that connect the Herdr pane to Pi Roam's per-person preferences. The values live in Pi, not sessionStorage.
import { useAction } from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useEffect, useRef, useState } from "react";
import { HerdrAppearance, HerdrPins, type Pinned, readAppearance, readPins, type ViewSettings } from "./settings.ts";

export { type Appearance, defaults, quoteText, shortcuts, type ViewSettings } from "./settings.ts";

/** The person's view settings: optimistic local paint, saved through Pi's preference store. */
export function useAppearance() {
	const [stored, setStored] = usePreference(HerdrAppearance);
	const action = useAction();
	const [view, setView] = useState<ViewSettings>(() => readAppearance(stored));
	const last = useRef(stored);
	useEffect(() => {
		if (JSON.stringify(last.current) === JSON.stringify(stored)) return;
		last.current = stored;
		setView(readAppearance(stored));
	}, [stored]);
	const update = (patch: Partial<ViewSettings>) => {
		const next = { ...view, ...patch };
		setView(next);
		void action
			.overlap(async (ctx) => {
				await setStored(next, ctx);
			})
			.then((result) => {
				if (result.kind === "failed") setView(readAppearance(stored));
			});
	};
	return [view, update] as const;
}

/** Pinned panes for `session`, stored in the person's Pi preferences and keyed by stable terminal id. */
export function useFavorites(session: string, active?: string) {
	const [stored, setStored] = usePreference(HerdrPins);
	const action = useAction();
	const [local, setLocal] = useState<Record<string, Pinned[]>>(stored ?? {});
	const last = useRef(stored);
	useEffect(() => {
		if (JSON.stringify(last.current) === JSON.stringify(stored)) return;
		last.current = stored;
		setLocal(stored ?? {});
	}, [stored]);
	const [recent, setRecent] = useState<string[]>([]);
	useEffect(() => {
		if (active) setRecent((prev) => [active, ...prev.filter((id) => id !== active)].slice(0, 12));
	}, [active]);
	const pins = readPins(local[session]);
	const toggle = (id: string, name?: string) => {
		const current = readPins(local[session]);
		const next = current.some((p) => p.pane === id)
			? current.filter((p) => p.pane !== id)
			: [...current, { pane: id, name: name ?? id }].slice(0, 128);
		const all = { ...local, [session]: next };
		setLocal(all);
		void action
			.overlap(async (ctx) => {
				await setStored(all, ctx);
			})
			.then((result) => {
				if (result.kind === "failed") setLocal(stored ?? {});
			});
	};
	return { pins, recent, toggle } as const;
}
