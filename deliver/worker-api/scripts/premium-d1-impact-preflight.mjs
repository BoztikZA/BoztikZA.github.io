#!/usr/bin/env node
/**
 * Read-only production D1 data-impact snapshot for the Premium migration window.
 *
 * This script verifies Wrangler account/database identity, reads only migration
 * metadata and aggregate row counts, and refuses if production is not at the
 * reviewed pre-Premium baseline. It never applies migrations or reads row data.
 *
 * Run from deliver/worker-api:
 *   CLOUDFLARE_ACCOUNT_ID=<32-character-account-id> npm run db:premium:impact
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const WORKER_ROOT = resolve(HERE, "..");
const ACCOUNT_ID_RE = /^[0-9a-f]{32}$/i;

export const EXPECTED = Object.freeze({
  databaseName: "boztik-deliver",
  databaseId: "280c1ef6-fdd7-4dda-90d9-55686e25ea2f",
  baseline: "0040_spotlight_cleanup_retries.sql",
  premiumMigrationPattern: /^00(?:4[1-9]|5[0-3])_/,
});

export const BASELINE_TABLES = Object.freeze([
  "learning_certificates",
  "learning_progress",
  "learning_attempts",
  "learning_enrolments",
  "spotlight_profiles",
  "spotlight_events",
  "deliveries",
]);

export const PREMIUM_TABLES = Object.freeze([
  "learning_purchases",
  "learning_entitlements",
  "learning_entitlement_events",
  "learning_premium_events",
  "learning_premium_content",
  "learning_premium_exam_attempts",
  "learning_premium_lesson_visits",
  "learning_premium_lesson_checks",
  "learning_premium_lesson_completions",
  "learning_premium_exam_review_unlocks",
  "learning_workbook_downloads",
]);

function defaultRunWrangler(args) {
  const result = spawnSync("npx", ["wrangler", ...args], {
    cwd: WORKER_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function parseJson(result, label) {
  if (result.status !== 0) throw new Error(label + "_command_failed");
  try { return JSON.parse(result.stdout); }
  catch { throw new Error(label + "_json_invalid"); }
}

function rowsFromQuery(result, label) {
  const parsed = parseJson(result, label);
  const first = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!first || first.success === false || !Array.isArray(first.results)) {
    throw new Error(label + "_result_invalid");
  }
  return first.results;
}

function isReadOnlySelect(sql) {
  return /^\s*SELECT\b/i.test(sql) && !sql.includes(";") && !/\b(insert|update|delete|replace|alter|drop|create|pragma|attach|detach)\b/i.test(sql);
}

/** All SQL comes from this module's fixed allow-list; no operator text enters a query. */
function main({ env = process.env, runWrangler = defaultRunWrangler, out = console.log, err = console.error } = {}) {
  const accountId = (env.CLOUDFLARE_ACCOUNT_ID ?? "").toLowerCase();
  if (!ACCOUNT_ID_RE.test(accountId)) {
    err("REFUSED: set CLOUDFLARE_ACCOUNT_ID to the expected 32-character Cloudflare account ID.");
    return 1;
  }

  const whoamiResult = runWrangler(["whoami", "--json"]);
  let whoami;
  try { whoami = parseJson(whoamiResult, "whoami"); }
  catch { err("REFUSED: Wrangler authenticated identity could not be verified."); return 1; }
  const authenticatedIds = Array.isArray(whoami?.accounts)
    ? whoami.accounts.map((account) => account?.id).filter((id) => typeof id === "string")
    : [];
  if (whoami.loggedIn === false || !authenticatedIds.includes(accountId)) {
    err("REFUSED: the active Wrangler credentials do not confirm the configured Cloudflare account.");
    return 1;
  }

  const infoResult = runWrangler(["d1", "info", EXPECTED.databaseName, "--json", "--config", "wrangler.toml"]);
  let info;
  try { info = parseJson(infoResult, "d1_info"); }
  catch { err("REFUSED: production D1 identity could not be read."); return 1; }
  if (info?.uuid !== EXPECTED.databaseId) {
    err("REFUSED: Wrangler resolved a different D1 database. No SQL was executed.");
    return 1;
  }

  const query = (sql, label) => {
    if (!isReadOnlySelect(sql)) throw new Error("internal_non_read_only_query");
    const result = runWrangler([
      "d1", "execute", EXPECTED.databaseName, "--remote", "--json",
      "--command", sql, "--config", "wrangler.toml",
    ]);
    return rowsFromQuery(result, label);
  };

  try {
    const migrationRows = query(
      "SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 20",
      "migration_ledger",
    );
    const latestMigration = migrationRows[0]?.name ?? null;
    const appliedPremiumMigrations = migrationRows
      .map((row) => row.name)
      .filter((name) => typeof name === "string" && EXPECTED.premiumMigrationPattern.test(name));

    const tableNames = [...BASELINE_TABLES, ...PREMIUM_TABLES];
    const literals = tableNames.map((name) => "'" + name + "'").join(", ");
    const tableRows = query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (" + literals + ")",
      "table_inventory",
    );
    const existingTables = new Set(tableRows.map((row) => row.name));
    const premiumTablesPresent = PREMIUM_TABLES.filter((name) => existingTables.has(name));

    if (latestMigration !== EXPECTED.baseline) {
      err("REFUSED: the live migration ledger is not at the expected pre-Premium baseline.");
      return 1;
    }
    if (appliedPremiumMigrations.length || premiumTablesPresent.length) {
      err("REFUSED: Premium migration records or tables already exist; this pre-migration snapshot is not applicable.");
      return 1;
    }
    if (!existingTables.has("learning_certificates")) {
      err("REFUSED: expected existing Learning certificate table was not found.");
      return 1;
    }

    const counts = {};
    for (const table of BASELINE_TABLES) {
      if (!existingTables.has(table)) {
        counts[table] = { present: false, rowCount: null };
        continue;
      }
      const countRows = query(
        "SELECT COUNT(*) AS row_count FROM \"" + table + "\"",
        "count_" + table,
      );
      const rowCount = countRows[0]?.row_count;
      if (!Number.isSafeInteger(rowCount) || rowCount < 0) throw new Error("count_result_invalid_" + table);
      counts[table] = { present: true, rowCount };
    }

    out(JSON.stringify({
      mode: "read-only-production-snapshot",
      writes: 0,
      database: { name: EXPECTED.databaseName, id: EXPECTED.databaseId },
      accountId,
      latestMigration,
      appliedPremiumMigrations: appliedPremiumMigrations.length,
      premiumTablesPresent,
      baselineCounts: counts,
      note: "Aggregate counts only; no learner, payment, certificate or Spotlight row data is returned.",
    }, null, 2));
    return 0;
  } catch {
    err("REFUSED: a read-only production query failed or returned an unexpected result. No writes were attempted.");
    return 1;
  }
}

export { isReadOnlySelect, main };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
