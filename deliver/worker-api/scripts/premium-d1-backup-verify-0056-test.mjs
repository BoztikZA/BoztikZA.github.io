import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyMigratedBackup0056 } from "./premium-d1-backup-verify-0056.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const migrations = resolve(HERE, "../migrations");
const dir = mkdtempSync(join(tmpdir(), "boztik-premium-d1-verify-0056-"));

const allMigrations = readdirSync(migrations)
  .filter((name) => /^\d{4}_.+\.sql$/.test(name) && name <= "0056_learning_premium_checkout_recovery.sql")
  .sort();
assert.equal(allMigrations.at(-1), "0056_learning_premium_checkout_recovery.sql");

function buildFixture(names = allMigrations, extraSql = "") {
  return [
    "PRAGMA foreign_keys = OFF;",
    ...names.map((name) => readFileSync(join(migrations, name), "utf8")),
    "CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, applied_at TEXT DEFAULT CURRENT_TIMESTAMP);",
    ...names.map((name) => `INSERT INTO d1_migrations (name) VALUES ('${name}');`),
    `INSERT INTO learning_learners
      (id, public_ref, token_hash, recovery_hash, name, created_at, last_seen_at)
      VALUES ('learner-syn', 'LN-SYN001', '${"a".repeat(64)}', '${"b".repeat(64)}', 'Synthetic Learner', 1700000000, 1700000000);`,
    extraSql,
    "PRAGMA foreign_keys = ON;",
  ].join("\n");
}

try {
  // 1. Valid migrated backup at 0056.
  const validPath = join(dir, "valid-0056.sql");
  writeFileSync(validPath, buildFixture(), { mode: 0o600 });
  const beforeHash = createHash("sha256").update(readFileSync(validPath)).digest("hex");
  const report = verifyMigratedBackup0056(validPath, migrations);
  const afterHash = createHash("sha256").update(readFileSync(validPath)).digest("hex");

  assert.equal(report.mode, "offline-migrated-backup-verify-0056");
  assert.equal(report.productionAccess, false);
  assert.equal(report.backup.latestMigration, "0056_learning_premium_checkout_recovery.sql");
  assert.equal(report.backup.migrationCount, allMigrations.length);
  assert.equal(report.schema.requiredTablesPresent, true);
  assert.equal(report.schema.requiredColumnsPresent, true);
  assert.equal(report.tableCounts.learning_learners, 1);
  assert.equal(report.integrity, "ok");
  assert.equal(report.foreignKeyViolations, 0);
  assert.equal(report.originalBackupModified, false);
  assert.equal(beforeHash, afterHash);
  // Ensure no PII leaks into report JSON.
  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes("Synthetic Learner"));
  assert.ok(!serialized.includes("LN-SYN001"));

  // 2. Missing migration.
  const missingPath = join(dir, "missing.sql");
  writeFileSync(missingPath, buildFixture(allMigrations.slice(0, -1)), { mode: 0o600 });
  assert.throws(() => verifyMigratedBackup0056(missingPath, migrations), /missing migration/);

  // 3. Unexpected migration.
  const unexpectedPath = join(dir, "unexpected.sql");
  writeFileSync(
    unexpectedPath,
    buildFixture(allMigrations, "INSERT INTO d1_migrations (name) VALUES ('0054_unexpected.sql');"),
    { mode: 0o600 },
  );
  assert.throws(() => verifyMigratedBackup0056(unexpectedPath, migrations), /unexpected migration/);

  // 4. Genuine numeric sequence violation (0056 before 0052).
  const reordered = [...allMigrations];
  [reordered[reordered.length - 1], reordered[reordered.length - 2]] = [reordered[reordered.length - 2], reordered[reordered.length - 1]];
  const orderPath = join(dir, "wrong-order.sql");
  writeFileSync(orderPath, buildFixture(reordered), { mode: 0o600 });
  assert.throws(() => verifyMigratedBackup0056(orderPath, migrations), /numeric order violation/);

  // 4b. Same numeric prefix historical order (0033_retire_store_promotions.sql before 0033_learning_feedback.sql) is accepted.
  const histOrder = [...allMigrations];
  const iRetire = histOrder.indexOf("0033_retire_store_promotions.sql");
  const iFeedback = histOrder.indexOf("0033_learning_feedback.sql");
  assert.ok(iRetire >= 0 && iFeedback >= 0);
  [histOrder[iRetire], histOrder[iFeedback]] = [histOrder[iFeedback], histOrder[iRetire]];
  const histPath = join(dir, "hist-0033-order.sql");
  const histSql = buildFixture(allMigrations).replace(
    `INSERT INTO d1_migrations (name) VALUES ('0033_learning_feedback.sql');\nINSERT INTO d1_migrations (name) VALUES ('0033_retire_store_promotions.sql');`,
    `INSERT INTO d1_migrations (name) VALUES ('0033_retire_store_promotions.sql');\nINSERT INTO d1_migrations (name) VALUES ('0033_learning_feedback.sql');`,
  );
  writeFileSync(histPath, histSql, { mode: 0o600 });
  const histReport = verifyMigratedBackup0056(histPath, migrations);
  assert.equal(histReport.backup.latestMigration, "0056_learning_premium_checkout_recovery.sql");
  assert.equal(histReport.backup.migrationCount, allMigrations.length);

  // 4c. Duplicate migration record (simulated without UNIQUE constraint in ledger).
  const dupPath = join(dir, "duplicate.sql");
  const dupSql = buildFixture(allMigrations)
    .replace("name TEXT UNIQUE NOT NULL", "name TEXT NOT NULL")
    .replace("PRAGMA foreign_keys = ON;", "INSERT INTO d1_migrations (name) VALUES ('0056_learning_premium_checkout_recovery.sql');\nPRAGMA foreign_keys = ON;");
  writeFileSync(dupPath, dupSql, { mode: 0o600 });
  assert.throws(() => verifyMigratedBackup0056(dupPath, migrations), /duplicate migration/);

  // 5. Missing Premium table.
  const missingTablePath = join(dir, "missing-table.sql");
  writeFileSync(
    missingTablePath,
    buildFixture(allMigrations, "DROP TABLE learning_premium_content;"),
    { mode: 0o600 },
  );
  assert.throws(() => verifyMigratedBackup0056(missingTablePath, migrations), /missing required table/);

  // 6. Foreign-key violation.
  const fkPath = join(dir, "fk-violation.sql");
  writeFileSync(
    fkPath,
    buildFixture(
      allMigrations,
      "CREATE TABLE fk_parent (id TEXT PRIMARY KEY); CREATE TABLE fk_child (pid TEXT REFERENCES fk_parent(id)); INSERT INTO fk_child VALUES ('orphan');",
    ),
    { mode: 0o600 },
  );
  assert.throws(() => verifyMigratedBackup0056(fkPath, migrations), /foreign-key|FOREIGN KEY/);

  console.log("all Premium D1 0056 backup verification tests passed");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
