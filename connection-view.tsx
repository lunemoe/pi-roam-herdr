import { useMessages } from "@earendil-works/pi-roam/v1/web";
import s from "./connection-view.module.css";
import { messages } from "./messages.ts";
import type { ConnectionProblem } from "./use-poll.ts";

/**
 * Friendly explanation for an unreachable or unauthorized Herdr. The raw CLI message stays inside a closed details
 * element so a person can share it for diagnosis without being shown a scary socket path on first sight.
 */
export function ConnectionNotice({
	problem,
	hadBody,
	onRetry,
	banner = false,
}: {
	problem: ConnectionProblem;
	hadBody: boolean;
	onRetry: () => void;
	banner?: boolean;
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
			</div>
			<div className={s.actions}>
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
