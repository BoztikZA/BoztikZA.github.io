#!/usr/bin/env node
/**
 * Read-only production check of both private Premium Supabase Storage buckets.
 * Never uploads, changes bucket policy, lists objects, or prints credentials.
 */
const BUCKETS = Object.freeze([
  {
    name: "premium-course-content",
    fileSizeLimit: 3 * 1024 * 1024,
    mimeTypes: ["application/json"],
    description: "private JSON content bucket capped at 3 MiB",
  },
  {
    name: "premium-workbooks",
    minFileSizeLimit: 10 * 1024 * 1024,
    mimeTypes: ["application/pdf"],
    description: "private PDF workbook bucket allowing at least 10 MiB",
  },
]);

export function validateSupabaseStorageConfig({ url, serviceKey }) {
  if (typeof url !== "string" || !url.trim() || typeof serviceKey !== "string" || !serviceKey.trim()) {
    return { ok: false, code: "storage_credentials_missing" };
  }
  let parsed;
  try { parsed = new URL(url.trim()); } catch {
    return { ok: false, code: "storage_url_invalid" };
  }
  if (parsed.protocol !== "https:" || !parsed.hostname.toLowerCase().endsWith(".supabase.co") ||
      parsed.username || parsed.password || parsed.search || parsed.hash ||
      (parsed.pathname !== "/" && parsed.pathname !== "")) {
    return { ok: false, code: "storage_url_invalid" };
  }
  return { ok: true, baseUrl: parsed.origin, serviceKey: serviceKey.trim() };
}

/**
 * Legacy Supabase service-role keys are JWTs. Verify the role claim locally
 * before calling Storage so an anon JWT cannot masquerade as a service key.
 * Never log or return the token or any other JWT claims.
 */
export function validateLegacyServiceRoleJwt(serviceKey) {
  if (!serviceKey.startsWith("eyJ")) return { ok: true };
  const parts = serviceKey.split(".");
  if (parts.length !== 3) return { ok: false, code: "legacy_jwt_malformed" };
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (payload?.role !== "service_role") return { ok: false, code: "legacy_jwt_role_mismatch" };
    if (typeof payload.exp === "number" && payload.exp <= Math.floor(Date.now() / 1000)) {
      return { ok: false, code: "legacy_jwt_expired" };
    }
    return { ok: true };
  } catch {
    return { ok: false, code: "legacy_jwt_malformed" };
  }
}

export function validateBucket(bucket, expected) {
  if (!bucket || typeof bucket !== "object" || Array.isArray(bucket)) return false;
  if (bucket.id !== expected.name || bucket.name !== expected.name || bucket.public !== false) return false;
  if (!Number.isSafeInteger(bucket.file_size_limit)) return false;
  if (expected.fileSizeLimit !== undefined && bucket.file_size_limit !== expected.fileSizeLimit) return false;
  if (expected.minFileSizeLimit !== undefined && bucket.file_size_limit < expected.minFileSizeLimit) return false;
  return Array.isArray(bucket.allowed_mime_types) &&
    bucket.allowed_mime_types.length === expected.mimeTypes.length &&
    expected.mimeTypes.every((mime, index) => bucket.allowed_mime_types[index] === mime);
}

/**
 * Supabase returns structured JSON errors for Storage API failures. Keep only
 * bounded code/message fields, redact the configured credential, and never
 * print raw response bodies or request headers.
 */
export async function describeStorageHttpFailure(response, serviceKey) {
  let payload;
  try {
    payload = await response.clone().json();
  } catch {
    return `unavailable_http_${response.status}`;
  }
  const rawCode = typeof payload?.code === "string" ? payload.code :
    typeof payload?.error === "string" ? payload.error : "";
  const code = rawCode.replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 48);
  const rawMessage = typeof payload?.message === "string" ? payload.message :
    typeof payload?.msg === "string" ? payload.msg : "";
  const safeMessage = rawMessage
    .replaceAll(serviceKey, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\x20-\x7E]/g, "")
    .trim()
    .slice(0, 160);
  const details = [code, safeMessage].filter(Boolean).join(": ");
  return `unavailable_http_${response.status}${details ? ` (${details})` : ""}`;
}

export async function checkSupabaseBuckets({ url, serviceKey, fetcher = fetch }) {
  const config = validateSupabaseStorageConfig({ url, serviceKey });
  if (!config.ok) return { ok: false, failures: [config.code] };
  const jwtCheck = validateLegacyServiceRoleJwt(config.serviceKey);
  if (!jwtCheck.ok) return { ok: false, failures: [jwtCheck.code] };
  const failures = [];
  for (const expected of BUCKETS) {
    let response;
    try {
      // Supabase's new sb_secret_* keys are opaque API keys, not JWTs.
      // Send them via apikey only; Bearer causes JWT validation failures.
      // Retain Bearer for legacy JWT-based service_role keys.
      const headers = {
        apikey: config.serviceKey,
        "Cache-Control": "no-store",
      };
      if (!config.serviceKey.startsWith("sb_secret_")) {
        headers.Authorization = `Bearer ${config.serviceKey}`;
      }
      response = await fetcher(`${config.baseUrl}/storage/v1/bucket/${expected.name}`, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      failures.push(`${expected.name}: request_failed`);
      continue;
    }
    if (!response.ok) {
      failures.push(`${expected.name}: ${await describeStorageHttpFailure(response, config.serviceKey)}`);
      continue;
    }
    let bucket;
    try { bucket = await response.json(); } catch {
      failures.push(`${expected.name}: invalid_response`);
      continue;
    }
    if (!validateBucket(bucket, expected)) failures.push(`${expected.name}: policy_mismatch`);
  }
  return { ok: failures.length === 0, failures };
}

async function main() {
  const result = await checkSupabaseBuckets({
    url: process.env.SUPABASE_URL,
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  });
  if (!result.ok) {
    console.error("REFUSED: private Premium Supabase Storage preflight failed:");
    for (const failure of result.failures) console.error(` - ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log("Private Premium Supabase Storage preflight passed: both buckets are private and have the required size and MIME policies. No objects or credentials were read or changed.");
}

if (import.meta.url === new URL(process.argv[1] || "", "file:").href) {
  await main();
}
