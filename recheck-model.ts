// Shared, browser-safe model for linking a failed local run to later verifications in the same conversation.
// A passing recheck is evidence only: only the owner confirms that the original problem is resolved.

import { fileReferences } from "./output-path.ts";
import type { RunInfo } from "./types.ts";

/** Retained cases per conversation. */
export const MAX_RECHECKS = 32;
/** Linked verification runs per case. */
export const MAX_RECHECK_CHECKS = 8;
/** Key error lines kept as failure evidence. */
export const MAX_RECHECK_ERRORS = 5;
/** Location links kept per run, only from explicit path:line output. */
export const MAX_RECHECK_LOCATIONS = 4;
/** Command text kept per evidence record. */
export const MAX_RECHECK_COMMAND = 4096;
/** Cases older than this since their last change are deleted. */
export const RECHECK_TTL_MS = 30 * 86_400_000;
export const RECHECK_ID = /^chk-[a-f0-9]{16}$/;

export type GitUnavailableReason = "missing-cwd" | "not-repo" | "git-missing" | "timeout" | "failed" | "not-recorded";

/** Git state observed when a run was archived, or why it could not be recorded. */
export type GitEvidence =
	| {
			state: "repo";
			worktree: string;
			branch: string | null;
			commit: string | null;
			dirty: boolean;
			/** Hash of the tracked-file status list; file contents are never compared. */
			statusDigest: string;
			observedAt: number;
	  }
	| {
			state: "unavailable";
			reason: GitUnavailableReason;
			observedAt: number;
	  };

const REASONS: ReadonlySet<string> = new Set([
	"missing-cwd",
	"not-repo",
	"git-missing",
	"timeout",
	"failed",
	"not-recorded",
]);

export function parseGitEvidence(value: unknown): GitEvidence | undefined {
	if (!value || typeof value !== "object") return undefined;
	const g = value as Record<string, unknown>;
	if (typeof g.observedAt !== "number" || !Number.isFinite(g.observedAt)) return undefined;
	if (g.state === "repo") {
		if (
			typeof g.worktree !== "string" ||
			!g.worktree ||
			typeof g.dirty !== "boolean" ||
			typeof g.statusDigest !== "string"
		)
			return undefined;
		const branch = typeof g.branch === "string" && g.branch ? g.branch : null;
		const commit = typeof g.commit === "string" && /^[0-9a-f]{7,64}$/.test(g.commit) ? g.commit : null;
		return {
			state: "repo",
			worktree: g.worktree,
			branch,
			commit,
			dirty: g.dirty,
			statusDigest: g.statusDigest,
			observedAt: g.observedAt,
		};
	}
	if (g.state === "unavailable" && typeof g.reason === "string" && REASONS.has(g.reason))
		return { state: "unavailable", reason: g.reason as GitUnavailableReason, observedAt: g.observedAt };
	return undefined;
}

export type ErrorLocation = { path: string; line: number };

/** Bounded evidence of one run; full output is never copied into the ledger. */
export type RunEvidence = {
	runId: string;
	shell: string;
	command: string;
	cwd?: string;
	exitCode: number;
	state: RunInfo["state"];
	startedAt: number;
	finishedAt?: number;
	git?: GitEvidence;
	errors: string[];
	/** Only references that named a line in error output. */
	locations: ErrorLocation[];
};

export type RecheckCheck = RunEvidence & { linkedAt: number };

export type RecheckDecision = { kind: "accepted"; at: number; checkRunId: string };

export type RecheckCase = {
	id: string;
	session: string;
	conversation: string;
	shell: string;
	createdAt: number;
	updatedAt: number;
	failure: RunEvidence;
	checks: RecheckCheck[];
	decision?: RecheckDecision;
};

