import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { authenticateWithMethod, createSession, hashPassword, verifyPassword } from "../src/lib/auth.ts";
import {
  generateBackupCode,
  generateResetToken,
  hashBackupCode,
  hashResetToken,
  normalizeBackupCode,
  trustedPublicOrigin,
} from "../src/lib/recovery.ts";
import { handleAuth } from "../src/routes/auth.ts";
import { decryptTotpSecret, encryptTotpSecret, totpCode, verifyTotpCode } from "../src/lib/totp.ts";
import type { Env } from "../src/types.ts";

// ---------------------------------------------------------------------------
// Lightweight D1-shaped adapter backed by in-memory SQLite (node:sqlite).
// ---------------------------------------------------------------------------
function createLocalD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      email      TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked    INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE auth_throttle (
      key          TEXT PRIMARY KEY,
      window_start INTEGER NOT NULL,
      failures     INTEGER NOT NULL
    );
    CREATE TABLE admin_credentials (
      id            INTEGER PRIMARY KEY CHECK (id = 1),
      email         TEXT    NOT NULL,
      password_hash TEXT    NOT NULL,
      updated_at    INTEGER NOT NULL
    );
    CREATE TABLE password_reset_tokens (
      token_hash TEXT    PRIMARY KEY,
      email      TEXT    NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at    INTEGER
    );
    CREATE TABLE backup_recovery_codes (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      code_hash  TEXT    NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      used_at    INTEGER,
      revoked_at INTEGER
    );
    CREATE TABLE admin_totp (
      id INTEGER PRIMARY KEY CHECK (id = 1), secret_ciphertext TEXT NOT NULL, iv TEXT NOT NULL,
      enrolled_at INTEGER NOT NULL, last_counter INTEGER NOT NULL DEFAULT -1
    );
    CREATE TABLE admin_totp_enrollments (
      id INTEGER PRIMARY KEY CHECK (id = 1), secret_ciphertext TEXT NOT NULL, iv TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
  `);

  const wrapStmt = (sql: string, params: unknown[] = []) => ({
    bind: (...args: unknown[]) => wrapStmt(sql, args),
    first: async <T = unknown>() => {
      const row = db.prepare(sql).get(...(params as any[]));
      return (row ?? null) as T | null;
    },
    run: async () => {
      const res = db.prepare(sql).run(...(params as any[]));
      return { success: true, meta: { changes: Number(res.changes ?? 0) } };
    },
  });

  const d1 = {
    prepare: (sql: string) => wrapStmt(sql),
    batch: async (stmts: Array<ReturnType<typeof wrapStmt>>) => {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const s of stmts) {
          results.push(await s.run());
        }
        db.exec("COMMIT");
        return results;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return { db, d1: d1 as unknown as D1Database };
}

function makeEnv(d1: D1Database, extra: Partial<Env> = {}): Env {
  return {
    DB: d1,
    BUCKET: {} as R2Bucket,
    PUBLIC_ORIGIN: "https://www.boztik.com",
    ALLOWED_ORIGINS: "https://www.boztik.com",
    STORAGE_LIMIT_BYTES: "3221225472",
    MAX_UPLOAD_BYTES: "94371840",
    MAX_FILES_PER_DELIVERY: "20",
    SESSION_HOURS: "24",
    DEFAULT_EXPIRY_HOURS: "24",
    ABANDONED_UPLOAD_GRACE_HOURS: "6",
    RATE_LIMIT_PUBLIC_PER_MINUTE: "120",
    LOGIN_MAX_FAILURES: "8",
    PAGE_ANALYTICS_ALLOWED: "1",
    ADMIN_USERNAME: "admin@boztik.com",
    ADMIN_PASSWORD_HASH: "pbkdf2$100000$" + "11".repeat(16) + "$" + "22".repeat(32),
    AUTH_TOKEN_SALT: "s".repeat(32),
    TOTP_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
    ADMIN_RECOVERY_EMAIL: "boztiktech@gmail.com",
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// TOTP encryption, valid codes, replay prevention, recovery code single use,
// enrollment, and normal session issuance.
// ---------------------------------------------------------------------------
{
  const { db, d1 } = createLocalD1();
  const env = makeEnv(d1);
  const secret = "JBSWY3DPEHPK3PXP";
  const encrypted = await encryptTotpSecret(secret, env.TOTP_ENCRYPTION_KEY!);
  assert.equal(await decryptTotpSecret(encrypted.ciphertext, encrypted.iv, env.TOTP_ENCRYPTION_KEY!), secret);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const validCode = await totpCode(secret, counter);
  assert.equal(await verifyTotpCode(secret, validCode), counter);
  assert.equal(await verifyTotpCode(secret, "000000"), null, "invalid TOTP codes must fail");
  db.prepare("INSERT INTO admin_totp (id, secret_ciphertext, iv, enrolled_at, last_counter) VALUES (1, ?, ?, ?, -1)")
    .run(encrypted.ciphertext, encrypted.iv, Math.floor(Date.now() / 1000));
  const good = await handleAuth(postJson("/api/auth/login", { code: validCode }, "198.51.100.90"), "/login", env);
  assert.equal(good.status, 200, "valid TOTP code must issue the existing session type");
  const replay = await handleAuth(postJson("/api/auth/login", { code: validCode }, "198.51.100.90"), "/login", env);
  assert.equal(replay.status, 401, "a TOTP time-step may not be replayed");
  const retiredPasswordReset = await handleAuth(postJson("/api/auth/forgot-password", { email: env.ADMIN_USERNAME }, "198.51.100.90"), "/forgot-password", env);
  assert.equal(retiredPasswordReset.status, 410, "password-reset routes must retire after TOTP activation");
  const recovery = generateBackupCode();
  db.prepare("INSERT INTO backup_recovery_codes (code_hash, created_at, used_at, revoked_at) VALUES (?, ?, NULL, NULL)")
    .run(await hashBackupCode(recovery, env.AUTH_TOKEN_SALT), Math.floor(Date.now() / 1000));
  const recoveryLogin = await handleAuth(postJson("/api/auth/totp/recovery-login", { recovery_code: recovery }, "198.51.100.91"), "/totp/recovery-login", env);
  assert.equal(recoveryLogin.status, 200);
  const recoveryReplay = await handleAuth(postJson("/api/auth/totp/recovery-login", { recovery_code: recovery }, "198.51.100.91"), "/totp/recovery-login", env);
  assert.equal(recoveryReplay.status, 401, "recovery codes must be single-use");
  const sessionPayload = await good.json() as { token: string };
  const enrollHeaders = { Origin: "https://www.boztik.com", Authorization: `Bearer ${sessionPayload.token}`, "Content-Type": "application/json" };
  // Enrolment requires an authenticated current session and yields a one-time pending secret.
  const fresh = createLocalD1();
  const freshEnv = makeEnv(fresh.d1);
  const freshSession = await createSession(freshEnv, freshEnv.ADMIN_USERNAME);
  const begin = await handleAuth(new Request("https://deliver-api.boztik.com/api/auth/totp/enrollment", { method: "POST", headers: { ...enrollHeaders, Authorization: `Bearer ${freshSession.token}` }, body: "{}" }), "/totp/enrollment", freshEnv);
  assert.equal(begin.status, 200);
  const enrollment = await begin.json() as { secret: string; otpauth_uri: string };
  assert.match(enrollment.otpauth_uri, /^otpauth:\/\/totp\//);
  const confirmCode = await totpCode(enrollment.secret, Math.floor(Date.now() / 1000 / 30));
  const confirm = await handleAuth(new Request("https://deliver-api.boztik.com/api/auth/totp/enrollment/confirm", { method: "POST", headers: { ...enrollHeaders, Authorization: `Bearer ${freshSession.token}` }, body: JSON.stringify({ code: confirmCode }) }), "/totp/enrollment/confirm", freshEnv);
  assert.equal(confirm.status, 200);
  const confirmed = await confirm.json() as { codes: string[] };
  assert.equal(confirmed.codes.length, 10, "enrollment must mint ten recovery codes");
  console.log("  ok  TOTP encryption, invalid/replayed codes, recovery reuse, enrollment, and session handling");
}

function postJson(path: string, body: unknown, ip = "198.51.100.1"): Request {
  return new Request(`https://deliver-api.boztik.com${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://www.boztik.com",
      "CF-Connecting-IP": ip,
    },
    body: JSON.stringify(body),
  });
}

