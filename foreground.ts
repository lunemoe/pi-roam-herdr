// What runs in front of a pane's shell now, read from Herdr's pane process info. Shared by agent run and owner service
// starts so both refuse to type into a shell that is not at its prompt.

import { herdr } from "./herdr-cli.ts";

export type PaneForeground = { readonly busy: boolean; readonly names: string[] };

/** Whether the pane's shell is at its prompt, and the processes in front of it otherwise. Throws when unverifiable. */
export async function paneForeground(paneId: string): Promise<PaneForeground> {
	let result: unknown;
	try {
		result = await herdr(["pane", "process-info", "--pane", paneId], { timeoutMs: 5000 });
	} catch (error) {
		throw new Error(`cannot confirm the foreground shell: ${error instanceof Error ? error.message : String(error)}`);
	}
	const info = (
		result as {
			process_info?: {
				shell_pid?: number;
				foreground_processes?: { pid?: number; name?: string; cmdline?: string }[];
			};
		}
	)?.process_info;
	if (!info?.shell_pid) throw new Error("could not verify the foreground shell");
	const processes = info.foreground_processes ?? [];
	const shell = processes.find((p) => p.pid !== undefined && p.pid === info.shell_pid);
	return {
		busy: shell === undefined || processes.length !== 1,
		names: processes.map((p) => p.name ?? p.cmdline ?? "?"),
	};
}
