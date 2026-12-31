#!/usr/bin/env node
/**
 * Read-only post-restore verification for the isolated Premium D1 rehearsal.
 * Checks exact target identity, migration ledger, required tables/columns and
 * critical integrity indexes. Never writes D1 or reads learner/payment rows,
 * Worker secret values, or deploys a Worker.
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { inspectIsolatedConfig } from "./premium-d1-isolated-restore-preflight.mjs";
import {
  EXPECTED_DATABASE, REQUIRED_COLUMNS, REQUIRED_INDEXES, REQUIRED_MIGRATIONS, REQUIRED_TABLES,
} from "./premium-production-preflight.mjs";

const PRODUCTION = Object.freeze({
  worker: "boztik-deliver-api", databaseName: "boztik-deliver",
  databaseId: EXPECTED_DATABASE.id, bucket: "boztik-deliveries",
  route: "deliver-api.boztik.com",
});
const ENV_MARKER = /(?:^|[-_])(?:staging|stage|test|sandbox|rehearsal|recovery|preview|nonprod|non-production)(?:$|[-_])/i;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ACCOUNT = /^[a-f0-9]{32}$/i;

export function rowsFromD1(value) {
  const blocks = Array.isArray(value) ? value : [value];
  const rows = [];
  for (const block of blocks) {
    if (Array.isArray(block?.results)) rows.push(...block.results);
    else if (Array.isArray(block?.result?.results)) rows.push(...block.result.results);
  }
  if (!rows.length) throw new Error("D1 query returned no parseable rows");
  return rows;
}

export function evaluateRestoreVerification({
  worker, databaseName, databaseId, accountId, whoami, databaseInfo,
  migrationRows, tableRows, columnRows, indexRows,
}) {
  const failures = [];
  if (!worker || worker === PRODUCTION.worker || !ENV_MARKER.test(worker)) failures.push("Worker is not explicitly non-production");
  if (!databaseName || databaseName === PRODUCTION.databaseName || !ENV_MARKER.test(databaseName)) failures.push("D1 name is not explicitly non-production");
  if (!UUID.test(databaseId || "") || databaseId.toLowerCase() === PRODUCTION.databaseId) failures.push("D1 UUID is invalid or is the production database");
  if (!ACCOUNT.test(accountId || "")) failures.push("Cloudflare account ID is invalid");
  const accounts = Array.isArray(whoami?.accounts) ? whoami.accounts.map((item) => item?.id) : [];
  if (whoami?.loggedIn === false || !accounts.includes(accountId)) failures.push("Wrangler identity does not confirm the selected Cloudflare account");
  if (databaseInfo?.uuid?.toLowerCase() !== databaseId?.toLowerCase()) failures.push("Remote D1 UUID does not match the isolated target");

  const applied = new Set(migrationRows.map((row) => row?.name).filter((name) => typeof name === "string"));
  const missingMigrations = REQUIRED_MIGRATIONS.filter((name) => !applied.has(name));
  if (missingMigrations.length) failures.push(`Required migrations missing: ${missingMigrations.join(", ")}`);

  const tables = new Set(tableRows.map((row) => row?.name).filter((name) => typeof name === "string"));
  const missingTables = REQUIRED_TABLES.filter((name) => !tables.has(name));
  if (missingTables.length) failures.push(`Required tables missing: ${missingTables.join(", ")}`);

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
  if (missingColumns.length) failures.push(`Required columns missing: ${missingColumns.join(", ")}`);

  const indexesByName = new Map(indexRows.filter((row) => typeof row?.name === "string").map((row) => [row.name, row]));
  const invalidIndexes = [];
  for (const required of REQUIRED_INDEXES) {
    const actual = indexesByName.get(required.name);
    if (!actual || actual.tbl_name !== required.table || typeof actual.sql !== "string" || !required.pattern.test(actual.sql)) invalidIndexes.push(required.name);
  }
  if (invalidIndexes.length) failures.push(`Required integrity indexes missing or altered: ${invalidIndexes.join(", ")}`);

  return {
    ok: failures.length === 0,
    failures,
    checked: {
      requiredMigrations: REQUIRED_MIGRATIONS.length,
      requiredTables: REQUIRED_TABLES.length,
      requiredColumns: Object.values(REQUIRED_COLUMNS).reduce((sum, columns) => sum + columns.length, 0),
      criticalIndexes: REQUIRED_INDEXES.length,
    },
  };
}

function runWrangler(args, cwd, spawn = spawnSync, accountId) {
  const result = spawn("npx", ["wrangler", ...args], {
    cwd, encoding: "utf8", shell: process.platform === "win32",
    env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId }, maxBuffer: 8 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`Wrangler read-only verification command failed: wrangler ${args.slice(0, 3).join(" ")}`);
  return result.stdout || "";
}
function parseJson(output, label) {
  try { return JSON.parse(output); }
  catch { throw new Error(`${label} did not return valid JSON`); }
}

export function main({
  argv = process.argv.slice(2), cwd = process.cwd(), spawn = spawnSync,
  out = console.log, err = console.error, run = runWrangler,
} = {}) {
  const values = {};
  const allowed = new Set(["--config", "--worker", "--database-name", "--database-id", "--confirm-account-id"]);
  if (argv.length !== allowed.size * 2) {
    err("REFUSED: supply --config, --worker, --database-name, --database-id and --confirm-account-id exactly once.");
    return 2;
  }
  for (let i = 0; i < argv.length; i += 2) {
    if (!allowed.has(argv[i]) || values[argv[i]] || !argv[i + 1] || argv[i + 1].startsWith("--")) {
      err("REFUSED: invalid or duplicate arguments; no remote query was run.");
      return 2;
    }
    values[argv[i]] = argv[i + 1];
  }
  let config;
  try { config = inspectIsolatedConfig(readFileSync(values["--config"], "utf8")); }
  catch {
    err("REFUSED: isolated Wrangler config could not be read or parsed; no remote query was run.");
    return 1;
  }
  const worker = values["--worker"];
  const databaseName = values["--database-name"];
  const databaseId = values["--database-id"];
  const accountId = values["--confirm-account-id"];
  const errors = [];
  if (config.worker !== worker) errors.push("Worker argument does not match Wrangler config");
  if (!ENV_MARKER.test(worker || "") || worker === PRODUCTION.worker) errors.push("Worker must be explicitly non-production");
  if (config.accountId && config.accountId.toLowerCase() !== accountId?.toLowerCase()) errors.push("Wrangler config account ID does not match confirmation");
  if (config.d1.length !== 1 || config.d1[0]?.database_name !== databaseName || config.d1[0]?.database_id?.toLowerCase() !== databaseId?.toLowerCase()) errors.push("exactly one D1 binding must match the supplied isolated database name and UUID");
  if (databaseName === PRODUCTION.databaseName || databaseId?.toLowerCase() === PRODUCTION.databaseId || !ENV_MARKER.test(databaseName || "") || !UUID.test(databaseId || "")) errors.push("production or unmarked D1 target is forbidden");
  if (config.r2.some((bucket) => bucket.bucket_name === PRODUCTION.bucket || !ENV_MARKER.test(bucket.bucket_name || ""))) errors.push("all configured R2 buckets must be non-production");
  if (config.routesText.includes(PRODUCTION.route) || /^\s*routes\s*=/im.test(config.routesText)) errors.push("production hostname/custom routes are forbidden");
  if (!ACCOUNT.test(accountId || "")) errors.push("confirmed Cloudflare account ID is invalid");
  if (errors.length) {
    err("REFUSED: isolated restore verification target validation failed:");
    for (const item of errors) err(" - " + item);
    return 1;
  }

  try {
    const whoami = parseJson(run(["whoami", "--json"], cwd, spawn, accountId), "Wrangler identity");
    const databaseInfo = parseJson(run(["d1", "info", databaseName, "--json", "--config", resolve(values["--config"])], cwd, spawn, accountId), "D1 identity");
    const query = (sql, label) => rowsFromD1(parseJson(run([
      "d1", "execute", databaseName, "--remote", "--json", "--command", sql,
      "--config", resolve(values["--config"]),
    ], cwd, spawn, accountId), label));
    const migrationRows = query("SELECT name FROM d1_migrations ORDER BY id ASC", "D1 migration ledger");
    const tableRows = query("SELECT name FROM sqlite_master WHERE type = 'table'", "D1 table list");
    const columnRows = [];
    for (const table of Object.keys(REQUIRED_COLUMNS)) {
      columnRows.push(...query(`PRAGMA table_info(${table})`, `D1 columns for ${table}`).map((row) => ({ ...row, table_name: table })));
    }
    const indexNames = REQUIRED_INDEXES.map((item) => `'${item.name}'`).join(", ");
    const indexRows = query(`SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND name IN (${indexNames})`, "D1 critical indexes");
    const result = evaluateRestoreVerification({
      worker, databaseName, databaseId, accountId, whoami, databaseInfo,
      migrationRows, tableRows, columnRows, indexRows,
    });
    out(JSON.stringify({
      status: result.ok ? "ISOLATED_D1_RESTORE_VERIFIED" : "ISOLATED_D1_RESTORE_VERIFICATION_FAILED",
      worker, databaseName, databaseId, accountIdConfirmed: true,
      databaseIdentityConfirmed: databaseInfo.uuid?.toLowerCase() === databaseId.toLowerCase(),
      checks: result.checked, failures: result.failures,
      writesPerformed: false, deploymentPerformed: false,
      learnerOrPaymentRowsRead: false, secretValuesRead: false,
    }, null, 2));
    return result.ok ? 0 : 1;
  } catch (error) {
    err(`REFUSED: isolated D1 verification could not complete: ${error instanceof Error ? error.message : "unknown error"}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