/** Drives scripts/hash-password.mjs the way a person does: answer each prompt, with both output streams captured. */
function runHashGeneratorInteractively(password: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/hash-password.mjs"], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let answered = 0;
    const timer = setTimeout(() => { child.kill(); reject(new Error("hash generator timed out")); }, 15_000);
    const answerPrompts = () => {
      const prompts = (stdout + stderr).match(/password: /g)?.length ?? 0;
      while (answered < Math.min(prompts, 2)) {
        answered += 1;
        child.stdin.write(`${password}\n`);
        if (answered === 2) child.stdin.end();
      }
    };
    child.stdout.on("data", (chunk) => { stdout += chunk; answerPrompts(); });
    child.stderr.on("data", (chunk) => { stderr += chunk; answerPrompts(); });
    child.on("error", reject);
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

// ---------------------------------------------------------------------------
// 1. Cryptographic & helper tests
// ---------------------------------------------------------------------------
{
  const t1 = generateResetToken();
  const t2 = generateResetToken();
  assert.notEqual(t1, t2);
  assert.ok(t1.length >= 43);
  const h1 = await hashResetToken(t1, "a".repeat(32));
  const h2 = await hashResetToken(t1, "b".repeat(32));
  assert.equal(h1.length, 64);
  assert.notEqual(h1, h2);

  const pw = "Correct-Horse-Battery-Staple-2026!";
  const encoded = await hashPassword(pw);
  assert.ok(encoded.startsWith("pbkdf2$100000$"));
  assert.equal(await verifyPassword(pw, encoded), true);
  assert.equal(await verifyPassword("wrong-password", encoded), false);

  const cliOutput = execFileSync(process.execPath, ["scripts/hash-password.mjs", "--password", pw], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const cliHash = cliOutput.replace(/\r?\n$/, "");
  assert.equal(/^pbkdf2\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/i.test(cliHash), true, "CLI stdout must contain only the encoded hash");
  assert.equal(await verifyPassword(pw, cliHash), true);

  // Regression: the INTERACTIVE path must also keep stdout clean. The prompts used to be written to stdout, so
  // piping or capturing the generator stored "Enter admin password: ...pbkdf2$..." as ADMIN_PASSWORD_HASH,
  // which the Worker rejects as "Incorrect email or password." for every attempt.
  const interactive = await runHashGeneratorInteractively(pw);
  assert.equal(interactive.code, 0, "interactive generator must exit cleanly");
  assert.match(
    interactive.stdout.replace(/\r?\n$/, ""),
    /^pbkdf2\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/,
    "interactive CLI stdout must contain only the encoded hash",
  );
  assert.equal(await verifyPassword(pw, interactive.stdout.trim()), true);
  assert.match(interactive.stderr, /Enter admin password: [\s\S]*Confirm admin password: /, "prompts belong on stderr");
  assert.equal((interactive.stdout + interactive.stderr).includes(pw), false, "the password must never be written out");

  const code = generateBackupCode();
  assert.equal(code.split("-").length, 8);
  assert.equal(normalizeBackupCode(code.toLowerCase()).length, 32);
  assert.equal(await hashBackupCode(code, "salt".repeat(8)), await hashBackupCode(normalizeBackupCode(code), "salt".repeat(8)));

  assert.equal(trustedPublicOrigin({ PUBLIC_ORIGIN: "https://www.boztik.com/" } as Env), "https://www.boztik.com");
  assert.throws(() => trustedPublicOrigin({ PUBLIC_ORIGIN: "http://evil.example.com" } as Env));
  console.log("  ok  crypto helpers, password hash compatibility, and origin validation");
}

// ---------------------------------------------------------------------------
// 2. SQLite adapter: valid reset, session revocation, single-use, expired, invalid
// ---------------------------------------------------------------------------
{
  const { db, d1 } = createLocalD1();
  const env = makeEnv(d1);
  const now = Math.floor(Date.now() / 1000);
  const olderToken = generateResetToken();
  const olderTokenHash = await hashResetToken(olderToken, env.AUTH_TOKEN_SALT);
  db.prepare("INSERT INTO password_reset_tokens (token_hash, email, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, NULL)")
    .run(olderTokenHash, "boztiktech@gmail.com", now - 60, now + 840);
  const token = generateResetToken();
  const tokenHash = await hashResetToken(token, env.AUTH_TOKEN_SALT);

  db.prepare("INSERT INTO password_reset_tokens (token_hash, email, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, NULL)")
    .run(tokenHash, "boztiktech@gmail.com", now, now + 900);
  db.prepare("INSERT INTO sessions (token_hash, email, created_at, expires_at, revoked) VALUES (?, ?, ?, ?, 0)")
    .run("existing-session-hash", "admin@boztik.com", now, now + 3600);

  // Valid reset
  const res = await handleAuth(postJson("/api/auth/reset-password", { token, password: "New-Strong-Password-2026!" }), "/reset-password", env);
  assert.equal(res.status, 200);

  // Existing session must be revoked
  const sessCount = db.prepare("SELECT COUNT(*) AS n FROM sessions").get() as { n: number };
  assert.equal(sessCount.n, 0, "Existing sessions must be revoked after password reset");

  const olderValidation = await handleAuth(
    postJson("/api/auth/reset-password/validate", { token: olderToken }),
    "/reset-password/validate",
    env,
  );
  assert.equal(olderValidation.status, 400, "other unused reset tokens for the account must be invalidated");

  const passwordBeforeOldTokenAttempt = db.prepare("SELECT password_hash FROM admin_credentials WHERE id = 1")
    .get() as { password_hash: string };
  db.prepare("INSERT INTO sessions (token_hash, email, created_at, expires_at, revoked) VALUES (?, ?, ?, ?, 0)")
    .run("post-reset-session-hash", "admin@boztik.com", now, now + 3600);

  // Reusing the same token must fail
  const reuse = await handleAuth(postJson("/api/auth/reset-password", { token, password: "Another-Password-2026!" }), "/reset-password", env);
  assert.equal(reuse.status, 400);
  const oldTokenReset = await handleAuth(
    postJson("/api/auth/reset-password", { token: olderToken, password: "Another-Password-2026!" }),
    "/reset-password",
    env,
  );
  assert.equal(oldTokenReset.status, 400, "an invalidated token must not reset the password");
  const passwordAfterOldTokenAttempt = db.prepare("SELECT password_hash FROM admin_credentials WHERE id = 1")
    .get() as { password_hash: string };
  assert.equal(passwordAfterOldTokenAttempt.password_hash, passwordBeforeOldTokenAttempt.password_hash);
  const sessionsAfterOldTokenAttempt = db.prepare("SELECT COUNT(*) AS n FROM sessions").get() as { n: number };
  assert.equal(sessionsAfterOldTokenAttempt.n, 1, "an invalidated token must not revoke sessions");

  // Expired token must fail
  const expToken = generateResetToken();
  const expHash = await hashResetToken(expToken, env.AUTH_TOKEN_SALT);
  db.prepare("INSERT INTO password_reset_tokens (token_hash, email, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, NULL)")
    .run(expHash, "boztiktech@gmail.com", now - 1000, now - 10);
  const expRes = await handleAuth(postJson("/api/auth/reset-password", { token: expToken, password: "Another-Password-2026!" }), "/reset-password", env);
  assert.equal(expRes.status, 400);

  // Invalid token must fail
  const invRes = await handleAuth(postJson("/api/auth/reset-password", { token: generateResetToken(), password: "Another-Password-2026!" }), "/reset-password", env);
  assert.equal(invRes.status, 400);

  console.log("  ok  SQLite adapter reset: session revocation, single-use, expired, invalid");
}

// ---------------------------------------------------------------------------
// 3. SQLite adapter rollback on credential update failure
// ---------------------------------------------------------------------------
{
  const { db, d1 } = createLocalD1();
  const env = makeEnv(d1);
  const now = Math.floor(Date.now() / 1000);
  const token = generateResetToken();
  const tokenHash = await hashResetToken(token, env.AUTH_TOKEN_SALT);
  const otherValidToken = generateResetToken();
  const otherValidTokenHash = await hashResetToken(otherValidToken, env.AUTH_TOKEN_SALT);
  db.prepare("INSERT INTO password_reset_tokens (token_hash, email, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, NULL)")
    .run(tokenHash, "boztiktech@gmail.com", now, now + 900);
  db.prepare("INSERT INTO password_reset_tokens (token_hash, email, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, NULL)")
    .run(otherValidTokenHash, "boztiktech@gmail.com", now - 60, now + 840);

  db.exec(`CREATE TRIGGER fail_cred_insert BEFORE INSERT ON admin_credentials BEGIN SELECT RAISE(ABORT, 'simulated_db_failure'); END;`);

  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    if (args[0] === "unhandled error" && args[1] instanceof Error && args[1].message === "simulated_db_failure") return;
    originalConsoleError(...args);
  };
  let failRes: Response;
  try {
    failRes = await handleAuth(postJson("/api/auth/reset-password", { token, password: "New-Strong-Password-2026!" }), "/reset-password", env);
  } finally {
    console.error = originalConsoleError;
  }
  assert.equal(failRes.status, 500);

  const row = db.prepare("SELECT used_at FROM password_reset_tokens WHERE token_hash = ?").get(tokenHash) as { used_at: number | null };
  assert.equal(row.used_at, null, "Failed credential update must roll back token claim");
  const otherTokenValidation = await handleAuth(
    postJson("/api/auth/reset-password/validate", { token: otherValidToken }),
    "/reset-password/validate",
    env,
  );
  assert.equal(otherTokenValidation.status, 200, "failed reset must leave other valid reset tokens usable");
  console.log("  ok  SQLite adapter rollback preserves token when credential update fails");
}

// ---------------------------------------------------------------------------
// 4. SQLite adapter: backup code single-use, revoked, invalid, and bootstrap
// ---------------------------------------------------------------------------
{
  const { db, d1 } = createLocalD1();
  const bootstrapCode = generateBackupCode();
  const bootstrapHash = await hashBackupCode(bootstrapCode, "s".repeat(32));
  const env = makeEnv(d1, { INITIAL_BACKUP_RECOVERY_CODE_HASH: bootstrapHash });
  const now = Math.floor(Date.now() / 1000);

  // Bootstrap code works once
  const b1 = await handleAuth(postJson("/api/auth/backup-recovery", { code: bootstrapCode, password: "Bootstrap-Password-2026!" }, "198.51.100.2"), "/backup-recovery", env);
  assert.equal(b1.status, 200);
  const b2 = await handleAuth(postJson("/api/auth/backup-recovery", { code: bootstrapCode, password: "Bootstrap-Password-2026!" }, "198.51.100.2"), "/backup-recovery", env);
  assert.equal(b2.status, 400);

  // Normal D1 backup code works once, revoked code rejected
  const c1 = generateBackupCode();
  const c1Hash = await hashBackupCode(c1, env.AUTH_TOKEN_SALT);
  const cRev = generateBackupCode();
  const cRevHash = await hashBackupCode(cRev, env.AUTH_TOKEN_SALT);
  db.prepare("INSERT INTO backup_recovery_codes (code_hash, created_at, used_at, revoked_at) VALUES (?, ?, NULL, NULL)").run(c1Hash, now);
  db.prepare("INSERT INTO backup_recovery_codes (code_hash, created_at, used_at, revoked_at) VALUES (?, ?, NULL, ?)").run(cRevHash, now, now);

  const okBackup = await handleAuth(postJson("/api/auth/backup-recovery", { code: c1, password: "Backup-Password-2026!" }, "198.51.100.3"), "/backup-recovery", env);
  assert.equal(okBackup.status, 200);
  const reuseBackup = await handleAuth(postJson("/api/auth/backup-recovery", { code: c1, password: "Backup-Password-2026!" }, "198.51.100.3"), "/backup-recovery", env);
  assert.equal(reuseBackup.status, 400);
  const revRes = await handleAuth(postJson("/api/auth/backup-recovery", { code: cRev, password: "Backup-Password-2026!" }, "198.51.100.3"), "/backup-recovery", env);
  assert.equal(revRes.status, 400);

  console.log("  ok  SQLite adapter backup code: single-use, revoked rejected, bootstrap one-time");
}

// ---------------------------------------------------------------------------
// 5. Backup code set generation: ten unique hashes, status count, single-use.
// ---------------------------------------------------------------------------
{
  const { db, d1 } = createLocalD1();
  const env = makeEnv(d1);
  const session = await createSession(env, env.ADMIN_USERNAME);
  const headers = {
    Origin: "https://www.boztik.com",
    Authorization: `Bearer ${session.token}`,
    "CF-Connecting-IP": "198.51.100.44",
  };
  const generated = await handleAuth(new Request("https://deliver-api.boztik.com/api/auth/backup-code/regenerate", {
    method: "POST",
    headers,
    body: "{}",
  }), "/backup-code/regenerate", env);
  assert.equal(generated.status, 200);
  const payload = await generated.json() as { codes: string[]; count: number };
  assert.equal(payload.count, 10);
  assert.equal(payload.codes.length, 10);
  assert.equal(new Set(payload.codes).size, 10, "generated recovery codes must be unique");
  const stored = db.prepare("SELECT COUNT(*) AS n FROM backup_recovery_codes WHERE used_at IS NULL AND revoked_at IS NULL")
    .get() as { n: number };
  assert.equal(stored.n, 10, "all ten code hashes should be active");

  const status = await handleAuth(new Request("https://deliver-api.boztik.com/api/auth/backup-code", {
    method: "GET",
    headers,
  }), "/backup-code", env);
  const statusPayload = await status.json() as { active_count: number; has_active_code: boolean };
  assert.equal(statusPayload.active_count, 10);
  assert.equal(statusPayload.has_active_code, true);

  const recovered = await handleAuth(postJson("/api/auth/backup-recovery", {
    code: payload.codes[0],
    password: "Backup-Set-Password-2026!",
  }, "198.51.100.45"), "/backup-recovery", env);
  assert.equal(recovered.status, 200, "a generated code should successfully reset the password");
  const remaining = db.prepare("SELECT COUNT(*) AS n FROM backup_recovery_codes WHERE used_at IS NULL AND revoked_at IS NULL")
    .get() as { n: number };
  assert.equal(remaining.n, 9, "using one code must leave the other nine codes active");
  console.log("  ok  ten-code backup set generation, status, and single-use recovery");
}

// ---------------------------------------------------------------------------
// 6. Concurrent recovery attempts cannot exceed the configured IP limit
// ---------------------------------------------------------------------------
{
  const { d1 } = createLocalD1();
  const env = makeEnv(d1);
  const token = "x".repeat(43);
  const requests = Array.from({ length: 23 }, () =>
    handleAuth(
      postJson("/api/auth/reset-password/validate", { token }, "198.51.100.55"),
      "/reset-password/validate",
      env,
    ),
  );
  const responses = await Promise.all(requests);
  assert.equal(responses.filter((response) => response.status === 400).length, 20);
  assert.equal(responses.filter((response) => response.status === 429).length, 3);
  console.log("  ok  concurrent recovery attempts respect the atomic IP limit");
}

// ---------------------------------------------------------------------------
// 7. Login normalization, invalid hash handling, session lifecycle, and throttle
// ---------------------------------------------------------------------------
{
  const { d1 } = createLocalD1();
  const pw = "Deliver-Admin-Login-2026!";
  const validHash = await hashPassword(pw);
  const env = makeEnv(d1, {
    ADMIN_USERNAME: "  BoztikTech@gmail.com\r\n",
    ADMIN_PASSWORD_HASH: ` ${validHash}\n`,
    LOGIN_MAX_FAILURES: "2",
  });

  // Invalid/malformed hashes must fail closed.
  assert.equal(await verifyPassword(pw, "not-a-hash"), false);
  assert.equal(await verifyPassword(pw, "pbkdf2$999999$" + "11".repeat(16) + "$" + "22".repeat(32)), false);
  assert.equal(await verifyPassword(pw, "pbkdf2$100000$zz$" + "22".repeat(32)), false);

  // Wrong password returns 401 and increments IP throttle.
  const badLogin = await handleAuth(postJson("/api/auth/login", {
    username: "boztiktech@gmail.com",
    password: "wrong-password",
  }, "198.51.100.77"), "/login", env);
  assert.equal(badLogin.status, 401);

  // Trimmed/case-insensitive username and trimmed hash succeed, issuing a valid session.
  const goodLogin = await handleAuth(postJson("/api/auth/login", {
    username: "  boztiktech@gmail.com ",
    password: pw,
  }, "198.51.100.77"), "/login", env);
  assert.equal(goodLogin.status, 200);
  const session = await goodLogin.json() as { ok: boolean; token: string; user: { email: string } };
  assert.equal(session.ok, true);
  assert.equal(session.user.email, "BoztikTech@gmail.com");

  const meRes = await handleAuth(new Request("https://deliver-api.boztik.com/api/auth/me", {
    method: "GET",
    headers: { Authorization: `Bearer ${session.token}` },
  }), "/me", env);
  assert.equal(meRes.status, 200);

  // Rate limit triggers after LOGIN_MAX_FAILURES consecutive failures.
  const fail1 = await handleAuth(postJson("/api/auth/login", {
    username: "boztiktech@gmail.com",
    password: "wrong",
  }, "198.51.100.78"), "/login", env);
  assert.equal(fail1.status, 401);
  const fail2 = await handleAuth(postJson("/api/auth/login", {
    username: "boztiktech@gmail.com",
    password: "wrong",
  }, "198.51.100.78"), "/login", env);
  assert.equal(fail2.status, 401);
  const blocked = await handleAuth(postJson("/api/auth/login", {
    username: "boztiktech@gmail.com",
    password: pw,
  }, "198.51.100.78"), "/login", env);
  assert.equal(blocked.status, 429);
  // Emergency master password remains usable when a D1 password row overrides
  // ADMIN_PASSWORD_HASH, but it never changes the primary credential.
  const masterDb = createLocalD1();
  const primaryPassword = "Primary-D1-Password-2026!";
  const masterPassword = "Emergency-Master-Password-2026!";
  const masterEnv = makeEnv(masterDb.d1, {
    ADMIN_MASTER_PASSWORD_HASH: await hashPassword(masterPassword),
  });
  masterDb.db.prepare(
    "INSERT INTO admin_credentials (id, email, password_hash, updated_at) VALUES (1, ?, ?, ?)",
  ).run(masterEnv.ADMIN_USERNAME, await hashPassword(primaryPassword), Math.floor(Date.now() / 1000));
  assert.equal(await authenticateWithMethod(masterEnv, masterEnv.ADMIN_USERNAME, primaryPassword), "primary");
  assert.equal(await authenticateWithMethod(masterEnv, masterEnv.ADMIN_USERNAME, masterPassword), "master");
  assert.equal(await authenticateWithMethod(masterEnv, masterEnv.ADMIN_USERNAME, "not-the-master"), null);
  assert.equal(await authenticateWithMethod(masterEnv, "attacker@example.test", masterPassword), null);
  const masterLogin = await handleAuth(postJson("/api/auth/login", {
    username: masterEnv.ADMIN_USERNAME,
    password: masterPassword,
  }, "198.51.100.79"), "/login", masterEnv);
  assert.equal(masterLogin.status, 200, "emergency master password should issue a normal revocable session");
  const primaryStillWorks = await handleAuth(postJson("/api/auth/login", {
    username: masterEnv.ADMIN_USERNAME,
    password: primaryPassword,
  }, "198.51.100.80"), "/login", masterEnv);
  assert.equal(primaryStillWorks.status, 200, "master login must not replace the primary password");

  // The emergency credential must also remain available if the primary Worker
  // hash is absent and there is no D1 credential row.
  const masterOnlyEnv = makeEnv(createLocalD1().d1, {
    ADMIN_PASSWORD_HASH: "",
    ADMIN_MASTER_PASSWORD_HASH: await hashPassword(masterPassword),
  });
  const masterOnlyLogin = await handleAuth(postJson("/api/auth/login", {
    username: masterOnlyEnv.ADMIN_USERNAME,
    password: masterPassword,
  }, "198.51.100.81"), "/login", masterOnlyEnv);
  assert.equal(masterOnlyLogin.status, 200, "master login must work independently of the primary password hash");
  console.log("  ok  independent emergency master password, D1 precedence, and normal session issuance");
  console.log("  ok  login normalization, invalid hash handling, session verification, and rate limiting");
}

console.log("\nAll auth recovery SQLite adapter unit tests passed.");
