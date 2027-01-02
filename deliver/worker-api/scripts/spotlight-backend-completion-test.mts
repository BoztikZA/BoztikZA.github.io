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

// Campaign uniqueness and workflow constraints.
db.prepare("INSERT INTO spotlight_profiles(id,slug,display_name,tagline,description,category,contact_email,status,application_status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
  .run("11111111111111111111","premium-test","Premium Test","Premium test tagline","A sufficiently detailed Premium test profile.","creator","premium@example.test","published","published",100,100);
db.prepare("INSERT INTO spotlight_memberships(id,profile_id,purchase_id,tier,state,term_days,activated_at,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
  .run("membership-1","11111111111111111111","purchase-1","premium","active",30,100,10_000,100,100);
db.prepare("INSERT INTO spotlight_campaigns(id,profile_id,title,body,status,starts_at,ends_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)")
  .run("campaign-1","11111111111111111111","Campaign","Campaign body","active",100,10_000,100,100);
let duplicateCampaignBlocked = false;
try {
  db.prepare("INSERT INTO spotlight_campaigns(id,profile_id,title,body,status,starts_at,ends_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run("campaign-2","11111111111111111111","Campaign 2","Campaign body 2","active",100,10_000,100,100);
} catch { duplicateCampaignBlocked = true; }
assert.equal(duplicateCampaignBlocked, true, "Only one campaign may be active");

db.prepare("INSERT INTO spotlight_profile_edit_drafts(id,profile_id,owner_token_hash,draft_json,status,created_at) VALUES(?,?,?,?,?,?)")
  .run("draft-1","11111111111111111111","owner-hash",'{"tagline":"New tagline"}',"pending",100);
let duplicateDraftBlocked = false;
try {
  db.prepare("INSERT INTO spotlight_profile_edit_drafts(id,profile_id,owner_token_hash,draft_json,status,created_at) VALUES(?,?,?,?,?,?)")
    .run("draft-2","11111111111111111111","owner-hash",'{"tagline":"Other tagline"}',"pending",100);
} catch { duplicateDraftBlocked = true; }
assert.equal(duplicateDraftBlocked, true, "Only one pending edit draft is allowed");

db.prepare("INSERT INTO spotlight_weekly_applications(id,profile_id,state,queue_position,scheduled_week,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
  .run("queue-1","11111111111111111111","scheduled",null,"2027-01-04",100,100);
let duplicateSlotBlocked = false;
try {
  db.prepare("INSERT INTO spotlight_profiles(id,slug,display_name,tagline,description,category,contact_email,status,application_status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run("22222222222222222222","premium-test-2","Premium Test 2","Premium test tagline","A sufficiently detailed second Premium test profile.","creator","premium2@example.test","published","published",100,100);
  db.prepare("INSERT INTO spotlight_weekly_applications(id,profile_id,state,queue_position,scheduled_week,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
    .run("queue-2","22222222222222222222","scheduled",null,"2027-01-04",100,100);
} catch { duplicateSlotBlocked = true; }
assert.equal(duplicateSlotBlocked, true, "A weekly slot may not be scheduled twice");

console.log("  ok  Spotlight backend completion migration creates all required tables");
console.log("4 backend completion checks passed");
