// Pure search helpers behind the terminal's find bar: plain case-insensitive matching or linear-time regular
// expressions (`searchPattern`), plus the surrounding output lines shown by the context view.

import { searchPattern } from "./search-pattern.ts";

/** What a search found: matching line indices, and the pattern error when a regular expression is invalid. */
export type FindResult = { readonly hits: readonly number[]; readonly error?: string };

/**
 * Find every line matching `query`. Plain search is a case-insensitive substring; regex mode compiles once with the
 * linear `searchPattern`, so a pathological pattern cannot stall the page. Invalid patterns return no hits and error.
 */
export function findLines(lines: readonly string[], query: string, regex: boolean): FindResult {
	if (!query) return { hits: [] };
	if (!regex) {
		const needle = query.toLowerCase();
		const hits: number[] = [];
		for (let i = 0; i < lines.length; i++) if (lines[i].toLowerCase().includes(needle)) hits.push(i);
		return { hits };
	}
	let matcher: { test: (text: string) => boolean };
	try {
		matcher = searchPattern(query);
	} catch (error) {
		return { hits: [], error: error instanceof Error ? error.message : String(error) };
	}
	const hits: number[] = [];
	for (let i = 0; i < lines.length; i++) if (matcher.test(lines[i])) hits.push(i);
	return { hits };
}

export type ContextLine = { readonly line: number; readonly text: string; readonly match: boolean };

/** Up to `around` lines before and after `line`, clamped to the available log; empty for a missing line. */
export function contextAround(lines: readonly string[], line: number | undefined, around = 2): ContextLine[] {
	if (line === undefined || line < 0 || line >= lines.length) return [];
	const before = Math.max(0, Math.min(around, lines.length));
	const start = Math.max(0, line - before);
	const end = Math.min(lines.length, line + Math.max(0, around) + 1);
	const out: ContextLine[] = [];
	for (let i = start; i < end; i++) out.push({ line: i, text: lines[i], match: i === line });
	return out;
}
