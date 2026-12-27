// Private Supabase Storage adapter for Premium course and exam JSON.
// This module is intentionally independent of content.ts to avoid storage/content import cycles.
import type { Env } from "../../types";
import { HttpError } from "../../types";
import { bytesToHex } from "../../lib/ids";

export const PREMIUM_CONTENT_BUCKET = "premium-course-content";
export const PREMIUM_CONTENT_BUCKET_LIMIT_BYTES = 3 * 1024 * 1024;
type Fetcher = typeof fetch;

function config(env: Env): { baseUrl: string; serviceKey: string } {
  const rawUrl = env.SUPABASE_URL?.trim() ?? "";
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  if (!rawUrl || !serviceKey) {
    throw new HttpError(503, "premium_storage_not_configured", "Private Premium content storage is not configured. No published content was changed.");
  }
  let url: URL;
  try { url = new URL(rawUrl); } catch {
    throw new HttpError(503, "premium_storage_config_invalid", "Private Premium content storage configuration is invalid.");
  }
  if (url.protocol !== "https:" || !url.hostname.toLowerCase().endsWith(".supabase.co") ||
      url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new HttpError(503, "premium_storage_config_invalid", "Private Premium content storage configuration is invalid.");
  }
  return { baseUrl: url.origin, serviceKey };
}

function headers(serviceKey: string): HeadersInit {
  return { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey, "Cache-Control": "no-store" };
}

function objectUrl(baseUrl: string, key: string): string {
  const encoded = key.split("/").map((part) => encodeURIComponent(part)).join("/");
  return `${baseUrl}/storage/v1/object/${PREMIUM_CONTENT_BUCKET}/${encoded}`;
}

function assertKey(key: string): void {
  if (!/^learning-premium\/content\/[a-z0-9-]+\/(?:course|exam)-[a-f0-9]{64}\.json$/.test(key) || key.includes("..")) {
    throw new HttpError(400, "premium_content_key_invalid", "The Premium content storage key is invalid.");
  }
}

async function sha256(bytes: Uint8Array): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

