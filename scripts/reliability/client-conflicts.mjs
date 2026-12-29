// Scenario: concurrent owner clients (input, shell creation, takeover) against real worker agent writes.

import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { CONTROL_PATH, CREATE_PATH, INPUT_PATH, PANE_PATH } from "../../paths.ts";
import { IsolatedEnvironment } from "./environment.mjs";

function paneText(result) {
	return result?.text ?? "";
}

export async function scenarioClientConflicts(model) {
	const env = new IsolatedEnvironment({ name: "client-conflicts", modelUrl: model.url, label: "conflict" });
	const evidence = [];
	try {
		await env.start();
		const session = await env.createSession("Conflicts");
		const home = env.dirs.home;
		const opened = await env.runScript(
			model,
			session,
			'const o = await tools.zero__herdr__tools__open({name:"shared", cwd:' +
				JSON.stringify(home) +
				"}); return { pane: o.pane };",
		);
		const state = await env.state();
		const pane = (state.snapshot.panes ?? []).find(
			(row) => row.pane_id === opened.value.pane && row.tokens?.pi_roam_session === session,
		);
		assert.ok(pane, "shared shell pane present");
		const terminal = pane.terminal_id;

		// Two owner clients type concurrently into the same terminal: every line stays whole and appears once.
		const nonce = Math.random().toString(36).slice(2, 8);
		const inputs = Array.from({ length: 12 }, (_, index) => ({
			client: index % 2 === 0 ? "A" : "B",
			marker: "input-" + index + "-" + nonce,
		}));
		const responses = await Promise.all(
			inputs.map(({ marker }) =>
				env.route("POST", INPUT_PATH, {
					pane: pane.pane_id,
					terminal,
					text: "echo " + marker,
					keys: ["enter"],
				}),
			),
		);
		for (const response of responses) assert.equal(response.json?.ok, true, JSON.stringify(response.json));
		await delay(900);
		const read = await env.route(
			"GET",
			PANE_PATH +
				"?pane=" +
				encodeURIComponent(pane.pane_id) +
				"&terminal=" +
				encodeURIComponent(terminal) +
				"&source=recent&lines=400",
		);
		for (const { marker } of inputs) {
			const count = read.json.text.split(marker).length - 1;
			assert.ok(count >= 1, "missing concurrent owner input " + marker);
			assert.equal(count, 2, "echoed line appears exactly as command and output for " + marker);
		}
		evidence.push({ step: "12 concurrent owner inputs", clients: 2, allWhole: true });

		// Two owner clients create the same shell name for one session at once: exactly one wins.
		const race = await Promise.all([
			env.route("POST", CREATE_PATH, { kind: "shell", session, label: "race", cwd: home }),
			env.route("POST", CREATE_PATH, { kind: "shell", session, label: "race", cwd: home }),
		]);
		const winners = race.filter((response) => response.json?.ok === true);
		const losers = race.filter((response) => response.json?.ok !== true);
		assert.equal(winners.length, 1, JSON.stringify(race.map((r) => r.json)));
		assert.equal(losers.length, 1);
		assert.match(losers[0].json?.error ?? "", /already has a live shell/);
		const racePanes = (await env.state()).snapshot.panes.filter(
			(row) => row.tokens?.pi_roam_session === session && row.tokens?.pi_roam_shell === "race",
		);
		assert.equal(racePanes.length, 1, "only one race shell pane exists");
		evidence.push({ step: "concurrent same-name shell creation", winners: winners.length, losers: losers.length });

		// Manual takeover refuses concurrent agent writes while owner input still works.
		const control = await env.route("POST", CONTROL_PATH, { pane: pane.pane_id, terminal, action: "take" });
		assert.equal(control.json?.ok, true);
		assert.ok(control.json.until > Date.now());
		const agentAttemptCode = [
			"const results = {};",
			'const attempts = [["run1", () => tools.zero__herdr__tools__run({shell:"shared", command:"echo AGENT_MUST_NOT_RUN_1"})],',
			'["run2", () => tools.zero__herdr__tools__run({shell:"shared", command:"echo AGENT_MUST_NOT_RUN_2"})],',
			'["send", () => tools.zero__herdr__tools__send({shell:"shared", text:"echo AGENT_SEND_MUST_NOT_RUN", keys:["enter"], waitMs:80})],',
			'["close", () => tools.zero__herdr__tools__close({shell:"shared"})]];',
			"for (const [name, act] of attempts) {",
			"  try { await act(); results[name] = { ok: true }; } catch (error) { results[name] = { ok: false, error: String(error) }; }",
			"}",
			"const list = await tools.zero__herdr__tools__list({recent:true});",
			'const cap = await tools.zero__herdr__tools__capture({shell:"shared", lines:120});',
			"return { results, shells: list.shells.map(s => ({ shell: s.shell, pane: s.pane, controlUntil: s.controlUntil, recentRuns: (s.recentRuns || []).length })), text: cap.text };",
		].join("\n");
		const agent = await env.beginScript(model, session, agentAttemptCode, { prefix: "conflict" });
		const ownerDuring = await Promise.all([
			env.route("POST", INPUT_PATH, {
				pane: pane.pane_id,
				terminal,
				text: "echo owner-during-one",
				keys: ["enter"],
			}),
			env.route("POST", INPUT_PATH, {
				pane: pane.pane_id,
				terminal,
				text: "echo owner-during-two",
				keys: ["enter"],
			}),
		]);
		const agentValue = await agent.value();
		await agent.done();
		for (const response of ownerDuring) assert.equal(response.json?.ok, true, JSON.stringify(response.json));
		for (const key of ["run1", "run2", "send", "close"]) {
			assert.equal(agentValue.results[key]?.ok, false, key + " must be refused during takeover");
			assert.match(agentValue.results[key]?.error ?? "", /manual control/i, key);
		}
		const sharedRow = agentValue.shells.find((row) => row.shell === "shared");
		assert.ok(sharedRow, "shared shell stays open during takeover");
		assert.ok(sharedRow.controlUntil > Date.now(), "agent list reports takeover");
		assert.equal(sharedRow.recentRuns, 0, "refused attempts leave no pending run state");
		assert.match(agentValue.text, /owner-during-one/);
		assert.match(agentValue.text, /owner-during-two/);
		assert.doesNotMatch(agentValue.text, /AGENT_MUST_NOT_RUN|AGENT_SEND_MUST_NOT_RUN/);
		evidence.push({ step: "takeover refuses concurrent agent writes", refused: 4, ownerInputWorks: true });

		const firstRelease = await env.route("POST", CONTROL_PATH, {
			pane: pane.pane_id,
			terminal,
			action: "release",
		});
		assert.equal(firstRelease.json?.ok, true);

		// A running job stays readable/waitable during takeover; owner interrupts it, then agent collects.
		const longJob = await env.runScript(
			model,
			session,
			'const r = await tools.zero__herdr__tools__run({shell:"shared", command:"echo job-before; /usr/bin/sleep 120", timeout:1}); return { runId: r.runId, timedOut: r.timedOut, output: r.output };',
		);
		assert.equal(longJob.value.timedOut, true, JSON.stringify(longJob));
		assert.equal(longJob.value.output, "job-before\n");
		const secondControl = await env.route("POST", CONTROL_PATH, {
			pane: pane.pane_id,
			terminal,
			action: "take",
		});
		assert.equal(secondControl.json?.ok, true);
		const waitDuring = await env.runScript(
			model,
			session,
			'const r = await tools.zero__herdr__tools__run({shell:"shared", collect:' +
				JSON.stringify(longJob.value.runId) +
				", timeout:1}); return { runId: r.runId, timedOut: r.timedOut, interrupted: r.interrupted };",
		);
		assert.equal(waitDuring.value.runId, longJob.value.runId);
		assert.equal(waitDuring.value.timedOut, true);
		const interrupt = await env.route("POST", INPUT_PATH, { pane: pane.pane_id, terminal, keys: ["ctrl+c"] });
		assert.equal(interrupt.json?.ok, true, JSON.stringify(interrupt.json));
		await delay(300);
		const collected = await env.runScript(
			model,
			session,
			'const r = await tools.zero__herdr__tools__run({shell:"shared", collect:' +
				JSON.stringify(longJob.value.runId) +
				", timeout:8}); return { runId: r.runId, exitCode: r.exitCode, interrupted: r.interrupted };",
		);
		assert.equal(collected.value.runId, longJob.value.runId, JSON.stringify(collected));
		assert.equal(collected.value.interrupted, true, JSON.stringify(collected));
		assert.ok(
			collected.value.exitCode === null || collected.value.exitCode === 130,
			"interrupt leaves the shell code missing or 130: " + JSON.stringify(collected),
		);
		evidence.push({
			step: "running job collect during takeover and owner interrupt",
			interrupted: true,
			exitCode: collected.value.exitCode,
		});

		const release = await env.route("POST", CONTROL_PATH, { pane: pane.pane_id, terminal, action: "release" });
		assert.equal(release.json?.ok, true);
		const afterRelease = await env.runScript(
			model,
			session,
			'const r = await tools.zero__herdr__tools__run({shell:"shared", command:"echo agent-after-release"}); const list = await tools.zero__herdr__tools__list({}); const row = list.shells.find(s => s.shell === "shared"); return { output: r.output, exitCode: r.exitCode, controlUntil: row.controlUntil ?? null };',
		);
		assert.equal(afterRelease.value.exitCode, 0);
		assert.equal(afterRelease.value.output, "agent-after-release\n");
		assert.equal(afterRelease.value.controlUntil, null);
		const finalScreen = paneText(
			await env.route(
				"GET",
				PANE_PATH +
					"?pane=" +
					encodeURIComponent(pane.pane_id) +
					"&terminal=" +
					encodeURIComponent(terminal) +
					"&source=recent&lines=400",
			),
		);
		assert.doesNotMatch(finalScreen, /AGENT_MUST_NOT_RUN|AGENT_SEND_MUST_NOT_RUN/);
		evidence.push({ step: "release restores agent writes", output: afterRelease.value.output.trim() });
		return evidence;
	} finally {
		await env.cleanup();
	}
}
