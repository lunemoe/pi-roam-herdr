import assert from "node:assert/strict";
import { it } from "node:test";
import { typedChange } from "../typed-change.ts";

it("reports appended and deleted characters as a typed change", () => {
	assert.deepEqual(typedChange("", "a"), { deleted: 0, inserted: "a" });
	assert.deepEqual(typedChange("a", "ab"), { deleted: 0, inserted: "b" });
	assert.deepEqual(typedChange("ab", "a"), { deleted: 1, inserted: "" });
	assert.deepEqual(typedChange("abc", ""), { deleted: 3, inserted: "" });
	assert.deepEqual(typedChange("same", "same"), { deleted: 0, inserted: "" });
});

it("retypes from the first difference, so Gboard corrections send deletes then inserts", () => {
	assert.deepEqual(typedChange("teh", "the "), { deleted: 2, inserted: "he " });
	assert.deepEqual(typedChange("hello wrold", "hello world"), { deleted: 4, inserted: "orld" });
	assert.deepEqual(typedChange("cat", "cats"), { deleted: 0, inserted: "s" });
});

it("counts code points and turns newlines into Enter", () => {
	assert.deepEqual(typedChange("", "😀"), { deleted: 0, inserted: "😀" });
	assert.deepEqual(typedChange("😀", "😀a"), { deleted: 0, inserted: "a" });
	assert.deepEqual(typedChange("😀", "😃"), { deleted: 1, inserted: "😃" });
	assert.deepEqual(typedChange("", "a\nb"), { deleted: 0, inserted: "a\rb" });
	assert.deepEqual(typedChange("", "a\r\nb"), { deleted: 0, inserted: "a\rb" });
});
