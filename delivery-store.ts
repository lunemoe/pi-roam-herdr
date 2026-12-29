// Separate private ledger for opt-in tasks. Nothing from pane scrollback is collected in the background.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Delivery, DeliveryScope } from "./delivery-model.ts";
import { linksDirectory } from "./link-store.ts";
import { privateDatabase, withShellOpenLock } from "./shell-open-lock.ts";

const WEEK = 7 * 86400000;
// Server and workers share the database. Keep the lock only across short, synchronous ledger operations.
async function ledger<T>(scope: DeliveryScope, apply: (db: DatabaseSync, key: string) => T) {
	if (!scope.session || !scope.conversation) throw new Error("herdr: conversation required");
	return withShellOpenLock("pi-herdr-deliveries", async () => {
		const path = join(await linksDirectory(), "deliveries.sqlite");
		privateDatabase(path);
		const db = new DatabaseSync(path);
		try {
			db.exec(`CREATE TABLE IF NOT EXISTS tasks (scope TEXT, id TEXT, updated INTEGER, value TEXT, PRIMARY KEY(scope,id));
				CREATE INDEX IF NOT EXISTS updated ON tasks(updated)`);
			db.prepare("DELETE FROM tasks WHERE updated < ?").run(Date.now() - WEEK);
			return apply(db, JSON.stringify([scope.session, scope.conversation]));
		} finally {
			db.close();
		}
	});
}

export function listDeliveries(scope: DeliveryScope) {
	return ledger(scope, (db, key) =>
		db
			.prepare("SELECT value FROM tasks WHERE scope=? ORDER BY updated DESC")
			.all(key)
			.map((row) => JSON.parse(String(row.value)) as Delivery),
	);
}
export function createDelivery(task: Delivery) {
	return ledger(task.link, (db, key) => {
		if (Number(db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE scope=?").get(key)?.n) >= 64)
			throw new Error("herdr: 64 tracked tasks already retained for this conversation");
		const result = db
			.prepare("INSERT OR IGNORE INTO tasks VALUES(?,?,?,?)")
			.run(key, task.taskId, task.created, JSON.stringify(task));
		if (!result.changes)
			throw new Error("herdr: task ID already recorded. Check delivery before sending anything else");
	});
}
/** Drop a task whose native submission never started. Never removes a sent or annotated task. */
export function removeUnsentDelivery(scope: DeliveryScope, taskId: string) {
	return ledger(scope, (db, key) => {
		const row = db.prepare("SELECT value FROM tasks WHERE scope=? AND id=?").get(key, taskId);
		if (!row) return;
		const task = JSON.parse(String(row.value)) as Delivery;
		if (task.submission !== "uncertain" || task.notes.length !== 0) return;
		db.prepare("DELETE FROM tasks WHERE scope=? AND id=?").run(key, taskId);
	});
}
export function updateDelivery(scope: DeliveryScope, taskId: string, change: (task: Delivery) => void) {
	return ledger(scope, (db, key) => {
		const row = db.prepare("SELECT value FROM tasks WHERE scope=? AND id=?").get(key, taskId);
		if (!row) throw new Error("herdr: task unavailable");
		const task = JSON.parse(String(row.value)) as Delivery;
		change(task);
		db.prepare("UPDATE tasks SET value=?,updated=? WHERE scope=? AND id=?").run(
			JSON.stringify(task),
			Date.now(),
			key,
			taskId,
		);
		return task;
	});
}
