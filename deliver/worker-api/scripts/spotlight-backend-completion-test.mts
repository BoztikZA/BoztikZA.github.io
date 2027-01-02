import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";

const db = new DatabaseSync(":memory:");
const migrationDir = new URL("../migrations/", import.meta.url);
for (const file of readdirSync(migrationDir).filter(name => name.endsWith(".sql")).sort()) {
  db.exec(readFileSync(new URL(file, migrationDir), "utf8"));
}

const required = [
  "spotlight_profile_edit_drafts",
  "spotlight_campaigns",
  "spotlight_campaign_impressions",
  "spotlight_weekly_applications",
];
for (const table of required) {
  assert.equal(db.prepare("SELECT count(*) AS count FROM sqlite_master WHERE type='table' AND name=?").get(table).count, 1, table);
}

const campaign = db.prepare("PRAGMA table_info(spotlight_campaigns)").all();
assert(campaign.some((column: any) => column.name === "status"));
assert(campaign.some((column: any) => column.name === "starts_at"));
assert(campaign.some((column: any) => column.name === "ends_at"));

const application = db.prepare("PRAGMA table_info(spotlight_weekly_applications)").all();
assert(application.some((column: any) => column.name === "scheduled_week"));
assert(application.some((column: any) => column.name === "queue_position"));
assert(application.some((column: any) => column.name === "cooldown_until"));

console.log("  ok  Spotlight backend completion migration creates all required tables");
console.log("4 backend completion checks passed");
