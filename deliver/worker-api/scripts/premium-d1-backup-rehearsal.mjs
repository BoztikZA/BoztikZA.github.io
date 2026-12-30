#!/usr/bin/env node
/**
 * Offline rehearsal of Premium D1 migrations against a verified pre-Premium SQL export.
 * The input file is read only. All SQL replay and migration work happens in an isolated
 * in-memory SQLite database; this script never contacts Cloudflare or writes to D1.
 *
 * Usage: node scripts/premium-d1-backup-rehearsal.mjs /private/path/backup.sql
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const MIGRATIONS_DIR = resolve(HERE, "../migrations");
const BASELINE = "0040_spotlight_cleanup_retries.sql";
const MAX_BACKUP_BYTES = 512 * 1024 * 1024;
const PREMIUM_MIGRATIONS = [
  "0041_learning_lesson_engagement.sql",
  "0042_learning_premium.sql",
  "0043_learning_premium_content.sql",
  "0044_learning_premium_exam.sql",
  "0045_learning_premium_progress.sql",
  "0046_learning_premium_exam_integrity.sql",
  "0047_learning_premium_progress_versions.sql",
  "0048_learning_premium_exam_option_orders.sql",
  "0049_learning_premium_exam_review_unlocks.sql",
  "0050_learning_premium_certificates.sql",
  "0051_learning_premium_payment_reversals.sql",
  "0052_learning_premium_exam_draft_versions.sql",
  "0053_learning_premium_storage_provider.sql",
  "0054_learning_premium_webhook_claims.sql",
  "0055_learning_premium_purchase_claims.sql",
  "0056_learning_premium_checkout_recovery.sql",
];
const NEW_PREMIUM_TABLES = [
  "learning_lesson_visits",
  "learning_purchases",
  "learning_entitlements",
  "learning_entitlement_events",
  "learning_premium_events",
  "learning_premium_content",
  "learning_workbook_downloads",
  "learning_premium_exam_attempts",
  "learning_premium_lesson_visits",
  "learning_premium_lesson_checks",
  "learning_premium_lesson_completions",
  "learning_premium_exam_review_unlocks",
];

function fail(message) { throw new Error(message); }
function sha256(bytes) { return createHash("sha256").update(bytes).digest("hex"); }
function quoteIdentifier(value) { return '"' + String(value).replace(/"/g, '""') + '"'; }

function checkIntegrity(db, label) {
  const integrity = db.prepare("PRAGMA integrity_check").all();
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") fail(label + ": SQLite integrity_check failed");
  const foreignKeys = db.prepare("PRAGMA foreign_key_check").all();
  if (foreignKeys.length) fail(label + ": " + foreignKeys.length + " foreign-key violation(s)");
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map((row) => row.name);
}

function tableCounts(db, names = tableNames(db)) {
  const counts = {};
  for (const name of names) {
    counts[name] = db.prepare("SELECT COUNT(*) AS count FROM " + quoteIdentifier(name)).get().count;
  }
  return counts;
}

function snapshotViewsAndTriggers(db) {
  return db.prepare(
    "SELECT type, name, tbl_name, sql FROM sqlite_master " +
    "WHERE type IN ('view', 'trigger') AND name NOT LIKE 'sqlite_%' " +
    "ORDER BY type, name"
  ).all().map((item) => ({ ...item }));
}

function assertViewsAndTriggersPreserved(before, after) {
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    const beforeKeys = new Set(before.map((item) => item.type + ":" + item.name));
    const afterKeys = new Set(after.map((item) => item.type + ":" + item.name));
    const missing = [...beforeKeys].filter((key) => !afterKeys.has(key));
    const added = [...afterKeys].filter((key) => !beforeKeys.has(key));
    const changed = before.filter((item) => {
      const current = after.find((candidate) => candidate.type === item.type && candidate.name === item.name);
      return current && JSON.stringify(current) !== JSON.stringify(item);
    }).map((item) => item.type + ":" + item.name);
    fail("migration rehearsal changed baseline views/triggers: " +
      JSON.stringify({ missing, added, changed }));
  }
}

function normalizeSqlValue(value) {
  if (value instanceof Uint8Array) return { blobBase64: Buffer.from(value).toString("base64") };
  return value;
}

function snapshotBaselineRows(db, names, baselineSchema = null) {
  const snapshots = {};
  for (const name of names) {
    const currentColumns = db.prepare("PRAGMA table_info(" + quoteIdentifier(name) + ")").all().map((column) => column.name);
    const columns = baselineSchema?.[name]?.columns ?? currentColumns;
    if (!columns.length || columns.some((column) => !currentColumns.includes(column))) {
      fail("baseline table or one of its original columns disappeared during rehearsal: " + name);
    }
    const select = columns.map(quoteIdentifier).join(", ");
    const records = db.prepare("SELECT " + select + " FROM " + quoteIdentifier(name)).all()
      .map((record) => Object.fromEntries(columns.map((column) => [column, normalizeSqlValue(record[column])])));
    const serializedRows = records.map((record) => JSON.stringify(record)).sort();
    const serialized = JSON.stringify(serializedRows);
    snapshots[name] = {
      columns,
      rows: records.length,
      sha256: sha256(serialized),
    };
  }
  return snapshots;
}

function assertBaselineRowsPreserved(before, after) {
  const changed = [];
  for (const [name, snapshot] of Object.entries(before)) {
    const current = after[name];
    if (!current || snapshot.rows !== current.rows || snapshot.sha256 !== current.sha256 ||
        JSON.stringify(snapshot.columns) !== JSON.stringify(current.columns)) {
      changed.push({
        table: name,
        beforeRows: snapshot.rows,
        afterRows: current?.rows ?? null,
        beforeSha256: snapshot.sha256,
        afterSha256: current?.sha256 ?? null,
      });
    }
  }
  if (changed.length) fail("migration rehearsal changed pre-existing table row data: " + JSON.stringify(changed));
}

function readPremiumMigrations(migrationsDir) {
  const names = readdirSync(migrationsDir).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort();
  const actual = names.filter((name) => /^00(?:4[1-9]|5[0-5])_/.test(name));
  if (JSON.stringify(actual) !== JSON.stringify(PREMIUM_MIGRATIONS)) {
    fail("repository Premium migration sequence is not exactly 0041–0056");
  }
  return PREMIUM_MIGRATIONS.map((name) => ({
    name,
    sql: readFileSync(join(migrationsDir, name), "utf8"),
    sha256: sha256(readFileSync(join(migrationsDir, name))),
    bytes: statSync(join(migrationsDir, name)).size,
  }));
}

export function rehearsePremiumMigrationsAgainstBackup(backupPath, migrationsDir = MIGRATIONS_DIR) {
  const absolute = resolve(backupPath);
  const stat = statSync(absolute);
  if (!stat.isFile() || stat.size === 0) fail("backup path is not a non-empty regular file");
  if (stat.size > MAX_BACKUP_BYTES) fail("backup exceeds 512 MiB; use an approved isolated D1 restore rehearsal instead");
  const backupBytes = readFileSync(absolute);
  const migrations = readPremiumMigrations(migrationsDir);
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(backupBytes.toString("utf8"));
    db.exec("PRAGMA foreign_keys = ON");
    checkIntegrity(db, "backup restore");

    const ledgerExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='d1_migrations'").get();
    if (!ledgerExists) fail("backup does not contain the d1_migrations ledger");
    const latest = db.prepare("SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1").get();
    if (latest?.name !== BASELINE) fail("backup is not at the expected 0040 pre-Premium baseline");
    const appliedNames = db.prepare("SELECT name FROM d1_migrations").all().map((row) => row.name);
    if (appliedNames.some((name) => PREMIUM_MIGRATIONS.includes(name))) fail("backup already contains one or more Premium migrations");

    const baselineTables = tableNames(db);
    if (!baselineTables.includes("learning_learners")) fail("baseline backup is missing learning_learners required by migration 0041");
    if (!baselineTables.includes("learning_certificates")) fail("baseline backup is missing learning_certificates required by migration 0050");
    const before = tableCounts(db, baselineTables);
    const baselineRows = snapshotBaselineRows(db, baselineTables);
    const baselineViewsAndTriggers = snapshotViewsAndTriggers(db);
    const certificateCount = before.learning_certificates;

    for (const migration of migrations) {
      try { db.exec(migration.sql); }
      catch (error) { fail("migration " + migration.name + " failed against the backup rehearsal: " + error.message); }
    }
    checkIntegrity(db, "Premium migration rehearsal");

    const after = tableCounts(db, baselineTables);
    const afterBaselineRows = snapshotBaselineRows(db, baselineTables, baselineRows);
    assertBaselineRowsPreserved(baselineRows, afterBaselineRows);
    const afterViewsAndTriggers = snapshotViewsAndTriggers(db);
    assertViewsAndTriggersPreserved(baselineViewsAndTriggers, afterViewsAndTriggers);
    const changed = [];
    for (const name of baselineTables) {
      if (before[name] !== after[name]) changed.push({ table: name, before: before[name], after: after[name] });
    }
    if (changed.length) fail("migration rehearsal changed existing baseline table row counts: " + JSON.stringify(changed));

    const certificateExceptions = db.prepare(
      "SELECT COUNT(*) AS count FROM learning_certificates WHERE certificate_source <> 'free' OR certificate_source IS NULL OR course_sha256 IS NOT NULL OR exam_sha256 IS NOT NULL"
    ).get().count;
    if (certificateExceptions !== 0) fail("existing certificate rows did not remain free certificates with null Premium digests");
    if (after.learning_certificates !== certificateCount) fail("existing certificate row count changed");

    const missingTables = NEW_PREMIUM_TABLES.filter((name) => !tableNames(db).includes(name));
    if (missingTables.length) fail("rehearsal did not create expected Premium tables: " + missingTables.join(", "));
    const premiumCounts = tableCounts(db, NEW_PREMIUM_TABLES);
    const populated = Object.entries(premiumCounts).filter(([, count]) => count !== 0);
    if (populated.length) fail("new Premium tables unexpectedly contain rows after migration: " + JSON.stringify(populated));

    return {
      mode: "offline-backup-migration-rehearsal",
      productionAccess: false,
      backup: { bytes: stat.size, sha256: sha256(backupBytes), latestMigration: latest.name },
      migrationsRehearsed: migrations.map(({ name, bytes, sha256: hash }) => ({ name, bytes, sha256: hash })),
      baselineTableCounts: before,
      baselineTableCountsPreserved: true,
      baselineTableRowsPreserved: true,
      baselineViewsAndTriggersPreserved: true,
      baselineViewsAndTriggers: baselineViewsAndTriggers.length,
      baselineTableRowSnapshots: Object.fromEntries(
        Object.entries(baselineRows).map(([name, snapshot]) => [name, { rows: snapshot.rows, sha256: snapshot.sha256 }])
      ),
      existingCertificates: { before: certificateCount, after: after.learning_certificates, allRemainFree: true },
      newPremiumTableCounts: premiumCounts,
      integrity: "ok",
      foreignKeyViolations: 0,
      originalBackupModified: false,
    };
  } finally {
    db.close();
  }
}

function main(argv) {
  if (argv.length !== 1 || argv[0].startsWith("--")) {
    console.error("Usage: node scripts/premium-d1-backup-rehearsal.mjs <verified-pre-premium-backup.sql>");
    return 2;
  }
  try {
    console.log(JSON.stringify(rehearsePremiumMigrationsAgainstBackup(argv[0]), null, 2));
    return 0;
  } catch (error) {
    console.error("PREMIUM D1 BACKUP REHEARSAL FAILED: " + error.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
