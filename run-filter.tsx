import { CloseIcon, ErrorIcon, SearchIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { failedRun as isFailedRun } from "./activity.tsx";
import { runFilterMessages } from "./filter-messages.ts";
import s from "./run-filter.module.css";
import type { RunInfo } from "./types.ts";

/** What one run can be found by: its command, kept output, folder and exit code. */
function searchable(run: RunInfo) {
	const parts = [run.command, run.output, run.cwd ?? ""];
	if (run.exitCode !== null) parts.push(`${run.exitCode}`, `exit ${run.exitCode}`);
	return parts.join("\n").toLowerCase();
}

export type RunFilter = {
	readonly filtered: RunInfo[];
	readonly controls: ReactNode;
	/** True while a search text or the failed-only toggle narrows the list. */
	readonly active: boolean;
	/** Turn off the search and the failed-only toggle. */
	readonly clear: () => void;
};

/**
 * Optional search and failed-only filter for the open command history. The controls stay compact: a search button
 * that opens the input and a failed count button; both are only shown by the host when the history is open.
 */
export function useRunFilter(runs: RunInfo[]): RunFilter {
	const { t } = useMessages(runFilterMessages);
	const [query, setQuery] = useState("");
	const [searchOpen, setSearchOpen] = useState(false);
	const [failedOnly, setFailedOnly] = useState(false);
	const input = useRef<HTMLInputElement>(null);
	const toggle = useRef<HTMLButtonElement>(null);
	const composing = useRef(false);
	const refocus = useRef(false);

	useEffect(() => {
		if (searchOpen) input.current?.focus();
		else if (refocus.current) {
			refocus.current = false;
			toggle.current?.focus();
		}
	}, [searchOpen]);

	const cancel = useCallback(() => {
		refocus.current = true;
		setQuery("");
		setSearchOpen(false);
	}, []);

	const clear = useCallback(() => {
		setQuery("");
		setFailedOnly(false);
		if (searchOpen) {
			refocus.current = true;
			setSearchOpen(false);
		}
	}, [searchOpen]);

	const failedCount = useMemo(() => runs.filter(isFailedRun).length, [runs]);
	const filtered = useMemo(() => {
		// Explicit exit filters use the actual status. Plain numbers still match arbitrary output.
		const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
		const codes = tokens.filter((token) => /^(?:exit|退出码)[:：]\d+$/.test(token));
		const words = tokens.filter((token) => !codes.includes(token));
		return runs.filter((run) => {
			if (failedOnly && !isFailedRun(run)) return false;
			if (!codes.every((token) => run.exitCode === Number(token.split(/[:：]/)[1]))) return false;
			if (!words.length) return true;
			const text = searchable(run);
			return words.every((token) => text.includes(token));
		});
	}, [runs, query, failedOnly]);

	const active = failedOnly || query.trim() !== "";
	const empty = active && filtered.length === 0;
	const controls = (
		<div className={s.controls} data-active={active || undefined}>
			{searchOpen ? (
				<div className={s.search}>
					<SearchIcon />
					<input
						ref={input}
						type="search"
						value={query}
						placeholder={t("searchPlaceholder")}
						aria-label={t("searchPlaceholder")}
						autoComplete="off"
						spellCheck={false}
						enterKeyHint="search"
						onChange={(event) => setQuery(event.target.value)}
						onCompositionStart={() => {
							composing.current = true;
						}}
						onCompositionEnd={() => {
							composing.current = false;
						}}
						onKeyDown={(event) => {
							if (event.key !== "Escape") return;
							// Escape during an IME composition cancels the composition, not the search.
							if (composing.current || event.nativeEvent.isComposing) return;
							event.preventDefault();
							event.stopPropagation();
							cancel();
						}}
					/>
					<button
						type="button"
						className={s.cancel}
						aria-label={t("closeSearch")}
						title={t("closeSearch")}
						onClick={cancel}
					>
						<CloseIcon />
					</button>
				</div>
			) : (
				<button
					ref={toggle}
					type="button"
					className={s.toggle}
					aria-label={t("search")}
					title={t("search")}
					onClick={() => setSearchOpen(true)}
				>
					<SearchIcon />
				</button>
			)}
			<button
				type="button"
				className={s.failed}
				aria-pressed={failedOnly}
				aria-label={t("failed", failedCount)}
				title={failedOnly ? t("showAll") : t("onlyFailed")}
				disabled={failedCount === 0 && !failedOnly}
				onClick={() => setFailedOnly(!failedOnly)}
			>
				<ErrorIcon />
				<span>{failedCount}</span>
			</button>
			{empty && (
				<>
					<output className={s.note}>{t("noMatches")}</output>
					<button type="button" className={s.clear} onClick={clear}>
						{t("clearFilter")}
					</button>
				</>
			)}
		</div>
	);

	return { filtered, controls, active, clear };
}
