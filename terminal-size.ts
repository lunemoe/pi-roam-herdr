// Pure size math for the read-only live observer: fit a terminal grid to the visible output box using the measured
// character cell of the rendered font. The observer never resizes the real PTY; it only asks Herdr for a view.

/** Bounds the observer route accepts (`observer.ts`): wider screens are kept up to this limit. */
export const MAX_COLS = 400;
export const MAX_ROWS = 160;
/** Useful lower bounds so a tiny box still yields a readable terminal grid. */
export const MIN_COLS = 10;
export const MIN_ROWS = 3;
/** Used before the first layout measurement, or when the box cannot be measured. */
export const FALLBACK_COLS = 240;
export const FALLBACK_ROWS = 48;

export type ObserverSize = { readonly cols: number; readonly rows: number };

function clamp(value: number, min: number, max: number) {
	return Math.max(min, Math.min(max, value));
}

/** Columns and rows that fit in `width` x `height` pixels, or `undefined` for unusable measurements. */
export function observerSize(
	width: number,
	height: number,
	cellWidth: number,
	cellHeight: number,
): ObserverSize | undefined {
	if (![width, height, cellWidth, cellHeight].every((value) => Number.isFinite(value) && value > 0)) return undefined;
	return {
		cols: clamp(Math.floor(width / cellWidth), MIN_COLS, MAX_COLS),
		rows: clamp(Math.floor(height / cellHeight), MIN_ROWS, MAX_ROWS),
	};
}

/** Starting size from the snapshot's row hint when available, otherwise the fallback grid. */
export function fallbackSize(rows?: number): ObserverSize {
	const wanted = rows !== undefined && Number.isFinite(rows) && rows > 0 ? Math.floor(rows) : FALLBACK_ROWS;
	return { cols: FALLBACK_COLS, rows: clamp(wanted, MIN_ROWS, MAX_ROWS) };
}

/** Whether two observer sizes would ask Herdr for the same view. */
export function sameSize(a: ObserverSize | undefined, b: ObserverSize | undefined) {
	return !!a && !!b && a.cols === b.cols && a.rows === b.rows;
}

/** Herdr crops the bottom/right when observing a smaller grid. Keep the prompt and full-width rows visible. */
export function liveSize(
	fitted: ObserverSize | undefined,
	viewport?: { width: number; height: number },
	rows?: number,
): ObserverSize {
	const fallback = fallbackSize(rows);
	const width = viewport && Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : fallback.cols;
	const height = viewport && Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : fallback.rows;
	return {
		cols: Math.min(MAX_COLS, Math.max(fitted?.cols ?? 0, width)),
		rows: Math.min(MAX_ROWS, Math.max(fitted?.rows ?? 0, height, rows ?? 0)),
	};
}
