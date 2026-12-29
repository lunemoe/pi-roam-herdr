import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { it } from "node:test";
import { decodeFrame, screenOf } from "../live-screen.ts";

const { Terminal } = createRequire(import.meta.url)("@xterm/xterm") as typeof import("@xterm/xterm");
function frame(seq: number, full: boolean, text: string) {
	return JSON.stringify({
		seq,
		full,
		width: 80,
		height: 24,
		type: "terminal.frame",
		encoding: "ansi",
		bytes: Buffer.from(text).toString("base64"),
	});
}
it("refuses a partial first frame and missing deltas until a fresh screen arrives", () => {
	assert.throws(() => decodeFrame(frame(1, false, "bad"), undefined));
	assert.throws(() => decodeFrame(frame(10, false, "gap"), 7));
	assert.equal(decodeFrame(frame(11, true, "ok"), 7).seq, 11);
});
it("applies cursor movement, colors and erase sequences without rendering control codes", async () => {
	const vt = new Terminal({ cols: 80, rows: 24, scrollback: 0, allowProposedApi: true });
	const write = (bytes: Uint8Array) => new Promise<void>((done) => vt.write(bytes, done));
	try {
		await write(decodeFrame(frame(1, true, "\x1b[2J\x1b[1;1H\x1b[32m你好\x1b[0m\r\nLoading..."), undefined).bytes);
		assert.equal(screenOf(vt, false).plain, "你好\nLoading...");
		await write(decodeFrame(frame(2, false, "\x1b[2;1H\x1b[KOK"), 1).bytes);
		const screen = screenOf(vt, true);
		assert.equal(screen.plain, "你好\nOK");
		assert.equal(screen.lines[0][0].style?.color, "#7ee787");
		assert.equal(screen.lines[1].at(-1)?.style?.backgroundColor, "#73ddc0");
	} finally {
		vt.dispose();
	}
});
