import { isAbsolute } from "node:path";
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
import { serialByKey } from "./pane-lock.ts";
import { isShellName, nextShellName } from "./shell.ts";
import { withShellOpenLock } from "./shell-open-lock.ts";

const openSerial = serialByKey();
function fail(message: string): never {
	throw new Error(`herdr: ${message}`);
}
/** Both the agent tool and the owner UI use the same Herdr metadata and naming rules. */
export function openShell(
	session: string,
	name: string | undefined,
	cwd: string | undefined,
	localFolder: () => string | Promise<string>,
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
			const remote = process.env.PI_HERDR_MACHINE?.trim();
			if (remote && (!cwd || !isAbsolute(cwd))) fail("A remote Herdr shell needs an absolute cwd on that machine");
			const folder = remote && cwd ? cwd : await localFolder();
			const label = `π ${shell} · ${session.slice(0, 6)}`;
			const created = (await herdr(["workspace", "create", "--cwd", folder, "--label", label, "--no-focus"])) as {
				workspace?: { workspace_id?: string };
				tab?: { tab_id?: string };
				root_pane?: { pane_id?: string; terminal_id?: string };
			};
			const paneId = created?.root_pane?.pane_id;
			const workspace = created?.workspace?.workspace_id;
			const tab = created?.tab?.tab_id;
			if (paneId === undefined || workspace === undefined) fail("Herdr created no workspace and pane for the shell");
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
				// Never leave an untagged pane behind: without the tokens no call of this session can find it.
				await herdr(["pane", "close", paneId]).catch(() => undefined);
				fail(`could not tag the new pane: ${errorText(error)}`);
			}
			return {
				value: { shell, pane: paneId, workspace, tab: tab ?? "", cwd: folder },
				terminal: created.root_pane?.terminal_id,
			};
		}),
	);
}
