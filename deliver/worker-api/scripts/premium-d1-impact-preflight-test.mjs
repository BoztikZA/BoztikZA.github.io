import assert from "node:assert/strict";
import { EXPECTED, main } from "./premium-d1-impact-preflight.mjs";

const ACCOUNT = "bbcd600d6b934ffeea40cb5180405fb9";
const BASELINE_TABLES = [
  "learning_certificates", "learning_progress", "learning_attempts",
  "learning_enrolments",
];

function fixture(overrides = {}) {
  const calls = [];
  const env = { CLOUDFLARE_ACCOUNT_ID: ACCOUNT };
  const runWrangler = (args) => {
    calls.push([...args]);
    if (args[0] === "whoami") return { status: 0, stdout: JSON.stringify({ loggedIn: overrides.loggedIn ?? true, accounts: [{ id: overrides.accountId ?? ACCOUNT }] }) };
    if (args[0] === "d1" && args[1] === "info") return { status: 0, stdout: JSON.stringify({ uuid: overrides.databaseId ?? EXPECTED.databaseId }) };
    if (args[0] === "d1" && args[1] === "execute") {
      const sql = args[args.indexOf("--command") + 1];
      if (overrides.queryFailure === sql) return { status: 1, stdout: "", stderr: "private error" };
      let results;
      if (sql.includes("FROM d1_migrations")) {
        results = (overrides.migrations ?? [EXPECTED.baseline]).map((name) => ({ name }));
      } else if (sql.includes("sqlite_master")) {
        results = (overrides.tables ?? BASELINE_TABLES).map((name) => ({ name }));
      } else {
        results = [{ row_count: overrides.rowCount ?? 7 }];
      }
      return { status: 0, stdout: JSON.stringify([{ success: true, results }]) };
    }
    return { status: 1, stdout: "", stderr: "unexpected command" };
  };
  const output = [];
  const errors = [];
  const code = main({ env, runWrangler, out: (value) => output.push(value), err: (value) => errors.push(value) });
  return { code, calls, output, errors };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log("  ok  " + name);
}

console.log("Premium D1 impact preflight");
test("captures aggregate baseline counts only after account and database identity checks", () => {
  const r = fixture();
  assert.equal(r.code, 0);
  const report = JSON.parse(r.output[0]);
  assert.equal(report.writes, 0);
  assert.equal(report.latestMigration, EXPECTED.baseline);
  assert.equal(report.baselineCounts.learning_certificates.rowCount, 7);
  assert.equal(r.calls[0][0], "whoami");
  assert.equal(r.calls[1][1], "info");
  assert.ok(r.calls.slice(2).every((args) => args.includes("--remote") && args.includes("--json") && args.includes("--command")));
  assert.ok(r.calls.slice(2).every((args) => /^\s*SELECT\b/i.test(args[args.indexOf("--command") + 1])));
});

test("refuses when the expected Cloudflare account is not authenticated", () => {
  const r = fixture({ accountId: "11111111111111111111111111111111" });
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 1, "no D1 request follows an account mismatch");
});

test("refuses when Wrangler does not explicitly report a logged-in state", () => {
  const r = fixture({ loggedIn: false });
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 1, "no D1 request follows an unverified login state");
});

test("refuses when Wrangler resolves a different D1 database", () => {
  const r = fixture({ databaseId: "11111111-1111-1111-1111-111111111111" });
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 2, "no SQL follows a database identity mismatch");
});

test("refuses when the latest migration is not the expected baseline", () => {
  const r = fixture({ migrations: ["0041_learning_lesson_engagement.sql"] });
  assert.equal(r.code, 1);
  assert.ok(r.errors[0].includes("not at the expected pre-Premium baseline"));
});

test("refuses if any Premium migration is already applied", () => {
  const r = fixture({ migrations: [EXPECTED.baseline, "0041_learning_lesson_engagement.sql"] });
  assert.equal(r.code, 1);
  assert.ok(r.errors[0].includes("Premium migration records or tables already exist"));
});

test("refuses if Premium tables exist before the expected migration window", () => {
  const r = fixture({ tables: [...BASELINE_TABLES, "learning_premium_content"] });
  assert.equal(r.code, 1);
});

test("refuses if the existing certificate table is missing", () => {
  const r = fixture({ tables: BASELINE_TABLES.filter((name) => name !== "learning_certificates") });
  assert.equal(r.code, 1);
});

test("fails closed when an aggregate query fails", () => {
  const r = fixture({ queryFailure: "SELECT COUNT(*) AS row_count FROM \"learning_certificates\"" });
  assert.equal(r.code, 1);
  assert.ok(!r.errors.join(" ").includes("private error"));
});

test("refuses missing account configuration before starting Wrangler", () => {
  // An empty environment proves no subprocess starts.
  const calls = [];
  const code = main({ env: {}, runWrangler: (args) => { calls.push(args); return { status: 1, stdout: "" }; }, out() {}, err() {} });
  assert.equal(code, 1);
  assert.equal(calls.length, 0);
});

console.log(`\n${passed} Premium D1 impact tests passed`);
