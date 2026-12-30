import type { Env } from "../types";
import { AuthError, HttpError } from "../types";
import { bytesToHex, hexToBytes, newSessionTokenRaw, sha256Hex, timingSafeEqual } from "./ids";

const nowSec = () => Math.floor(Date.now() / 1000);

/** Parse numeric security settings fail-closed: malformed values use a safe default, never NaN. */
export function boundedIntegerSetting(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (typeof raw !== "string" || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export const sessionLifetimeHours = (env: Env): number => boundedIntegerSetting(env.SESSION_HOURS, 24, 1, 72);
export const loginFailureLimit = (env: Env): number => boundedIntegerSetting(env.LOGIN_MAX_FAILURES, 8, 1, 100);

/** Workers cap WebCrypto PBKDF2 at 100k iterations. */
export const MAX_PBKDF2_ITERATIONS = 100_000;
const MIN_PBKDF2_ITERATIONS = 10_000;

/** Verifies a password against `pbkdf2$<iterations>$<saltHex>$<dkHex>`
 *  (PBKDF2-HMAC-SHA256). Always performs the derivation when the hash is
 *  well-formed and compares in constant time. */
export async function verifyPassword(password: string, encodedHash: string): Promise<boolean> {
  const parts = (encodedHash || "").trim().split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") {
    console.error("Password hash is missing or malformed (expected pbkdf2$iterations$saltHex$hashHex)");
    return false;
  }
  const iterations = Number(parts[1]);
  const saltHex = parts[2] ?? "";
  const expected = parts[3] ?? "";
  if (!Number.isInteger(iterations) || iterations < MIN_PBKDF2_ITERATIONS || iterations > MAX_PBKDF2_ITERATIONS) {
    console.error(`Password hash iterations must be ${MIN_PBKDF2_ITERATIONS}-${MAX_PBKDF2_ITERATIONS} (Workers limit). Regenerate with scripts/hash-password.mjs`);
    return false;
  }
  if (!/^[0-9a-f]+$/i.test(saltHex) || saltHex.length % 2 !== 0 || !/^[0-9a-f]{64}$/i.test(expected)) {
    console.error("Password hash salt/digest is not valid hex");
    return false;
  }
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: hexToBytes(saltHex), iterations },
    key,
    256,
  );
  return timingSafeEqual(bytesToHex(new Uint8Array(bits)), expected.toLowerCase());
}

/** Hashes a password with PBKDF2-HMAC-SHA256 (100k iterations, 16-byte salt). */
export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: MAX_PBKDF2_ITERATIONS },
    key,
    256,
  );
  return `pbkdf2$${MAX_PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(bits))}`;
}

/** A well-formed hash whose password nobody knows; used so that a wrong
 *  username costs the same PBKDF2 time as a wrong password. */
const DECOY_HASH = `pbkdf2$100000$${"00".repeat(16)}$${"00".repeat(32)}`;

export function requireSecrets(env: Env): void {
  if (!env.ADMIN_USERNAME || !env.ADMIN_PASSWORD_HASH || !env.AUTH_TOKEN_SALT || env.AUTH_TOKEN_SALT.length < 32) {
    console.error("Missing/weak secrets: ADMIN_USERNAME, ADMIN_PASSWORD_HASH and AUTH_TOKEN_SALT (>=32 chars) are required");
    throw new HttpError(503, "not_configured", "The Deliver API is not fully configured.");
  }
}

export type AuthMethod = "primary" | "master" | null;

/**
 * Verifies the configured administrator identity against the current D1/Worker
 * password and, when configured, an independent emergency Worker-secret hash.
 * The emergency credential never changes or overrides the normal password.
 */
