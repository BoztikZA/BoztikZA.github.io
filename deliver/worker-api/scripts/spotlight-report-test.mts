/** Per-link attribution, performance reports (JSON / CSV / PDF) and their privacy and permission rules, on real SQL. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { handleSpotlightAdmin, handleSpotlightPublic } from "../src/routes/spotlight.ts";
import { sessionTokenHash } from "../src/lib/auth.ts";
import { pdfText } from "../src/lib/spotlight-report-pdf.ts";
import { Bucket, TestD1 } from "./support/test-d1.mts";
// @ts-ignore plain browser modules
import { describeClick } from "../../../spotlight/analytics.js";
// @ts-ignore
import { attentionReasons, groupSeries, lifecycle, programmeCounts, promotionType } from "../../../deliver-v3/js/spotlight-insights.js";

// @ts-ignore
import { canDraftRenewal, mailtoLink, renewalDue, renewalEmail } from "../../../deliver-v3/js/spotlight-renewal.js";

let passed = 0;
const test = async (name: string, fn: () => void | Promise<void>) => { try { await fn(); passed += 1; console.log("  ok  " + name); } catch (e) { console.error("FAIL  " + name); throw e; } };
const SALT = "report-salt", TOKEN = "report-admin-token", now = () => Math.floor(Date.now() / 1000);
const db = new TestD1();
db.raw.prepare("INSERT INTO sessions(token_hash,email,created_at,expires_at,revoked) VALUES(?,?,?,?,0)").run(await sessionTokenHash(TOKEN, SALT), "admin@example.test", 1, now() + 3600);
const env: any = { DB: db, BUCKET: new Bucket(), AUTH_TOKEN_SALT: SALT, PUBLIC_ORIGIN: "https://www.boztik.com", ALLOWED_ORIGINS: "https://www.boztik.com", RATE_LIMIT_PUBLIC_PER_MINUTE: "100000" };
globalThis.fetch = (async () => new Response("no", { status: 404 })) as typeof fetch;
const A = "a".repeat(20), B = "b".repeat(20);
const social = { instagram: "https://instagram.com/alpha" };
const downloads = [{ type: "google_play", url: "https://play.google.com/store/apps/details?id=alpha" }];
for (const [id, name] of [[A, "=Alpha “Studio” ☃"], [B, "Beta Secret Co"]]) {
  db.raw.prepare(`INSERT INTO spotlight_profiles(id,slug,display_name,tagline,description,category,contact_email,website_url,social_links,download_links,status,application_status,created_at,updated_at,published_at,listing_expires_at,decline_reason)
    VALUES(?,?,?,?,?,?,?,?,?,?,'published','published',?,?,?,?,?)`).run(id!, "slug-" + id![0], name!, "tagline here", "d".repeat(40), "creator", "private-" + id![0] + "@example.test", "https://alpha.example/", JSON.stringify(social), JSON.stringify(downloads), now() - 10 * 86400, now(), now() - 10 * 86400, now() + 20 * 86400, "INTERNAL NOTE");
}
let c = 0;
const send = async (body: Record<string, unknown>, headers: Record<string, string> = {}) => {
  const r = await handleSpotlightPublic(new Request("https://deliver-api.boztik.com/x", { method: "POST", headers: { Origin: "https://www.boztik.com", "Content-Type": "application/json", "User-Agent": "Mozilla/5.0", ...headers }, body: JSON.stringify({ event_id: "evt" + String(++c).padStart(14, "0"), profile_id: A, ...body }) }), "event", env, {} as never);
  return r.json() as Promise<any>;
};
const admin = (path: string, query = "", auth = true) => handleSpotlightAdmin(new Request("https://deliver-api.boztik.com/x" + query, { headers: auth ? { Authorization: "Bearer " + TOKEN } : {} }), path, env);
const view = { type: "view", visitor_id: "123e4567-e89b-12d3-a456-426614174000" };
const click = (link: string, target = "other") => send({ type: "click", target, link });

await send(view); await send(view); await send({ ...view, visitor_id: "123e4567-e89b-12d3-a456-426614174999" });
await click("website", "website"); await click("website"); await click("social:instagram", "social"); await click("download:google_play");
await click("download:apple_app_store"); await click("social:evil<script>"); await send({ type: "click", target: "website" });
await send(view, { Authorization: "Bearer " + TOKEN }); await click("website"  , "website").then(() => 0);
await send({ type: "click", target: "website", link: "website" }, { "User-Agent": "Googlebot" });

const report = async (q = "?period=30d", id = A) => ((await (await admin(`profile/${id}/report`, q)).json()) as any).report;

await test("totals match the recorded events; admin and bot traffic excluded", async () => {
  const r = await report();
  assert.equal(r.totals.views, 3); assert.equal(r.totals.unique_views, 2); assert.equal(r.totals.outbound_clicks, 8);
  assert.equal(r.totals.website_clicks, 3); assert.equal(r.totals.social_clicks, 1); assert.equal(r.totals.download_clicks, 1);
  assert.equal(r.totals.other_clicks, 3, "unlisted and target-only destinations stay unclassified");
  assert.equal(r.click_rate, 8 / 3);
});
await test("only destinations that exist on the profile become link rows", async () => {
  assert.deepEqual((await report()).links.map((l: any) => [l.key, l.clicks]), [["website", 3], ["download:google_play", 1], ["social:instagram", 1]]);
});
await test("another profile's report never includes these events", async () => {
  const r = await report("?period=all", B);
  assert.equal(r.totals.views + r.totals.outbound_clicks, 0); assert.equal(r.links.length, 0); assert.equal(r.click_rate, null);
});
await test("date filters: presets, listing, all and custom", async () => {
  assert.equal((await report("?period=7d")).series.length, 7);
  assert.equal((await report("?period=listing")).series.length, 11);
  assert.equal((await report("?period=all")).totals.views, 3);
  const old = new Date(Date.now() - 40 * 86400000).toISOString().slice(0, 10);
  const r = await report(`?period=custom&from=${old}&to=${old}`);
  assert.equal(r.totals.views, 0); assert.equal(r.series.length, 1);
});
await test("invalid ranges, periods and formats are rejected", async () => {
  for (const q of ["?period=custom&from=2026-02-30&to=2026-03-01", "?period=custom&from=2030-01-01&to=2030-01-02", "?period=custom&from=2020-01-01&to=2026-01-01", "?period=year", "?format=xls"]) assert.equal((await admin(`profile/${A}/report`, q)).status, 422, q);
  assert.equal((await admin(`profile/${"f".repeat(20)}/report`)).status, 404);
});
await test("every format requires an admin session", async () => {
  for (const q of ["", "?format=pdf", "?format=csv"]) assert.equal((await admin(`profile/${A}/report`, q, false)).status, 401);
});
await test("CSV matches the data, blocks formulas and carries no private fields", async () => {
  const res = await admin(`profile/${A}/report`, "?period=7d&format=csv"); const csv = await res.text();
  assert.match(res.headers.get("Content-Disposition")!, /attachment; filename="boztik-spotlight-slug-a-/);
  assert.match(csv, /"'=Alpha/); assert.match(csv, /"Total",3,2,0,8,3,1,0,1,3,0,0/);
  for (const secret of ["private-a@", "INTERNAL NOTE", "Beta Secret"]) assert.ok(!csv.includes(secret), secret);
});
await test("PDF renders (including non-Latin characters and an empty profile)", async () => {
  for (const id of [A, B]) {
    const res = await admin(`profile/${id}/report`, "?period=all&format=pdf");
    assert.equal(res.status, 200); assert.equal(res.headers.get("Content-Type"), "application/pdf");
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.ok((await PDFDocument.load(bytes)).getPageCount() >= 1);
    if (process.env.REPORT_OUT) writeFileSync(`${process.env.REPORT_OUT}/sample-${id[0]}.pdf`, bytes);
  }
  assert.equal(pdfText("a☃’b"), "a?'b");
});
await test("programme list exposes Feature of the Week flag and history; analytics carries directory views", async () => {
  const list = await (await admin("")).json() as any;
  assert.ok(list.profiles.every((p: any) => Array.isArray(p.weekly_history) && "editorial_opt_in" in p));
  const programme = await (await admin("analytics")).json() as any;
  assert.deepEqual(programme.pages, { directory_views: 0, submit_views: 0 });
});
await test("before migration 0028 clicks still count and reports say link detail is unavailable", async () => {
  db.raw.exec("DROP TABLE spotlight_link_daily");
  const error = console.error; console.error = () => {};
  try { assert.equal((await click("website", "website")).counted, true); } finally { console.error = error; }
  const r = await report();
  assert.equal(r.link_tracking.available, false); assert.equal(r.totals.outbound_clicks, 9); assert.equal(r.totals.website_clicks, 4);
});
await test("browser click description matches the stored destinations", () => {
  const profile = { website_url: "https://alpha.example/", social_links: social, download_links: downloads, song: {}, video: { platform: "youtube" } };
  const el = (href: string, cls = "") => ({ href, closest: (s: string) => s === cls ? {} : null });
  assert.deepEqual(describeClick(el("https://alpha.example/"), profile), { target: "website", link: "website" });
  assert.deepEqual(describeClick(el(social.instagram), profile), { target: "social", link: "social:instagram" });
  assert.deepEqual(describeClick(el(downloads[0]!.url, ".sp-dl-btn"), profile), { target: "other", link: "download:google_play" });
  assert.deepEqual(describeClick(el("https://youtu.be/x", ".sp-media-link-card"), profile), { target: "media", link: "media:youtube" });
});
await test("request type, state, counts, attention and trend grouping", () => {
  const base = { status: "pending", application_status: "new", editorial_opt_in: true, editorial_status: "candidate" };
  assert.equal(promotionType(base).key, "both"); assert.equal(promotionType({}).key, "standard");
  assert.equal(lifecycle({ status: "published", application_status: "published", listing_expires_at: 1 }).key, "expired");
  assert.equal(lifecycle({ status: "pending", application_status: "declined" }).key, "rejected");
  assert.equal(attentionReasons(base).length, 2);
  const counts = programmeCounts([base, { status: "published", application_status: "published", featured: true }]);
  assert.deepEqual([counts.total, counts.pending, counts.live, counts.featured, counts.weeklyApplications], [2, 1, 1, 1, 1]);
  const row = (day: string) => ({ day, views: 1, outbound_clicks: 0, featured_impressions: 0 });
  assert.deepEqual(groupSeries([row("2026-11-29"), row("2026-11-30"), row("2026-12-01")], "week").map((g: any) => [g.key, g.views]), [["2026-11-23", 1], ["2026-11-30", 2]]);
  assert.equal(groupSeries([row("2026-11-30"), row("2026-12-01")], "month").length, 2);
});
await test("renewal email: eligibility, honest figures and safe mail link", () => {
  const at = Date.parse("2026-12-04T10:00:00Z"), soon = at / 1000 + 3 * 86400;
  const live = { status: "published", application_status: "published", listing_expires_at: soon, contact_email: "a@example.test", display_name: "Alpha" };
  assert.equal(renewalDue(live, at), true);
  const later = { ...live, listing_expires_at: soon + 20 * 86400 };
  assert.deepEqual([canDraftRenewal(later, at), renewalDue(later, at)], [true, false]);
  for (const no of [{ ...live, contact_email: "" }, { ...live, listing_expires_at: at / 1000 - 1 }, { ...live, application_status: "declined" }, { ...live, status: "pending", application_status: "new" }]) assert.equal(canDraftRenewal(no, at), false);
  const mail = renewalEmail(live, { from: "2026-11-07", to: "2026-12-04", views: 1, clicks: 0, featured: 0 });
  assert.match(mail.body, /- 1 profile view\n/); assert.doesNotMatch(mail.body, /click|featured placement/);
  assert.doesNotMatch(renewalEmail(live, { views: 0, clicks: 0, featured: 0 }).body, /recorded/);
  assert.match(renewalEmail(live, null).body, /spotlight\/submit/);
  const link = mailtoLink({ to: "a@example.test?bcc=x@y.z", subject: "A&B", body: "x\ny" });
  assert.equal(link, "mailto:a@example.test%3Fbcc%3Dx@y.z?subject=A%26B&body=x%0D%0Ay");
});
console.log(`${passed} spotlight report tests passed`);
