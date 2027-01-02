import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { evaluateProductionPreflight, main, EXPECTED_DATABASE, REQUIRED_MIGRATIONS, REQUIRED_TABLES, REQUIRED_COLUMNS, REQUIRED_INDEXES, REQUIRED_SECRETS } from "./premium-production-preflight.mjs";

let failed = 0;
function check(name, condition) {
  console.log(`${condition ? "ok  " : "FAIL"} ${name}`);
  if (!condition) failed += 1;
}
const valid = {
  accountId: "0123456789abcdef0123456789abcdef",
  whoami: { loggedIn: true, accounts: [{ id: "0123456789abcdef0123456789abcdef" }] },
  databaseInfo: { uuid: EXPECTED_DATABASE.id },
  migrationRows: REQUIRED_MIGRATIONS.map((name) => ({ name })),
  tableRows: REQUIRED_TABLES.map((name) => ({ name })),
  columnRows: Object.entries(REQUIRED_COLUMNS).flatMap(([table_name, columns]) => columns.map((name) => ({ table_name, name }))),
  indexRows: REQUIRED_INDEXES.map((index) => ({
    name: index.name,
    tbl_name: index.table,
    sql: index.name === "uq_learning_premium_one_open_attempt"
      ? "CREATE UNIQUE INDEX uq_learning_premium_one_open_attempt ON learning_premium_exam_attempts(learner_id, course_slug) WHERE submitted_at IS NULL"
      : index.name === "uq_learning_purchases_one_open_per_learner_course"
        ? "CREATE UNIQUE INDEX uq_learning_purchases_one_open_per_learner_course ON learning_purchases(learner_id, course_slug) WHERE learner_id IS NOT NULL AND status IN ('pending', 'approved')"
        : "CREATE INDEX idx_learning_premium_events_claim ON learning_premium_events(processing_until, received_at) WHERE processed_at IS NULL",
  })),
  secretList: REQUIRED_SECRETS.map((name) => ({ name })),
};
check("accepts the exact production account, database, Premium migrations, schema and secrets", evaluateProductionPreflight(valid).ok);
check("rejects a different authenticated Cloudflare account", !evaluateProductionPreflight({ ...valid, whoami: { loggedIn: true, accounts: [{ id: "ffffffffffffffffffffffffffffffff" }] } }).ok);
check("rejects an unexpected D1 database identity", !evaluateProductionPreflight({ ...valid, databaseInfo: { uuid: "ffffffff-ffff-ffff-ffff-ffffffffffff" } }).ok);
check("rejects a missing Premium migration", !evaluateProductionPreflight({ ...valid, migrationRows: valid.migrationRows.slice(1) }).ok);
check("rejects missing Premium schema tables", !evaluateProductionPreflight({ ...valid, tableRows: valid.tableRows.slice(1) }).ok);
check("requires the complete runtime table contract, including webhook, progress and workbook audit tables", [
  "learning_lesson_visits",
  "learning_entitlement_events",
  "learning_premium_events",
  "learning_workbook_downloads",
  "learning_premium_lesson_visits",
  "learning_premium_lesson_checks",
  "learning_premium_lesson_completions",
  "learning_premium_exam_review_unlocks",
].every((name) => REQUIRED_TABLES.includes(name)));
check("rejects a missing Premium webhook table even when headline tables exist", !evaluateProductionPreflight({
  ...valid, tableRows: valid.tableRows.filter((x) => x.name !== "learning_premium_events"),
}).ok);
check("rejects missing lesson progress content-version columns", !evaluateProductionPreflight({
  ...valid, columnRows: valid.columnRows.filter((x) => !(x.table_name === "learning_premium_lesson_visits" && x.name === "course_sha256")),
}).ok);
check("rejects missing purchase reconciliation fields", !evaluateProductionPreflight({
  ...valid, columnRows: valid.columnRows.filter((x) => !(x.table_name === "learning_purchases" && x.name === "paypal_fee_cents")),
}).ok);
check("rejects a missing persisted checkout origin", !evaluateProductionPreflight({ ...valid, columnRows: valid.columnRows.filter((x) => !(x.table_name === "learning_purchases" && x.name === "checkout_create_origin")) }).ok);
check("rejects a missing per-purchase checkout-create lease column", !evaluateProductionPreflight({ ...valid, columnRows: valid.columnRows.filter((x) => !(x.table_name === "learning_purchases" && x.name === "checkout_create_until")) }).ok);
check("rejects a missing per-purchase reconciliation lease column", !evaluateProductionPreflight({
  ...valid, columnRows: valid.columnRows.filter((x) => !(x.table_name === "learning_purchases" && x.name === "reconciliation_until")),
}).ok);
check("rejects a missing Premium column even when all tables and migrations exist", !evaluateProductionPreflight({ ...valid, columnRows: valid.columnRows.filter((x) => !(x.table_name === "learning_purchases" && x.name === "reversed_at")) }).ok);
check("rejects a missing concurrent-attempt unique index", !evaluateProductionPreflight({ ...valid, indexRows: [] }).ok);
check("requires the unprocessed Premium webhook claim index", !evaluateProductionPreflight({ ...valid, indexRows: valid.indexRows.filter((x) => x.name !== "idx_learning_premium_events_claim") }).ok);
check("rejects an incorrectly scoped Premium webhook claim index", !evaluateProductionPreflight({
  ...valid, indexRows: valid.indexRows.map((x) => x.name === "idx_learning_premium_events_claim"
    ? { ...x, sql: "CREATE INDEX idx_learning_premium_events_claim ON learning_premium_events(processing_until, received_at) WHERE processed_at IS NOT NULL" }
    : x),
}).ok);
check("requires the one-open-checkout-per-course unique index", !evaluateProductionPreflight({
  ...valid, indexRows: valid.indexRows.filter((x) => x.name !== "uq_learning_purchases_one_open_per_learner_course"),
}).ok);
check("rejects a checkout index with an unsafe or broader predicate", !evaluateProductionPreflight({
  ...valid, indexRows: valid.indexRows.map((x) => x.name === "uq_learning_purchases_one_open_per_learner_course"
    ? { ...x, sql: x.sql.replace("status IN ('pending', 'approved')", "status = 'completed'") } : x),
}).ok);
check("rejects a non-unique or incorrectly scoped concurrent-attempt index", !evaluateProductionPreflight({ ...valid, indexRows: [{ ...valid.indexRows[0], sql: "CREATE INDEX uq_learning_premium_one_open_attempt ON learning_premium_exam_attempts(learner_id, course_slug)" }] }).ok);
// Regression: SQLite stores the migration text verbatim (line breaks and indentation included),
// so the preflight must accept the real stored definition, not just a hand-written single line.
const migrationSql = readFileSync(new URL("../migrations/0046_learning_premium_exam_integrity.sql", import.meta.url), "utf8");
const sqliteDb = new DatabaseSync(":memory:");
sqliteDb.exec("CREATE TABLE learning_premium_exam_attempts (id TEXT PRIMARY KEY, learner_id TEXT NOT NULL, course_slug TEXT NOT NULL, submitted_at INTEGER)");
sqliteDb.exec(migrationSql);
const storedIndexSql = sqliteDb.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'uq_learning_premium_one_open_attempt'").get().sql;
check("stored migration index SQL spans multiple lines", /\n/.test(storedIndexSql));
const withIndexSql = (sql) => ({ ...valid, indexRows: valid.indexRows.map((row, index) => index === 0 ? { ...row, sql } : row) });
check("accepts the exact index definition SQLite stores after applying migration 0046", evaluateProductionPreflight(withIndexSql(storedIndexSql)).ok);
check("accepts whitespace-collapsed and IF NOT EXISTS forms of the same index", evaluateProductionPreflight(withIndexSql(storedIndexSql.replace(/\s+/g, " "))).ok &&
  evaluateProductionPreflight(withIndexSql(storedIndexSql.replace("INDEX ", "INDEX IF NOT EXISTS "))).ok);
