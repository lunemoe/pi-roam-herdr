// Chord rejects a built-in plugin contract nested under the plugin's own node_modules.
// Give the test plugin and the installed host separate real roots, as in production.
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const stage = await mkdtemp(join(tmpdir(), "pi-roam-herdr-"));
try {
	const root = join(stage, "pi-roam-herdr");
	await cp(process.cwd(), root, {
		recursive: true,
		filter: (path) => !["node_modules", ".git"].includes(basename(path)) && !/^core(?:\.\d+)?$/.test(basename(path)),
	});
	await symlink(join(process.cwd(), "node_modules"), join(stage, "node_modules"), "dir");
	const page = process.argv.includes("--page");
	const result = spawnSync(
		process.execPath,
		[
			"--disable-warning=ExperimentalWarning",
			"--import",
			"@earendil-works/pi-roam/v1/testing/register",
			"--test",
			"--test-timeout=120000",
			"--test-concurrency=4",
			...(page ? ["--test-force-exit", "test/*.test.tsx"] : ["test/*.test.ts"]),
		],
		{
			cwd: root,
			stdio: "inherit",
			env: {
				...process.env,
				PI_HERDR_BIN: join(stage, "no-live-herdr"),
				PI_HERDR_MACHINE: "",
				PI_HERDR_CORE_BIN: "",
				PI_HERDR_HISTORY: "",
				PI_HERDR_SCOPE: "",
				PI_HERDR_SESSION: "",
				PI_HERDR_CONFIG_DIR: join(stage, "plugin-config"),
				TMPDIR: stage,
			},
		},
	);
	if (result.error) throw result.error;
	process.exitCode = result.status ?? 1;
} finally {
	await rm(stage, { recursive: true, force: true });
}
