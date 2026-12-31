#!/usr/bin/env node
/**
 * Read-only identity and backup gate for an isolated Premium D1 restore rehearsal.
 * This script NEVER imports SQL, applies migrations, deploys a Worker, or changes D1.
 *
 * Usage:
 * node scripts/premium-d1-isolated-restore-preflight.mjs \
 *   --config <isolated-wrangler.toml> --database-name <isolated-db-name> \
 *   --database-id <isolated-db-uuid> --confirm-account-id <cloudflare-account-id> \
 *   --backup <fresh-0053-backup.sql> --confirm-backup-sha256 <sha256>
 */
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { runWranglerCli } from "./premium-wrangler-runner.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { rehearsePremiumMigrationsFrom0053 } from "./premium-d1-backup-rehearsal-0053.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const WORKER_ROOT = resolve(HERE, "..");
const REPO_ROOT = resolve(HERE, "../../..");
const PRODUCTION = Object.freeze({
  worker: "boztik-deliver-api",
  databaseName: "boztik-deliver",
  databaseId: "280c1ef6-fdd7-4dda-90d9-55686e25ea2f",
  bucket: "boztik-deliveries",
  route: "deliver-api.boztik.com",
});
const HEX32 = /^[a-f0-9]{32}$/i;
const HEX64 = /^[a-f0-9]{64}$/i;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ENV_MARKER = /(?:^|[-_])(?:staging|stage|test|sandbox|rehearsal|recovery|preview|nonprod|non-production)(?:$|[-_])/i;
const MAX_BACKUP_AGE_MS = 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

function parseArgs(argv) {
  const values = {};
  const allowed = new Set(["--config", "--database-name", "--database-id", "--confirm-account-id", "--backup", "--confirm-backup-sha256"]);
  if (argv.length !== allowed.size * 2) return null;
  for (let i = 0; i < argv.length; i += 2) {
    if (!allowed.has(argv[i]) || values[argv[i]]) return null;
    values[argv[i]] = argv[i + 1];
    if (!argv[i + 1] || argv[i + 1].startsWith("--")) return null;
  }
  if ([...allowed].some((key) => !values[key])) return null;
  return {
    configPath: values["--config"],
    databaseName: values["--database-name"],
    databaseId: values["--database-id"],
    accountId: values["--confirm-account-id"],
    backupPath: values["--backup"],
    backupSha256: values["--confirm-backup-sha256"],
  };
}

/** Parse only the identity-bearing TOML fields; fail closed on ambiguous D1 configuration. */
export function inspectIsolatedConfig(configText) {
  const lines = configText.split(/\r?\n/);
  let section = "root";
  let worker = null;
  const d1 = [];
  const r2 = [];
  let routesText = configText;
  let accountId = null;
  for (const raw of lines) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    if (line === "[[d1_databases]]") { section = "d1"; d1.push({}); continue; }
    if (line === "[[r2_buckets]]") { section = "r2"; r2.push({}); continue; }
    if (/^\[/.test(line)) { section = "other"; continue; }
    const match = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, value] = match;
    const stringValue = /^"([^"]*)"/.exec(value)?.[1] ?? null;
    if (section === "root" && key === "name") worker = stringValue;
    if (section === "root" && key === "account_id") accountId = stringValue;
    
    if (section === "d1" && ["binding", "database_name", "database_id"].includes(key)) d1.at(-1)[key] = stringValue;
    if (section === "r2" && key === "bucket_name") r2.at(-1)[key] = stringValue;
  }
  return { worker, accountId, d1, r2, routesText };
}

function defaultWrangler(args, { accountId } = {}) {
  return runWranglerCli(args, { cwd: WORKER_ROOT, accountId });
}

function parseRows(stdout) {
  let value;
  try { value = JSON.parse(stdout); } catch { return null; }
  if (Array.isArray(value)) {
    for (const item of value) if (Array.isArray(item?.results)) return item.results;
    return null;
  }
  if (Array.isArray(value?.results)) return value.results;
  if (Array.isArray(value?.result?.results)) return value.result.results;
  return null;
}

function defaultVerifyBackup(path) {
  const report = rehearsePremiumMigrationsFrom0053(path);
  const stat = statSync(path);
  return {
    ok: report?.integrity === "ok" &&
      report?.foreignKeyViolations === 0 &&
      report?.backup?.latestMigration === "0053_learning_premium_storage_provider.sql" &&
      report?.migrationsRehearsed?.length === 3 &&
      report?.migrationsRehearsed?.at(-1)?.name === "0056_learning_premium_checkout_recovery.sql" &&
      Array.isArray(report?.schemaObjects) && report.schemaObjects.length > 0,
    sha256: report?.backup?.sha256,
    mtimeMs: stat.mtimeMs,
    latestMigration: report?.backup?.latestMigration,
    migrationsRehearsed: report?.migrationsRehearsed,
    schemaObjects: report?.schemaObjects,
  };
}

