#!/usr/bin/env node
/**
 * Tests for the remote D1 migration command guard.
 * No Wrangler, network or production access is used. A spy stands in for Wrangler
 * in-process, and a PATH shim named `npx` stands in for it in real-process runs.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync, copyFileSync, utimesSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { EXPECTED, ENV, CI_ENV_NAMES, computeReleaseDigest, checkWranglerConfig, main } from "./premium-d1-remote-migration-guard.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = resolve(HERE, "..");
const REPO = resolve(ROOT, "../..");
const GUARD = join(HERE, "premium-d1-remote-migration-guard.mjs");
const tmp = mkdtempSync(join(tmpdir(), "boztik-guard-"));
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const digest = computeReleaseDigest();
const realConfig = readFileSync(join(ROOT, "wrangler.toml"), "utf8");

// A minimal, valid pre-Premium export: ledger at the 0040 baseline.
const backup = join(tmp, "backup.sql");
writeFileSync(backup, "CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT);\nINSERT INTO d1_migrations (name) VALUES ('0040_spotlight_cleanup_retries.sql');\n");
const backupSha = (() => { const r = spawnSync(process.execPath, [join(HERE, "premium-d1-migration-preflight.mjs"), "--verify-backup", backup], { encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout).backup.sha256; })();

function goodEnv(overrides = {}) {
  return {
    [ENV.accountId]: ACCOUNT, [ENV.confirmAccountId]: ACCOUNT, [ENV.confirmDatabaseId]: EXPECTED.databaseId,
    [ENV.planReviewed]: digest, [ENV.backupPath]: backup, [ENV.backupSha]: backupSha,
    ...overrides,
  };
}
function run(argv, env, extra = {}) {
  const calls = []; const errors = []; const outs = [];
  const runWrangler = (args, opts) => {
    calls.push(args);
    if (extra.wrangler) return extra.wrangler(args, opts);
    if (args[0] === "whoami") return { status: 0, stdout: JSON.stringify({ loggedIn: true, accounts: [{ id: ACCOUNT, name: "Test account" }] }) };
    if (args[1] === "info") return { status: 0, stdout: JSON.stringify({ uuid: EXPECTED.databaseId }) };
    if (args[2] === "list") return { status: 0, stdout: "pending list\\n" };
    return { status: 0, stdout: "" };
  };
  const code = main({ argv, env, runWrangler, out: (s) => outs.push(s), err: (s) => errors.push(s), ...extra.main });
  return { code, calls, errors: errors.join("\n"), outs };
}
function refused(name, argv, env, extra) {
  const r = run(argv, env, extra);
  assert.equal(r.code, 1, `${name}: expected refusal`);
  assert.equal(r.calls.length, 0, `${name}: Wrangler must never be invoked`);
  assert.match(r.errors, /REFUSED/, name);
  console.log(`ok  refused: ${name}`);
  return r;
}
function ok(name, fn) { fn(); console.log(`ok  ${name}`); }

// ---- separate review and apply ceremony ----------------------------------
const pendingList = "pending list\\n";
const pendingListDigest = createHash("sha256").update(pendingList).digest("hex");
const confirmArgs = [
  "--confirm-database-id", EXPECTED.databaseId,
  "--confirm-migration-digest", digest,
  "--confirm-pending-list-digest", pendingListDigest,
];
ok("review-only invocation displays the remote list and never applies", () => {
  const r = run([], goodEnv());
  assert.equal(r.code, 0, r.errors);
  assert.deepEqual(r.calls.map((c) => c.slice(0, 3).join(" ")), ["whoami --json", "d1 info boztik-deliver", "d1 migrations list"]);
  assert.ok(!r.calls.some((c) => c[2] === "apply"));
  assert.ok(r.outs.join("\\n").includes("pending list"));
  assert.ok(r.outs.join("\\n").includes(digest));
  assert.ok(r.outs.join("\\n").includes(pendingListDigest));
  for (const c of r.calls) if (c[0] === "d1") assert.ok(c.includes("--config") && c.includes("wrangler.toml"));
});
ok("separate confirmation applies only when all reviewed values match", () => {
  const r = run(confirmArgs, goodEnv());
  assert.equal(r.code, 0, r.errors);
  assert.deepEqual(r.calls.map((c) => c.slice(0, 3).join(" ")), ["whoami --json", "d1 info boztik-deliver", "d1 migrations list", "d1 migrations apply"]);
  assert.ok(r.outs.join("\\n").includes("pending list"));
  assert.ok(r.calls[3].includes("--remote"));
});
// ---- argument handling ----------------------------------------------------
for (const argv of [["--remote"], ["--print-digest", "--remote"], ["--local"], ["x"], ["--print-digest", "x"], ["--PRINT-DIGEST"]]) {
  refused(`arguments ${JSON.stringify(argv)}`, argv, goodEnv());
}

// ---- CI / automation ------------------------------------------------------
for (const name of CI_ENV_NAMES) refused(`automation env ${name}`, [], goodEnv({ [name]: "1" }));
refused("CI=false still treated as automation (fail closed)", [], goodEnv({ CI: "false" }));

// ---- account and database identity ---------------------------------------
refused("missing account ID", [], goodEnv({ [ENV.accountId]: undefined, [ENV.confirmAccountId]: undefined }));
refused("malformed account ID", [], goodEnv({ [ENV.accountId]: "not-an-id", [ENV.confirmAccountId]: "not-an-id" }));
refused("account ID not confirmed", [], goodEnv({ [ENV.confirmAccountId]: undefined }));
refused("account confirmation differs", [], goodEnv({ [ENV.confirmAccountId]: "f".repeat(32) }));
refused("database ID unconfirmed", [], goodEnv({ [ENV.confirmDatabaseId]: undefined }));
refused("database name instead of ID", [], goodEnv({ [ENV.confirmDatabaseId]: "boztik-deliver" }));
refused("wrong database ID", [], goodEnv({ [ENV.confirmDatabaseId]: "00000000-0000-0000-0000-000000000000" }));
ok("wrangler.toml checks", () => {
  assert.deepEqual(checkWranglerConfig(realConfig), []);
  assert.ok(checkWranglerConfig(realConfig.replace(EXPECTED.databaseId, "11111111-1111-1111-1111-111111111111")).length);
  assert.ok(checkWranglerConfig(realConfig.replace('database_name = "boztik-deliver"', 'database_name = "other"')).length);
  assert.ok(checkWranglerConfig(realConfig + '\n[[d1_databases]]\nbinding = "X"\ndatabase_name = "boztik-deliver"\ndatabase_id = "' + EXPECTED.databaseId + '"\n').length);
  assert.ok(checkWranglerConfig(realConfig + '\n[env.staging]\nname = "x"\n').length);
  assert.ok(checkWranglerConfig("name = 'x'").length);
});
for (const [label, text] of [["id swapped", realConfig.replace(EXPECTED.databaseId, "11111111-1111-1111-1111-111111111111")], ["env override", realConfig + '\n[env.x]\nname="x"\n']]) {
  const cfg = join(tmp, `cfg-${label.replace(/\W/g, "")}.toml`); writeFileSync(cfg, text);
  refused(`wrangler.toml ${label}`, [], goodEnv(), { main: { configPath: cfg } });
}

// ---- plan review / approval ----------------------------------------------
refused("plan review digest missing", [], goodEnv({ [ENV.planReviewed]: undefined }));
refused("plan review digest missing", [], goodEnv({ [ENV.planReviewed]: undefined }));
const staleDir = join(tmp, "migrations-changed"); mkdirSync(staleDir);
for (const n of readdirSync(join(ROOT, "migrations"))) copyFileSync(join(ROOT, "migrations", n), join(staleDir, n));
const target = readdirSync(staleDir).filter((n) => n.startsWith("0053_"))[0];
writeFileSync(join(staleDir, target), readFileSync(join(staleDir, target), "utf8") + "\n-- edited after approval\n");
ok("digest changes when a migration byte changes, and when a file is added", () => {
  assert.notEqual(computeReleaseDigest(staleDir), digest);
  writeFileSync(join(staleDir, "0054_new.sql"), "SELECT 1;");
  assert.notEqual(computeReleaseDigest(staleDir), computeReleaseDigest(join(ROOT, "migrations")));
});
refused("stale approval after migration edit", [], goodEnv(), { main: { migrationsDir: staleDir } });
refused("empty migrations directory", [], goodEnv(), { main: { migrationsDir: join(tmp, "empty-" + Date.now()) } });

// ---- backup ---------------------------------------------------------------
refused("backup path missing", [], goodEnv({ [ENV.backupPath]: undefined }));
refused("backup inside repository", [], goodEnv({ [ENV.backupPath]: join(REPO, "deliver/worker-api/package.json") }));
refused("backup file missing", [], goodEnv({ [ENV.backupPath]: join(tmp, "nope.sql") }));
const junk = join(tmp, "junk.sql"); writeFileSync(junk, "this is not sql");
refused("backup not replayable", [], goodEnv({ [ENV.backupPath]: junk }));
const empty = join(tmp, "empty.sql"); writeFileSync(empty, "");
refused("backup empty", [], goodEnv({ [ENV.backupPath]: empty }));
const premium = join(tmp, "premium.sql");
writeFileSync(premium, readFileSync(backup, "utf8") + "INSERT INTO d1_migrations (name) VALUES ('0041_learning_lesson_engagement.sql');\n");
refused("backup already contains Premium migrations", [], goodEnv({ [ENV.backupPath]: premium, [ENV.backupSha]: "0".repeat(64) }));
refused("backup SHA not confirmed", [], goodEnv({ [ENV.backupSha]: undefined }));
refused("backup SHA wrong", [], goodEnv({ [ENV.backupSha]: "a".repeat(64) }));
const old = join(tmp, "old.sql"); copyFileSync(backup, old);
utimesSync(old, new Date(Date.now() - 25 * 3600 * 1000), new Date(Date.now() - 25 * 3600 * 1000));
refused("backup older than 24h", [], goodEnv({ [ENV.backupPath]: old }));
const future = join(tmp, "future.sql"); copyFileSync(backup, future);
utimesSync(future, new Date(Date.now() + 3600 * 1000), new Date(Date.now() + 3600 * 1000));
refused("backup timestamp in the future", [], goodEnv({ [ENV.backupPath]: future }));
const throws = refused("backup verifier throws", [], goodEnv(), { main: { verifyBackup: () => { throw new Error("boom"); } } });
assert.ok(!/boom/.test(throws.errors), "internal error text must not leak");

// ---- live identity check (after guard passes; still before apply) ---------
for (const [label, wrangler] of [
  ["live ID differs", (a) => a[0] === "whoami" ? { status: 0, stdout: JSON.stringify({ loggedIn: true, accounts: [{ id: ACCOUNT }] }) } : { status: 0, stdout: JSON.stringify({ uuid: "11111111-1111-1111-1111-111111111111" }) }],
  ["live info unparsable", (a) => a[0] === "whoami" ? { status: 0, stdout: JSON.stringify({ loggedIn: true, accounts: [{ id: ACCOUNT }] }) } : { status: 0, stdout: "not json" }],
  ["live info fails", (a) => a[0] === "whoami" ? { status: 0, stdout: JSON.stringify({ loggedIn: true, accounts: [{ id: ACCOUNT }] }) } : { status: 1, stdout: "" }],
]) {
  ok(`live identity: ${label} blocks list and apply`, () => {
    const r = run([], goodEnv(), { wrangler });
    assert.equal(r.code, 1); assert.equal(r.calls.length, 2); assert.equal(r.calls[0][0], "whoami"); assert.equal(r.calls[1][1], "info");
  });
}
ok("failed migrations list blocks apply", () => {
  const r = run([], goodEnv(), { wrangler: (a) => a[0] === "whoami"
    ? { status: 0, stdout: JSON.stringify({ loggedIn: true, accounts: [{ id: ACCOUNT }] }) }
    : a[1] === "info" ? { status: 0, stdout: JSON.stringify({ uuid: EXPECTED.databaseId }) }
    : { status: 1, stdout: "" } });
  assert.equal(r.code, 1); assert.ok(!r.calls.some((c) => c[2] === "apply"));
});
// ---- authenticated account and confirmation refusal paths ----------------
for (const [label, payload] of [
  ["authenticated account is different", { loggedIn: true, accounts: [{ id: "f".repeat(32) }] }],
  ["whoami accounts missing", { loggedIn: true }],
  ["whoami reports logged out", { loggedIn: false, accounts: [{ id: ACCOUNT }] }],
  ["whoami JSON malformed", null],
]) {
  const r = run([], goodEnv(), { wrangler: (a) => a[0] === "whoami"
    ? { status: payload === null ? 0 : 0, stdout: payload === null ? "not json" : JSON.stringify(payload) }
    : a[1] === "info" ? { status: 0, stdout: JSON.stringify({ uuid: EXPECTED.databaseId }) }
    : { status: 0, stdout: "pending list\\n" } });
  assert.equal(r.code, 1, label);
  assert.equal(r.calls.length, 1, label + ": must stop before D1 info/list/apply");
  console.log(`ok  authenticated account refused: ${label}`);
}
refused("confirmation arguments incomplete", ["--confirm-database-id", EXPECTED.databaseId], goodEnv());
refused("confirmation migration digest stale", [
  "--confirm-database-id", EXPECTED.databaseId,
  "--confirm-migration-digest", "0".repeat(64),
  "--confirm-pending-list-digest", pendingListDigest,
], goodEnv());
ok("pending-list digest mismatch blocks apply after displaying the current list", () => {
  const r = run([
    "--confirm-database-id", EXPECTED.databaseId,
    "--confirm-migration-digest", digest,
    "--confirm-pending-list-digest", "0".repeat(64),
  ], goodEnv());
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 3);
  assert.ok(!r.calls.some((c) => c[2] === "apply"));
  assert.ok(r.outs.join("\\n").includes("pending list"));
});
ok("empty or interrupted migration listing blocks apply", () => {
  for (const [label, status, stdout] of [["empty", 0, ""], ["interrupted", 130, "partial list"]]) {
    const r = run([], goodEnv(), { wrangler: (a) => a[0] === "whoami"
      ? { status: 0, stdout: JSON.stringify({ loggedIn: true, accounts: [{ id: ACCOUNT }] }) }
      : a[1] === "info" ? { status: 0, stdout: JSON.stringify({ uuid: EXPECTED.databaseId }) }
      : { status, stdout } });
    assert.equal(r.code, 1, label);
    assert.ok(!r.calls.some((c) => c[2] === "apply"), label + ": no apply after failed/interrupted list");
  }
});
// ---- --print-digest -------------------------------------------------------
ok("--print-digest prints exactly the digest, with no env, no Wrangler, no approval", () => {
  const r = run(["--print-digest"], {});
  assert.equal(r.code, 0); assert.deepEqual(r.outs, [digest]); assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(r.calls.length, 0); assert.equal(r.errors, "");
});

// ---- real-process runs with a fake `npx` ---------------------------------
if (process.platform === "win32") console.log("skip real-process shim tests on Windows");
else {
  const shim = join(tmp, "shim"); mkdirSync(shim);
  const marker = join(tmp, "wrangler-invoked.log");
  const shimContent = '#!/bin/sh\n' +
    'echo "$@" >> "' + marker + '"\n' +
    'case "$*" in *"whoami --json"*) echo \'{"loggedIn":true,"accounts":[{"id":"' + ACCOUNT + '"}]}\';; ' +
    '*"d1 info"*) echo \'{"uuid":"' + EXPECTED.databaseId + '"}\';; ' +
    '*"migrations list"*) echo "pending list";; esac\n' +
    'exit 0\n';
  writeFileSync(join(shim, "npx"), shimContent);
  chmodSync(join(shim, "npx"), 0o755);
  const spawnGuard = (argv, env) => spawnSync(process.execPath, [GUARD, ...argv], { encoding: "utf8", env: { PATH: `${shim}:${process.env.PATH}`, ...env } });
  const clean = () => rmSync(marker, { force: true });
  const cases = [
    ["no environment at all", [], {}],
    ["fully valid but CI=true", [], goodEnv({ CI: "true" })],
    ["fully valid but GITHUB_ACTIONS", [], goodEnv({ GITHUB_ACTIONS: "true" })],
    ["valid env, stray argument", ["--remote"], goodEnv()],
    ["wrong database ID", [], goodEnv({ [ENV.confirmDatabaseId]: "boztik-deliver" })],
  ];
  for (const [label, argv, env] of cases) {
    clean(); const r = spawnGuard(argv, env);
    assert.notEqual(r.status, 0, label); assert.ok(!existsSync(marker), `${label}: npx/wrangler must not run`);
    assert.match(r.stderr, /REFUSED/, label); console.log(`ok  process refused without invoking npx: ${label}`);
  }
  clean(); const pd = spawnGuard(["--print-digest"], {});
  assert.equal(pd.status, 0); assert.equal(pd.stdout.trim(), digest); assert.ok(!existsSync(marker));
  console.log("ok  process --print-digest never invokes npx");
  clean(); const review = spawnGuard([], goodEnv());
  assert.equal(review.status, 0, review.stderr);
  const reviewCalls = readFileSync(marker, "utf8").trim().split("\n");
  assert.equal(reviewCalls.length, 3);
  assert.ok(!reviewCalls.some((line) => line.includes("migrations apply")));
  console.log("ok  process review-only mode lists but never applies");
  clean(); const apply = spawnGuard(confirmArgs, goodEnv());
  assert.equal(apply.status, 0, apply.stderr);
  const applyCalls = readFileSync(marker, "utf8").trim().split("\n");
  assert.equal(applyCalls.length, 4);
  assert.ok(applyCalls[3].includes("migrations apply"));
  console.log("ok  process separate confirmation invokes apply exactly once");
}
// ---- repository wiring ----------------------------------------------------
ok("package.json routes db:migrate:remote through the guard; no other script applies remotely", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.scripts["db:migrate:remote"], "node scripts/premium-d1-remote-migration-guard.mjs");
  assert.equal(pkg.scripts["db:migrate:remote:digest"], "node scripts/premium-d1-remote-migration-guard.mjs --print-digest");
  for (const [k, v] of Object.entries(pkg.scripts)) if (/migrations apply/.test(v) && /--remote/.test(v)) assert.fail(`script ${k} applies migrations remotely`);
  assert.match(pkg.scripts.test, /test:premium-migration-guard/);
});
ok("no GitHub workflow can apply remote migrations", () => {
  const dir = join(REPO, ".github/workflows");
  for (const f of readdirSync(dir)) {
    const text = readFileSync(join(dir, f), "utf8");
    assert.ok(!/migrations apply[^\n]*--remote/.test(text), `${f} applies migrations remotely`);
    assert.ok(!/db:migrate:remote/.test(text), `${f} references db:migrate:remote`);
  }
});
ok("guard source cannot be steered by environment into other commands", () => {
  const src = readFileSync(GUARD, "utf8");
  assert.ok(!/env\.[A-Z_]*(COMMAND|WRANGLER|BIN)/.test(src));
});

rmSync(tmp, { recursive: true, force: true });
console.log("premium remote migration guard: all checks passed");
