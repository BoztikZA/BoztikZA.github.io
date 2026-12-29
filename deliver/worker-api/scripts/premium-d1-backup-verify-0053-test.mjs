import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyMigratedBackup0053 } from "./premium-d1-backup-verify-0053.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const migrations = resolve(HERE, "../migrations");
const dir = mkdtempSync(join(tmpdir(), "boztik-premium-d1-verify-0053-"));

const allMigrations = readdirSync(migrations)
  .filter((name) => /^\d{4}_.+\.sql$/.test(name))
  .sort();
assert.equal(allMigrations.at(-1), "0053_learning_premium_storage_provider.sql");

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
  // 1. Valid migrated backup at 0053.
  const validPath = join(dir, "valid-0053.sql");
  writeFileSync(validPath, buildFixture(), { mode: 0o600 });
  const beforeHash = createHash("sha256").update(readFileSync(validPath)).digest("hex");
  const report = verifyMigratedBackup0053(validPath, migrations);
  const afterHash = createHash("sha256").update(readFileSync(validPath)).digest("hex");

  assert.equal(report.mode, "offline-migrated-backup-verify-0053");
  assert.equal(report.productionAccess, false);
  assert.equal(report.backup.latestMigration, "0053_learning_premium_storage_provider.sql");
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
  assert.throws(() => verifyMigratedBackup0053(missingPath, migrations), /missing migration/);

  // 3. Unexpected migration.
  const unexpectedPath = join(dir, "unexpected.sql");
  writeFileSync(
    unexpectedPath,
    buildFixture(allMigrations, "INSERT INTO d1_migrations (name) VALUES ('0054_unexpected.sql');"),
    { mode: 0o600 },
  );
  assert.throws(() => verifyMigratedBackup0053(unexpectedPath, migrations), /unexpected migration/);

  // 4. Incorrect migration order.
  const reordered = [...allMigrations];
  [reordered[reordered.length - 1], reordered[reordered.length - 2]] = [reordered[reordered.length - 2], reordered[reordered.length - 1]];
  const orderPath = join(dir, "wrong-order.sql");
  writeFileSync(orderPath, buildFixture(reordered), { mode: 0o600 });
  assert.throws(() => verifyMigratedBackup0053(orderPath, migrations), /order|migration/);

  // 5. Missing Premium table.
  const missingTablePath = join(dir, "missing-table.sql");
  writeFileSync(
    missingTablePath,
    buildFixture(allMigrations, "DROP TABLE learning_premium_content;"),
    { mode: 0o600 },
  );
  assert.throws(() => verifyMigratedBackup0053(missingTablePath, migrations), /missing required table/);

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
  assert.throws(() => verifyMigratedBackup0053(fkPath, migrations), /foreign-key|FOREIGN KEY/);

  console.log("all Premium D1 0053 backup verification tests passed");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
