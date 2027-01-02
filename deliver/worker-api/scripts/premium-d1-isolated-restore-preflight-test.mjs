import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildWranglerInvocation, resolveWranglerCli } from "./premium-wrangler-runner.mjs";
import { evaluateGate, hasCustomRoutes, inspectIsolatedConfig, main } from "./premium-d1-isolated-restore-preflight.mjs";

const dir = mkdtempSync(join(tmpdir(), "boztik-isolated-d1-preflight-"));
const configPath = join(dir, "wrangler.rehearsal.toml");
const backupPath = join(dir, "backup.sql");
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const DB_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const BACKUP_SHA = "a".repeat(64);
const wranglerCli = resolveWranglerCli(resolve(process.cwd()));
assert.ok(wranglerCli.endsWith(join("wrangler", "bin", "wrangler.js")));
const spacedConfigPath = String.raw`D:\Boztik Website\deliver\worker-api\wrangler.recovery-temp.toml`;
const sqlWithQuotes = "SELECT COUNT(*) FROM learning_purchases WHERE status IN ('pending', 'approved')";
const invocation = buildWranglerInvocation(wranglerCli, [
  "d1", "execute", "boztik-deliver-recovery-20261231",
  "--remote", "--json", "--command", sqlWithQuotes,
  "--config", spacedConfigPath,
]);
assert.equal(invocation.command, process.execPath);
assert.deepEqual(invocation.args, [wranglerCli,
  "d1", "execute", "boztik-deliver-recovery-20261231",
  "--remote", "--json", "--command", sqlWithQuotes,
  "--config", spacedConfigPath,
]);
assert.equal(invocation.options.shell, false);

const config = `name = "boztik-deliver-api-rehearsal"
account_id = "${ACCOUNT}"

[[d1_databases]]
binding = "DB"
database_name = "boztik-deliver-rehearsal"
database_id = "${DB_ID}"

[[r2_buckets]]
binding = "BUCKET"
bucket_name = "boztik-deliveries-rehearsal"
`;
writeFileSync(configPath, config);
writeFileSync(backupPath, "synthetic backup fixture");

const args = {
  configPath,
  databaseName: "boztik-deliver-rehearsal",
  databaseId: DB_ID,
  accountId: ACCOUNT,
  backupPath,
  backupSha256: BACKUP_SHA,
};
const verifiedBackup = () => ({
  ok: true,
  sha256: BACKUP_SHA,
  mtimeMs: Date.now(),
  latestMigration: "0053_learning_premium_storage_provider.sql",
  migrationsRehearsed: [
    { name: "0054_learning_premium_webhook_claims.sql" },
    { name: "0055_learning_premium_purchase_claims.sql" },
    { name: "0056_learning_premium_checkout_recovery.sql" },
  ],
  schemaObjects: [{ type: "table", name: "d1_migrations", tbl_name: "d1_migrations", sql: "CREATE TABLE d1_migrations (name TEXT)" }],
});
const parsed = inspectIsolatedConfig(config);
assert.equal(parsed.worker, "boztik-deliver-api-rehearsal");
assert.equal(parsed.d1.length, 1);
assert.equal(parsed.d1[0].database_id, DB_ID);
assert.equal(evaluateGate({ args, configText: config, verifyBackup: verifiedBackup }).ok, true);

