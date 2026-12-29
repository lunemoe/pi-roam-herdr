// Multi-round real execution in temporary repositories: fail, record evidence, retry still failing,
// fix on a branch, pass and confirm by the owner. Store limits, retention and conversation isolation stay explicit.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import {
	caseStatus,
	compareEvidence,
	MAX_RECHECKS,
	RECHECK_TTL_MS,
	type RecheckCase,
	runEvidence,
} from "../recheck-model.ts";
import { acceptRecheck, deleteRecheck, linkRecheckRun, recordFailure, reopenRecheck } from "../recheck-ops.ts";
import { createRecheck, listRechecks, removeRecheck, updateRecheck } from "../recheck-store.ts";
import { runCommand } from "../runner.ts";
import type { RunInfo } from "../types.ts";

function git(cwd: string, args: string[]) {
	return execFileSync(
		"git",
		["-C", cwd, "-c", "user.name=Recheck Test", "-c", "user.email=test@example.invalid", ...args],
		{
			encoding: "utf8",
			env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
		},
	).trim();
}

async function isolated(t: TestContext) {
	const saved = { TMPDIR: process.env.TMPDIR, PI_HERDR_SESSION: process.env.PI_HERDR_SESSION };
	const base = await mkdtemp(join(tmpdir(), "herdr-recheck-flow-"));
	process.env.TMPDIR = base;
	process.env.PI_HERDR_SESSION = `recheck-${process.pid}`;
	t.after(async () => {
		if (saved.TMPDIR === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = saved.TMPDIR;
		if (saved.PI_HERDR_SESSION === undefined) delete process.env.PI_HERDR_SESSION;
		else process.env.PI_HERDR_SESSION = saved.PI_HERDR_SESSION;
		await rm(base, { recursive: true, force: true });
	});
	return base;
}

async function shellAt(t: TestContext, cwd: string, root: string) {
	const bash = spawn("/bin/bash", ["--noprofile", "--norc"], {
		cwd,
		env: { ...process.env, TERM: "dumb", HISTFILE: "/dev/null" },
	});
	const ended = once(bash, "close");
	bash.stdout.resume();
	bash.stderr.resume();
	t.after(async () => {
		bash.stdin.end("exit\n");
		const timer = setTimeout(() => bash.kill(), 1500);
		await ended;
		clearTimeout(timer);
		await rm(root, { recursive: true, force: true });
	});
	await mkdir(root, { recursive: true, mode: 0o700 });
	const run = (command: string, timeout = 4000) =>
		runCommand(root, command, timeout, async (line) => {
			bash.stdin.write(`${line}\n`);
		});
	return { run };
}

async function history(root: string): Promise<RunInfo[]> {
	return JSON.parse(await readFile(join(root, "history.json"), "utf8")) as RunInfo[];
}

it("links real failed runs to later rechecks across commits, branches and owner confirmation", async (t) => {
	const base = await isolated(t);
	const repo = join(base, "repo");
	await mkdir(join(repo, "src"), { recursive: true });
	git(repo, ["init", "-q", "-b", "main"]);
	await writeFile(
		join(repo, "src", "app.js"),
		"function check() {\n  throw new Error('boom: expected 2');\n}\ncheck();\n",
	);
	git(repo, ["add", "src/app.js"]);
	git(repo, ["commit", "-q", "-m", "initial"]);
	const root = join(base, "shell");
	const { run } = await shellAt(t, repo, root);
	const command = `"${process.execPath}" src/app.js`;
	const scope = { session: "session:flow", conversation: "1" };

	// Round 1: real failing run archived with its Git snapshot.
	const first = await run(command);
	assert.equal(first.exitCode, 1);
	const failed = (await history(root))[0];
	assert.equal(failed.id, first.runId);
	assert.equal(failed.exitCode, 1);
	assert.equal(failed.cwd, repo);
	assert.equal(failed.git?.state, "repo");
	if (failed.git?.state !== "repo") return;
	const firstCommit = failed.git.commit;
	assert.equal(failed.git.branch, "main");
	assert.equal(failed.git.dirty, false);
	assert.match(failed.output, /boom: expected 2/);
	const item = await recordFailure(scope, "sh", failed);
	assert.equal(item.failure.runId, failed.id);
	assert.equal(item.failure.exitCode, 1);
	assert.ok(item.failure.errors.some((line) => line.includes("boom: expected 2")));
	assert.ok(item.failure.locations.length > 0 && item.failure.locations.length <= 4);
	assert.deepEqual(item.failure.locations[0], { path: join(repo, "src", "app.js"), line: 2 });
	assert.ok(item.failure.locations.every((ref) => ref.path.endsWith("/src/app.js")));
	assert.equal(caseStatus(item), "awaiting");
	await assert.rejects(recordFailure(scope, "sh", failed), /already recorded/);

	// Round 2: unrelated commit, still failing. The change is recorded, never called a fix.
	await writeFile(join(repo, "README.md"), "notes\n");
	git(repo, ["add", "README.md"]);
	git(repo, ["commit", "-q", "-m", "unrelated"]);
	const second = await run(command);
	assert.equal(second.exitCode, 1);
	const stillFailing = (await history(root))[0];
	assert.equal(stillFailing.id, second.runId);
	assert.equal(stillFailing.git?.state, "repo");
	assert.notEqual(stillFailing.git?.state === "repo" ? stillFailing.git.commit : null, firstCommit);
	let linked = await linkRecheckRun(scope, item.id, "sh", stillFailing);
	assert.equal(caseStatus(linked), "recheck-failed");
	const failingCheck = linked.checks[0];
	const failingCompare = compareEvidence(linked.failure, failingCheck);
	assert.deepEqual(failingCompare.git, {
		state: "changed",
		worktree: false,
		branch: false,
		commit: true,
		workingTree: false,
	});
	await assert.rejects(acceptRecheck(scope, item.id), /passing latest recheck/);

	// Round 3: fix on a branch and pass. Passing is still not owner acceptance.
	await writeFile(join(repo, "src", "app.js"), "process.stdout.write('ok\\n');\n");
	git(repo, ["checkout", "-q", "-b", "fix/app"]);
	git(repo, ["commit", "-q", "-am", "fix"]);
	const third = await run(command);
	assert.equal(third.exitCode, 0);
	const passing = (await history(root))[0];
	assert.equal(passing.id, third.runId);
	linked = await linkRecheckRun(scope, item.id, "sh", passing);
	assert.equal(caseStatus(linked), "recheck-passed");
	assert.equal(linked.checks.length, 2);
	assert.equal(linked.decision, undefined);
	const passingCompare = compareEvidence(linked.failure, linked.checks[1]);
	assert.deepEqual(passingCompare.git, {
		state: "changed",
		worktree: false,
		branch: true,
		commit: true,
		workingTree: false,
	});
	linked = await acceptRecheck(scope, item.id);
	assert.equal(caseStatus(linked), "accepted");
	assert.equal(linked.decision?.checkRunId, passing.id);

	// A later recheck clears acceptance: the owner must confirm again.
	const fourth = await run(command);
	assert.equal(fourth.exitCode, 0);
	const again = (await history(root))[0];
	linked = await linkRecheckRun(scope, item.id, "sh", again);
	assert.equal(caseStatus(linked), "recheck-passed");
	assert.equal(linked.decision, undefined);
	await assert.rejects(linkRecheckRun(scope, item.id, "sh", again), /already linked/);
	await assert.rejects(linkRecheckRun(scope, item.id, "sh", failed), /original failure/);
	await assert.rejects(
		linkRecheckRun(scope, item.id, "sh", { ...passing, id: "run-earlier", startedAt: 1 }),
		/started after the failure/,
	);
	await assert.rejects(linkRecheckRun(scope, "chk-0000000000000000", "sh", passing), /unavailable/);
	await assert.rejects(acceptRecheck({ session: scope.session, conversation: "other" }, item.id), /unavailable/);
	assert.deepEqual(await listRechecks({ session: scope.session, conversation: "other" }), []);
	await acceptRecheck(scope, item.id);
	const reopened = await reopenRecheck(scope, item.id);
	assert.equal(caseStatus(reopened), "recheck-passed");
	assert.equal(reopened.decision, undefined);
	await deleteRecheck(scope, item.id);
	assert.deepEqual(await listRechecks(scope), []);
});

it("keeps unknown Git state explicit in a non-repository folder and still requires owner confirmation", async (t) => {
	const base = await isolated(t);
	const folder = join(base, "plain");
	await mkdir(folder);
	const root = join(base, "shell-plain");
	const { run } = await shellAt(t, folder, root);
	const scope = { session: "session:plain", conversation: "1" };
	const first = await run("test -f ready");
	assert.equal(first.exitCode, 1);
	const failed = (await history(root))[0];
	assert.deepEqual(failed.git, { state: "unavailable", reason: "not-repo", observedAt: failed.git?.observedAt });
	const item = await recordFailure(scope, "sh", failed);
	assert.equal(item.failure.git?.state, "unavailable");
	assert.equal(item.failure.git?.state === "unavailable" ? item.failure.git.reason : "", "not-repo");
	assert.deepEqual(item.failure.errors, []);
	assert.deepEqual(item.failure.locations, []);
	await writeFile(join(folder, "ready"), "");
	const second = await run("test -f ready");
	assert.equal(second.exitCode, 0);
	const passing = (await history(root))[0];
	const linked = await linkRecheckRun(scope, item.id, "sh", passing);
	assert.equal(caseStatus(linked), "recheck-passed");
	assert.deepEqual(compareEvidence(linked.failure, linked.checks[0]).git, {
		state: "unknown",
		failureReason: "not-repo",
		checkReason: "not-repo",
	});
	const accepted = await acceptRecheck(scope, item.id);
	assert.equal(caseStatus(accepted), "accepted");
});

it("bounds retained records per conversation and purges expired ones", async (t) => {
	await isolated(t);
	const scope = { session: "session:limits", conversation: "1" };
	const evidence = runEvidence(
		{
			id: "run-fail",
			command: "npm test",
			cwd: "/repo",
			startedAt: 1,
			exitCode: 1,
			state: "completed",
			output: "Error: boom",
			skipped: 0,
		},
		"sh",
		10,
	);
	const now = Date.now();
	const make = (n: number, updatedAt = now + n): RecheckCase => ({
		id: `chk-${n.toString(16).padStart(16, "0")}`,
		session: scope.session,
		conversation: scope.conversation,
		shell: "sh",
		createdAt: updatedAt,
		updatedAt,
		failure: evidence,
		checks: [],
	});
	for (let n = 1; n <= MAX_RECHECKS; n += 1) await createRecheck(scope, make(n));
	await assert.rejects(createRecheck(scope, make(MAX_RECHECKS + 1)), /recheck records already retained/);
	assert.equal((await listRechecks(scope)).length, MAX_RECHECKS);
	await removeRecheck(scope, make(1).id);
	assert.equal((await listRechecks(scope)).length, MAX_RECHECKS - 1);
	await assert.rejects(
		updateRecheck(scope, make(1).id, () => {}),
		/unavailable/,
	);
	await assert.rejects(removeRecheck(scope, make(1).id), /unavailable/);

	const oldScope = { session: "session:limits", conversation: "old" };
	await createRecheck(oldScope, make(7, Date.now() - RECHECK_TTL_MS - 1000));
	assert.deepEqual(await listRechecks(oldScope), []);
});
