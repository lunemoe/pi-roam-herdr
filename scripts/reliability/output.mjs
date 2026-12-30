// Scenario: running output stays bounded in the private run directory, survives a Pi server restart with its
// Herdr shell, and returns the exact Unicode tail with explicit truncation/skipped metadata.

import assert from "node:assert/strict";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { IsolatedEnvironment } from "./environment.mjs";

function alive(pid) {
	if (!pid || !/^[1-9]\d*$/.test(pid)) return false;
	try {
		process.kill(Number(pid), 0);
		return true;
	} catch {
		return false;
	}
}

async function shellRoot(env) {
	const entries = await readdir(env.dirs.tmp).catch(() => []);
	for (const name of entries) {
		if (
			name.startsWith("pi-herdr-") &&
			!name.startsWith("pi-herdr-links-") &&
			!name.startsWith("pi-herdr-control-") &&
			!name.startsWith("pi-herdr-lock-")
		) {
			const root = join(env.dirs.tmp, name);
			if ((await readdir(root).catch(() => [])).some((entry) => entry.startsWith("run-"))) return root;
		}
	}
	return undefined;
}

export async function scenarioOutputBound(model) {
	const env = new IsolatedEnvironment({ name: "output-bound", modelUrl: model.url, label: "output" });
	const evidence = [];
	try {
		await env.start();
		const session = await env.createSession("Output Bound");
		const home = env.dirs.home;
		const gate = join(home, "release-output");
		const command = [
			`${JSON.stringify(process.execPath)} -e 'process.stdout.write("界🧪".repeat(400000)); process.stdout.write("MID")'`,
			`while [ ! -e '${gate.replaceAll("'", "'\\''")}' ]; do sleep 0.02; done`,
			"printf 'END'",
		].join("; ");
		const started = await env.runScript(
			model,
			session,
			'const o = await tools.zero__herdr__tools__open({name:"build", cwd:' +
				JSON.stringify(home) +
				'}); const r = await tools.zero__herdr__tools__run({shell:"build", command:' +
				JSON.stringify(command) +
				", timeout:2}); return { pane: o.pane, runId: r.runId, timedOut: r.timedOut, outputLength: r.output.length, skipped: r.skipped, truncated: r.truncated ?? null, tail: r.output.slice(-6) };",
		);
		assert.equal(started.value.timedOut, true, JSON.stringify(started.value));
		const runId = started.value.runId;
		const root = await shellRoot(env);
		assert.ok(root, "shell state directory exists");
		const runDir = join(root, runId);
		const names = await readdir(runDir);
		assert.ok(names.includes("sink.mjs"));
		assert.equal(names.includes("output"), false, "no unbounded direct output file");
		const manifest = JSON.parse(await readFile(join(runDir, "sink.json"), "utf8"));
		assert.equal(manifest.complete, false);
		assert.ok(manifest.droppedUnits > 0, "bounded retention dropped earlier output");
		let retainedBytes = 0;
		for (const name of await readdir(join(runDir, "chunks"))) {
			retainedBytes += (await stat(join(runDir, "chunks", name))).size;
		}
		assert.ok(retainedBytes <= 1024 * 1024, "chunks stay within the 1 MiB retention bound: " + retainedBytes);
		const sinkPid = (await readFile(join(runDir, "sink.pid"), "utf8")).trim();
		assert.equal(alive(sinkPid), true, "independent sink process is draining the FIFO");

		const preview = await env.runScript(
			model,
			session,
			'const p = await tools.zero__herdr__tools__run({shell:"build", preview:' +
				JSON.stringify(runId) +
				"}); return { output: p.output, skipped: p.skipped, truncated: p.truncated ?? null, state: p.state };",
		);
		assert.equal(preview.value.truncated, true, JSON.stringify(preview.value));
		assert.equal(preview.value.state, "running");
		assert.ok(preview.value.output.endsWith("MID"));
		assert.ok(Buffer.byteLength(preview.value.output, "utf8") <= 12000);
		assert.equal(preview.value.skipped, 2800003 - Buffer.byteLength(preview.value.output, "utf8"));
		evidence.push({ step: "running output bounded", runId, retainedBytes, sinkPid });

		await env.stopPi();
		assert.equal(alive(sinkPid), true, "sink survives Pi server stop with the Herdr shell");
		await env.startPi();
		assert.equal(alive(sinkPid), true, "sink still draining after Pi server restart");
		await writeFile(gate, "");
		const collected = await env.runScript(
			model,
			session,
			'const r = await tools.zero__herdr__tools__run({shell:"build", collect:' +
				JSON.stringify(runId) +
				", timeout:20}); return { runId: r.runId, exitCode: r.exitCode, outputLength: r.output.length, skipped: r.skipped, truncated: r.truncated ?? null, tail: r.output.slice(-6), wellFormed: r.output.isWellFormed(), replacement: r.output.includes(String.fromCharCode(65533)) };",
		);
		assert.equal(collected.value.runId, runId, JSON.stringify(collected).slice(0, 500));
		assert.equal(collected.value.exitCode, 0);
		assert.equal(collected.value.truncated, true);
		assert.equal(collected.value.wellFormed, true);
		assert.equal(collected.value.replacement, false);
		assert.equal(collected.value.tail, "MIDEND");
		assert.equal(collected.value.skipped + collected.value.outputLength, 1200006);
		assert.equal(alive(sinkPid), false, "sink exits after the FIFO closes");
		const remaining = await readdir(root);
		assert.deepEqual(remaining, ["history.json"]);
		const record = JSON.parse(await readFile(join(root, "history.json"), "utf8"))[0];
		assert.equal(record.id, runId);
		assert.equal(record.exitCode, 0);
		assert.equal(record.truncated, true);
		assert.ok(record.output.endsWith("MIDEND"));
		const archivedBytes = Buffer.byteLength(record.output, "utf8");
		assert.ok(archivedBytes <= 12000);
		assert.equal(record.skipped, 2800006 - archivedBytes);
		evidence.push({
			step: "bounded output survives server restart and collects exactly",
			runId,
			retainedBytes,
			resultLength: collected.value.outputLength,
			skipped: collected.value.skipped,
			archivedBytes,
		});
		return evidence;
	} finally {
		await env.cleanup();
	}
}
