// Spotlight 2.0 core tests. These run the REAL migrations and the REAL library SQL against an in-memory SQLite
// database (node:sqlite), so schema constraints (CHECKs, the one-published-weekly unique index, foreign keys) are
// exercised exactly as D1 will enforce them.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import {
  SPOTLIGHT_TIMEZONE, WEEK_SECONDS, addWeeks, checkedEditorialStory, isWeekStartDate, parseSupportAmountUsd,
  suggestedCategory, supportLink, weekStartDate, weekStartEpoch,
} from "../src/lib/spotlight-editorial.ts";
import {
  MAX_FEATURED_SLOTS, activeFeatured, addFeatured, removeFeatured, reorderFeatured, rotateLead,
} from "../src/lib/spotlight-featured.ts";
import {
  cancelWeekly, currentWeekly, editWeekly, listWeekly, publishWeeklyNow, recordApplicantApproval, runWeeklyTransition,
  scheduleWeekly, selectWeeklyCandidate, weeklyArchive, weeklyBySlug, weeklyImageKey, weeklyPublicDto,
} from "../src/lib/spotlight-weekly.ts";
import { redactArchivedProfile, runSpotlightRetention, weeklyProtectedKeys } from "../src/lib/spotlight-retention.ts";
import { cleanupSpotlightExpiry } from "../src/lib/cleanup.ts";
import { publicSpotlightSocialLinks, safeSpotlightSocialUrl, safeSpotlightWebsiteUrl } from "../src/lib/spotlight-url-safety.ts";

class Statement {
  args: unknown[] = [];
  constructor(readonly db: TestD1, readonly sql: string) {}
  bind(...args: unknown[]) { this.args = args; return this; }
  async first() { return (this.db.raw.prepare(this.sql).get(...(this.args as never[])) as any) ?? null; }
  async all() { return { results: this.db.raw.prepare(this.sql).all(...(this.args as never[])) as any[] }; }
  async run() { const r = this.db.raw.prepare(this.sql).run(...(this.args as never[])); return { meta: { changes: Number(r.changes) } }; }
}
class TestD1 {
  raw = new DatabaseSync(":memory:");
  constructor() {
    this.raw.exec("PRAGMA foreign_keys=ON");
    const dir = new URL("../migrations/", import.meta.url);
    for (const file of readdirSync(dir).filter(n => n.endsWith(".sql")).sort()) this.raw.exec(readFileSync(new URL(file, dir), "utf8"));
  }
  prepare(sql: string) { return new Statement(this, sql); }
  async batch(statements: Statement[]) {
    const results: unknown[] = [];
    this.raw.exec("BEGIN");
    try { for (const s of statements) results.push(await s.run()); this.raw.exec("COMMIT"); return results; }
    catch (error) { this.raw.exec("ROLLBACK"); throw error; }
  }
}
class Bucket {
  objects = new Map<string, number>();
  fail = new Set<string>();
  async delete(key: string) { if (this.fail.has(key)) throw new Error("R2 delete failed"); this.objects.delete(key); }
  async list() { return { objects: [...this.objects].map(([key, size]) => ({ key, size, uploaded: new Date() })), truncated: false, cursor: undefined }; }
}

let passed = 0;
const test = async (name: string, fn: () => Promise<void> | void) => {
  try { await fn(); passed += 1; console.log("  ok  " + name); }
  catch (error) { console.error("  FAIL " + name); throw error; }
};
const t0 = Math.floor(Date.now() / 1000);
const hex = (n: number, len = 20) => n.toString(16).padStart(len, "0");

