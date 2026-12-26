// Private Premium workbook storage. Supabase is accessed only by this Worker with a server-side
// service-role secret; no storage URL or credential is returned to a learner/browser.
import type { Env } from "../../types";
import { HttpError } from "../../types";
import { bytesToHex } from "../../lib/ids";
import { assertPremiumKeyMatches, type PublishedRow } from "./content";
import { MAX_PERSONALIZED_WORKBOOK_BYTES } from "./workbook-pdf";

export const PREMIUM_WORKBOOK_BUCKET = "premium-workbooks";
type Fetcher = typeof fetch;

function supabaseConfig(env: Env): { baseUrl: string; serviceKey: string } {
  const rawUrl = env.SUPABASE_URL?.trim() ?? "";
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  if (!rawUrl || !serviceKey) {
    throw new HttpError(503, "premium_storage_not_configured", "Private workbook storage is not configured yet. The existing storage copy has not been changed.");
  }
  let url: URL;
  try { url = new URL(rawUrl); } catch {
    throw new HttpError(503, "premium_storage_config_invalid", "Private workbook storage configuration is invalid.");
  }
  if (url.protocol !== "https:" || !url.hostname.toLowerCase().endsWith(".supabase.co") || url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new HttpError(503, "premium_storage_config_invalid", "Private workbook storage configuration is invalid.");
  }
  return { baseUrl: url.origin, serviceKey };
}

