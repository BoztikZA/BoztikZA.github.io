// Private Premium workbook storage. Supabase is accessed only by this Worker with a server-side
// service-role secret; no storage URL or credential is returned to a learner/browser.
import type { Env } from "../../types";
import { HttpError } from "../../types";
import { bytesToHex } from "../../lib/ids";
import { assertPremiumKeyMatches, premiumKey, publishedRow, type PublishedRow } from "./content";
import { MAX_PERSONALIZED_WORKBOOK_BYTES } from "./workbook-pdf";
import { PREMIUM_COURSES } from "./catalogue";
import { nowSec } from "../core";
import { BoundedStreamError, readBoundedStream } from "./bounded-stream";

export const COURSE1_ADDENDUM_SLUG = "advanced-cybersecurity-ethical-hacking";
export const COURSE1_ADDENDUM_KEY = `learning-premium/workbooks/${COURSE1_ADDENDUM_SLUG}/addendum-rev-2.2.pdf`;
export const COURSE1_ADDENDUM_BYTES = 32002;
export const COURSE1_ADDENDUM_SHA256 = "ccf74abf27066f88589384286fa35a358a2fbe09817b49d78d959d91769c4fc4";

export async function putPremiumAddendumToSupabase(
  env: Env,
  slug: string,
  bytes: Uint8Array,
  fetcher: Fetcher = fetch,
): Promise<{ key: string; bytes: number; sha256: string; alreadyStored: boolean }> {
  if (slug !== COURSE1_ADDENDUM_SLUG) {
    throw new HttpError(404, "addendum_not_supported", "Supplementary addendum upload is only configured for Course 1 Revision 2.2.");
  }
  if (bytes.byteLength !== COURSE1_ADDENDUM_BYTES) {
    throw new HttpError(422, "addendum_size_mismatch", "The uploaded addendum does not match the approved file size.");
  }
  const actualSha = bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  if (actualSha !== COURSE1_ADDENDUM_SHA256) {
    throw new HttpError(422, "addendum_sha256_mismatch", "The uploaded addendum SHA-256 does not match the approved digest.");
  }
  const { baseUrl, serviceKey } = supabaseConfig(env);
  await assertPrivateWorkbookBucket(baseUrl, serviceKey, fetcher);
  const putRes = await fetcher(objectUrl(baseUrl, COURSE1_ADDENDUM_KEY), {
    method: "POST",
    headers: { ...authHeaders(serviceKey), "Content-Type": "application/pdf", "x-upsert": "false" },
    body: bytes,
    signal: AbortSignal.timeout(20000),
  }).catch(() => {
    throw new HttpError(503, "premium_storage_unavailable", "Private workbook storage could not accept the addendum upload.");
  });
  if (putRes.status === 409) {
    // Never overwrite. Independently verify the existing stored object so an interrupted audit write can safely reconcile.
    const existing = await getPremiumAddendumFromSupabase(env, slug, fetcher);
    return { key: COURSE1_ADDENDUM_KEY, bytes: existing.bytes.byteLength, sha256: existing.sha256, alreadyStored: true };
  }
  if (!putRes.ok) {
    throw new HttpError(503, "premium_storage_upload_failed", "The supplementary addendum could not be stored in private storage.");
  }
  return { key: COURSE1_ADDENDUM_KEY, bytes: bytes.byteLength, sha256: actualSha, alreadyStored: false };
}

