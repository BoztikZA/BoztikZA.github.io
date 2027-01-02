import assert from "node:assert/strict";
import { existsSync, readdirSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const d1Root = fileURLToPath(new URL("../.wrangler/state/v3/d1/", import.meta.url));
if (!existsSync(d1Root)) {
  // This script inspects a developer's already-applied local Wrangler D1 database.
  // GitHub Actions intentionally has no persisted local .wrangler state; migration
  // structure and behavior are covered by the isolated migration regression suites.
  console.log("  skip  local D1 inspection (no Wrangler .wrangler/state/v3/d1 database in this environment)");
} else {
const roots = readdirSync(d1Root);
let dbPath: string | null = null;
for (const entry of roots) {
  const full = join(d1Root, entry);
  if (!statSync(full).isDirectory()) continue;
  const files = readdirSync(full).filter(name => name.endsWith(".sqlite"));
  for (const file of files) {
    const candidate = join(full, file);
    try {
      const candidateDb = new DatabaseSync(candidate);
      const ledger = candidateDb.prepare("SELECT count(*) AS count FROM sqlite_master WHERE type='table' AND name='d1_migrations'").get() as { count: number };
      if (Number(ledger.count) === 1) { dbPath = candidate; break; }
    } catch {}
  }
  if (dbPath) break;
}
if (!dbPath) throw new Error("Local D1 SQLite database not found");

const db = new DatabaseSync(dbPath);
const latest = db.prepare("SELECT name FROM d1_migrations ORDER BY name DESC LIMIT 10").all() as Array<{ name: string }>;
assert(latest.some(row => row.name === "0058_spotlight_backend_completion.sql"));

const requiredTables = [
  "spotlight_profile_edit_drafts",
  "spotlight_campaigns",
  "spotlight_campaign_impressions",
  "spotlight_weekly_applications",
];
for (const table of requiredTables) {
  assert.equal(db.prepare("SELECT count(*) AS count FROM sqlite_master WHERE type='table' AND name=?").get(table).count, 1, table);
}

const requiredIndexes = [
  "idx_spotlight_edit_drafts_one_pending",
  "idx_spotlight_campaign_one_active",
  "idx_spotlight_campaign_impressions_window",
  "idx_spotlight_weekly_application_one_active",
  "idx_spotlight_weekly_application_week",
];
for (const index of requiredIndexes) {
  assert.equal(db.prepare("SELECT count(*) AS count FROM sqlite_master WHERE type='index' AND name=?").get(index).count, 1, index);
}

const migrationNames = latest.map(row => row.name);
console.log("  ok  local D1 migration ledger contains 0058_spotlight_backend_completion.sql");
console.log("  ok  local D1 contains all 0058 tables and required uniqueness indexes");
console.log("  migration tail:", migrationNames.slice(0, 5).join(", "));
}
