import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectedMigrationNames } from "./premium-d1-backup-verify-0056.mjs";
import { ledgerErrors, main, verifyEvidence } from "./premium-d1-isolated-restore-postflight.mjs";

// CURRENT baseline: the source backup already ends at migration 0056, so the restored D1 must
// equal the backup exactly (ledger, schema objects, row counts) with no migrations applied after import.
const LATEST = "0056_learning_premium_checkout_recovery.sql";
const repoLedger = expectedMigrationNames();
assert.equal(repoLedger.length, 58);
assert.equal(repoLedger.at(-1), LATEST);

const dir = mkdtempSync(join(tmpdir(), "boztik-d1-postflight-0056-"));
const configPath = join(dir, "wrangler.rehearsal.toml");
const backupPath = join(dir, "backup.sql");
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const DB_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const SHA = "a".repeat(64);
const tables = ["d1_migrations", "learning_lesson_visits", "learning_purchases", "learning_entitlements", "learning_entitlement_events", "learning_premium_events", "learning_premium_content", "learning_workbook_downloads", "learning_premium_exam_attempts", "learning_premium_lesson_visits", "learning_premium_lesson_checks", "learning_premium_lesson_completions", "learning_premium_exam_review_unlocks", "learning_learners", "learning_certificates"];
const indexes = [
  { name: "uq_learning_premium_one_open_attempt", tbl_name: "learning_premium_exam_attempts", sql: "CREATE UNIQUE INDEX uq_learning_premium_one_open_attempt ON learning_premium_exam_attempts(learner_id, course_slug) WHERE submitted_at IS NULL" },
  { name: "uq_learning_purchases_one_open_per_learner_course", tbl_name: "learning_purchases", sql: "CREATE UNIQUE INDEX uq_learning_purchases_one_open_per_learner_course ON learning_purchases(learner_id, course_slug) WHERE learner_id IS NOT NULL AND status IN ('pending', 'approved')" },
  { name: "idx_learning_premium_events_claim", tbl_name: "learning_premium_events", sql: "CREATE INDEX idx_learning_premium_events_claim ON learning_premium_events(processing_until, received_at) WHERE processed_at IS NULL" },
];
const required = {
  learning_purchases: ["id", "reference", "learner_id", "course_slug", "amount_cents", "currency", "status", "activation_status", "reversed_cents", "reversed_at", "reconciliation_token", "reconciliation_until", "checkout_create_token", "checkout_create_until", "checkout_create_origin"],
  learning_entitlements: ["id", "learner_id", "course_slug", "source", "status", "revoke_source"],
  learning_premium_content: ["course_slug", "kind", "r2_key", "sha256", "size_bytes", "version", "storage_provider"],
  learning_premium_exam_attempts: ["id", "learner_id", "course_slug", "exam_sha256", "pass_mark", "started_at", "submitted_at", "score_percent", "passed", "option_orders_json"],
  learning_certificates: ["id", "certificate_id", "learner_id", "course_slug", "certificate_source", "course_sha256", "exam_sha256"],
};
const config = `name = "boztik-d1-rehearsal-import"
account_id = "${ACCOUNT}"
[[d1_databases]]
binding = "DB"
database_name = "boztik-deliver-recovery-20261231"
database_id = "${DB_ID}"
`;
writeFileSync(configPath, config);
writeFileSync(backupPath, "offline backup fixture");
const args = { configPath, databaseName: "boztik-deliver-recovery-20261231", databaseId: DB_ID, accountId: ACCOUNT, backupPath, backupSha256: SHA, baseline: "0056" };
const tableCounts = Object.fromEntries(tables.map((t) => [t, 1]));
tableCounts.d1_migrations = repoLedger.length; // no migrations are applied after a 0056 restore
const schemaObjects = [
  ...tables.map((name) => ({ type: "table", name, tbl_name: name, sql: 'CREATE TABLE "' + name + '" ("id" TEXT)' })),
  ...indexes.map((item) => ({ type: "index", name: item.name, tbl_name: item.tbl_name, sql: item.sql })),
].sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
const backupReport = {
  mode: "offline-migrated-backup-verify-0056",
  integrity: "ok",
  foreignKeyViolations: 0,
  backup: { sha256: SHA, latestMigration: LATEST, migrationCount: repoLedger.length },
  expectedMigrationLedger: [...repoLedger],
  backupMtimeMs: Date.now(),
  tableCounts,
  schemaObjects,
};
const evidence = (report, extra = {}) => verifyEvidence({ args, configText: config, backupReport: report, repoMigrations: repoLedger, ...extra });
const withLedger = (ledger, count = ledger.length) => ({ ...backupReport, expectedMigrationLedger: ledger, backup: { ...backupReport.backup, migrationCount: count } });

