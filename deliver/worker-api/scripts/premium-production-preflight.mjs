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
]);
export const REQUIRED_TABLES = Object.freeze([
  "learning_purchases",
  "learning_entitlements",
  "learning_premium_content",
  "learning_premium_exam_attempts",
  "learning_certificates",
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
export function evaluateProductionPreflight({ accountId, whoami, databaseInfo, migrationRows, tableRows, secretList }) {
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
    const secretList = parseJson(runWrangler(["secret", "list", "--format", "json", "--config", "wrangler.toml"], cwd, spawn), "Worker secret list");
    const result = evaluateProductionPreflight({ accountId, whoami, databaseInfo, migrationRows, tableRows, secretList });
    if (!result.ok) {
      err("REFUSED: production Worker deployment preflight failed:");
      for (const failure of result.failures) err(` - ${failure}`);
      return 1;
    }
    out("Production Worker preflight passed: authenticated account, D1 identity, all Premium migrations/schema tables, and required Worker secret names are present. Secret values were not read.");
    return 0;
  } catch (error) {
    err(`REFUSED: production Worker preflight could not verify live state: ${error instanceof Error ? error.message : "unknown error"}`);
    return 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
