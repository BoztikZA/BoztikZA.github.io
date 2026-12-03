// Boztik Learning Hub — mandatory email verification for courses with an attempt policy.
import type { Env } from "../types";
import { HttpError } from "../types";
import { hashLearningEmail, newRowId, nowSec, throttleCount, type Learner } from "./core";
import { timingSafeEqual } from "../lib/ids";

const CODE_TTL_SEC = 15 * 60;
const RESEND_COOLDOWN_SEC = 60;
const MAX_CODE_FAILURES = 5;
// Per-recipient send limits. The per-learner and per-IP limits in routes.ts do not stop many private links
// (from many networks) targeting one inbox. Keys use the keyed email hash, never the address.
const MAX_SENDS_PER_ADDRESS_HOUR = 5;
const MAX_SENDS_PER_ADDRESS_DAY = 10;
// Site-wide ceiling that protects the email provider quota. Override with LEARNING_EMAIL_DAILY_CAP.
const DEFAULT_SENDS_PER_DAY = 80;

async function reserveDailySend(env: Env): Promise<void> {
  const configured = Number(env.LEARNING_EMAIL_DAILY_CAP);
  const cap = Number.isInteger(configured) && configured > 0 ? configured : DEFAULT_SENDS_PER_DAY;
  try {
    await throttleCount(env, "learning-email-global-day", cap, 24 * 60 * 60);
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 429) throw e;
    console.error("[learning] daily verification email cap reached", cap);
    throw new HttpError(429, "email_daily_limit", "We have reached today's limit for verification emails. Please try again tomorrow.", e.details);
  }
}

function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "your email address";
  return local.slice(0, 1) + "*".repeat(Math.max(2, Math.min(8, local.length - 1))) + "@" + domain;
}
function newCode(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000;
  return String(n).padStart(6, "0");
}
function providerConfig(env: Env): { url: string; from: string; key: string } {
  const raw = env.EMAIL_PROVIDER_URL?.trim();
  const from = env.NOTIFY_EMAIL_FROM?.trim();
  const key = env.EMAIL_PROVIDER_KEY?.trim();
  if (!raw || !from || !key) throw new HttpError(503, "email_delivery_unavailable", "Email verification is temporarily unavailable. Please try again later.");
  let url: URL;
  try { url = new URL(raw); } catch { throw new HttpError(503, "email_delivery_unavailable", "Email verification is temporarily unavailable. Please try again later."); }
  if (url.protocol !== "https:" || url.username || url.password) throw new HttpError(503, "email_delivery_unavailable", "Email verification is temporarily unavailable. Please try again later.");
  return { url: url.toString(), from, key };
}

