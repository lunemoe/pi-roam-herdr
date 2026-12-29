import assert from "node:assert/strict";
import { it } from "node:test";
import { setImmediate } from "node:timers/promises";
import { type Input, inputQueue } from "../input-queue.ts";
import { serialByKey } from "../pane-input.ts";

it("coalesces unsent text, keeping Enter and subsequent input in order", async () => {
	const first = Promise.withResolvers<void>();
	const seen: Input[] = [];
	const queue = inputQueue(
		async (input) => {
			seen.push(input);
			await first.promise;
		},
		(err) => assert.fail(String(err)),
	);
	for (const key of ["a", "b", "c", "enter", "d"]) queue.push(key === "enter" ? { keys: [key] } : { text: key });
	assert.deepEqual(seen, [{ text: "a" }]);
	first.resolve();
	await setImmediate();
	assert.deepEqual(seen, [{ text: "a" }, { text: "bc", keys: ["enter"] }, { text: "d" }]);
});

it("does not submit an incomplete command after delivery fails", async () => {
	const seen: Input[] = [];
	let failure: unknown;
	const queue = inputQueue(
		async (input) => {
			seen.push(input);
			if (seen.length === 1) throw new Error("lost");
		},
		(err) => {
			failure = err;
		},
	);
	queue.push({ text: "x" });
	queue.push({ keys: ["enter"] });
	await setImmediate();
	queue.push({ keys: ["enter"] });
	assert.ok(failure instanceof Error);
	assert.deepEqual(seen, [{ text: "x" }]);
	queue.resume();
	queue.push({ keys: ["ctrl+c"] });
	assert.deepEqual(seen.at(-1), { keys: ["ctrl+c"] });
});

it("serializes one pane while allowing another pane to progress", async () => {
	const write = serialByKey();
	const first = Promise.withResolvers<void>();
	const log: string[] = [];
	const a = write("one", async () => {
		log.push("start");
		await first.promise;
		log.push("end");
	});
	const b = write("one", async () => log.push("next"));
	await write("two", async () => log.push("independent"));
	first.resolve();
	await Promise.all([a, b]);
	assert.deepEqual(log, ["start", "independent", "end", "next"]);
});

it("drops queued keys when a pane unmounts, leaving only the in-flight request", async () => {
	const request = Promise.withResolvers<void>();
	const writes: Input[] = [];
	const queue = inputQueue(
		async (input) => {
			writes.push(input);
			await request.promise;
		},
		(err) => assert.fail(String(err)),
	);
	queue.push({ text: "echo" });
	queue.push({ keys: ["enter"] });
	queue.discard();
	request.resolve();
	await setImmediate();
	assert.deepEqual(writes, [{ text: "echo" }]);
});
