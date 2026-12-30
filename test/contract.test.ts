import assert from "node:assert/strict";
import { it } from "node:test";
import {
	HERDR_SWITCHES,
	HerdrSwitchesOptions,
	HerdrToolsKind,
	migrateSwitches,
	migrateSwitchesV3,
} from "../contract.ts";

it("evolves the Herdr tools switches kind to version 3 with an off-by-default service switch and migrates stored lists", () => {
	assert.equal(HerdrToolsKind.contract.name, "zero.herdr.tools");
	assert.equal(HerdrToolsKind.contract.version, 3);
	assert.ok(HERDR_SWITCHES.includes("delivery"));
	assert.ok(HERDR_SWITCHES.includes("service"));
	assert.equal(HerdrSwitchesOptions.version, 3);
	assert.deepEqual(HerdrSwitchesOptions.empty, ["service"]);
	assert.equal(HerdrSwitchesOptions.migrate, migrateSwitchesV3);
	const seed = (HerdrToolsKind.info as { seed?: { input?: { disabled?: string[] } } }).seed;
	assert.deepEqual(seed?.input?.disabled, ["service"]);
	// Existing preferences survive migration; the new service switch starts off until explicitly enabled.
	assert.deepEqual(migrateSwitches(["wait", "prompt", "manage"]), ["wait", "prompt", "manage"]);
	assert.deepEqual(migrateSwitches(["delivery", "unknown", 3, null]), ["delivery"]);
	assert.deepEqual(migrateSwitches(undefined), []);
	assert.deepEqual(migrateSwitches("disabled"), []);
	assert.deepEqual(migrateSwitchesV3(["wait", "prompt", "manage"]), ["wait", "prompt", "manage", "service"]);
	assert.deepEqual(migrateSwitchesV3(["service", "focus"]), ["service", "focus"]);
	assert.deepEqual(migrateSwitchesV3(["delivery", "unknown"]), ["delivery", "service"]);
	assert.deepEqual(migrateSwitchesV3(undefined), ["service"]);
});
