// Only these facts cross the owner route. Titles, argv, OSC messages, labels, machine targets and diagnostics stay out.
const statuses = ["live", "idle", "working", "blocked", "done", "error"] as const;
const reasons = ["permission", "question", "auth"] as const;
const phases = ["loading", "ready", "retrying", "unavailable", "invalid", "timeout", "oversize"] as const;

type Terminal = {
	address: string;
	status: (typeof statuses)[number];
	kind?: (typeof reasons)[number];
	progress?: number;
};

export type CoreSnapshot = {
	phase: (typeof phases)[number];
	terminals: Terminal[];
	truncated: boolean;
};

const LIMIT = 100;
function member<T extends string>(values: readonly T[], value: unknown): value is T {
	return typeof value === "string" && values.some((item) => item === value);
}
function address(value: unknown): value is string {
	return typeof value === "string" && value.length <= 128 && /^(?:[a-zA-Z0-9._-]+\/)*t[a-z0-9]+$/.test(value);
}
function percentage(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
}

/** `hc ls --json` uses the whole address (including the remote machine prefix) as identity. */
export function coreList(value: unknown): Pick<CoreSnapshot, "terminals" | "truncated"> | undefined {
	const rows = Array.isArray(value) ? value : (value as { terminals?: unknown } | null)?.terminals;
	if (!Array.isArray(rows)) return;
	const terminals = new Map<string, Terminal>();
	for (const row of rows) {
		if (!address(row?.address)) return;
		if (row.state === "finished") continue;
		if (terminals.size === LIMIT && !terminals.has(row.address))
			return { terminals: [...terminals.values()], truncated: true };
		const status = row.status;
		const item: Terminal = { address: row.address, status: member(statuses, status?.state) ? status.state : "live" };
		if (item.status === "blocked" && member(reasons, status.kind)) item.kind = status.kind;
		if ((item.status === "working" || item.status === "blocked") && percentage(status.progress))
			item.progress = status.progress;
		terminals.set(item.address, item);
	}
	return { terminals: [...terminals.values()], truncated: false };
}

export function isCoreSnapshot(value: unknown): value is CoreSnapshot {
	const data = value as Partial<CoreSnapshot> | null;
	return (
		member(phases, data?.phase) &&
		typeof data?.truncated === "boolean" &&
		Array.isArray(data.terminals) &&
		data.terminals.length <= LIMIT &&
		data.terminals.every(
			(row) =>
				address(row?.address) &&
				member(statuses, row.status) &&
				(row.kind === undefined || member(reasons, row.kind)) &&
				(row.progress === undefined || percentage(row.progress)),
		)
	);
}
