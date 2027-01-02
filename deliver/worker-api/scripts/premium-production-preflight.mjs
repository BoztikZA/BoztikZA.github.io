#!/usr/bin/env node
/**
 * Read-only production preflight for the manually gated Worker deployment.
 * Confirms Wrangler identity, D1 target/migrations/schema and required Worker
 * secret names. It never reads secret values or changes Cloudflare resources.
 */
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

export const EXPECTED_DATABASE = Object.freeze({
  name: "boztik-deliver",
  id: "280c1ef6-fdd7-4dda-90d9-55686e25ea2f",
});
export const REQUIRED_MIGRATIONS = Object.freeze([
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
]);
export const REQUIRED_COLUMNS = Object.freeze({
  // Keep this contract aligned with database-readiness.ts. The deployment preflight
  // runs before the new Worker is deployed, so it must cover every table used by
  // Premium runtime paths, not just the five headline payment/content tables.
  learning_lesson_visits: Object.freeze([
    "learner_id", "course_slug", "lesson_id", "started_at",
  ]),
  learning_purchases: Object.freeze([
    "id", "reference", "learner_id", "course_slug", "amount_cents", "currency",
    "paypal_order_id", "paypal_capture_id", "paypal_env", "status", "activation_status",
    "note", "activation_error", "paypal_fee_cents", "refunded_cents", "reversed_cents",
    "reversed_at", "created_at", "updated_at", "completed_at", "activated_at",
    "refunded_at", "last_checked_at", "reconciliation_token", "reconciliation_until", "checkout_create_token", "checkout_create_until", "checkout_create_origin",
  ]),
  learning_entitlements: Object.freeze([
    "id", "learner_id", "course_slug", "source", "purchase_id", "status", "revoke_source",
    "email_hash", "granted_at", "revoked_at", "updated_at",
  ]),
  learning_entitlement_events: Object.freeze([
    "id", "at", "learner_id", "course_slug", "purchase_id", "actor", "action", "reason",
  ]),
  learning_premium_events: Object.freeze([
    "event_id", "event_type", "order_id", "received_at", "processed_at", "attempts", "last_error",
    "processing_token", "processing_until",
  ]),
  learning_premium_content: Object.freeze([
    "course_slug", "kind", "r2_key", "sha256", "size_bytes", "version", "published_at",
    "published_by", "storage_provider",
  ]),
  learning_workbook_downloads: Object.freeze([
    "id", "at", "learner_id", "course_slug", "bytes", "sha256",
  ]),
  learning_premium_exam_attempts: Object.freeze([
    "id", "learner_id", "course_slug", "exam_sha256", "pass_mark", "question_ids",
    "started_at", "expires_at", "answers_json", "answers_saved_at", "draft_version",
    "submitted_at", "score_percent", "passed", "option_orders_json",
  ]),
  learning_premium_lesson_visits: Object.freeze([
    "learner_id", "course_slug", "course_sha256", "lesson_id", "started_at",
  ]),
  learning_premium_lesson_checks: Object.freeze([
    "learner_id", "course_slug", "course_sha256", "lesson_id", "check_id", "completed_at",
  ]),
  learning_premium_lesson_completions: Object.freeze([
    "learner_id", "course_slug", "course_sha256", "lesson_id", "completed_at",
  ]),
  learning_premium_exam_review_unlocks: Object.freeze([
    "learner_id", "course_slug", "exam_sha256", "unlocked_at",
  ]),
  learning_certificates: Object.freeze([
    "id", "certificate_id", "learner_id", "course_slug", "attempt_id", "certificate_source",
    "course_sha256", "exam_sha256",
  ]),
});
export const REQUIRED_TABLES = Object.freeze(Object.keys(REQUIRED_COLUMNS));
export const REQUIRED_INDEXES = Object.freeze([
  {
    name: "uq_learning_premium_one_open_attempt",
    table: "learning_premium_exam_attempts",
    // This partial unique index is the database-level guard against concurrent open attempts.
    // sqlite_master.sql keeps the migration's original line breaks and indentation, so every
    // token gap must tolerate arbitrary whitespace. Tokens, column order and predicate stay exact.
    pattern: /create\s+unique\s+index(?:\s+if\s+not\s+exists)?\s+uq_learning_premium_one_open_attempt\s+on\s+learning_premium_exam_attempts\s*\(\s*learner_id\s*,\s*course_slug\s*\)\s*where\s+submitted_at\s+is\s+null/i,
  },
  {
    name: "uq_learning_purchases_one_open_per_learner_course",
    table: "learning_purchases",
    // One pending/approved PayPal order per learner and course; completed history remains unrestricted.
    pattern: /create\s+unique\s+index(?:\s+if\s+not\s+exists)?\s+uq_learning_purchases_one_open_per_learner_course\s+on\s+learning_purchases\s*\(\s*learner_id\s*,\s*course_slug\s*\)\s*where\s+learner_id\s+is\s+not\s+null\s+and\s+status\s+in\s*\(\s*'pending'\s*,\s*'approved'\s*\)/i,
  },
  {
    name: "idx_learning_premium_events_claim",
    table: "learning_premium_events",
    // Efficient claim lookup for unprocessed events whose lease is absent or expired.
    pattern: /create\s+index(?:\s+if\s+not\s+exists)?\s+idx_learning_premium_events_claim\s+on\s+learning_premium_events\s*\(\s*processing_until\s*,\s*received_at\s*\)\s*where\s+processed_at\s+is\s+null/i,
  },
]);
export const REQUIRED_SECRETS = Object.freeze([
  "ADMIN_USERNAME",
  "ADMIN_PASSWORD_HASH",
  "AUTH_TOKEN_SALT",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
]);

