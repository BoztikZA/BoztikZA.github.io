import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  evaluateRestoreVerification, main,
} from "./premium-d1-isolated-restore-verify.mjs";
import {
  REQUIRED_COLUMNS, REQUIRED_INDEXES, REQUIRED_MIGRATIONS, REQUIRED_TABLES,
} from "./premium-production-preflight.mjs";

const dir = mkdtempSync(join(tmpdir(), "boztik-isolated-d1-verify-"));
const configPath = join(dir, "wrangler.rehearsal.toml");
const accountId = "0123456789abcdef0123456789abcdef";
const databaseId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const databaseName = "boztik-deliver-rehearsal";
const worker = "boztik-deliver-api-rehearsal";
writeFileSync(configPath, `name = "${worker}"
account_id = "${accountId}"

[[d1_databases]]
binding = "DB"
database_name = "${databaseName}"
database_id = "${databaseId}"

[[r2_buckets]]
binding = "BUCKET"
bucket_name = "boztik-deliveries-rehearsal"
`);

const migrationRows = REQUIRED_MIGRATIONS.map((name) => ({ name }));
const tableRows = REQUIRED_TABLES.map((name) => ({ name }));
const columnRows = Object.entries(REQUIRED_COLUMNS).flatMap(([table_name, columns]) => columns.map((name) => ({ table_name, name })));
const indexRows = REQUIRED_INDEXES.map((item) => ({
  name: item.name, tbl_name: item.table,
  sql: item.name === "uq_learning_premium_one_open_attempt"
    ? "CREATE UNIQUE INDEX uq_learning_premium_one_open_attempt ON learning_premium_exam_attempts (learner_id, course_slug) WHERE submitted_at IS NULL"
    : item.name === "uq_learning_purchases_one_open_per_learner_course"
      ? "CREATE UNIQUE INDEX uq_learning_purchases_one_open_per_learner_course ON learning_purchases (learner_id, course_slug) WHERE learner_id IS NOT NULL AND status IN ('pending', 'approved')"
      : "CREATE INDEX idx_learning_premium_events_claim ON learning_premium_events(processing_until, received_at) WHERE processed_at IS NULL",
}));
const fixture = {
  worker, databaseName, databaseId, accountId,
  whoami: { loggedIn: true, accounts: [{ id: accountId }] },
  databaseInfo: { uuid: databaseId },
  migrationRows, tableRows, columnRows, indexRows,
};
assert.equal(evaluateRestoreVerification(fixture).ok, true);

assert.equal(evaluateRestoreVerification({ ...fixture, databaseInfo: { uuid: "bbbbbbbb-cccc-dddd-eeee-ffffffffffff" } }).ok, false);
assert.match(evaluateRestoreVerification({ ...fixture, migrationRows: migrationRows.slice(1) }).failures.join(" "), /Required migrations missing/);
assert.match(evaluateRestoreVerification({ ...fixture, tableRows: tableRows.slice(1) }).failures.join(" "), /Required tables missing/);
assert.match(evaluateRestoreVerification({ ...fixture, columnRows: columnRows.slice(1) }).failures.join(" "), /Required columns missing/);
assert.match(evaluateRestoreVerification({ ...fixture, indexRows: [] }).failures.join(" "), /integrity indexes missing or altered/);
assert.match(evaluateRestoreVerification({ ...fixture, whoami: { loggedIn: true, accounts: [] } }).failures.join(" "), /does not confirm/);

const args = [
  "--config", configPath, "--worker", worker, "--database-name", databaseName,
  "--database-id", databaseId, "--confirm-account-id", accountId,
];
const calls = [];
const output = [];
const errors = [];
const run = (command) => {
  calls.push(command);
  if (command[0] === "whoami") return JSON.stringify(fixture.whoami);
  if (command[0] === "d1" && command[1] === "info") return JSON.stringify(fixture.databaseInfo);
  const sql = command[command.indexOf("--command") + 1];
  let results;
  if (sql.includes("FROM d1_migrations")) results = migrationRows;
  else if (sql.includes("FROM sqlite_master WHERE type = 'table'")) results = tableRows;
  else if (sql.startsWith("PRAGMA table_info(")) {
    const table = sql.slice("PRAGMA table_info(".length, -1);
    results = columnRows.filter((row) => row.table_name === table).map(({ name }) => ({ name }));
  } else results = indexRows;
  return JSON.stringify([{ results }]);
};
const code = main({ argv: args, cwd: dir, run, out: (value) => output.push(value), err: (value) => errors.push(value) });
assert.equal(code, 0, errors.join("\n"));
assert.equal(calls.length, 2 + 2 + Object.keys(REQUIRED_COLUMNS).length + 1);
const report = JSON.parse(output[0]);
assert.equal(report.status, "ISOLATED_D1_RESTORE_VERIFIED");
assert.equal(report.writesPerformed, false);
assert.equal(report.learnerOrPaymentRowsRead, false);
assert.ok(calls.every((command) => command[0] === "whoami" || command[0] === "d1"));
assert.ok(!calls.some((command) => command.includes("import") || command.includes("deploy") || command.includes("apply")));

const blockedCalls = [];
const blocked = main({
  argv: [...args.slice(0, 5), "boztik-deliver", ...args.slice(6)],
  cwd: dir, run: (...values) => { blockedCalls.push(values); return ""; },
  out: () => {}, err: (value) => errors.push(value),
});
assert.equal(blocked, 1);
assert.equal(blockedCalls.length, 0);

rmSync(dir, { recursive: true, force: true });
console.log("Premium isolated D1 post-restore verification tests passed");
