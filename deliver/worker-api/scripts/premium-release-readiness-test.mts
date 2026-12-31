// Offline regression tests for the aggregated, read-only Premium release preflight.
//   npm run test:premium-release-readiness
import assert from "node:assert/strict";
import { inspectPremiumReleaseReadiness } from "../src/learning/premium/release-readiness.ts";
import { PREMIUM_MIGRATIONS } from "../src/learning/premium/database-readiness.ts";
import { PREMIUM_CONTENT_BUCKET, PREMIUM_CONTENT_BUCKET_LIMIT_BYTES } from "../src/learning/premium/supabase-content-storage.ts";
import { PREMIUM_WORKBOOK_BUCKET } from "../src/learning/premium/storage.ts";
import { SqliteD1 } from "./lib/sqlite-d1.mts";

const COURSE = "advanced-cybersecurity-ethical-hacking";
const makeDb = (complete = true) => {
  const db = new SqliteD1();
  db.raw.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT DEFAULT CURRENT_TIMESTAMP)");
  const migration = db.raw.prepare("INSERT INTO d1_migrations (name) VALUES (?)");
  for (const name of PREMIUM_MIGRATIONS) migration.run(name);
  const insert = db.raw.prepare(
    "INSERT INTO learning_premium_content (course_slug, kind, r2_key, sha256, size_bytes, version, published_at, published_by, storage_provider) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const kind of (complete ? ["course", "exam", "workbook"] : ["course", "exam"])) {
    const sha = kind === "course" ? "a".repeat(64) : kind === "exam" ? "b".repeat(64) : "c".repeat(64);
    const key = kind === "workbook"
      ? `learning-premium/workbooks/${COURSE}-${sha}.pdf`
      : `learning-premium/content/${COURSE}/${kind}-${sha}.json`;
    insert.run(COURSE, kind, key, sha, 1024, 1, 1780000000, "admin:test", "supabase");
  }
  return db;
};

const validWorkbookBucket = {
  id: PREMIUM_WORKBOOK_BUCKET, name: PREMIUM_WORKBOOK_BUCKET, public: false,
  file_size_limit: 50 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
};
const validContentBucket = {
  id: PREMIUM_CONTENT_BUCKET, name: PREMIUM_CONTENT_BUCKET, public: false,
  file_size_limit: PREMIUM_CONTENT_BUCKET_LIMIT_BYTES, allowed_mime_types: ["application/json"],
};
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const bucketFetcher = (overrides: { workbook?: unknown; content?: unknown; failWorkbook?: boolean } = {}) =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(init?.method, "GET", "readiness must only make GET requests");
    const url = String(input);
    if (url.endsWith("/storage/v1/bucket/" + PREMIUM_WORKBOOK_BUCKET)) {
      if (overrides.failWorkbook) throw new Error("upstream secret diagnostic");
      return response(overrides.workbook ?? validWorkbookBucket);
    }
    if (url.endsWith("/storage/v1/bucket/" + PREMIUM_CONTENT_BUCKET)) {
      return response(overrides.content ?? validContentBucket);
    }
    throw new Error("unexpected outbound request");
  }) as typeof fetch;

const configuredEnv = (db: SqliteD1, overrides: Record<string, unknown> = {}) => ({
  DB: db as any,
  SUPABASE_URL: "https://project.example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "private-service-role-secret",
  PAYPAL_CLIENT_ID: "private-paypal-client-id",
  PAYPAL_CLIENT_SECRET: "private-paypal-client-secret",
  PAYPAL_WEBHOOK_ID: "private-paypal-webhook-id",
  PAYPAL_ENV: "sandbox",
  LEARNING_PREMIUM_ENABLED: "1",
  ...overrides,
}) as any;

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log("  ok  " + name); }
  catch (cause) { console.error("  FAIL " + name, cause); throw cause; }
}

