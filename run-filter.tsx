import {
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	CloseIcon,
	ErrorIcon,
	SearchIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { failedRun as isFailedRun } from "./activity.tsx";
import { runFilterMessages } from "./filter-messages.ts";
import s from "./run-filter.module.css";
import { compileQuery, contextLines, type Matcher, runMatches, splitQuery } from "./run-filter-search.ts";
import type { RunInfo } from "./types.ts";

export type RunFilter = {
	readonly filtered: RunInfo[];
	readonly controls: ReactNode;
	/** True while a search text or the failed-only toggle narrows the list. */
	readonly active: boolean;
	/** Turn off the search and the failed-only toggle. */
	readonly clear: () => void;
	/** The run the current match points at (the first match until stepped), when a text search narrows the list. */
	readonly current?: RunInfo;
	/** Zero-based position of `current` among the shown runs. */
	readonly currentIndex: number;
	/** Number of runs the text search matched. */
	readonly matches: number;
	/** The compiled text matcher, for hosts that want to highlight or extract match context. */
	readonly matcher?: Matcher;
	/** Why a regular expression was rejected; the list then only applies exit codes and the failed-only toggle. */
	readonly error?: string;
};

/**
 * Optional search and failed-only filter for the open command history. The controls stay compact: a search button
 * that opens the input, a regular-expression switch, previous/next match stepping with a context view, and a
 * failed count button; all are only shown by the host when the history is open. Takes no required parameters beyond
 * the runs list; every extra field is derived inside.
 */
export function useRunFilter(runs: RunInfo[]): RunFilter {
	const { t } = useMessages(runFilterMessages);
	const [query, setQuery] = useState("");
	const [regex, setRegex] = useState(false);
	const [searchOpen, setSearchOpen] = useState(false);
	const [failedOnly, setFailedOnly] = useState(false);
	const [index, setIndex] = useState(0);
	const [contextOpen, setContextOpen] = useState(false);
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
		setIndex(0);
		setContextOpen(false);
		setSearchOpen(false);
	}, []);

	const clear = useCallback(() => {
		setQuery("");
		setIndex(0);
		setContextOpen(false);
		setFailedOnly(false);
		if (searchOpen) {
			refocus.current = true;
			setSearchOpen(false);
		}
	}, [searchOpen]);

	const failedCount = useMemo(() => runs.filter(isFailedRun).length, [runs]);
	const { codes, rest } = useMemo(() => splitQuery(query), [query]);
	const compiled = useMemo(() => compileQuery(regex, rest), [regex, rest]);
	const filtered = useMemo(
		() =>
			runs.filter((run) => runMatches(run, { failedOnly, isFailed: isFailedRun, codes, matcher: compiled.matcher })),
		[runs, failedOnly, codes, compiled.matcher],
	);
	// Matches in the list the host shows: when a linked run is not part of it, the host still lists only matches.
	const matches = compiled.matcher ? filtered.length : 0;
	const currentIndex = matches ? Math.min(index, matches - 1) : 0;
	const current = matches ? filtered[currentIndex] : undefined;
	const step = (by: number) => {
		if (!matches) return;
		setIndex((currentIndex + by + matches) % matches);
	};
	const contextRows = useMemo(
		() => (contextOpen && current ? contextLines(current, compiled.matcher) : []),
		[contextOpen, current, compiled.matcher],
	);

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
						aria-invalid={compiled.error ? true : undefined}
						autoComplete="off"
						spellCheck={false}
						enterKeyHint="search"
						onChange={(event) => {
							setQuery(event.target.value);
							setIndex(0);
						}}
						onCompositionStart={() => {
							composing.current = true;
						}}
						onCompositionEnd={() => {
							composing.current = false;
						}}
						onKeyDown={(event) => {
							if (event.key === "Escape") {
								// Escape during an IME composition cancels the composition, not the search.
								if (composing.current || event.nativeEvent.isComposing) return;
								event.preventDefault();
								event.stopPropagation();
								cancel();
								return;
							}
							if (event.key !== "Enter" || composing.current || event.nativeEvent.isComposing) return;
							if (!matches) return;
							event.preventDefault();
							step(event.shiftKey ? -1 : 1);
						}}
					/>
					<button
						type="button"
						className={s.regex}
						aria-pressed={regex}
						aria-label={t("regex")}
						title={t("regex")}
						onClick={() => {
							setRegex(!regex);
							setIndex(0);
						}}
					>
						.*
					</button>
					{matches > 0 && (
						<>
							<span className={s.position} aria-live="polite">
								{currentIndex + 1}/{matches}
							</span>
							<button
								type="button"
								className={s.step}
								aria-label={t("previousMatch")}
								title={t("previousMatch")}
								onClick={() => step(-1)}
							>
								<ArrowUpwardIcon />
							</button>
							<button
								type="button"
								className={s.step}
								aria-label={t("nextMatch")}
								title={t("nextMatch")}
								onClick={() => step(1)}
							>
								<ArrowDownwardIcon />
							</button>
						</>
					)}
					{matches > 0 && (
						<button
							type="button"
							className={s.contextToggle}
							aria-pressed={contextOpen}
							title={contextOpen ? t("hideContext") : t("context")}
							onClick={() => setContextOpen(!contextOpen)}
						>
							{t(contextOpen ? "hideContext" : "context")}
						</button>
					)}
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
				onClick={() => {
					setFailedOnly(!failedOnly);
					setIndex(0);
				}}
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
			{compiled.error && (
				<output className={s.error} role="alert">
					{t("invalidRegex")}
				</output>
			)}
			{contextOpen && current && (
				<section className={s.context} aria-label={t("contextTitle")}>
					<code className={s.contextCommand}>{current.command.split("\n")[0]}</code>
					{contextRows.length > 0 ? (
						<pre>
							{contextRows.map((line, i) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: context rows are window slices of one output
								<span key={i} data-match={line.match || undefined}>
									{line.text}
									{line.text === "" ? " " : ""}
									{i < contextRows.length - 1 ? "\n" : ""}
								</span>
							))}
						</pre>
					) : (
						<p className={s.note}>{t("contextNoOutput")}</p>
					)}
				</section>
			)}
		</div>
	);

	return {
		filtered,
		controls,
		active,
		clear,
		current,
		currentIndex,
		matches,
		matcher: compiled.matcher,
		error: compiled.error,
	};
}
