// Offline regression tests for the read-only Premium D1 schema preflight.
//   npx tsx scripts/premium-database-readiness-test.mts
import assert from "node:assert/strict";
import { PREMIUM_MIGRATIONS, inspectPremiumDatabaseReadiness } from "../src/learning/premium/database-readiness.ts";
import { SqliteD1 } from "./lib/sqlite-d1.mts";

const makeDb = () => {
  const db = new SqliteD1();
  db.raw.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT DEFAULT CURRENT_TIMESTAMP)");
  const insert = db.raw.prepare("INSERT INTO d1_migrations (name) VALUES (?)");
  for (const name of PREMIUM_MIGRATIONS) insert.run(name);
  return db;
};
const envFor = (db: SqliteD1) => ({ DB: db as any }) as any;

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed += 1; console.log("  ok  " + name); }
  catch (cause) { console.error("  FAIL " + name, cause); throw cause; }
}

console.log("Premium D1 database readiness");
await test("complete migration ledger and actual schema report ready without writes", async () => {
  const db = makeDb();
  const before = db.raw.prepare("SELECT COUNT(*) AS n FROM d1_migrations").get() as { n: number };
  const result = await inspectPremiumDatabaseReadiness(envFor(db));
  const after = db.raw.prepare("SELECT COUNT(*) AS n FROM d1_migrations").get() as { n: number };
  assert.equal(result.status, "ready");
  assert.equal(result.ready, true);
  assert.equal(result.expectedMigrationCount, 16);
  assert.equal(result.appliedMigrationCount, 16);
  assert.deepEqual(result.missingMigrations, []);
  assert.deepEqual(result.missingTables, []);
  assert.deepEqual(result.missingColumns, []);
  assert.deepEqual(result.missingIndexes, []);
  assert.equal(after.n, before.n, "preflight does not write migration records");
});

await test("missing migration is reported even when tables happen to exist", async () => {
  const db = makeDb();
  db.raw.prepare("DELETE FROM d1_migrations WHERE name = ?").run("0056_learning_premium_checkout_recovery.sql");
  const result = await inspectPremiumDatabaseReadiness(envFor(db));
  assert.equal(result.status, "blocked");
  assert.equal(result.ready, false);
  assert.deepEqual(result.missingMigrations, ["0056_learning_premium_checkout_recovery.sql"]);
});

await test("missing Premium table is reported", async () => {
  const db = makeDb();
  db.raw.exec("DROP TABLE learning_premium_exam_review_unlocks");
  const result = await inspectPremiumDatabaseReadiness(envFor(db));
  assert.equal(result.status, "blocked");
  assert.ok(result.missingTables.includes("learning_premium_exam_review_unlocks"));
});

await test("missing critical column is reported", async () => {
  const db = makeDb();
  db.raw.exec("DROP INDEX idx_learning_premium_content_provider; ALTER TABLE learning_premium_content DROP COLUMN storage_provider");
  const result = await inspectPremiumDatabaseReadiness(envFor(db));
  assert.equal(result.status, "blocked");
  assert.deepEqual(result.missingColumns.find((row) => row.table === "learning_premium_content")?.columns, ["storage_provider"]);
});

await test("missing persisted checkout origin blocks Premium readiness", async () => {
  const db = makeDb();
  db.raw.exec("ALTER TABLE learning_purchases DROP COLUMN checkout_create_origin");
  const result = await inspectPremiumDatabaseReadiness(envFor(db));
  assert.equal(result.status, "blocked");
  assert.deepEqual(result.missingColumns.find((row) => row.table === "learning_purchases")?.columns, ["checkout_create_origin"]);
});

await test("missing purchase reconciliation lease column blocks Premium readiness", async () => {
  const db = makeDb();
  db.raw.exec("ALTER TABLE learning_purchases DROP COLUMN reconciliation_until");
  const result = await inspectPremiumDatabaseReadiness(envFor(db));
  assert.equal(result.status, "blocked");
  assert.deepEqual(result.missingColumns.find((row) => row.table === "learning_purchases")?.columns, ["reconciliation_until"]);
});

await test("missing webhook claim index blocks Premium readiness", async () => {
  const db = makeDb();
  db.raw.exec("DROP INDEX idx_learning_premium_events_claim");
  const result = await inspectPremiumDatabaseReadiness(envFor(db));
  assert.equal(result.status, "blocked");
  assert.equal(result.ready, false);
  assert.deepEqual(result.missingIndexes, ["idx_learning_premium_events_claim"]);
});

await test("missing unique open-purchase index blocks Premium readiness", async () => {
  const db = makeDb();
  db.raw.exec("DROP INDEX uq_learning_purchases_one_open_per_learner_course");
  const result = await inspectPremiumDatabaseReadiness(envFor(db));
  assert.equal(result.status, "blocked");
  assert.equal(result.ready, false);
  assert.deepEqual(result.missingIndexes, ["uq_learning_purchases_one_open_per_learner_course"]);
});

await test("missing migration ledger fails closed without exposing database errors", async () => {
  const db = new SqliteD1();
  const result = await inspectPremiumDatabaseReadiness(envFor(db));
  assert.equal(result.status, "unavailable");
  assert.equal(result.ready, false);
  assert.equal(result.detailCode, "migration_tracking_unavailable");
  assert.ok(!JSON.stringify(result).includes("no such table"));
});

await test("schema inspection errors fail closed with bounded status", async () => {
  const db = makeDb();
  const broken = { DB: { prepare(sql: string) {
    if (/^\s*PRAGMA\s+table_info\s*\(/i.test(sql)) throw new Error("sensitive SQL detail");
    return db.prepare(sql);
  } } } as any;
  const result = await inspectPremiumDatabaseReadiness(broken);
  assert.equal(result.status, "unavailable");
  assert.equal(result.ready, false);
  assert.equal(result.detailCode, "schema_inspection_failed");
  assert.ok(!JSON.stringify(result).includes("sensitive SQL detail"));
});

console.log(`\\n${passed} Premium D1 readiness tests passed`);