export async function getPremiumAddendumFromSupabase(
  env: Env,
  slug: string,
  fetcher: Fetcher = fetch,
): Promise<{ bytes: Uint8Array; sha256: string }> {
  if (slug !== COURSE1_ADDENDUM_SLUG) {
    throw new HttpError(404, "addendum_not_published", "The supplementary alignment addendum is not available for this course.");
  }
  const { baseUrl, serviceKey } = supabaseConfig(env);
  await assertPrivateWorkbookBucket(baseUrl, serviceKey, fetcher);
  const res = await fetcher(objectUrl(baseUrl, COURSE1_ADDENDUM_KEY), {
    method: "GET",
    headers: authHeaders(serviceKey),
    signal: AbortSignal.timeout(15000),
  }).catch(() => {
    throw new HttpError(503, "premium_storage_unavailable", "The supplementary addendum could not be retrieved right now.");
  });
  if (res.status === 404 || res.status === 400) {
    throw new HttpError(404, "addendum_not_published", "The supplementary alignment addendum is not available yet.");
  }
  if (!res.ok) {
    throw new HttpError(503, "premium_storage_unavailable", "The supplementary addendum could not be retrieved right now.");
  }
  let bytes: Uint8Array;
  try {
    bytes = await readBoundedStream(res.body, COURSE1_ADDENDUM_BYTES);
  } catch (cause) {
    if (cause instanceof BoundedStreamError && cause.reason === "too_large") {
      throw new HttpError(503, "addendum_integrity_failed", "The stored supplementary addendum failed integrity verification.");
    }
    throw new HttpError(503, "premium_storage_unavailable", "The supplementary addendum could not be read completely.");
  }
  const sha256 = bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  if (bytes.byteLength !== COURSE1_ADDENDUM_BYTES || sha256 !== COURSE1_ADDENDUM_SHA256) {
    throw new HttpError(503, "addendum_integrity_failed", "The stored supplementary addendum failed integrity verification.");
  }
  return { bytes, sha256 };
}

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
      config.public !== false || typeof config.file_size_limit !== "number" || !Number.isSafeInteger(config.file_size_limit) || config.file_size_limit < MAX_PERSONALIZED_WORKBOOK_BYTES ||
      mimeTypes.length !== 1 || mimeTypes[0] !== "application/pdf") {
    throw new HttpError(503, "premium_storage_bucket_invalid", "The Premium workbook bucket must be private, allow at least 10 MiB, and be restricted to PDF files. The Worker independently enforces the 10 MiB application limit.");
  }
}

/**
 * Read-only operator preflight. It reports only bounded status codes and never exposes
 * the Supabase URL, service-role credential, or upstream response body.
 */