export async function authenticateWithMethod(
  env: Env,
  username: string,
  password: string,
): Promise<AuthMethod> {
  if (!env.ADMIN_USERNAME || !env.AUTH_TOKEN_SALT || env.AUTH_TOKEN_SALT.length < 32) {
    throw new HttpError(503, "not_configured", "The Deliver API is not fully configured.");
  }
  const row = await env.DB.prepare("SELECT email, password_hash FROM admin_credentials WHERE id = 1 LIMIT 1")
    .first<{ email: string; password_hash: string }>();
  const primaryHash = (row?.password_hash || env.ADMIN_PASSWORD_HASH || "").trim();
  const masterHash = env.ADMIN_MASTER_PASSWORD_HASH?.trim() || "";
  if (!primaryHash && !masterHash) {
    throw new HttpError(503, "not_configured", "The Deliver API is not fully configured.");
  }
  const expectedUser = (row?.email || env.ADMIN_USERNAME).trim();
  const expectedHash = primaryHash || DECOY_HASH;
  const normalizedUser = username.trim().toLowerCase();
  const userOk = timingSafeEqual(normalizedUser, expectedUser.toLowerCase()) ||
    timingSafeEqual(normalizedUser, env.ADMIN_USERNAME.trim().toLowerCase());

  // Keep the primary credential as the first and normal path. The master hash
  // is an independent fallback, not a replacement for D1 or ADMIN_PASSWORD_HASH.
  const primaryOk = await verifyPassword(password, userOk ? expectedHash : DECOY_HASH);
  if (masterHash) {
    // Always perform the second derivation when master access is configured,
    // including unknown usernames, to avoid a username-dependent timing signal.
    const masterOk = await verifyPassword(password, userOk ? masterHash : DECOY_HASH);
    if (userOk && primaryOk) return "primary";
    if (userOk && masterOk) return "master";
    return null;
  }
  return userOk && primaryOk ? "primary" : null;
}

export async function authenticate(env: Env, username: string, password: string): Promise<boolean> {
  return (await authenticateWithMethod(env, username, password)) !== null;
}