console.log("Premium aggregated release readiness");
await test("complete isolated setup reports ready without writes or secret disclosure", async () => {
  const db = makeDb();
  const before = db.raw.prepare("SELECT COUNT(*) AS n FROM learning_premium_content").get() as { n: number };
  const result = await inspectPremiumReleaseReadiness(configuredEnv(db), bucketFetcher());
  const after = db.raw.prepare("SELECT COUNT(*) AS n FROM learning_premium_content").get() as { n: number };
  assert.equal(result.status, "ready");
  assert.equal(result.ready, true);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.database.ready, true);
  assert.equal(result.storage.workbook.status, "ready");
  assert.equal(result.storage.courseContent.status, "ready");
  assert.equal(result.publication.courses.find((course) => course.slug === COURSE)?.checkoutReady, true);
  assert.equal(result.payments.environment, "sandbox");
  assert.equal(result.payments.livePaymentsAuthorised, false);
  assert.equal(result.payments.livePaymentsRequireSeparateExplicitApproval, true);
  assert.equal(result.launchApproval.status, "blocked");
  assert.equal(result.launchApproval.authorized, false);
  assert.ok(result.launchApproval.blockingGateCount >= 6);
  assert.equal(result.launchApproval.gates.find((gate) => gate.id === "isolated_restore_rehearsal")?.status, "partial");
  assert.equal(result.launchApproval.gates.find((gate) => gate.id === "application_security_review")?.status, "partial");
  assert.equal(result.launchApproval.gates.find((gate) => gate.id === "identity_entitlement_verification")?.status, "partial");
  assert.equal(result.launchApproval.gates.find((gate) => gate.id === "functional_integration_testing")?.status, "partial");
  assert.equal(result.launchApproval.gates.find((gate) => gate.id === "device_performance_testing")?.status, "partial");
  assert.equal(result.launchApproval.gates.find((gate) => gate.id === "storage_delivery_verification")?.status, "partial");
  assert.equal(result.launchApproval.gates.find((gate) => gate.id === "runtime_configuration_preflight")?.status, "partial");
  assert.equal(result.launchApproval.gates.find((gate) => gate.id === "observability_alerting")?.status, "partial");
  assert.equal(result.launchApproval.gates.find((gate) => gate.id === "paypal_sandbox_acceptance")?.status, "partial");
  assert.equal(result.launchApproval.gates.find((gate) => gate.id === "independent_cybersecurity_sme_review")?.status, "waived_by_owner");
  assert.ok(result.launchApproval.gates.every((gate) => gate.status !== "completed"));
  assert.deepEqual(result.launchApproval.gates.map((gate) => gate.gateId), [
    "G02", "G03", "G04", "G05", "G06", "G07", "G08", "G09",
    "G10", "G11", "G12", "G13", "G14", "G15", "G16", "G17",
    "G18", "G19", "G20", "G21", "G22", "G23", "G24", "G25",
  ]);
  assert.equal(result.launchApproval.gates.length, 24);
  assert.equal(result.launchApproval.pendingGateCount, 12);
  assert.equal(result.launchApproval.partialGateCount, 9);
  assert.equal(result.launchApproval.notAuthorizedGateCount, 1);
  assert.equal(result.launchApproval.waivedGateCount, 2);
  assert.equal(result.launchApproval.blockingGateCount, 22);
  assert.equal(result.launchApproval.gates.find((gate) => gate.gateId === "G24")?.status, "not_authorized");
  assert.ok(result.launchApproval.gates.every((gate) =>
    typeof gate.title === "string" && gate.title.length > 0 &&
    typeof gate.requiredEvidence === "string" && gate.requiredEvidence.length > 0
  ));
  assert.equal(result.launchApproval.authorized, false, "technical preflight must never authorize launch");
  assert.equal(after.n, before.n, "preflight must not write to D1");
  const serialized = JSON.stringify(result);
  for (const secret of ["private-service-role-secret", "private-paypal-client-secret", "private-paypal-webhook-id"]) {
    assert.ok(!serialized.includes(secret), "response must not contain credentials");
  }
});

await test("missing Premium switch or PayPal credentials blocks checkout and lists names only", async () => {
  const result = await inspectPremiumReleaseReadiness(
    configuredEnv(makeDb(), { LEARNING_PREMIUM_ENABLED: "0", PAYPAL_CLIENT_SECRET: "", PAYPAL_WEBHOOK_ID: "" }),
    bucketFetcher(),
  );
  assert.equal(result.status, "blocked");
  assert.ok(result.blockers.includes("premium_payments_not_enabled"));
  assert.ok(result.payments.missingConfiguration.includes("LEARNING_PREMIUM_ENABLED=1"));
  assert.ok(result.payments.missingConfiguration.includes("PAYPAL_CLIENT_SECRET"));
  assert.ok(result.payments.missingConfiguration.includes("PAYPAL_WEBHOOK_ID"));
  assert.ok(!JSON.stringify(result).includes("private-paypal-client-id"));
});

await test("missing workbook publication blocks the purchasable course", async () => {
  const result = await inspectPremiumReleaseReadiness(configuredEnv(makeDb(false)), bucketFetcher());
  const course = result.publication.courses.find((item) => item.slug === COURSE)!;
  assert.equal(result.status, "blocked");
  assert.equal(course.publicationComplete, false);
  assert.equal(course.assets.workbook.published, false);
  assert.equal(course.checkoutReady, false);
  assert.ok(result.blockers.includes("premium_course_assets_incomplete:" + COURSE));
});

await test("public workbook bucket fails closed", async () => {
  const result = await inspectPremiumReleaseReadiness(
    configuredEnv(makeDb()),
    bucketFetcher({ workbook: { ...validWorkbookBucket, public: true } }),
  );
  assert.equal(result.status, "blocked");
  assert.equal(result.storage.workbook.status, "bucket_invalid");
  assert.ok(result.blockers.includes("premium_workbook_storage_not_ready"));
});

await test("unavailable database blocks and publication inventory is not queried", async () => {
  const db = new SqliteD1({ migrations: false });
  const result = await inspectPremiumReleaseReadiness(configuredEnv(db), bucketFetcher());
  assert.equal(result.status, "blocked");
  assert.equal(result.database.status, "unavailable");
  assert.equal(result.publication.status, "not_checked");
  assert.ok(result.blockers.includes("premium_database_not_ready"));
});

await test("upstream errors are reduced to bounded blocker codes", async () => {
  const result = await inspectPremiumReleaseReadiness(configuredEnv(makeDb()), bucketFetcher({ failWorkbook: true }));
  assert.equal(result.status, "blocked");
  assert.equal(result.storage.workbook.status, "bucket_unavailable");
  assert.ok(!JSON.stringify(result).includes("upstream secret diagnostic"));
});

console.log(`\\n${passed} Premium release-readiness tests passed`);
