// Pure matching logic behind the command history filter: explicit exit-code tokens, plain word search, linear-time
// regular expressions (`searchPattern`), and the surrounding output lines of a match for the context view.

import { searchPattern } from "./search-pattern.ts";
import type { RunInfo } from "./types.ts";

/** An explicit `exit:1` or `退出码:1` token: always compared with the run's real exit status. */
const CODE_TOKEN = /(?:^|\s)(?:exit|退出码)[:：](\d+)(?=\s|$)/gi;

/** A reusable predicate over text; compiled once per query, not per line. */
export type Matcher = { readonly test: (text: string) => boolean };

/** One line of a run's output shown around a match. */
export type ContextLine = { readonly text: string; readonly match: boolean };

/** What one run can be found by: its command, kept output, folder and exit code. */
export function searchable(run: RunInfo) {
	const parts = [run.command, run.output, run.cwd ?? ""];
	if (run.exitCode !== null) parts.push(`${run.exitCode}`, `exit ${run.exitCode}`);
	return parts.join("\n");
}

/** Pull the explicit exit-code tokens out of the query and keep the rest together (spaces included for regexes). */
export function splitQuery(raw: string) {
	const codes: number[] = [];
	const rest = raw
		.replace(CODE_TOKEN, (_, code: string) => {
			codes.push(Number(code));
			return " ";
		})
		.trim();
	return { codes, rest };
}

/**
 * Compile the query text: plain mode matches every word (case-insensitive substring); regex mode uses the linear
 * `searchPattern`, already case-insensitive and multiline. Invalid or over-long patterns report `error` and leave
 * `matcher` undefined, so the list stays readable.
 */
export function compileQuery(regex: boolean, pattern: string): { matcher?: Matcher; error?: string } {
	if (!pattern) return {};
	if (!regex) {
		const words = pattern.toLowerCase().split(/\s+/).filter(Boolean);
		return { matcher: { test: (text) => words.every((word) => text.toLowerCase().includes(word)) } };
	}
	try {
		const compiled = searchPattern(pattern);
		return { matcher: { test: (text) => compiled.test(text) } };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

/** Whether one run passes the failed-only toggle, the explicit exit codes and the compiled text matcher. */
export function runMatches(
	run: RunInfo,
	options: {
		readonly failedOnly: boolean;
		readonly isFailed: (run: RunInfo) => boolean;
		readonly codes: readonly number[];
		readonly matcher?: Matcher;
	},
) {
	if (options.failedOnly && !options.isFailed(run)) return false;
	if (!options.codes.every((code) => run.exitCode === code)) return false;
	return !options.matcher || options.matcher.test(searchable(run));
}

/** Up to `around` output lines before and after the first matching line; nothing when no line matches. */
export function contextLines(run: RunInfo, matcher: Matcher | undefined, around = 2): ContextLine[] {
	if (!matcher) return [];
	const lines = run.output.replace(/\r\n/g, "\n").split("\n");
	const at = lines.findIndex((line) => matcher.test(line));
	if (at < 0) return [];
	const start = Math.max(0, at - around);
	const end = Math.min(lines.length, at + around + 1);
	return lines.slice(start, end).map((text, index) => ({ text, match: start + index === at }));
}
