import type { Env } from "../types";
import { AuthError, HttpError } from "../types";
import {
  assertLoginAllowed, authenticateWithMethod, clearLoginFailures, createSession, getSessionDetails,
  hashPassword, recordLoginFailure, requireSecrets, requireSession, revokeSession,
} from "../lib/auth";
import {
  assertRecoveryAllowed, cleanupExpiredRecoveryTokens, generateBackupCode, generateResetToken,
  hashBackupCode, hashResetToken, normalizeBackupCode, recordRecoveryAttempt, recoveryEmailAddress,
  RESET_TOKEN_TTL_SEC, sendRecoveryEmail, trustedPublicOrigin,
} from "../lib/recovery";
import { timingSafeEqual } from "../lib/ids";
import { assertSameSiteOrigin, clientIp, error, json, readJson, requireJson, segments, wrap } from "./util";

const nowSec = () => Math.floor(Date.now() / 1000);

export function handleAuth(request: Request, path: string, env: Env): Promise<Response> {
  return wrap(async () => {
    const parts = segments(path);
    const action = parts[0];

    if (action === "login") {
      if (request.method !== "POST") return error("Method not allowed", 405);
      return login(request, env);
    }
    if (action === "logout") {
      if (request.method !== "POST") return error("Method not allowed", 405);
      await revokeSession(request, env);
      return json({ ok: true });
    }
    if (action === "me") {
      if (request.method !== "GET") return error("Method not allowed", 405);
      const details = await getSessionDetails(request, env);
      if (!details) throw new AuthError("Authentication required");
      return json({
        ok: true,
        user: { email: details.email },
        expires_at: new Date(details.expires_at * 1000).toISOString(),
      });
    }
    if (action === "forgot-password") {
      if (request.method !== "POST") return error("Method not allowed", 405);
      return forgotPassword(request, env);
    }
    if (action === "reset-password") {
      if (parts[1] === "validate") {
        if (request.method !== "POST") return error("Method not allowed", 405);
        return validateResetToken(request, env);
      }
      if (parts.length === 1) {
        if (request.method !== "POST") return error("Method not allowed", 405);
        return resetPassword(request, env);
      }
    }
    if (action === "backup-recovery") {
      if (request.method !== "POST") return error("Method not allowed", 405);
      return backupRecovery(request, env);
    }
    if (action === "backup-code") {
      if (parts.length === 1 && request.method === "GET") {
        await requireSession(request, env);
        return getBackupCodeStatus(env);
      }
      if (parts[1] === "regenerate" && request.method === "POST") {
        assertSameSiteOrigin(request, env);
        await requireSession(request, env);
        return regenerateBackupCode(env);
      }
    }
    return error("Not found", 404);
  });
}

async function login(request: Request, env: Env): Promise<Response> {
  requireJson(request);
  assertSameSiteOrigin(request, env);
  const ip = clientIp(request);
  await assertLoginAllowed(env, ip);

  const body = await readJson(request, 4 * 1024);
  const username = typeof body.username === "string" ? body.username.trim().slice(0, 256) : "";
  const password = typeof body.password === "string" ? body.password.slice(0, 256) : "";
  if (!username || !password) throw new HttpError(400, "missing_credentials", "Enter your email and password.");

  const authMethod = await authenticateWithMethod(env, username, password);
  if (!authMethod) {
    await recordLoginFailure(env, ip);
    throw new HttpError(401, "invalid_credentials", "Incorrect email or password.");
  }
  if (authMethod === "master") {
    // Never log the supplied credential, hash, username, or IP address.
    console.warn("[auth] Emergency master credential used for Command Centre sign-in.");
  }
  await clearLoginFailures(env, ip);
  const session = await createSession(env, env.ADMIN_USERNAME.trim());
  return json({
    ok: true,
    token: session.token,
    expires_at: new Date(session.expires_at * 1000).toISOString(),
    user: { email: session.email },
  });
}

function validateNewPassword(password: unknown): string {
  if (typeof password !== "string" || password.length < 10 || password.length > 256) {
    throw new HttpError(400, "weak_password", "Password must be between 10 and 256 characters.");
  }
  return password;
}

async function forgotPassword(request: Request, env: Env): Promise<Response> {
  requireSecrets(env);
  requireJson(request);
  assertSameSiteOrigin(request, env);
  const ip = clientIp(request);
  await recordRecoveryAttempt(env, "forgot", ip, 5);

  const body = await readJson(request, 2 * 1024);
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase().slice(0, 256) : "";
  if (!email) throw new HttpError(400, "missing_email", "Enter your recovery email address.");

  const targetEmail = recoveryEmailAddress(env);
  const matches = timingSafeEqual(email, targetEmail) || timingSafeEqual(email, env.ADMIN_USERNAME.trim().toLowerCase());

  if (matches) {
    const token = generateResetToken();
    const tokenHash = await hashResetToken(token, env.AUTH_TOKEN_SALT);
    const now = nowSec();
    await cleanupExpiredRecoveryTokens(env);
    await env.DB.prepare(
      "INSERT INTO password_reset_tokens (token_hash, email, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, NULL)",
    ).bind(tokenHash, targetEmail, now, now + RESET_TOKEN_TTL_SEC).run();

    const origin = trustedPublicOrigin(env);
    const resetUrl = `${origin}/deliver-v3/dashboard.html#reset_token=${encodeURIComponent(token)}`;
    try {
      await sendRecoveryEmail(env, targetEmail, resetUrl);
      // Invalidate prior unused reset tokens only after the new email is delivered.
      await env.DB.prepare(
        "UPDATE password_reset_tokens SET used_at = ?1 WHERE email = ?2 AND token_hash != ?3 AND used_at IS NULL",
      ).bind(now, targetEmail, tokenHash).run();
    } catch (err) {
      // Log server-side only; never expose delivery failures to prevent email enumeration.
      console.error("[recovery] Recovery email delivery failed:", err instanceof Error ? err.message : String(err));
    }
  }

  return json({
    ok: true,
    message: "If that email is registered, a password recovery link has been sent.",
  });
}

