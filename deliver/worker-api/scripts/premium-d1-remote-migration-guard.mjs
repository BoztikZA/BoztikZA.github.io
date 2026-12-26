#!/usr/bin/env node
/**
 * Command-level guard for remote D1 migrations (`npm run db:migrate:remote`).
 *
 * WHAT THIS IS: a deliberate-ceremony guard. It refuses to start the remote
 * migration unless every condition below holds, and it never invokes Wrangler
 * when any condition fails.
 *
 * WHAT THIS IS NOT: a security boundary. Anyone with Wrangler and Cloudflare
 * credentials can still run `npx wrangler d1 migrations apply ... --remote`
 * directly and bypass this script entirely. Applying requires a second command
 * with three manually supplied values copied after reviewing the displayed list.
 *
 * Modes:
 *   node scripts/premium-d1-remote-migration-guard.mjs                 review and display the remote list only
 *   node scripts/premium-d1-remote-migration-guard.mjs --print-digest  print the local release digest only
 *   node scripts/premium-d1-remote-migration-guard.mjs --confirm-database-id ID --confirm-migration-digest SHA --confirm-pending-list-digest SHA
 *
 * --print-digest prints one line (the digest). It reads migration files only,
 * performs no network access, and authorises nothing.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, join, relative, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const WORKER_ROOT = resolve(HERE, "..");
const REPO_ROOT = resolve(WORKER_ROOT, "../..");
const MIGRATIONS_DIR = join(WORKER_ROOT, "migrations");
const CONFIG_FILE = join(WORKER_ROOT, "wrangler.toml");
const PREFLIGHT_SCRIPT = join(HERE, "premium-d1-migration-preflight.mjs");

export const EXPECTED = Object.freeze({
  databaseName: "boztik-deliver",
  databaseId: "280c1ef6-fdd7-4dda-90d9-55686e25ea2f",
  baseline: "0040_spotlight_cleanup_retries.sql",
  maxBackupAgeMs: 24 * 60 * 60 * 1000,
  clockSkewMs: 5 * 60 * 1000,
});

// Any non-empty value counts: fail closed, even for CI=false.
export const CI_ENV_NAMES = Object.freeze([
  "CI", "GITHUB_ACTIONS", "CF_PAGES", "WORKERS_CI", "GITLAB_CI", "CIRCLECI",
  "BUILDKITE", "JENKINS_URL", "TF_BUILD", "TEAMCITY_VERSION", "CODEBUILD_BUILD_ID",
]);

export const ENV = Object.freeze({
  accountId: "CLOUDFLARE_ACCOUNT_ID",
  confirmAccountId: "BOZTIK_CONFIRM_CLOUDFLARE_ACCOUNT_ID",
  confirmDatabaseId: "BOZTIK_CONFIRM_D1_DATABASE_ID",
  planReviewed: "BOZTIK_PLAN_REVIEWED_DIGEST",
  backupPath: "BOZTIK_VERIFIED_BACKUP_PATH",
  backupSha: "BOZTIK_CONFIRM_BACKUP_SHA256",
});

const HEX64 = /^[0-9a-f]{64}$/;
const ACCOUNT_ID = /^[0-9a-f]{32}$/;

/** SHA-256 over every migration file (name + content hash) bound to the target database. */
export function computeReleaseDigest(migrationsDir = MIGRATIONS_DIR) {
  const names = readdirSync(migrationsDir).filter((n) => /^\d{4}_.+\.sql$/.test(n)).sort();
  if (!names.length) throw new Error("no migration files found");
  const lines = names
    .map((n) => `${n}\t${createHash("sha256").update(readFileSync(join(migrationsDir, n))).digest("hex")}\n`)
    .join("");
  return createHash("sha256")
    .update(`boztik-d1-release-v1\n${EXPECTED.databaseName}\n${EXPECTED.databaseId}\n${lines}`)
    .digest("hex");
}

/** Strict check of the D1 target Wrangler will resolve from wrangler.toml. Returns failure strings. */
export function checkWranglerConfig(text) {
  const failures = [];
  const blocks = text.split(/^\[\[d1_databases\]\]\s*$/m).slice(1);
  if (blocks.length !== 1) return [`wrangler.toml must contain exactly one [[d1_databases]] block (found ${blocks.length})`];
  if (/^\[env\./m.test(text)) failures.push("wrangler.toml contains [env.*] sections that could redirect the database");
  if ((text.match(/database_id\s*=/g) || []).length !== 1) failures.push("wrangler.toml must contain exactly one database_id");
  const block = blocks[0].split(/^\[/m)[0];
  const name = /^\s*database_name\s*=\s*"([^"]*)"/m.exec(block)?.[1];
  const id = /^\s*database_id\s*=\s*"([^"]*)"/m.exec(block)?.[1];
  if (name !== EXPECTED.databaseName) failures.push("wrangler.toml database_name is not the expected production database");
  if (id !== EXPECTED.databaseId) failures.push("wrangler.toml database_id is not the expected production database ID");
  return failures;
}

