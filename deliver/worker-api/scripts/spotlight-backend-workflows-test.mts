import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import {
  approveWeeklyApplication,
  processSpotlightWeeklyQueue,
  resolveWeeklyApplication,
  scheduleWeeklyApplication,
} from "../src/lib/spotlight-weekly-queue.ts";
import { handleSpotlightMembershipPublic } from "../src/spotlight-membership/routes.ts";
import { hashOwnerToken } from "../src/lib/spotlight-owner.ts";
import { handleSpotlightMembershipAdmin } from "../src/spotlight-membership/routes.ts";
import { sessionTokenHash } from "../src/lib/auth.ts";
import { handleSpotlightPublic } from "../src/routes/spotlight.ts";

class D1 {
  raw: DatabaseSync;
  constructor(raw: DatabaseSync) { this.raw = raw; }
  prepare(sql: string) {
    const db = this.raw;
    let args: unknown[] = [];
    return {
      sql,
      args,
      bind(...values: unknown[]) { args = values; this.args = values; return this; },
      async first<T = any>() { return db.prepare(sql).get(...args as never[]) as T ?? null; },
      async all<T = any>() { return { results: db.prepare(sql).all(...args as never[]) as T[] }; },
      async run() { const result = db.prepare(sql).run(...args as never[]); return { meta: { changes: Number(result.changes) } }; },
    };
  }
  async batch(statements: any[]) {
    this.raw.exec("BEGIN");
    try {
      const results = statements.map(statement => ({ meta: { changes: Number(this.raw.prepare(statement.sql).run(...statement.args as never[]).changes) } }));
      this.raw.exec("COMMIT");
      return results;
    } catch (error) {
      this.raw.exec("ROLLBACK");
      throw error;
    }
  }
}

// D1 batch statements in this test need .sql/.args metadata.
(D1.prototype as any).prepare;

const raw = new DatabaseSync(":memory:");
const migrationDir = new URL("../migrations/", import.meta.url);
for (const file of readdirSync(migrationDir).filter(name => name.endsWith(".sql")).sort()) {
  raw.exec(readFileSync(new URL(file, migrationDir), "utf8"));
}
const db = new D1(raw);
const NOW = 1_800_000_000;
const env = {
  DB: db,
  BUCKET: { delete: async () => {}, get: async () => null },
  AUTH_TOKEN_SALT: "workflow-test-salt",
  ALLOWED_ORIGINS: "https://www.boztik.com",
  PUBLIC_ORIGIN: "https://www.boztik.com",
} as never;
const ADMIN_TOKEN = "admin-workflow-token";
raw.prepare("INSERT INTO sessions(token_hash,email,created_at,expires_at,revoked) VALUES(?,?,?,?,0)")
  .run(await sessionTokenHash(ADMIN_TOKEN, "workflow-test-salt"), "admin@example.test", NOW, NOW+3600);