/** Reject every active Wrangler route declaration, including array-of-table forms. */
export function hasCustomRoutes(configText) {
  return configText.split(/\r?\n/).some((raw) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return false;
    if (/^\[\[?[^\]]*routes[^\]]*\]\]?$/i.test(line)) return true;
    return /^routes\s*=/i.test(line);
  });
}

export function evaluateGate({ args, configText, env, now = Date.now(), verifyBackup = defaultVerifyBackup }) {
  const errors = [];
  if (!args) return { ok: false, errors: ["required arguments are missing, duplicated, or invalid"] };
  if (!UUID.test(args.databaseId)) errors.push("--database-id must be a UUID");
  if (!HEX32.test(args.accountId)) errors.push("--confirm-account-id must be a 32-character account ID");
  if (!HEX64.test(args.backupSha256)) errors.push("--confirm-backup-sha256 must be a SHA-256 digest");
  if (!/^[a-z0-9][a-z0-9_-]{2,62}$/i.test(args.databaseName)) errors.push("--database-name is invalid");

  let config;
  try { config = inspectIsolatedConfig(configText); }
  catch { return { ok: false, errors: ["isolated Wrangler config could not be parsed"] }; }

  if (!config.worker || config.worker === PRODUCTION.worker || !ENV_MARKER.test(config.worker)) {
    errors.push("Worker name must be explicitly non-production and include a staging/test/sandbox/rehearsal/recovery/preview marker");
  }
  if (!ENV_MARKER.test(args.databaseName)) {
    errors.push("D1 database name must include an explicit staging/test/sandbox/rehearsal/recovery/preview/non-production marker");
  }
  if (config.accountId && config.accountId.toLowerCase() !== args.accountId.toLowerCase()) {
    errors.push("Wrangler config account_id does not match the confirmed account");
  }
  if (config.d1.length !== 1) errors.push("isolated config must contain exactly one D1 binding");
  else {
    const target = config.d1[0];
    if (target.database_name !== args.databaseName || target.database_id?.toLowerCase() !== args.databaseId.toLowerCase()) {
      errors.push("D1 name/ID arguments do not match the isolated Wrangler config");
    }
    if (target.database_name === PRODUCTION.databaseName || target.database_id?.toLowerCase() === PRODUCTION.databaseId) {
      errors.push("production D1 is explicitly forbidden");
    }
  }
  if (args.databaseName === PRODUCTION.databaseName || args.databaseId.toLowerCase() === PRODUCTION.databaseId) {
    errors.push("production D1 is explicitly forbidden");
  }
  if (config.r2.some((bucket) => bucket.bucket_name === PRODUCTION.bucket)) {
    errors.push("isolated Worker config must not bind the production R2 bucket");
  }
  if (config.r2.some((bucket) => !bucket.bucket_name || !ENV_MARKER.test(bucket.bucket_name))) {
    errors.push("every configured R2 bucket must have an explicit non-production name");
  }
  if (config.routesText.includes(PRODUCTION.route)) errors.push("isolated Worker config must not route the production hostname");
  if (hasCustomRoutes(config.routesText)) {
    errors.push("isolated Worker config must not declare custom routes; use its workers.dev hostname only");
  }

  const configPath = resolve(args.configPath);
  if (configPath.toLowerCase() === resolve(WORKER_ROOT, "wrangler.toml").toLowerCase()) {
    errors.push("the production wrangler.toml cannot be used for an isolated rehearsal");
  }

  const backupPath = resolve(args.backupPath);
  const backupRel = relative(REPO_ROOT, backupPath);
  if (!backupRel.startsWith("..") && !isAbsolute(backupRel)) errors.push("backup must be stored outside the Git repository");
  let backup;
  if (!errors.length) {
    try { backup = verifyBackup(backupPath); }
    catch { backup = { ok: false, reason: "backup file could not be verified" }; }
    if (!backup?.ok) errors.push(backup?.reason || "fresh 0053 backup or 0054–0056 offline replay verification failed");
    else {
      if (backup.sha256?.toLowerCase() !== args.backupSha256.toLowerCase()) errors.push("confirmed backup SHA-256 does not match the verified backup");
      if (backup.latestMigration !== "0053_learning_premium_storage_provider.sql" ||
          backup.migrationsRehearsed?.length !== 3 ||
          backup.migrationsRehearsed?.at(-1)?.name !== "0056_learning_premium_checkout_recovery.sql") {
        errors.push("fresh backup must be at production baseline 0053 and offline replay must cover exactly 0054–0056");
      }
      if (!Array.isArray(backup.schemaObjects) || backup.schemaObjects.length === 0 ||
          backup.schemaObjects.some((item) => !item || !["table", "index", "view", "trigger"].includes(item.type) ||
            typeof item.name !== "string" || typeof item.tbl_name !== "string" ||
            !(typeof item.sql === "string" || item.sql === null))) {
        errors.push("offline replay must provide a complete schema-object manifest");
      }
      const age = now - backup.mtimeMs;
      if (age > MAX_BACKUP_AGE_MS) errors.push("backup is older than 24 hours");
      if (age < -CLOCK_SKEW_MS) errors.push("backup timestamp is more than five minutes in the future");
    }
  }
  return { ok: errors.length === 0, errors, config, backup: backup?.ok ? { sha256: backup.sha256, mtimeMs: backup.mtimeMs, schemaObjects: backup.schemaObjects } : null };
}

