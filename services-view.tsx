// The owner's managed dev services section in the Herdr side pane: live state, verified listening ports, log view,
// explicit stop/restart/start/forget actions and official Pi Ports private preview attach/detach.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { SERVICE_LOG_PATH, SERVICES_PATH } from "./paths.ts";
import { serviceMessages } from "./service-messages.ts";
import type { ServiceReadiness, ServiceState, ServiceView } from "./service-types.ts";
import s from "./services.module.css";
import type { HerdrPane, HerdrSnapshot } from "./types.ts";
import { postJson, readJson, usePoll } from "./use-poll.ts";

const STATE_LABEL: Record<
	ServiceState,
	| "stateStarting"
	| "stateRunning"
	| "stateUnhealthy"
	| "stateStartFailed"
	| "stateExited"
	| "stateStopped"
	| "stateUnknown"
> = {
	starting: "stateStarting",
	running: "stateRunning",
	unhealthy: "stateUnhealthy",
	start_failed: "stateStartFailed",
	exited: "stateExited",
	stopped: "stateStopped",
	unknown: "stateUnknown",
};
const READY_LABEL: Record<ServiceReadiness, "readyReady" | "readyPending" | "readyUnhealthy" | "readyUnknown"> = {
	ready: "readyReady",
	pending: "readyPending",
	unhealthy: "readyUnhealthy",
	unknown: "readyUnknown",
};

function sessionShells(snapshot: HerdrSnapshot, session: string): { shell: string; pane: HerdrPane }[] {
	const seen = new Map<string, HerdrPane>();
	for (const pane of snapshot.panes ?? []) {
		if (pane.tokens?.pi_roam_session !== session || !pane.terminal_id) continue;
		const shell = pane.tokens?.pi_roam_shell;
		if (shell && !seen.has(shell)) seen.set(shell, pane);
	}
	return [...seen].map(([shell, pane]) => ({ shell, pane })).sort((a, b) => a.shell.localeCompare(b.shell));
}

type LogState = { open: boolean; loading: boolean; text?: string; skipped?: number; error?: string };

