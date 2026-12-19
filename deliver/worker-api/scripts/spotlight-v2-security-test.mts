// Spotlight 2.0 API security tests against the REAL Worker over a disposable database.
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { TestD1, Bucket } from "./support/test-d1.mts";

let passed = 0;
const test = async (n: string, f: () => Promise<void>) => { try { await f(); passed += 1; console.log("  ok  " + n); } catch (e) { console.error("  FAIL " + n); throw e; } };
const ORIGIN = "https://www.boztik.com";
const db = new TestD1();
const env: any = {
  DB: db, BUCKET: new Bucket(), PUBLIC_ORIGIN: ORIGIN, ALLOWED_ORIGINS: ORIGIN, STORAGE_LIMIT_BYTES: "3221225472", MAX_UPLOAD_BYTES: "94371840",
  MAX_FILES_PER_DELIVERY: "20", SESSION_HOURS: "12", DEFAULT_EXPIRY_HOURS: "24", ABANDONED_UPLOAD_GRACE_HOURS: "6", RATE_LIMIT_PUBLIC_PER_MINUTE: "120",
  LOGIN_MAX_FAILURES: "8", PAGE_ANALYTICS_ALLOWED: "1", ADMIN_USERNAME: "a@example.test", ADMIN_PASSWORD_HASH: "pbkdf2$100000$" + "00".repeat(16) + "$" + "00".repeat(32), AUTH_TOKEN_SALT: "s".repeat(64),
};
const ctx: any = { waitUntil() {}, passThroughOnException() {} };
const call = (method: string, path: string, init: { headers?: Record<string, string>; body?: string } = {}) =>
  worker.fetch(new Request("https://deliver-api.boztik.com" + path, { method, headers: { "CF-Connecting-IP": "203.0.113.9", ...init.headers }, body: init.body }), env, ctx);
const hdr = { "Content-Type": "application/json" };

const ADMIN: Array<[string, string]> = [
  ["GET", "/api/admin/spotlight/featured/slots"], ["POST", "/api/admin/spotlight/featured/slots"], ["DELETE", "/api/admin/spotlight/featured/slots/abc"],
  ["PUT", "/api/admin/spotlight/featured/order"], ["PUT", "/api/admin/spotlight/featured/auto-fill"],
  ["GET", "/api/admin/spotlight/weekly/candidates"], ["PATCH", "/api/admin/spotlight/weekly/candidates/abc"], ["GET", "/api/admin/spotlight/weekly/candidates/abc/image"],
  ["GET", "/api/admin/spotlight/weekly"], ["POST", "/api/admin/spotlight/weekly"], ["PATCH", "/api/admin/spotlight/weekly/abc"],
  ["POST", "/api/admin/spotlight/weekly/abc/approval"], ["POST", "/api/admin/spotlight/weekly/abc/schedule"], ["POST", "/api/admin/spotlight/weekly/abc/publish"],
  ["POST", "/api/admin/spotlight/weekly/abc/cancel"], ["GET", "/api/admin/spotlight/weekly/abc/analytics"],
  ["GET", "/api/admin/spotlight"], ["PUT", "/api/admin/spotlight/featured"],
];

