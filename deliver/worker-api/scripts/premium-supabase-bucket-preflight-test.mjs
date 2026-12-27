import { checkSupabaseBuckets, validateBucket, validateSupabaseStorageConfig } from "./premium-supabase-bucket-preflight.mjs";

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
const result = await checkSupabaseBuckets({ url: "https://example.supabase.co", serviceKey: "never-log-this", fetcher });
check("queries both required buckets and accepts correct policy", result.ok && calls.length === 2);
check("uses authenticated read-only GET requests", calls.every((call) => call.init.method === "GET"));
check("sends service-role key only in request headers", calls.every((call) => {
  const headers = new Headers(call.init.headers);
  return headers.get("Authorization") === "Bearer never-log-this" && headers.get("apikey") === "never-log-this";
}));
const unavailable = await checkSupabaseBuckets({ url: "https://example.supabase.co", serviceKey: "secret", fetcher: async () => new Response("no", { status: 404 }) });
check("fails closed if either private bucket is unavailable", !unavailable.ok && unavailable.failures.length === 2);
const network = await checkSupabaseBuckets({ url: "https://example.supabase.co", serviceKey: "secret", fetcher: async () => { throw new Error("secret upstream details"); } });
check("does not expose upstream network error details", !network.ok && network.failures.every((x) => x.endsWith("request_failed") && !x.includes("secret upstream")));

console.log(failed ? `\\n${failed} failed` : "\\nall Supabase bucket preflight tests passed");
process.exit(failed ? 1 : 0);
