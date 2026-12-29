// File references in plain terminal output, as compilers, test runners and stack traces write them: `src/foo.ts:14:9`,
// `/work/app/src/foo.ts:14:9`, `C:\work\foo.ts(14,9)` and bare absolute paths. URLs (anything with a `scheme://`) are
// never references; neither are `~` paths, times, counts or protocol-relative addresses.

/** One file a text names, and the 1-based line it names when it names one. */
export type FileReference = { readonly path: string; readonly line?: number };

/**
 * A path-like run, then its line (and optional column) after a colon or in parentheses. It starts where no path
 * character is before it (a Windows drive letter and a UNC share included) and ends in a word character.
 */
const CANDIDATE =
	/(?<![\p{L}\p{N}_.~/\\@+-])((?:(?:[A-Za-z]:[\\/]|\\\\[^\\/\s]+[\\/][^\\/\s]+[\\/])?[\p{L}\p{N}_.~/\\@+-]*[\p{L}\p{N}_]))(?::(\d+)(?::\d+)?|\((\d+)(?:,\d+)?\))?/gu;

/** A URL: a scheme, `://`, then everything up to whitespace or a delimiter. Its spans never hold references. */
const URL_SPAN = /(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'`<>)\]}]+/g;

/** What a path holds to be one: a separator or a dot, and a letter (so a time or a count is none). */
const PATH_LIKE = /^(?=.*[./\\])(?=.*\p{L})/u;

/** A full path by either system's spelling (not a protocol-relative address). */
function isAbsolutePath(path: string): boolean {
	if (path.startsWith("//")) return false;
	return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(path);
}

/**
 * The files `text` names, in order: relative paths at a line (`src/foo.ts:14:9`), absolute paths at a line or bare
 * (`/work/foo.ts`, `C:\work\foo.ts`), each with its line when it gives a positive one. URLs are skipped whole.
 */
export function fileReferences(text: string): FileReference[] {
	const plain = text.replace(URL_SPAN, " ");
	const references = new Map<string, FileReference>();
	for (const found of plain.matchAll(CANDIDATE)) {
		const path = found[1];
		// A protocol-relative address (`//host/path`) and a home-relative path (`~/x`) are no machine path here.
		if (path.startsWith("//") || path.startsWith("~")) continue;
		if (!PATH_LIKE.test(path)) continue;
		const lineText = found[2] ?? found[3];
		const line = lineText === undefined ? undefined : Number(lineText);
		if (line !== undefined && (!Number.isSafeInteger(line) || line < 1)) continue;
		// A path with no line is a reference only when full: a bare relative word is too often prose.
		if (line === undefined && !isAbsolutePath(path)) continue;
		references.set(`${path}:${line ?? 0}`, line === undefined ? { path } : { path, line });
	}
	return [...references.values()];
}