const STACK_LINE = /^\s*at\s+.+:\d+(?::\d+)?\)?\s*$/;
const INTERNAL_FRAME = /\(node:|\bat node:|node:internal\//;
const ERROR_LINE =
	/(?:\berror\b|\bfail(?:ed|ure|s)?\b|\bexception\b|\bpanic\b|\bAssertionError\b|\bENOENT\b|\bEACCES\b|\bTS\d{4}\b|\bnot found\b|\bCannot find\b|\brefused\b|\btimed? out\b|^\s*[✗×✘])/i;

/** Last key error lines of a run's kept output, with stack frames last. Bounded per line. */
export function keyErrors(output: string): string[] {
	const lines = output
		.split(/\r?\n/)
		.map((line) => line.trimEnd())
		.filter((line) => line.trim() !== "");
	if (lines.length === 0) return [];
	const matched = lines
		.map((line, index) => ({ line, index }))
		.filter(({ line }) => ERROR_LINE.test(line) || STACK_LINE.test(line));
	let picked: { line: string; index: number }[];
	if (matched.length === 0) picked = lines.map((line, index) => ({ line, index })).slice(-3);
	else {
		const primary = matched.filter(({ line }) => !STACK_LINE.test(line)).slice(-3);
		const stack = matched.filter(({ line }) => STACK_LINE.test(line) && !INTERNAL_FRAME.test(line));
		const anchor = primary[0]?.index ?? -1;
		const after = stack.filter((frame) => frame.index > anchor).slice(0, 2);
		const frames = after.length > 0 ? after : stack.slice(-2);
		picked = [...primary, ...frames].sort((a, b) => a.index - b.index).slice(-MAX_RECHECK_ERRORS);
	}
	return picked.map(({ line }) => (line.length > 240 ? `${line.slice(0, 237)}…` : line));
}

/** Location links found in key error lines; a reference without an explicit line is ignored. */
export function errorLocations(errors: readonly string[]): ErrorLocation[] {
	const seen = new Set<string>();
	const out: ErrorLocation[] = [];
	for (const line of errors) {
		if (INTERNAL_FRAME.test(line)) continue;
		for (const ref of fileReferences(line)) {
			if (ref.line === undefined) continue;
			const key = `${ref.path}:${ref.line}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push({ path: ref.path, line: ref.line });
			if (out.length >= MAX_RECHECK_LOCATIONS) return out;
		}
	}
	return out;
}

/** Evidence for one confirmed run. Missing git snapshots stay explicitly unavailable. */
export function runEvidence(run: RunInfo, shell: string, at: number): RunEvidence {
	if (run.exitCode === null) throw new Error("herdr: run has no confirmed exit code");
	const errors = keyErrors(run.output);
	const command =
		run.command.length > MAX_RECHECK_COMMAND ? `${run.command.slice(0, MAX_RECHECK_COMMAND - 1)}…` : run.command;
	return {
		runId: run.id,
		shell,
		command,
		...(run.cwd ? { cwd: run.cwd } : {}),
		exitCode: run.exitCode,
		state: run.state,
		startedAt: run.startedAt,
		...(run.finishedAt === undefined ? {} : { finishedAt: run.finishedAt }),
		git: run.git ?? { state: "unavailable", reason: "not-recorded", observedAt: at },
		errors,
		locations: errorLocations(errors),
	};
}

export type GitComparison =
	| { state: "unknown"; failureReason: string | null; checkReason: string | null }
	| { state: "same"; dirty: boolean; contentUnverified: boolean }
	| {
			state: "changed";
			worktree: boolean;
			branch: boolean;
			commit: boolean;
			workingTree: boolean;
	  };

export type EvidenceComparison = { cwdChanged: boolean; git: GitComparison };

/** Compare two recorded snapshots factually; unknown states are never reported as a fix. */
export function compareEvidence(failure: RunEvidence, check: RunEvidence): EvidenceComparison {
	const cwdChanged = (failure.cwd ?? undefined) !== (check.cwd ?? undefined);
	const a = failure.git;
	const b = check.git;
	if (!a || !b || a.state !== "repo" || b.state !== "repo") {
		return {
			cwdChanged,
			git: {
				state: "unknown",
				failureReason: !a ? "not-recorded" : a.state === "repo" ? null : a.reason,
				checkReason: !b ? "not-recorded" : b.state === "repo" ? null : b.reason,
			},
		};
	}
	const worktree = a.worktree !== b.worktree;
	const branch = a.branch !== b.branch;
	const commit = a.commit !== b.commit;
	const workingTree = a.dirty !== b.dirty || a.statusDigest !== b.statusDigest;
	if (!worktree && !branch && !commit && !workingTree)
		return { cwdChanged, git: { state: "same", dirty: a.dirty, contentUnverified: a.dirty || b.dirty } };
	return { cwdChanged, git: { state: "changed", worktree, branch, commit, workingTree } };
}

export type RecheckStatus = "awaiting" | "recheck-passed" | "recheck-failed" | "accepted";

/** Acceptance is valid only for the latest linked check and is never derived from a passing exit code alone. */
export function caseStatus(item: RecheckCase): RecheckStatus {
	const last = item.checks.at(-1);
	if (item.decision?.kind === "accepted" && last && item.decision.checkRunId === last.runId) return "accepted";
	if (!last) return "awaiting";
	return last.exitCode === 0 ? "recheck-passed" : "recheck-failed";
}

/** Whether a run can be offered as a later recheck for a case. */
export function linkCandidate(item: RecheckCase, run: RunInfo): boolean {
	if (run.exitCode === null) return false;
	if (run.id === item.failure.runId) return false;
	if (run.startedAt < item.failure.startedAt) return false;
	return !item.checks.some((check) => check.runId === run.id);
}

/** Keep only well-formed cases from the owner route. Unknown git fields stay absent, never guessed. */
export function parseCases(value: unknown): RecheckCase[] {
	if (!Array.isArray(value)) return [];
	const out: RecheckCase[] = [];
	for (const raw of value) {
		if (!raw || typeof raw !== "object") continue;
		const item = raw as Record<string, unknown>;
		if (
			typeof item.id !== "string" ||
			!RECHECK_ID.test(item.id) ||
			typeof item.session !== "string" ||
			typeof item.conversation !== "string" ||
			typeof item.shell !== "string" ||
			typeof item.createdAt !== "number" ||
			typeof item.updatedAt !== "number"
		)
			continue;
		const failure = parseEvidence(item.failure);
		if (!failure) continue;
		if (!Array.isArray(item.checks)) continue;
		const checks: RecheckCheck[] = [];
		for (const check of item.checks) {
			const evidence = parseEvidence(check);
			if (!evidence || typeof (check as Record<string, unknown>).linkedAt !== "number") continue;
			checks.push({ ...evidence, linkedAt: (check as Record<string, unknown>).linkedAt as number });
		}
		const decisionRaw = item.decision as Record<string, unknown> | undefined;
		const decision =
			decisionRaw &&
			decisionRaw.kind === "accepted" &&
			typeof decisionRaw.at === "number" &&
			typeof decisionRaw.checkRunId === "string"
				? { kind: "accepted" as const, at: decisionRaw.at, checkRunId: decisionRaw.checkRunId }
				: undefined;
		out.push({
			id: item.id,
			session: item.session,
			conversation: item.conversation,
			shell: item.shell,
			createdAt: item.createdAt,
			updatedAt: item.updatedAt,
			failure,
			checks,
			...(decision ? { decision } : {}),
		});
	}
	return out;
}

function parseEvidence(value: unknown): RunEvidence | undefined {
	if (!value || typeof value !== "object") return undefined;
	const e = value as Record<string, unknown>;
	if (
		typeof e.runId !== "string" ||
		typeof e.shell !== "string" ||
		typeof e.command !== "string" ||
		e.command.length > MAX_RECHECK_COMMAND + 1 ||
		typeof e.exitCode !== "number" ||
		typeof e.state !== "string" ||
		typeof e.startedAt !== "number"
	)
		return undefined;
	const git = parseGitEvidence(e.git);
	const errors = Array.isArray(e.errors)
		? e.errors.filter((line): line is string => typeof line === "string").slice(0, MAX_RECHECK_ERRORS)
		: [];
	const locations: ErrorLocation[] = [];
	if (Array.isArray(e.locations))
		for (const loc of e.locations) {
			if (!loc || typeof loc !== "object") continue;
			const l = loc as Record<string, unknown>;
			if (typeof l.path !== "string" || typeof l.line !== "number" || !Number.isSafeInteger(l.line) || l.line < 1)
				continue;
			locations.push({ path: l.path, line: l.line });
			if (locations.length >= MAX_RECHECK_LOCATIONS) break;
		}
	return {
		runId: e.runId,
		shell: e.shell,
		command: e.command,
		...(typeof e.cwd === "string" && e.cwd.startsWith("/") ? { cwd: e.cwd } : {}),
		exitCode: e.exitCode,
		state: e.state as RunInfo["state"],
		startedAt: e.startedAt,
		...(typeof e.finishedAt === "number" ? { finishedAt: e.finishedAt } : {}),
		...(git ? { git } : {}),
		errors,
		locations,
	};
}
