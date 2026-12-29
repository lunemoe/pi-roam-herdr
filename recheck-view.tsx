// Owner view of failure evidence and linked rechecks inside the command history. Read-only towards Herdr:
// recording, linking, confirming and removing only change this conversation's private ledger.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMemo, useState } from "react";
import { messages } from "./messages.ts";
import { RECHECK_PATH } from "./paths.ts";
import { recheckMessages } from "./recheck-messages.ts";
import {
	caseStatus,
	compareEvidence,
	type GitEvidence,
	linkCandidate,
	parseCases,
	type RecheckCase,
	type RecheckStatus,
	type RunEvidence,
} from "./recheck-model.ts";
import s from "./run-history.module.css";
import type { RunInfo } from "./types.ts";
import { postJson, usePoll } from "./use-poll.ts";

type Act = (payload: Record<string, unknown>) => Promise<void>;

/** Load the conversation's recheck records and apply owner actions against the owner-only route. */
export function useRechecks(session: string | undefined, conversation: string | undefined, visible: boolean) {
	const address =
		session && conversation
			? `${RECHECK_PATH}?session=${encodeURIComponent(session)}&conversation=${encodeURIComponent(conversation)}`
			: "";
	const { body, refresh } = usePoll(address, 5000, visible && !!address);
	const cases = useMemo(() => parseCases(body?.cases), [body]);
	const [busy, setBusy] = useState("");
	const [error, setError] = useState("");
	async function act(payload: Record<string, unknown>) {
		if (!session || !conversation) return;
		setBusy(String(payload.action ?? ""));
		try {
			await postJson(RECHECK_PATH, { ...payload, session, conversation }, AbortSignal.timeout(15_000));
			setError("");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy("");
			refresh.current();
		}
	}
	return { cases, act, busy, error };
}

function shortPath(path: string | undefined) {
	if (!path) return "";
	const parts = path.split("/").filter(Boolean);
	if (parts.length === 0) return "/";
	return parts.length <= 2 ? parts.join("/") : `…/${parts.slice(-2).join("/")}`;
}

function firstLine(command: string) {
	const line = command.replaceAll("\r\n", "\n").trim().split("\n")[0] ?? "";
	return line.length > 120 ? `${line.slice(0, 117)}…` : line;
}

function repo(git: GitEvidence | undefined) {
	return git?.state === "repo" ? git : undefined;
}

function gitBranch(t: (key: "detached") => string, git: GitEvidence | undefined) {
	const r = repo(git);
	return r ? (r.branch ?? t("detached")) : "?";
}

function gitCommit(t: (key: "noCommit") => string, git: GitEvidence | undefined) {
	const r = repo(git);
	return r ? (r.commit ? r.commit.slice(0, 7) : t("noCommit")) : "?";
}

function GitLine({ git }: { git: GitEvidence | undefined }) {
	const { t } = useMessages(recheckMessages);
	if (!git || git.state !== "repo")
		return (
			<span className={s.gitUnavailable} data-git="unavailable">
				{t("gitUnavailable", t("gitReason", git?.reason ?? "not-recorded"))}
			</span>
		);
	return (
		<span className={s.gitInfo} data-git="repo" title={git.worktree}>
			<code>
				{git.branch ?? t("detached")}@{git.commit ? git.commit.slice(0, 7) : t("noCommit")}
			</code>
			<span>{git.dirty ? t("dirty") : t("clean")}</span>
			<span className={s.path} title={git.worktree}>
				{shortPath(git.worktree)}
			</span>
		</span>
	);
}

