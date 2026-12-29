import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { promisify } from "node:util";
import { withTerminalWriteLock } from "../shell-open-lock.ts";

it("prevents another worker from submitting input while an interrupt is being checked", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "herdr-lock-check-"));
	const previous = process.env.TMPDIR;
	process.env.TMPDIR = root;
	t.after(async () => {
		if (previous === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = previous;
		await rm(root, { recursive: true, force: true });
	});
	const script = `
		import {withTerminalWriteLock} from './shell-open-lock.ts';
		const pending=withTerminalWriteLock('first',async()=>console.log('first'));
		await withTerminalWriteLock('second',async()=>console.log('second'));
		await pending;
	`;
	const started = Promise.withResolvers<void>();
	let writes = "";
	const child = await withTerminalWriteLock("first", async () => {
		const command = promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { timeout: 5000 });
		command.child.stdout?.on("data", (chunk) => {
			writes += chunk;
			started.resolve();
		});
		await Promise.race([started.promise, command]);
		assert.equal(writes, "second\n");
		return { command };
	});
	assert.equal((await child.command).stdout, "second\nfirst\n");
});