export async function assertPrivatePremiumContentBucket(env: Env, fetcher: Fetcher = fetch): Promise<void> {
  const { baseUrl, serviceKey } = config(env);
  let response: Response;
  try {
    response = await fetcher(`${baseUrl}/storage/v1/bucket/${PREMIUM_CONTENT_BUCKET}`, {
      method: "GET", headers: headers(serviceKey), signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new HttpError(503, "premium_content_bucket_unavailable", "The private Premium content bucket could not be verified.");
  }
  if (!response.ok) {
    throw new HttpError(503, "premium_content_bucket_unavailable", "The private Premium content bucket is unavailable or has not been created.");
  }
  let bucket: unknown;
  try { bucket = await response.json(); } catch {
    throw new HttpError(503, "premium_content_bucket_invalid", "The Premium content bucket configuration could not be verified.");
  }
  const value = bucket as { id?: unknown; name?: unknown; public?: unknown; file_size_limit?: unknown; allowed_mime_types?: unknown };
  const mime = Array.isArray(value.allowed_mime_types) ? value.allowed_mime_types : [];
  if (value.id !== PREMIUM_CONTENT_BUCKET || value.name !== PREMIUM_CONTENT_BUCKET || value.public !== false ||
      value.file_size_limit !== PREMIUM_CONTENT_BUCKET_LIMIT_BYTES || mime.length !== 1 || mime[0] !== "application/json") {
    throw new HttpError(503, "premium_content_bucket_invalid", "The Premium content bucket must be private, limited to 3 MiB, and restricted to JSON files.");
  }
}

export async function inspectPremiumContentStorageReadiness(env: Env, fetcher: Fetcher = fetch) {
  try {
    await assertPrivatePremiumContentBucket(env, fetcher);
    return { bucket: PREMIUM_CONTENT_BUCKET, status: "ready" as const, configured: true, detailCode: null };
  } catch (cause) {
    const code = cause instanceof HttpError ? cause.code : "premium_content_bucket_unavailable";
    return {
      bucket: PREMIUM_CONTENT_BUCKET,
      status: code === "premium_storage_not_configured" ? "not_configured" as const :
        code === "premium_storage_config_invalid" ? "invalid_configuration" as const :
        code === "premium_content_bucket_invalid" ? "bucket_invalid" as const : "bucket_unavailable" as const,
      configured: code !== "premium_storage_not_configured" && code !== "premium_storage_config_invalid",
      detailCode: code,
    };
  }
}

export async function putPrivatePremiumContentObject(
  env: Env, key: string, bytes: Uint8Array, fetcher: Fetcher = fetch,
): Promise<void> {
  assertKey(key);
  if (bytes.byteLength < 1 || bytes.byteLength > PREMIUM_CONTENT_BUCKET_LIMIT_BYTES) {
    throw new HttpError(413, "premium_content_too_large", "Premium course and exam JSON must be between 1 byte and 3 MiB.");
  }
  await assertPrivatePremiumContentBucket(env, fetcher);
  const { baseUrl, serviceKey } = config(env);
  const expected = await sha256(bytes);
  let response: Response;
  try {
    response = await fetcher(objectUrl(baseUrl, key), {
      method: "POST",
      headers: { ...headers(serviceKey), "Content-Type": "application/json", "x-upsert": "false" },
      body: bytes,
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new HttpError(503, "premium_content_upload_failed", "The Premium content file could not be uploaded. The existing published version remains active.");
  }
  // A digest-addressed retry may encounter an object from an earlier successful upload.
  // Verify it by downloading; never assume a conflict response proves the bytes are correct.
  if (!response.ok && response.status !== 409) {
    throw new HttpError(503, "premium_content_upload_failed", "The Premium content file could not be uploaded. The existing published version remains active.");
  }
  const verified = await readPrivatePremiumContentObject(env, key, bytes.byteLength, expected, fetcher);
  if (verified.byteLength !== bytes.byteLength || await sha256(verified) !== expected) {
    throw new HttpError(503, "premium_content_verification_failed", "The uploaded Premium content failed read-back verification. The existing published version remains active.");
  }
}

async function readBoundedPremiumContentBody(response: Response, expectedBytes: number): Promise<Uint8Array> {
  if (!response.body) {
    throw new HttpError(503, "premium_content_integrity_failed", "The stored Premium content was empty or incomplete.");
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(expectedBytes);
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (!part.value) continue;
      if (part.value.byteLength > expectedBytes - total ||
          total + part.value.byteLength > PREMIUM_CONTENT_BUCKET_LIMIT_BYTES) {
        try { await reader.cancel(); } catch { /* The size limit has already been enforced. */ }
        throw new HttpError(503, "premium_content_integrity_failed", "The stored Premium content exceeded its published size.");
      }
      bytes.set(part.value, total);
      total += part.value.byteLength;
    }
  } catch (cause) {
    if (cause instanceof HttpError) throw cause;
    throw new HttpError(503, "premium_content_integrity_failed", "The stored Premium content could not be read safely.");
  } finally {
    try { reader.releaseLock(); } catch { /* Ignore a stream that has already closed. */ }
  }
  if (total !== expectedBytes) {
    throw new HttpError(503, "premium_content_integrity_failed", "The stored Premium content was incomplete.");
  }
  return bytes;
}

export async function readPrivatePremiumContentObject(
  env: Env, key: string, expectedBytes: number, expectedSha256: string, fetcher: Fetcher = fetch,
): Promise<Uint8Array> {
  assertKey(key);
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > PREMIUM_CONTENT_BUCKET_LIMIT_BYTES ||
      !/^[a-f0-9]{64}$/.test(expectedSha256)) {
    throw new HttpError(503, "premium_content_metadata_invalid", "The published Premium content metadata is invalid.");
  }
  // Do not fetch bucket metadata on every learner request. The read-only readiness
  // endpoint checks bucket policy; each content read itself remains authenticated
  // with the Worker-only secret and is verified against the D1 size/digest pointer.
  const { baseUrl, serviceKey } = config(env);
  let response: Response;
  try {
    response = await fetcher(objectUrl(baseUrl, key), {
      method: "GET", headers: headers(serviceKey), signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new HttpError(503, "premium_content_storage_unavailable", "Premium course content is temporarily unavailable.");
  }
  if (!response.ok) throw new HttpError(503, "premium_content_missing", "Premium course content is temporarily unavailable.");
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && (!/^\d+$/.test(contentLength) || Number(contentLength) !== expectedBytes)) {
    throw new HttpError(503, "premium_content_integrity_failed", "The stored Premium content failed its size check.");
  }
  const bytes = await readBoundedPremiumContentBody(response, expectedBytes);
  if (bytes.byteLength !== expectedBytes || await sha256(bytes) !== expectedSha256) {
    throw new HttpError(503, "premium_content_integrity_failed", "The stored Premium content failed its integrity check.");
  }
  return bytes;
}
