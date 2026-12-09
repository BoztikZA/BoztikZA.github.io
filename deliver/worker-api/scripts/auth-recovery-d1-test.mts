import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer } from "node:net";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { hashPassword } from "../src/lib/auth.ts";
import {
  generateBackupCode,
  generateResetToken,
  hashBackupCode,
  hashResetToken,
} from "../src/lib/recovery.ts";

const execFileAsync = promisify(execFile);
const workerRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(workerRoot, "..", "..");
const wranglerCli = join(workerRoot, "node_modules", "wrangler", "bin", "wrangler.js");
const databaseName = "auth-recovery-local-test";
const databaseId = "00000000-0000-0000-0000-000000000001";
const adminEmail = "recovery-admin@example.test";
const tokenSalt = "local-only-auth-recovery-test-salt-123456";
const initialPassword = "Initial-Local-Test-Password-2026!";
const basePassword = "Recovery-Local-Test-Password-2026!";
const origin = "https://www.boztik.com";
const testIpBase = 20;

if (!existsSync(wranglerCli)) {
  throw new Error("Wrangler is not installed. Run npm ci in deliver/worker-api before this local-only test.");
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

async function findFreePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>((resolveClose, reject) => {
    server.close((error) => error ? reject(error) : resolveClose());
  });
  return port;
}

async function runWrangler(args: string[]): Promise<void> {
  try {
    await execFileAsync(process.execPath, [wranglerCli, ...args], {
      cwd: workerRoot,
      windowsHide: true,
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    const result = error as Error & { stdout?: string; stderr?: string };
    throw new Error(`Local Wrangler command failed.\n${result.stdout || ""}\n${result.stderr || result.message}`);
  }
}

function escapeSql(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function makeIp(): string {
  return `198.51.100.${testIpBase + nextIp++}`;
}

let nextIp = 0;
let workerProcess: ChildProcessWithoutNullStreams | null = null;
let workerOutput = "";
let persistPath = "";
let workerUrl = "";
let currentPassword = initialPassword;

async function stopWorker(): Promise<void> {
  if (!workerProcess || workerProcess.exitCode !== null || workerProcess.signalCode !== null) return;
  const child = workerProcess;
  const exited = new Promise<void>((resolveExit) => {
    child.once("exit", () => resolveExit());
  });
  child.kill("SIGINT");
  await Promise.race([
    exited,
    new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 5_000)),
  ]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill();
    await Promise.race([
      exited,
      new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 5_000)),
    ]);
  }
  if (child.exitCode === null && child.signalCode === null) {
    throw new Error("Local Wrangler process did not stop; refusing to remove its live D1 state.");
  }
  workerProcess = null;
}

async function removeTempRoot(): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await rm(tempRoot, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY") throw error;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 300));
    }
  }
  throw new Error("Could not remove the isolated local D1 test directory after retries.");
}

