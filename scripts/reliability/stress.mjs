// Scenario: five real Pi sessions (five worker processes) stress same-name shells on one Herdr server,
// with long-running jobs, bounded previews/history and resource/state cleanup checks.

import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { IsolatedEnvironment } from "./environment.mjs";

async function inventory(env) {
	const entries = await readdir(env.dirs.tmp).catch(() => []);
	const roots = entries.filter(
		(name) =>
			name.startsWith("pi-herdr-") &&
			!name.startsWith("pi-herdr-links-") &&
			!name.startsWith("pi-herdr-control-") &&
			!name.startsWith("pi-herdr-lock-"),
	);
	let bytes = 0;
	let runDirs = 0;
	let pendingFiles = 0;
	let maxHistory = 0;
	const histories = [];
	for (const rootName of roots) {
		const root = join(env.dirs.tmp, rootName);
		const stack = [root];
		while (stack.length > 0) {
			const folder = stack.pop();
			for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
				const path = join(folder, entry.name);
				if (entry.isDirectory()) {
					if (entry.name.startsWith("run-")) runDirs += 1;
					stack.push(path);
				} else {
					const info = await stat(path);
					bytes += info.size;
					if (entry.name === "pending") pendingFiles += 1;
					if (entry.name === "history.json") {
						try {
							const records = JSON.parse(await readFile(path, "utf8"));
							if (Array.isArray(records)) {
								maxHistory = Math.max(maxHistory, records.length);
								histories.push(records.length);
							}
						} catch {}
					}
				}
			}
		}
	}
	return { shellDirs: roots.length, bytes, runDirs, pendingFiles, maxHistory, histories };
}