console.log("Spotlight 2.0 — API security");
await test("every admin endpoint refuses anonymous, malformed-token and wrong-scheme requests (401)", async () => {
  for (const [m, p] of ADMIN) {
    for (const headers of [{}, { Authorization: "Bearer nope" }, { Authorization: "Basic YTpi" }, { Authorization: "Bearer " }]) {
      const r = await call(m, p, { headers: { ...hdr, ...headers }, body: m === "GET" || m === "DELETE" ? undefined : "{}" });
      assert.equal(r.status, 401, `${m} ${p} with ${JSON.stringify(headers)} -> ${r.status}`);
    }
  }
});
await test("public endpoints never return personal or private fields", async () => {
  for (const p of ["/api/public/spotlight/featured", "/api/public/spotlight/weekly", "/api/public/spotlight/weekly/archive"]) {
    const r = await call("GET", p); assert.equal(r.status, 200, p);
    assert.doesNotMatch(await r.text(), /contact_email|owner_token|editorial_story|applicant_approval_note|interview_completed|redacted_at|archived_at/, p);
  }
});
await test("weekly slug lookups reject injection-shaped slugs and unknown slugs (404/4xx, no 500)", async () => {
  for (const slug of ["x' OR '1'='1", "../../etc/passwd", "a%00b", "<script>", "UPPER", "a".repeat(300), "unknown-slug-here"]) {
    const r = await call("GET", "/api/public/spotlight/weekly/" + encodeURIComponent(slug));
    assert.ok(r.status >= 400 && r.status < 500, `${slug} -> ${r.status}`);
  }
});
await test("weekly images: unknown slug/kind never serve an object; path traversal rejected", async () => {
  for (const p of ["/weekly/image/nope/editorial", "/weekly/image/nope/main", "/weekly/image/x/..%2F..%2Fsecret", "/weekly/image/nope/other"]) {
    const r = await call("GET", "/api/public/spotlight" + p); assert.ok(r.status >= 400 && r.status < 500, p + " -> " + r.status);
  }
});
await test("event counters: unknown slug and invalid types are rejected, nothing is written", async () => {
  const r1 = await call("POST", "/api/public/spotlight/weekly/nope/event", { headers: { ...hdr, Origin: ORIGIN }, body: JSON.stringify({ type: "view", event_id: "33333333-3333-4333-8333-333333333333" }) });
  assert.equal(r1.status, 200); assert.equal(((await r1.json()) as any).counted, false, "unknown slug counts nothing and reveals nothing");
  const r2 = await call("POST", "/api/public/spotlight/weekly/nope/event", { headers: { ...hdr, Origin: ORIGIN }, body: JSON.stringify({ type: "'; DROP TABLE x;--" }) });
  assert.equal(r2.status, 422);
  const r3 = await call("POST", "/api/public/spotlight/weekly/nope/event", { headers: { ...hdr, Origin: "https://evil.example" }, body: JSON.stringify({ type: "view" }) });
  assert.ok(r3.status >= 400, "foreign origin refused");
  assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_weekly_daily").get() as any).c, 0);
});
await test("support link: POST from a foreign origin is refused; amount rules enforced server-side; only paypal.me/<handle> URLs are produced", async () => {
  const post = (body: unknown, origin: string | null) => call("POST", "/api/public/spotlight/support-link", { headers: { ...hdr, ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify(body) });
  assert.ok((await post({ amount: "5" }, "https://evil.example")).status >= 400, "foreign origin");
  for (const amount of ["0", "0.99", "501", "-5", "1e3", "5.555", "abc", "", null, 7, "5 ", "$5", { a: 1 }, ["5"]]) {
    const r = await post({ amount }, ORIGIN);
    if (amount === "5 " || amount === 7) { assert.equal(r.status, 200, JSON.stringify(amount)); continue; } // trimmed / numeric inputs are valid amounts
    assert.ok(r.status >= 400 && r.status < 500, `${JSON.stringify(amount)} -> ${r.status}`);
  }
  for (const amount of ["2", "5", "10", "7.50", "500", "1"]) {
    const r = await post({ amount }, ORIGIN); assert.equal(r.status, 200, amount);
    const data = await r.json() as any; assert.match(data.url, /^https:\/\/paypal\.me\/angry5p1c3\/\d+(\.\d\d)?USD$/); assert.equal(data.currency, "USD"); assert.equal(data.recurring, false);
  }
});
await test("support endpoint stores nothing and never claims a payment", async () => {
  const before = (db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[]).length;
  const r = await call("GET", "/api/public/spotlight/support-link?amount=5");
  const text = await r.text(); assert.doesNotMatch(text, /received|paid|thank/i);
  assert.equal((db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[]).length, before);
});
await test("public weekly/support endpoints are rate limited (429 after the burst)", async () => {
  let limited = false;
  for (let i = 0; i < 400 && !limited; i += 1) limited = (await call("GET", "/api/public/spotlight/support-link?amount=5", { headers: { "CF-Connecting-IP": "198.51.100.77" } })).status === 429;
  assert.ok(limited, "a flood from one address must hit the limiter");
});
await test("CORS: admin routes answer preflight only for the site's own origins", async () => {
  const ok = await call("OPTIONS", "/api/admin/spotlight/weekly", { headers: { Origin: ORIGIN, "Access-Control-Request-Method": "POST" } });
  const bad = await call("OPTIONS", "/api/admin/spotlight/weekly", { headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" } });
  assert.notEqual(bad.headers.get("access-control-allow-origin"), "https://evil.example");
  assert.ok(ok.status < 300 || ok.status === 204);
});
console.log(`${passed} spotlight v2 security tests passed`);
