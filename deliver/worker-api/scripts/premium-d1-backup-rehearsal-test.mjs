import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rehearsePremiumMigrationsAgainstBackup } from "./premium-d1-backup-rehearsal.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const migrations = resolve(HERE, "../migrations");
const dir = mkdtempSync(join(tmpdir(), "boztik-premium-d1-rehearsal-"));
const backup = join(dir, "baseline.sql");
const wrongBaseline = join(dir, "wrong-baseline.sql");
const corruptMigrations = join(dir, "corrupt-migrations");
const fixture = `
PRAGMA foreign_keys = OFF;
CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
INSERT INTO d1_migrations (id, name) VALUES (40, '0040_spotlight_cleanup_retries.sql');
CREATE TABLE learning_learners (id TEXT PRIMARY KEY);
INSERT INTO learning_learners (id) VALUES ('learner-fixture');
CREATE TABLE learning_certificates (
  id TEXT PRIMARY KEY,
  learner_id TEXT NOT NULL,
  issued_at INTEGER NOT NULL
);
INSERT INTO learning_certificates (id, learner_id, issued_at) VALUES ('cert-fixture', 'learner-fixture', 1700000000);
CREATE TABLE deliveries (id TEXT PRIMARY KEY, status TEXT NOT NULL);
INSERT INTO deliveries (id, status) VALUES ('delivery-fixture', 'ready');
PRAGMA foreign_keys = ON;
`;
try {
  writeFileSync(backup, fixture, { mode: 0o600 });
  const beforeHash = createHash("sha256").update(readFileSync(backup)).digest("hex");
  const report = rehearsePremiumMigrationsAgainstBackup(backup, migrations);
  const afterHash = createHash("sha256").update(readFileSync(backup)).digest("hex");

  assert.equal(report.mode, "offline-backup-migration-rehearsal");
  assert.equal(report.productionAccess, false);
  assert.equal(report.backup.latestMigration, "0040_spotlight_cleanup_retries.sql");
  assert.equal(report.migrationsRehearsed.length, 13);
  assert.equal(report.baselineTableCountsPreserved, true);
  assert.equal(report.baselineTableRowsPreserved, true);
  assert.equal(report.baselineTableRowSnapshots.deliveries.rows, 1);
  assert.match(report.baselineTableRowSnapshots.deliveries.sha256, /^[a-f0-9]{64}$/);
  assert.equal(report.baselineTableCounts.learning_certificates, 1);
  assert.equal(report.baselineTableCounts.deliveries, 1);
  assert.deepEqual(report.existingCertificates, { before: 1, after: 1, allRemainFree: true });
  assert.equal(Object.values(report.newPremiumTableCounts).every((count) => count === 0), true);
  assert.equal(report.integrity, "ok");
  assert.equal(report.foreignKeyViolations, 0);
  assert.equal(report.originalBackupModified, false);
  assert.equal(beforeHash, afterHash, "the original backup file is never modified");

  writeFileSync(wrongBaseline, fixture.replace("0040_spotlight_cleanup_retries.sql", "0039_spotlight_retention_queue_index.sql"), { mode: 0o600 });
  assert.throws(() => rehearsePremiumMigrationsAgainstBackup(wrongBaseline, migrations), /expected 0040 pre-Premium baseline/);

  // Prove the rehearsal detects a silent value mutation even when row counts stay unchanged.
  mkdirSync(corruptMigrations);
  for (const name of readdirSync(migrations)) {
    if (name.endsWith(".sql") && /^00(?:4[1-9]|5[0-3])_/.test(name)) {
      copyFileSync(join(migrations, name), join(corruptMigrations, name));
    }
  }
  const firstMigration = join(corruptMigrations, "0041_learning_lesson_engagement.sql");
  writeFileSync(firstMigration, readFileSync(firstMigration, "utf8") +
    `
UPDATE deliveries SET status = 'corrupted' WHERE id = 'delivery-fixture';
`);
  assert.throws(
    () => rehearsePremiumMigrationsAgainstBackup(backup, corruptMigrations),
    /changed pre-existing table row data/,
    "the rehearsal must detect changed baseline values even when table counts are unchanged"
  );

  console.log("all Premium D1 backup rehearsal tests passed");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
