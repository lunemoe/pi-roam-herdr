// The terminal's file references: compiler-style relative paths at a line, absolute paths, and no URLs.

import assert from "node:assert/strict";
import { it } from "node:test";
import { fileReferences } from "../output-path.ts";

it("finds relative compiler errors with their line and column", () => {
	assert.deepEqual(fileReferences("src/foo.ts:14:9 - error TS2322: Type 'string' is not assignable"), [
		{ path: "src/foo.ts", line: 14 },
	]);
	assert.deepEqual(fileReferences("src/foo.ts:14"), [{ path: "src/foo.ts", line: 14 }]);
	assert.deepEqual(fileReferences("./src/foo.ts:3:1: error"), [{ path: "./src/foo.ts", line: 3 }]);
	assert.deepEqual(fileReferences("../lib/bar.ts:7:2"), [{ path: "../lib/bar.ts", line: 7 }]);
	assert.deepEqual(fileReferences("src/a.ts(12,5): error"), [{ path: "src/a.ts", line: 12 }]);
});

it("finds absolute paths, with or without a line", () => {
	assert.deepEqual(fileReferences("at run (/work/app/src/a.ts:3:9)"), [{ path: "/work/app/src/a.ts", line: 3 }]);
	assert.deepEqual(fileReferences("See /work/app/src/a.ts for details."), [{ path: "/work/app/src/a.ts" }]);
	assert.deepEqual(fileReferences("C:\\work\\app\\src\\a.ts:10:2"), [{ path: "C:\\work\\app\\src\\a.ts", line: 10 }]);
	assert.deepEqual(fileReferences("C:\\work\\app\\src\\a.ts(10,2)"), [{ path: "C:\\work\\app\\src\\a.ts", line: 10 }]);
	assert.deepEqual(fileReferences("C:\\work\\app\\src\\a.ts"), [{ path: "C:\\work\\app\\src\\a.ts" }]);
});

it("keeps references in order and ignores prose, counts and zero lines", () => {
	const output = [
		"12:30 not a path",
		"src/a.ts:1:2 error",
		"src/b.ts:0:1 ignored",
		"test at src/c.ts:99:1",
		"plain words and numbers 42",
	].join("\n");
	assert.deepEqual(fileReferences(output), [
		{ path: "src/a.ts", line: 1 },
		{ path: "src/c.ts", line: 99 },
	]);
	assert.deepEqual(fileReferences("no files here"), []);
	assert.deepEqual(fileReferences(""), []);
});

it("never turns URLs into file references", () => {
	const output = [
		"https://example.com/src/a.ts:3:4",
		"http://localhost:3000/src/b.ts",
		"see https://host:8080/path/file.ts:1:2 and /work/real.ts:5:6",
		"file:///work/url.ts:8:2",
		"//cdn.example.com/lib/a.js:1:1",
	].join("\n");
	assert.deepEqual(fileReferences(output), [{ path: "/work/real.ts", line: 5 }]);
});

it("ignores home-relative paths and trailing sentence punctuation", () => {
	assert.deepEqual(fileReferences("~/notes/a.ts:3:1"), []);
	assert.deepEqual(fileReferences("Check /work/app/a.ts."), [{ path: "/work/app/a.ts" }]);
	assert.deepEqual(fileReferences('"/work/app/a.ts:12:4"'), [{ path: "/work/app/a.ts", line: 12 }]);
});

it("keeps Chinese filenames intact and offers duplicate diagnostics only once", () => {
	assert.deepEqual(fileReferences("src/导航.ts:8:2 src/导航.ts:8:2"), [{ path: "src/导航.ts", line: 8 }]);
});