async function validateResetToken(request: Request, env: Env): Promise<Response> {
  requireSecrets(env);
  requireJson(request);
  assertSameSiteOrigin(request, env);
  const ip = clientIp(request);
  await recordRecoveryAttempt(env, "reset_val", ip, 20);

  const body = await readJson(request, 2 * 1024);
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (!token || token.length < 32 || token.length > 128) {
    return json({ ok: false, valid: false, error: "Invalid or expired recovery link." }, 400);
  }

  const tokenHash = await hashResetToken(token, env.AUTH_TOKEN_SALT);
  const row = await env.DB.prepare(
    "SELECT expires_at, used_at FROM password_reset_tokens WHERE token_hash = ? LIMIT 1",
  ).bind(tokenHash).first<{ expires_at: number; used_at: number | null }>();

  if (!row || row.used_at !== null || row.expires_at <= nowSec()) {
    return json({ ok: false, valid: false, error: "This recovery link is invalid or has expired." }, 400);
  }
  return json({ ok: true, valid: true });
}

async function resetPassword(request: Request, env: Env): Promise<Response> {
  requireSecrets(env);
  requireJson(request);
  assertSameSiteOrigin(request, env);
  const ip = clientIp(request);
  await recordRecoveryAttempt(env, "reset", ip, 10);

  const body = await readJson(request, 4 * 1024);
  const token = typeof body.token === "string" ? body.token.trim() : "";
  const password = validateNewPassword(body.password);
  if (!token || token.length < 32 || token.length > 128) {
    throw new HttpError(400, "invalid_token", "This recovery link is invalid or has expired.");
  }

  const tokenHash = await hashResetToken(token, env.AUTH_TOKEN_SALT);
  const passwordHash = await hashPassword(password);
  const now = nowSec();

  // The credential update reads changes() immediately after the token claim.
  // Later statements use explicit predicates so intervening changes cannot
  // accidentally authorize token invalidation or session revocation.
  const results = await env.DB.batch([
    env.DB.prepare(
      "UPDATE password_reset_tokens SET used_at = ?1 WHERE token_hash = ?2 AND used_at IS NULL AND expires_at > ?1",
    ).bind(now, tokenHash),
    env.DB.prepare(
      `INSERT INTO admin_credentials (id, email, password_hash, updated_at)
       SELECT 1, ?1, ?2, ?3 WHERE changes() = 1
       ON CONFLICT(id) DO UPDATE SET email = excluded.email, password_hash = excluded.password_hash, updated_at = excluded.updated_at`,
    ).bind(env.ADMIN_USERNAME, passwordHash, now),
    env.DB.prepare(
      `UPDATE password_reset_tokens SET used_at = ?1
       WHERE email = (
         SELECT email FROM password_reset_tokens WHERE token_hash = ?2 AND used_at = ?1
       )
         AND token_hash != ?2
         AND used_at IS NULL
         AND EXISTS (
           SELECT 1 FROM password_reset_tokens WHERE token_hash = ?2 AND used_at = ?1
         )
         AND EXISTS (
           SELECT 1 FROM admin_credentials WHERE id = 1 AND password_hash = ?3 AND updated_at = ?1
         )`,
    ).bind(now, tokenHash, passwordHash),
    env.DB.prepare(
      `DELETE FROM sessions
       WHERE EXISTS (
         SELECT 1 FROM password_reset_tokens WHERE token_hash = ?1 AND used_at = ?2
       )
         AND EXISTS (
           SELECT 1 FROM admin_credentials WHERE id = 1 AND password_hash = ?3 AND updated_at = ?2
         )`,
    ).bind(tokenHash, now, passwordHash),
  ]);

  if ((results[0]?.meta?.changes ?? 0) === 0) {
    throw new HttpError(400, "invalid_or_expired_token", "This recovery link is invalid or has expired.");
  }
  if ((results[1]?.meta?.changes ?? 0) === 0) {
    throw new HttpError(500, "password_update_failed", "Could not update password. Please try again.");
  }

  return json({ ok: true, message: "Your password has been updated. You can now sign in." });
}