export async function inspectPremiumStorageReadiness(
  env: Env,
  fetcher: Fetcher = fetch,
): Promise<{
  bucket: typeof PREMIUM_WORKBOOK_BUCKET;
  status: "not_configured" | "invalid_configuration" | "bucket_unavailable" | "bucket_invalid" | "ready";
  configured: boolean;
  detailCode: string | null;
}> {
  let config: { baseUrl: string; serviceKey: string };
  try {
    config = supabaseConfig(env);
  } catch (cause) {
    const code = cause instanceof HttpError ? cause.code : "premium_storage_config_invalid";
    return {
      bucket: PREMIUM_WORKBOOK_BUCKET,
      status: code === "premium_storage_not_configured" ? "not_configured" : "invalid_configuration",
      configured: false,
      detailCode: code,
    };
  }
  try {
    await assertPrivateWorkbookBucket(config.baseUrl, config.serviceKey, fetcher);
    return { bucket: PREMIUM_WORKBOOK_BUCKET, status: "ready", configured: true, detailCode: null };
  } catch (cause) {
    const code = cause instanceof HttpError ? cause.code : "premium_storage_bucket_unavailable";
    return {
      bucket: PREMIUM_WORKBOOK_BUCKET,
      status: code === "premium_storage_bucket_invalid" ? "bucket_invalid" : "bucket_unavailable",
      configured: true,
      detailCode: code,
    };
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
  let bytes: Uint8Array;
  try {
    bytes = await readBoundedStream(obj.body, MAX_PERSONALIZED_WORKBOOK_BYTES, row.size_bytes);
  } catch (cause) {
    const detail = cause instanceof BoundedStreamError ? cause.reason : "read_failed";
    throw new HttpError(503, "workbook_updating", "The workbook is being updated. Please reload in a moment.", { detail });
  }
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
  const bytes = new Uint8Array(expectedBytes);
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (!part.value) continue;
      if (part.value.byteLength > expectedBytes - total || total + part.value.byteLength > MAX_PERSONALIZED_WORKBOOK_BYTES) {
        try { await reader.cancel(); } catch { /* The size limit has already been enforced. */ }
        throw new HttpError(503, "workbook_integrity_failed", "The stored workbook exceeded its published size. No download was completed.");
      }
      bytes.set(part.value, total);
      total += part.value.byteLength;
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
 * Read-only inventory of aged, unreferenced Premium workbook objects in the dedicated Supabase bucket.
 * Uses the Storage list endpoint with deterministic name ordering and bounded offset pagination.
 * Missing creation timestamps are reported as unknown age, never treated as stale.
 */
export async function inventorySupabaseWorkbookOrphans(
  env: Env,
  graceDays: number,
  resultLimit: number,
  fetcher: Fetcher = fetch,
): Promise<{
  storageProvider: "supabase";
  bucket: typeof PREMIUM_WORKBOOK_BUCKET;
  graceDays: number;
  scannedObjects: number;
  candidateCount: number;
  pages: number;
  unknownAgeCount: number;
  unknownSizeCount: number;
  candidates: Array<{ key: string; sizeBytes: number | null; createdAt: number; ageDays: number }>;
  complete: true;
  deletionPerformed: false;
  generatedAt: number;
}> {
  if (!Number.isInteger(graceDays) || graceDays < 7 || graceDays > 90 ||
      !Number.isInteger(resultLimit) || resultLimit < 1 || resultLimit > 100) {
    throw new HttpError(400, "invalid_inventory_options", "Choose a grace period from 7 to 90 days and a result limit from 1 to 100.");
  }
  const { baseUrl, serviceKey } = supabaseConfig(env);
  await assertPrivateWorkbookBucket(baseUrl, serviceKey, fetcher);
  const prefix = "learning-premium/workbooks/";
  const pageSize = 500;
  const maxPages = 100;
  const cutoff = nowSec() - graceDays * 86400;
  const firstPointers = await env.DB.prepare(
    "SELECT r2_key FROM learning_premium_content WHERE kind = 'workbook'",
  ).all<{ r2_key: string }>();
  const publishedKeys = new Set((firstPointers.results ?? []).map((row) => row.r2_key));
  const candidates: Array<{ key: string; sizeBytes: number | null; createdAt: number; ageDays: number }> = [];
  const seenKeys = new Set<string>();
  const candidateKeys = new Set<string>();
  let scannedObjects = 0;
  let unknownAgeCount = 0;
  let unknownSizeCount = 0;
  let offset = 0;
  let pages = 0;

  while (true) {
    let response: Response;
    try {
      response = await fetcher(baseUrl + "/storage/v1/object/list/" + PREMIUM_WORKBOOK_BUCKET, {
        method: "POST",
        headers: { ...authHeaders(serviceKey), "Content-Type": "application/json", "Cache-Control": "no-store" },
        body: JSON.stringify({
          prefix: prefix,
          limit: pageSize,
          offset: offset,
          sortBy: { column: "name", order: "asc" },
        }),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new HttpError(503, "supabase_inventory_unavailable", "Supabase workbook inventory is temporarily unavailable. No objects were changed.");
    }
    if (!response.ok) {
      throw new HttpError(503, "supabase_inventory_unavailable", "Supabase workbook inventory could not be completed. No objects were changed.");
    }
    let payload: unknown;
    try { payload = await response.json(); } catch {
      throw new HttpError(503, "supabase_inventory_invalid", "Supabase returned an invalid inventory response. No objects were changed.");
    }
    if (!Array.isArray(payload) || payload.length > pageSize) {
      throw new HttpError(503, "supabase_inventory_invalid", "Supabase returned an unexpected inventory page. No objects were changed.");
    }
    pages += 1;
    for (const entry of payload) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new HttpError(503, "supabase_inventory_invalid", "Supabase returned invalid object metadata. No objects were changed.");
      }
      const item = entry as { id?: unknown; name?: unknown; created_at?: unknown; metadata?: unknown };
      if (item.id === null) continue;
      if (typeof item.id !== "string" || !item.id || typeof item.name !== "string" || !item.name) {
        throw new HttpError(503, "supabase_inventory_invalid", "Supabase returned invalid file metadata. No objects were changed.");
      }
      const key = item.name.startsWith(prefix) ? item.name : prefix + item.name;
      let validKey = false;
      for (const course of PREMIUM_COURSES) {
        try {
          const legacyKey = premiumKey("workbook", course.slug);
          if (key === legacyKey) {
            assertPremiumKeyMatches("workbook", course.slug, key);
            validKey = true;
            break;
          }
          const immutablePrefix = legacyKey.slice(0, -4) + "-";
          if (key.startsWith(immutablePrefix) && key.endsWith(".pdf")) {
            const digest = key.slice(immutablePrefix.length, -4);
            assertPremiumKeyMatches("workbook", course.slug, key, digest);
            validKey = true;
            break;
          }
        } catch { /* Try the next published course slug; unknown keys fail closed below. */ }
      }
      if (!validKey) {
        throw new HttpError(503, "supabase_inventory_invalid_key", "Supabase returned an object outside the expected Premium workbook key format. No objects were changed.");
      }
      if (seenKeys.has(key)) {
        throw new HttpError(503, "supabase_inventory_duplicate", "Supabase pagination repeated an object. The inventory is incomplete; no objects were changed.");
      }
      seenKeys.add(key);
      scannedObjects += 1;

      const metadata = item.metadata;
      let sizeBytes: number | null = null;
      if (metadata !== null && metadata !== undefined) {
        if (typeof metadata !== "object" || Array.isArray(metadata)) {
          throw new HttpError(503, "supabase_inventory_invalid", "Supabase returned invalid file metadata. No objects were changed.");
        }
        const rawSize = (metadata as { size?: unknown }).size;
        if (rawSize !== undefined && rawSize !== null) {
          const size = typeof rawSize === "number" ? rawSize :
            typeof rawSize === "string" && /^\d+$/.test(rawSize) ? Number(rawSize) : NaN;
          if (!Number.isSafeInteger(size) || size < 0) {
            throw new HttpError(503, "supabase_inventory_invalid", "Supabase returned an invalid file size. No objects were changed.");
          }
          sizeBytes = size;
        }
      }
      if (publishedKeys.has(key)) continue;
      if (item.created_at === null || item.created_at === undefined || item.created_at === "") {
        unknownAgeCount += 1;
        if (sizeBytes === null) unknownSizeCount += 1;
        continue;
      }
      if (typeof item.created_at !== "string") {
        throw new HttpError(503, "supabase_inventory_invalid", "Supabase returned an invalid creation timestamp. No objects were changed.");
      }
      const createdMs = Date.parse(item.created_at);
      if (!Number.isFinite(createdMs)) {
        throw new HttpError(503, "supabase_inventory_invalid", "Supabase returned an invalid creation timestamp. No objects were changed.");
      }
      const createdAt = Math.floor(createdMs / 1000);
      if (createdAt > cutoff) {
        if (sizeBytes === null) unknownSizeCount += 1;
        continue;
      }
      candidateKeys.add(key);
      if (sizeBytes === null) unknownSizeCount += 1;
      if (candidates.length < resultLimit) {
        candidates.push({ key: key, sizeBytes: sizeBytes, createdAt: createdAt, ageDays: Math.floor((nowSec() - createdAt) / 86400) });
      }
    }
    offset += payload.length;
    if (payload.length < pageSize) break;
    if (pages >= maxPages) {
      throw new HttpError(503, "supabase_inventory_limit", "Supabase workbook inventory exceeded its safe scan limit. No objects were changed.");
    }
  }

  const finalPointers = await env.DB.prepare(
    "SELECT r2_key FROM learning_premium_content WHERE kind = 'workbook'",
  ).all<{ r2_key: string }>();
  const finalPublished = new Set((finalPointers.results ?? []).map((row) => row.r2_key));
  const safeCandidates = candidates.filter((item) => !finalPublished.has(item.key));
  const safeCandidateCount = [...candidateKeys].filter((key) => !finalPublished.has(key)).length;

  return {
    storageProvider: "supabase",
    bucket: PREMIUM_WORKBOOK_BUCKET,
    graceDays: graceDays,
    scannedObjects: scannedObjects,
    candidateCount: safeCandidateCount,
    pages: pages,
    unknownAgeCount: unknownAgeCount,
    unknownSizeCount: unknownSizeCount,
    candidates: safeCandidates,
    complete: true,
    deletionPerformed: false,
    generatedAt: nowSec(),
  };
}

/**
 * Publish a new workbook without changing the D1 pointer until both the R2
 * recovery copy and private Supabase copy have passed independent verification.
 */
export async function putPremiumWorkbookToSupabase(
  env: Env,
  slug: string,
  bytes: Uint8Array,
  actor: string,
  fetcher: Fetcher = fetch,
): Promise<PublishedRow> {
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_PERSONALIZED_WORKBOOK_BYTES) {
    throw new HttpError(413, "workbook_too_large", "Premium workbooks must be between 1 byte and 10 MiB.");
  }
  const sha256 = await digest(bytes);
  const key = premiumKey("workbook", slug, sha256);
  const checksum = await crypto.subtle.digest("SHA-256", bytes);
  const { baseUrl, serviceKey } = supabaseConfig(env);
  await assertPrivateWorkbookBucket(baseUrl, serviceKey, fetcher);

  const backup = await env.BUCKET.put(key, bytes, {
    httpMetadata: { contentType: "application/pdf" },
    customMetadata: { sha256, sizeBytes: String(bytes.byteLength) },
    sha256: checksum,
  });
  const backupSha = backup?.checksums?.sha256 ? bytesToHex(new Uint8Array(backup.checksums.sha256)) : "";
  if (!backup || backup.key !== key || backup.size !== bytes.byteLength ||
      backup.customMetadata?.sha256 !== sha256 || backup.customMetadata?.sizeBytes !== String(bytes.byteLength) ||
      backupSha !== sha256) {
    throw new HttpError(503, "workbook_backup_unverified", "The R2 recovery copy could not be verified. The previous workbook publication remains active.");
  }

  let uploaded: Response;
  try {
    uploaded = await fetcher(objectUrl(baseUrl, key), {
      method: "POST",
      headers: {
        ...authHeaders(serviceKey),
        "Content-Type": "application/pdf",
        "Cache-Control": "no-store",
        "x-upsert": "false",
      },
      body: bytes,
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new HttpError(503, "workbook_migration_upload_failed", "The private Supabase workbook copy could not be uploaded. The previous publication remains active.");
  }
  if (!uploaded.ok && uploaded.status !== 409) {
    throw new HttpError(503, "workbook_migration_upload_failed", "The private Supabase workbook copy could not be uploaded. The previous publication remains active.");
  }

  const prior = await publishedRow(env, slug, "workbook");
  const expectedVersion = prior?.version ?? 0;
  const version = expectedVersion + 1;
  const now = nowSec();
  const staged: PublishedRow = {
    course_slug: slug, kind: "workbook", r2_key: key, sha256,
    size_bytes: bytes.byteLength, version, published_at: now, storage_provider: "supabase",
  };
  // A separate authenticated GET verifies the destination before D1 changes.
  await readSupabaseMaster(env, staged, fetcher);

  const result = await env.DB.prepare(
    `INSERT INTO learning_premium_content (course_slug, kind, r2_key, sha256, size_bytes, version, published_at, published_by, storage_provider)
     VALUES (?, 'workbook', ?, ?, ?, ?, ?, ?, 'supabase')
     ON CONFLICT (course_slug, kind) DO UPDATE SET r2_key = excluded.r2_key, sha256 = excluded.sha256,
       size_bytes = excluded.size_bytes, version = excluded.version, published_at = excluded.published_at,
       published_by = excluded.published_by, storage_provider = 'supabase'
     WHERE learning_premium_content.version = ?`,
  ).bind(slug, key, sha256, bytes.byteLength, version, now, actor, expectedVersion).run();
  if ((result.meta?.changes ?? 0) !== 1) {
    throw new HttpError(409, "workbook_publish_conflict", "Another administrator published this workbook at the same time. Refresh the content list and retry.");
  }
  return { ...staged };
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