// The named recovery database is a valid non-production target and needs no R2 binding.
const recoveryConfig = `name = "boztik-d1-rehearsal-import"
account_id = "${ACCOUNT}"

[[d1_databases]]
binding = "DB"
database_name = "boztik-deliver-recovery-20261231"
database_id = "${DB_ID}"
`;
const recoveryArgs = { ...args, databaseName: "boztik-deliver-recovery-20261231" };
assert.equal(evaluateGate({ args: recoveryArgs, configText: recoveryConfig, verifyBackup: verifiedBackup }).ok, true);
const refuse = (label, changedArgs = args, changedConfig = config, verify = verifiedBackup) => {
  const result = evaluateGate({ args: changedArgs, configText: changedConfig, verifyBackup: verify });
  assert.equal(result.ok, false, label);
};
refuse("production R2 remains forbidden", recoveryArgs, recoveryConfig + `\n[[r2_buckets]]\nbinding = "BUCKET"\nbucket_name = "boztik-deliveries"\n`);
refuse("production Worker name", args, config.replace("boztik-deliver-api-rehearsal", "boztik-deliver-api"));
refuse("unmarked Worker name", args, config.replace("boztik-deliver-api-rehearsal", "boztik-api"));
refuse("unmarked D1 name", { ...args, databaseName: "boztik-deliver" }, config.replace("boztik-deliver-rehearsal", "boztik-deliver"));
refuse("unmarked R2 bucket", args, config.replace("boztik-deliveries-rehearsal", "uploads"));
refuse("production D1 name", { ...args, databaseName: "boztik-deliver" }, config.replace("boztik-deliver-rehearsal", "boztik-deliver"));
refuse("production D1 UUID", { ...args, databaseId: "280c1ef6-fdd7-4dda-90d9-55686e25ea2f" }, config.replace(DB_ID, "280c1ef6-fdd7-4dda-90d9-55686e25ea2f"));
refuse("config and CLI D1 mismatch", { ...args, databaseName: "another-db" });
refuse("duplicate D1 bindings", args, config + `
[[d1_databases]]
binding = "OTHER"
database_name = "other"
database_id = "bbbbbbbb-cccc-dddd-eeee-ffffffffffff"
`);
refuse("production R2 bucket", args, config.replace("boztik-deliveries-rehearsal", "boztik-deliveries"));
refuse("production route", args, config + `
routes = [{ pattern = "deliver-api.boztik.com", custom_domain = true }]
`);
refuse("custom route array with unrelated hostname", args, config + `\nroutes = [{ pattern = "rehearsal.example.com" }]\n`);
refuse("custom route array-of-table declaration", args, config + `\n[[routes]]\npattern = "rehearsal.example.com"\ncustom_domain = true\n`);
refuse("environment route override", args, config + `\n[env.rehearsal]\nroutes = [{ pattern = "rehearsal.example.com" }]\n`);
assert.equal(hasCustomRoutes("# routes = [{ pattern = \"comment.example.com\" }]"), false);
assert.equal(hasCustomRoutes("  # [[routes]]"), false);
assert.equal(hasCustomRoutes("routes = [\n  { pattern = \"rehearsal.example.com\" }\n]"), true);
refuse("account mismatch", args, config.replace(ACCOUNT, "ffffffffffffffffffffffffffffffff"));
refuse("backup digest mismatch", { ...args, backupSha256: "b".repeat(64) });
refuse("stale backup", args, config, () => ({ ok: true, sha256: BACKUP_SHA, mtimeMs: Date.now() - 25 * 60 * 60 * 1000 }));
refuse("unverified backup", args, config, () => ({ ok: false, reason: "backup invalid" }));
refuse("backup at the wrong migration baseline", args, config, () => ({ ...verifiedBackup(), latestMigration: "0052_learning_premium_exam_draft_versions.sql" }));
refuse("incomplete incremental migration replay", args, config, () => ({ ...verifiedBackup(), migrationsRehearsed: verifiedBackup().migrationsRehearsed.slice(0, 2) }));

// Exercise the full read-only remote ceremony with fakes; no Wrangler/network is used.
const calls = [];
const output = [];
const errors = [];
const code = main({
  argv: [
    "--config", configPath,
    "--database-name", args.databaseName,
    "--database-id", args.databaseId,
    "--confirm-account-id", args.accountId,
    "--backup", backupPath,
    "--confirm-backup-sha256", BACKUP_SHA,
  ],
  runWrangler: (command, options) => {
    calls.push({ command, options });
    if (command[0] === "whoami") return { status: 0, stdout: JSON.stringify({ loggedIn: true, accounts: [{ id: ACCOUNT }] }) };
    if (command[0] === "d1" && command[1] === "info") return { status: 0, stdout: JSON.stringify({ uuid: DB_ID }) };
    if (command[0] === "d1" && command[1] === "execute") {
      const sql = command[command.indexOf("--command") + 1];
      const catalogue = [{ type: "table", name: "_cf_KV" }];
      return { status: 0, stdout: JSON.stringify([{ results: sql.includes("name != '_cf_KV'") ? catalogue.filter((item) => item.name !== "_cf_KV") : catalogue }]) };
    }
    return { status: 1, stdout: "" };
  },
  verifyBackup: verifiedBackup,
  out: (value) => output.push(value),
  err: (value) => errors.push(value),
});
assert.equal(code, 0, errors.join("\n"));
assert.equal(calls.length, 3);
assert.deepEqual(calls.map((item) => item.command.slice(0, 2)), [["whoami", "--json"], ["d1", "info"], ["d1", "execute"]]);
assert.match(calls[2].command[calls[2].command.indexOf("--command") + 1], /sqlite_master/);
assert.ok(calls[2].command[calls[2].command.indexOf("--command") + 1].includes("name != '_cf_KV'"));
assert.ok(calls[2].command.includes("--remote"));
assert.ok(!calls.some(({ command }) => command.some((arg) => ["import", "apply", "deploy"].includes(arg))));
assert.ok(calls.some(({ command }) => command.includes("execute") && command.includes("--remote") &&
  command[command.indexOf("--command") + 1].startsWith("SELECT ")));
