import {
	errorText,
	herdr,
	herdrSnapshot,
	METADATA_SOURCE,
	shellNameOf,
	shellsOf,
	TOKEN_SESSION,
	TOKEN_SHELL,
} from "./herdr-cli.ts";
import { activeEnv } from "./herdr-scope.ts";
import { freshPane, PANE_ID, WORKSPACE_ID } from "./identity.ts";
import { serialByKey } from "./pane-lock.ts";
import { sessionTag } from "./session-jobs.ts";
import { isShellName, nextShellName } from "./shell.ts";
import { withShellOpenLock } from "./shell-open-lock.ts";

const openSerial = serialByKey();
function fail(message: string, cause?: unknown): never {
	const error = new Error(`herdr: ${message}`);
	if (cause !== undefined) (error as { cause?: unknown }).cause = cause;
	throw error;
}
/** Both the agent tool and the owner UI use the same Herdr metadata and naming rules. */
export function openShell(
	session: string,
	name: string | undefined,
	cwd: string | undefined,
	localFolder: () => string | Promise<string>,
	placement?: { pane: string; terminal: string; workspace: string },
) {
	// In-process callers queue first; the cross-process lock covers the server and session workers together.
	return openSerial(session, () =>
		withShellOpenLock(session, async () => {
			const snapshot = await herdrSnapshot();
			const taken = shellsOf(snapshot, session)
				.map(shellNameOf)
				.filter((n): n is string => n !== undefined);
			const shell = name === undefined ? nextShellName(taken) : name;
			if (!isShellName(shell))
				fail(
					`"${shell}" is not a shell name: lowercase letters, digits, _ and -, starting with a letter, at most 32 characters`,
				);
			if (taken.includes(shell))
				fail(`this session already has a live shell named "${shell}"; use it, close it, or pick another name`);
			const remote = activeEnv().PI_HERDR_MACHINE?.trim();
			const absolute = cwd !== undefined && /^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(cwd);
			if (remote && (!cwd || !absolute)) fail("A remote Herdr shell needs an absolute cwd on that machine");
			const folder = remote && cwd ? cwd : await localFolder();
			const label = `π ${shell} · ${sessionTag(session)}`;
			if (placement && freshPane(snapshot, placement.pane, placement.terminal)?.workspace_id !== placement.workspace)
				fail("The selected terminal moved or closed. Choose the workspace again.");
			const args = placement ? ["tab", "create", "--workspace", placement.workspace] : ["workspace", "create"];
			const created = (await herdr([...args, "--cwd", folder, "--label", label, "--no-focus"])) as {
				workspace?: { workspace_id?: string };
				tab?: { tab_id?: string; workspace_id?: string };
				root_pane?: { pane_id?: string; terminal_id?: string };
			};
			const paneId = created?.root_pane?.pane_id;
			const workspace = created?.workspace?.workspace_id ?? created?.tab?.workspace_id ?? placement?.workspace;
			const tab = created?.tab?.tab_id;
			if (
				!paneId ||
				!workspace ||
				!PANE_ID.test(paneId) ||
				!WORKSPACE_ID.test(workspace) ||
				snapshot.panes?.some((p) => p.pane_id === paneId) ||
				(placement && (placement.workspace !== workspace || !tab))
			)
				fail("Herdr could not confirm a new pane. Inspect the workspace before retrying.");
			try {
				await herdr([
					"pane",
					"report-metadata",
					paneId,
					"--source",
					METADATA_SOURCE,
					"--title",
					`pi-roam shell ${shell}`,
					"--token",
					`${TOKEN_SESSION}=${session}`,
					"--token",
					`${TOKEN_SHELL}=${shell}`,
				]);
			} catch (error) {
				// A lost reply can mean metadata was applied. Never close a pane on an ambiguous failure.
				// The owner can inspect the new tab before retrying.
				fail(`could not confirm tags for ${paneId}. Inspect the pane before retrying. ${errorText(error)}`, error);
			}
			return {
				value: { shell, pane: paneId, workspace, tab: tab ?? "", cwd: folder },
				terminal: created.root_pane?.terminal_id,
			};
		}),
	);
}
