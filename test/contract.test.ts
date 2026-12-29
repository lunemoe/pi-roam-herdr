import assert from "node:assert/strict";
import { it } from "node:test";
import { HERDR_SWITCHES, HerdrSwitchesOptions, HerdrToolsKind, migrateSwitches } from "../contract.ts";

it("evolves the Herdr tools switches kind to include delivery and migrates stored switch lists", () => {
	assert.equal(HerdrToolsKind.contract.name, "zero.herdr.tools");
	assert.equal(HerdrToolsKind.contract.version, 2);
	assert.ok(HERDR_SWITCHES.includes("delivery"));
	assert.equal(HerdrSwitchesOptions.version, 2);
	assert.deepEqual(migrateSwitches(["wait", "prompt", "manage"]), ["wait", "prompt", "manage"]);
	assert.deepEqual(migrateSwitches(["delivery", "unknown", 3, null]), ["delivery"]);
	assert.deepEqual(migrateSwitches(undefined), []);
	assert.deepEqual(migrateSwitches("disabled"), []);
});
