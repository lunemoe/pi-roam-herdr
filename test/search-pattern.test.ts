import assert from "node:assert/strict";
import { it } from "node:test";
import { searchPattern } from "../search-pattern.ts";

it("searches lines case-insensitively and does not carry state between records", () => {
	const pattern = searchPattern(String.raw`^error.*行\d+$`);
	assert.ok(pattern.test("ok\nERROR 文件行45\nmore"));
	assert.ok(pattern.test("Error: 行5"));
	assert.ok(!pattern.test("error: 行"));
});

it("rejects malformed, oversized and unsupported expressions and tolerates repeated input", () => {
	for (const value of ["(", "a".repeat(257), String.raw`(a)\1`]) assert.throws(() => searchPattern(value));
	assert.equal(searchPattern("(a+)+$").test(`${"a".repeat(64000)}!`), false);
});
