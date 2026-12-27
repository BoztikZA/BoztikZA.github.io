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
const baselineMigrations = readdirSync(migrations)
  .filter((name) => /^\d{4}_.+\.sql$/.test(name) && name <= "0040_spotlight_cleanup_retries.sql")
  .sort();
assert.equal(baselineMigrations.at(-1), "0040_spotlight_cleanup_retries.sql");
const fixture = [
  "PRAGMA foreign_keys = OFF;",
  ...baselineMigrations.map((name) => readFileSync(join(migrations, name), "utf8")),
  "CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, applied_at TEXT DEFAULT CURRENT_TIMESTAMP);",
  ...baselineMigrations.map((name) => `INSERT INTO d1_migrations (name) VALUES ('${name}');`),
  `INSERT INTO learning_learners
    (id, public_ref, token_hash, recovery_hash, name, created_at, last_seen_at)
    VALUES ('learner-fixture', 'LN-FIXTURE01', '${"a".repeat(64)}', '${"b".repeat(64)}', 'Fixture Learner', 1700000000, 1700000000);`,
  `INSERT INTO learning_enrolments (learner_id, course_slug, enrolled_at, last_activity_at)
    VALUES ('learner-fixture', 'cybersecurity-digital-safety', 1700000000, 1700000000);`,
  `INSERT INTO learning_attempts
    (id, learner_id, course_slug, status, seed, question_order, option_orders, started_at, expires_at,
     submitted_at, written_correct, written_total, written_percent, passed)
    VALUES ('attempt-fixture', 'learner-fixture', 'cybersecurity-digital-safety', 'submitted',
      'seed-fixture', '["q1","q2"]', '{"q1":[0,1]}', 1700000000, 1700003600,
      1700001800, 2, 2, 100, 1);`,
  `INSERT INTO learning_certificates
    (id, certificate_id, learner_id, course_slug, attempt_id, learner_name, course_title,
     score_percent, pass_mark, issued_at)
    VALUES ('cert-fixture', 'BZL-FIXTURE-0001', 'learner-fixture', 'cybersecurity-digital-safety',
      'attempt-fixture', 'Fixture Learner', 'Cybersecurity', 100, 70, 1700001800);`,
  "INSERT INTO deliveries (id, created_at, expires_at) VALUES ('delivery-fixture', 1700000000, 1700003600);",
  "PRAGMA foreign_keys = ON;",
].join("\n");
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
  assert.equal(report.baselineTableCounts.learning_attempts, 1);
  assert.equal(report.baselineTableCounts.learning_enrolments, 1);
  assert.deepEqual(report.existingCertificates, { before: 1, after: 1, allRemainFree: true });
  assert.equal(Object.values(report.newPremiumTableCounts).every((count) => count === 0), true);
  assert.equal(report.integrity, "ok");
  assert.equal(report.foreignKeyViolations, 0);
  assert.equal(report.originalBackupModified, false);
  assert.equal(beforeHash, afterHash, "the original backup file is never modified");

  writeFileSync(wrongBaseline, fixture.replace(
    "'0040_spotlight_cleanup_retries.sql');",
    "'0040_wrong_baseline.sql');",
  ), { mode: 0o600 });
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
UPDATE deliveries SET created_at = created_at + 1 WHERE id = 'delivery-fixture';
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
