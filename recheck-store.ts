// Private per-conversation ledger of failure evidence and linked rechecks. Owner-only; no scrollback is collected here.

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { linksDirectory } from "./link-store.ts";
import { MAX_RECHECKS, RECHECK_TTL_MS, type RecheckCase } from "./recheck-model.ts";
import { privateDatabase, withShellOpenLock } from "./shell-open-lock.ts";

export type RecheckScope = { session: string; conversation: string };

async function ledger<T>(scope: RecheckScope, apply: (db: DatabaseSync, key: string) => T) {
	if (!scope.session || !scope.conversation) throw new Error("herdr: conversation required");
	// Server and workers share the database. Keep the lock across short, synchronous ledger operations only.
	return withShellOpenLock("pi-herdr-rechecks", async () => {
		const path = join(await linksDirectory(), "rechecks.sqlite");
		privateDatabase(path);
		const db = new DatabaseSync(path);
		try {
			db.exec(`CREATE TABLE IF NOT EXISTS rechecks (scope TEXT, id TEXT, updated INTEGER, value TEXT, PRIMARY KEY(scope,id));
				CREATE INDEX IF NOT EXISTS recheck_updated ON rechecks(updated)`);
			db.prepare("DELETE FROM rechecks WHERE updated < ?").run(Date.now() - RECHECK_TTL_MS);
			return apply(db, JSON.stringify([scope.session, scope.conversation]));
		} finally {
			db.close();
		}
	});
}

export function listRechecks(scope: RecheckScope): Promise<RecheckCase[]> {
	return ledger(scope, (db, key) =>
		db
			.prepare("SELECT value FROM rechecks WHERE scope=? ORDER BY updated DESC")
			.all(key)
			.map((row) => JSON.parse(String(row.value)) as RecheckCase),
	);
}

export function createRecheck(scope: RecheckScope, item: RecheckCase): Promise<void> {
	return ledger(scope, (db, key) => {
		if (Number(db.prepare("SELECT COUNT(*) AS n FROM rechecks WHERE scope=?").get(key)?.n) >= MAX_RECHECKS)
			throw new Error(`herdr: ${MAX_RECHECKS} recheck records already retained for this conversation`);
		const result = db
			.prepare("INSERT OR IGNORE INTO rechecks VALUES(?,?,?,?)")
			.run(key, item.id, item.updatedAt, JSON.stringify(item));
		if (!result.changes) throw new Error("herdr: recheck record already exists");
	});
}

export function updateRecheck(
	scope: RecheckScope,
	id: string,
	change: (item: RecheckCase) => void,
): Promise<RecheckCase> {
	return ledger(scope, (db, key) => {
		const row = db.prepare("SELECT value FROM rechecks WHERE scope=? AND id=?").get(key, id);
		if (!row) throw new Error("herdr: recheck record unavailable");
		const item = JSON.parse(String(row.value)) as RecheckCase;
		change(item);
		item.updatedAt = Date.now();
		db.prepare("UPDATE rechecks SET value=?,updated=? WHERE scope=? AND id=?").run(
			JSON.stringify(item),
			item.updatedAt,
			key,
			id,
		);
		return item;
	});
}

export function removeRecheck(scope: RecheckScope, id: string): Promise<void> {
	return ledger(scope, (db, key) => {
		const result = db.prepare("DELETE FROM rechecks WHERE scope=? AND id=?").run(key, id);
		if (!result.changes) throw new Error("herdr: recheck record unavailable");
	});
}
