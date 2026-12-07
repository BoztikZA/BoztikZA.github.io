import type { Env } from "../types";
import { HttpError } from "../types";
import { bytesToHex, sha256Hex } from "./ids";

const nowSec = () => Math.floor(Date.now() / 1000);

export const RESET_TOKEN_TTL_SEC = 15 * 60; // 15 minutes
const RECOVERY_WINDOW_SEC = 15 * 60;

/** 256-bit cryptographically secure random token (base64url). */
export function generateResetToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function hashResetToken(token: string, salt: string): Promise<string> {
  return sha256Hex(`reset:${salt}:${token}`);
}

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // 32 chars (no 0/O/1/I)

/** Generates a 160-bit (32-char) single-use backup recovery code formatted in groups of 4. */
export function generateBackupCode(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let raw = "";
  for (let i = 0; i < 32; i++) {
    raw += CODE_ALPHABET[(bytes[i] ?? 0) % 32];
  }
  return raw.match(/.{1,4}/g)!.join("-");
}

export function normalizeBackupCode(input: string): string {
  return String(input || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function hashBackupCode(code: string, salt: string): Promise<string> {
  return sha256Hex(`backup:${salt}:${normalizeBackupCode(code)}`);
}

export async function assertRecoveryAllowed(env: Env, scope: string, ip: string, maxAttempts = 5): Promise<void> {
  const key = `${scope}:ip:${ip}`;
  const row = await env.DB.prepare("SELECT window_start, failures FROM auth_throttle WHERE key = ?")
    .bind(key)
    .first<{ window_start: number; failures: number }>();
  if (row && nowSec() - row.window_start < RECOVERY_WINDOW_SEC && row.failures >= maxAttempts) {
    const retry = Math.max(1, RECOVERY_WINDOW_SEC - (nowSec() - row.window_start));
    throw new HttpError(429, "too_many_attempts", "Too many recovery attempts. Please wait a few minutes and try again.", {
      retry_after: retry,
    });
  }
}

export async function recordRecoveryAttempt(
  env: Env,
  scope: string,
  ip: string,
  maxAttempts = 5,
): Promise<void> {
  const now = nowSec();
  const key = `${scope}:ip:${ip}`;
  const result = await env.DB.prepare(
    `INSERT INTO auth_throttle (key, window_start, failures) VALUES (?1, ?2, 1)
     ON CONFLICT(key) DO UPDATE SET
       failures = CASE WHEN ?2 - window_start >= ${RECOVERY_WINDOW_SEC} THEN 1 ELSE failures + 1 END,
       window_start = CASE WHEN ?2 - window_start >= ${RECOVERY_WINDOW_SEC} THEN ?2 ELSE window_start END
     WHERE ?2 - window_start >= ${RECOVERY_WINDOW_SEC} OR failures < ?3`,
  ).bind(key, now, maxAttempts).run();

  if ((result.meta?.changes ?? 0) === 0) {
    const row = await env.DB.prepare("SELECT window_start FROM auth_throttle WHERE key = ?")
      .bind(key)
      .first<{ window_start: number }>();
    const retry = Math.max(1, RECOVERY_WINDOW_SEC - (now - (row?.window_start ?? now)));
    throw new HttpError(429, "too_many_attempts", "Too many recovery attempts. Please wait a few minutes and try again.", {
      retry_after: retry,
    });
  }
}

export function recoveryEmailAddress(env: Env): string {
  return (env.ADMIN_RECOVERY_EMAIL || "boztiktech@gmail.com").trim().toLowerCase();
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function trustedPublicOrigin(env: Env): string {
  const raw = (env.PUBLIC_ORIGIN || "https://www.boztik.com").trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new HttpError(500, "invalid_public_origin", "Server public origin is misconfigured.");
  }
  const isHttps = parsed.protocol === "https:";
  const isLocalDev = parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  if (!isHttps && !isLocalDev) {
    throw new HttpError(500, "invalid_public_origin", "Server public origin must use HTTPS.");
  }
  return parsed.origin;
}

export async function sendRecoveryEmail(env: Env, toEmail: string, resetUrl: string): Promise<void> {
  const endpoint = (env.EMAIL_PROVIDER_URL || "").trim();
  const apiKey = (env.EMAIL_PROVIDER_KEY || "").trim();
  const from = (env.NOTIFY_EMAIL_FROM || "Boztik Deliver <learning@boztik.com>").trim();
  if (!endpoint || !apiKey) {
    throw new HttpError(503, "email_not_configured", "Email delivery is not configured on the server.");
  }

  const subject = "Reset your Boztik Command Centre password";
  const text = [
    "Boztik Command Centre — Password Recovery",
    "",
    "A password reset was requested for your Boztik Command Centre administrator account.",
    "",
    "Open this link to set a new password (valid for 15 minutes, single-use):",
    resetUrl,
    "",
    "If you did not request this reset, you can safely ignore this email. Your password will not be changed.",
  ].join("\n");

  const safeResetUrl = escapeHtml(resetUrl);
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px;background:#0a0b0d;color:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background:#121418;border:1px solid #242830;border-radius:14px;overflow:hidden;">
    <tr>
      <td style="padding:28px 28px 20px;border-bottom:1px solid #1f232b;">
        <div style="font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:#8eff3d;font-weight:700;">Boztik Command Centre</div>
        <h1 style="margin:8px 0 0;font-size:22px;line-height:1.3;color:#ffffff;">Password Recovery</h1>
      </td>
    </tr>
    <tr>
      <td style="padding:24px 28px;font-size:15px;line-height:1.6;color:#d1d5db;">
        <p style="margin:0 0 16px;">A password reset was requested for your Boztik Command Centre administrator account.</p>
        <p style="margin:0 0 24px;">Click the button below to choose a new password. This link expires in <strong>15 minutes</strong> and can only be used once.</p>
        <p style="margin:0 0 24px;text-align:center;">
          <a href="${safeResetUrl}" style="display:inline-block;padding:13px 26px;background:#8eff3d;color:#0a0b0d;font-weight:700;font-size:15px;text-decoration:none;border-radius:8px;">Reset Password</a>
        </p>
        <p style="margin:0 0 16px;font-size:13px;color:#9ca3af;word-break:break-all;">Or copy this link into your browser:<br><a href="${safeResetUrl}" style="color:#8eff3d;">${safeResetUrl}</a></p>
        <div style="margin-top:20px;padding:14px;background:#181b20;border-left:3px solid #8eff3d;border-radius:6px;font-size:13px;color:#9ca3af;">
          If you did not request a password reset, please ignore this email. No changes have been made to your account.
        </div>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [toEmail],
      subject,
      html,
      text,
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    console.error(`[recovery] Resend error ${response.status}: ${errText.slice(0, 200)}`);
    throw new HttpError(502, "email_delivery_failed", "Could not send recovery email.");
  }
}

export async function cleanupExpiredRecoveryTokens(env: Env): Promise<void> {
  const cutoff = nowSec() - 3600;
  await env.DB.prepare("DELETE FROM password_reset_tokens WHERE expires_at < ?").bind(cutoff).run();
}