export async function sendLearningEmailCode(env: Env, learner: Learner, emailInput: unknown): Promise<{ sent: boolean; verified?: boolean; emailHint: string; expiresInSeconds?: number }> {
  if (typeof emailInput !== "string") throw new HttpError(400, "email_required", "Enter an email address to verify.");
  const email = emailInput.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/.test(email)) throw new HttpError(400, "email_invalid", "That email address does not look right.");
  const emailHash = await hashLearningEmail(env, "email:v1:" + email);
  const hint = maskEmail(email);
  const now = nowSec();
  const verified = await env.DB.prepare("SELECT email_hash FROM learning_learner_emails WHERE learner_id = ? AND email_hash = ?").bind(learner.id, emailHash).first<{ email_hash: string }>();
  if (verified) {
    await env.DB.batch([
      env.DB.prepare("UPDATE learning_learners SET email = ? WHERE id = ?").bind(email, learner.id),
      env.DB.prepare("UPDATE learning_verified_emails SET email_hint = ?, last_used_at = ? WHERE email_hash = ?").bind(hint, now, emailHash),
    ]);
    return { sent: false, verified: true, emailHint: hint };
  }
  const { url, from, key } = providerConfig(env);
  const code = newCode();
  const codeHash = await hashLearningEmail(env, "verification-code:v1:" + emailHash + ":" + code);
  // Refuse a too-soon resend before it is counted against any limit. The upsert below still enforces the cooldown atomically.
  const recent = await env.DB.prepare("SELECT sent_at FROM learning_email_verifications WHERE learner_id = ? AND email_hash = ?")
    .bind(learner.id, emailHash).first<{ sent_at: number }>();
  if (recent && recent.sent_at > now - RESEND_COOLDOWN_SEC) throw new HttpError(429, "verification_cooldown", "Please wait a minute before requesting another code.");
  // Counted before the challenge is written, so a refused request never replaces a code that is still valid.
  await throttleCount(env, "learning-email-address-hour:" + emailHash, MAX_SENDS_PER_ADDRESS_HOUR, 60 * 60);
  await throttleCount(env, "learning-email-address-day:" + emailHash, MAX_SENDS_PER_ADDRESS_DAY, 24 * 60 * 60);
  await reserveDailySend(env);
  const id = newRowId();
  const expiresAt = now + CODE_TTL_SEC;
  const saved = await env.DB.prepare(
    "INSERT INTO learning_email_verifications (id, learner_id, email_hash, email_hint, code_hash, expires_at, failed_attempts, sent_at, created_at) " +
    "VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?7) " +
    "ON CONFLICT (learner_id, email_hash) DO UPDATE SET id=excluded.id, email_hint=excluded.email_hint, code_hash=excluded.code_hash, " +
    "expires_at=excluded.expires_at, failed_attempts=0, sent_at=excluded.sent_at " +
    "WHERE learning_email_verifications.sent_at <= ?8",
  ).bind(id, learner.id, emailHash, hint, codeHash, expiresAt, now, now - RESEND_COOLDOWN_SEC).run();
  if ((saved.meta?.changes ?? 0) !== 1) throw new HttpError(429, "verification_cooldown", "Please wait a minute before requesting another code.");
  const bodyText = [
    "Hello,",
    "",
    "Use this one-time code to verify your email address for a Boztik Learning Hub assessment:",
    "",
    code,
    "",
    "The code expires in 15 minutes and can only be used once. If you did not request it, you can ignore this email.",
    "",
    "Boztik Learning",
    "https://www.boztik.com/learning/",
  ].join("\n");
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json", "Idempotency-Key": "learning-email-" + id };
    headers.Authorization = "Bearer " + key;
    const response = await fetch(url, {
      method: "POST", headers,
      body: JSON.stringify({ from, to: email, subject: "Your Boztik Learning verification code", text: bodyText }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      console.warn("[learning] verification email provider returned", response.status);
      throw new HttpError(503, "email_delivery_unavailable", "We could not send the verification email. Please try again shortly.");
    }
  } catch (error) {
    // A failed provider request must not leave a challenge that blocks an immediate retry.
    // Match the generated ID so cleanup cannot delete a newer concurrent challenge.
    try {
      await env.DB.prepare("DELETE FROM learning_email_verifications WHERE id = ? AND learner_id = ?")
        .bind(id, learner.id).run();
    } catch {
      console.error("[learning] failed to clear an undelivered verification challenge");
    }
    if (error instanceof HttpError) throw error;
    console.error("[learning] verification email delivery failed");
    throw new HttpError(503, "email_delivery_unavailable", "We could not send the verification email. Please try again shortly.");
  }
  return { sent: true, emailHint: hint, expiresInSeconds: CODE_TTL_SEC };
}