function defaultVerifyBackup(path) {
  const stat = statSync(path);
  const res = spawnSync(process.execPath, [PREFLIGHT_SCRIPT, "--verify-backup", path], { encoding: "utf8" });
  if (res.status !== 0) return { ok: false, reason: "backup replay verification failed" };
  try {
    const backup = JSON.parse(res.stdout).backup;
    const ok = backup && HEX64.test(backup.sha256) && backup.latestMigration === EXPECTED.baseline && backup.premiumMigrationsApplied === 0;
    return ok ? { ok: true, sha256: backup.sha256, mtimeMs: stat.mtimeMs } : { ok: false, reason: "backup verifier output was not at the expected baseline" };
  } catch {
    return { ok: false, reason: "backup verifier output could not be parsed" };
  }
}

function defaultRunWrangler(args, { capture = false } = {}) {
  // Fixed argument vector; no operator-supplied text reaches the command line.
  const res = spawnSync("npx", ["wrangler", ...args], {
    cwd: WORKER_ROOT,
    encoding: "utf8",
    stdio: capture ? ["inherit", "pipe", "inherit"] : "inherit",
    shell: process.platform === "win32",
  });
  return { status: res.status ?? 1, stdout: res.stdout ?? "" };
}

/** Evaluate every guard condition. Never invokes Wrangler. */
export function evaluateGate({ argv, env, configText, digest, verifyBackup = defaultVerifyBackup, now = Date.now() }) {
  const failures = [];
  if (argv.length !== 0) failures.push("unexpected argument(s); this command takes no arguments");

  for (const name of CI_ENV_NAMES) if (env[name]) failures.push(`CI/automation environment detected (${name}); remote migrations must never run from automation`);

  const account = env[ENV.accountId] ?? "";
  if (!ACCOUNT_ID.test(account)) failures.push(`${ENV.accountId} must be set to the 32-character Cloudflare account ID`);
  else if (env[ENV.confirmAccountId] !== account) failures.push(`${ENV.confirmAccountId} must be typed out and equal ${ENV.accountId}`);

  if (env[ENV.confirmDatabaseId] !== EXPECTED.databaseId) failures.push(`${ENV.confirmDatabaseId} must equal the exact production D1 database ID`);
  failures.push(...checkWranglerConfig(configText));

  if (env[ENV.planReviewed] !== digest) failures.push(`${ENV.planReviewed} is missing or stale; re-review the plan and run --print-digest`);

  const backupPath = env[ENV.backupPath];
  if (!backupPath) failures.push(`${ENV.backupPath} must point to a freshly exported SQL backup`);
  else {
    const abs = resolve(backupPath);
    const rel = relative(REPO_ROOT, abs);
    if (!rel.startsWith("..") && !isAbsolute(rel)) failures.push("backup must be stored outside the Git repository");
    else {
      let result;
      try { result = verifyBackup(abs); } catch { result = { ok: false, reason: "backup file could not be read" }; }
      if (!result.ok) failures.push(result.reason || "backup verification failed");
      else {
        const age = now - result.mtimeMs;
        if (age > EXPECTED.maxBackupAgeMs) failures.push("backup is older than 24 hours; export a fresh one");
        if (age < -EXPECTED.clockSkewMs) failures.push("backup timestamp is in the future");
        if (env[ENV.backupSha] !== result.sha256) failures.push(`${ENV.backupSha} must equal the verified backup SHA-256`);
      }
    }
  }
  return { ok: failures.length === 0, failures };
}

/**
 * Parse a separate, deliberate confirmation invocation. Review mode (no args)
 * can only display the list; it can never apply migrations.
 */
function parseConfirmationArgs(argv) {
  if (argv.length === 0) return { mode: "review" };
  if (
    argv.length === 6 &&
    argv[0] === "--confirm-database-id" &&
    argv[2] === "--confirm-migration-digest" &&
    argv[4] === "--confirm-pending-list-digest" &&
    EXPECTED.databaseId === argv[1] &&
    HEX64.test(argv[3]) &&
    HEX64.test(argv[5])
  ) {
    return {
      mode: "apply",
      databaseId: argv[1],
      migrationDigest: argv[3],
      pendingListDigest: argv[5],
    };
  }
  return null;
}

