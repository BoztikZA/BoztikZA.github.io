// Offline security and integrity tests for private Supabase Premium course/exam storage.
//   npm run test:premium-content-storage
import assert from "node:assert/strict";
import {
  PREMIUM_CONTENT_BUCKET,
  PREMIUM_CONTENT_BUCKET_LIMIT_BYTES,
  inspectPremiumContentStorageReadiness,
  putPrivatePremiumContentObject,
  readPrivatePremiumContentObject,
} from "../src/learning/premium/supabase-content-storage.ts";
import type { Env } from "../src/types.ts";
import { loadExam, putPremiumObject, restorePublishedContentToR2 } from "../src/learning/premium/content.ts";
import { getPublishedWorkbookBytes, putPremiumWorkbookToSupabase } from "../src/learning/premium/storage.ts";

const key = "learning-premium/content/advanced-cybersecurity-ethical-hacking/course-" + "a".repeat(64) + ".json";
const bytes = new TextEncoder().encode(JSON.stringify({ title: "Private course fixture" }));
const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
const env = (extra: Record<string, unknown> = {}) => ({
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-role-secret",
  ...extra,
}) as Env;
const bucket = {
  id: PREMIUM_CONTENT_BUCKET,
  name: PREMIUM_CONTENT_BUCKET,
  public: false,
  file_size_limit: PREMIUM_CONTENT_BUCKET_LIMIT_BYTES,
  allowed_mime_types: ["application/json"],
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

let stored: Uint8Array | null = null;
let calls: string[] = [];
const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  calls.push(method + " " + url);
  const headers = new Headers(init?.headers);
  assert.equal(headers.get("Authorization"), "Bearer test-service-role-secret");
  assert.equal(headers.get("apikey"), "test-service-role-secret");
  assert.equal(headers.get("Cache-Control"), "no-store");
  if (url.endsWith("/storage/v1/bucket/" + PREMIUM_CONTENT_BUCKET)) {
    assert.equal(method, "GET", "bucket inspection must be read-only");
    return json(bucket);
  }
  assert.ok(url.includes("/storage/v1/object/" + PREMIUM_CONTENT_BUCKET + "/"));
  if (method === "POST") {
    assert.equal(headers.get("Content-Type"), "application/json");
    assert.equal(headers.get("x-upsert"), "false", "content-addressed uploads never overwrite another version");
    stored = new Uint8Array(await new Response(init?.body).arrayBuffer());
    return json({ Key: key });
  }
  assert.equal(method, "GET");
  return stored ? new Response(stored, { headers: { "Content-Type": "application/json", "Content-Length": String(stored.byteLength) } }) : new Response(null, { status: 404 });
}) as typeof fetch;

let passed = 0;
const test = async (name: string, fn: () => Promise<void>) => {
  try { await fn(); passed++; console.log("ok  " + name); }
  catch (error) { console.error("FAIL " + name, error); throw error; }
};

await test("readiness accepts the dedicated private JSON bucket", async () => {
  const result = await inspectPremiumContentStorageReadiness(env(), fetcher);
  assert.equal(result.status, "ready");
  assert.equal(result.bucket, PREMIUM_CONTENT_BUCKET);
  assert.equal(result.configured, true);
});

await test("missing secrets fail closed without a network request", async () => {
  const before = calls.length;
  const result = await inspectPremiumContentStorageReadiness(env({ SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "" }), fetcher);
  assert.equal(result.status, "not_configured");
  assert.equal(result.configured, false);
  assert.equal(calls.length, before);
});

await test("public, oversized, or wrong-MIME buckets are rejected", async () => {
  for (const invalid of [
    { ...bucket, public: true },
    { ...bucket, file_size_limit: PREMIUM_CONTENT_BUCKET_LIMIT_BYTES + 1 },
    { ...bucket, allowed_mime_types: ["application/json", "text/html"] },
  ]) {
    const result = await inspectPremiumContentStorageReadiness(env(), (async () => json(invalid)) as typeof fetch);
    assert.equal(result.status, "bucket_invalid");
  }
});

await test("upload is read back and verified before publication can proceed", async () => {
  stored = null;
  calls = [];
  await putPrivatePremiumContentObject(env(), key, bytes, fetcher);
  assert.deepEqual(stored, bytes);
  assert.ok(calls.some((call) => call.startsWith("POST ")));
  assert.ok(calls.some((call) => call.startsWith("GET ") && call.includes("/object/")));
});