export async function scenarioAgentStress(model) {
	const env = new IsolatedEnvironment({ name: "agent-stress", modelUrl: model.url, label: "stress" });
	const evidence = [];
	try {
		await env.start();
		const home = env.dirs.home;
		const sessions = [];
		for (let index = 0; index < 5; index += 1) {
			sessions.push(await env.createSession("Stress " + index));
		}
		const largeCommand = 'node -e \'process.stdout.write("界🧪".repeat(120000)); process.stdout.write("TAIL-SPEC")\'';
		const plan = (index) => {
			const spec = "s" + index;
			const command = largeCommand.replace("SPEC", spec);
			const lines = [
				"const spec = " + JSON.stringify(spec) + ";",
				"const home = " + JSON.stringify(home) + ";",
				"const opens = await Promise.all([",
				"  tools.zero__herdr__tools__open({name:'build', cwd:home}),",
				"  tools.zero__herdr__tools__open({name:'test', cwd:home}),",
				"]);",
				"const long = await tools.zero__herdr__tools__run({shell:'build', command:'echo long-start-' + spec + '; /usr/bin/sleep 3; echo long-end-' + spec, timeout:1});",
				"const preview = await tools.zero__herdr__tools__run({shell:'build', preview:long.runId});",
				"const longAgain = await tools.zero__herdr__tools__run({shell:'build', collect:long.runId, timeout:1});",
				"const large = await tools.zero__herdr__tools__run({shell:'test', command:" +
					JSON.stringify(command) +
					", timeout:20});",
				"const runs = [];",
				"for (let n = 0; n < 9; n = n + 1) {",
				"  const quick = await tools.zero__herdr__tools__run({shell:'test', command:'echo h-' + spec + '-' + n, timeout:10});",
				"  runs.push({ runId: quick.runId, exitCode: quick.exitCode, output: quick.output });",
				"}",
				"const lastPreview = await tools.zero__herdr__tools__run({shell:'test', preview:runs[8].runId});",
				"const collected = await tools.zero__herdr__tools__run({shell:'build', collect:long.runId, timeout:20});",
				"const listed = await tools.zero__herdr__tools__list({recent:true});",
				"const buildRow = listed.shells.find((row) => row.shell === 'build');",
				"const testRow = listed.shells.find((row) => row.shell === 'test');",
				"return {",
				"  spec,",
				"  panes: opens.map((o) => o.pane).sort(),",
				"  long: { runId: long.runId, timedOut: long.timedOut, output: long.output },",
				"  preview: { runId: preview.runId, state: preview.state, output: preview.output },",
				"  longAgain: { runId: longAgain.runId, timedOut: longAgain.timedOut },",
				"  large: { exitCode: large.exitCode, length: large.output.length, skipped: large.skipped, tail: large.output.slice(-9) },",
				"  quick: { exits: runs.map((r) => r.exitCode), lastOutput: lastPreview.output },",
				"  collected: { runId: collected.runId, exitCode: collected.exitCode, output: collected.output },",
				"  history: { build: buildRow.recentRuns ? buildRow.recentRuns.length : 0, test: testRow.recentRuns ? testRow.recentRuns.length : 0, ids: (testRow.recentRuns || []).map((r) => r.id) },",
				"  shells: listed.shells.map((row) => row.shell).sort(),",
				"};",
			];
			return lines.join("\n");
		};
		const peak = { workers: 0, totalKb: 0, maxProcKb: 0, samples: 0 };
		let sampling = true;
		const sampler = (async () => {
			while (sampling) {
				const table = await env.processTable();
				const workers = table.filter((row) => row.role === "worker");
				peak.workers = Math.max(peak.workers, workers.length);
				peak.totalKb = Math.max(
					peak.totalKb,
					table.reduce((sum, row) => sum + row.rssKb, 0),
				);
				peak.maxProcKb = Math.max(peak.maxProcKb, ...table.map((row) => row.rssKb));
				peak.samples += 1;
				await delay(350);
			}
		})();
		const started = Date.now();
		const scripts = [];
		for (let index = 0; index < 5; index += 1) {
			scripts.push(
				await env.beginScript(model, sessions[index], plan(index), { prefix: "stress" + index, timeout: 120000 }),
			);
		}
		const values = await Promise.all(
			scripts.map((script) =>
				script.value().then(async (value) => {
					await script.done();
					return value;
				}),
			),
		);
		sampling = false;
		await sampler;
		const wallMs = Date.now() - started;
		for (const value of values) {
			assert.equal(value.long.timedOut, true, JSON.stringify(value));
			assert.equal(value.long.output, "long-start-" + value.spec + "\n");
			assert.equal(value.preview.runId, value.long.runId);
			assert.equal(value.preview.state, "running");
			assert.ok(value.preview.output.includes("long-start-" + value.spec));
			assert.equal(value.longAgain.runId, value.long.runId);
			assert.equal(value.longAgain.timedOut, true);
			assert.equal(value.large.exitCode, 0, JSON.stringify(value.large));
			assert.equal(value.large.tail.endsWith("TAIL-" + value.spec), true);
			assert.equal(value.large.tail.includes("\uFFFD"), false);
			assert.ok(value.large.length <= 64000);
			assert.ok(value.large.skipped > 0);
			assert.deepEqual(value.quick.exits, Array(9).fill(0));
			assert.equal(value.quick.lastOutput, "h-" + value.spec + "-8\n");
			assert.equal(value.collected.runId, value.long.runId);
			assert.equal(value.collected.exitCode, 0);
			assert.equal(value.collected.output, "long-start-" + value.spec + "\nlong-end-" + value.spec + "\n");
			assert.equal(value.history.build, 1);
			assert.equal(value.history.test, 8, "per-shell history retains the newest eight runs");
			assert.deepEqual([...value.shells].sort(), ["build", "test"]);
		}
		const allPanes = values.flatMap((value) => value.panes);
		assert.equal(new Set(allPanes).size, 10, "five sessions x two same-name shells stay distinct");
		const finalState = await env.state();
		const finalRows = finalState.snapshot.panes ?? [];
		for (let index = 0; index < 5; index += 1) {
			const own = finalRows.filter((pane) => pane.tokens?.pi_roam_session === sessions[index]);
			assert.equal(own.length, 2);
			assert.deepEqual(own.map((pane) => pane.tokens.pi_roam_shell).sort(), ["build", "test"]);
		}
		assert.ok(peak.workers >= 5, "five real workers observed during stress: " + JSON.stringify(peak));
		const after = await inventory(env);
		assert.equal(after.shellDirs, 10, JSON.stringify(after));
		assert.equal(after.runDirs, 0, "collected run directories are removed");
		assert.equal(after.pendingFiles, 0, "no pending markers remain");
		assert.ok(after.maxHistory <= 8, "history files stay bounded");
		assert.ok(after.bytes < 4 * 1024 * 1024, "plugin state stays bounded: " + after.bytes);
		const tableAfter = await env.processTable();
		const sleeping = tableAfter.filter((row) => /\/usr\/bin\/sleep/.test(row.cmd));
		assert.equal(sleeping.length, 0, "no long test job process remains");
		evidence.push({
			step: "five real sessions stress multiple shells",
			sessions: sessions.length,
			panes: allPanes.length,
			scriptsSeconds: (wallMs / 1000).toFixed(1),
			peakWorkers: peak.workers,
			peakTotalMb: Math.round(peak.totalKb / 1024),
			peakProcessMb: Math.round(peak.maxProcKb / 1024),
			samples: peak.samples,
			state: after,
		});
		return evidence;
	} finally {
		await env.cleanup();
	}
}