// --- verifyEvidence: accepted and rejected baselines ------------------------------------------
assert.equal(evidence(backupReport).ok, true, "a genuine 0056 backup must be accepted");
assert.equal(verifyEvidence({ args, configText: config, backupReport }).ok, true, "default repository ledger must also accept it");

const stale0053 = { ...backupReport, backup: { ...backupReport.backup, latestMigration: "0053_learning_premium_storage_provider.sql" } };
assert.equal(evidence(stale0053).ok, false, "stale 0053 baseline must be rejected");
assert.ok(evidence(stale0053).errors.some((e) => /stale or incorrect baseline/.test(e)));
assert.equal(evidence({ ...backupReport, mode: "offline-incremental-backup-rehearsal-0053-to-0056" }).ok, false, "historical report must not satisfy the 0056 baseline");
assert.equal(evidence({ ...backupReport, mode: undefined }).ok, false, "an unlabelled report must be rejected");
assert.equal(evidence({ ...backupReport, migrationsRehearsed: [{ name: "0054_x.sql" }] }).ok, false, "a 0056 backup must not carry replay evidence");
assert.equal(evidence({ ...backupReport, integrity: "failed" }).ok, false);
assert.equal(evidence({ ...backupReport, foreignKeyViolations: 2 }).ok, false);
assert.equal(evidence({ ...backupReport, backup: { ...backupReport.backup, migrationCount: 57 } }).ok, false, "count must match the ledger");
assert.equal(evidence({ ...backupReport, backupMtimeMs: Date.now() - 25 * 60 * 60 * 1000 }).ok, false, "old backups stay rejected");
assert.equal(evidence({ ...backupReport, backup: { ...backupReport.backup, sha256: "b".repeat(64) } }).ok, false, "sha mismatch stays rejected");
assert.equal(verifyEvidence({ args: { ...args, databaseName: "boztik-deliver" }, configText: config, backupReport, repoMigrations: repoLedger }).ok, false, "production target stays forbidden");
assert.equal(evidence(backupReport, { configText: config + "\nroutes = [{ pattern = \"example.com\" }]\n" }).ok, false, "custom routes stay forbidden");