async function assertPrivateWorkbookBucket(
  baseUrl: string,
  serviceKey: string,
  fetcher: Fetcher,
): Promise<void> {
  let response: Response;
  try {
    response = await fetcher(`${baseUrl}/storage/v1/bucket/${PREMIUM_WORKBOOK_BUCKET}`, {
      method: "GET",
      headers: { ...authHeaders(serviceKey), "Cache-Control": "no-store" },
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new HttpError(503, "premium_storage_bucket_unavailable", "Private workbook storage could not be verified. No workbook operation was completed.");
  }
  if (!response.ok) {
    throw new HttpError(503, "premium_storage_bucket_unavailable", "The dedicated private workbook bucket is unavailable or has not been created.");
  }
  let bucket: unknown;
  try { bucket = await response.json(); } catch {
    throw new HttpError(503, "premium_storage_bucket_invalid", "The workbook bucket configuration could not be verified.");
  }
  const config = bucket as {
    id?: unknown;
    name?: unknown;
    public?: unknown;
    file_size_limit?: unknown;
    allowed_mime_types?: unknown;
  };
  const mimeTypes = Array.isArray(config.allowed_mime_types) ? config.allowed_mime_types : [];
  if (config.id !== PREMIUM_WORKBOOK_BUCKET || config.name !== PREMIUM_WORKBOOK_BUCKET ||
      config.public !== false || config.file_size_limit !== MAX_PERSONALIZED_WORKBOOK_BYTES ||
      mimeTypes.length !== 1 || mimeTypes[0] !== "application/pdf") {
    throw new HttpError(503, "premium_storage_bucket_invalid", "The Premium workbook bucket must be private, limited to 10 MiB, and restricted to PDF files. No workbook operation was completed.");
  }
}

function objectUrl(baseUrl: string, key: string): string {
  const encodedKey = key.split("/").map((part) => encodeURIComponent(part)).join("/");
  return `${baseUrl}/storage/v1/object/${PREMIUM_WORKBOOK_BUCKET}/${encodedKey}`;
}

function authHeaders(serviceKey: string): HeadersInit {
  return { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey };
}

async function digest(bytes: Uint8Array): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

async function readR2Master(env: Env, row: PublishedRow): Promise<Uint8Array> {
  assertPremiumKeyMatches("workbook", row.course_slug, row.r2_key, row.sha256);
  if (!Number.isSafeInteger(row.size_bytes) || row.size_bytes < 1 || row.size_bytes > MAX_PERSONALIZED_WORKBOOK_BYTES || !/^[a-f0-9]{64}$/.test(row.sha256)) {
    throw new HttpError(503, "workbook_size_invalid", "The published workbook has invalid size metadata. No storage operation was completed.");
  }
  const obj = await env.BUCKET.get(row.r2_key);
  if (!obj) throw new HttpError(503, "workbook_missing", "The workbook is temporarily unavailable.");
  const storedSha256 = obj.checksums?.sha256 ? bytesToHex(new Uint8Array(obj.checksums.sha256)) : "";
  if (obj.size !== row.size_bytes || obj.customMetadata?.sizeBytes !== String(row.size_bytes) ||
      obj.customMetadata?.sha256 !== row.sha256 || storedSha256 !== row.sha256) {
    throw new HttpError(503, "workbook_updating", "The workbook is being updated. Please reload in a moment.");
  }
  const bytes = new Uint8Array(await obj.arrayBuffer());
  if (bytes.byteLength !== row.size_bytes || await digest(bytes) !== row.sha256) {
    throw new HttpError(503, "workbook_updating", "The workbook is being updated. Please reload in a moment.");
  }
  return bytes;
}

/**
 * Read a workbook response without ever buffering more than its published size.
 * Content-Length is advisory; the stream itself is the hard memory boundary.
 */
async function readBoundedWorkbookBody(response: Response, expectedBytes: number): Promise<Uint8Array> {
  if (!response.body) {
    throw new HttpError(503, "workbook_integrity_failed", "The stored workbook was empty or incomplete. No download was completed.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (!part.value) continue;
      total += part.value.byteLength;
      if (total > expectedBytes || total > MAX_PERSONALIZED_WORKBOOK_BYTES) {
        try { await reader.cancel(); } catch { /* The size limit has already been enforced. */ }
        throw new HttpError(503, "workbook_integrity_failed", "The stored workbook exceeded its published size. No download was completed.");
      }
      chunks.push(part.value);
    }
  } catch (cause) {
    if (cause instanceof HttpError) throw cause;
    throw new HttpError(503, "workbook_storage_unavailable", "The workbook could not be read completely. Please try again shortly.");
  } finally {
    try { reader.releaseLock(); } catch { /* Ignore a stream that has already closed. */ }
  }
  if (total !== expectedBytes) {
    throw new HttpError(503, "workbook_integrity_failed", "The stored workbook failed its size check. No download was completed.");
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function readSupabaseMaster(env: Env, row: PublishedRow, fetcher: Fetcher): Promise<Uint8Array> {
  assertPremiumKeyMatches("workbook", row.course_slug, row.r2_key, row.sha256);
  if (!Number.isSafeInteger(row.size_bytes) || row.size_bytes < 1 || row.size_bytes > MAX_PERSONALIZED_WORKBOOK_BYTES || !/^[a-f0-9]{64}$/.test(row.sha256)) {
    throw new HttpError(503, "workbook_size_invalid", "The published workbook has invalid size metadata. No storage operation was completed.");
  }
  const { baseUrl, serviceKey } = supabaseConfig(env);
  await assertPrivateWorkbookBucket(baseUrl, serviceKey, fetcher);
  let response: Response;
  try {
    response = await fetcher(objectUrl(baseUrl, row.r2_key), {
      method: "GET",
      headers: { ...authHeaders(serviceKey), "Cache-Control": "no-store" },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new HttpError(503, "workbook_storage_unavailable", "The workbook is temporarily unavailable. Please try again shortly.");
  }
  if (!response.ok) {
    throw new HttpError(503, "workbook_storage_unavailable", "The workbook is temporarily unavailable. Please try again shortly.");
  }
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && (!/^\d+$/.test(contentLength) || Number(contentLength) !== row.size_bytes)) {
    throw new HttpError(503, "workbook_integrity_failed", "The stored workbook failed its size check. No download was completed.");
  }
  const bytes = await readBoundedWorkbookBody(response, row.size_bytes);
  if (await digest(bytes) !== row.sha256) {
    throw new HttpError(503, "workbook_integrity_failed", "The stored workbook failed its integrity check. No download was completed.");
  }
  return bytes;
}

/** Read a verified private master from its explicitly recorded provider. */
export async function getPublishedWorkbookBytes(env: Env, row: PublishedRow, fetcher: Fetcher = fetch): Promise<Uint8Array> {
  if ((row.storage_provider ?? "r2") === "r2") return readR2Master(env, row);
  if (row.storage_provider === "supabase") return readSupabaseMaster(env, row, fetcher);
  throw new HttpError(503, "workbook_storage_provider_invalid", "The workbook storage location is invalid. Please contact support.");
}

/**
 * Copy one published workbook R2 -> private Supabase Storage.
 * The D1 pointer changes only after a separate authenticated read-back matches both size and SHA-256.
 * The R2 object is deliberately retained as the rollback copy.
 */
export async function migratePublishedWorkbookToSupabase(
  env: Env,
  row: PublishedRow,
  fetcher: Fetcher = fetch,
): Promise<{ provider: "supabase"; alreadyMigrated: boolean; bytes: number; sha256: string }> {
  if (row.kind !== "workbook") throw new HttpError(400, "workbook_only_migration", "Only Premium workbook PDFs can be migrated by this operation.");
  if ((row.storage_provider ?? "r2") === "supabase") {
    // Verify the destination on retries; never treat a stale pointer as proof that the object still exists.
    await readSupabaseMaster(env, row, fetcher);
    return { provider: "supabase", alreadyMigrated: true, bytes: row.size_bytes, sha256: row.sha256 };
  }
  if (row.storage_provider !== "r2") throw new HttpError(409, "storage_provider_conflict", "The workbook is not on the expected source provider.");
  const sourceBytes = await readR2Master(env, row);
  const { baseUrl, serviceKey } = supabaseConfig(env);
  await assertPrivateWorkbookBucket(baseUrl, serviceKey, fetcher);
  const url = objectUrl(baseUrl, row.r2_key);
  let uploaded: Response;
  try {
    uploaded = await fetcher(url, {
      method: "POST",
      headers: {
        ...authHeaders(serviceKey),
        "Content-Type": "application/pdf",
        "x-upsert": "true",
        "Cache-Control": "no-store",
      },
      body: sourceBytes,
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new HttpError(503, "workbook_migration_upload_failed", "The workbook copy could not be uploaded. R2 remains the active copy; retry the migration.");
  }
  if (!uploaded.ok) {
    throw new HttpError(503, "workbook_migration_upload_failed", "The workbook copy could not be uploaded. R2 remains the active copy; retry the migration.");
  }

  // A new GET, not the upload response, is the evidence used to switch the D1 pointer.
  const verifiedBytes = await readSupabaseMaster(env, row, fetcher);
  if (verifiedBytes.byteLength !== sourceBytes.byteLength || await digest(verifiedBytes) !== row.sha256) {
    throw new HttpError(503, "workbook_migration_verification_failed", "The uploaded workbook did not pass read-back verification. R2 remains the active copy.");
  }

  const changed = await env.DB.prepare(
    `UPDATE learning_premium_content
        SET storage_provider = 'supabase'
      WHERE course_slug = ? AND kind = 'workbook' AND storage_provider = 'r2'
        AND r2_key = ? AND sha256 = ? AND size_bytes = ? AND version = ?`,
  ).bind(row.course_slug, row.r2_key, row.sha256, row.size_bytes, row.version).run();
  if ((changed.meta?.changes ?? 0) !== 1) {
    const current = await env.DB.prepare(
      "SELECT storage_provider, r2_key, sha256, size_bytes, version FROM learning_premium_content WHERE course_slug = ? AND kind = 'workbook'",
    ).bind(row.course_slug).first<{ storage_provider: string; r2_key: string; sha256: string; size_bytes: number; version: number }>();
    if (current?.storage_provider === "supabase" && current.r2_key === row.r2_key &&
        current.sha256 === row.sha256 && current.size_bytes === row.size_bytes && current.version === row.version) {
      return { provider: "supabase", alreadyMigrated: true, bytes: row.size_bytes, sha256: row.sha256 };
    }
    throw new HttpError(409, "workbook_migration_conflict", "The published workbook changed during migration. R2 remains the active copy; refresh and retry.");
  }
  return { provider: "supabase", alreadyMigrated: false, bytes: row.size_bytes, sha256: row.sha256 };
}

/**
 * Explicit rollback to the retained R2 copy. Verify R2 before changing the pointer;
 * never delete the Supabase copy. This is an audited admin operation, not automatic fallback.
 */
export async function restorePublishedWorkbookToR2(
  env: Env,
  row: PublishedRow,
): Promise<{ provider: "r2"; alreadyOnR2: boolean; bytes: number; sha256: string }> {
  if (row.kind !== "workbook") throw new HttpError(400, "workbook_only_rollback", "Only Premium workbook PDFs can be restored by this operation.");
  if ((row.storage_provider ?? "r2") === "r2") {
    await readR2Master(env, row);
    return { provider: "r2", alreadyOnR2: true, bytes: row.size_bytes, sha256: row.sha256 };
  }
  if (row.storage_provider !== "supabase") throw new HttpError(409, "storage_provider_conflict", "The workbook is not on the expected rollback source.");
  await readR2Master(env, row);
  const changed = await env.DB.prepare(
    `UPDATE learning_premium_content
        SET storage_provider = 'r2'
      WHERE course_slug = ? AND kind = 'workbook' AND storage_provider = 'supabase'
        AND r2_key = ? AND sha256 = ? AND size_bytes = ? AND version = ?`,
  ).bind(row.course_slug, row.r2_key, row.sha256, row.size_bytes, row.version).run();
  if ((changed.meta?.changes ?? 0) !== 1) {
    const current = await env.DB.prepare(
      "SELECT storage_provider, r2_key, sha256, size_bytes, version FROM learning_premium_content WHERE course_slug = ? AND kind = 'workbook'",
    ).bind(row.course_slug).first<{ storage_provider: string; r2_key: string; sha256: string; size_bytes: number; version: number }>();
    if (current?.storage_provider === "r2" && current.r2_key === row.r2_key &&
        current.sha256 === row.sha256 && current.size_bytes === row.size_bytes && current.version === row.version) {
      return { provider: "r2", alreadyOnR2: true, bytes: row.size_bytes, sha256: row.sha256 };
    }
    throw new HttpError(409, "workbook_rollback_conflict", "The published workbook changed during rollback. Refresh and retry.");
  }
  return { provider: "r2", alreadyOnR2: false, bytes: row.size_bytes, sha256: row.sha256 };
}
