#!/usr/bin/env node
/**
 * Offline verification of a fully migrated Premium D1 SQL export (through migration 0056).
 *
 * The input backup file is strictly read-only. All replay and verification happen inside
 * an isolated in-memory SQLite database; this script never contacts Cloudflare or writes to D1.
 * Note: An in-memory SQLite replay verifies SQL syntax, schema, ledger, and integrity,
 *       NOT a live Cloudflare D1 restore.
 *
 * This is the CURRENT-baseline verifier: production D1 was verified (read-only) at
 * migration 0056, so a genuine backup must end at 0056 with the exact repository ledger.
 * The historical 0053 -> 0056 recovery path lives in premium-d1-backup-rehearsal-0053.mjs.
 *
 * Usage: node scripts/premium-d1-backup-verify-0056.mjs /private/path/backup-0056.sql
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { REQUIRED_INDEXES } from "./premium-production-preflight.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const MIGRATIONS_DIR = resolve(HERE, "../migrations");
const EXPECTED_LATEST = "0056_learning_premium_checkout_recovery.sql";
const MAX_BACKUP_BYTES = 512 * 1024 * 1024;

const REQUIRED_PREMIUM_TABLES = [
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
  "learning_learners",
  "learning_certificates",
];

const REQUIRED_COLUMNS = {
  learning_purchases: ["id", "reference", "learner_id", "course_slug", "amount_cents", "currency", "status", "activation_status", "reversed_cents", "reversed_at", "reconciliation_token", "reconciliation_until", "checkout_create_token", "checkout_create_until", "checkout_create_origin"],
  learning_entitlements: ["id", "learner_id", "course_slug", "source", "status", "revoke_source"],
  learning_premium_content: ["course_slug", "kind", "r2_key", "sha256", "size_bytes", "version", "storage_provider"],
  learning_premium_exam_attempts: ["id", "learner_id", "course_slug", "exam_sha256", "pass_mark", "started_at", "submitted_at", "score_percent", "passed", "option_orders_json"],
  learning_certificates: ["id", "certificate_id", "learner_id", "course_slug", "certificate_source", "course_sha256", "exam_sha256"],
};

// Cloudflare's internal catalogue table; excluded by exact name only (no broad `_cf_` prefix).
const CLOUDFLARE_INTERNAL_TABLES = new Set(["_cf_KV"]);

function fail(message) { throw new Error(message); }
function sha256(bytes) { return createHash("sha256").update(bytes).digest("hex"); }
function quoteIdentifier(value) { return '"' + String(value).replace(/"/g, '""') + '"'; }

export function expectedMigrationNames(migrationsDir = MIGRATIONS_DIR) {
  return readdirSync(migrationsDir)
    .filter((name) => /^\d{4}_.+\.sql$/.test(name) && name <= EXPECTED_LATEST)
    .sort();
}

export function verifyMigratedBackup0056(backupPath, migrationsDir = MIGRATIONS_DIR) {
  const absolute = resolve(backupPath);
  const stat = statSync(absolute);
  if (!stat.isFile() || stat.size === 0) fail("backup path is not a non-empty regular file");
  if (stat.size > MAX_BACKUP_BYTES) fail("backup exceeds 512 MiB; use an approved isolated D1 restore rehearsal instead");

  const backupBytes = readFileSync(absolute);
  const backupSha = sha256(backupBytes);
  const expected = expectedMigrationNames(migrationsDir);
  if (expected.at(-1) !== EXPECTED_LATEST) {
    fail("repository migrations directory does not end at " + EXPECTED_LATEST);
  }

  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(backupBytes.toString("utf8"));
    db.exec("PRAGMA foreign_keys = ON");

    const integrity = db.prepare("PRAGMA integrity_check").all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") {
      fail("SQLite integrity_check failed");
    }
    const foreignKeys = db.prepare("PRAGMA foreign_key_check").all();
    if (foreignKeys.length) {
      fail("foreign-key check failed with " + foreignKeys.length + " violation(s)");
    }

    const ledgerExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='d1_migrations'").get();
    if (!ledgerExists) fail("backup does not contain the d1_migrations ledger");

    const appliedRows = db.prepare("SELECT name FROM d1_migrations ORDER BY id ASC").all();
    const applied = appliedRows.map((row) => row.name);
    if (applied.length === 0) fail("d1_migrations ledger is empty");

    const seen = new Set();
    const duplicates = [];
    for (const name of applied) {
      if (seen.has(name)) duplicates.push(name);
      else seen.add(name);
    }
    if (duplicates.length) fail("backup contains duplicate migration(s): " + [...new Set(duplicates)].join(", "));

    const missing = expected.filter((name) => !seen.has(name));
    if (missing.length) fail("backup is missing migration(s): " + missing.join(", "));

    const unexpected = applied.filter((name) => !expected.includes(name));
    if (unexpected.length) fail("backup contains unexpected migration(s): " + unexpected.join(", "));

    // Validate ordering by 4-digit numeric prefix so migrations sharing the same prefix
    // (for example, 0033_retire_store_promotions.sql and 0033_learning_feedback.sql) may
    // appear in their legitimate historical application order.
    let prevPrefix = -1;
    for (const name of applied) {
      const match = /^(\d{4})_/.exec(name);
      if (!match) fail("backup contains malformed migration name: " + name);
      const prefix = Number(match[1]);
      if (prefix < prevPrefix) {
        fail("backup migration numeric order violation at: " + name);
      }
      prevPrefix = prefix;
    }

    if (applied.length !== expected.length || applied.at(-1) !== EXPECTED_LATEST) {
      fail("backup ledger must end at " + EXPECTED_LATEST + " with exactly " + expected.length + " entries (found " + applied.length + ", latest " + applied.at(-1) + ")");
    }

    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all().map((row) => row.name).filter((name) => !CLOUDFLARE_INTERNAL_TABLES.has(name));
    const missingTables = REQUIRED_PREMIUM_TABLES.filter((name) => !tables.includes(name));
    if (missingTables.length) fail("backup is missing required table(s): " + missingTables.join(", "));

    for (const [table, requiredCols] of Object.entries(REQUIRED_COLUMNS)) {
      const cols = db.prepare("PRAGMA table_info(" + quoteIdentifier(table) + ")").all().map((c) => c.name);
      const missingCols = requiredCols.filter((c) => !cols.includes(c));
      if (missingCols.length) {
        fail("table " + table + " is missing required column(s): " + missingCols.join(", "));
      }
    }

    const indexRows = db.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'").all();
    const indexesByName = new Map(indexRows.map((row) => [row.name, row]));
    const invalidIndexes = REQUIRED_INDEXES.filter((required) => {
      const actual = indexesByName.get(required.name);
      return !actual || actual.tbl_name !== required.table || typeof actual.sql !== "string" || !required.pattern.test(actual.sql);
    }).map((required) => required.name);
    if (invalidIndexes.length) fail("backup is missing or has altered required integrity index(es): " + invalidIndexes.join(", "));
    const indexes = indexRows.length;
    const views = db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='view'").get().count;
    const triggers = db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='trigger'").get().count;

    // Row counts only — never log names, emails, tokens, payment refs, or certificate IDs.
    const tableCounts = {};
    for (const name of tables) {
      tableCounts[name] = db.prepare("SELECT COUNT(*) AS count FROM " + quoteIdentifier(name)).get().count;
    }

    const schemaObjects = db.prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table','index','view','trigger') AND name NOT LIKE 'sqlite_%' ORDER BY type, name"
    ).all()
      .filter((row) => !(row.type === "table" && CLOUDFLARE_INTERNAL_TABLES.has(row.name)))
      .map((row) => ({ type: row.type, name: row.name, tbl_name: row.tbl_name, sql: row.sql }));

    return {
      mode: "offline-migrated-backup-verify-0056",
      productionAccess: false,
      note: "In-memory SQLite replay verifies SQL syntax, schema, ledger, and integrity; it is not a live Cloudflare D1 restore.",
      backup: {
        bytes: stat.size,
        sha256: backupSha,
        latestMigration: applied.at(-1),
        migrationCount: applied.length,
      },
      // Exact applied ledger (ordered), used by the postflight to compare a restored D1 row-for-row.
      expectedMigrationLedger: applied,
      backupMtimeMs: stat.mtimeMs,
      schemaObjects,
      schema: {
        requiredIndexesPresent: true,
        tables: tables.length,
        indexes,
        views,
        triggers,
        requiredTablesPresent: true,
        requiredColumnsPresent: true,
      },
      tableCounts,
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
    console.error("Usage: node scripts/premium-d1-backup-verify-0056.mjs <migrated-backup-0056.sql>");
    return 2;
  }
  try {
    console.log(JSON.stringify(verifyMigratedBackup0056(argv[0]), null, 2));
    return 0;
  } catch (error) {
    console.error("PREMIUM D1 0056 BACKUP VERIFICATION FAILED: " + error.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