function setup() {
  const db = new TestD1();
  const bucket = new Bucket();
  const env = { DB: db, BUCKET: bucket } as never;
  let counter = 0;
  const addProfile = (over: Record<string, unknown> = {}) => {
    counter += 1;
    const id = hex(counter);
    const row: Record<string, unknown> = {
      id, slug: "p" + counter, display_name: "Studio " + counter, tagline: "A useful tagline " + counter,
      description: "A description long enough to be a real listing for testing purposes.", category: "creator",
      contact_email: `owner${counter}@example.test`, website_url: "https://example.test/" + counter, social_links: "{}",
      status: "published", application_status: "published", created_at: t0 - 1000 + counter, updated_at: t0 - 1000 + counter,
      published_at: t0 - 1000 + counter, listing_expires_at: t0 + 20 * 86400, owner_token_hash: "hash" + counter,
      editorial_opt_in: 1, editorial_consent_at: t0 - 100, editorial_category: "creator", editorial_status: "approved",
      editorial_story: JSON.stringify({
        about: "I build tools for makers.", inspiration: "A frustrating weekend project.", challenge: "Finding time to build.",
        proud: "Shipping the first release.", different: "It is small and honest.", ambitions: "Reach a thousand users.",
        advice: "Start before you feel ready.", extra: "",
      }),
      ...over,
    };
    const cols = Object.keys(row);
    db.raw.prepare(`INSERT INTO spotlight_profiles(${cols.join(",")}) VALUES(${cols.map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
    return id;
  };
  return { db, bucket, env, addProfile };
}

console.log("Spotlight 2.0 — calendar, validation and support");

await test("weeks start Monday 00:00 Africa/Johannesburg and are exactly seven days", () => {
  assert.equal(SPOTLIGHT_TIMEZONE, "Africa/Johannesburg");
  // Monday 2026-11-30 00:00 SAST == Sunday 2026-11-29 22:00 UTC.
  const monday = Date.UTC(2026, 10, 29, 22, 0, 0) / 1000;
  assert.equal(weekStartDate(monday), "2026-11-30");
  assert.equal(weekStartDate(monday - 1), "2026-11-23", "one second earlier is still the previous week (Sunday 23:59:59 SAST)");
  assert.equal(weekStartDate(monday + WEEK_SECONDS - 1), "2026-11-30");
  assert.equal(weekStartDate(monday + WEEK_SECONDS), "2026-12-07");
  assert.equal(weekStartEpoch("2026-11-30"), monday);
  assert.equal(addWeeks("2026-11-30", 2), "2026-12-14");
  assert.equal(isWeekStartDate("2026-11-30"), true);
  assert.equal(isWeekStartDate("2026-12-01"), false, "a Tuesday is not a week start");
  assert.equal(isWeekStartDate("2026-02-30"), false);
  assert.equal(isWeekStartDate("nonsense"), false);
});

await test("the suggested category rotates through all four every four weeks and is only a suggestion", () => {
  const seen = new Set<string>();
  let week = "2026-11-30";
  const first = suggestedCategory(week);
  for (let i = 0; i < 4; i += 1) { seen.add(suggestedCategory(week)); week = addWeeks(week, 1); }
  assert.deepEqual([...seen].sort(), ["business", "creator", "indie", "startup"]);
  assert.equal(suggestedCategory(week), first, "the cycle repeats after four weeks");
});

await test("editorial story validation requires all seven answers and ignores unknown fields", () => {
  const good = { about: "x".repeat(12), inspiration: "x".repeat(12), challenge: "x".repeat(12), proud: "x".repeat(12), different: "x".repeat(12), ambitions: "x".repeat(12), advice: "x".repeat(12), extra: "More", evil: "<script>" };
  const story = checkedEditorialStory(good);
  assert.equal(story.extra, "More");
  assert.equal("evil" in story, false);
  assert.throws(() => checkedEditorialStory({ ...good, challenge: "short" }), /biggest challenge/);
  assert.throws(() => checkedEditorialStory(null), /questions/);
  assert.throws(() => checkedEditorialStory("{not json"), /Check your/);
  assert.equal(checkedEditorialStory({ ...good, about: "y".repeat(5000) }).about.length, 1500, "answers are length-capped");
});

await test("support amounts: presets and custom amounts validate server-side; only paypal.me/angry5p1c3 in USD is produced", () => {
  for (const [input, url, display] of [[2, "https://paypal.me/angry5p1c3/2USD", "$2 USD"], ["5", "https://paypal.me/angry5p1c3/5USD", "$5 USD"], [10, "https://paypal.me/angry5p1c3/10USD", "$10 USD"], ["7.50", "https://paypal.me/angry5p1c3/7.50USD", "$7.50 USD"], ["1", "https://paypal.me/angry5p1c3/1USD", "$1 USD"], [500, "https://paypal.me/angry5p1c3/500USD", "$500 USD"]] as const) {
    const link = supportLink(parseSupportAmountUsd(input));
    assert.equal(link.url, url); assert.equal(link.currency, "USD"); assert.equal(link.amount_display, display);
  }
  for (const bad of ["0", 0.5, "abc", "-5", "501", "1e3", "5.555", "javascript:alert(1)", "5; DROP", "", null, undefined, {}, "  ", "0.99", 5000]) {
    assert.throws(() => parseSupportAmountUsd(bad as never), `rejects ${String(bad)}`);
  }
});

console.log("Spotlight 2.0 — four featured slots");

await test("at most four featured placements; manual beats auto; all-manual requires an explicit replacement", async () => {
  const { env, db, addProfile } = setup();
  const ids = [1, 2, 3, 4, 5, 6].map(() => addProfile());
  for (const id of ids.slice(0, 4)) await addFeatured(env, { profileId: id, days: 7 });
  assert.equal((await activeFeatured(env)).length, 4);
  await assert.rejects(addFeatured(env, { profileId: ids[4]!, days: 7 }), (e: any) => e.code === "featured_full" && /Studio/.test(e.message));
  assert.equal((await activeFeatured(env)).length, 4, "the cap is never exceeded");
  const swapped = await addFeatured(env, { profileId: ids[4]!, days: 7, replaceId: ids[0]! });
  assert.equal(swapped.displaced_id, ids[0]);
  assert.deepEqual((await activeFeatured(env)).map(s => s.id).sort(), [ids[1]!, ids[2]!, ids[3]!, ids[4]!].sort());
  // An AUTO placement is displaced automatically by a manual one.
  db.raw.prepare("UPDATE spotlight_profiles SET featured_source='auto',featured_until=? WHERE id=?").run(t0 + 3600, ids[1]!);
  const displaced = await addFeatured(env, { profileId: ids[5]!, days: 3 });
  assert.equal(displaced.displaced_id, ids[1]);
  assert.equal((await activeFeatured(env)).length, 4);
  await assert.rejects(addFeatured(env, { profileId: ids[0]!, replaceId: "f".repeat(20) }), (e: any) => e.code === "featured_changed");
});

await test("featuring validates eligibility and period, never outlives the listing, and removal frees a slot", async () => {
  const { env, db, addProfile } = setup();
  const live = addProfile();
  const pending = addProfile({ status: "pending", application_status: "new" });
  const expired = addProfile({ listing_expires_at: t0 - 5 });
  const short = addProfile({ listing_expires_at: t0 + 2 * 86400 });
  await assert.rejects(addFeatured(env, { profileId: pending }), (e: any) => e.code === "feature_requires_published");
  await assert.rejects(addFeatured(env, { profileId: expired }), (e: any) => e.code === "listing_expired");
  await assert.rejects(addFeatured(env, { profileId: "0".repeat(20) }), (e: any) => e.code === "profile_not_found");
  for (const days of [0, 31, 1.5, "x"]) await assert.rejects(addFeatured(env, { profileId: live, days }), (e: any) => e.code === "invalid_days");
  const capped = await addFeatured(env, { profileId: short, days: 30 });
  assert.equal(capped.featured_until, t0 + 2 * 86400, "featured period is capped at the listing expiry");
  await addFeatured(env, { profileId: live, days: 7 });
  assert.equal((await activeFeatured(env)).length, 2);
  assert.equal(await removeFeatured(env, live), true);
  assert.equal(await removeFeatured(env, live), false, "removal is idempotent");
  assert.equal((await activeFeatured(env)).length, 1);
  const row = db.raw.prepare("SELECT listing_expires_at FROM spotlight_profiles WHERE id=?").get(live) as any;
  assert.equal(row.listing_expires_at, t0 + 20 * 86400, "featuring never extends the 30-day listing term");
});

await test("re-featuring an already featured profile is an update, not a second slot; reorder rejects stale input", async () => {
  const { env, addProfile } = setup();
  const a = addProfile(), b = addProfile();
  await addFeatured(env, { profileId: a, days: 3 });
  await addFeatured(env, { profileId: a, days: 10 });
  await addFeatured(env, { profileId: b, days: 5 });
  assert.equal((await activeFeatured(env)).length, 2);
  await reorderFeatured(env, [b, a]);
  assert.deepEqual((await activeFeatured(env)).map(s => s.id), [b, a]);
  await assert.rejects(reorderFeatured(env, [a]), (e: any) => e.code === "featured_changed");
  await assert.rejects(reorderFeatured(env, [a, a]), (e: any) => e.code === "featured_changed");
  await assert.rejects(reorderFeatured(env, "nope"), (e: any) => e.code === "invalid_order");
});

await test("lead position rotates fairly across the placements", () => {
  const items = ["a", "b", "c", "d"];
  const leads = new Set<string>();
  for (let day = 0; day < 4; day += 1) leads.add(rotateLead(items, day * 86400)[0]!);
  assert.equal(leads.size, 4, "every placement takes the lead once per cycle");
  assert.deepEqual(rotateLead(items, 5 * 86400).slice().sort(), items, "rotation never drops or duplicates a placement");
  assert.deepEqual(rotateLead(["only"], 12345), ["only"]);
});

console.log("Spotlight 2.0 — weekly editorial feature");

const nextMonday = () => addWeeks(weekStartDate(t0), 1);

await test("only an approved, published editorial candidate can be selected; the draft is invisible to the public", async () => {
  const { env, addProfile } = setup();
  const approved = addProfile();
  const notApproved = addProfile({ editorial_status: "candidate" });
  const unpublished = addProfile({ status: "pending", application_status: "new" });
  const expired = addProfile({ listing_expires_at: t0 - 1 });
  const week = nextMonday();
  await assert.rejects(selectWeeklyCandidate(env, { weekStart: week, profileId: notApproved, actor: "t" }), (e: any) => e.code === "candidate_not_approved");
  await assert.rejects(selectWeeklyCandidate(env, { weekStart: week, profileId: unpublished, actor: "t" }), (e: any) => e.code === "candidate_not_published");
  await assert.rejects(selectWeeklyCandidate(env, { weekStart: week, profileId: expired, actor: "t" }), (e: any) => e.code === "listing_expired");
  await assert.rejects(selectWeeklyCandidate(env, { weekStart: "2020-01-06", profileId: approved, actor: "t" }), (e: any) => e.code === "week_in_past");
  await assert.rejects(selectWeeklyCandidate(env, { weekStart: "2026-12-01", profileId: approved, actor: "t" }), (e: any) => e.code === "invalid_week");
  await assert.rejects(selectWeeklyCandidate(env, { weekStart: week, profileId: approved, category: "wizard", actor: "t" }), (e: any) => e.code === "invalid_category");
  const draft = await selectWeeklyCandidate(env, { weekStart: week, profileId: approved, actor: "t" });
  assert.equal(draft.status, "draft");
  assert.equal(draft.category, "creator", "defaults to the applicant's category");
  assert.equal(draft.article.length >= 7, true, "article is prefilled from the seven answers");
  assert.equal(await currentWeekly(env), null);
  assert.equal(await weeklyBySlug(env, draft.slug), null, "drafts have no public page");
  assert.deepEqual(await weeklyArchive(env), []);
  assert.equal(await weeklyImageKey(env, draft.slug, "main"), null);
});

await test("the administrator can override the suggested category", async () => {
  const { env, addProfile } = setup();
  const id = addProfile({ editorial_category: "creator" });
  const week = nextMonday();
  const draft = await selectWeeklyCandidate(env, { weekStart: week, profileId: id, category: "startup", actor: "t" });
  assert.equal(draft.category, "startup");
  assert.ok(["business","creator","indie","startup"].includes(suggestedCategory(week)), "a suggestion exists but did not constrain the choice");
  const edited = await editWeekly(env, draft.id, { category: "indie" });
  assert.equal(edited.category, "indie");
  assert.match(edited.slug, /^indie-/);
});

await test("nothing publishes without recorded applicant approval and complete copy — manually or by the cron", async () => {
  const { env, db, addProfile } = setup();
  const id = addProfile();
  const week = weekStartDate(t0); // this week, so it is due immediately once scheduled
  const draft = await selectWeeklyCandidate(env, { weekStart: week, profileId: id, actor: "t" });
  await assert.rejects(scheduleWeekly(env, draft.id), (e: any) => e.code === "applicant_approval_required");
  await assert.rejects(publishWeeklyNow(env, draft.id), (e: any) => e.code === "applicant_approval_required");
  await assert.rejects(recordApplicantApproval(env, draft.id, ""), (e: any) => e.code === "approval_note_required");
  await assert.rejects(recordApplicantApproval(env, draft.id, "   "), (e: any) => e.code === "approval_note_required");
  await recordApplicantApproval(env, draft.id, "Approved by email on the day");
  await assert.rejects(scheduleWeekly(env, draft.id), (e: any) => e.code === "copy_incomplete", "headline is still empty");
  await editWeekly(env, draft.id, { headline: "Building tools for makers" });
  // Forge a 'scheduled' row WITHOUT approval directly in the database: the cron must still refuse to publish it.
  db.raw.prepare("UPDATE spotlight_weekly SET status='scheduled',starts_at=?,ends_at=?,applicant_approved_at=NULL WHERE id=?").run(t0 - 10, t0 + WEEK_SECONDS, draft.id);
  const report = await runWeeklyTransition(env, t0);
  assert.equal(report.published, 0, "the cron never publishes an unapproved entry");
  assert.equal(await currentWeekly(env), null);
});

await test("expired source listings cannot receive weekly approval, be scheduled or be manually published", async () => {
  const { env, db, addProfile } = setup();
  const id = addProfile();
  const draft = await selectWeeklyCandidate(env, { weekStart: weekStartDate(t0), profileId: id, actor: "t" });
  await editWeekly(env, draft.id, { headline: "A feature whose listing expires" });
  db.raw.prepare("UPDATE spotlight_profiles SET listing_expires_at=? WHERE id=?").run(t0 - 1, id);
  await assert.rejects(recordApplicantApproval(env, draft.id, "Applicant approved this copy"), (e: any) => e.code === "listing_expired");
  const secondId = addProfile();
  const second = await selectWeeklyCandidate(env, { weekStart: addWeeks(weekStartDate(t0), 1), profileId: secondId, actor: "t" });
  await editWeekly(env, second.id, { headline: "A scheduled candidate" });
  await recordApplicantApproval(env, second.id, "Applicant approved this copy");
  db.raw.prepare("UPDATE spotlight_profiles SET listing_expires_at=? WHERE id=?").run(t0 - 1, secondId);
  await assert.rejects(scheduleWeekly(env, second.id), (e: any) => e.code === "listing_expired");
  await assert.rejects(publishWeeklyNow(env, second.id), (e: any) => e.code === "listing_expired");
  assert.equal(await currentWeekly(env), null, "a stale candidate never becomes public");
});

await test("the scheduled weekly cron returns a candidate to draft if its source listing expires before publication", async () => {
  const { env, db, addProfile } = setup();
  const id = addProfile();
  const week = nextMonday();
  const draft = await selectWeeklyCandidate(env, { weekStart: week, profileId: id, actor: "t" });
  await editWeekly(env, draft.id, { headline: "A candidate that expires before launch" });
  await recordApplicantApproval(env, draft.id, "Applicant approved the final copy");
  const scheduled = await scheduleWeekly(env, draft.id);
  const start = weekStartEpoch(week);
  db.raw.prepare("UPDATE spotlight_profiles SET listing_expires_at=? WHERE id=?").run(start - 1, id);
  const report = await runWeeklyTransition(env, start);
  assert.equal(report.published, 0);
  assert.equal(report.returned_to_draft, 1);
  assert.equal((await listWeekly(env)).find(row => row.id === draft.id)?.status, "draft");
  assert.equal(await currentWeekly(env), null);
  assert.equal(scheduled.status, "scheduled", "the schedule existed before the source listing expired");
});

await test("midweek scheduling ends at the calendar week's Monday boundary, not seven days after scheduling", async () => {
  const { env, addProfile } = setup();
  const id = addProfile();
  const currentWeek = weekStartDate(t0);
  const weekStart = weekStartEpoch(currentWeek);
  const weekEnd = weekStart + WEEK_SECONDS;
  const scheduleAt = weekStart + 3 * 86400; // deterministic Thursday, regardless of the test runner's clock
  const draft = await selectWeeklyCandidate(env, { weekStart: currentWeek, profileId: id, actor: "t" });
  await editWeekly(env, draft.id, { headline: "A midweek feature" });
  await recordApplicantApproval(env, draft.id, "Applicant approved the final copy");
  const scheduled = await scheduleWeekly(env, draft.id, scheduleAt);
  assert.equal(scheduled.starts_at, scheduleAt, "a current-week feature starts at the scheduling time");
  assert.equal(scheduled.ends_at, weekEnd, "it must still end at next Monday 00:00 SAST");
  assert.ok(scheduled.ends_at - scheduled.starts_at < WEEK_SECONDS, "midweek scheduling must not extend the weekly slot");
});

await test("scheduling, cron publication, seven full days, then a permanent public archive entry", async () => {
  const { env, addProfile } = setup();
  const id = addProfile();
  const week = nextMonday();
  const draft = await selectWeeklyCandidate(env, { weekStart: week, profileId: id, actor: "t" });
  await editWeekly(env, draft.id, { headline: "Building tools for makers" });
  await recordApplicantApproval(env, draft.id, "ok");
  const scheduled = await scheduleWeekly(env, draft.id);
  assert.equal(scheduled.status, "scheduled");
  const start = weekStartEpoch(week);
  assert.equal(scheduled.starts_at, start);
  assert.equal(scheduled.ends_at, start + WEEK_SECONDS, "exactly seven days of exposure");
  assert.equal((await runWeeklyTransition(env, start - 1)).published, 0, "not before its start");
  assert.equal(await currentWeekly(env), null);
  assert.equal((await weeklyBySlug(env, draft.slug)), null, "scheduled content is not public yet");
  const live = await runWeeklyTransition(env, start);
  assert.equal(live.published, 1);
  const again = await runWeeklyTransition(env, start + 60);
  assert.deepEqual(again, { archived: 0, published: 0, returned_to_draft: 0 }, "a retried or overlapping cron run is a no-op");
  const published = await weeklyBySlug(env, draft.slug);
  assert.equal(published?.current, true);
  assert.deepEqual(await weeklyArchive(env), [], "the live feature is not listed among previous winners");
  assert.equal(published?.category_label, "Creator of the Week");
  assert.ok(await weeklyImageKey(env, draft.slug, "main") === null, "no image key was set for this fixture");
  // Day six is still live; at day seven it moves to the archive and stays public.
  assert.equal((await runWeeklyTransition(env, start + 6 * 86400)).archived, 0);
  const done = await runWeeklyTransition(env, start + WEEK_SECONDS);
  assert.equal(done.archived, 1);
  const archive = await weeklyArchive(env);
  assert.equal(archive.length, 1);
  assert.equal(archive[0].slug, draft.slug);
  assert.equal(archive[0].current, false);
  assert.equal((await weeklyBySlug(env, draft.slug))?.display_name, "Studio 1", "archive pages stay public");
});

await test("an expired published feature appears as a former winner even before the cron archives it", async () => {
  const { env, db, addProfile } = setup();
  const draft = await selectWeeklyCandidate(env, { weekStart: weekStartDate(t0), profileId: addProfile(), actor: "t" });
  await editWeekly(env, draft.id, { headline: "An expired weekly feature" });
  await recordApplicantApproval(env, draft.id, "Applicant approved the final copy");
  await publishWeeklyNow(env, draft.id);
  db.raw.prepare("UPDATE spotlight_weekly SET ends_at=? WHERE id=?").run(t0 - 1, draft.id);
  assert.equal(await currentWeekly(env), null, "an expired feature is no longer current");
  assert.equal((await weeklyBySlug(env, draft.slug))?.current, false, "the direct feature page identifies it as a former winner");
  const archive = await weeklyArchive(env);
  assert.equal(archive.length, 1, "the archive does not depend on the cron having run");
  assert.equal(archive[0].slug, draft.slug);
  assert.equal(archive[0].current, false);
});

await test("a weekly entry that was missed entirely returns to draft instead of publishing late", async () => {
  const { env, addProfile } = setup();
  const draft = await selectWeeklyCandidate(env, { weekStart: nextMonday(), profileId: addProfile(), actor: "t" });
  await editWeekly(env, draft.id, { headline: "Headline" });
  await recordApplicantApproval(env, draft.id, "ok");
  await scheduleWeekly(env, draft.id);
  const report = await runWeeklyTransition(env, weekStartEpoch(nextMonday()) + WEEK_SECONDS + 5);
  assert.equal(report.published, 0);
  assert.equal(report.returned_to_draft, 1);
  assert.equal((await listWeekly(env))[0].status, "draft");
});

await test("only one weekly feature can ever be published; publishing another moves the first to the archive", async () => {
  const { env, db, addProfile } = setup();
  const a = await selectWeeklyCandidate(env, { weekStart: weekStartDate(t0), profileId: addProfile(), actor: "t" });
  const b = await selectWeeklyCandidate(env, { weekStart: nextMonday(), profileId: addProfile(), actor: "t" });
  for (const row of [a, b]) { await editWeekly(env, row.id, { headline: "H " + row.id }); await recordApplicantApproval(env, row.id, "ok"); }
  await publishWeeklyNow(env, a.id);
  assert.equal((await currentWeekly(env))?.slug, a.slug);
  // The previous source listing can expire independently; publishing the next eligible winner must still archive it.
  db.raw.prepare("UPDATE spotlight_profiles SET listing_expires_at=? WHERE id=?").run(t0 - 1, (db.raw.prepare("SELECT profile_id FROM spotlight_weekly WHERE id=?").get(a.id) as any).profile_id);
  // The database itself refuses a second published row.
  assert.throws(() => db.raw.prepare("UPDATE spotlight_weekly SET status='published' WHERE id=?").run(b.id), /UNIQUE/);
  await publishWeeklyNow(env, b.id);
  assert.equal((await currentWeekly(env))?.slug, b.slug);
  assert.equal(((await listWeekly(env)).find(r => r.id === a.id))?.status, "archived");
  assert.equal(((await listWeekly(env)).filter(r => r.status === "published")).length, 1);
  await assert.rejects(editWeekly(env, b.id, { headline: "changed" }), (e: any) => e.code === "weekly_locked");
  await assert.rejects(cancelWeekly(env, b.id), (e: any) => e.code === "weekly_locked");
});

await test("editing scheduled copy returns it to draft; replacing the candidate resets applicant approval; cancel is reversible by reselecting", async () => {
  const { env, addProfile } = setup();
  const week = nextMonday();
  const first = addProfile(), second = addProfile();
  const draft = await selectWeeklyCandidate(env, { weekStart: week, profileId: first, actor: "t" });
  await editWeekly(env, draft.id, { headline: "Headline" });
  await recordApplicantApproval(env, draft.id, "ok");
  await scheduleWeekly(env, draft.id);
  const same = await editWeekly(env, draft.id, { headline: "Headline" });
  assert.ok(same.applicant_approved_at, "re-saving identical copy keeps the approval");
  await scheduleWeekly(env, draft.id);
  const edited = await editWeekly(env, draft.id, { intro: "Edited after scheduling" });
  assert.equal(edited.status, "draft", "approved schedule cannot change silently");
  assert.equal(edited.applicant_approved_at, null, "changed copy voids the applicant's approval of the earlier copy");
  await assert.rejects(scheduleWeekly(env, draft.id), (e: any) => e.code === "applicant_approval_required");
  await assert.rejects(publishWeeklyNow(env, draft.id), (e: any) => e.code === "applicant_approval_required");
  await recordApplicantApproval(env, draft.id, "approved the edited copy");
  await scheduleWeekly(env, draft.id);
  const replaced = await selectWeeklyCandidate(env, { weekStart: week, profileId: second, actor: "t" });
  assert.equal(replaced.id, draft.id, "one row per week");
  assert.equal(replaced.status, "draft");
  assert.equal(replaced.applicant_approved_at, null, "the new candidate needs their own approval");
  assert.equal(replaced.display_name, "Studio 2");
  await cancelWeekly(env, draft.id);
  assert.equal((await listWeekly(env))[0].status, "cancelled");
  const revived = await selectWeeklyCandidate(env, { weekStart: week, profileId: first, actor: "t" });
  assert.equal(revived.status, "draft");
});

await test("the public weekly DTO never carries private applicant data", async () => {
  const { env, addProfile } = setup();
  const draft = await selectWeeklyCandidate(env, { weekStart: weekStartDate(t0), profileId: addProfile(), actor: "t" });
  await editWeekly(env, draft.id, { headline: "H" });
  await recordApplicantApproval(env, draft.id, "private approval note");
  await publishWeeklyNow(env, draft.id);
  const dto = JSON.stringify(await currentWeekly(env));
  for (const secret of ["owner1@example.test", "hash1", "private approval note", "applicant_approved_at", "profile_id", "created_by", "editorial_story"]) {
    assert.equal(dto.includes(secret), false, `public DTO must not include ${secret}`);
  }
});

console.log("Spotlight 2.0 — expiry, archive and data minimisation");

await test("expiry keeps an archived tombstone, deletes images, redacts personal data and hides it from public results", async () => {
  const { env, db, bucket, addProfile } = setup();
  const id = addProfile({ listing_expires_at: t0 - 1 });
  const key = `spotlight/${id}/${"1".repeat(16)}`, galleryKey = `spotlight/${id}/${"2".repeat(16)}`, editorialKey = `spotlight/${id}/${"3".repeat(16)}`;
  db.raw.prepare("UPDATE spotlight_profiles SET image_key=?,image_size=10,image_content_type='image/png',editorial_image_key=?,editorial_image_size=10,editorial_image_content_type='image/png',featured_until=?,info_request_note='please send more',info_response_note='here is more' WHERE id=?").run(key, editorialKey, t0 + 3600, id);
  db.raw.prepare("INSERT INTO spotlight_gallery_images(profile_id,position,image_key,image_size,image_content_type,created_at) VALUES(?,?,?,?,?,?)").run(id, 1, galleryKey, 10, "image/png", t0);
  db.raw.prepare("INSERT INTO spotlight_email_outbox(id,profile_id,kind,ref,recipient,next_attempt_at,created_at) VALUES('o1',?,'approved','','owner1@example.test',?,?)").run(id, t0, t0);
  for (const k of [key, galleryKey, editorialKey]) bucket.objects.set(k, 10);
  const report = await cleanupSpotlightExpiry(env);
  assert.equal(report.failed, 0);
  assert.equal(report.expired, 1);
  assert.equal(bucket.objects.size, 0, "every expired listing image is removed from R2 (including the editorial photo)");
  const row = db.raw.prepare("SELECT * FROM spotlight_profiles WHERE id=?").get(id) as any;
  assert.ok(row, "the historical record is preserved");
  assert.equal(row.status, "archived"); assert.equal(row.application_status, "expired");
  assert.equal(row.featured_until, null);
  assert.equal(row.display_name, "Studio 1"); assert.ok(row.description); assert.equal(row.category, "creator");
  assert.equal(row.contact_email, ""); assert.equal(row.owner_token_hash, null);
  assert.equal(row.info_request_note, null); assert.equal(row.info_response_note, null); assert.equal(row.editorial_story, null);
  assert.equal(row.website_url, null); assert.equal(row.social_links, "{}"); assert.equal(row.download_links, null);
  assert.equal(row.editorial_image_key, null); assert.equal(row.image_key, null);
  assert.ok(row.archived_at && row.redacted_at);
  assert.equal((db.raw.prepare("SELECT recipient FROM spotlight_email_outbox WHERE id='o1'").get() as any).recipient, null);
  assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_gallery_images").get() as any).c, 0);
  // Never in an active result: every public query requires status='published'.
  assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_profiles WHERE status='published' AND (listing_expires_at IS NULL OR listing_expires_at>?)").get(t0) as any).c, 0);
  // Idempotent: a second run changes nothing.
  assert.deepEqual(await cleanupSpotlightExpiry(env), { expired: 0, failed: 0, removed_images: 0 });
});

await test("images referenced by a weekly archive entry survive the winner's listing expiry", async () => {
  const { env, db, bucket, addProfile } = setup();
  const id = addProfile();
  const key = `spotlight/${id}/${"a".repeat(16)}`, editorialKey = `spotlight/${id}/${"b".repeat(16)}`, galleryKey = `spotlight/${id}/${"c".repeat(16)}`;
  db.raw.prepare("UPDATE spotlight_profiles SET image_key=?,image_size=10,image_content_type='image/png',editorial_image_key=?,editorial_image_size=10,editorial_image_content_type='image/png' WHERE id=?").run(key, editorialKey, id);
  db.raw.prepare("INSERT INTO spotlight_gallery_images(profile_id,position,image_key,image_size,image_content_type,created_at) VALUES(?,?,?,?,?,?)").run(id, 1, galleryKey, 10, "image/png", t0);
  for (const k of [key, editorialKey, galleryKey]) bucket.objects.set(k, 10);
  const draft = await selectWeeklyCandidate(env, { weekStart: weekStartDate(t0), profileId: id, actor: "t" });
  await editWeekly(env, draft.id, { headline: "H" });
  await recordApplicantApproval(env, draft.id, "ok");
  await publishWeeklyNow(env, draft.id);
  db.raw.prepare("UPDATE spotlight_profiles SET listing_expires_at=? WHERE id=?").run(t0 - 1, id);
  await cleanupSpotlightExpiry(env);
  assert.deepEqual([...bucket.objects.keys()].sort(), [key, editorialKey].sort(), "only the non-archived gallery image is deleted");
  const profile = db.raw.prepare("SELECT contact_email,editorial_story,redacted_at FROM spotlight_profiles WHERE id=?").get(id) as any;
  assert.equal(profile.contact_email, ""); assert.equal(profile.editorial_story, null); assert.ok(profile.redacted_at, "personal data is still redacted");
  const image = await weeklyImageKey(env, draft.slug, "editorial");
  assert.equal(image?.key, editorialKey, "the archive page can still serve the approved photograph");
  assert.equal((await weeklyBySlug(env, draft.slug))?.display_name, "Studio 1");
});

await test("draft weekly snapshots do not exempt private profile images from retention", async () => {
  const { env, db, bucket, addProfile } = setup();
  const id = addProfile();
  const mainKey = `spotlight/${id}/${"d".repeat(16)}`;
  const editorialKey = `spotlight/${id}/${"e".repeat(16)}`;
  db.raw.prepare("UPDATE spotlight_profiles SET image_key=?,image_size=10,image_content_type='image/png',editorial_image_key=?,editorial_image_size=10,editorial_image_content_type='image/png' WHERE id=?").run(mainKey, editorialKey, id);
  bucket.objects.set(mainKey, 10); bucket.objects.set(editorialKey, 10);
  const draft = await selectWeeklyCandidate(env, { weekStart: weekStartDate(t0), profileId: id, actor: "t" });
  for (const status of ["draft", "scheduled", "cancelled"]) {
    db.raw.prepare("UPDATE spotlight_weekly SET status=? WHERE id=?").run(status, draft.id);
    assert.deepEqual(await weeklyProtectedKeys(env, [mainKey, editorialKey]), new Set(), `${status} snapshots are not permanent public archives`);
  }
  db.raw.prepare("UPDATE spotlight_weekly SET status='draft' WHERE id=?").run(draft.id);
  db.raw.prepare("UPDATE spotlight_profiles SET listing_expires_at=? WHERE id=?").run(t0 - 1, id);
  await cleanupSpotlightExpiry(env);
  await runSpotlightRetention(env);
  assert.equal(bucket.objects.has(mainKey), false, "expired listing image is deleted");
  assert.equal(bucket.objects.has(editorialKey), false, "expired private editorial image is deleted");
  assert.equal(await weeklyImageKey(env, draft.slug, "main"), null, "draft images are never publicly served");
  assert.equal(await weeklyImageKey(env, draft.slug, "editorial"), null, "draft editorial images are never publicly served");
});

await test("a failed R2 delete keeps the record un-redacted and the next run retries safely", async () => {
  const { env, db, bucket, addProfile } = setup();
  const id = addProfile({ listing_expires_at: t0 - 1 });
  const key = `spotlight/${id}/${"d".repeat(16)}`;
  db.raw.prepare("UPDATE spotlight_profiles SET image_key=?,image_size=10,image_content_type='image/png' WHERE id=?").run(key, id);
  bucket.objects.set(key, 10); bucket.fail.add(key);
  const failed = await cleanupSpotlightExpiry(env);
  assert.equal(failed.failed, 1);
  assert.equal((db.raw.prepare("SELECT image_key FROM spotlight_profiles WHERE id=?").get(id) as any).image_key, key, "image reference retained so it can be retried");
  const retryState = db.raw.prepare("SELECT attempts,next_attempt_at FROM spotlight_cleanup_retries WHERE profile_id=? AND task='expiry'").get(id) as any;
  assert.equal(retryState.attempts, 1, "failed R2 deletion is recorded for retry");
  assert.ok(retryState.next_attempt_at > Math.floor(Date.now() / 1000), "retry is deferred by backoff rather than retried immediately");
  bucket.fail.clear();
  // Advance the persisted retry deadline to simulate the scheduled backoff window elapsing.
  db.raw.prepare("UPDATE spotlight_cleanup_retries SET next_attempt_at=0 WHERE profile_id=? AND task='expiry'").run(id);
  const retry = await cleanupSpotlightExpiry(env);
  assert.equal(retry.failed, 0);
  assert.equal(bucket.objects.size, 0);
  assert.equal((db.raw.prepare("SELECT image_key FROM spotlight_profiles WHERE id=?").get(id) as any).image_key, null);
});

await test("never-published archived applications keep contact details for 30 days, then are redacted; live profiles are never redacted", async () => {
  const { env, db, addProfile } = setup();
  const declinedRecent = addProfile({ status: "archived", application_status: "declined", published_at: null, archived_at: t0 - 86400, decline_reason: "Not a fit at this time" });
  const declinedOld = addProfile({ status: "archived", application_status: "declined", published_at: null, archived_at: t0 - 31 * 86400 });
  const live = addProfile();
  const report = await runSpotlightRetention(env);
  assert.equal(report.redacted, 1);
  const get = (id: string) => db.raw.prepare("SELECT contact_email,owner_token_hash,decline_reason,redacted_at FROM spotlight_profiles WHERE id=?").get(id) as any;
  assert.notEqual(get(declinedRecent).contact_email, "");
  assert.equal(get(declinedOld).contact_email, "");
  assert.equal(get(declinedOld).owner_token_hash, null);
  assert.equal(get(declinedRecent).decline_reason, "Not a fit at this time", "administrative decision records are kept");
  assert.equal(await redactArchivedProfile(env, live), false, "a live profile can never be redacted");
  assert.notEqual(get(live).contact_email, "");
  assert.equal(await redactArchivedProfile(env, declinedOld), false, "redaction is idempotent");
});

await test("a returning applicant can reapply after expiry (the duplicate guard ignores archived records)", async () => {
  const { db, addProfile } = setup();
  const id = addProfile({ listing_expires_at: t0 - 1 });
  db.raw.prepare("UPDATE spotlight_profiles SET status='archived',application_status='expired',archived_at=? WHERE id=?").run(t0, id);
  const guard = db.raw.prepare("SELECT 1 AS hit FROM spotlight_profiles WHERE contact_email=? AND lower(display_name)=lower(?) AND status<>'archived' AND created_at>=?").get("owner1@example.test", "Studio 1", 0);
  assert.equal(guard, undefined);
});

await test("migration 0027 preserved existing outbox rows and defaults new columns safely", () => {
  const { db, addProfile } = setup();
  const id = addProfile({ editorial_opt_in: 0, editorial_status: "none", editorial_story: null, editorial_category: null });
  const row = db.raw.prepare("SELECT editorial_opt_in,editorial_status,featured_source,archived_at,redacted_at FROM spotlight_profiles WHERE id=?").get(id) as any;
  assert.deepEqual({ ...row }, { editorial_opt_in: 0, editorial_status: "none", featured_source: null, archived_at: null, redacted_at: null });
  assert.throws(() => db.raw.prepare("UPDATE spotlight_profiles SET editorial_category='wizard' WHERE id=?").run(id), /CHECK/);
  assert.throws(() => db.raw.prepare("UPDATE spotlight_profiles SET editorial_status='bogus' WHERE id=?").run(id), /CHECK/);
  assert.ok(db.raw.prepare("INSERT INTO spotlight_email_outbox(id,profile_id,kind,next_attempt_at,created_at) VALUES('x',?,'weekly_published',1,1)").run(id));
  assert.throws(() => db.raw.prepare("INSERT INTO spotlight_email_outbox(id,profile_id,kind,next_attempt_at,created_at) VALUES('y',?,'not_a_kind',1,1)").run(id), /CHECK/);
  assert.equal(MAX_FEATURED_SLOTS, 4);
});

await test("public Spotlight and weekly destinations reject unsafe or mismatched legacy URLs", () => {
  assert.equal(safeSpotlightWebsiteUrl("https://example.com/work"), "https://example.com/work");
  assert.equal(safeSpotlightWebsiteUrl("example.com/work"), "https://example.com/work");
  assert.equal(safeSpotlightWebsiteUrl("javascript:alert(1)"), null);
  assert.equal(safeSpotlightWebsiteUrl("https://user:pass@example.com"), null);
  assert.equal(safeSpotlightSocialUrl("instagram", "https://www.instagram.com/creator"), "https://www.instagram.com/creator");
  assert.equal(safeSpotlightSocialUrl("instagram", "https://instagram.com.evil.example/creator"), null);
  assert.equal(safeSpotlightSocialUrl("instagram", "javascript:alert(1)"), null);
  assert.equal(safeSpotlightSocialUrl("unknown", "https://instagram.com/creator"), null);
  assert.deepEqual(publicSpotlightSocialLinks(JSON.stringify({
    instagram: "https://instagram.com/creator",
    youtube: "https://youtube.com/@creator",
    x: "https://evil.example/creator",
    unknown: "https://example.com",
    facebook: "javascript:alert(1)"
  })), {
    instagram: "https://instagram.com/creator",
    youtube: "https://youtube.com/@creator"
  });

  const dto = weeklyPublicDto({
    id: "weekly-id", slug: "weekly-slug", category: "creator", week_start: "2026-12-14",
    display_name: "Creator", website_url: "javascript:alert(1)",
    social_links: JSON.stringify({ instagram: "https://instagram.com.evil.example/creator", x: "https://x.com/creator" }),
    article: "[]", download_links: "[]", status: "published", starts_at: 1, ends_at: 9999999999
  });
  assert.equal(dto.website_url, null, "weekly public DTO must not expose an unsafe website destination");
  assert.deepEqual(dto.social_links, { x: "https://x.com/creator" }, "weekly public DTO must validate platform hostnames, not just HTTPS");
});

console.log(`\nspotlight-v2: ${passed} tests passed`);
