import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { HeldThing } from "@earendil-works/pi-roam/v1/worker/harness";
import { OPEN_TOOL } from "../tool-names.ts";
import { hasLocalWork, herdrTools } from "../tools.ts";

it("never maps a remote project onto a matching local path, and preserves a new pane on uncertain tagging", async (t) => {
	const folder = await mkdtemp(join(tmpdir(), "worker-open-"));
	const bin = join(folder, "herdr.mjs");
	const log = join(folder, "calls");
	const saved = {
		TMPDIR: process.env.TMPDIR,
		PI_HERDR_BIN: process.env.PI_HERDR_BIN,
		PI_HERDR_MACHINE: process.env.PI_HERDR_MACHINE,
	};
	t.after(async () => {
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		await rm(folder, { recursive: true, force: true });
	});
	process.env.TMPDIR = folder;
	process.env.PI_HERDR_BIN = bin;
	delete process.env.PI_HERDR_MACHINE;
	await writeFile(
		bin,
		`#!/usr/bin/env node
 import {appendFileSync} from 'node:fs';
 const args=process.argv.slice(2);
 appendFileSync(${JSON.stringify(log)}, JSON.stringify(args)+'\\n');
 const answer=result=>console.log(JSON.stringify({id:'1',result}));
 if(args[0]==='api')answer({snapshot:{panes:[]}});
 else if(args[0]==='workspace')answer({workspace:{workspace_id:'w1'},root_pane:{pane_id:'w1:p2',terminal_id:'term_2'}});
 else if(args[1]==='report-metadata' && !args.includes('pi_roam_shell=uncertain'))answer({});
 else process.exit(1);`,
		{ mode: 0o700 },
	);
	const open = (local: boolean | undefined, cwd?: string, name = "build") =>
		herdrTools(
			"session:test",
			async () => ({ machine: "test", folder }) as never,
			undefined,
			local === undefined ? undefined : async () => local,
		)
			.find((tool) => tool.name === OPEN_TOOL)!
			.execute({ name, ...(cwd ? { cwd } : {}) }, { conversationId: 1 } as never, {} as never);
	await assert.rejects(open(false), /another machine/);
	await assert.rejects(open(false, "."), /another machine/);
	await assert.rejects(open(undefined), /cannot verify/);
	assert.doesNotMatch(await readFile(log, "utf8"), /create/);
	await open(true, ".");
	await assert.rejects(open(false, folder), /no configured Herdr remote connection mapping/);
	await assert.rejects(open(true, folder, "uncertain"), /could not confirm tags/);
	const calls = (await readFile(log, "utf8"))
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as string[]);
	assert.equal(calls.filter((args) => args[1] === "create" && args.includes(folder)).length, 2);
	assert.equal(
		calls.some((args) => args[1] === "close"),
		false,
	);
});

it("recognizes local Work in an interface slot and rechecks the live grant on every open", () => {
	const device = {
		thing: "local",
		kind: ThisDevice.name,
		granted: new Set(["work"]),
		ref: { state: { value: { kind: "live" } }, granted: new Set(["work"]) },
	};
	const held = {
		things: new Map([
			["machine@interface", [device, { ...device, thing: "other", kind: "remote" }] as unknown as HeldThing[]],
		]),
	};
	assert.equal(hasLocalWork(undefined, "local"), false);
	assert.equal(hasLocalWork(held, "other"), false);
	assert.equal(hasLocalWork(held, "local"), true);
	device.ref.granted.clear();
	assert.equal(hasLocalWork(held, "local"), false);
	device.ref.granted.add("work");
	device.ref.state.value.kind = "loading";
	assert.equal(hasLocalWork(held, "local"), false);
	device.ref.state.value.kind = "live";
	device.granted.clear();
	assert.equal(hasLocalWork(held, "local"), false);
});