function EvidenceLines({
	evidence,
	openFile,
}: {
	evidence: RunEvidence;
	openFile?: (path: string, line?: number, origin?: Element) => void;
}) {
	if (evidence.errors.length === 0 && evidence.locations.length === 0) return null;
	return (
		<>
			{evidence.errors.length > 0 && (
				<ul className={s.errorLines}>
					{evidence.errors.map((line, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: error lines are kept in order without identity
						<li key={index}>
							<code>{line}</code>
						</li>
					))}
				</ul>
			)}
			{evidence.locations.length > 0 && (
				<div className={s.files}>
					{evidence.locations.map(({ path, line }) => {
						const full = path.startsWith("/")
							? path
							: evidence.cwd
								? `${evidence.cwd.replace(/\/$/, "")}/${path}`
								: undefined;
						if (!full) return null;
						const label = `${path.split("/").at(-1)}:${line}`;
						return openFile ? (
							<button
								key={`${path}:${line}`}
								type="button"
								title={full}
								onClick={(event) => openFile(full, line, event.currentTarget)}
							>
								{label}
							</button>
						) : (
							<span key={`${path}:${line}`} title={full}>
								{label}
							</span>
						);
					})}
				</div>
			)}
		</>
	);
}

function ChangeLine({ failure, check }: { failure: RunEvidence; check: RunEvidence }) {
	const { t } = useMessages(recheckMessages);
	const comparison = compareEvidence(failure, check);
	const parts: string[] = [];
	if (comparison.cwdChanged) parts.push(t("changeCwd", shortPath(failure.cwd) || "?", shortPath(check.cwd) || "?"));
	const git = comparison.git;
	if (git.state === "unknown") {
		const details = [
			git.failureReason ? t("sideReason", t("failureSide"), t("gitReason", git.failureReason)) : "",
			git.checkReason ? t("sideReason", t("checkSide"), t("gitReason", git.checkReason)) : "",
		]
			.filter(Boolean)
			.join("; ");
		parts.push(t("changeUnknown", details));
	} else if (git.state === "same") {
		parts.push(t("changeNone"));
		if (git.contentUnverified) parts.push(t("changeContentNotCompared"));
	} else {
		if (git.worktree) parts.push(t("changeWorktree"));
		if (git.branch) parts.push(t("changeBranch", gitBranch(t, failure.git), gitBranch(t, check.git)));
		if (git.commit) parts.push(t("changeCommit", gitCommit(t, failure.git), gitCommit(t, check.git)));
		if (git.workingTree) parts.push(t("changeWorkingTree"));
	}
	return (
		<div className={s.change} data-change={git.state}>
			{parts.join(" · ")}
		</div>
	);
}

function statusColor(status: RecheckStatus) {
	if (status === "accepted") return "completed";
	if (status === "recheck-passed") return "ready";
	if (status === "recheck-failed") return "failed";
	return "unknown";
}

function optionLabel(run: RunInfo) {
	const time = new Date(run.startedAt).toLocaleTimeString([], {
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
	});
	return `${time} · ${run.id} · ${firstLine(run.command)} · exit ${run.exitCode}`;
}

