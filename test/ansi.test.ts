// Safe ANSI snapshot parsing: colors, attributes, whitespace rows and ignored terminal control sequences.

import assert from "node:assert/strict";
import { it } from "node:test";
import { parseAnsi } from "../ansi.ts";

const rowText = (row: readonly { text: string }[]) => row.map((span) => span.text).join("");

it("keeps plain text and whitespace, including empty and trailing rows", () => {
	const result = parseAnsi("  hi\tthere  \n\nend\n");
	assert.equal(result.plain, "  hi\tthere  \n\nend\n");
	assert.deepEqual(result.lines.map(rowText), ["  hi\tthere  ", "", "end", ""]);
	assert.deepEqual(result.lines[0], [{ text: "  hi\tthere  " }]);
	assert.deepEqual(parseAnsi(""), { plain: "", lines: [[]] });
	assert.deepEqual(parseAnsi("\n\n").lines, [[], [], []]);
	assert.deepEqual(parseAnsi("a\r\nb\r\n").lines.map(rowText), ["a", "b", ""]);
});

it("maps standard and bright 16 colors, defaults and resets", () => {
	const result = parseAnsi("\x1b[31mred\x1b[42mgreen\x1b[0mplain\x1b[94;103mbright\x1b[39;49mreset");
	assert.equal(result.plain, "redgreenplainbrightreset");
	assert.equal(result.lines[0][0].style?.color, "#ff6b72");
	assert.equal(result.lines[0][1].style?.color, "#ff6b72");
	assert.equal(result.lines[0][1].style?.backgroundColor, "#7ee787");
	assert.deepEqual(result.lines[0][2], { text: "plain" });
	assert.equal(result.lines[0][3].style?.color, "#9ecbff");
	assert.equal(result.lines[0][3].style?.backgroundColor, "#ffe08a");
	assert.deepEqual(result.lines[0][4], { text: "reset" });
});

it("supports indexed and RGB colors in semicolon and colon forms", () => {
	const result = parseAnsi(
		"\x1b[38;5;196mred\x1b[38;5;21mblue\x1b[38;5;46mgreen\x1b[48;5;232mgray" +
			"\x1b[38;2;12;34;56mrgb\x1b[48:2::1:2:3mbg\x1b[38:5:231mwhite",
	);
	assert.equal(result.plain, "redbluegreengrayrgbbgwhite");
	assert.equal(result.lines[0][0].style?.color, "#ff0000");
	assert.equal(result.lines[0][1].style?.color, "#0000ff");
	assert.equal(result.lines[0][2].style?.color, "#00ff00");
	assert.equal(result.lines[0][3].style?.backgroundColor, "#080808");
	assert.equal(result.lines[0][4].style?.color, "#0c2238");
	assert.equal(result.lines[0][5].style?.backgroundColor, "#010203");
	assert.equal(result.lines[0][6].style?.color, "#ffffff");

	const invalid = parseAnsi("\x1b[38;5;999mbad\x1b[38;2;300;0;0mbad2");
	assert.deepEqual(invalid.lines[0], [{ text: "badbad2" }]);
});

it("renders bold, dim, italic, underline, reverse and strikethrough with resets", () => {
	const result = parseAnsi(
		"\x1b[1mbold\x1b[2mdim\x1b[3mital\x1b[4munder\x1b[9mboth\x1b[7mrev" +
			"\x1b[22m\x1b[23m\x1b[24m\x1b[27m\x1b[29mplain",
	);
	assert.equal(result.plain, "bolddimitalunderbothrevplain");
	const [bold, dim, italic, under, both, rev, plain] = result.lines[0];
	assert.deepEqual(bold.style, { fontWeight: "bold" });
	assert.deepEqual(dim.style, { fontWeight: "bold", opacity: 0.7 });
	assert.equal(italic.style?.fontStyle, "italic");
	assert.equal(under.style?.textDecoration, "underline");
	assert.equal(both.style?.textDecoration, "underline line-through");
	assert.deepEqual(rev.style, {
		color: "#101419",
		backgroundColor: "#dce4ee",
		fontWeight: "bold",
		opacity: 0.7,
		fontStyle: "italic",
		textDecoration: "underline line-through",
	});
	assert.deepEqual(plain, { text: "plain" });

	const swapped = parseAnsi("\x1b[31;44;7mswap\x1b[27mnormal");
	assert.equal(swapped.lines[0][0].style?.color, "#79b8ff");
	assert.equal(swapped.lines[0][0].style?.backgroundColor, "#ff6b72");
	assert.equal(swapped.lines[0][1].style?.color, "#ff6b72");
	assert.equal(swapped.lines[0][1].style?.backgroundColor, "#79b8ff");
});

it("merges adjacent spans with identical styles", () => {
	const result = parseAnsi("a\x1b[31mb\x1b[31mc\x1b]8;;https://example.test\x1b\\d\x1b]8;;\x1b\\e\x1b[0mf");
	assert.equal(result.plain, "abcdef");
	assert.deepEqual(result.lines[0], [{ text: "a" }, { text: "bcde", style: { color: "#ff6b72" } }, { text: "f" }]);
});

it("ignores OSC, links, CSI controls and other control codes", () => {
	const result = parseAnsi(
		"\x1b]0;title\x07\x1b]8;;https://example.test\x1b\\link\x1b]8;;\x1b\\" +
			"\x1b[2J\x1b[?25l\x1b(B\x1b7\x07\x00\x08\x7f\x9b2K\x1bPignored\x1b\\",
	);
	assert.equal(result.plain, "link");
	assert.deepEqual(result.lines, [[{ text: "link" }]]);

	const malformed = parseAnsi("\x1b[31mred\x1b[31\nnext\r\nlast\x1b");
	assert.equal(malformed.plain, "red\nnext\nlast");
	assert.deepEqual(malformed.lines.map(rowText), ["red", "next", "last"]);
	for (const span of malformed.lines.flat()) assert.equal(span.style?.color, "#ff6b72");
	assert.equal(parseAnsi("a\x1b]0;unterminated\nb").plain, "a\nb");
});

it("keeps active styles across rows", () => {
	const result = parseAnsi("\x1b[1;34mone\ntwo\x1b[0m\nthree");
	assert.equal(result.plain, "one\ntwo\nthree");
	assert.deepEqual(result.lines, [
		[{ text: "one", style: { color: "#79b8ff", fontWeight: "bold" } }],
		[{ text: "two", style: { color: "#79b8ff", fontWeight: "bold" } }],
		[{ text: "three" }],
	]);
});

it("returns literal text only and never interprets markup", () => {
	const result = parseAnsi('<img src=x onerror="alert(1)"> & \x1b[31m<span>red</span>\x1b[0m');
	assert.equal(result.plain, '<img src=x onerror="alert(1)"> & <span>red</span>');
	assert.deepEqual(
		result.lines[0].map((span) => span.text),
		['<img src=x onerror="alert(1)"> & ', "<span>red</span>"],
	);
	assert.equal(result.lines[0][1].style?.color, "#ff6b72");
});
