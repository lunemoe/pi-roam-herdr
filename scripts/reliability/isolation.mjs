// Scenario: two real Pi sessions using the same shell names on one Herdr server are isolated in identity and scope.

import assert from "node:assert/strict";
import { IsolatedEnvironment } from "./environment.mjs";

export async function scenarioSessionIsolation(model) {
	const env = new IsolatedEnvironment({ name: "session-isolation", modelUrl: model.url, label: "isolate" });
	const evidence = [];
	try {
		await env.start();
		const sessionA = await env.createSession("Isolation A");
		const sessionB = await env.createSession("Isolation B");
		const home = env.dirs.home;
		const openCode = [
			"const opens = await Promise.all([",
			'tools.zero__herdr__tools__open({name:"build", cwd:' + JSON.stringify(home) + "}),",
			'tools.zero__herdr__tools__open({name:"test", cwd:' + JSON.stringify(home) + "}),",
			"]);",
			"return opens.map((o) => ({ shell: o.shell, pane: o.pane }));",
		].join("\n");
		const a0 = await env.beginScript(model, sessionA, openCode, { prefix: "isoA" });
		const b0 = await env.beginScript(model, sessionB, openCode, { prefix: "isoB" });
		const openedA = await a0.value();
		await a0.done();
		const openedB = await b0.value();
		await b0.done();
		const panesA = openedA.map((row) => row.pane);
		const panesB = openedB.map((row) => row.pane);
		assert.equal(panesA.length, 2);
		assert.equal(panesB.length, 2);
		assert.equal(new Set([...panesA, ...panesB]).size, 4, "four same-name shells got distinct panes");
		const statePanes = (await env.state()).snapshot.panes ?? [];
		const rowsOf = (session) =>
			statePanes.filter((pane) => pane.tokens?.pi_roam_session === session && pane.tokens?.pi_roam_shell);
		const rowsA = rowsOf(sessionA);
		const rowsB = rowsOf(sessionB);
		assert.deepEqual(rowsA.map((pane) => pane.tokens.pi_roam_shell).sort(), ["build", "test"]);
		assert.deepEqual(rowsB.map((pane) => pane.tokens.pi_roam_shell).sort(), ["build", "test"]);
		const terminalsA = rowsA.map((pane) => pane.terminal_id);
		const terminalsB = rowsB.map((pane) => pane.terminal_id);
		assert.equal(new Set([...terminalsA, ...terminalsB]).size, 4, "distinct terminals per session and shell");
		const paneOf = (rows, shell) => rows.find((pane) => pane.tokens.pi_roam_shell === shell).pane_id;

		const markerVar = "__D__{SESSION_MARKER:-empty}";
		const envCode = (label, otherPane) =>
			[
				'const set = await tools.zero__herdr__tools__run({shell:"build", command:' +
					JSON.stringify("export SESSION_MARKER=" + label + "; echo __D__SESSION_MARKER") +
					"});",
				'const read = await tools.zero__herdr__tools__run({shell:"build", command:"echo marker=' +
					markerVar +
					'"});',
				'const job = await tools.zero__herdr__tools__run({shell:"build", command:"echo start; /usr/bin/sleep 4; echo end", timeout:1});',
				"const list = await tools.zero__herdr__tools__list({recent:true});",
				"const tree = await tools.zero__herdr__tools__tree({});",
				"let peekError = null;",
				"try { await tools.zero__herdr__tools__peek({target:" +
					JSON.stringify(otherPane) +
					", lines: 20}); } catch (error) { peekError = String(error); }",
				"return { set: set.output, read: read.output, job: { runId: job.runId, timedOut: job.timedOut, output: job.output }, shells: list.shells.map(s => s.shell), panes: tree.panes.map(p => p.pane), peekError };",
			]
				.join("\n")
				.replaceAll("__D__", "$");
		const paneAOther = paneOf(rowsB, "build");
		const paneBOther = paneOf(rowsA, "build");
		const a1 = await env.beginScript(model, sessionA, envCode("A", paneAOther), { prefix: "isoA" });
		const b1 = await env.beginScript(model, sessionB, envCode("B", paneBOther), { prefix: "isoB" });
		const [viewA, viewB] = await Promise.all([
			a1.value().then(async (value) => {
				await a1.done();
				return value;
			}),
			b1.value().then(async (value) => {
				await b1.done();
				return value;
			}),
		]);
		assert.equal(viewA.set, "A\n");
		assert.equal(viewA.read, "marker=A\n");
		assert.equal(viewB.set, "B\n");
		assert.equal(viewB.read, "marker=B\n");
		assert.equal(viewA.job.timedOut, true, JSON.stringify(viewA));
		assert.equal(viewA.job.output, "start\n", JSON.stringify(viewA));
		assert.equal(viewB.job.timedOut, true, JSON.stringify(viewB));
		assert.equal(viewB.job.output, "start\n", JSON.stringify(viewB));
		assert.deepEqual([...viewA.shells].sort(), ["build", "test"]);
		assert.deepEqual([...viewB.shells].sort(), ["build", "test"]);
		assert.equal(viewA.panes.includes(paneAOther), false, "A tree hides B's shell");
		assert.equal(viewB.panes.includes(paneBOther), false, "B tree hides A's shell");
		assert.match(viewA.peekError ?? "", /no live pane/);
		assert.match(viewB.peekError ?? "", /no live pane/);
		const collectedA = await env.runScript(
			model,
			sessionA,
			'const r = await tools.zero__herdr__tools__run({shell:"build", collect:' +
				JSON.stringify(viewA.job.runId) +
				", timeout:12}); return { runId: r.runId, exitCode: r.exitCode, output: r.output };",
		);
		const collectedB = await env.runScript(
			model,
			sessionB,
			'const r = await tools.zero__herdr__tools__run({shell:"build", collect:' +
				JSON.stringify(viewB.job.runId) +
				", timeout:12}); return { runId: r.runId, exitCode: r.exitCode, output: r.output };",
		);
		assert.equal(collectedA.value.runId, viewA.job.runId);
		assert.equal(collectedA.value.exitCode, 0);
		assert.equal(collectedA.value.output, "start\nend\n");
		assert.equal(collectedB.value.runId, viewB.job.runId);
		assert.equal(collectedB.value.exitCode, 0);
		assert.equal(collectedB.value.output, "start\nend\n");

		const closeA = await env.runScript(
			model,
			sessionA,
			[
				'await tools.zero__herdr__tools__close({shell:"test"});',
				"const list = await tools.zero__herdr__tools__list({});",
				"let goneError = null;",
				'try { await tools.zero__herdr__tools__run({shell:"test", command:"echo gone"}); } catch (error) { goneError = String(error); }',
				"return { shells: list.shells.map(s => s.shell), goneError };",
			].join("\n"),
		);
		assert.deepEqual(closeA.value.shells, ["build"]);
		assert.match(closeA.value.goneError ?? "", /no live shell/);
		const bAfterClose = await env.runScript(
			model,
			sessionB,
			[
				"const list = await tools.zero__herdr__tools__list({});",
				'const r = await tools.zero__herdr__tools__run({shell:"test", command:"printf still-here"});',
				"return { shells: list.shells.map(s => s.shell), output: r.output };",
			].join("\n"),
		);
		assert.deepEqual([...bAfterClose.value.shells].sort(), ["build", "test"]);
		assert.equal(bAfterClose.value.output, "still-here");
		const reopenA = await env.runScript(
			model,
			sessionA,
			[
				'const o = await tools.zero__herdr__tools__open({name:"test", cwd:' + JSON.stringify(home) + "});",
				'const r = await tools.zero__herdr__tools__run({shell:"test", command:"printf reopened"});',
				"const list = await tools.zero__herdr__tools__list({});",
				"return { pane: o.pane, output: r.output, shells: list.shells.map(s => s.shell) };",
			].join("\n"),
		);
		assert.equal(reopenA.value.output, "reopened");
		assert.deepEqual([...reopenA.value.shells].sort(), ["build", "test"]);
		const finalRows = (await env.state()).snapshot.panes ?? [];
		const finalA = finalRows.filter((pane) => pane.tokens?.pi_roam_session === sessionA);
		const finalB = finalRows.filter((pane) => pane.tokens?.pi_roam_session === sessionB);
		assert.equal(finalA.length, 2);
		assert.equal(finalB.length, 2);
		const newTestTerminal = finalA.find((pane) => pane.tokens.pi_roam_shell === "test").terminal_id;
		assert.ok(!terminalsA.includes(newTestTerminal), "reopened shell has a fresh terminal");
		evidence.push({
			step: "two real Pi sessions with same-name shells",
			sessionA: { panes: finalA.map((pane) => pane.pane_id), terminals: finalA.map((pane) => pane.terminal_id) },
			sessionB: { panes: finalB.map((pane) => pane.pane_id), terminals: finalB.map((pane) => pane.terminal_id) },
			crossPeekRefused: true,
			closeIsolated: true,
		});
		return evidence;
	} finally {
		await env.cleanup();
	}
}
