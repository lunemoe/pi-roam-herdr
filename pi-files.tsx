// Link only local Herdr panes to This device. Pi Files resolves line links on the session's
// start machine, so use them only when that machine matches the terminal's machine.
import { idOf, isFullPath, resolvedPath, type SessionId } from "@earendil-works/pi-roam/v1";
import { Machine, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { useThings } from "@earendil-works/pi-roam/v1/web";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { FileLinkingContext, FilePane, FilesPane } from "@earendil-works/pi-roam/v1/web/files";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useContext, useMemo } from "react";

type HerdrFiles = {
	openFolder?: () => void;
	openFile?: (path: string, line?: number, origin?: Element) => void;
	projectFolder?: string;
};
export type HerdrFilesTarget =
	| { readonly kind: "local" }
	| { readonly kind: "remote"; readonly profile: string; readonly machine?: string };

export function useHerdrFiles(
	session: SessionId,
	conversation: ConversationKey,
	local: boolean,
	dir: string,
	target?: HerdrFilesTarget,
): HerdrFiles {
	const side = useSessionSide();
	const links = useContext(FileLinkingContext);
	const devices = useThings(session, { kind: ThisDevice });
	const device = devices.kind === "ready" ? devices.rows.at(-1) : undefined;
	const deviceMachine = device ? idOf(Machine, device) : undefined;
	const machines = useMachines(session);
	const remoteWanted = !local && target?.kind === "remote" ? target.machine : undefined;
	const remoteRow =
		remoteWanted && machines.kind === "ready" ? machines.rows.find((row) => row.machine === remoteWanted) : undefined;
	const remoteMachine = remoteRow?.machine;
	const machine = remoteMachine ?? deviceMachine;
	const reachable = Boolean(
		machine &&
			machines.kind === "ready" &&
			machines.rows.some((row) => row.machine === machine && row.access === "use"),
	);
	const where = useConversationLocation(session, conversation);
	const main = useConversationLocation(session, undefined);
	// A mapped remote machine may open files in Pi Files only when the mapped Pi machine is reachable by its owner.
	// Unmapped or unreachable remote targets deliberately offer no local or guessed path links.
	const projectFolder =
		local && machine && where.kind === "ready" && where.chosen?.machine === machine ? where.chosen.folder : undefined;
	const linkHere = local && main.kind === "ready" && main.chosen?.machine === machine;
	return useMemo(() => {
		if (!side || !machine || !reachable || (!local && !remoteMachine)) return {};
		const base = dir && isFullPath(dir) ? resolvedPath(dir, "") : projectFolder;
		return {
			...(local ? { projectFolder } : {}),
			openFolder: base ? () => side.open(FilesPane, { conversation, spot: { machine, path: base } }) : undefined,
			openFile(path: string, line?: number, origin?: Element) {
				const full = isFullPath(path) ? resolvedPath(path, "") : base ? resolvedPath(base, path) : undefined;
				if (!full) return;
				if (linkHere && links?.named(full)) links.open(full, line, origin);
				else side.open(FilePane, { machine, path: full }, { pending: true });
			},
		};
	}, [side, local, remoteMachine, machine, reachable, dir, projectFolder, conversation, linkHere, links]);
}