const report = JSON.parse(output[0]);
assert.equal(report.status, "READY_FOR_SEPARATELY_APPROVED_ISOLATED_RESTORE");
assert.equal(report.remoteTargetEmpty, true);
assert.equal(report.remoteSchemaObjectsFound, 0);
assert.deepEqual(report.ignoredCloudflareInternalObjects, ["_cf_KV"]);
assert.equal(report.remoteMutationPerformed, false);
assert.equal(report.restorePerformed, false);
assert.equal(report.backupLatestMigration, "0053_learning_premium_storage_provider.sql");
assert.equal(report.migrationsRehearsedThrough, "0056_learning_premium_checkout_recovery.sql");
assert.equal(report.sourceSchemaObjectsVerified, 1);

// A correctly identified but non-empty target is not a safe restore destination.
refuse("missing offline schema manifest", args, config, () => ({ ...verifiedBackup(), schemaObjects: [] }));

const occupiedCalls = [];
const occupiedErrors = [];
const occupiedCode = main({
  argv: [
    "--config", configPath,
    "--database-name", args.databaseName,
    "--database-id", args.databaseId,
    "--confirm-account-id", args.accountId,
    "--backup", backupPath,
    "--confirm-backup-sha256", BACKUP_SHA,
  ],
  runWrangler: (command) => {
    occupiedCalls.push(command);
    if (command[0] === "whoami") return { status: 0, stdout: JSON.stringify({ loggedIn: true, accounts: [{ id: ACCOUNT }] }) };
    if (command[1] === "info") return { status: 0, stdout: JSON.stringify({ uuid: DB_ID }) };
    return { status: 0, stdout: JSON.stringify([{ results: [{ name: "existing_table" }] }]) };
  },
  verifyBackup: verifiedBackup,
  out: () => {},
  err: (value) => occupiedErrors.push(value),
});
assert.equal(occupiedCode, 1);
assert.equal(occupiedCalls.length, 3);
assert.match(occupiedErrors.join("\\n"), /not empty/);

// Wrong remote D1 identity must stop after read-only identity lookup.
const mismatchCalls = [];
const mismatchErrors = [];
const mismatchCode = main({
  argv: [
    "--config", configPath,
    "--database-name", args.databaseName,
    "--database-id", args.databaseId,
    "--confirm-account-id", args.accountId,
    "--backup", backupPath,
    "--confirm-backup-sha256", BACKUP_SHA,
  ],
  runWrangler: (command) => {
    mismatchCalls.push(command);
    return command[0] === "whoami"
      ? { status: 0, stdout: JSON.stringify({ loggedIn: true, accounts: [{ id: ACCOUNT }] }) }
      : { status: 0, stdout: JSON.stringify({ uuid: "ffffffff-ffff-ffff-ffff-ffffffffffff" }) };
  },
  verifyBackup: verifiedBackup,
  out: () => {},
  err: (value) => mismatchErrors.push(value),
});
assert.equal(mismatchCode, 1);
assert.equal(mismatchCalls.length, 2);
assert.match(mismatchErrors.join("\n"), /REFUSED/);

// No mutation command is ever issued, including on the successful path.
assert.ok(!calls.flatMap((item) => item.command).some((arg) => ["import", "apply", "deploy"].includes(arg)));
assert.ok(calls.some(({ command }) => command.includes("execute") && command.includes("--remote") &&
  command[command.indexOf("--command") + 1].startsWith("SELECT ")));

rmSync(dir, { recursive: true, force: true });
console.log("Premium isolated D1 restore preflight tests passed");
