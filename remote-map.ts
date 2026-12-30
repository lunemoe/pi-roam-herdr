// Owner-configured, explicit links between a Pi Roam machine and a saved, enabled Herdr SSH machine profile.
// Nothing here matches hostnames or display names, and nothing adds, removes, enables, disables, authenticates or
// reconnects a Herdr machine: only `herdr machine list --json` is read, and the saved profile id is used verbatim.

import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { HerdrError, type HerdrRun, herdrBinary, runHerdr } from "./herdr-cli.ts";
import type { HerdrTarget } from "./herdr-scope.ts";

/** Herdr 0.9.5 profile ids are 32 lowercase hexadecimal characters; `--machine` accepts the id or a unique label. */
export const PROFILE_ID = /^[a-f0-9]{32}$/;
export const MAX_MAPPINGS = 32;

/** One explicit mapping: a Pi machine thing id to a Herdr saved profile id. */
export type RemoteMapping = { readonly machine: string; readonly profile: string };
export type RemoteMapFile = { readonly version: 1; readonly mappings: readonly RemoteMapping[] };

/** A saved Herdr SSH machine as listed locally; target/credentials are never returned or logged. */
export type SavedHerdrMachine = {
	readonly id: string;
	readonly label: string;
	readonly session: string;
	readonly enabled: boolean;
	readonly selected: boolean;
};

/** A machine as the Pi owner may map it: id, name, and whether the kind is usable here. */
export type MapMachine = {
	readonly machine: string;
	readonly name: string;
	readonly thisDevice: boolean;
};

const validText = (value: unknown, max: number): value is string =>
	typeof value === "string" && value.length > 0 && value.length <= max && !value.includes("\0");

/** The mapping file lives in an owner-only config folder; PI_HERDR_CONFIG_DIR isolates tests and deployments. */
export function remoteMapDirectory(env: NodeJS.ProcessEnv = process.env): string {
	return env.PI_HERDR_CONFIG_DIR || join(homedir(), ".config", "pi-roam-herdr");
}

export function remoteMapPath(env: NodeJS.ProcessEnv = process.env): string {
	return join(remoteMapDirectory(env), "remote-machines.json");
}

function invalid(message: string): never {
	throw new HerdrError("remote_map_invalid", `herdr: ${message}`);
}

function parseMap(text: string): RemoteMapping[] {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		invalid("the saved remote machine mapping file is not valid JSON");
	}
	if (value === null || typeof value !== "object" || Array.isArray(value))
		invalid("the saved remote machine mapping file is invalid");
	const file = value as Record<string, unknown>;
	if (file.version !== 1 || !Array.isArray(file.mappings) || file.mappings.length > MAX_MAPPINGS)
		invalid("the saved remote machine mapping file has an unsupported shape");
	const mappings: RemoteMapping[] = [];
	const machines = new Set<string>();
	const profiles = new Set<string>();
	for (const entry of file.mappings) {
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) invalid("invalid remote mapping entry");
		const { machine, profile } = entry as Record<string, unknown>;
		if (!validText(machine, 200) || typeof profile !== "string" || !PROFILE_ID.test(profile))
			invalid("a remote mapping names an invalid Pi machine or Herdr profile id");
		if (machines.has(machine) || profiles.has(profile))
			invalid("the remote machine mapping file maps a machine or Herdr profile more than once");
		machines.add(machine);
		profiles.add(profile);
		mappings.push({ machine, profile });
	}
	return mappings;
}

/** Reads the owner's mappings; a malformed or insecure file fails closed instead of guessing a target. */
export async function readRemoteMap(env: NodeJS.ProcessEnv = process.env): Promise<RemoteMapping[]> {
	const path = remoteMapPath(env);
	let handle: FileHandle;
	try {
		handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return [];
		if (code === "ELOOP") invalid("the remote machine mapping file must not be a symbolic link");
		throw new HerdrError(
			"remote_map_unreadable",
			`herdr: cannot read the remote machine mapping file (${code ?? "error"})`,
		);
	}
	try {
		const info = await handle.stat();
		if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
			invalid("the remote machine mapping file must be a private regular file owned by this user");
		return parseMap(await handle.readFile("utf8"));
	} finally {
		await handle.close().catch(() => {});
	}
}

