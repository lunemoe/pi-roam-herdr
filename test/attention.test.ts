// Pure attention rules: Pi's preferences are per person, pins keep stable terminal IDs, only blocked panes count.
import assert from "node:assert/strict";
import { it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { HerdrAppearance, HerdrPins, readAppearance, readPins } from "../settings.ts";

it("stores appearance as a validated Pi preference and rejects malformed stored data", () => {
	assert.equal(HerdrAppearance.name, "zero.herdr.appearance");
	assert.equal(HerdrAppearance.version, 1);
	assert.equal(checkValue(HerdrAppearance.schema, { size: 13, wrap: true, theme: "followPi" }), undefined);
	assert.notEqual(checkValue(HerdrAppearance.schema, { size: 99, wrap: true, theme: "dark" }), undefined);
	assert.deepEqual(
		readPreferenceValue(HerdrAppearance, { version: 1, value: { size: 17, wrap: false, theme: "night" } }),
		{ size: 17, wrap: false, theme: "night" },
	);
	assert.deepEqual(
		readPreferenceValue(HerdrAppearance, { version: 1, value: { size: 99, wrap: false, theme: "purple" } }),
		{ size: 13, wrap: true, theme: "followPi" },
	);
	assert.deepEqual(readPreferenceValue(HerdrAppearance, { version: 0, value: null }), {
		size: 13,
		wrap: true,
		theme: "followPi",
	});
	assert.deepEqual(readAppearance({ size: 10, wrap: false, theme: "day" }), { size: 10, wrap: false, theme: "day" });
	assert.deepEqual(readAppearance({ size: 10.5, wrap: true, theme: "night" }), {
		size: 13,
		wrap: true,
		theme: "night",
	});
});
it("stores per-session pinned panes as Pi preferences and validates incoming entries", () => {
	assert.equal(HerdrPins.name, "zero.herdr.pins");
	assert.equal(HerdrPins.version, 1);
	const value = { "session:a": [{ pane: "term_02", name: "build" }] };
	assert.equal(checkValue(HerdrPins.schema, value), undefined);
	assert.notEqual(checkValue(HerdrPins.schema, { a: [{ pane: "", name: "build" }] }), undefined);
	assert.notEqual(checkValue(HerdrPins.schema, { a: [{ pane: "term_02", name: 42 }] }), undefined);
	assert.deepEqual(readPreferenceValue(HerdrPins, { version: 1, value }), value);
	assert.deepEqual(readPreferenceValue(HerdrPins, { version: 0, value: null }), {});
	assert.deepEqual(
		readPins([{ pane: "term_02", name: "build" }, { pane: "", name: "x" }, { pane: "t", name: 5 }, null]),
		[{ pane: "term_02", name: "build" }],
	);
});
