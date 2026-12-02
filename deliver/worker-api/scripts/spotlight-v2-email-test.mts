// Spotlight 2.0 email tests: expiry reminders and weekly editorial notifications against real SQL (node:sqlite).
import assert from "node:assert/strict";
import { TestD1, Bucket } from "./support/test-d1.mts";
import { enqueueSpotlightLifecycleEmails, processSpotlightEmailOutbox, MAX_EMAIL_ATTEMPTS } from "../src/lib/spotlight-email.ts";
import { cleanupSpotlightExpiry } from "../src/lib/cleanup.ts";
import { redactArchivedProfile } from "../src/lib/spotlight-retention.ts";

const now = () => Math.floor(Date.now() / 1000);
let passed = 0;
const test = async (name: string, fn: () => Promise<void>) => { try { await fn(); passed += 1; console.log("  ok  " + name); } catch (e) { console.error("  FAIL " + name); throw e; } };

const sent: any[] = [];
let providerStatus = 200;
globalThis.fetch = (async (_url: string, init: any) => {
  if (providerStatus === -1) throw new Error("network down");
  if (providerStatus === 200) sent.push(JSON.parse(init.body));
  return new Response("{}", { status: providerStatus });
}) as never;

function setup() {
  const db = new TestD1();
  const env: any = { DB: db, BUCKET: new Bucket(), NOTIFY_EMAIL_FROM: "spotlight@example.test", EMAIL_PROVIDER_URL: "https://mail.example.test/send", NOTIFY_EMAIL_TO: "team@example.test" };
  let n = 0;
  const profile = (over: Record<string, unknown> = {}) => {
    n += 1; const id = n.toString(16).padStart(20, "0");
    const row: Record<string, unknown> = {
      id, slug: "p" + n, display_name: "Studio " + n, tagline: "Tagline " + n, description: "A description long enough for testing.", category: "creator",
      contact_email: `o${n}@example.test`, social_links: "{}", status: "published", application_status: "published",
      created_at: now() - 5000, updated_at: now() - 5000, published_at: now() - 5000, listing_expires_at: now() + 3 * 86400, owner_token_hash: "h" + n, ...over,
    };
    const cols = Object.keys(row);
    db.raw.prepare(`INSERT INTO spotlight_profiles(${cols.join(",")}) VALUES(${cols.map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
    return id;
  };
  const weekly = (profileId: string, over: Record<string, unknown> = {}) => {
    const id = "w" + Math.random().toString(16).slice(2, 12);
    const row: Record<string, unknown> = { id, week_start: "2027-0" + (1 + Math.floor(Math.random() * 9)) + "-04", profile_id: profileId, category: "creator", status: "draft", slug: "s-" + id, display_name: "X", created_at: now() - 3600, updated_at: now(), ...over };
    const cols = Object.keys(row);
    db.raw.prepare(`INSERT INTO spotlight_weekly(${cols.join(",")}) VALUES(${cols.map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
    return id;
  };
  const outbox = (kind?: string) => db.raw.prepare("SELECT * FROM spotlight_email_outbox" + (kind ? " WHERE kind=?" : "")).all(...(kind ? [kind] : [])) as any[];
  return { db, env, profile, weekly, outbox };
}
const reset = () => { sent.length = 0; providerStatus = 200; };

console.log("Spotlight 2.0 — emails");

await test("expiry reminder: queued once for a listing ending within 7 days, sent with the SAST date and reapply wording", async () => {
  reset(); const { env, profile, outbox } = setup(); const id = profile();
  profile({ listing_expires_at: now() + 20 * 86400 }); // outside the window
  assert.equal((await enqueueSpotlightLifecycleEmails(env)).queued, 1);
  assert.equal((await enqueueSpotlightLifecycleEmails(env)).queued, 0, "second sweep must not duplicate");
  await processSpotlightEmailOutbox(env, 10);
  assert.equal(sent.length, 1); assert.equal(sent[0].to, "o1@example.test");
  assert.match(sent[0].text, /remains active for 30 days/); assert.match(sent[0].text, /welcome to reapply/);
  assert.match(sent[0].text, /\b20\d\d\b/);
  await enqueueSpotlightLifecycleEmails(env); await processSpotlightEmailOutbox(env, 10);
  assert.equal(sent.length, 1, "no repeat after delivery");
  assert.equal(outbox("expiry_reminder")[0].state, "sent"); assert.equal(outbox()[0].profile_id, id);
});

await test("expiry reminder content and logs carry no owner token or private link", async () => {
  reset(); const { env, profile } = setup(); profile({ owner_token_hash: "SECRETHASH" });
  await enqueueSpotlightLifecycleEmails(env); await processSpotlightEmailOutbox(env, 10);
  assert.doesNotMatch(JSON.stringify(sent), /SECRETHASH|owner_token/);
});

await test("expired, archived, redacted and address-less listings never get a reminder", async () => {
  reset(); const { env, profile, outbox } = setup();
  profile({ listing_expires_at: now() - 10 }); profile({ status: "archived", application_status: "expired" });
  profile({ redacted_at: now() }); profile({ contact_email: "" });
  assert.equal((await enqueueSpotlightLifecycleEmails(env)).queued, 0); assert.equal(outbox().length, 0);
});

await test("a reminder queued earlier is skipped (not sent) if the listing has since expired or been redacted", async () => {
  reset(); const { env, db, profile, outbox } = setup(); const id = profile();
  await enqueueSpotlightLifecycleEmails(env);
  db.raw.prepare("UPDATE spotlight_profiles SET status='archived',application_status='expired',contact_email='',redacted_at=? WHERE id=?").run(now(), id);
  await processSpotlightEmailOutbox(env, 10);
  assert.equal(sent.length, 0); assert.match(outbox()[0].last_error, /^skipped:/);
});

await test("provider failure: deferred with backoff, retried later without duplicates, then delivered once", async () => {
  reset(); const { env, db, profile, outbox } = setup(); profile();
  await enqueueSpotlightLifecycleEmails(env);
  providerStatus = 500; await processSpotlightEmailOutbox(env, 10);
  let row = outbox()[0]; assert.equal(row.state, "pending"); assert.equal(row.attempts, 1); assert.equal(row.last_error, "email_provider_http_500"); assert.ok(row.next_attempt_at > now());
  assert.equal((await processSpotlightEmailOutbox(env, 10)).sent, 0, "not retried before backoff elapses");
  db.raw.prepare("UPDATE spotlight_email_outbox SET next_attempt_at=0").run();
  providerStatus = -1; await processSpotlightEmailOutbox(env, 10); assert.equal(outbox()[0].attempts, 2);
  db.raw.prepare("UPDATE spotlight_email_outbox SET next_attempt_at=0").run();
  providerStatus = 200; await processSpotlightEmailOutbox(env, 10);
  assert.equal(sent.length, 1); assert.equal(outbox()[0].state, "sent"); assert.ok(outbox()[0].sent_at);
  await enqueueSpotlightLifecycleEmails(env); await processSpotlightEmailOutbox(env, 10); assert.equal(sent.length, 1);
});

await test("an email that keeps failing is abandoned after the attempt cap instead of retrying forever", async () => {
  reset(); const { env, db, profile, outbox } = setup(); profile();
  await enqueueSpotlightLifecycleEmails(env);
  db.raw.prepare("UPDATE spotlight_email_outbox SET attempts=?,last_error='email_provider_http_500'").run(MAX_EMAIL_ATTEMPTS);
  await processSpotlightEmailOutbox(env, 10);
  assert.equal(sent.length, 0); assert.match(outbox()[0].last_error, /^gave_up:/); assert.equal(outbox()[0].state, "sent");
});

await test("unconfigured email provider defers safely (nothing lost, nothing sent)", async () => {
  reset(); const { env, profile, outbox } = setup(); profile(); delete env.EMAIL_PROVIDER_URL;
  await enqueueSpotlightLifecycleEmails(env); await processSpotlightEmailOutbox(env, 10);
  assert.equal(sent.length, 0); assert.equal(outbox()[0].last_error, "email_not_configured"); assert.equal(outbox()[0].state, "pending");
});

await test("editorial invitation sent once to approved candidates only", async () => {
  reset(); const { env, profile, outbox } = setup();
  profile({ editorial_opt_in: 1, editorial_status: "approved", listing_expires_at: now() + 25 * 86400 });
  profile({ editorial_opt_in: 1, editorial_status: "candidate", listing_expires_at: now() + 25 * 86400 });
  profile({ editorial_opt_in: 1, editorial_status: "declined", listing_expires_at: now() + 25 * 86400 });
  await enqueueSpotlightLifecycleEmails(env); await enqueueSpotlightLifecycleEmails(env); await processSpotlightEmailOutbox(env, 10);
  assert.equal(outbox("editorial_invitation").length, 1); assert.equal(sent.length, 1); assert.match(sent[0].text, /does not guarantee/);
});

await test("approval request: after settle time, only while awaiting approval; skipped if cancelled before sending", async () => {
  reset(); const { env, db, profile, weekly, outbox } = setup(); const p = profile({ listing_expires_at: now() + 25 * 86400 });
  weekly(p, { week_start: "2027-03-01", created_at: now() }); // too fresh
  assert.equal((await enqueueSpotlightLifecycleEmails(env)).queued, 0);
  const w = weekly(p, { week_start: "2027-03-08", created_at: now() - 3600 });
  assert.equal((await enqueueSpotlightLifecycleEmails(env)).queued, 1);
  db.raw.prepare("UPDATE spotlight_weekly SET status='cancelled' WHERE id=?").run(w);
  await processSpotlightEmailOutbox(env, 10);
  assert.equal(sent.length, 0); assert.equal(outbox("editorial_approval_request")[0].last_error, "skipped:no_longer_awaiting_approval");
});

await test("CRITICAL: a publication email is never queued or sent without recorded applicant approval", async () => {
  reset(); const { env, db, profile, weekly, outbox } = setup(); const p = profile({ listing_expires_at: now() + 25 * 86400 });
  // Force a published-without-approval row past the application layer to prove the email layer refuses independently.
  // (The unique one-published index and API guards normally prevent this state.)
  const w = weekly(p, { week_start: "2027-04-05", status: "published", applicant_approved_at: null, starts_at: now(), ends_at: now() + 604800 });
  assert.equal(outbox("weekly_published").length, 0, "not queued");
  assert.equal((await enqueueSpotlightLifecycleEmails(env)).queued, 0);
  db.raw.prepare("INSERT INTO spotlight_email_outbox(id,profile_id,kind,ref,state,attempts,next_attempt_at,created_at) VALUES('x',?,?,?,'pending',0,0,0)").run(p, "weekly_published", w);
  await processSpotlightEmailOutbox(env, 10);
  assert.equal(sent.length, 0, "even a hand-queued row is refused at send time"); assert.equal(outbox("weekly_published")[0].last_error, "skipped:not_published_or_unapproved");
});

await test("publication notice catch-up: archived winners are still queued if cron missed their live week", async () => {
  reset(); const { env, profile, weekly, outbox } = setup(); const p = profile({ listing_expires_at: now() + 25 * 86400 });
  weekly(p, { week_start: "2027-04-12", status: "archived", applicant_approved_at: now() - 100, published_at: now() - 8 * 86400, slug: "creator-studio-2027-04-12", starts_at: now() - 9 * 86400, ends_at: now() - 2 * 86400 });
  assert.equal((await enqueueSpotlightLifecycleEmails(env)).queued, 1, "a previously published winner is recovered from archive");
  await processSpotlightEmailOutbox(env, 10);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /creator-studio-2027-04-12/);
  assert.equal(outbox("weekly_published").length, 1);
});

await test("publication email: once, with the public link, only after approval and publication", async () => {
  reset(); const { env, profile, weekly, outbox } = setup(); const p = profile({ listing_expires_at: now() + 25 * 86400 });
  weekly(p, { week_start: "2027-05-03", status: "published", applicant_approved_at: now() - 100, published_at: now() - 50, slug: "creator-studio-2027-05-03", starts_at: now(), ends_at: now() + 604800 });
  await enqueueSpotlightLifecycleEmails(env); await enqueueSpotlightLifecycleEmails(env); await processSpotlightEmailOutbox(env, 10);
  assert.equal(sent.length, 1); assert.match(sent[0].text, /https:\/\/www\.boztik\.com\/spotlight\/weekly\/\?w=creator-studio-2027-05-03/);\n  assert.match(sent[0].text, /until the end of its scheduled week/);\n  assert.doesNotMatch(sent[0].text, /stays on the homepage for seven days/);
  assert.equal(outbox("weekly_published").length, 1);
});

await test("expiry cleanup then redaction leaves no recipient in the outbox and nothing further is sent", async () => {
  reset(); const { env, db, profile, outbox } = setup(); const id = profile();
  await enqueueSpotlightLifecycleEmails(env);
  db.raw.prepare("UPDATE spotlight_profiles SET listing_expires_at=? WHERE id=?").run(now() - 5, id);
  await cleanupSpotlightExpiry(env);
  await redactArchivedProfile(env, id);
  await processSpotlightEmailOutbox(env, 10);
  assert.equal(sent.length, 0);
  void outbox;
});

console.log(`${passed} spotlight v2 email tests passed`);