async function privateConfigDirectory(env: NodeJS.ProcessEnv): Promise<string> {
	const dir = remoteMapDirectory(env);
	try {
		await mkdir(dir, { mode: 0o700, recursive: true });
	} catch (error) {
		throw new HerdrError(
			"remote_map_write",
			`herdr: cannot create the remote mapping folder (${(error as NodeJS.ErrnoException).code ?? "error"})`,
		);
	}
	const info = await lstat(dir);
	if (info.isSymbolicLink() || !info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
		invalid("the remote mapping folder must be a private directory owned by this user");
	return dir;
}

/** Atomically replaces the mapping file after validating every entry; never writes partial content. */
export async function writeRemoteMap(
	mappings: readonly RemoteMapping[],
	env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
	const checked = parseMap(JSON.stringify({ version: 1, mappings }));
	const dir = await privateConfigDirectory(env);
	const path = join(dir, "remote-machines.json");
	const staging = `${path}.${randomBytes(6).toString("hex")}.tmp`;
	let handle: FileHandle | undefined;
	try {
		handle = await open(staging, "wx", 0o600);
		await handle.writeFile(JSON.stringify({ version: 1, mappings: checked }), "utf8");
		await handle.sync().catch(() => {});
		await handle.close();
		handle = undefined;
		await rename(staging, path);
	} catch (error) {
		await handle?.close().catch(() => {});
		await rm(staging, { force: true }).catch(() => {});
		throw error;
	}
}

/** Environment for read-only local Herdr catalog commands, independent of a deployment's legacy target. */
function catalogEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return { ...env, PI_HERDR_MACHINE: "", PI_HERDR_SESSION: "" };
}

/** Reads saved Herdr SSH machines with `herdr machine list --json`; never calls status, reconnect or mutation commands. */
export async function listSavedHerdrMachines(env: NodeJS.ProcessEnv = process.env): Promise<SavedHerdrMachine[]> {
	let run: HerdrRun;
	try {
		run = await runHerdr(["machine", "list", "--json"], { env: catalogEnv(env), timeoutMs: 10_000 });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new HerdrError("remote_list_failed", `herdr: could not list saved Herdr machines: ${message}`, {
			cause: error,
		});
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(run.stdout.trim() === "" ? "[]" : run.stdout);
	} catch {
		throw new HerdrError("remote_list_failed", "herdr: herdr machine list --json did not answer JSON");
	}
	if (!Array.isArray(parsed) || parsed.length > 128)
		throw new HerdrError("remote_list_failed", "herdr: herdr machine list --json answered an unexpected shape");
	const rows: SavedHerdrMachine[] = [];
	const seen = new Set<string>();
	for (const item of parsed) {
		if (item === null || typeof item !== "object" || Array.isArray(item))
			throw new HerdrError("remote_list_failed", "herdr: herdr machine list --json contains an invalid row");
		const raw = item as Record<string, unknown>;
		if (
			typeof raw.id !== "string" ||
			!PROFILE_ID.test(raw.id) ||
			typeof raw.label !== "string" ||
			raw.label.length > 256 ||
			typeof raw.session !== "string" ||
			raw.session.length > 256 ||
			typeof raw.enabled !== "boolean"
		)
			throw new HerdrError("remote_list_failed", "herdr: herdr machine list --json contains an invalid row");
		if (seen.has(raw.id)) throw new HerdrError("remote_list_failed", "herdr: duplicate saved Herdr machine id");
		seen.add(raw.id);
		rows.push({
			id: raw.id,
			label: raw.label,
			session: raw.session,
			enabled: raw.enabled,
			selected: raw.selected === true,
		});
	}
	return rows;
}

/** Finds one saved profile by exact profile id (mapped targets) or exact id/unique label (legacy env). */
export function findSavedMachine(
	saved: readonly SavedHerdrMachine[],
	selector: string,
	options: { readonly exactIdOnly?: boolean } = {},
): SavedHerdrMachine {
	const matches = options.exactIdOnly
		? saved.filter((row) => row.id === selector)
		: saved.filter((row) => row.id === selector || row.label === selector);
	if (matches.length === 0)
		throw new HerdrError(
			"remote_profile_missing",
			options.exactIdOnly
				? `herdr: the mapped Herdr profile id ${selector} is not among the saved machines`
				: "herdr: the configured Herdr machine is not among the saved machines",
		);
	if (matches.length > 1)
		throw new HerdrError(
			"remote_profile_ambiguous",
			"herdr: the Herdr machine label matches more than one saved machine; use its profile id",
		);
	const machine = matches[0];
	if (!machine.enabled)
		throw new HerdrError(
			"machine_disabled",
			`herdr: Herdr saved machine '${machine.label}' (${machine.id}) is disabled. Enable it in Herdr or change the mapping; this plugin does not enable, add or reconnect machines`,
		);
	return machine;
}