check("rejects a stored index with swapped column order", !evaluateProductionPreflight(withIndexSql(storedIndexSql.replace("learner_id, course_slug", "course_slug, learner_id"))).ok);
check("rejects a stored index missing the partial predicate", !evaluateProductionPreflight(withIndexSql(storedIndexSql.replace(/\s*WHERE submitted_at IS NULL/, ""))).ok);
check("rejects a stored index with a different predicate", !evaluateProductionPreflight(withIndexSql(storedIndexSql.replace("IS NULL", "IS NOT NULL"))).ok);
check("rejects a stored non-unique version of the index", !evaluateProductionPreflight(withIndexSql(storedIndexSql.replace("UNIQUE ", ""))).ok);
check("rejects the index when it sits on a different table", !evaluateProductionPreflight({ ...valid, indexRows: [{ ...valid.indexRows[0], sql: storedIndexSql, tbl_name: "learning_purchases" }] }).ok);
check("rejects missing Supabase service-role Worker secret", !evaluateProductionPreflight({ ...valid, secretList: valid.secretList.filter((x) => x.name !== "SUPABASE_SERVICE_ROLE_KEY") }).ok);
check("rejects a missing Cloudflare account ID", !evaluateProductionPreflight({ ...valid, accountId: "" }).ok);
check("rejects an unauthenticated Wrangler identity", !evaluateProductionPreflight({ ...valid, whoami: { loggedIn: false, accounts: [] } }).ok);


