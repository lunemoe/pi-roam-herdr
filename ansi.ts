// Safe parsing of rendered terminal snapshots: SGR colors and attributes become plain React CSS spans.

import type { CSSProperties } from "react";

const DEFAULT_BACKGROUND = "#101419";
const DEFAULT_FOREGROUND = "#dce4ee";

// Readable ANSI colors on the dark terminal background; each has at least 4.5:1 contrast.
const ANSI_COLORS = [
	"#6e7f96", // black
	"#ff6b72", // red
	"#7ee787", // green
	"#f2cc60", // yellow
	"#79b8ff", // blue
	"#d2a8ff", // magenta
	"#56d4dd", // cyan
	"#dce4ee", // white
	"#93a4bb", // bright black
	"#ff8f95", // bright red
	"#a5f3a0", // bright green
	"#ffe08a", // bright yellow
	"#9ecbff", // bright blue
	"#e2b8ff", // bright magenta
	"#8be9f5", // bright cyan
	"#ffffff", // bright white
] as const;

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;

type StyleState = {
	fg: string | undefined;
	bg: string | undefined;
	bold: boolean;
	dim: boolean;
	italic: boolean;
	underline: boolean;
	reverse: boolean;
	strike: boolean;
};

export type Span = { text: string; style?: CSSProperties };

function initialState(): StyleState {
	return {
		fg: undefined,
		bg: undefined,
		bold: false,
		dim: false,
		italic: false,
		underline: false,
		reverse: false,
		strike: false,
	};
}

function resetState(state: StyleState): void {
	state.fg = undefined;
	state.bg = undefined;
	state.bold = false;
	state.dim = false;
	state.italic = false;
	state.underline = false;
	state.reverse = false;
	state.strike = false;
}

export function styleOf(state: StyleState): CSSProperties | undefined {
	const style: CSSProperties = {};
	let fg = state.fg;
	let bg = state.bg;
	if (state.reverse) {
		const swappedFg = bg ?? DEFAULT_BACKGROUND;
		const swappedBg = fg ?? DEFAULT_FOREGROUND;
		fg = swappedFg;
		bg = swappedBg;
	}
	if (fg !== undefined) style.color = fg;
	if (bg !== undefined) style.backgroundColor = bg;
	if (state.bold) style.fontWeight = "bold";
	if (state.dim) style.opacity = 0.7;
	if (state.italic) style.fontStyle = "italic";
	if (state.underline || state.strike) {
		style.textDecoration =
			state.underline && state.strike ? "underline line-through" : state.underline ? "underline" : "line-through";
	}
	return Object.keys(style).length === 0 ? undefined : style;
}

export function sameStyle(a: CSSProperties | undefined, b: CSSProperties | undefined): boolean {
	if (a === undefined || b === undefined) return a === b;
	return (
		a.color === b.color &&
		a.backgroundColor === b.backgroundColor &&
		a.fontWeight === b.fontWeight &&
		a.opacity === b.opacity &&
		a.fontStyle === b.fontStyle &&
		a.textDecoration === b.textDecoration
	);
}

function hexByte(value: number): string {
	return value.toString(16).padStart(2, "0");
}

function rgb(red: number, green: number, blue: number): string {
	return `#${hexByte(red)}${hexByte(green)}${hexByte(blue)}`;
}

export function indexedColor(index: number): string | undefined {
	if (!Number.isInteger(index) || index < 0 || index > 255) return undefined;
	if (index < 16) return ANSI_COLORS[index];
	if (index < 232) {
		const n = index - 16;
		return rgb(CUBE_LEVELS[Math.floor(n / 36)], CUBE_LEVELS[Math.floor((n % 36) / 6)], CUBE_LEVELS[n % 6]);
	}
	const level = 8 + (index - 232) * 10;
	return rgb(level, level, level);
}

function sgrNumber(value: string | undefined): number | undefined {
	if (value === undefined) return undefined;
	if (value === "") return 0;
	if (!/^\d+$/.test(value)) return undefined;
	const number = Number(value);
	return Number.isSafeInteger(number) ? number : undefined;
}

function parseRgb(parts: readonly (string | undefined)[]): string | undefined {
	if (parts.length !== 3) return undefined;
	const values: number[] = [];
	for (const part of parts) {
		const value = sgrNumber(part);
		if (value === undefined || value < 0 || value > 255) return undefined;
		values.push(value);
	}
	return rgb(values[0], values[1], values[2]);
}

function setColor(state: StyleState, foreground: boolean, color: string | undefined): void {
	if (color === undefined) return;
	if (foreground) state.fg = color;
	else state.bg = color;
}

