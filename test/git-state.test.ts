// Real Git repositories in temporary folders: capture branch/HEAD/commit/worktree and dirty status in bounded form.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { captureGit } from "../git-state.ts";
import { compareEvidence, runEvidence } from "../recheck-model.ts";
import type { RunInfo } from "../types.ts";

function git(cwd: string, args: string[]) {
	const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
	for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[key];
	return execFileSync(
		"git",
		["-C", cwd, "-c", "user.name=Recheck Test", "-c", "user.email=test@example.invalid", ...args],
		{
			encoding: "utf8",
			env,
		},
	).trim();
}

it("captures repository snapshots for branches, commits, dirty trees, detached HEAD and linked worktrees", async (t) => {
	const base = await mkdtemp(join(tmpdir(), "herdr-git-state-"));
	t.after(async () => {
		await rm(base, { recursive: true, force: true });
	});
	const repo = join(base, "repo");
	await mkdir(repo);
	git(repo, ["init", "-q", "-b", "main"]);
	await writeFile(join(repo, "a.txt"), "one\n");
	git(repo, ["add", "a.txt"]);
	git(repo, ["commit", "-q", "-m", "initial"]);
	const first = await captureGit(repo);
	assert.equal(first.state, "repo");
	if (first.state !== "repo") return;
	assert.equal(first.branch, "main");
	assert.equal(first.commit, git(repo, ["rev-parse", "HEAD"]));
	assert.equal(first.worktree, await realpath(repo));
	assert.equal(first.dirty, false);

	// Uncommitted tracked edits change dirty/status digest but not the commit.
	await writeFile(join(repo, "a.txt"), "two\n");
	const dirty = await captureGit(repo);
	assert.equal(dirty.state, "repo");
	if (dirty.state === "repo") {
		assert.equal(dirty.commit, first.commit);
		assert.equal(dirty.dirty, true);
		assert.notEqual(dirty.statusDigest, first.statusDigest);
	}
	await writeFile(join(repo, "a.txt"), "one\n");

	// A new commit on a branch is reported factually.
	git(repo, ["checkout", "-q", "-b", "fix/a"]);
	await writeFile(join(repo, "a.txt"), "fixed\n");
	git(repo, ["commit", "-q", "-am", "fix"]);
	const fixed = await captureGit(repo);
	assert.equal(fixed.state, "repo");
	if (fixed.state === "repo") {
		assert.equal(fixed.branch, "fix/a");
		assert.notEqual(fixed.commit, first.commit);
		assert.equal(fixed.dirty, false);
	}
	const failure = runEvidence(
		{
			id: "run-fail",
			command: "npm test",
			cwd: repo,
			startedAt: 1,
			exitCode: 1,
			state: "completed",
			output: "",
			skipped: 0,
			git: first,
		} satisfies RunInfo,
		"sh",
		10,
	);
	const check = runEvidence(
		{
			id: "run-pass",
			command: "npm test",
			cwd: repo,
			startedAt: 2,
			exitCode: 0,
			state: "completed",
			output: "",
			skipped: 0,
			git: fixed,
		} satisfies RunInfo,
		"sh",
		20,
	);
	const comparison = compareEvidence(failure, check);
	assert.equal(comparison.cwdChanged, false);
	assert.deepEqual(comparison.git, {
		state: "changed",
		worktree: false,
		branch: true,
		commit: true,
		workingTree: false,
	});

	// A linked worktree is recorded with its own path.
	const linked = join(base, "linked");
	git(repo, ["worktree", "add", "-q", "-b", "linked/b", linked]);
	const worktree = await captureGit(linked);
	assert.equal(worktree.state, "repo");
	if (worktree.state === "repo") {
		assert.equal(worktree.worktree, await realpath(linked));
		assert.equal(worktree.branch, "linked/b");
		assert.notEqual(worktree.worktree, first.worktree);
	}

	if (worktree.state === "repo" && fixed.state === "repo") {
		const linkedEvidence = runEvidence(
			{
				id: "run-linked",
				command: "npm test",
				cwd: linked,
				startedAt: 3,
				exitCode: 0,
				state: "completed",
				output: "",
				skipped: 0,
				git: worktree,
			} satisfies RunInfo,
			"sh",
			30,
		);
		const fixedEvidence = runEvidence(
			{
				id: "run-fixed",
				command: "npm test",
				cwd: repo,
				startedAt: 2,
				exitCode: 0,
				state: "completed",
				output: "",
				skipped: 0,
				git: fixed,
			} satisfies RunInfo,
			"sh",
			20,
		);
		assert.deepEqual(compareEvidence(fixedEvidence, linkedEvidence), {
			cwdChanged: true,
			git: { state: "changed", worktree: true, branch: true, commit: false, workingTree: false },
		});
	}

	// Detached HEAD has no branch name but keeps its commit.
	git(repo, ["checkout", "-q", "--detach"]);
	const detached = await captureGit(repo);
	assert.equal(detached.state, "repo");
	if (detached.state === "repo") {
		assert.equal(detached.branch, null);
		assert.equal(detached.commit, git(repo, ["rev-parse", "HEAD"]));
		const detachedEvidence = runEvidence(
			{
				id: "run-detached",
				command: "npm test",
				cwd: repo,
				startedAt: 4,
				exitCode: 0,
				state: "completed",
				output: "",
				skipped: 0,
				git: detached,
			} satisfies RunInfo,
			"sh",
			40,
		);
		assert.deepEqual(compareEvidence(failure, detachedEvidence).git, {
			state: "changed",
			worktree: false,
			branch: true,
			commit: true,
			workingTree: false,
		});
	}

	// Inherited Git overrides must not redirect the snapshot.
	process.env.GIT_DIR = join(base, "nowhere");
	try {
		const isolated = await captureGit(repo);
		assert.equal(isolated.state, "repo");
		assert.equal(isolated.state === "repo" ? isolated.commit : null, git(repo, ["rev-parse", "HEAD"]));
	} finally {
		delete process.env.GIT_DIR;
	}
});

it("reports missing folders and non-repositories as explicit unavailable states", async (t) => {
	const base = await mkdtemp(join(tmpdir(), "herdr-git-none-"));
	t.after(async () => {
		await rm(base, { recursive: true, force: true });
	});
	const plain = join(base, "plain");
	await mkdir(plain);
	const notRepo = await captureGit(plain);
	assert.equal(notRepo.state, "unavailable");
	assert.equal(notRepo.state === "unavailable" ? notRepo.reason : "", "not-repo");
	const missing = await captureGit(join(base, "gone"));
	assert.equal(missing.state === "unavailable" ? missing.reason : "", "missing-cwd");
	const absent = await captureGit(undefined);
	assert.equal(absent.state === "unavailable" ? absent.reason : "", "missing-cwd");
});