async function waitForWorker(): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (workerProcess?.exitCode !== null && workerProcess?.exitCode !== undefined) {
      throw new Error(`Local Worker exited before becoming ready.\n${workerOutput}`);
    }
    try {
      const response = await fetch(`${workerUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // The local server is still starting.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
  }
  throw new Error(`Local Worker did not become ready.\n${workerOutput}`);
}

async function executeLocalSql(configPath: string, sql: string): Promise<void> {
  await runWrangler([
    "d1",
    "execute",
    databaseName,
    "--local",
    "--config",
    configPath,
    "--persist-to",
    persistPath,
    "--command",
    sql,
  ]);
}

async function seedResetToken(
  configPath: string,
  expiresAt: number,
  usedAt: number | null = null,
  createdAt = Math.floor(Date.now() / 1000),
): Promise<string> {
  const token = generateResetToken();
  const hash = await hashResetToken(token, tokenSalt);
  const usedSql = usedAt === null ? "NULL" : String(usedAt);
  await executeLocalSql(
    configPath,
    `INSERT INTO password_reset_tokens (token_hash, email, created_at, expires_at, used_at) VALUES (${escapeSql(hash)}, ${escapeSql(adminEmail)}, ${createdAt}, ${expiresAt}, ${usedSql})`,
  );
  return token;
}

async function seedBackupCode(configPath: string): Promise<string> {
  const code = generateBackupCode();
  const hash = await hashBackupCode(code, tokenSalt);
  const now = Math.floor(Date.now() / 1000);
  await executeLocalSql(
    configPath,
    `INSERT INTO backup_recovery_codes (code_hash, created_at, used_at, revoked_at) VALUES (${escapeSql(hash)}, ${now}, NULL, NULL)`,
  );
  return code;
}

async function api(
  path: string,
  options: { method?: string; body?: unknown; token?: string; ip?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    Origin: origin,
    "CF-Connecting-IP": options.ip || makeIp(),
  };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  return fetch(`${workerUrl}${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

async function signIn(password = currentPassword): Promise<string> {
  const response = await api("/api/auth/login", {
    method: "POST",
    body: { username: adminEmail, password },
  });
  assert.equal(response.status, 200, "test admin login should succeed");
  const data = await response.json() as { token: string };
  assert.ok(data.token);
  return data.token;
}

async function recoveryRequest(path: string, body: unknown, ip = makeIp()): Promise<Response> {
  return api(path, { method: "POST", body, ip });
}

async function assertSessionStatus(token: string, expectedStatus: number): Promise<void> {
  const response = await api("/api/auth/me", { token });
  assert.equal(response.status, expectedStatus, "session state should match the recovery result");
}

const tempRoot = await mkdtemp(join(tmpdir(), "boztik-auth-recovery-d1-"));
persistPath = join(tempRoot, "wrangler-state");
const migrationsPath = join(tempRoot, "migrations");
const configPath = join(tempRoot, "wrangler.toml");
const port = await findFreePort();
workerUrl = `http://127.0.0.1:${port}`;

try {
  await mkdir(migrationsPath, { recursive: true });
  await mkdir(persistPath, { recursive: true });
  await copyFile(
    join(workerRoot, "migrations", "0030_auth_recovery.sql"),
    join(migrationsPath, "0030_auth_recovery.sql"),
  );
  await copyFile(
    join(workerRoot, "migrations", "0031_command_centre_totp.sql"),
    join(migrationsPath, "0031_command_centre_totp.sql"),
  );

  const passwordHash = await hashPassword(initialPassword);
  const mainPath = join(workerRoot, "src", "index.ts").replace(/\\/g, "/");
  const migrationPath = "migrations";
  const config = [
    `name = ${tomlString("auth-recovery-local-test")}`,
    `main = ${tomlString(mainPath)}`,
    `compatibility_date = ${tomlString("2026-09-01")}`,
    "",
    "[[d1_databases]]",
    `binding = ${tomlString("DB")}`,
    `database_name = ${tomlString(databaseName)}`,
    `database_id = ${tomlString(databaseId)}`,
    `migrations_dir = ${tomlString(migrationPath)}`,
    "",
    "[vars]",
    `PUBLIC_ORIGIN = ${tomlString(origin)}`,
    `ALLOWED_ORIGINS = ${tomlString(origin)}`,
    `STORAGE_LIMIT_BYTES = ${tomlString("3221225472")}`,
    `MAX_UPLOAD_BYTES = ${tomlString("94371840")}`,
    `MAX_FILES_PER_DELIVERY = ${tomlString("20")}`,
    `SESSION_HOURS = ${tomlString("24")}`,
    `DEFAULT_EXPIRY_HOURS = ${tomlString("24")}`,
    `ABANDONED_UPLOAD_GRACE_HOURS = ${tomlString("6")}`,
    `RATE_LIMIT_PUBLIC_PER_MINUTE = ${tomlString("120")}`,
    `LOGIN_MAX_FAILURES = ${tomlString("8")}`,
    `PAGE_ANALYTICS_ALLOWED = ${tomlString("1")}`,
    `ADMIN_USERNAME = ${tomlString(adminEmail)}`,
    `ADMIN_PASSWORD_HASH = ${tomlString(passwordHash)}`,
    `AUTH_TOKEN_SALT = ${tomlString(tokenSalt)}`,
    `ADMIN_RECOVERY_EMAIL = ${tomlString(adminEmail)}`,
    "",
  ].join("\n");
  await writeFile(configPath, config, "utf8");

  await executeLocalSql(
    configPath,
    `CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)`,
  );
  await executeLocalSql(
    configPath,
    `CREATE TABLE auth_throttle (key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, failures INTEGER NOT NULL DEFAULT 0)`,
  );

  await runWrangler([
    "d1",
    "migrations",
    "apply",
    databaseName,
    "--local",
    "--config",
    configPath,
    "--persist-to",
    persistPath,
    "--force",
  ]);

  workerProcess = spawn(
    process.execPath,
    [
      wranglerCli,
      "dev",
      "--local",
      "--config",
      configPath,
      "--persist-to",
      persistPath,
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      cwd: workerRoot,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  workerProcess.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    workerOutput = (workerOutput + chunk).slice(-12_000);
  });
  workerProcess.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    workerOutput = (workerOutput + chunk).slice(-12_000);
  });

  await waitForWorker();
  console.log("  ok  migrations 0030 and 0031 applied to an isolated local D1 database");

  let now = Math.floor(Date.now() / 1000);
  const olderToken = await seedResetToken(configPath, now + 840, null, now - 60);
  let token = await seedResetToken(configPath, now + 900, null, now);
  let session = await signIn();
  let response = await recoveryRequest("/api/auth/reset-password", {
    token,
    password: "Reset-Success-Password-2026!",
  });
  assert.equal(response.status, 200, "valid reset token should reset the password");
  await assertSessionStatus(session, 401);
  assert.equal(
    (await recoveryRequest("/api/auth/reset-password", {
      token,
      password: "Reset-Reuse-Password-2026!",
    })).status,
    400,
    "used reset token must be rejected",
  );
  currentPassword = "Reset-Success-Password-2026!";
  assert.equal(
    (await recoveryRequest("/api/auth/reset-password/validate", { token: olderToken })).status,
    400,
    "successful reset must invalidate other outstanding tokens for the account",
  );
  const sessionAfterReset = await signIn();
  assert.equal(
    (await recoveryRequest("/api/auth/reset-password", {
      token: olderToken,
      password: "Old-Token-Password-2026!",
    })).status,
    400,
    "an invalidated token must not reset the password",
  );
  await assertSessionStatus(sessionAfterReset, 200);
  console.log("  ok  valid reset, session invalidation, and used-token rejection");

  now = Math.floor(Date.now() / 1000);
  token = await seedResetToken(configPath, now - 1);
  response = await recoveryRequest("/api/auth/reset-password", {
    token,
    password: "Expired-Token-Password-2026!",
  });
  assert.equal(response.status, 400, "expired reset token must be rejected");

  token = await seedResetToken(configPath, now + 900, now);
  response = await recoveryRequest("/api/auth/reset-password", {
    token,
    password: "Used-Token-Password-2026!",
  });
  assert.equal(response.status, 400, "previously used reset token must be rejected");
  console.log("  ok  expired and previously used reset tokens rejected");

  const otherValidToken = await seedResetToken(
    configPath,
    Math.floor(Date.now() / 1000) + 840,
    null,
    Math.floor(Date.now() / 1000) - 60,
  );
  token = await seedResetToken(configPath, Math.floor(Date.now() / 1000) + 900);
  session = await signIn();
  await executeLocalSql(
    configPath,
    "CREATE TRIGGER fail_admin_credentials BEFORE INSERT ON admin_credentials BEGIN SELECT RAISE(ABORT, 'simulated local failure'); END",
  );
  response = await recoveryRequest("/api/auth/reset-password", {
    token,
    password: "Rollback-Reset-Password-2026!",
  });
  assert.equal(response.status, 500, "failed credential write should fail the reset");
  await assertSessionStatus(session, 200);
  assert.equal(
    (await recoveryRequest("/api/auth/reset-password/validate", { token: otherValidToken })).status,
    200,
    "failed reset must leave other valid reset tokens usable",
  );
  await executeLocalSql(configPath, "DROP TRIGGER fail_admin_credentials");

  response = await recoveryRequest("/api/auth/reset-password", {
    token,
    password: "Rollback-Reset-Password-2026!",
  });
  assert.equal(response.status, 200, "failed reset must leave the token reusable");
  await assertSessionStatus(session, 401);
  assert.equal(
    (await recoveryRequest("/api/auth/reset-password/validate", { token: otherValidToken })).status,
    400,
    "successful retry must invalidate the other outstanding token",
  );
  currentPassword = "Rollback-Reset-Password-2026!";
  console.log("  ok  reset transaction rollback preserves token and session");

  token = await seedResetToken(configPath, Math.floor(Date.now() / 1000) + 900);
  const resetPasswords = [
    "Concurrent-Reset-Password-A-2026!",
    "Concurrent-Reset-Password-B-2026!",
  ];
  const concurrentResetResponses = await Promise.all(
    resetPasswords.map((password) => recoveryRequest("/api/auth/reset-password", { token, password })),
  );
  assert.deepEqual(
    concurrentResetResponses.map((result) => result.status).sort((a, b) => a - b),
    [200, 400],
    "only one concurrent request may consume a reset token",
  );
  currentPassword = resetPasswords[concurrentResetResponses.findIndex((result) => result.status === 200)]!;
  console.log("  ok  concurrent reset-token claim is single-use");

  let backupCode = await seedBackupCode(configPath);
  session = await signIn();
  response = await recoveryRequest("/api/auth/backup-recovery", {
    code: backupCode,
    password: "Backup-Recovery-Password-2026!",
  });
  assert.equal(response.status, 200, "valid backup code should reset the password");
  await assertSessionStatus(session, 401);
  assert.equal(
    (await recoveryRequest("/api/auth/backup-recovery", {
      code: backupCode,
      password: "Backup-Reuse-Password-2026!",
    })).status,
    400,
    "used backup code must be rejected",
  );
  currentPassword = "Backup-Recovery-Password-2026!";
  console.log("  ok  backup recovery is single-use and invalidates sessions");

  backupCode = await seedBackupCode(configPath);
  session = await signIn();
  await executeLocalSql(
    configPath,
    "CREATE TRIGGER fail_admin_credentials BEFORE INSERT ON admin_credentials BEGIN SELECT RAISE(ABORT, 'simulated local failure'); END",
  );
  response = await recoveryRequest("/api/auth/backup-recovery", {
    code: backupCode,
    password: "Rollback-Backup-Password-2026!",
  });
  assert.equal(response.status, 500, "failed credential write should fail backup recovery");
  await assertSessionStatus(session, 200);
  await executeLocalSql(configPath, "DROP TRIGGER fail_admin_credentials");

  response = await recoveryRequest("/api/auth/backup-recovery", {
    code: backupCode,
    password: "Rollback-Backup-Password-2026!",
  });
  assert.equal(response.status, 200, "failed backup recovery must leave the code reusable");
  await assertSessionStatus(session, 401);
  currentPassword = "Rollback-Backup-Password-2026!";
  console.log("  ok  backup transaction rollback preserves code and session");

  backupCode = await seedBackupCode(configPath);
  const concurrentBackupPasswords = [
    "Concurrent-Backup-Password-A-2026!",
    "Concurrent-Backup-Password-B-2026!",
  ];
  const concurrentBackupResponses = await Promise.all(
    concurrentBackupPasswords.map((password) =>
      recoveryRequest("/api/auth/backup-recovery", { code: backupCode, password }),
    ),
  );
  assert.deepEqual(
    concurrentBackupResponses.map((result) => result.status).sort((a, b) => a - b),
    [200, 400],
    "only one concurrent request may consume a backup code",
  );
  currentPassword = concurrentBackupPasswords[concurrentBackupResponses.findIndex((result) => result.status === 200)]!;
  console.log("  ok  concurrent backup-code claim is single-use");

  assert.equal((await api("/api/auth/backup-code")).status, 401, "backup-code status requires authentication");
  assert.equal(
    (await api("/api/auth/backup-code/regenerate", { method: "POST", body: {} })).status,
    401,
    "backup-code regeneration requires authentication",
  );

  session = await signIn();
  const firstCodeResponse = await api("/api/auth/backup-code/regenerate", {
    method: "POST",
    body: {},
    token: session,
  });
  assert.equal(firstCodeResponse.status, 200);
  const firstPayload = await firstCodeResponse.json() as { codes: string[]; count: number };
  assert.equal(firstPayload.count, 10);
  assert.equal(firstPayload.codes.length, 10);
  const firstCode = firstPayload.codes[0]!;
  assert.ok(firstCode);

  const secondCodeResponse = await api("/api/auth/backup-code/regenerate", {
    method: "POST",
    body: {},
    token: session,
  });
  assert.equal(secondCodeResponse.status, 200);
  const secondPayload = await secondCodeResponse.json() as { codes: string[]; count: number };
  assert.equal(secondPayload.count, 10);
  assert.equal(secondPayload.codes.length, 10);
  const secondCode = secondPayload.codes[0]!;
  assert.ok(secondCode);
  assert.notEqual(firstCode, secondCode);

  const statusResponse = await api("/api/auth/backup-code", { token: session });
  assert.equal(statusResponse.status, 200);
  const statusPayload = await statusResponse.json() as { has_active_code: boolean; active_count: number };
  assert.equal(statusPayload.has_active_code, true);
  assert.equal(statusPayload.active_count, 10);

  assert.equal(
    (await recoveryRequest("/api/auth/backup-recovery", {
      code: firstCode,
      password: "Revoked-Backup-Password-2026!",
    })).status,
    400,
    "regeneration must revoke the previous code",
  );
  response = await recoveryRequest("/api/auth/backup-recovery", {
    code: secondCode,
    password: "Regenerated-Backup-Password-2026!",
  });
  assert.equal(response.status, 200, "the current generated code should work");
  await assertSessionStatus(session, 401);
  currentPassword = "Regenerated-Backup-Password-2026!";
  console.log("  ok  authenticated regeneration revokes the old code and preserves the new one");

  const invalidToken = "x".repeat(43);
  const concurrentValidation = await Promise.all(
    Array.from({ length: 23 }, () =>
      recoveryRequest(
        "/api/auth/reset-password/validate",
        { token: invalidToken },
        "198.51.100.240",
      ),
    ),
  );
  assert.equal(concurrentValidation.filter((result) => result.status === 400).length, 20);
  assert.equal(concurrentValidation.filter((result) => result.status === 429).length, 3);
  console.log("  ok  concurrent requests respect the D1-backed recovery rate limit");
} catch (error) {
  await stopWorker();
  throw error instanceof Error && workerOutput
    ? new Error(`${error.message}\n\nLocal Worker output:\n${workerOutput}`)
    : error;
} finally {
  await stopWorker();
  await removeTempRoot();
}

console.log("\nAll isolated local D1 recovery integration tests passed.");