// --- ledger regressions: incomplete, duplicated, unexpected, malformed, mis-ordered -----------
const incomplete = repoLedger.slice(0, -1);
assert.equal(evidence(withLedger(incomplete)).ok, false, "ledger missing 0056 must be rejected");
const missingMiddle = repoLedger.filter((_, index) => index !== 30);
assert.ok(ledgerErrors(missingMiddle, repoLedger).some((e) => /missing: /.test(e)), "a gap in the middle must be detected");
assert.equal(evidence(withLedger(missingMiddle)).ok, false);
const duplicated = [...repoLedger.slice(0, 20), repoLedger[19], ...repoLedger.slice(20)];
assert.ok(ledgerErrors(duplicated, repoLedger).some((e) => /duplicate/.test(e)));
assert.equal(evidence(withLedger(duplicated)).ok, false);
const unexpected = [...repoLedger, "0057_unexpected.sql"];
assert.ok(ledgerErrors(unexpected, repoLedger).some((e) => /unexpected/.test(e)));
assert.equal(evidence(withLedger(unexpected)).ok, false);
const malformed = repoLedger.map((name, index) => (index === 5 ? "not-a-migration" : name));
assert.ok(ledgerErrors(malformed, repoLedger).some((e) => /malformed/.test(e)));
assert.equal(evidence(withLedger(malformed)).ok, false);
assert.ok(ledgerErrors([], repoLedger).length > 0, "an empty ledger must be rejected");
assert.ok(ledgerErrors(null, repoLedger).length > 0, "a non-array ledger must be rejected");
const misordered = [...repoLedger];
[misordered[10], misordered[40]] = [misordered[40], misordered[10]];
assert.ok(ledgerErrors(misordered, repoLedger).some((e) => /out of order/.test(e)));
assert.equal(evidence(withLedger(misordered)).ok, false);
const lastSwapped = [...repoLedger];
[lastSwapped[56], lastSwapped[57]] = [lastSwapped[57], lastSwapped[56]];
assert.equal(evidence(withLedger(lastSwapped)).ok, false, "0056 must be the last entry");
// Legitimate same-prefix history (0033 has two files) may appear in either application order.
const i1 = repoLedger.indexOf("0033_learning_feedback.sql");
const i2 = repoLedger.indexOf("0033_retire_store_promotions.sql");
assert.ok(i1 >= 0 && i2 >= 0);
const samePrefix = [...repoLedger];
[samePrefix[i1], samePrefix[i2]] = [samePrefix[i2], samePrefix[i1]];
assert.deepEqual(ledgerErrors(samePrefix, repoLedger), [], "historical same-prefix order must stay accepted");
assert.deepEqual(ledgerErrors(repoLedger, repoLedger), []);

// --- main(): remote comparison ----------------------------------------------------------------
const argvBase = ["--config", configPath, "--database-name", args.databaseName, "--database-id", DB_ID, "--confirm-account-id", ACCOUNT, "--backup", backupPath, "--confirm-backup-sha256", SHA];
function makeRun(fault, calls = []) {
  return (command) => {
    calls.push(command);
    if (command[0] === "whoami") return { status: 0, stdout: JSON.stringify({ loggedIn: true, accounts: [{ id: ACCOUNT }] }) };
    if (command[0] === "d1" && command[1] === "info") return { status: 0, stdout: JSON.stringify({ uuid: DB_ID }) };
    const sql = command[command.indexOf("--command") + 1];
    const rows = (results) => ({ status: 0, stdout: JSON.stringify([{ results }]) });
    if (sql.startsWith("SELECT name FROM d1_migrations")) {
      let ledger = [...repoLedger];
      if (fault === "ledger-missing-last") ledger = ledger.slice(0, -1);
      if (fault === "ledger-extra") ledger.push("0057_extra.sql");
      if (fault === "ledger-reordered") [ledger[10], ledger[40]] = [ledger[40], ledger[10]];
      if (fault === "ledger-plus-three") ledger = [...ledger, "0054_a.sql", "0055_b.sql", "0056_c.sql"];
      return rows(ledger.map((name) => ({ name })));
    }
    if (sql.startsWith("SELECT type, name, tbl_name, sql FROM sqlite_master")) {
      const catalogue = [...schemaObjects, { type: "table", name: "_cf_KV", tbl_name: "_cf_KV", sql: "CREATE TABLE _cf_KV (key TEXT)" }];
      return rows(sql.includes("name != '_cf_KV'") ? catalogue.filter((item) => item.name !== "_cf_KV") : catalogue);
    }
    if (sql.startsWith("SELECT name, tbl_name, sql FROM sqlite_master")) return rows(fault === "missing-index" ? indexes.slice(1) : indexes);
    if (sql === "PRAGMA quick_check") return rows([{ quick_check: "ok" }]);
    if (sql === "PRAGMA foreign_key_check") return rows(fault === "foreign-key" ? [{ table: "child", rowid: 1, parent: "parent", fkid: 0 }] : []);
    if (sql.startsWith("SELECT name FROM pragma_table_info")) {
      const table = sql.match(/pragma_table_info\('([^']+)'\)/)[1];
      return rows((required[table] ?? ["id"]).map((name) => ({ name })));
    }
    if (sql.startsWith("SELECT COUNT(*)")) {
      const table = sql.match(/FROM "([^"]+)"/)[1];
      const base = backupReport.tableCounts[table];
      // A restore that also applied 0054–0056 would record three extra ledger rows.
      return rows([{ count: fault === "count-plus-three" && table === "d1_migrations" ? base + 3 : fault === "count" && table === "learning_purchases" ? base + 1 : base }]);
    }
    return { status: 1, stdout: "" };
  };
}
async function run(fault, argv = argvBase) {
  const calls = [], out = [], errors = [];
  const code = await main({ argv, run: makeRun(fault, calls), verifyBackup: () => ({ ...backupReport }), out: (v) => out.push(v), err: (v) => errors.push(v) });
  return { code, calls, out, errors };
}