/** Read-only remote checks only. This function never invokes D1 execute/import or migrations apply. */
export function main({ argv, env = process.env, runWrangler = defaultWrangler, verifyBackup = defaultVerifyBackup, now = Date.now(), out = console.log, err = console.error, readFile = readFileSync } = {}) {
  const args = parseArgs(argv);
  if (!args) {
    err("REFUSED: supply all six named arguments exactly once; no remote operation was performed.");
    return 2;
  }
  let configText;
  try { configText = readFile(args.configPath, "utf8"); }
  catch { err("REFUSED: isolated Wrangler config could not be read; no remote operation was performed."); return 1; }
  const gate = evaluateGate({ args, configText, env, now, verifyBackup });
  if (!gate.ok) {
    err("REFUSED: isolated D1 preflight blocked; no remote operation was performed.");
    for (const message of gate.errors) err(" - " + message);
    return 1;
  }

  const whoami = runWrangler(["whoami", "--json"], { accountId: args.accountId });
  let identity;
  try { identity = JSON.parse(whoami.stdout); } catch { identity = null; }
  const accounts = Array.isArray(identity?.accounts) ? identity.accounts.map((item) => item?.id).filter(Boolean) : [];
  if (whoami.status !== 0 || identity?.loggedIn === false || !accounts.includes(args.accountId)) {
    err("REFUSED: Wrangler identity did not confirm the explicitly selected Cloudflare account; no remote operation was performed.");
    return 1;
  }

  const info = runWrangler(["d1", "info", args.databaseName, "--json", "--config", resolve(args.configPath)], { accountId: args.accountId });
  let live;
  try { live = JSON.parse(info.stdout); } catch { live = null; }
  if (info.status !== 0 || live?.uuid?.toLowerCase() !== args.databaseId.toLowerCase()) {
    err("REFUSED: remote D1 identity did not match the isolated database ID; no remote operation was performed.");
    return 1;
  }

  const tableCheck = runWrangler([
    "d1", "execute", args.databaseName, "--remote", "--json",
    "--command", "SELECT type, name FROM sqlite_master WHERE type IN ('table','index','view','trigger') AND name NOT LIKE 'sqlite_%' AND name != '_cf_KV' ORDER BY type, name",
    "--config", resolve(args.configPath),
  ], { accountId: args.accountId });
  const existingObjects = tableCheck.status === 0 ? parseRows(tableCheck.stdout) : null;
  if (!existingObjects) {
    err("REFUSED: isolated D1 emptiness could not be verified; no restore may proceed.");
    return 1;
  }
  if (existingObjects.length !== 0) {
    err("REFUSED: isolated D1 is not empty (" + existingObjects.length + " user schema object(s) found); no restore may proceed.");
    return 1;
  }

  out(JSON.stringify({
    status: "READY_FOR_SEPARATELY_APPROVED_ISOLATED_RESTORE",
    worker: gate.config.worker,
    databaseName: args.databaseName,
    databaseId: args.databaseId,
    backupSha256: gate.backup.sha256,
    backupLatestMigration: "0053_learning_premium_storage_provider.sql",
    migrationsRehearsedThrough: "0056_learning_premium_checkout_recovery.sql",
    sourceSchemaObjectsVerified: gate.backup.schemaObjects.length,
    accountConfirmed: true,
    remoteDatabaseIdentityConfirmed: true,
    remoteTargetEmpty: true,
    remoteSchemaObjectsFound: 0,
    ignoredCloudflareInternalObjects: ["_cf_KV"],
    remoteMutationPerformed: false,
    restorePerformed: false,
    nextStep: "Keep this isolated target unchanged until the separately approved restore is performed manually.",
  }, null, 2));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main({ argv: process.argv.slice(2), env: process.env });
}