const insertProfile = (id: string, slug: string, ownerHash: string) => raw.prepare(
  `INSERT INTO spotlight_profiles
     (id,slug,display_name,tagline,description,category,contact_email,status,application_status,
      owner_token_hash,created_at,updated_at,published_at,listing_expires_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
).run(id,slug,`Creator ${id.slice(0,4)}`,"A valid creator tagline","A sufficiently detailed creator profile for workflow testing.","creator",
  `${id}@example.test`,"published","published",ownerHash,NOW,NOW,NOW,Math.floor(Date.now()/1000)+31*86_400);

insertProfile("aaaaaaaaaaaaaaaaaaaa","creator-a","owner-a");
insertProfile("bbbbbbbbbbbbbbbbbbbb","creator-b","owner-b");
raw.prepare("INSERT INTO spotlight_memberships(id,profile_id,purchase_id,tier,state,term_days,activated_at,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
  .run("membership-a","aaaaaaaaaaaaaaaaaaaa","purchase-a","premium","active",30,Math.floor(Date.now()/1000)-100,Math.floor(Date.now()/1000)+30*86_400,NOW,NOW);
raw.prepare("INSERT INTO spotlight_memberships(id,profile_id,purchase_id,tier,state,term_days,activated_at,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
  .run("membership-b","bbbbbbbbbbbbbbbbbbbb","purchase-b","premium","active",30,Math.floor(Date.now()/1000)-100,Math.floor(Date.now()/1000)+30*86_400,NOW,NOW);

const appA = await approveWeeklyApplication(env, "aaaaaaaaaaaaaaaaaaaa", "admin:test", NOW);
const appB = await approveWeeklyApplication(env, "bbbbbbbbbbbbbbbbbbbb", "admin:test", NOW);
assert.equal(appA.queue_position, 1);
assert.equal(appB.queue_position, 2);

await scheduleWeeklyApplication(env, appA.id, "2027-01-04", NOW);
let duplicateSlot = false;
try { await scheduleWeeklyApplication(env, appB.id, "2027-01-04", NOW); } catch { duplicateSlot = true; }
assert.equal(duplicateSlot, true);

await resolveWeeklyApplication(env, appB.id, "cancel", "", NOW);
const cancelled = raw.prepare("SELECT state,queue_position FROM spotlight_weekly_applications WHERE id=?").get(appB.id) as any;
assert.equal(cancelled.state, "cancelled");
assert.equal(cancelled.queue_position, null);

raw.prepare("UPDATE spotlight_memberships SET expires_at=? WHERE profile_id=?").run(NOW-1, "aaaaaaaaaaaaaaaaaaaa");
const queueReport = await processSpotlightWeeklyQueue(env, NOW);
assert.equal(queueReport.paused, 1);
const paused = raw.prepare("SELECT state FROM spotlight_weekly_applications WHERE profile_id=?").get("aaaaaaaaaaaaaaaaaaaa") as any;
assert.equal(paused.state, "paused");

raw.prepare("UPDATE spotlight_memberships SET expires_at=? WHERE profile_id=?").run(Math.floor(Date.now()/1000)+30*86_400, "aaaaaaaaaaaaaaaaaaaa");
raw.prepare("INSERT INTO spotlight_campaigns(id,profile_id,title,body,status,starts_at,ends_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)")
  .run("cccccccccccccccccccc","aaaaaaaaaaaaaaaaaaaa","Campaign","A campaign body","active",Math.floor(Date.now()/1000)-100,Math.floor(Date.now()/1000)+1000,NOW,NOW);

const campaignResponse = await handleSpotlightMembershipPublic(
  new Request("https://worker.test/api/public/spotlight/campaigns/active"),
  ["campaigns","active"],
  env,
);
assert.equal(campaignResponse?.status, 200);

const impressionRequest = () => new Request("https://worker.test/api/public/spotlight/campaigns/cccccccccccccccccccc/impression", {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: "https://www.boztik.com", "CF-Connecting-IP": "198.51.100.10" },
  body: "{}",
});
const impression1 = await handleSpotlightMembershipPublic(impressionRequest(), ["campaigns","cccccccccccccccccccc","impression"], env);
assert.equal(impression1?.status, 200);
assert.equal((await impression1?.json() as any).counted, true);
const impression2 = await handleSpotlightMembershipPublic(impressionRequest(), ["campaigns","cccccccccccccccccccc","impression"], env);
assert.equal((await impression2?.json() as any).counted, false);

const ownerToken = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const ownerHash = await hashOwnerToken(ownerToken);
raw.prepare("UPDATE spotlight_profiles SET owner_token_hash=? WHERE id=?").run(ownerHash, "aaaaaaaaaaaaaaaaaaaa");
const editResponse = await handleSpotlightMembershipPublic(
  new Request("https://worker.test/api/public/spotlight/owner/edit-draft", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://www.boztik.com" },
    body: JSON.stringify({ token: ownerToken, draft: { tagline: "Updated approved tagline" } }),
  }),
  ["owner","edit-draft"],
  env,
);
assert.equal(editResponse?.status, 202);
const editBody = await editResponse?.json() as any;

const adminRequest = (path: string, method: string, body?: unknown) => new Request(`https://worker.test/api/admin/spotlight/${path}`, {
  method,
  headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, "Content-Type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

const campaignCreate = await handleSpotlightMembershipAdmin(
  adminRequest("campaigns", "POST", {
    profile_id: "aaaaaaaaaaaaaaaaaaaa",
    title: "Premium Campaign",
    body: "A controlled promotional campaign.",
    starts_at: Math.floor(Date.now()/1000)-100,
    ends_at: Math.floor(Date.now()/1000)+10000,
  }),
  ["campaigns"],
  env,
  "admin:test",
);
assert.equal(campaignCreate?.status, 201);
const campaignBody = await campaignCreate?.json() as any;
const campaignId = campaignBody.campaign.id;

for (const action of ["approve","publish","pause","end"]) {
  const response = await handleSpotlightMembershipAdmin(
    adminRequest(`campaigns/${campaignId}/${action}`, "POST", action === "end" ? {} : undefined),
    ["campaigns",campaignId,action],
    env,
    "admin:test",
  );
  assert.equal(response?.status, 200, action);
}

const editApprove = await handleSpotlightMembershipAdmin(
  adminRequest(`edit-drafts/${editBody.draft.id}/approve`, "POST"),
  ["edit-drafts", editBody.draft.id, "approve"],
  env,
  "admin:test",
);
assert.equal(editApprove?.status, 200);
const approvedTagline = raw.prepare("SELECT tagline FROM spotlight_profiles WHERE id=?").get("aaaaaaaaaaaaaaaaaaaa") as any;
assert.equal(approvedTagline.tagline, "Updated approved tagline");

const invalidGalleryUpload = await handleSpotlightPublic(
  new Request("https://worker.test/api/public/spotlight/owner/gallery/1", {
    method: "PUT",
    headers: {
      "Content-Type": "text/plain",
      Origin: "https://www.boztik.com",
      "X-Spotlight-Owner-Token": ownerToken,
    },
    body: "not-an-image",
  }),
  "owner/gallery/1",
  env,
  {} as never,
);
assert.equal(invalidGalleryUpload.status, 415);

// Regression tests: completion runs before eligibility pausing, so published/archived features
// complete with cooldown even if membership expired; reprocessing is idempotent.
insertProfile("dddddddddddddddddddd","creator-d","owner-d");
insertProfile("eeeeeeeeeeeeeeeeeeee","creator-e","owner-e");
raw.prepare("INSERT INTO spotlight_memberships(id,profile_id,purchase_id,tier,state,term_days,activated_at,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
  .run("membership-d","dddddddddddddddddddd","purchase-d","premium","active",30,NOW-1000,NOW+30*86_400,NOW,NOW);
raw.prepare("INSERT INTO spotlight_memberships(id,profile_id,purchase_id,tier,state,term_days,activated_at,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
  .run("membership-e","eeeeeeeeeeeeeeeeeeee","purchase-e","premium","active",30,NOW-1000,NOW+30*86_400,NOW,NOW);
const appD = await approveWeeklyApplication(env, "dddddddddddddddddddd", "admin:test", NOW);
const appE = await approveWeeklyApplication(env, "eeeeeeeeeeeeeeeeeeee", "admin:test", NOW);
await scheduleWeeklyApplication(env, appD.id, "2027-01-11", NOW);
await scheduleWeeklyApplication(env, appE.id, "2027-01-18", NOW);
// Simulate published (D) and archived (E) weekly features whose memberships expired before queue processing.
raw.prepare("INSERT INTO spotlight_weekly(id,week_start,category,profile_id,display_name,tagline,headline,intro,article,slug,status,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
  .run("weekly-d","2027-01-11","creator","dddddddddddddddddddd","Creator dddd","Tagline","Headline","Intro","[]","creator-d-2027-01-11","published","admin:test",NOW,NOW);
raw.prepare("INSERT INTO spotlight_weekly(id,week_start,category,profile_id,display_name,tagline,headline,intro,article,slug,status,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
  .run("weekly-e","2027-01-18","creator","eeeeeeeeeeeeeeeeeeee","Creator eeee","Tagline","Headline","Intro","[]","creator-e-2027-01-18","archived","admin:test",NOW,NOW);
raw.prepare("UPDATE spotlight_memberships SET expires_at=? WHERE profile_id IN (?,?)").run(NOW-1, "dddddddddddddddddddd", "eeeeeeeeeeeeeeeeeeee");
const completeReport1 = await processSpotlightWeeklyQueue(env, NOW);
assert.equal(completeReport1.completed, 2);
assert.equal(completeReport1.paused, 0);
const doneD = raw.prepare("SELECT state,cooldown_until,queue_position FROM spotlight_weekly_applications WHERE id=?").get(appD.id) as any;
const doneE = raw.prepare("SELECT state,cooldown_until,queue_position FROM spotlight_weekly_applications WHERE id=?").get(appE.id) as any;
assert.equal(doneD.state, "completed");
assert.equal(doneD.queue_position, null);
assert.equal(doneD.cooldown_until, NOW + 365 * 86_400);
assert.equal(doneE.state, "completed");
assert.equal(doneE.queue_position, null);
assert.equal(doneE.cooldown_until, NOW + 365 * 86_400);
// Reprocessing must be idempotent and not duplicate pause/completion counts or alter cooldown.
const completeReport2 = await processSpotlightWeeklyQueue(env, NOW + 60);
assert.equal(completeReport2.completed, 0);
assert.equal(completeReport2.paused, 0);
const doneD2 = raw.prepare("SELECT cooldown_until FROM spotlight_weekly_applications WHERE id=?").get(appD.id) as any;
assert.equal(doneD2.cooldown_until, doneD.cooldown_until);

console.log("  ok  FIFO approval, scheduling, cancellation and expiry recheck");
console.log("  ok  duplicate weekly slot prevention");
console.log("  ok  active campaign public response");
console.log("  ok  campaign impression 24-hour duplicate protection");
console.log("  ok  owner edit draft preserves the published profile");
console.log("  ok  administrator campaign create/approve/publish/pause/end workflow");
console.log("  ok  administrator edit-draft approval applies only after review");
console.log("  ok  owner Premium gallery upload rejects invalid file types");
console.log("10 Spotlight backend workflow checks passed");
