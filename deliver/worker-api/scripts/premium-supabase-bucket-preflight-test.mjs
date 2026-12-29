import { checkSupabaseBuckets, describeStorageHttpFailure, validateBucket, validateLegacyServiceRoleJwt, validateSupabaseStorageConfig } from "./premium-supabase-bucket-preflight.mjs";

let failed = 0;
const check = (name, ok) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (!ok) failed += 1;
};
const course = {
  id: "premium-course-content", name: "premium-course-content", public: false,
  file_size_limit: 3 * 1024 * 1024, allowed_mime_types: ["application/json"],
};
const workbook = {
  id: "premium-workbooks", name: "premium-workbooks", public: false,
  file_size_limit: 50 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
};
check("accepts the exact private course-content bucket policy", validateBucket(course, {
  name: "premium-course-content", fileSizeLimit: 3 * 1024 * 1024, mimeTypes: ["application/json"],
}));
check("accepts the private workbook bucket at or above the 10 MiB app limit", validateBucket(workbook, {
  name: "premium-workbooks", minFileSizeLimit: 10 * 1024 * 1024, mimeTypes: ["application/pdf"],
}));
check("rejects public course-content bucket", !validateBucket({ ...course, public: true }, {
  name: "premium-course-content", fileSizeLimit: 3 * 1024 * 1024, mimeTypes: ["application/json"],
}));
check("rejects course-content bucket with an oversized configured limit", !validateBucket({ ...course, file_size_limit: 4 * 1024 * 1024 }, {
  name: "premium-course-content", fileSizeLimit: 3 * 1024 * 1024, mimeTypes: ["application/json"],
}));
check("rejects additional content MIME types", !validateBucket({ ...course, allowed_mime_types: ["application/json", "text/plain"] }, {
  name: "premium-course-content", fileSizeLimit: 3 * 1024 * 1024, mimeTypes: ["application/json"],
}));
check("rejects workbook bucket below the 10 MiB application cap", !validateBucket({ ...workbook, file_size_limit: 5 * 1024 * 1024 }, {
  name: "premium-workbooks", minFileSizeLimit: 10 * 1024 * 1024, mimeTypes: ["application/pdf"],
}));
check("rejects non-HTTPS or non-Supabase URLs", !validateSupabaseStorageConfig({ url: "http://example.com", serviceKey: "secret" }).ok);
check("rejects missing service-role credentials", !validateSupabaseStorageConfig({ url: "https://example.supabase.co", serviceKey: "" }).ok);

const calls = [];
const fetcher = async (url, init) => {
  calls.push({ url: String(url), init });
  const body = String(url).includes("premium-course-content") ? course : workbook;
  return new Response(JSON.stringify(body), { status: 200 });
};
const result = await checkSupabaseBuckets({ url: "https://example.supabase.co", serviceKey: "sb_secret_test_key", fetcher });
check("queries both required buckets and accepts correct policy", result.ok && calls.length === 2);
check("uses authenticated read-only GET requests", calls.every((call) => call.init.method === "GET"));
check("sends new Supabase secret keys through apikey only", calls.every((call) => {
  const headers = new Headers(call.init.headers);
  return headers.get("apikey") === "sb_secret_test_key" && !headers.has("Authorization");
}));

const makeJwt = (payload) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.signature`;
const validLegacyJwt = makeJwt({ role: "service_role", exp: Math.floor(Date.now() / 1000) + 3600 });
check("accepts a non-expired legacy service_role JWT", validateLegacyServiceRoleJwt(validLegacyJwt).ok);
check("rejects a legacy anon JWT before making Storage requests",
  validateLegacyServiceRoleJwt(makeJwt({ role: "anon", exp: Math.floor(Date.now() / 1000) + 3600 })).code === "legacy_jwt_role_mismatch");
check("rejects an expired legacy service-role JWT",
  validateLegacyServiceRoleJwt(makeJwt({ role: "service_role", exp: 1 })).code === "legacy_jwt_expired");
check("rejects malformed legacy JWTs",
  validateLegacyServiceRoleJwt("eyJnot-a-jwt").code === "legacy_jwt_malformed");

const legacyCalls = [];
const legacyFetcher = async (url, init) => {
  legacyCalls.push({ url: String(url), init });
  const body = String(url).includes("premium-course-content") ? course : workbook;
  return new Response(JSON.stringify(body), { status: 200 });
};
const legacyResult = await checkSupabaseBuckets({
  url: "https://example.supabase.co",
  serviceKey: validLegacyJwt,
  fetcher: legacyFetcher,
});
check("retains Bearer authentication for legacy service-role JWTs", legacyResult.ok && legacyCalls.every((call) => {
  const headers = new Headers(call.init.headers);
  return headers.get("apikey") === validLegacyJwt &&
    headers.get("Authorization") === `Bearer ${validLegacyJwt}`;
}));

const unavailable = await checkSupabaseBuckets({ url: "https://example.supabase.co", serviceKey: "sb_secret_test", fetcher: async () => new Response("no", { status: 404 }) });
check("fails closed if either private bucket is unavailable", !unavailable.ok && unavailable.failures.length === 2);
const network = await checkSupabaseBuckets({ url: "https://example.supabase.co", serviceKey: "sb_secret_test", fetcher: async () => { throw new Error("secret upstream details"); } });
check("does not expose upstream network error details", !network.ok && network.failures.every((x) => x.endsWith("request_failed") && !x.includes("secret upstream")));

const diagnostic = await describeStorageHttpFailure(
  new Response(JSON.stringify({ statusCode: 400, error: "InvalidRequest", message: "Key sb_secret_do_not_log is invalid. Contact https://example.test/support" }), { status: 400 }),
  "sb_secret_do_not_log",
);
check("reports bounded Supabase error details while redacting credentials and URLs",
  diagnostic.includes("unavailable_http_400") &&
  diagnostic.includes("InvalidRequest") &&
  diagnostic.includes("[redacted]") &&
  !diagnostic.includes("sb_secret_do_not_log") &&
  !diagnostic.includes("example.test"));

console.log(failed ? `\\n${failed} failed` : "\\nall Supabase bucket preflight tests passed");
process.exit(failed ? 1 : 0);