function applySgr(raw: string, state: StyleState): void {
	const groups = raw.split(";");
	for (let i = 0; i < groups.length; i++) {
		const parts = groups[i].split(":");
		const code = sgrNumber(parts[0]);
		if (code === undefined) continue;

		if (code === 38 || code === 48) {
			const foreground = code === 38;
			if (parts.length > 1) {
				const mode = sgrNumber(parts[1]);
				if (mode === 5) {
					const index = sgrNumber(parts[2]);
					if (index !== undefined) setColor(state, foreground, indexedColor(index));
				} else if (mode === 2) {
					const color = parseRgb(parts.length >= 6 ? parts.slice(3, 6) : parts.slice(2, 5));
					if (color !== undefined) setColor(state, foreground, color);
				}
				continue;
			}
			const mode = sgrNumber(groups[i + 1]);
			if (mode === 5) {
				const index = sgrNumber(groups[i + 2]);
				if (index !== undefined) setColor(state, foreground, indexedColor(index));
				i += 2;
			} else if (mode === 2) {
				const color = parseRgb([groups[i + 2], groups[i + 3], groups[i + 4]]);
				if (color !== undefined) setColor(state, foreground, color);
				i += 4;
			}
			continue;
		}

		switch (code) {
			case 0:
				resetState(state);
				break;
			case 1:
				state.bold = true;
				break;
			case 2:
				state.dim = true;
				break;
			case 3:
				state.italic = true;
				break;
			case 4:
				state.underline = true;
				break;
			case 7:
				state.reverse = true;
				break;
			case 9:
				state.strike = true;
				break;
			case 22:
				state.bold = false;
				state.dim = false;
				break;
			case 23:
				state.italic = false;
				break;
			case 24:
				state.underline = false;
				break;
			case 27:
				state.reverse = false;
				break;
			case 29:
				state.strike = false;
				break;
			case 39:
				state.fg = undefined;
				break;
			case 49:
				state.bg = undefined;
				break;
			default:
				if (code >= 30 && code <= 37) state.fg = ANSI_COLORS[code - 30];
				else if (code >= 40 && code <= 47) state.bg = ANSI_COLORS[code - 40];
				else if (code >= 90 && code <= 97) state.fg = ANSI_COLORS[code - 90 + 8];
				else if (code >= 100 && code <= 107) state.bg = ANSI_COLORS[code - 100 + 8];
				break;
		}
	}
}

function readCsi(text: string, start: number): { readonly next: number; readonly params?: string } {
	let i = start;
	while (i < text.length) {
		const code = text.charCodeAt(i);
		if (code >= 0x40 && code <= 0x7e) {
			return { next: i + 1, params: code === 0x6d ? text.slice(start, i) : undefined };
		}
		if (code >= 0x20 && code <= 0x3f) {
			i++;
			continue;
		}
		return { next: i };
	}
	return { next: text.length };
}

function readEscape(text: string, start: number): number {
	let i = start;
	while (i < text.length) {
		const code = text.charCodeAt(i);
		if (code >= 0x20 && code <= 0x2f) {
			i++;
			continue;
		}
		if (code >= 0x30 && code <= 0x7e) return i + 1;
		return i;
	}
	return text.length;
}

function skipControlString(text: string, start: number): number {
	let i = start;
	while (i < text.length) {
		const code = text.charCodeAt(i);
		if (code === 0x0a || code === 0x0d) return i;
		if (code === 0x07 || code === 0x9c) return i + 1;
		if (code === 0x1b && text.charCodeAt(i + 1) === 0x5c) return i + 2;
		i++;
	}
	return text.length;
}

export function parseAnsi(text: string): {
	plain: string;
	lines: { text: string; style?: CSSProperties }[][];
} {
	const lines: Span[][] = [];
	let row: Span[] = [];
	const state = initialState();
	let run = "";

	const flush = () => {
		if (run === "") return;
		const style = styleOf(state);
		const last = row.at(-1);
		if (last !== undefined && sameStyle(last.style, style)) {
			last.text += run;
		} else {
			row.push(style === undefined ? { text: run } : { text: run, style });
		}
		run = "";
	};

	for (let i = 0; i < text.length; ) {
		const code = text.charCodeAt(i);
		if (code === 0x1b) {
			const next = text.charCodeAt(i + 1);
			if (next === 0x5b) {
				const csi = readCsi(text, i + 2);
				if (csi.params !== undefined) {
					flush();
					applySgr(csi.params, state);
				}
				i = csi.next;
				continue;
			}
			if (next === 0x5d || next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
				i = skipControlString(text, i + 2);
				continue;
			}
			i = readEscape(text, i + 1);
			continue;
		}
		if (code === 0x9b) {
			const csi = readCsi(text, i + 1);
			if (csi.params !== undefined) {
				flush();
				applySgr(csi.params, state);
			}
			i = csi.next;
			continue;
		}
		if (code === 0x9d || code === 0x90 || code === 0x98 || code === 0x9e || code === 0x9f) {
			i = skipControlString(text, i + 1);
			continue;
		}
		if (code === 0x0a) {
			flush();
			lines.push(row);
			row = [];
			i++;
			continue;
		}
		if (code === 0x09) {
			run += "\t";
			i++;
			continue;
		}
		if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
			i++;
			continue;
		}
		run += text[i];
		i++;
	}

	flush();
	lines.push(row);
	const plain = lines.map((line) => line.map((span) => span.text).join("")).join("\n");
	return { plain, lines };
}