await test("private object reads verify exact byte length and SHA-256", async () => {
  const result = await readPrivatePremiumContentObject(env(), key, bytes.byteLength, digest, fetcher);
  assert.deepEqual(result, bytes);
  await assert.rejects(
    () => readPrivatePremiumContentObject(env(), key, bytes.byteLength, "b".repeat(64), fetcher),
    (error: any) => error?.code === "premium_content_integrity_failed",
  );
});

await test("oversized and truncated streams fail closed even without Content-Length", async () => {
  const oversizedFetcher = (async () => new Response(new Uint8Array(bytes.byteLength + 1))) as typeof fetch;
  await assert.rejects(
    () => readPrivatePremiumContentObject(env(), key, bytes.byteLength, digest, oversizedFetcher),
    (error: any) => error?.code === "premium_content_integrity_failed",
  );
  const truncatedFetcher = (async () => new Response(bytes.slice(0, bytes.byteLength - 1))) as typeof fetch;
  await assert.rejects(
    () => readPrivatePremiumContentObject(env(), key, bytes.byteLength, digest, truncatedFetcher),
    (error: any) => error?.code === "premium_content_integrity_failed",
  );
});

await test("invalid object keys cannot escape the Premium content prefix", async () => {
  await assert.rejects(
    () => putPrivatePremiumContentObject(env(), "../private/secret.json", bytes, fetcher),
    (error: any) => error?.code === "premium_content_key_invalid",
  );
});


await test("publication records Supabase as provider and learner-side content reads use the verified private object", async () => {
  stored = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetcher;
  let published: any = null;
  const db = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement: any = {
        bind(...args: unknown[]) { values = args; return statement; },
        async first() { return published; },
        async run() {
          if (/^UPDATE learning_premium_content/i.test(sql)) {
            if (published) published.storage_provider = "r2";
          } else {
            const [course_slug, kind, r2_key, sha256, size_bytes, version, published_at, published_by, storage_provider] = values;
            published = { course_slug, kind, r2_key, sha256, size_bytes, version, published_at, published_by, storage_provider };
          }
          return { meta: { changes: 1 } };
        },
      };
      return statement;
    },
  };
  const r2Objects = new Map<string, Uint8Array>();
  let r2BodyOverride: Uint8Array | null = null;
  const r2 = {
    async put(objectKey: string, value: Uint8Array, options: any) {
      r2Objects.set(objectKey, value.slice());
      return { key: objectKey, size: value.byteLength, customMetadata: options.customMetadata, checksums: { sha256: options.sha256 } };
    },
    async get(objectKey: string) {
      const value = r2Objects.get(objectKey);
      return value ? { size: value.byteLength, body: new Response(r2BodyOverride ?? value).body, arrayBuffer: async () => value.slice().buffer } : null;
    },
  };
  const testEnv = { ...env(), DB: db as any, BUCKET: r2 as any };
  const exam = { passMark: 75, questionsPerAttempt: 1, questions: [{ id: "q1", module: "m01" }] };
  try {
    const row = await putPremiumObject(
      testEnv, "advanced-cybersecurity-ethical-hacking", "exam",
      new TextEncoder().encode(JSON.stringify(exam)), "application/json", "admin:test", "supabase",
    );
    assert.equal(row.storage_provider, "supabase");
    assert.equal(published.storage_provider, "supabase");
    assert.equal(published.r2_key, row.r2_key, "the publication pointer stores the immutable Supabase object key");
    assert.deepEqual(await loadExam(testEnv, "advanced-cybersecurity-ethical-hacking"), exam);
    assert.equal(r2Objects.has(row.r2_key), true, "a verified R2 recovery copy is retained");
    const rollback = await restorePublishedContentToR2(testEnv, published);
    assert.equal(rollback.provider, "r2");
    assert.equal(rollback.alreadyOnR2, false);
    assert.equal(published.storage_provider, "r2", "the provider pointer switches only after the retained R2 bytes pass SHA-256 verification");
    assert.deepEqual(await loadExam(testEnv, "advanced-cybersecurity-ethical-hacking"), exam, "the content remains readable after rollback");
    r2BodyOverride = new Uint8Array(r2Objects.get(row.r2_key)!.byteLength + 1);
    await assert.rejects(
      () => loadExam(testEnv, "advanced-cybersecurity-ethical-hacking"),
      (error: any) => error?.code === "content_updating",
      "legacy R2 content reads reject a body larger than the published size even when object metadata claims the expected size",
    );
    r2BodyOverride = null;
  } finally {
    globalThis.fetch = originalFetch;
  }
});


