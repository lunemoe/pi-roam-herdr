import { RE2JS } from "re2js";

/** A linear-time search over terminal output. Compile once per query and reuse across lines and records. */
export function searchPattern(pattern: string) {
	if (pattern.length > 256) throw new RangeError("Pattern exceeds 256 characters");
	return RE2JS.compile(pattern, RE2JS.CASE_INSENSITIVE | RE2JS.MULTILINE);
}
