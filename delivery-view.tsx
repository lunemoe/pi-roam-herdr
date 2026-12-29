import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import s from "./delivery.module.css";
import { deliveryMessages } from "./delivery-messages.ts";
import { canDispatch, type Delivery, type DeliveryScope, liveStatus, phase, sameGrant } from "./delivery-model.ts";
import { linkedPane } from "./navigation.ts";
import { DELIVERY_PATH } from "./paths.ts";
import type { HerdrPane, HerdrSnapshot, TerminalLink } from "./types.ts";
import { postJson, usePoll } from "./use-poll.ts";

type Props = DeliveryScope & { snapshot: HerdrSnapshot; open: (pane: HerdrPane) => void };
type Write = (payload: Record<string, unknown>) => Promise<boolean>;
type Status = "loading" | "idle" | "done" | "working" | "blocked" | "unknown" | "control" | "gone";
type ErrorKey = "controlHint" | "duplicate" | "sendBlocked" | "changed" | "alreadyVerified" | "goneHint" | "failure";
const time = (at: number) =>
	new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
function state(snapshot: HerdrSnapshot, pane?: HerdrPane): Status {
	if (!pane) return "gone";
	if (pane.controlUntil === null || (pane.controlUntil ?? 0) > Date.now()) return "control";
	const status = liveStatus(snapshot, pane);
	return status === "idle" || status === "done" || status === "working" || status === "blocked" ? status : "unknown";
}
const statusLabel = (status: Status) => (status === "blocked" ? "waitingInput" : status);
function statusHint(status: Status) {
	if (status === "working") return "workingHint";
	if (status === "blocked") return "waitingHint";
	if (status === "control") return "controlHint";
	if (status === "gone") return "goneHint";
	if (status === "unknown") return "unknownHint";
}
function failureOf(message: string): ErrorKey {
	if (/manual control|human_control/i.test(message)) return "controlHint";
	if (/already recorded/i.test(message)) return "duplicate";
	if (/requires idle or done|already blocked/i.test(message)) return "sendBlocked";
	if (/task changed/i.test(message)) return "changed";
	if (/already verified/i.test(message)) return "alreadyVerified";
	if (/unavailable|permission|no unique|stale|foreground|not open/i.test(message)) return "goneHint";
	return "failure";
}
function Assign({
	link,
	pane,
	snapshot,
	busy,
	checking,
	write,
}: {
	link: TerminalLink;
	pane?: HerdrPane;
	snapshot: HerdrSnapshot;
	busy: boolean;
	checking: boolean;
	write: Write;
}) {
	const { t } = useMessages(deliveryMessages);
	const [taskId, start] = useState<string>();
	const [text, setText] = useState("");
	const [criteria, setCriteria] = useState("");
	const status: Status = checking ? "loading" : state(snapshot, pane);
	const hint = statusHint(status);
	const disabled = busy || checking || !canDispatch(status);
	function clear() {
		start(undefined);
		setText("");
		setCriteria("");
	}
	return (
		<div className={s.card}>
			<div className={s.row}>
				<b>
					{link.name} · {link.agent}
				</b>
				<span data-phase={status}>{t(statusLabel(status))}</span>
			</div>
			{hint && <small data-hint={status}>{t(hint)}</small>}
			{taskId ? (
				<>
					<small>
						{link.terminal} · {taskId}
					</small>
					<label>
						{t("text")}
						<textarea
							rows={4}
							maxLength={8192}
							disabled={busy}
							value={text}
							onChange={(e) => setText(e.target.value)}
						/>
					</label>
					<label>
						{t("criteria")}
						<textarea
							rows={2}
							maxLength={1024}
							disabled={busy}
							value={criteria}
							onChange={(e) => setCriteria(e.target.value)}
						/>
					</label>
					<small>{t("hint")}</small>
					<div className={s.row}>
						<button type="button" disabled={busy} onClick={clear}>
							{t("cancel")}
						</button>
						<button
							className={s.primary}
							type="button"
							disabled={disabled || !text.trim() || !criteria.trim()}
							onClick={async () => {
								if (
									await write({
										kind: "dispatch",
										taskId,
										text,
										criteria,
										pane: pane?.pane_id,
										terminal: link.terminal,
										since: link.since,
									})
								)
									clear();
							}}
						>
							{t("dispatch")}
						</button>
					</div>
				</>
			) : (
				<button
					className={s.primary}
					type="button"
					disabled={disabled}
					onClick={() => start(crypto.randomUUID().slice(0, 12))}
				>
					{t("newTask")}
				</button>
			)}
		</div>
	);
}
function Note({ task, busy, write }: { task: Delivery; busy: boolean; write: Write }) {
	const { t } = useMessages(deliveryMessages);
	const [text, set] = useState("");
	const review = phase(task) === "evidence";
	const [kind, choose] = useState(review ? "verified" : "reported");
	const options = review ? (["verified", "rejected"] as const) : (["blocked", "reported", "evidence"] as const);
	return (
		<>
			<select aria-label={t("note")} value={kind} onChange={(e) => choose(e.target.value)} disabled={busy}>
				{options.map((k) => (
					<option key={k} value={k}>
						{t(k)}
					</option>
				))}
			</select>
			{(review || kind === "evidence") && <small>{t(review ? "review" : "evidenceHint")}</small>}
			<textarea
				rows={3}
				value={text}
				aria-label={review ? t("review") : t("note")}
				disabled={busy}
				maxLength={2048}
				onChange={(e) => set(e.target.value)}
			/>
			<button
				type="button"
				className={s.primary}
				disabled={busy || !text.trim()}
				onClick={() =>
					void write({ kind, taskId: task.taskId, created: task.created, revision: task.notes.length, note: text })
				}
			>
				{t(kind === "verified" ? "verify" : kind === "rejected" ? "reject" : "record")}
			</button>
		</>
	);
}
function History({
	task,
	busy,
	write,
	pane,
	snapshot,
	open,
}: { task: Delivery; busy: boolean; write: Write; pane?: HerdrPane } & Props) {
	const { t } = useMessages(deliveryMessages);
	const status = state(snapshot, pane);
	return (
		<details className={s.task}>
			<summary>
				<b>{task.link.name}</b> · <span data-phase={phase(task)}>{t(phase(task))}</span>
				<div>{task.text}</div>
				<small>
					{time(task.created)} · {task.taskId} · <span data-phase={status}>{t(statusLabel(status))}</span>
				</small>
			</summary>
			<div className={s.card}>
				{pane && (
					<button type="button" onClick={() => open(pane)}>
						{t("open")} · {pane.pane_id}
					</button>
				)}
				<small>
					{t(task.by)} · {t(task.submission)} · {task.link.terminal}
				</small>
				<p>{task.text}</p>
				<b>{t("criteria")}</b>
				<p>{task.criteria}</p>
				{task.notes.map((n) => (
					<div className={s.entry} key={`${n.at}-${n.kind}`}>
						<span data-phase={n.kind}>{t(n.kind)}</span>
						<small>
							{" "}
							· {t(n.by)} · {time(n.at)}
						</small>
						<p>{n.text}</p>
					</div>
				))}
				{phase(task) !== "verified" && <Note key={task.notes.length} task={task} busy={busy} write={write} />}
			</div>
		</details>
	);
}
function Ledger(props: Props) {
	const { session, conversation, snapshot } = props;
	const { t } = useMessages(deliveryMessages);
	const [busy, set] = useState(false);
	const [reason, fail] = useState<ErrorKey>();
	const { body, error, refresh } = usePoll(
		`${DELIVERY_PATH}?${new URLSearchParams({ session, conversation })}`,
		5000,
		true,
	);
	const write: Write = async (payload) => {
		set(true);
		fail(undefined);
		try {
			await postJson(DELIVERY_PATH, { session, conversation, ...payload }, AbortSignal.timeout(40000));
			return true;
		} catch (err) {
			fail(failureOf(err instanceof Error ? err.message : String(err)));
			return false;
		} finally {
			set(false);
			refresh.current();
		}
	};
	const links = (snapshot.links ?? []).filter(
		(l) => l.session === session && l.conversation === conversation && l.prompt,
	);
	const live = (body?.live ?? []) as TerminalLink[];
	const checking = !body && !error;
	const paneFor = (link: TerminalLink) =>
		!error && !checking && live.some((l) => sameGrant(l, link)) && links.some((l) => sameGrant(l, link))
			? linkedPane(snapshot, link)
			: undefined;
	const tasks = (body?.tasks ?? []) as Delivery[];
	return (
		<div className={s.stack}>
			{(reason || error) && <output role="alert">{t(reason ?? "failure")}</output>}
			{checking && <small>{t("loading")}</small>}
			{!links.length && <small>{t("grant")}</small>}
			{links.map((link) => (
				<Assign
					key={JSON.stringify([link.terminal, link.since])}
					link={link}
					snapshot={snapshot}
					pane={paneFor(link)}
					busy={busy}
					checking={checking}
					write={write}
				/>
			))}
			{body && (
				<>
					<strong>
						{t("history")} · {tasks.length}
					</strong>
					<small>{t("phaseHint")}</small>
				</>
			)}
			{tasks.map((task) => (
				<History
					key={`${task.taskId}/${task.created}`}
					{...props}
					pane={paneFor(task.link)}
					task={task}
					busy={busy || !!error}
					write={write}
				/>
			))}
		</div>
	);
}
export function Deliveries(props: Props) {
	const { t } = useMessages(deliveryMessages);
	const [expanded, show] = useState(false);
	return (
		<section className={s.section} aria-label={t("title")}>
			<button type="button" className={s.toggle} aria-expanded={expanded} onClick={() => show(!expanded)}>
				{t("title")}
				<span aria-hidden="true">{expanded ? "−" : "+"}</span>
			</button>
			{expanded && <Ledger {...props} />}
		</section>
	);
}