function parseJson(output, label) {
  try { return JSON.parse(output); }
  catch { throw new Error(`${label} did not return valid JSON`); }
}
function rowsFromD1(value) {
  const blocks = Array.isArray(value) ? value : [value];
  const rows = [];
  for (const block of blocks) {
    if (Array.isArray(block?.results)) rows.push(...block.results);
    else if (Array.isArray(block?.result?.results)) rows.push(...block.result.results);
  }
  if (!rows.length) throw new Error("D1 query returned no parseable rows");
  return rows;
}
function namesFromSecretList(value) {
  if (!Array.isArray(value)) throw new Error("Wrangler secret list did not return a JSON array");
  return value.map((item) => item?.name).filter((name) => typeof name === "string");
}
export function evaluateProductionPreflight({ accountId, whoami, databaseInfo, migrationRows, tableRows, columnRows, indexRows, secretList }) {
  const failures = [];
  if (!/^[0-9a-f]{32}$/.test(accountId || "")) failures.push("CLOUDFLARE_ACCOUNT_ID is missing or invalid");
  const accounts = Array.isArray(whoami?.accounts) ? whoami.accounts.map((item) => item?.id) : [];
  if (whoami?.loggedIn === false || !accounts.includes(accountId)) failures.push("Wrangler identity does not confirm the configured Cloudflare account");
  if (databaseInfo?.uuid !== EXPECTED_DATABASE.id) failures.push("Live D1 database ID does not match the expected production database");
  const applied = new Set(migrationRows.map((row) => row?.name).filter((name) => typeof name === "string"));
  const missingMigrations = REQUIRED_MIGRATIONS.filter((name) => !applied.has(name));
  if (missingMigrations.length) failures.push(`Premium D1 migrations are missing: ${missingMigrations.join(", ")}`);
  const tables = new Set(tableRows.map((row) => row?.name).filter((name) => typeof name === "string"));
  const missingTables = REQUIRED_TABLES.filter((name) => !tables.has(name));
  if (missingTables.length) failures.push(`Premium D1 tables are missing: ${missingTables.join(", ")}`);
  const columnsByTable = new Map();
  for (const row of columnRows) {
    if (typeof row?.table_name !== "string" || typeof row?.name !== "string") continue;
    if (!columnsByTable.has(row.table_name)) columnsByTable.set(row.table_name, new Set());
    columnsByTable.get(row.table_name).add(row.name);
  }
  const missingColumns = [];
  for (const [table, required] of Object.entries(REQUIRED_COLUMNS)) {
    const actual = columnsByTable.get(table) ?? new Set();
    for (const column of required) if (!actual.has(column)) missingColumns.push(`${table}.${column}`);
  }
  if (missingColumns.length) failures.push(`Premium D1 columns are missing: ${missingColumns.join(", ")}`);
  const indexesByName = new Map(indexRows.filter((row) => typeof row?.name === "string").map((row) => [row.name, row]));
  for (const required of REQUIRED_INDEXES) {
    const actual = indexesByName.get(required.name);
    if (!actual) {
      failures.push(`Required Premium D1 index is missing: ${required.name}`);
    } else if (actual.tbl_name !== required.table || typeof actual.sql !== "string" || !required.pattern.test(actual.sql)) {
      failures.push(`Required Premium D1 index has an unexpected definition: ${required.name}`);
    }
  }
  const secrets = new Set(namesFromSecretList(secretList));
  const missingSecrets = REQUIRED_SECRETS.filter((name) => !secrets.has(name));
  if (missingSecrets.length) failures.push(`Required Worker secret names are missing: ${missingSecrets.join(", ")}`);
  return { ok: failures.length === 0, failures };
}
function runWrangler(args, cwd, spawn = spawnSync) {
  const result = spawn("npx", ["wrangler", ...args], {
    cwd, encoding: "utf8", shell: process.platform === "win32",
    env: process.env, maxBuffer: 8 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`Wrangler read-only preflight command failed: wrangler ${args.slice(0, 3).join(" ")}`);
  return result.stdout || "";
}
export function main({ env = process.env, cwd = process.cwd(), spawn = spawnSync, out = console.log, err = console.error } = {}) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID || "";
  if (!/^[0-9a-f]{32}$/.test(accountId)) {
    err("REFUSED: CLOUDFLARE_ACCOUNT_ID is missing or invalid. No production deployment should proceed.");
    return 1;
  }
  try {
    const whoami = parseJson(runWrangler(["whoami", "--json"], cwd, spawn), "Wrangler identity");
    const databaseInfo = parseJson(runWrangler(["d1", "info", EXPECTED_DATABASE.name, "--json", "--config", "wrangler.toml"], cwd, spawn), "D1 identity");
    const migrationResult = parseJson(runWrangler([
      "d1", "execute", EXPECTED_DATABASE.name, "--remote", "--json", "--command",
      "SELECT name FROM d1_migrations ORDER BY id ASC", "--config", "wrangler.toml",
    ], cwd, spawn), "D1 migration query");
    const migrationRows = rowsFromD1(migrationResult);
    const tableResult = parseJson(runWrangler([
      "d1", "execute", EXPECTED_DATABASE.name, "--remote", "--json", "--command",
      "SELECT name FROM sqlite_master WHERE type = 'table'", "--config", "wrangler.toml",
    ], cwd, spawn), "D1 schema query");
    const tableRows = rowsFromD1(tableResult);
    const columnRows = [];
    for (const table of Object.keys(REQUIRED_COLUMNS)) {
      const result = parseJson(runWrangler([
        "d1", "execute", EXPECTED_DATABASE.name, "--remote", "--json", "--command",
        `PRAGMA table_info(${table})`, "--config", "wrangler.toml",
      ], cwd, spawn), `D1 columns for ${table}`);
      columnRows.push(...rowsFromD1(result).map((row) => ({ ...row, table_name: table })));
    }
    const indexResult = parseJson(runWrangler([
      "d1", "execute", EXPECTED_DATABASE.name, "--remote", "--json", "--command",
      "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND name IN ('uq_learning_premium_one_open_attempt', 'uq_learning_purchases_one_open_per_learner_course', 'idx_learning_premium_events_claim')",
      "--config", "wrangler.toml",
    ], cwd, spawn), "D1 critical index query");
    const indexRows = rowsFromD1(indexResult);
    const secretList = parseJson(runWrangler(["secret", "list", "--format", "json", "--config", "wrangler.toml"], cwd, spawn), "Worker secret list");
    const result = evaluateProductionPreflight({ accountId, whoami, databaseInfo, migrationRows, tableRows, columnRows, indexRows, secretList });
    if (!result.ok) {
      err("REFUSED: production Worker deployment preflight failed:");
      for (const failure of result.failures) err(` - ${failure}`);
      return 1;
    }
    out("Production Worker preflight passed: authenticated account, D1 identity, all Premium migrations, required tables/columns, the concurrent-attempt and one-open-checkout integrity indexes, and required Worker secret names are present. Secret values were not read.");
    return 0;
  } catch (error) {
    err(`REFUSED: production Worker preflight could not verify live state: ${error instanceof Error ? error.message : "unknown error"}`);
    return 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
