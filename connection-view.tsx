import { useMessages } from "@earendil-works/pi-roam/v1/web";
import s from "./connection-view.module.css";
import { messages } from "./messages.ts";
import type { ConnectionProblem } from "./use-poll.ts";

/**
 * Friendly explanation for an unreachable or unauthorized Herdr. The raw CLI message stays inside a closed details
 * element so a person can share it for diagnosis without being shown a scary socket path on first sight.
 */
export type StartProblem = { readonly code: string; readonly diagnostic: string };
export type StartControl = {
	readonly available: boolean;
	readonly starting: boolean;
	readonly error?: StartProblem;
	readonly onStart: () => void;
};

type StartReasonKey =
	| "startFailCliMissing"
	| "startFailTimeout"
	| "startFailLock"
	| "startFailExited"
	| "startFailNotLocal"
	| "startFailAuth"
	| "startFailPermission"
	| "startFailStatus"
	| "startFailUnknown";

function startReasonKey(code: string): StartReasonKey {
	if (code === "cli_missing") return "startFailCliMissing";
	if (code === "start_timeout" || code === "timeout") return "startFailTimeout";
	if (code === "lock_timeout") return "startFailLock";
	if (code === "start_failed") return "startFailExited";
	if (code === "remote_target" || code === "not_local") return "startFailNotLocal";
	if (/unauthori|unauthenticated|auth|sign[_-]?in|login|token/i.test(code)) return "startFailAuth";
	if (/permission|forbidden|eacces|eperm|access_denied/i.test(code)) return "startFailPermission";
	if (/status|invalid/i.test(code)) return "startFailStatus";
	return "startFailUnknown";
}

export function ConnectionNotice({
	problem,
	hadBody,
	onRetry,
	banner = false,
	start,
}: {
	problem: ConnectionProblem;
	hadBody: boolean;
	onRetry: () => void;
	banner?: boolean;
	start?: StartControl;
}) {
	const { t } = useMessages(messages);
	const title =
		problem.kind === "auth"
			? problem.reason === "forbidden"
				? t("authForbiddenTitle")
				: t("authSignInTitle")
			: problem.kind === "offline"
				? hadBody
					? t("offlineTitleLost")
					: t("offlineTitle")
				: t("errorTitle");
	const hint =
		problem.kind === "auth"
			? problem.reason === "forbidden"
				? t("authForbiddenHint")
				: t("authSignInHint")
			: problem.kind === "offline"
				? hadBody
					? t("offlineHintLost")
					: t("offlineHint")
				: t("errorHint");
	const raw = [problem.code, problem.message].filter(Boolean).join("\n");
	return (
		<div
			className={banner ? s.banner : s.notice}
			role="alert"
			data-connection={problem.kind}
			data-connection-reason={problem.reason}
		>
			{problem.kind !== "auth" && <span className={s.pulse} aria-hidden="true" />}
			<div className={s.copy}>
				<strong>{title}</strong>
				<p>{hint}</p>
				{start?.error && (
					<output className={s.startError} data-start-error={start.error.code}>
						<strong>
							{t("startFailed")}: {t(startReasonKey(start.error.code))}
						</strong>{" "}
						<span>{start.error.diagnostic}</span>
					</output>
				)}
			</div>
			<div className={s.actions}>
				{start?.available && (
					<button type="button" onClick={start.onStart} disabled={start.starting} data-start-local="">
						{t(start.starting ? "startingLocal" : "startLocal")}
					</button>
				)}
				<button type="button" onClick={onRetry}>
					{t("retryNow")}
				</button>
				{problem.kind !== "auth" && <span className={s.auto}>{t("autoRetrying")}</span>}
			</div>
			{raw && (
				<details className={s.details}>
					<summary>{t("diagnosticDetails")}</summary>
					<pre>{raw}</pre>
				</details>
			)}
		</div>
	);
}
