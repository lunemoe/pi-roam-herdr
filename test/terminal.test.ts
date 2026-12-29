import assert from "node:assert/strict";
import { it } from "node:test";
import { contextAround, findLines } from "../terminal-find.ts";
import { combineKey, combineText } from "../terminal-keys.ts";
import {
	fallbackSize,
	liveSize,
	MAX_COLS,
	MAX_ROWS,
	MIN_COLS,
	MIN_ROWS,
	observerSize,
	sameSize,
} from "../terminal-size.ts";

it("fits an observer grid to the measured box and clamps to the route's bounds", () => {
	assert.deepEqual(observerSize(800, 480, 8, 16), { cols: 100, rows: 30 });
	// Very wide screens keep filling columns up to the observer limit and expand rows up to their limit.
	assert.deepEqual(observerSize(8000, 5000, 8, 16), { cols: MAX_COLS, rows: MAX_ROWS });
	assert.deepEqual(observerSize(20, 10, 8, 16), { cols: MIN_COLS, rows: MIN_ROWS });
	assert.equal(observerSize(0, 480, 8, 16), undefined);
	assert.equal(observerSize(800, 480, 0, 16), undefined);
	assert.equal(observerSize(Number.NaN, 480, 8, 16), undefined);
});

it("starts from the snapshot row hint or the fallback grid and compares sizes by value", () => {
	assert.deepEqual(fallbackSize(48), { cols: 240, rows: 48 });
	assert.deepEqual(fallbackSize(999), { cols: 240, rows: MAX_ROWS });
	assert.deepEqual(fallbackSize(undefined), { cols: 240, rows: 48 });
	assert.equal(sameSize({ cols: 80, rows: 24 }, { cols: 80, rows: 24 }), true);
	assert.equal(sameSize({ cols: 80, rows: 24 }, { cols: 81, rows: 24 }), false);
	assert.equal(sameSize(undefined, { cols: 80, rows: 24 }), false);
});

it("finds plain and regular expression matches over terminal lines and reports bad patterns", () => {
	const lines = ["Loading...", "npm test", "ERROR line 1", "error line 2", "ok"];
	assert.deepEqual(findLines(lines, "error", false), { hits: [2, 3] });
	assert.deepEqual(findLines(lines, "line \\d+", false), { hits: [] });
	const regex = findLines(lines, String.raw`^error.*line\s+\d+$`, true);
	assert.deepEqual(regex, { hits: [2, 3] });
	const invalid = findLines(lines, "(unclosed", true);
	assert.deepEqual(invalid.hits, []);
	assert.ok(invalid.error);
	assert.deepEqual(findLines(lines, "", true), { hits: [] });
});

it("returns the lines around the current match, clamped to the log", () => {
	const lines = ["a", "b", "c", "d", "e", "f"];
	assert.deepEqual(contextAround(lines, 2, 1), [
		{ line: 1, text: "b", match: false },
		{ line: 2, text: "c", match: true },
		{ line: 3, text: "d", match: false },
	]);
	assert.deepEqual(
		contextAround(lines, 0, 2).map((row) => row.line),
		[0, 1, 2],
	);
	assert.deepEqual(
		contextAround(lines, 5, 2).map((row) => row.line),
		[3, 4, 5],
	);
	assert.deepEqual(contextAround(lines, undefined, 2), []);
	assert.deepEqual(contextAround(lines, 99, 2), []);
	assert.deepEqual(contextAround([], 0, 2), []);
});

it("combines an armed modifier with one key or letter only", () => {
	assert.equal(combineKey("ctrl", "c"), "ctrl+c");
	assert.equal(combineKey("alt", "x"), "alt+x");
	assert.equal(combineKey("ctrl", "enter"), "ctrl+enter");
	assert.equal(combineKey("ctrl", "1"), undefined);
	assert.equal(combineKey("ctrl", "ctrl+c"), undefined);
	assert.equal(combineText("ctrl", "C"), "ctrl+c");
	assert.equal(combineText("alt", "b"), "alt+b");
	assert.equal(combineText("ctrl", "ab"), undefined);
	assert.equal(combineText("ctrl", "1"), undefined);
});

it("keeps the real prompt in frame even when the sidebar fits fewer rows", () => {
	const actual = { width: 120, height: 40 };
	assert.deepEqual(liveSize({ cols: 44, rows: 12 }, actual, 40), { cols: 120, rows: 40 });
	assert.deepEqual(liveSize({ cols: 174, rows: 55 }, actual, 40), { cols: 174, rows: 55 });
	assert.deepEqual(liveSize({ cols: 44, rows: 12 }, undefined, 40), { cols: 240, rows: 40 });
});
