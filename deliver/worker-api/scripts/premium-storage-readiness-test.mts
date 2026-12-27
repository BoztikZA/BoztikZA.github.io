// Offline tests for the read-only Premium Supabase storage preflight.
//   npx tsx scripts/premium-storage-readiness-test.mts
import { inspectPremiumStorageReadiness, PREMIUM_WORKBOOK_BUCKET } from "../src/learning/premium/storage.ts";
import type { Env } from "../src/types.ts";

let failed = 0;
const check = (name: string, ok: boolean) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (!ok) failed += 1;
};
const env = (overrides: Record<string, unknown> = {}) => ({
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-role-secret",
  ...overrides,
}) as Env;
const validBucket = {
  id: PREMIUM_WORKBOOK_BUCKET,
  name: PREMIUM_WORKBOOK_BUCKET,
  public: false,
  file_size_limit: 50 * 1024 * 1024,
  allowed_mime_types: ["application/pdf"],
};
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let calls = 0;
const validFetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
  calls += 1;
  check("preflight uses authenticated read-only GET", init?.method === "GET");
  check("preflight targets only the dedicated bucket", String(input).endsWith("/storage/v1/bucket/" + PREMIUM_WORKBOOK_BUCKET));
  const headers = new Headers(init?.headers);
  check("service-role credential is sent only as server-side request headers", headers.get("Authorization") === "Bearer test-service-role-secret" && headers.get("apikey") === "test-service-role-secret");
  return response(validBucket);
}) as typeof fetch;

const missing = await inspectPremiumStorageReadiness(env({ SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "" }), validFetcher);
check("missing secrets report not_configured", missing.status === "not_configured" && missing.configured === false && calls === 0);
const invalid = await inspectPremiumStorageReadiness(env({ SUPABASE_URL: "http://example.supabase.co" }), validFetcher);
check("non-HTTPS configuration is rejected without a request", invalid.status === "invalid_configuration" && calls === 0);
const ready = await inspectPremiumStorageReadiness(env(), validFetcher);
check("correct private PDF bucket reports ready", ready.status === "ready" && ready.configured && ready.detailCode === null);

const missingBucket = await inspectPremiumStorageReadiness(env(), (async () => response({ message: "not found" }, 404)) as typeof fetch);
check("missing bucket reports bucket_unavailable", missingBucket.status === "bucket_unavailable");
const publicBucket = await inspectPremiumStorageReadiness(env(), (async () => response({ ...validBucket, public: true })) as typeof fetch);
check("public bucket fails closed", publicBucket.status === "bucket_invalid");
const wrongLimit = await inspectPremiumStorageReadiness(env(), (async () => response({ ...validBucket, file_size_limit: 5 * 1024 * 1024 })) as typeof fetch);
check("bucket limits below the Worker application cap fail closed", wrongLimit.status === "bucket_invalid");
const wrongMime = await inspectPremiumStorageReadiness(env(), (async () => response({ ...validBucket, allowed_mime_types: ["application/pdf", "image/png"] })) as typeof fetch);
check("additional MIME types fail closed", wrongMime.status === "bucket_invalid");
const unavailable = await inspectPremiumStorageReadiness(env(), (async () => { throw new Error("network details must not escape"); }) as typeof fetch);
check("network failures report bounded unavailable status", unavailable.status === "bucket_unavailable" && unavailable.detailCode === "premium_storage_bucket_unavailable");

console.log(failed ? `\\n${failed} failed` : "\\nall Premium storage readiness tests passed");
process.exit(failed ? 1 : 0);