async function backupRecovery(request: Request, env: Env): Promise<Response> {
  requireSecrets(env);
  requireJson(request);
  assertSameSiteOrigin(request, env);
  const ip = clientIp(request);
  await assertRecoveryAllowed(env, "backup", ip, 5);

  const body = await readJson(request, 4 * 1024);
  const code = typeof body.code === "string" ? body.code.trim() : "";
  const password = validateNewPassword(body.password);
  const normalized = normalizeBackupCode(code);
  if (normalized.length < 16 || normalized.length > 64) {
    await recordRecoveryAttempt(env, "backup", ip, 5);
    throw new HttpError(400, "invalid_backup_code", "Invalid or already used backup recovery code.");
  }

  const codeHash = await hashBackupCode(normalized, env.AUTH_TOKEN_SALT);
  const passwordHash = await hashPassword(password);
  const now = nowSec();

  // Atomic D1 batch: claim backup code, update password only if claimed, revoke sessions only if password updated.
  const results = await env.DB.batch([
    env.DB.prepare(
      "UPDATE backup_recovery_codes SET used_at = ?1 WHERE code_hash = ?2 AND used_at IS NULL AND revoked_at IS NULL",
    ).bind(now, codeHash),
    env.DB.prepare(
      `INSERT INTO admin_credentials (id, email, password_hash, updated_at)
       SELECT 1, ?1, ?2, ?3 WHERE changes() = 1
       ON CONFLICT(id) DO UPDATE SET email = excluded.email, password_hash = excluded.password_hash, updated_at = excluded.updated_at`,
    ).bind(env.ADMIN_USERNAME, passwordHash, now),
    env.DB.prepare("DELETE FROM sessions WHERE changes() = 1"),
  ]);

  let valid = (results[0]?.meta?.changes ?? 0) > 0;
  let credentialUpdated = (results[1]?.meta?.changes ?? 0) > 0;

  // Bootstrap fallback: atomic single-use claim for INITIAL_BACKUP_RECOVERY_CODE_HASH.
  if (!valid && env.INITIAL_BACKUP_RECOVERY_CODE_HASH) {
    const matchesInitial = timingSafeEqual(codeHash, env.INITIAL_BACKUP_RECOVERY_CODE_HASH.trim().toLowerCase());
    if (matchesInitial) {
      const bootResults = await env.DB.batch([
        env.DB.prepare(
          "INSERT OR IGNORE INTO backup_recovery_codes (code_hash, created_at, used_at, revoked_at) VALUES (?, ?, ?, NULL)",
        ).bind(codeHash, now, now),
        env.DB.prepare(
          `INSERT INTO admin_credentials (id, email, password_hash, updated_at)
           SELECT 1, ?1, ?2, ?3 WHERE changes() = 1
           ON CONFLICT(id) DO UPDATE SET email = excluded.email, password_hash = excluded.password_hash, updated_at = excluded.updated_at`,
        ).bind(env.ADMIN_USERNAME, passwordHash, now),
        env.DB.prepare("DELETE FROM sessions WHERE changes() = 1"),
      ]);
      valid = (bootResults[0]?.meta?.changes ?? 0) > 0;
      credentialUpdated = (bootResults[1]?.meta?.changes ?? 0) > 0;
    }
  }

  if (!valid) {
    await recordRecoveryAttempt(env, "backup", ip, 5);
    throw new HttpError(400, "invalid_backup_code", "Invalid or already used backup recovery code.");
  }
  if (!credentialUpdated) {
    throw new HttpError(500, "password_update_failed", "Could not update password. Please try again.");
  }

  return json({ ok: true, message: "Your password has been updated. You can now sign in." });
}

async function getBackupCodeStatus(env: Env): Promise<Response> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS active_count, MAX(created_at) AS created_at FROM backup_recovery_codes WHERE used_at IS NULL AND revoked_at IS NULL",
  ).first<{ active_count: number; created_at: number | null }>();
  const activeCount = Number(row?.active_count ?? 0);
  return json({
    ok: true,
    has_active_code: activeCount > 0,
    active_count: activeCount,
    created_at: row?.created_at ? new Date(row.created_at * 1000).toISOString() : null,
  });
}

async function regenerateBackupCode(env: Env): Promise<Response> {
  requireSecrets(env);
  // Ten independent single-use codes provide recovery redundancy without
  // ever storing the plaintext codes in D1.
  const codes = Array.from({ length: 10 }, () => generateBackupCode());
  const now = nowSec();
  const statements = [
    env.DB.prepare("UPDATE backup_recovery_codes SET revoked_at = ? WHERE used_at IS NULL AND revoked_at IS NULL").bind(now),
    ...await Promise.all(codes.map(async (code) => {
      const codeHash = await hashBackupCode(code, env.AUTH_TOKEN_SALT);
      return env.DB.prepare(
        "INSERT INTO backup_recovery_codes (code_hash, created_at, used_at, revoked_at) VALUES (?, ?, NULL, NULL)",
      ).bind(codeHash, now);
    })),
  ];
  await env.DB.batch(statements);
  return json({
    ok: true,
    codes,
    count: codes.length,
    created_at: new Date(now * 1000).toISOString(),
  });
}
