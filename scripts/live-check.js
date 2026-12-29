// Run this function in Pi Roam Code Mode with the installed plugin. See CONTRIBUTING.md.
// Only the two shells successfully opened here may be used or closed. Never log their terminal contents.
async function liveCheck(tools) {
	const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
	const shell = `check-${suffix}`;
	const other = `second-${suffix}`;
	const created = new Map();
	const passed = [];
	const run = tools.zero__herdr__tools__run;
	const list = async () => (await tools.zero__herdr__tools__list({ recent: true })).shells;
	function check(ok, step) {
		if (!ok) throw new Error(`Live Herdr check failed at ${step}`);
		passed.push(step);
	}
	async function refused(args, reason, step) {
		try {
			await run(args);
		} catch (error) {
			check(reason.test(String(error)), step);
			return;
		}
		throw new Error(`Live Herdr check did not refuse ${step}`);
	}
	const before = await list();
	if (before.some((r) => r.shell === shell || r.shell === other)) throw new Error("Shell name collision");
	try {
		const directories = [];
		for (const name of [shell, other]) {
			const opened = await tools.zero__herdr__tools__open(name === shell ? { name } : { name, cwd: "." });
			directories.push(opened.cwd);
			created.set(name, opened.pane);
		}
		check(created.get(other) !== created.get(shell), "separate terminals");
		check(directories[0] && directories[0] === directories[1], "default and relative project directories");
		const initial = await run({
			shell,
			command: String.raw`export HERDR_LIVE_CHECK=ok; printf '\033]8;;https://example.org\033\\链接\033]8;;\033\\\n'; (exit 7)`,
			timeout: 15,
		});
		check(initial.exitCode === 7 && initial.output === "链接\n", "exit code and hyperlink");
		const start = await run({ shell, command: 'echo "$HERDR_LIVE_CHECK"; /usr/bin/sleep 3; echo end', timeout: 1 });
		check(start.timedOut && start.output === "ok\n", "timeout preserves environment");
		const preview = await run({ shell, preview: start.runId });
		check(preview.runId === start.runId && preview.output.startsWith("ok\n"), "preview without collection");
		const independent = await run({
			shell: other,
			command: 'test -z "$HERDR_LIVE_CHECK" && /usr/bin/sleep 3',
			timeout: 12,
		});
		check(independent.exitCode === 0, "parallel shell");
		const row = (await list()).find((r) => r.shell === shell);
		check(row.lastRun.id === start.runId && row.lastRun.state === "ready", "awaiting collection");
		check(!("output" in row.lastRun || "command" in row.lastRun), "summary excludes contents");
		await refused({ shell, collect: initial.runId }, /No pending Herdr command matching/, "stale ID refused");
		await refused({ shell, command: "echo unexpected" }, /uncollected result/, "uncollected result protected");
		const done = await run({ shell, collect: start.runId, timeout: 6 });
		check(done.runId === start.runId && done.exitCode === 0 && done.output === "ok\nend\n", "collect once");
		await refused(
			{ shell, collect: start.runId },
			/No pending Herdr command matching/,
			"repeated collection refused",
		);
		const long = await run({ shell, command: `node -e 'process.stdout.write("🧪".repeat(32000)+"!")'`, timeout: 10 });
		check(long.output === `${"🧪".repeat(31999)}!` && long.skipped === 2, "Unicode output tail");
		const large = await run({
			shell,
			command: `node -e 'process.stdout.write("界🧪".repeat(180000));setTimeout(()=>process.stdout.write("end"),3600)'`,
			timeout: 1,
		});
		const retry = await run({ shell, collect: large.runId, timeout: 1 });
		const final = await run({ shell, collect: large.runId, timeout: 12 });
		check(
			large.timedOut &&
				retry.timedOut &&
				retry.runId === large.runId &&
				final.runId === large.runId &&
				final.exitCode === 0 &&
				final.output.endsWith("end") &&
				final.output.length + final.skipped === 540003 &&
				!final.output.includes("�"),
			"repeated wait and large Unicode output",
		);
		const running = await run({ shell, command: "echo before; /usr/bin/sleep 45", timeout: 1 });
		check(running.timedOut && running.output.startsWith("before"), "started interruptible job");
		await tools.zero__herdr__tools__send({ shell, keys: ["ctrl+c"], waitMs: 500 });
		const interrupted = await run({ shell, collect: running.runId, timeout: 8 });
		check(interrupted.runId === running.runId && interrupted.interrupted, "interrupt and collect");
		check((await run({ shell, command: "echo recovered", timeout: 8 })).output === "recovered\n", "reuse shell");
	} finally {
		for (const [name, pane] of created) {
			const current = (await list()).find((r) => r.shell === name);
			if (current?.pane === pane && current.controlUntil === undefined) {
				await tools.zero__herdr__tools__close({ shell: name });
			}
		}
		const after = await list();
		check(!after.some((r) => created.has(r.shell)), "removed test shells");
		check(
			before.every((r) => after.some((a) => a.shell === r.shell && a.pane === r.pane)),
			"original panes present",
		);
	}
	return passed;
}

export default liveCheck;
