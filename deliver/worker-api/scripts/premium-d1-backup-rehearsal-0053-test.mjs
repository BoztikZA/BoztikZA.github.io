#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rehearsePremiumMigrationsFrom0053 } from "./premium-d1-backup-rehearsal-0053.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const MIGRATIONS = resolve(HERE, "../migrations");
const BASELINE = "0053_learning_premium_storage_provider.sql";
const names = readdirSync(MIGRATIONS).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort();
const baselineNames = names.filter((name) => name <= BASELINE);
const postBaselineNames = names.filter((name) => name > BASELINE);
const pendingNames = [
  "0054_learning_premium_webhook_claims.sql",
  "0055_learning_premium_purchase_claims.sql",
  "0056_learning_premium_checkout_recovery.sql",
];
const independentNames = [
  "0057_spotlight_membership.sql",
  "0058_spotlight_backend_completion.sql",
];

assert.deepEqual(
  postBaselineNames,
  [...pendingNames, ...independentNames],
  "Premium migrations 0054–0056 must remain separate from Spotlight migrations 0057–0058"
);

const appliedNames = [...baselineNames];
// Production's migration ledger records application order, which can differ from
// filename sort order when a migration with an existing numeric prefix is added later.
const feedbackIndex = appliedNames.indexOf("0033_learning_feedback.sql");
const retirementIndex = appliedNames.indexOf("0033_retire_store_promotions.sql");
assert.ok(feedbackIndex >= 0 && retirementIndex >= 0);
[appliedNames[feedbackIndex], appliedNames[retirementIndex]] =
  [appliedNames[retirementIndex], appliedNames[feedbackIndex]];
assert.equal(baselineNames.at(-1), BASELINE);


