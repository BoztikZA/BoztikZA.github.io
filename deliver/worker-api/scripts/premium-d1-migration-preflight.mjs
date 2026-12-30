#!/usr/bin/env node
/**
 * Offline-only Premium D1 migration preflight.
 *
 * This script reads repository migration files and an optional SQL export.
 * It never creates a Wrangler client, opens a network connection, or writes to D1.
 *
 * Usage:
 *   node scripts/premium-d1-migration-preflight.mjs
 *   node scripts/premium-d1-migration-preflight.mjs --verify-backup ./private-backups/boztik-deliver-pre-premium.sql
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const MIGRATIONS_DIR = resolve(HERE, "../migrations");
const EXPECTED_BASELINE = "0040_spotlight_cleanup_retries.sql";
const EXPECTED_PREMIUM = [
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
const REQUIRED_TABLE_COLUMNS = {
  learning_lesson_visits: ["learner_id", "course_slug", "lesson_id", "started_at"],
  learning_purchases: ["id", "reference", "learner_id", "course_slug", "amount_cents", "status", "activation_status", "reversed_cents", "reversed_at", "reconciliation_token", "reconciliation_until", "checkout_create_token", "checkout_create_until", "checkout_create_origin"],
  learning_premium_events: ["event_id", "event_type", "order_id", "received_at", "processed_at", "attempts", "last_error", "processing_token", "processing_until"],
  learning_entitlements: ["id", "learner_id", "course_slug", "source", "purchase_id", "status", "revoke_source", "email_hash", "granted_at", "revoked_at", "updated_at"],
  learning_premium_content: ["course_slug", "kind", "r2_key", "sha256", "size_bytes", "version", "published_at", "published_by", "storage_provider"],
  learning_premium_exam_attempts: ["id", "learner_id", "course_slug", "exam_sha256", "question_ids", "option_orders_json", "draft_version"],
  learning_premium_lesson_visits: ["learner_id", "course_slug", "course_sha256", "lesson_id", "started_at"],
  learning_premium_lesson_checks: ["learner_id", "course_slug", "course_sha256", "lesson_id", "check_id", "completed_at"],
  learning_premium_lesson_completions: ["learner_id", "course_slug", "course_sha256", "lesson_id", "completed_at"],
  learning_premium_exam_review_unlocks: ["learner_id", "course_slug", "exam_sha256", "unlocked_at"],
  learning_certificates: ["certificate_source", "course_sha256", "exam_sha256"],
};

function fail(message) {
  console.error(`PREMIUM D1 PREFLIGHT FAILED: ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function integrity(db, label) {
  const rows = db.prepare("PRAGMA integrity_check").all();
  const result = rows.length === 1 ? rows[0].integrity_check : null;
  if (result !== "ok") fail(`${label}: SQLite integrity_check did not return exactly 'ok'`);
  const fk = db.prepare("PRAGMA foreign_key_check").all();
  if (fk.length) fail(`${label}: ${fk.length} foreign-key violation(s) detected`);
  return { integrity: result, foreignKeyViolations: fk.length };
}

function inspectPremiumSchema(db) {
  const missing = [];
  for (const [table, required] of Object.entries(REQUIRED_TABLE_COLUMNS)) {
    const actual = new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map((row) => row.name));
    if (!actual.size) {
      missing.push({ table, missingTable: true, columns: required });
      continue;
    }
    const absent = required.filter((column) => !actual.has(column));
    if (absent.length) missing.push({ table, missingColumns: absent });
  }
  if (missing.length) fail(`replayed migrations did not produce the expected Premium schema: ${JSON.stringify(missing)}`);
}

function loadMigrations() {
  const names = readdirSync(MIGRATIONS_DIR).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort();
  if (!names.includes(EXPECTED_BASELINE)) fail(`expected production baseline migration ${EXPECTED_BASELINE} is missing`);
  const premium = names.filter((name) => /^00(?:4[1-9]|5[0-5])_/.test(name));
  if (JSON.stringify(premium) !== JSON.stringify(EXPECTED_PREMIUM)) {
    fail(`Premium migration sequence mismatch. Expected ${EXPECTED_PREMIUM.join(", ")}; found ${premium.join(", ")}`);
  }
  // Cloudflare D1 migration filenames are ordered lexicographically. This repository
  // intentionally contains multiple migrations with the same numeric prefix (0030 and
  // 0033), so prefix uniqueness is not a valid invariant. Require deterministic filename
  // ordering and unique complete filenames instead.
  if (new Set(names).size !== names.length) fail("duplicate migration filename detected");
  const orderedNames = [...names].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  if (JSON.stringify(names) !== JSON.stringify(orderedNames)) fail("migration filenames are not in deterministic D1 lexical order");
  return names.map((name) => {
    const path = join(MIGRATIONS_DIR, name);
    const bytes = readFileSync(path);
    return { name, path, sql: bytes.toString("utf8"), sha256: sha256(bytes), bytes: bytes.length };
  });
}

function simulateAllMigrations(migrations) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    for (const migration of migrations) {
      try {
        db.exec(migration.sql);
      } catch (error) {
        fail(`migration ${migration.name} failed in isolated in-memory replay: ${error.message}`);
      }
    }
    const check = integrity(db, "full migration replay");
    inspectPremiumSchema(db);
    return { migrationCount: migrations.length, integrity: check.integrity, foreignKeyViolations: check.foreignKeyViolations, premiumSchema: "complete" };
  } finally {
    db.close();
  }
}

function verifySqlBackup(filePath) {
  const absolute = resolve(filePath);
  const stat = statSync(absolute);
  if (!stat.isFile() || stat.size === 0) fail("backup path is not a non-empty regular file");
  // Keep the local SQL replay bounded; larger exports need a dedicated isolated D1 restore rehearsal.
  if (stat.size > 512 * 1024 * 1024) fail("SQL export exceeds 512 MiB; use a dedicated isolated D1 restore rehearsal instead of loading it into local memory");
  const bytes = readFileSync(absolute);
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(bytes.toString("utf8"));
    const check = integrity(db, "backup SQL replay");
    const ledgerExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='d1_migrations'").get();
    if (!ledgerExists) fail("backup does not contain the d1_migrations ledger");
    const latest = db.prepare("SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1").get();
    if (latest?.name !== EXPECTED_BASELINE) fail(`backup is not at the expected pre-Premium baseline; latest migration is ${latest?.name ?? "unknown"}`);
    const premiumRows = db.prepare("SELECT name FROM d1_migrations WHERE name >= '0041_learning_lesson_engagement.sql' AND name <= '0056_learning_premium_checkout_recovery.sql'").all();
    if (premiumRows.length) fail("backup already contains one or more Premium migrations; expected the pre-migration baseline");
    return { path: absolute, bytes: stat.size, sha256: sha256(bytes), integrity: check.integrity, foreignKeyViolations: check.foreignKeyViolations, latestMigration: latest.name, premiumMigrationsApplied: 0 };
  } finally {
    db.close();
  }
}

const migrations = loadMigrations();
const replay = simulateAllMigrations(migrations);
const premiumManifest = migrations.filter((migration) => EXPECTED_PREMIUM.includes(migration.name)).map(({ name, bytes, sha256: hash }) => ({ name, bytes, sha256: hash }));
const output = { mode: "offline-only", productionAccess: false, baselineExpected: EXPECTED_BASELINE, premiumMigrationCount: EXPECTED_PREMIUM.length, premiumManifest, replay };
const backupIndex = process.argv.indexOf("--verify-backup");
if (backupIndex !== -1) {
  const backupPath = process.argv[backupIndex + 1];
  if (!backupPath || backupPath.startsWith("--")) fail("--verify-backup requires a path to a SQL export");
  output.backup = verifySqlBackup(backupPath);
}
const unknown = process.argv.slice(2).filter((arg, index, args) => arg !== "--verify-backup" && (index === 0 || args[index - 1] !== "--verify-backup"));
if (unknown.length) fail(`unknown argument(s): ${unknown.join(" ")}`);
console.log(JSON.stringify(output, null, 2));
