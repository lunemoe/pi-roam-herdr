import type { Terminal } from "@xterm/xterm";
import { indexedColor, type Span, sameStyle, styleOf } from "./ansi.ts";

function color(rgb: boolean, palette: boolean, value: number) {
	return rgb ? `#${value.toString(16).padStart(6, "0")}` : palette ? indexedColor(value) : undefined;
}

/** The VT handles cursor addressing, erase commands and incremental frames. Only text and colors leave the buffer. */
export function screenOf(vt: Terminal, cursor: boolean) {
	const buffer = vt.buffer.active;
	const lines: Span[][] = [];
	const text: string[] = [];
	const cell = buffer.getNullCell();
	for (let row = 0; row < vt.rows; row++) {
		const line = buffer.getLine(buffer.viewportY + row);
		if (!line) break;
		const spans: Span[] = [];
		let previous: Span | undefined;
		const point = cursor && buffer.cursorY === row ? Math.min(vt.cols - 1, buffer.cursorX) : -1;
		// Herdr paints a rectangular surface. Don't wrap unused padding onto new lines on a narrow phone.
		const plain = line.translateToString(true);
		text.push(plain);
		let end = vt.cols;
		while (
			end > point + 1 &&
			line.getCell(end - 1, cell) &&
			cell.isBgDefault() &&
			!cell.isInverse() &&
			(!cell.getChars() || cell.getChars() === " ") &&
			cell.getWidth() !== 0
		)
			end--;
		for (let col = 0; col < end; col++) {
			if (!line.getCell(col, cell) || !cell.getWidth()) continue;
			const char = cell.isInvisible() ? " " : cell.getChars() || " ";
			const style =
				col === point
					? { color: "#101419", backgroundColor: "#73ddc0" }
					: styleOf({
							fg: color(cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor()),
							bg: color(cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor()),
							italic: !!cell.isItalic(),
							bold: !!cell.isBold(),
							dim: !!cell.isDim(),
							reverse: !!cell.isInverse(),
							strike: !!cell.isStrikethrough(),
							underline: !!cell.isUnderline(),
						});
			if (previous && sameStyle(previous.style, style)) previous.text += char;
			else {
				previous = { text: char, style };
				spans.push(previous);
			}
		}
		lines.push(spans);
	}
	while (lines.length > 1 && !lines.at(-1)?.length) {
		lines.pop();
		text.pop();
	}
	return { lines, plain: text.join("\n") };
}

/** Reject a missing delta. The application needs a fresh full frame before it can paint again. */
export function decodeFrame(data: string, last: number | undefined) {
	const frame = JSON.parse(data);
	if (
		frame.type !== "terminal.frame" ||
		frame.encoding !== "ansi" ||
		!Number.isSafeInteger(frame.seq) ||
		!Number.isInteger(frame.width) ||
		frame.width < 1 ||
		frame.width > 400 ||
		!Number.isInteger(frame.height) ||
		frame.height < 1 ||
		frame.height > 160 ||
		typeof frame.full !== "boolean" ||
		(!frame.full && (last === undefined || frame.seq !== last + 1)) ||
		typeof frame.bytes !== "string" ||
		frame.bytes.length > 8 * 1024 * 1024
	)
		throw new Error("Invalid Herdr frame");
	const bytes = Uint8Array.from(atob(frame.bytes), (c) => c.charCodeAt(0));
	return { seq: frame.seq as number, cols: frame.width as number, rows: frame.height as number, bytes };
}