function sqlQuote(value) { return "'" + String(value).replace(/'/g, "''") + "'"; }
const fixtureParts = ["PRAGMA foreign_keys=OFF;"];
for (const name of baselineNames) fixtureParts.push(readFileSync(join(MIGRATIONS, name), "utf8"));
fixtureParts.push(
  "CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);",
  ...appliedNames.map((name) => "INSERT INTO d1_migrations (name) VALUES (" + sqlQuote(name) + ");"),
  "INSERT INTO learning_learners (id, public_ref, token_hash, recovery_hash, name, created_at, last_seen_at) VALUES ('learner-fixture', 'BZL-FIXTURE-0001', 'token-hash', 'recovery-hash', 'Fixture Learner', 1700000000, 1700000000);",
  "INSERT INTO learning_purchases (id, reference, learner_id, course_slug, amount_cents, currency, paypal_env, status, activation_status, refunded_cents, reversed_cents, created_at, updated_at) VALUES ('purchase-fixture', 'BZP-FIXTURE-0001', 'learner-fixture', 'advanced-cybersecurity-ethical-hacking', 500, 'USD', 'sandbox', 'pending', 'none', 0, 0, 1700000000, 1700000000);",
  "INSERT INTO learning_entitlements (id, learner_id, course_slug, source, status, granted_at, updated_at) VALUES ('entitlement-fixture', 'learner-fixture', 'advanced-cybersecurity-ethical-hacking', 'manual', 'active', 1700000000, 1700000000);",
  "INSERT INTO learning_premium_events (event_id, event_type, order_id, received_at, processed_at, attempts, last_error) VALUES ('event-fixture', 'CHECKOUT.ORDER.APPROVED', 'ORDER-FIXTURE', 1700000000, NULL, 1, NULL);",
  "PRAGMA foreign_keys=ON;"
);
const fixture = fixtureParts.join("\n");
const temp = mkdtempSync(join(tmpdir(), "premium-d1-0053-rehearsal-"));
const backupPath = join(temp, "production-0053.sql");
writeFileSync(backupPath, fixture);
const originalHash = createHash("sha256").update(readFileSync(backupPath)).digest("hex");

try {
  const report = rehearsePremiumMigrationsFrom0053(backupPath);
  assert.equal(report.mode, "offline-incremental-backup-rehearsal-0053-to-0056");
  assert.equal(report.productionAccess, false);
  assert.equal(report.backup.latestMigration, BASELINE);
  assert.equal(report.migrationsRehearsed.length, 3);
  assert.deepEqual(report.migrationsRehearsed.map((item) => item.name), pendingNames);
  assert.deepEqual(
    report.expectedMigrationLedger,
    [...appliedNames, ...pendingNames],
    "expected ledger must preserve original backup application order before appending pending migrations"
  );
  assert.equal(report.baselineTableRowsPreserved, true);
  assert.equal(report.baselineViewsPreserved, true);
  assert.equal(report.baselineTriggersPreserved, true);
  assert.equal(report.baselineIndexesPreserved, true);
  assert.equal(report.integrity, "ok");
  assert.equal(report.foreignKeyViolations, 0);
  assert.equal(report.originalBackupModified, false);
  assert.equal(report.baselineTableCounts.learning_purchases, 1);
  assert.equal(report.baselineTableCounts.learning_premium_events, 1);
  assert.equal(report.tableCounts.learning_purchases, 1);
  assert.equal(report.tableCounts.learning_premium_events, 1);
  assert.equal(report.tableCounts.learning_entitlements, 1);
  assert.equal(report.tableCounts.d1_migrations, baselineNames.length + 3);
  assert.ok(report.schema.tables >= 14);
  assert.ok(report.schema.columns > 0);
  assert.ok(report.schema.indexes > 0);
  assert.ok(report.schemaObjects.length >= report.schema.tables + report.schema.indexes);
  assert.ok(report.schemaObjects.every((item) => ["table", "index", "view", "trigger"].includes(item.type) && item.name && item.tbl_name));
  assert.ok(report.schemaObjects.some((item) => item.type === "index" && item.name === "uq_learning_purchases_one_open_per_learner_course"));
  assert.equal(createHash("sha256").update(readFileSync(backupPath)).digest("hex"), originalHash, "source backup must remain byte-for-byte unchanged");

  const wrongLedgerPath = join(temp, "wrong-ledger.sql");
  writeFileSync(wrongLedgerPath, fixture.replace(
    "INSERT INTO d1_migrations (name) VALUES (" + sqlQuote(BASELINE) + ");",
    "INSERT INTO d1_migrations (name) VALUES ('0052_wrong_baseline.sql');"
  ));
  assert.throws(() => rehearsePremiumMigrationsFrom0053(wrongLedgerPath), /migration ledger does not exactly match/);

  const missingMigrationDir = join(temp, "missing-migration");
  mkdirSync(missingMigrationDir);
  for (const name of names) if (name !== "0055_learning_premium_purchase_claims.sql") copyFileSync(join(MIGRATIONS, name), join(missingMigrationDir, name));
  assert.throws(() => rehearsePremiumMigrationsFrom0053(backupPath, missingMigrationDir), /pending migration sequence must be exactly 0054/);

  const unexpectedMigrationDir = join(temp, "unexpected-migration");
  mkdirSync(unexpectedMigrationDir);
  for (const name of names) {
    copyFileSync(join(MIGRATIONS, name), join(unexpectedMigrationDir, name));
  }
  writeFileSync(join(unexpectedMigrationDir, "0059_unexpected_migration.sql"), "-- unexpected migration\n");
  assert.throws(
    () => rehearsePremiumMigrationsFrom0053(backupPath, unexpectedMigrationDir),
    /unexpected migration\(s\) after Premium baseline 0053/
  );
  const corruptMigrationDir = join(temp, "corrupt-migration");
  mkdirSync(corruptMigrationDir);
  for (const name of names) copyFileSync(join(MIGRATIONS, name), join(corruptMigrationDir, name));
  const claimPath = join(corruptMigrationDir, "0054_learning_premium_webhook_claims.sql");
  const claimSql = readFileSync(claimPath, "utf8") +
    "\nUPDATE learning_premium_events SET event_type='CORRUPTED' WHERE event_id='event-fixture';\n";
  writeFileSync(claimPath, claimSql);
  assert.throws(() => rehearsePremiumMigrationsFrom0053(backupPath, corruptMigrationDir), /changed pre-existing row data/);

  console.log("PASS premium-d1-backup-rehearsal-0053: exact 0053 ledger, 0054–0056 replay, row/index/schema preservation, row-count expectations, and immutable source backup");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