const accountId = "0123456789abcdef0123456789abcdef";
const commandLog = [];
const fakeSpawn = (_command, args) => {
  const cliArgs = args.slice(1); // runWrangler invokes: npx wrangler <args>
  commandLog.push(cliArgs);
  if (cliArgs[0] === "whoami") return { status: 0, stdout: JSON.stringify({ loggedIn: true, accounts: [{ id: accountId }] }) };
  if (cliArgs[0] === "d1" && cliArgs[1] === "info") return { status: 0, stdout: JSON.stringify({ uuid: EXPECTED_DATABASE.id }) };
  if (cliArgs[0] === "d1" && cliArgs[1] === "execute" && cliArgs.includes("SELECT name FROM d1_migrations ORDER BY id ASC")) {
    return { status: 0, stdout: JSON.stringify([{ results: REQUIRED_MIGRATIONS.map((name) => ({ name })) }]) };
  }
  if (cliArgs[0] === "d1" && cliArgs[1] === "execute" && cliArgs.includes("SELECT name FROM sqlite_master WHERE type = 'table'")) {
    return { status: 0, stdout: JSON.stringify([{ results: REQUIRED_TABLES.map((name) => ({ name })) }]) };
  }
  if (cliArgs[0] === "d1" && cliArgs[1] === "execute" && String(cliArgs[cliArgs.indexOf("--command") + 1]).startsWith("PRAGMA table_info(")) {
    const table = String(cliArgs[cliArgs.indexOf("--command") + 1]).match(/^PRAGMA table_info\(([^)]+)\)$/)?.[1];
    return { status: 0, stdout: JSON.stringify([{ results: (REQUIRED_COLUMNS[table] ?? []).map((name) => ({ name })) }]) };
  }
  if (cliArgs[0] === "d1" && cliArgs[1] === "execute" && cliArgs.some((arg) => String(arg).includes("uq_learning_premium_one_open_attempt"))) {
    return { status: 0, stdout: JSON.stringify([{ results: REQUIRED_INDEXES.map((index) => ({
      name: index.name,
      tbl_name: index.table,
      sql: index.name === "uq_learning_premium_one_open_attempt"
        ? "CREATE UNIQUE INDEX uq_learning_premium_one_open_attempt ON learning_premium_exam_attempts(learner_id, course_slug) WHERE submitted_at IS NULL"
        : index.name === "uq_learning_purchases_one_open_per_learner_course"
          ? "CREATE UNIQUE INDEX uq_learning_purchases_one_open_per_learner_course ON learning_purchases(learner_id, course_slug) WHERE learner_id IS NOT NULL AND status IN ('pending', 'approved')"
          : "CREATE INDEX idx_learning_premium_events_claim ON learning_premium_events(processing_until, received_at) WHERE processed_at IS NULL",
    })) }]) };
  }
  if (cliArgs[0] === "secret" && cliArgs[1] === "list") return { status: 0, stdout: JSON.stringify(REQUIRED_SECRETS.map((name) => ({ name }))) };
  return { status: 1, stdout: "" };
};
const out = [];
const errors = [];
const code = main({
  env: { CLOUDFLARE_ACCOUNT_ID: accountId },
  cwd: process.cwd(),
  spawn: fakeSpawn,
  out: (value) => out.push(value),
  err: (value) => errors.push(value),
});
if (code !== 0 || errors.length) console.error("preflight diagnostic:", JSON.stringify({ code, errors, out, commandLog }, null, 2));
check("read-only live preflight accepts complete remote state", code === 0 && errors.length === 0);
check("preflight queries the Premium webhook claim index from the live database", commandLog.some((args) => args[0] === "d1" && args[1] === "execute" && String(args[args.indexOf("--command") + 1] ?? "").includes("idx_learning_premium_events_claim")));
check("preflight performs only read-only D1 queries and schema inspection", commandLog.every((args) =>
  !(args[0] === "d1" && args[1] === "migrations" && args[2] === "apply") &&
  !(args[0] === "d1" && args[1] === "execute" && !args.includes("--command"))));
check("preflight lists Worker secret names without requesting values", commandLog.some((args) => args[0] === "secret" && args[1] === "list"));

console.log(failed ? `\\n${failed} failed` : "\\nall Premium production preflight tests passed");
process.exit(failed ? 1 : 0);
