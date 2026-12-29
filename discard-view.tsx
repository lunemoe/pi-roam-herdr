import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { refreshHerdr } from "./alerts.ts";
import type { DiscardRequest } from "./discard.ts";
import { messages } from "./messages.ts";
import { DISCARD_PATH } from "./paths.ts";
import s from "./run-history.module.css";
import { runMessages } from "./run-messages.ts";
import { postJson } from "./use-poll.ts";

export function DiscardResult({ target, refresh }: { target: DiscardRequest; refresh: () => void }) {
	const { t } = useMessages(runMessages);
	const { t: ui } = useMessages(messages);
	const [phase, setPhase] = useState<"idle" | "confirm" | "sending" | "sent" | "error">("idle");
	async function discard() {
		setPhase("sending");
		try {
			const result = await postJson(DISCARD_PATH, target, AbortSignal.timeout(45000));
			setPhase(result.runId === target.runId && result.discarded === true ? "sent" : "error");
		} catch {
			setPhase("error");
		}
		refreshHerdr();
		refresh();
	}
	return (
		<div className={s.interrupt}>
			{phase === "error" && <output>{t("discardFailed")}</output>}
			{phase === "confirm" && (
				<>
					<span>{t("discardWarning", target.runId)}</span>
					<button type="button" onClick={() => setPhase("idle")}>
						{ui("cancel")}
					</button>
				</>
			)}
			{phase === "sent" ? (
				<output>{t("discarded")}</output>
			) : (
				<button
					type="button"
					disabled={phase === "sending"}
					onClick={() => (phase === "confirm" ? void discard() : setPhase("confirm"))}
				>
					{t(phase === "confirm" || phase === "sending" ? "confirmDiscard" : "discard")}
				</button>
			)}
		</div>
	);
}