await test("workbook publication keeps the old D1 pointer until both private Supabase and R2 copies verify", async () => {
  const pdf = new TextEncoder().encode("%PDF-1.7\\nprivate workbook fixture");
  const workbookBucket = {
    id: "premium-workbooks",
    name: "premium-workbooks",
    public: false,
    file_size_limit: 50 * 1024 * 1024,
    allowed_mime_types: ["application/pdf"],
  };
  const workbookEnv = env();
  let workbookStored: Uint8Array | null = null;
  let publishedWorkbook: any = null;
  const r2Backup = new Map<string, Uint8Array>();
  const db = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement: any = {
        bind(...args: unknown[]) { values = args; return statement; },
        async first() { return publishedWorkbook; },
        async run() {
          const [course_slug, r2_key, sha256, size_bytes, version, published_at, published_by] = values;
          publishedWorkbook = { course_slug, kind: "workbook", r2_key, sha256, size_bytes, version, published_at, published_by, storage_provider: "supabase" };
          return { meta: { changes: 1 } };
        },
      };
      return statement;
    },
  };
  const bucket = {
    async put(objectKey: string, value: Uint8Array, options: any) {
      r2Backup.set(objectKey, value.slice());
      return { key: objectKey, size: value.byteLength, customMetadata: options.customMetadata, checksums: { sha256: options.sha256 } };
    },
  };
  let failReadback = false;
  const workbookFetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/storage/v1/bucket/premium-workbooks")) return json(workbookBucket);
    if (method === "POST") {
      workbookStored = new Uint8Array(await new Response(init?.body).arrayBuffer());
      return json({ Key: url });
    }
    if (failReadback) return new Response(null, { status: 503 });
    return workbookStored ? new Response(workbookStored, { headers: { "Content-Type": "application/pdf", "Content-Length": String(workbookStored.byteLength) } }) : new Response(null, { status: 404 });
  }) as typeof fetch;
  const completeEnv = { ...workbookEnv, DB: db as any, BUCKET: bucket as any };
  const row = await putPremiumWorkbookToSupabase(
    completeEnv, "advanced-cybersecurity-ethical-hacking", pdf, "admin:test", workbookFetcher,
  );
  assert.equal(row.storage_provider, "supabase");
  assert.equal(publishedWorkbook.storage_provider, "supabase");
  assert.deepEqual(r2Backup.get(row.r2_key), pdf, "the R2 recovery copy is retained");
  assert.deepEqual(workbookStored, pdf, "the private Supabase object contains the same PDF bytes");

  publishedWorkbook = null;
  workbookStored = null;
  failReadback = true;
  await assert.rejects(
    () => putPremiumWorkbookToSupabase(completeEnv, "advanced-cybersecurity-ethical-hacking", pdf, "admin:test", workbookFetcher),
    (error: any) => error?.code === "workbook_storage_unavailable",
  );
  assert.equal(publishedWorkbook, null, "failed Supabase read-back never advances the D1 publication pointer");
});

await test("legacy R2 workbook reads are bounded by published size", async () => {
  const pdf = new TextEncoder().encode("%PDF-1.7\\nR2 fixture");
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", pdf))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const row = {
    course_slug: "advanced-cybersecurity-ethical-hacking",
    kind: "workbook" as const,
    r2_key: "learning-premium/workbooks/advanced-cybersecurity-ethical-hacking-" + sha + ".pdf",
    sha256: sha, size_bytes: pdf.byteLength, version: 1, published_at: 1, storage_provider: "r2" as const,
  };
  const r2Env = {
    ...env(),
    BUCKET: {
      async get() {
        return {
          size: pdf.byteLength,
          body: new Response(new Uint8Array(pdf.byteLength + 1)).body,
          customMetadata: { sizeBytes: String(pdf.byteLength), sha256: sha },
          checksums: { sha256: await crypto.subtle.digest("SHA-256", pdf) },
        };
      },
    },
  } as unknown as Env;
  await assert.rejects(
    () => getPublishedWorkbookBytes(r2Env, row),
    (error: any) => error?.code === "workbook_updating",
  );
});

console.log(`\\n${passed} Premium private content storage tests passed`);
