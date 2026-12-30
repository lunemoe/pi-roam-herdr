// Owner-only settings for explicit Pi machine to Herdr saved-profile mappings. Non-owners see nothing.
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useState } from "react";
import { messages } from "./messages.ts";
import { REMOTE_PATH } from "./paths.ts";
import s from "./remote.module.css";
import { AccessDenied, postJson, readJson } from "./use-poll.ts";

type MachineRow = {
	readonly machine: string;
	readonly name: string;
	readonly thisDevice: boolean;
	readonly access?: string;
	readonly agentsWork?: boolean;
};
type SavedRow = { readonly id: string; readonly label: string; readonly session: string; readonly enabled: boolean };
type MappingRow = {
	readonly machine: string;
	readonly profile: string;
	readonly machineName: string | null;
	readonly profileLabel: string | null;
	readonly problem: "disabled" | "missing" | null;
};
type RemoteInfo = {
	readonly ok: true;
	readonly thisDevice: string;
	readonly machines: MachineRow[];
	readonly saved: SavedRow[];
	readonly mappings: MappingRow[];
	readonly savedError?: string;
};

export function RemoteMachines() {
	const { t } = useMessages(messages);
	const [owner, setOwner] = useState(false);
	const [info, setInfo] = useState<RemoteInfo>();
	const [failed, setFailed] = useState("");
	const [busy, setBusy] = useState(false);
	const [machine, setMachine] = useState("");
	const [profile, setProfile] = useState("");

	const load = useCallback(async (signal?: AbortSignal) => {
		try {
			const data = await readJson(REMOTE_PATH, signal ?? new AbortController().signal);
			setOwner(true);
			setInfo(data as unknown as RemoteInfo);
			setFailed("");
		} catch (error) {
			if (error instanceof AccessDenied) {
				setOwner(false);
				return;
			}
			// The route is owner-only; a transient read problem is shown only after ownership was known.
			setOwner((was) => {
				if (was) setFailed(error instanceof Error ? error.message : String(error));
				return was;
			});
		}
	}, []);

	useEffect(() => {
		const controller = new AbortController();
		void load(controller.signal);
		return () => controller.abort();
	}, [load]);

	if (!owner) return null;
	const candidates = (info?.machines ?? []).filter((row) => !row.thisDevice && row.machine !== info?.thisDevice);
	const enabled = (info?.saved ?? []).filter((row) => row.enabled);

	async function act(payload: Record<string, unknown>) {
		setBusy(true);
		setFailed("");
		try {
			await postJson(REMOTE_PATH, payload, AbortSignal.timeout(15_000));
			await load();
		} catch (error) {
			setFailed(error instanceof Error ? error.message : String(error));
		} finally {
			setBusy(false);
		}
	}

	return (
		<section className={s.remote} data-herdr-remote-settings="">
			<div className={s.head}>
				<h3>{t("remoteTitle")}</h3>
				<p>{t("remoteHint")}</p>
			</div>
			{info?.savedError ? <output>{info.savedError}</output> : null}
			<div className={s.form}>
				<label className={s.field}>
					<span>{t("remoteMachine")}</span>
					<select value={machine} onChange={(event) => setMachine(event.target.value)} disabled={busy}>
						<option value="">—</option>
						{candidates.map((row) => (
							<option key={row.machine} value={row.machine}>
								{row.name}
								{row.agentsWork === false ? ` · ${t("remoteNoAgentsWork")}` : ""}
							</option>
						))}
					</select>
				</label>
				<label className={s.field}>
					<span>{t("remoteConnection")}</span>
					<select value={profile} onChange={(event) => setProfile(event.target.value)} disabled={busy}>
						<option value="">—</option>
						{enabled.map((row) => (
							<option key={row.id} value={row.id}>
								{row.label} · {row.id.slice(0, 8)}
							</option>
						))}
					</select>
				</label>
				<div className={s.actions}>
					<button
						type="button"
						className={s.button}
						disabled={busy || !machine || !profile}
						onClick={() => void act({ action: "set", machine, profile })}
					>
						{t("remoteSave")}
					</button>
				</div>
			</div>
			{enabled.length === 0 && !info?.savedError ? <p className={s.note}>{t("remoteNoSaved")}</p> : null}
			{info && info.mappings.length === 0 ? <p className={s.empty}>{t("remoteEmpty")}</p> : null}
			<div className={s.list}>
				{(info?.mappings ?? []).map((row) => (
					<div className={s.row} key={row.machine}>
						<div className={s.summary}>
							<strong>{row.machineName ?? row.machine}</strong>
							<small>
								{row.profileLabel ?? row.profile} · {row.profile.slice(0, 8)}
							</small>
							{row.problem ? (
								<small data-problem={row.problem}>
									{row.problem === "disabled" ? t("remoteDisabled") : t("remoteMissing")}
								</small>
							) : null}
						</div>
						<button
							type="button"
							className={s.remove}
							disabled={busy}
							onClick={() => void act({ action: "remove", machine: row.machine })}
						>
							{t("remoteRemove")}
						</button>
					</div>
				))}
			</div>
			{failed ? <output>{failed}</output> : null}
		</section>
	);
}
