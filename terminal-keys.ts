// Pure key-combination helpers for one-shot mobile modifier keys (sticky Ctrl or Alt on touch keyboards).

/** A modifier armed by tap for the next key only. */
export type StickyModifier = "ctrl" | "alt";

/** Named keys that can sensibly be combined with Ctrl or Alt in a terminal. */
const NAMED: ReadonlySet<string> = new Set([
	"enter",
	"tab",
	"backspace",
	"esc",
	"up",
	"down",
	"left",
	"right",
	"space",
]);

/** The Herdr key name `name` becomes with `mod` armed, or `undefined` when the combination is not offered. */
export function combineKey(mod: StickyModifier, name: string): string | undefined {
	if (!name || name.includes("+")) return undefined;
	if (/^[a-z]$/.test(name)) return `${mod}+${name}`;
	if (NAMED.has(name)) return `${mod}+${name}`;
	return undefined;
}

/** The Herdr key name typed text becomes with `mod` armed: one letter only. */
export function combineText(mod: StickyModifier, text: string): string | undefined {
	if (!/^[a-zA-Z]$/.test(text)) return undefined;
	return `${mod}+${text.toLowerCase()}`;
}
