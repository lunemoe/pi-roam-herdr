// Bounded Git state for a run's launch folder, captured when the run is archived.
// Unknown states are explicit: a missing git, folder or repository is never treated as "no change".

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { GitEvidence, GitUnavailableReason } from "./recheck-model.ts";

const GIT_TIMEOUT_MS = 2000;
const GIT_MAX_BUFFER = 1024 * 1024;

function unavailable(reason: GitUnavailableReason, observedAt: number): GitEvidence {
	return { state: "unavailable", reason, observedAt };
}

/** Drop inherited Git overrides so the snapshot describes the launch folder's own repository. */
function gitEnvironment(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		LC_ALL: "C",
		GIT_OPTIONAL_LOCKS: "0",
		GIT_TERMINAL_PROMPT: "0",
	};
	for (const key of [
		"GIT_DIR",
		"GIT_WORK_TREE",
		"GIT_INDEX_FILE",
		"GIT_OBJECT_DIRECTORY",
		"GIT_ALTERNATE_OBJECT_DIRECTORIES",
		"GIT_COMMON_DIR",
	])
		delete env[key];
	return env;
}

type GitResult = { ok: true; text: string } | { ok: false; reason: GitUnavailableReason };

function runGit(cwd: string, args: string[]): Promise<GitResult> {
	return new Promise((finish) => {
		execFile(
			"git",
			["-C", cwd, ...args],
			{
				cwd,
				env: gitEnvironment(),
				timeout: GIT_TIMEOUT_MS,
				maxBuffer: GIT_MAX_BUFFER,
				encoding: "utf8",
				windowsHide: true,
			},
			(error, stdout) => {
				if (!error) return finish({ ok: true, text: stdout });
				const code = (error as NodeJS.ErrnoException & { killed?: boolean }).code;
				if (code === "ENOENT") return finish({ ok: false, reason: "git-missing" });
				if (code === "ETIMEDOUT" || (error as { killed?: boolean }).killed)
					return finish({ ok: false, reason: "timeout" });
				finish({ ok: false, reason: "failed" });
			},
		);
	});
}

async function hasGitEntry(cwd: string): Promise<boolean> {
	let current = resolve(cwd);
	for (;;) {
		try {
			await stat(join(current, ".git"));
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
		}
		const parent = dirname(current);
		if (parent === current) return false;
		current = parent;
	}
}

/**
 * Observe branch, HEAD commit, worktree root and tracked-file status at `cwd`.
 * File contents are not hashed; a dirty tree's content change stays unverified in comparisons.
 */
export async function captureGit(cwd: string | undefined): Promise<GitEvidence> {
	const observedAt = Date.now();
	if (!cwd) return unavailable("missing-cwd", observedAt);
	const info = await stat(cwd).catch(() => undefined);
	if (!info?.isDirectory()) return unavailable("missing-cwd", observedAt);
	if (!(await hasGitEntry(cwd))) return unavailable("not-repo", observedAt);
	const [top, status] = await Promise.all([
		runGit(cwd, ["rev-parse", "--show-toplevel"]),
		runGit(cwd, ["status", "--porcelain=v2", "--branch", "--untracked-files=no"]),
	]);
	if (!top.ok) return unavailable(top.reason, observedAt);
	if (!status.ok) return unavailable(status.reason, observedAt);
	const reported = top.text.trim();
	if (!reported) return unavailable("failed", observedAt);
	const worktree = await realpath(reported).catch(() => reported);
	let branch: string | null = null;
	let commit: string | null = null;
	const entries: string[] = [];
	for (const line of status.text.split(/\r?\n/)) {
		if (!line) continue;
		if (line.startsWith("# branch.oid ")) {
			const value = line.slice("# branch.oid ".length).trim();
			commit = /^[0-9a-f]{40,64}$/.test(value) ? value : null;
		} else if (line.startsWith("# branch.head ")) {
			const value = line.slice("# branch.head ".length).trim();
			branch = value && value !== "(detached)" ? value : null;
		} else if (!line.startsWith("#")) {
			entries.push(line);
		}
	}
	const statusDigest = createHash("sha256").update(entries.join("\n")).digest("hex").slice(0, 32);
	return {
		state: "repo",
		worktree,
		branch,
		commit,
		dirty: entries.length > 0,
		statusDigest,
		observedAt,
	};
}
