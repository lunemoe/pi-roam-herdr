import assert from "node:assert/strict";
import { it } from "node:test";
import { freshPane, PANE_ID, TAB_ID, WORKSPACE_ID } from "../identity.ts";
import { withPaneLock } from "../pane-lock.ts";
import type { HerdrSnapshot } from "../types.ts";

it("matches a pane only with the exact stable terminal id", () => {
	const snapshot: HerdrSnapshot = {
		panes: [{ pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", terminal_id: "term_1" }],
	};
	assert.equal(freshPane(snapshot, "w1:p1", "term_1")?.pane_id, "w1:p1");
	assert.equal(freshPane(snapshot, "w1:p1", "term_2"), undefined);
	assert.equal(freshPane(snapshot, "w1:p2", "term_1"), undefined);
	assert.equal(
		freshPane({ panes: [{ pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1" }] }, "w1:p1", "term_1"),
		undefined,
	);
	assert.ok(PANE_ID.test("w12:p34") && TAB_ID.test("w1:t2") && WORKSPACE_ID.test("w1"));
	assert.ok(!PANE_ID.test("w1:t1") && !TAB_ID.test("w1:p1"));
	// Herdr allocates base-36-ish workspace IDs after w9 (wA, wB, …): accept them in every id shape.
	assert.ok(WORKSPACE_ID.test("wA") && PANE_ID.test("wA:p1") && TAB_ID.test("wA:t2"));
	assert.ok(PANE_ID.test("wZ:p12") && WORKSPACE_ID.test("w10"));
	assert.ok(!PANE_ID.test("wA") && !WORKSPACE_ID.test("wA:p1"));
});
it("serializes writes for one pane while other panes proceed", async () => {
	const first = Promise.withResolvers<void>();
	const log: string[] = [];
	const a = withPaneLock("w1:p1", async () => {
		log.push("a-start");
		await first.promise;
		log.push("a-end");
	});
	const b = withPaneLock("w1:p1", async () => {
		log.push("b");
	});
	await withPaneLock("w1:p2", async () => {
		log.push("other");
	});
	assert.deepEqual(log, ["a-start", "other"]);
	first.resolve();
	await Promise.all([a, b]);
	assert.deepEqual(log, ["a-start", "other", "a-end", "b"]);
});