export function RecheckPanel({
	cases,
	runs,
	busy,
	error,
	act,
	openFile,
	pane,
	terminal,
}: {
	cases: RecheckCase[];
	runs: RunInfo[];
	busy: string;
	error: string;
	act: Act;
	openFile?: (path: string, line?: number, origin?: Element) => void;
	pane: string;
	terminal: string;
}) {
	const { t } = useMessages(recheckMessages);
	const { t: ui } = useMessages(messages);
	const [picked, setPicked] = useState<Record<string, string>>({});
	const [confirming, setConfirming] = useState<string>();
	return (
		<section className={s.recheck} aria-label={t("title")}>
			<div className={s.recheckIntro}>
				<strong>{t("title")}</strong>
				<span>{t("ownerHint")}</span>
				<span className={s.note}>{t("snapshotNote")}</span>
			</div>
			{error && (
				<p role="alert" className={s.skipped}>
					{error}
				</p>
			)}
			{cases.map((item) => {
				const status = caseStatus(item);
				const label =
					status === "accepted"
						? t("statusAccepted")
						: status === "recheck-passed"
							? t("statusPassed")
							: status === "recheck-failed"
								? t("statusFailed")
								: t("statusAwaiting");
				const candidates =
					status === "accepted"
						? []
						: runs.filter((run) => linkCandidate(item, run)).sort((a, b) => b.startedAt - a.startedAt);
				const choice =
					picked[item.id] && candidates.some((run) => run.id === picked[item.id])
						? picked[item.id]
						: (candidates[0]?.id ?? "");
				return (
					<article className={s.case} key={item.id} data-case={item.id} data-status={status}>
						<div className={s.recheckHead}>
							<span className={s.state} data-state={statusColor(status)}>
								{label}
							</span>
							<code className={s.command} title={item.failure.command}>
								{firstLine(item.failure.command)}
							</code>
							<span className={s.exit} data-ok="false">
								{t("exit", item.failure.exitCode)}
							</span>
							<span className={s.runId}>{item.failure.runId}</span>
							{confirming === item.id ? (
								<>
									<button
										type="button"
										className={s.remove}
										disabled={!!busy}
										onClick={() => {
											setConfirming(undefined);
											void act({ action: "delete", caseId: item.id });
										}}
									>
										{t("confirmRemove")}
									</button>
									<button type="button" onClick={() => setConfirming(undefined)}>
										{ui("cancel")}
									</button>
								</>
							) : (
								<button type="button" className={s.remove} onClick={() => setConfirming(item.id)}>
									{t("remove")}
								</button>
							)}
						</div>
						<div className={s.recheckEvidence}>
							<span className={s.path} title={item.failure.cwd}>
								{shortPath(item.failure.cwd)}
							</span>
							<GitLine git={item.failure.git} />
						</div>
						<EvidenceLines evidence={item.failure} openFile={openFile} />
						{item.checks.map((check) => {
							const passed = check.exitCode === 0;
							return (
								<div className={s.check} key={check.runId} data-check={check.runId} data-passed={passed}>
									<div className={s.checkHead}>
										<span className={s.state} data-state={passed ? "ready" : "failed"}>
											{t(passed ? "checkPassed" : "checkFailed")}
										</span>
										<code className={s.command} title={check.command}>
											{firstLine(check.command)}
										</code>
										<span className={s.exit} data-ok={passed}>
											{t("exit", check.exitCode)}
										</span>
										<span className={s.runId}>{check.runId}</span>
									</div>
									<ChangeLine failure={item.failure} check={check} />
									{!passed && <EvidenceLines evidence={check} openFile={openFile} />}
								</div>
							);
						})}
						{status === "recheck-passed" && (
							<div className={s.recheckActions}>
								<button
									type="button"
									className={s.confirm}
									disabled={!!busy}
									onClick={() => void act({ action: "accept", caseId: item.id })}
								>
									{t("confirmResolved")}
								</button>
							</div>
						)}
						{status !== "accepted" &&
							(candidates.length > 0 ? (
								<div className={s.recheckActions}>
									<select
										aria-label={t("linkLabel")}
										value={choice}
										onChange={(event) => setPicked({ ...picked, [item.id]: event.target.value })}
									>
										{candidates.map((run) => (
											<option key={run.id} value={run.id}>
												{optionLabel(run)}
											</option>
										))}
									</select>
									<button
										type="button"
										disabled={!!busy || !choice}
										onClick={() =>
											void act({ action: "link", caseId: item.id, pane, terminal, runId: choice })
										}
									>
										{t("link")}
									</button>
								</div>
							) : (
								<p className={s.note}>{t("noCandidates")}</p>
							))}
						{status === "accepted" && (
							<div className={s.recheckActions}>
								<button
									type="button"
									disabled={!!busy}
									onClick={() => void act({ action: "reopen", caseId: item.id })}
								>
									{t("reopen")}
								</button>
							</div>
						)}
					</article>
				);
			})}
		</section>
	);
}