const ok = await run(null);
assert.equal(ok.code, 0, ok.errors.join("\n"));
const report = JSON.parse(ok.out[0]);
assert.equal(report.status, "ISOLATED_RESTORE_VERIFIED");
assert.equal(report.baseline, "0056", "default baseline must be the current 0056");
assert.equal(report.sourceBackupBaseline, LATEST);
assert.equal(report.migrationsRehearsedThrough, null);
assert.equal(report.latestMigration, LATEST);
assert.equal(report.migrationLedgerRowsMatched, 58);
assert.equal(report.aggregateTableCountsMatched, tables.length);
assert.equal(report.foreignKeyViolations, 0);
assert.equal(report.remoteMutationPerformed, false);
assert.equal(report.restorePerformedByThisScript, false);
assert.ok(ok.calls.every((c) => !c.includes("import") && !c.includes("apply") && !c.includes("deploy")));
assert.ok(ok.calls.filter((c) => c[0] === "d1" && c[1] === "execute").every((c) => c.includes("--remote") && c.includes("--command")));
assert.ok(ok.calls.some((c) => c.includes("--command") && c[c.indexOf("--command") + 1].includes("name != '_cf_KV'")), "Cloudflare internal table must be excluded from the schema comparison");

const explicit = await run(null, [...argvBase, "--baseline", "0056"]);
assert.equal(explicit.code, 0, explicit.errors.join("\n"));

for (const fault of ["ledger-missing-last", "ledger-extra", "ledger-reordered", "ledger-plus-three", "missing-index", "foreign-key", "count", "count-plus-three"]) {
  const result = await run(fault);
  assert.equal(result.code, 1, "fault must fail closed: " + fault);
  assert.ok(result.errors.length > 0, "failure must be reported: " + fault);
}

// --- argument handling ------------------------------------------------------------------------
for (const bad of [[...argvBase, "--baseline", "0055"], [...argvBase, "--baseline"], [...argvBase, "--baseline", "0056", "--baseline", "0053"], argvBase.slice(0, -2), [...argvBase, "--unknown", "x"]]) {
  const calls = [];
  const result = await main({ argv: bad, run: makeRun(null, calls), verifyBackup: () => ({ ...backupReport }), out: () => {}, err: () => {} });
  assert.equal(result, 2, "invalid arguments must be refused: " + bad.slice(12).join(" "));
  assert.equal(calls.length, 0, "no remote command may run for refused arguments");
}
// A stale 0053 backup presented under the default (0056) baseline is refused before any remote query.
{
  const calls = [];
  const code = await main({ argv: argvBase, run: makeRun(null, calls), verifyBackup: () => stale0053, out: () => {}, err: () => {} });
  assert.equal(code, 1);
  assert.equal(calls.length, 0, "stale baselines must be rejected before any remote query");
}

rmSync(dir, { recursive: true, force: true });
console.log("Premium D1 isolated restore postflight tests passed (current 0056 baseline)");