export async function updateAdminPassword(env: Env, email: string, newPassword: string): Promise<void> {
  const hash = await hashPassword(newPassword);
  const now = nowSec();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO admin_credentials (id, email, password_hash, updated_at) VALUES (1, ?1, ?2, ?3)
       ON CONFLICT(id) DO UPDATE SET email = ?1, password_hash = ?2, updated_at = ?3`,
    ).bind(email, hash, now),
    env.DB.prepare("DELETE FROM sessions"),
  ]);
}

export const sessionTokenHash = (token: string, salt: string): Promise<string> => sha256Hex(`session:${salt}:${token}`);

export async function createSession(env: Env, email: string): Promise<{ token: string; email: string; expires_at: number }> {
  const raw = newSessionTokenRaw();
  const hash = await sessionTokenHash(raw, env.AUTH_TOKEN_SALT);
  const hours = sessionLifetimeHours(env);
  const created = nowSec();
  const expiresAt = created + hours * 3600;
  await env.DB.batch([
    // Housekeeping: drop dead sessions and cap concurrent sessions at 25.
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ? OR revoked = 1").bind(created),
    env.DB.prepare(
      `DELETE FROM sessions WHERE token_hash IN (
         SELECT token_hash FROM sessions ORDER BY created_at DESC LIMIT -1 OFFSET 24)`,
    ),
    env.DB.prepare("INSERT INTO sessions (token_hash, email, created_at, expires_at, revoked) VALUES (?, ?, ?, ?, 0)")
      .bind(hash, email, created, expiresAt),
  ]);
  return { token: raw, email, expires_at: expiresAt };
}

export function bearerToken(request: Request): string {
  const header = request.headers.get("Authorization") || "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

/** Returns the verified admin email or throws AuthError. */
export async function requireSession(request: Request, env: Env): Promise<string> {
  const email = await optionalSession(request, env);
  if (!email) throw new AuthError("Authentication required");
  return email;
}

export async function getSessionDetails(request: Request, env: Env): Promise<{ email: string; expires_at: number } | null> {
  const token = bearerToken(request);
  if (!token || token.length > 128 || !env.AUTH_TOKEN_SALT) return null;
  const hash = await sessionTokenHash(token, env.AUTH_TOKEN_SALT);
  const row = await env.DB.prepare("SELECT email, expires_at, revoked FROM sessions WHERE token_hash = ? LIMIT 1")
    .bind(hash)
    .first<{ email: string; expires_at: number; revoked: number }>();
  const now = nowSec();
  if (!row || row.revoked !== 0 || row.expires_at <= now) return null;

  const hours = sessionLifetimeHours(env);
  const ttl = hours * 3600;
  let expiresAt = row.expires_at;
  // Sliding renewal: if less than half the session lifetime remains, extend it.
  if (expiresAt - now < ttl / 2) {
    expiresAt = now + ttl;
    await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").bind(expiresAt, hash).run();
  }
  return { email: row.email, expires_at: expiresAt };
}

/** Like requireSession but returns null instead of throwing (used by the public
 *  view endpoint to honour an admin's `preview` flag). */
export async function optionalSession(request: Request, env: Env): Promise<string | null> {
  const details = await getSessionDetails(request, env);
  return details ? details.email : null;
}

export async function revokeSession(request: Request, env: Env): Promise<void> {
  const token = bearerToken(request);
  if (!token || !env.AUTH_TOKEN_SALT) return;
  const hash = await sessionTokenHash(token, env.AUTH_TOKEN_SALT);
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash).run();
}

// ---------------------------------------------------------------------------
// Persistent failed-login throttle (D1, so it holds across isolates).
// ---------------------------------------------------------------------------
const THROTTLE_WINDOW = 15 * 60;

export async function assertLoginAllowed(env: Env, ip: string): Promise<void> {
  const max = loginFailureLimit(env);
  const row = await env.DB.prepare("SELECT window_start, failures FROM auth_throttle WHERE key = ?")
    .bind(`ip:${ip}`)
    .first<{ window_start: number; failures: number }>();
  if (row && nowSec() - row.window_start < THROTTLE_WINDOW && row.failures >= max) {
    const retry = Math.max(1, THROTTLE_WINDOW - (nowSec() - row.window_start));
    throw new HttpError(429, "too_many_attempts", "Too many failed sign-in attempts. Try again later.", { retry_after: retry });
  }
}

export async function recordLoginFailure(env: Env, ip: string): Promise<void> {
  const now = nowSec();
  await env.DB.prepare(
    `INSERT INTO auth_throttle (key, window_start, failures) VALUES (?1, ?2, 1)
     ON CONFLICT(key) DO UPDATE SET
       failures = CASE WHEN ?2 - window_start >= ${THROTTLE_WINDOW} THEN 1 ELSE failures + 1 END,
       window_start = CASE WHEN ?2 - window_start >= ${THROTTLE_WINDOW} THEN ?2 ELSE window_start END`,
  ).bind(`ip:${ip}`, now).run();
}

export async function clearLoginFailures(env: Env, ip: string): Promise<void> {
  await env.DB.prepare("DELETE FROM auth_throttle WHERE key = ?").bind(`ip:${ip}`).run();
}

// ---------------------------------------------------------------------------
// Best-effort per-isolate limiter for PUBLIC routes only (abuse damping — never
// a security boundary; the storage cap and auth do not depend on it).
// ---------------------------------------------------------------------------
interface Bucket { windowStart: number; count: number }
const buckets = new Map<string, Bucket>();
const WINDOW_MS = 60_000;

export function rateLimit(key: string, limitPerMinute: number): boolean {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.windowStart + WINDOW_MS < now) {
    b = { windowStart: now, count: 0 };
    buckets.set(key, b);
  }
  if (buckets.size > 2000) {
    for (const [k, v] of buckets) if (v.windowStart + WINDOW_MS < now) buckets.delete(k);
  }
  b.count += 1;
  return b.count <= limitPerMinute;
}