export function DevServices({ session, snapshot }: { session: SessionId | string; snapshot: HerdrSnapshot }) {
	const { t } = useMessages(serviceMessages);
	const [expanded, setExpanded] = useState(false);
	const { body, error, refresh } = usePoll(`${SERVICES_PATH}?${new URLSearchParams({ session })}`, 3000, expanded);
	const [busy, setBusy] = useState<string>();
	const [problem, setProblem] = useState("");
	const [logs, setLogs] = useState<Record<string, LogState>>({});
	const [shell, setShell] = useState("");
	const [name, setName] = useState("");
	const [command, setCommand] = useState("");
	const [cwd, setCwd] = useState("");
	const [port, setPort] = useState("");
	const [healthPath, setHealthPath] = useState("/");

	const shells = sessionShells(snapshot, String(session));
	const chosenShell = shells.some((row) => row.shell === shell) ? shell : (shells[0]?.shell ?? "");
	const services = (body?.services ?? []) as ServiceView[];
	const unsupported =
		body?.local === false ? t("localOnly") : body?.supported === false ? t("unsupported") : undefined;

	async function act(payload: Record<string, unknown>, key: string) {
		setBusy(key);
		setProblem("");
		try {
			await postJson(SERVICES_PATH, { session, ...payload }, AbortSignal.timeout(30_000));
			return true;
		} catch (err) {
			setProblem(err instanceof Error ? err.message : t("failure"));
			return false;
		} finally {
			setBusy(undefined);
			refresh.current();
		}
	}

	async function loadLog(service: ServiceView) {
		setLogs((current) => ({
			...current,
			[service.id]: { ...current[service.id], open: true, loading: true, error: undefined },
		}));
		try {
			const address = `${SERVICE_LOG_PATH}?${new URLSearchParams({
				session: String(session),
				shell: service.shell,
				id: service.id,
			})}`;
			const answer = await readJson(address, new AbortController().signal);
			setLogs((current) => ({
				...current,
				[service.id]: {
					open: true,
					loading: false,
					text: typeof answer.log === "string" ? answer.log : "",
					skipped: typeof answer.skipped === "number" ? answer.skipped : 0,
				},
			}));
		} catch (err) {
			setLogs((current) => ({
				...current,
				[service.id]: {
					open: true,
					loading: false,
					error: err instanceof Error ? err.message : t("failure"),
				},
			}));
		}
	}

	function toggleLog(service: ServiceView) {
		const current = logs[service.id];
		if (current?.open) {
			setLogs((all) => ({ ...all, [service.id]: { ...current, open: false } }));
			return;
		}
		void loadLog(service);
	}

	async function startNew(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!chosenShell) return;
		const trimmedPort = port.trim();
		const started = await act(
			{
				action: "start",
				shell: chosenShell,
				name,
				command,
				...(cwd.trim() ? { cwd: cwd.trim() } : {}),
				...(trimmedPort ? { port: Number(trimmedPort) } : {}),
				healthPath,
			},
			"new",
		);
		if (started) {
			setName("");
			setCommand("");
			setCwd("");
			setPort("");
			setHealthPath("/");
		}
	}

	return (
		<section className={s.services} aria-label={t("title")} data-services="">
			<button type="button" className={s.toggle} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
				{t("title")}
				<span aria-hidden="true">{expanded ? "−" : "+"}</span>
			</button>
			{expanded && (
				<div className={s.body}>
					<small>{t("hint")}</small>
					{unsupported && <small>{unsupported}</small>}
					{(problem || error) && <output role="alert">{problem || error}</output>}
					{!body && !error && !problem && <small>{t("loading")}</small>}
					{services.length === 0 && body && <small>{t("empty")}</small>}
					{services.map((service) => {
						const active =
							service.state === "starting" || service.state === "running" || service.state === "unhealthy";
						const log = logs[service.id];
						const key = service.id;
						return (
							<article className={s.card} key={service.id} data-service={service.id} data-state={service.state}>
								<div className={s.head}>
									<strong>{service.name}</strong>
									<span className={s.state} data-state={service.state}>
										{t(STATE_LABEL[service.state])}
									</span>
								</div>
								<div className={s.meta}>
									<span className={s.tag}>
										{t("shell")} {service.shell}
									</span>
									{service.detached && (
										<span className={s.tag} data-detached="yes">
											{t("detached")}
										</span>
									)}
									{service.declaredPort !== undefined && (
										<span className={s.tag}>
											{t("declaredPort")} :{service.declaredPort}
										</span>
									)}
									{active && <span className={s.tag}>{t(READY_LABEL[service.readiness])}</span>}
								</div>
								<div className={s.row}>
									<code title={service.command}>{service.command}</code>
								</div>
								<small>
									{t("cwdLabel")}: {service.cwd}
								</small>
								{service.detached && <small>{t("detachedHint")}</small>}
								<div className={s.meta}>
									{service.portVerification === "unavailable" ? (
										<small>{t("portVerificationUnavailable")}</small>
									) : service.verifiedPorts.length > 0 ? (
										<>
											<span>{t("verifiedPorts")}</span>
											{service.verifiedPorts.map((value) => (
												<span className={s.tag} data-verified="yes" key={value}>
													:{value}
												</span>
											))}
										</>
									) : (
										<small>{t("noVerifiedPorts")}</small>
									)}
									{service.probePort !== undefined && (
										<small>
											{t("probe")} :{service.probePort}
											{service.healthPath ? ` ${service.healthPath}` : " (TCP)"}
										</small>
									)}
								</div>
								{service.exit && (
									<span className={s.exit}>
										{t("exit")}:{" "}
										{service.exit.code !== null
											? t("exitCode").replace("%d", String(service.exit.code))
											: service.exit.signal
												? t("signal").replace("%s", service.exit.signal)
												: "?"}
									</span>
								)}
								{service.reason && <span className={s.reason}>{service.reason}</span>}
								<div className={s.preview}>
									<strong>{t("preview")}</strong>
									{service.forward ? (
										<>
											<div className={s.meta}>
												<span className={s.tag}>
													{t("previewPort")} :{service.forward.port}
												</span>
												{service.forward.url ? (
													<a href={service.forward.url} target="_blank" rel="noreferrer">
														{service.forward.url}
													</a>
												) : (
													<small>{t("previewPendingAddress")}</small>
												)}
											</div>
											<button
												type="button"
												disabled={busy === key}
												onClick={() =>
													void act({ action: "preview-close", shell: service.shell, id: service.id }, key)
												}
											>
												{t("previewClose")}
											</button>
										</>
									) : (
										<>
											<small>{t("previewHint")}</small>
											{service.state === "running" && service.verifiedPorts.length > 0 ? (
												service.verifiedPorts.map((value) => (
													<button
														type="button"
														className={s.primary}
														key={value}
														disabled={busy === key}
														title={t("previewHint")}
														onClick={() =>
															void act(
																{
																	action: "preview-open",
																	shell: service.shell,
																	id: service.id,
																	port: value,
																},
																key,
															)
														}
													>
														{t("previewOpen")} · :{value}
													</button>
												))
											) : (
												<small>{t("noVerifiedPorts")}</small>
											)}
										</>
									)}
								</div>
								<div className={s.row}>
									{active && (
										<>
											<button
												type="button"
												className={s.danger}
												disabled={busy === key}
												title={t("stopHint")}
												onClick={() =>
													void act({ action: "stop", shell: service.shell, id: service.id }, key)
												}
											>
												{t("stop")}
											</button>
											{!service.detached && (
												<button
													type="button"
													disabled={busy === key}
													title={t("restartHint")}
													onClick={() =>
														void act({ action: "restart", shell: service.shell, id: service.id }, key)
													}
												>
													{t("restart")}
												</button>
											)}
										</>
									)}
									{!active && !service.detached && (
										<button
											type="button"
											className={s.primary}
											disabled={busy === key}
											onClick={() =>
												void act({ action: "start", shell: service.shell, id: service.id }, key)
											}
										>
											{t("startAgain")}
										</button>
									)}
									{!active && (
										<button
											type="button"
											disabled={busy === key || service.forward !== undefined}
											title={t("forgetHint")}
											onClick={() =>
												void act({ action: "forget", shell: service.shell, id: service.id }, key)
											}
										>
											{t("forget")}
										</button>
									)}
									<button
										type="button"
										aria-expanded={log?.open === true}
										disabled={busy === key}
										onClick={() => toggleLog(service)}
									>
										{log?.open ? t("hideLogs") : t("logs")}
									</button>
									{log?.open && (
										<button type="button" disabled={log.loading} onClick={() => void loadLog(service)}>
											{t("refreshLogs")}
										</button>
									)}
								</div>
								{log?.open && (
									<>
										{log.loading && <small>{t("busy")}</small>}
										{log.error && <output role="alert">{log.error}</output>}
										{log.text !== undefined && (
											<pre className={s.log}>{log.text === "" ? t("logEmpty") : log.text}</pre>
										)}
										{log.skipped !== undefined && log.skipped > 0 && (
											<small>{t("logSkipped").replace("%d", String(log.skipped))}</small>
										)}
									</>
								)}
							</article>
						);
					})}
					{body?.local !== false && body?.supported !== false && (
						<form className={s.form} onSubmit={(event) => void startNew(event)}>
							<strong>{t("newTitle")}</strong>
							{shells.length === 0 ? (
								<small>{t("noShells")}</small>
							) : (
								<>
									<label>
										{t("shell")}
										<select value={chosenShell} onChange={(event) => setShell(event.target.value)}>
											{shells.map((row) => (
												<option key={row.shell} value={row.shell}>
													{row.shell}
												</option>
											))}
										</select>
									</label>
									<div className={s.fields}>
										<label>
											{t("name")}
											<input
												required
												maxLength={48}
												placeholder={t("namePlaceholder")}
												value={name}
												onChange={(event) => setName(event.target.value)}
											/>
										</label>
										<label>
											{t("port")}
											<input
												type="number"
												min={1}
												max={65535}
												placeholder="5173"
												value={port}
												onChange={(event) => setPort(event.target.value)}
											/>
										</label>
										<label>
											{t("healthPath")}
											<input
												maxLength={256}
												placeholder="/"
												value={healthPath}
												onChange={(event) => setHealthPath(event.target.value)}
											/>
										</label>
									</div>
									<small>{t("portHint")}</small>
									<small>{t("healthHint")}</small>
									<label>
										{t("cwd")}
										<input
											maxLength={4096}
											placeholder={t("cwdPlaceholder")}
											value={cwd}
											onChange={(event) => setCwd(event.target.value)}
										/>
									</label>
									<label>
										{t("command")}
										<textarea
											required
											maxLength={32 * 1024}
											placeholder={t("commandPlaceholder")}
											value={command}
											onChange={(event) => setCommand(event.target.value)}
										/>
									</label>
									<button className={s.primary} type="submit" disabled={busy === "new"}>
										{busy === "new" ? t("busy") : t("start")}
									</button>
								</>
							)}
						</form>
					)}
				</div>
			)}
		</section>
	);
}
