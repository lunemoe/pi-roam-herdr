// Shapes of the Herdr snapshot and its rows. Browser-safe: no Node imports.

import type { GitEvidence } from "./recheck-model.ts";

/** A Herdr workspace, as the snapshot and the list commands give it. */
export type HerdrWorkspace = {
	readonly workspace_id: string;
	readonly label?: string;
	readonly number?: number;
	readonly focused?: boolean;
	readonly active_tab_id?: string;
	readonly tab_count?: number;
	readonly pane_count?: number;
	readonly agent_status?: string;
};

/** A Herdr tab. */
export type HerdrTab = {
	readonly tab_id: string;
	readonly workspace_id: string;
	readonly label?: string;
	readonly number?: number;
	readonly focused?: boolean;
	readonly pane_count?: number;
	readonly agent_status?: string;
};

/** A Herdr pane, with the display-only metadata this plugin reports on the panes it opens. */
export type HerdrPane = {
	/** Added by the owner-only snapshot route. No commands or output here. */
	readonly supportsInterrupt?: boolean;
	readonly viewport?: { readonly width: number; readonly height: number };
	readonly controlUntil?: number | null;
	readonly lastRun?: Pick<
		RunInfo,
		"id" | "state" | "startedAt" | "finishedAt" | "exitCode" | "conversation" | "uncollected" | "discarded"
	>;
	readonly pane_id: string;
	readonly workspace_id: string;
	readonly tab_id: string;
	readonly terminal_id?: string;
	readonly label?: string;
	readonly display_agent?: string;
	readonly cwd?: string;
	readonly foreground_cwd?: string;
	readonly title?: string;
	readonly terminal_title?: string;
	readonly terminal_title_stripped?: string;
	readonly tokens?: Readonly<Record<string, string>>;
	readonly agent?: string;
	readonly agent_status?: string;
	readonly focused?: boolean;
	readonly revision?: number;
	readonly scroll?: { readonly viewport_rows?: number; readonly offset_from_bottom?: number };
};

/** A Herdr agent, as the snapshot gives it. */
export type HerdrAgent = {
	readonly pane_id: string;
	readonly terminal_id?: string;
	readonly workspace_id?: string;
	readonly tab_id?: string;
	readonly agent?: string;
	readonly display_agent?: string;
	readonly name?: string;
	readonly agent_status?: string;
	readonly focused?: boolean;
	readonly cwd?: string;
	readonly terminal_title?: string;
	readonly revision?: number;
};

/** Owner-approved association, scoped to a single Pi conversation. */
export type TerminalLink = {
	readonly session: string;
	readonly conversation: string;
	readonly terminal: string;
	readonly agent?: string;
	readonly name?: string;
	readonly since: number;
	readonly prompt?: boolean;
};
/** One Herdr session with optional owner-only context. */
export type HerdrSnapshot = {
	readonly links?: readonly TerminalLink[];
	readonly globalAccess?: boolean;
	readonly layouts?: readonly {
		readonly panes?: readonly { readonly pane_id: string; readonly rect?: HerdrPane["viewport"] }[];
	}[];
	readonly version?: string;
	readonly focused_workspace_id?: string;
	readonly focused_tab_id?: string;
	readonly focused_pane_id?: string;
	readonly workspaces?: readonly HerdrWorkspace[];
	readonly tabs?: readonly HerdrTab[];
	readonly panes?: readonly HerdrPane[];
	readonly agents?: readonly HerdrAgent[];
};

/** Owner-visible local command preview. Times are Unix milliseconds, skipped counts omitted raw bytes. */
export type RunInfo = {
	readonly id: string;
	readonly command: string;
	readonly uncollected?: boolean;
	readonly discarded?: boolean;
	readonly conversation?: string;
	readonly cwd?: string;
	readonly state: "pending" | "running" | "ready" | "unknown" | "completed" | "interrupted" | "exited";
	readonly startedAt: number;
	readonly finishedAt?: number;
	readonly exitCode: number | null;
	readonly output: string;
	readonly skipped: number;
	/** True when earlier output exceeded the bounded retention cap (or capture ended incomplete) and was omitted. */
	readonly truncated?: boolean;
	/** Git state observed when the run was archived; absent in older history records. */
	readonly git?: GitEvidence;
};