/** Verifies a mapped target against the saved, enabled Herdr catalog at call time. Never reconnects or authenticates. */
export async function verifyMappedProfile(
	profile: string,
	env: NodeJS.ProcessEnv = process.env,
): Promise<SavedHerdrMachine> {
	if (!PROFILE_ID.test(profile)) invalid("a mapped Herdr profile id is invalid");
	return findSavedMachine(await listSavedHerdrMachines(env), profile, { exactIdOnly: true });
}

type MappingAction =
	| { readonly action: "set"; readonly machine: string; readonly profile: string }
	| { readonly action: "remove"; readonly machine: string };

/** Validates an owner mapping change against the current Pi machines and saved Herdr catalog. */
export function planMappingChange(
	current: readonly RemoteMapping[],
	body: unknown,
	machines: readonly MapMachine[],
	saved: readonly SavedHerdrMachine[],
): RemoteMapping[] {
	if (body === null || typeof body !== "object" || Array.isArray(body)) invalid("invalid remote mapping request");
	const raw = body as Record<string, unknown>;
	if (raw.action !== "set" && raw.action !== "remove") invalid("invalid remote mapping action");
	const action: MappingAction =
		raw.action === "set"
			? { action: "set", machine: String(raw.machine ?? ""), profile: String(raw.profile ?? "") }
			: { action: "remove", machine: String(raw.machine ?? "") };
	if (!validText(action.machine, 200)) invalid("a Pi machine id is required");
	const target = machines.find((row) => row.machine === action.machine);
	if (!target)
		throw new HerdrError("remote_machine_unknown", "herdr: that Pi machine is not available to the owner here");
	if (target.thisDevice)
		throw new HerdrError(
			"remote_machine_local",
			"herdr: This device cannot be mapped to a remote Herdr connection; it uses local Herdr",
		);
	if (action.action === "remove") return current.filter((row) => row.machine !== action.machine);
	if (!PROFILE_ID.test(action.profile))
		throw new HerdrError("remote_profile_invalid", "herdr: choose a saved Herdr machine by its profile id");
	const machine = findSavedMachine(saved, action.profile, { exactIdOnly: true });
	if (!machine.enabled)
		throw new HerdrError("machine_disabled", "herdr: the chosen Herdr machine is disabled; enable it in Herdr first");
	if (current.some((row) => row.profile === action.profile && row.machine !== action.machine))
		throw new HerdrError(
			"remote_profile_in_use",
			"herdr: that Herdr machine is already mapped to another Pi machine",
		);
	const next = current.filter((row) => row.machine !== action.machine);
	if (next.length >= MAX_MAPPINGS) invalid(`at most ${MAX_MAPPINGS} remote mappings may be stored`);
	next.push({ machine: action.machine, profile: action.profile });
	return next;
}

/** Env for a Herdr call to a saved profile id: no named session is combined with --machine. */
export function remoteProfileEnv(profile: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	return { ...base, PI_HERDR_MACHINE: profile, PI_HERDR_SESSION: "" };
}

/** Env for a local Herdr call: clears any deployment-wide machine so a local conversation never hits a remote one. */
export function localHerdrEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	return { ...base, PI_HERDR_MACHINE: "" };
}

/** Builds the scoped target for a verified mapped profile. */
export function mappedTarget(machine: string, profile: string, label?: string, base = process.env): HerdrTarget {
	return {
		kind: "remote",
		machine,
		profile,
		...(label === undefined ? {} : { label }),
		env: remoteProfileEnv(profile, base),
		key: `remote:${profile}:${machine}`,
	};
}

/** Builds the scoped target for an explicit deployment-wide PI_HERDR_MACHINE (legacy) or a local session. */
export function localTarget(
	machine: string | null,
	legacy: { readonly profile: string; readonly label?: string } | undefined,
	base = process.env,
): HerdrTarget {
	if (legacy !== undefined) {
		return {
			kind: "remote",
			machine,
			profile: legacy.profile,
			...(legacy.label === undefined ? {} : { label: legacy.label }),
			legacy: true,
			env: remoteProfileEnv(legacy.profile, base),
			key: `remote:${legacy.profile}:${machine ?? "legacy"}`,
		};
	}
	return { kind: "local", machine, env: localHerdrEnv(base), key: `local:${machine ?? "none"}` };
}

/** The Herdr binary, re-exported for tests that check saved-machine calls do not use a deployment target. */
export { herdrBinary };