/** Returns a process exit code. */
export function main({
  argv, env, runWrangler = defaultRunWrangler, verifyBackup = defaultVerifyBackup, now = Date.now(),
  migrationsDir = MIGRATIONS_DIR, configPath = CONFIG_FILE, out = console.log, err = console.error,
}) {
  if (argv.length === 1 && argv[0] === "--print-digest") {
    try { out(computeReleaseDigest(migrationsDir)); return 0; } catch { err("REFUSED: could not compute the release digest"); return 1; }
  }

  const confirmation = parseConfirmationArgs(argv);
  if (!confirmation) {
    err("REFUSED: use no arguments to review the remote migration list, or provide all three exact confirmation arguments for a separate apply invocation.");
    return 1;
  }

  let digest; let configText;
  try { digest = computeReleaseDigest(migrationsDir); configText = readFileSync(configPath, "utf8"); }
  catch { err("REFUSED: could not read migrations or wrangler.toml"); return 1; }

  if (confirmation.mode === "apply" && confirmation.migrationDigest !== digest) {
    err("REFUSED: confirmed migration digest does not match the current migration files. Nothing was applied.");
    return 1;
  }

  const gate = evaluateGate({ argv: [], env, configText, digest, verifyBackup, now });
  if (!gate.ok) {
    err("REFUSED: remote D1 migration blocked. Nothing was run.");
    for (const f of gate.failures) err(` - ${f}`);
    return 1;
  }

  // whoami --json reports accounts available to the active Wrangler credentials.
  // This is independent of CLOUDFLARE_ACCOUNT_ID and the operator's typed copy.
  const whoami = runWrangler(["whoami", "--json"], { capture: true });
  let whoamiData = null;
  try { whoamiData = JSON.parse(whoami.stdout); } catch { /* fail closed below */ }
  const authenticatedAccountIds = Array.isArray(whoamiData?.accounts)
    ? whoamiData.accounts.map((account) => account?.id).filter((id) => typeof id === "string")
    : [];
  if (whoami.status !== 0 || whoamiData?.loggedIn === false || !authenticatedAccountIds.includes(env[ENV.accountId])) {
    err("REFUSED: Wrangler's authenticated identity did not independently confirm access to the confirmed Cloudflare account. Nothing was applied.");
    return 1;
  }

  // Read-only live D1 identity check, after authenticated account verification.
  const info = runWrangler(["d1", "info", EXPECTED.databaseName, "--json", "--config", "wrangler.toml"], { capture: true });
  let liveId = null;
  try { liveId = JSON.parse(info.stdout)?.uuid ?? null; } catch { /* fail closed below */ }
  if (info.status !== 0 || liveId !== EXPECTED.databaseId) {
    err("REFUSED: live database identity could not be confirmed against the expected D1 database ID. Nothing was applied.");
    return 1;
  }

  // Always capture and explicitly display the list before any apply decision.
  const list = runWrangler(["d1", "migrations", "list", EXPECTED.databaseName, "--remote", "--config", "wrangler.toml"], { capture: true });
  if (list.status !== 0) {
    err("REFUSED: could not list remote migrations. Nothing was applied.");
    return 1;
  }
  const listOutput = String(list.stdout ?? "");
  if (!listOutput.trim()) {
    err("REFUSED: Wrangler returned an empty remote migration list. Nothing was applied.");
    return 1;
  }
  out(listOutput.trimEnd());
  const pendingListDigest = createHash("sha256").update(listOutput).digest("hex");
  out(`Target database ID: ${EXPECTED.databaseId}`);
  out(`Local migration digest: ${digest}`);
  out(`Pending migration-list SHA-256: ${pendingListDigest}`);

  if (confirmation.mode === "review") {
    out("REVIEW ONLY: no migrations were applied. Inspect the list above. If it is correct, run a separate command with the exact database ID, migration digest and pending-list digest shown above.");
    return 0;
  }

  if (confirmation.databaseId !== EXPECTED.databaseId || confirmation.pendingListDigest !== pendingListDigest) {
    err("REFUSED: confirmation does not match the reviewed target and current pending migration list. Nothing was applied.");
    return 1;
  }

  out("The separately supplied confirmation matches this target, migration set and pending list. Applying migrations now.");
  return runWrangler(["d1", "migrations", "apply", EXPECTED.databaseName, "--remote", "--config", "wrangler.toml"]).status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main({ argv: process.argv.slice(2), env: process.env });
}