export async function confirmLearningEmailCode(env: Env, learner: Learner, emailInput: unknown, codeInput: unknown): Promise<{ verified: true; emailHint: string }> {
  if (typeof emailInput !== "string") throw new HttpError(400, "email_required", "Enter the email address you requested the code for.");
  const email = emailInput.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/.test(email)) throw new HttpError(400, "email_invalid", "That email address does not look right.");
  if (typeof codeInput !== "string" || !/^\d{6}$/.test(codeInput.trim())) throw new HttpError(400, "verification_code_invalid", "Enter the six-digit code from your email.");
  const emailHash = await hashLearningEmail(env, "email:v1:" + email);
  const row = await env.DB.prepare("SELECT id, code_hash, expires_at, failed_attempts FROM learning_email_verifications WHERE learner_id = ? AND email_hash = ?")
    .bind(learner.id, emailHash).first<{ id: string; code_hash: string; expires_at: number; failed_attempts: number }>();
  if (!row) throw new HttpError(400, "verification_code_invalid", "That code is not valid. Request a new one.");
  const now = nowSec();
  if (row.expires_at <= now) {
    await env.DB.prepare("DELETE FROM learning_email_verifications WHERE id = ?").bind(row.id).run();
    throw new HttpError(410, "verification_code_expired", "That code has expired. Request a new one.");
  }
  if (row.failed_attempts >= MAX_CODE_FAILURES) {
    await env.DB.prepare("DELETE FROM learning_email_verifications WHERE id = ?").bind(row.id).run();
    throw new HttpError(429, "verification_attempts_exhausted", "Too many incorrect codes. Request a new one.");
  }
  const expected = await hashLearningEmail(env, "verification-code:v1:" + emailHash + ":" + codeInput.trim());
  if (!timingSafeEqual(row.code_hash, expected)) {
    // Increment in SQL rather than read/modify/write in application code so concurrent guesses
    // cannot all observe the same counter and bypass the five-guess limit.
    const updated = await env.DB.prepare(
      "UPDATE learning_email_verifications SET failed_attempts = failed_attempts + 1 WHERE id = ? AND code_hash = ? AND expires_at > ? AND failed_attempts < ? RETURNING failed_attempts",
    ).bind(row.id, row.code_hash, now, MAX_CODE_FAILURES).first<{ failed_attempts: number }>();
    if (!updated) throw new HttpError(400, "verification_code_invalid", "That code has already been used or is no longer valid. Request a new one.");
    if (updated.failed_attempts >= MAX_CODE_FAILURES) {
      await env.DB.prepare("DELETE FROM learning_email_verifications WHERE id = ?").bind(row.id).run();
      throw new HttpError(429, "verification_attempts_exhausted", "Too many incorrect codes. Request a new one.");
    }
    throw new HttpError(400, "verification_code_invalid", "That code is not correct. " + (MAX_CODE_FAILURES - updated.failed_attempts) + " attempt(s) remaining.");
  }
  const hint = maskEmail(email);
  // Atomically consume the one-time code first. Two concurrent confirmations cannot both succeed.
  // If the following identity write fails, the learner can request a fresh code; the old code stays consumed.
  const consumed = await env.DB.prepare(
    "DELETE FROM learning_email_verifications WHERE id = ? AND learner_id = ? AND code_hash = ? AND expires_at > ? AND failed_attempts < ?",
  ).bind(row.id, learner.id, row.code_hash, now, MAX_CODE_FAILURES).run();
  if ((consumed.meta?.changes ?? 0) !== 1) {
    throw new HttpError(400, "verification_code_invalid", "That code has already been used or is no longer valid. Request a new one.");
  }
  const result = await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO learning_verified_emails (email_hash, email_hint, verified_at, last_used_at, created_at) VALUES (?, ?, ?, ?, ?)").bind(emailHash, hint, now, now, now),
    env.DB.prepare("UPDATE learning_verified_emails SET email_hint = ?, last_used_at = ? WHERE email_hash = ?").bind(hint, now, emailHash),
    env.DB.prepare("INSERT OR IGNORE INTO learning_learner_emails (learner_id, email_hash, verified_at) VALUES (?, ?, ?)").bind(learner.id, emailHash, now),
    env.DB.prepare("UPDATE learning_learners SET email = ? WHERE id = ?").bind(email, learner.id),
  ]);
  if ((result[3]?.meta?.changes ?? 0) !== 1) throw new HttpError(409, "learner_session_changed", "Your learning session changed. Refresh the page and request a new code.");
  return { verified: true, emailHint: hint };
}
