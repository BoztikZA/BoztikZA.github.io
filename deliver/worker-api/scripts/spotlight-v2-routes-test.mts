// Spotlight 2.0 API tests: real handlers, real sessions, real migrated SQLite schema.
import assert from "node:assert/strict";
import { TestD1, Bucket } from "./support/test-d1.mts";
import { handleSpotlightAdmin, handleSpotlightPublic, publicDto } from "../src/routes/spotlight.ts";
import { sessionTokenHash } from "../src/lib/auth.ts";
import { weekStartDate, addWeeks } from "../src/lib/spotlight-editorial.ts";

const SALT = "test-salt";
const t0 = Math.floor(Date.now() / 1000);
const db = new TestD1();
const bucket = new Bucket();
const env: any = { DB: db, BUCKET: bucket, AUTH_TOKEN_SALT: SALT, RATE_LIMIT_PUBLIC_PER_MINUTE: "100000", ALLOWED_ORIGINS: "https://www.boztik.com" };
db.raw.prepare("INSERT INTO sessions(token_hash,email,created_at,expires_at) VALUES(?,?,?,?)").run(await sessionTokenHash("admin-token", SALT), "admin@example.test", t0, t0 + 3600);

const hex = (n: number) => n.toString(16).padStart(20, "0");
let n = 0;
const addProfile = (over: Record<string, unknown> = {}) => {
  n += 1; const id = hex(n);
  const row: Record<string, unknown> = {
    id, slug: "studio-" + n, display_name: "Studio " + n, tagline: "A useful tagline " + n,
    description: "A description long enough to be a real listing for testing purposes.", category: "creator",
    contact_email: `owner${n}@example.test`, social_links: "{}", status: "published", application_status: "published",
    created_at: t0 - 1000 + n, updated_at: t0 - 1000 + n, published_at: t0 - 1000 + n, listing_expires_at: t0 + 20 * 86400,
    owner_token_hash: "secret-hash-" + n, editorial_opt_in: 1, editorial_consent_at: t0 - 100, editorial_category: "creator", editorial_status: "approved",
    editorial_story: JSON.stringify({ about: "I build things for makers.", inspiration: "A frustrating weekend.", challenge: "Finding time.", proud: "Shipping v1.", different: "It is honest.", ambitions: "A thousand users.", advice: "Start before ready.", extra: "" }),
    ...over,
  };
  const cols = Object.keys(row);
  db.raw.prepare(`INSERT INTO spotlight_profiles(${cols.join(",")}) VALUES(${cols.map(() => "?").join(",")})`).run(...(row ? Object.values(row) as never[] : []));
  return id;
};
const admin = (method: string, path: string, body?: unknown, token = "admin-token") =>
  handleSpotlightAdmin(new Request("https://worker.test/api/admin/spotlight/" + path, {
    method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }), path.split("?")[0]!, env);
let weeklyEventSequence = 0;
const pub = (method: string, path: string, body?: unknown) => {
  const payload = body !== undefined && /^weekly\/[^/]+\/event$/.test(path) && body && typeof body === "object"
    ? { event_id: `00000000-0000-4000-8000-${String(++weeklyEventSequence).padStart(12, "0")}`, ...(body as Record<string, unknown>) }
    : body;
  return handleSpotlightPublic(new Request("https://worker.test/api/public/spotlight/" + path, {
    method, headers: { ...(payload !== undefined ? { "Content-Type": "application/json", Origin: "https://www.boztik.com" } : {}) },
    body: payload !== undefined ? JSON.stringify(payload) : undefined,
  }), path.split("?")[0]!, env, {} as never);
};
const j = async (r: Response) => (await r.json()) as any;

let passed = 0;
const test = async (name: string, fn: () => Promise<void>) => { try { await fn(); passed += 1; console.log("  ok  " + name); } catch (e) { console.error("  FAIL " + name); throw e; } };

await test("every new administrator route rejects unauthenticated and invalid-token requests", async () => {
  for (const [method, path] of [["GET", "weekly"], ["POST", "weekly"], ["GET", "weekly/candidates"], ["GET", "featured/slots"], ["POST", "featured/slots"], ["PUT", "featured/order"], ["PUT", "featured/auto-fill"]] as const) {
    assert.equal((await admin(method, path, method === "GET" ? undefined : {}, "")).status, 401, `${method} ${path} without a token`);
    assert.equal((await admin(method, path, method === "GET" ? undefined : {}, "wrong-token")).status, 401, `${method} ${path} with a bad token`);
  }
});

await test("featured slots API enforces the cap of four and the public endpoint returns at most four without private data", async () => {
  const ids = [1, 2, 3, 4, 5].map(() => addProfile());
  // The public featured carousel is Premium-only. Give every fixture a valid active
  // Premium membership so this test exercises the intended eligibility contract.
  for (const [index, id] of ids.entries()) {
    db.raw.prepare(
      "INSERT INTO spotlight_memberships(id,profile_id,purchase_id,tier,state,term_days,activated_at,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
    ).run(`premium-membership-${index + 1}`, id, `premium-purchase-${index + 1}`, "premium", "active", 30, t0 - 60, t0 + 30 * 86400, t0 - 60, t0 - 60);
  }
  for (const id of ids.slice(0, 4)) assert.equal((await admin("POST", "featured/slots", { profile_id: id, days: 7 })).status, 200);
  const full = await admin("POST", "featured/slots", { profile_id: ids[4], days: 7 });
  assert.equal(full.status, 409);
  assert.equal((await j(full)).code, "featured_full");
  assert.equal((await admin("POST", "featured/slots", { profile_id: "nope", days: 7 })).status, 422);
  assert.equal((await admin("POST", "featured/slots", { profile_id: ids[0], days: 99 })).status, 422);
  const listed = await j(await admin("GET", "featured/slots"));
  assert.equal(listed.slots.length, 4); assert.equal(listed.max, 4);
  const featuredSql: string[] = [];
  const originalPrepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => { if (sql.includes("FROM spotlight_profiles")) featuredSql.push(sql); return originalPrepare(sql); }) as typeof db.prepare;
  const publicRes = await pub("GET", "featured");
  db.prepare = originalPrepare;
  assert.equal(featuredSql.length, 1, "featured endpoint uses one profile-table read, not separate slot and hydration reads");
  const featuredProjection = featuredSql[0].replaceAll(" ", "").replaceAll("\n", "").replaceAll("\r", "").toLowerCase();
  assert.ok(featuredProjection.startsWith("selectp.id,p.slug,p.display_name,p.tagline,p.description,p.category,p.website_url,p.social_links,p.download_links,p.song_metadata,p.video_metadata,p.image_key,p.status,p.featured_until,p.created_at,p.listing_expires_at,p.featured_source,p.featured_started_at,p.featured_order,m.tierasmembership_tier,m.stateasmembership_state,m.activated_atasmembership_activated_at,m.expires_atasmembership_expires_atfromspotlight_profilesp"), "featured query explicitly selects public DTO fields and the minimum membership eligibility fields");
  assert.ok(!featuredProjection.includes("p.*"), "featured query must never select every profile column");
  assert.ok(featuredProjection.includes("leftjoinspotlight_membershipsm"), "featured query joins membership state for server-side Premium eligibility");
  assert.ok(featuredProjection.includes("m.profile_id=p.idandm.state='active'"), "only active membership rows are considered");
  assert.ok(featuredProjection.includes("status='published'"), "featured query includes only published profiles");
  assert.ok(featuredProjection.includes("featured_until>?"), "featured query excludes expired featured placements");
  assert.ok(featuredProjection.includes("listing_expires_atisnull"), "featured query preserves listings without an expiry");
  assert.ok(featuredProjection.includes("listing_expires_at>?"), "featured query excludes expired listings");
  for (const privateField of ["contact_email", "owner_token_hash", "editorial_story", "info_request_note"]) assert.equal(featuredProjection.includes(privateField), false, `featured query excludes ${privateField}`);
  assert.equal(publicRes.headers.get("Cache-Control"), "no-store", "featured profiles must not remain cached beyond listing expiry");
  const body = await j(publicRes);
  assert.equal(body.profiles.length, 4);
  const raw = JSON.stringify(body);
  for (const secret of ["owner1@example.test", "secret-hash", "editorial_story", "contact_email", "owner_token"]) assert.equal(raw.includes(secret), false, `public featured must not leak ${secret}`);
  // Replace one, then remove one.
  assert.equal((await admin("POST", "featured/slots", { profile_id: ids[4], replace_id: ids[0] })).status, 200);
  assert.equal((await j(await admin("GET", "featured/slots"))).slots.some((s: any) => s.id === ids[0]), false);
  assert.equal((await admin("DELETE", "featured/slots/" + ids[1])).status, 200);
  assert.equal((await j(await admin("GET", "featured/slots"))).slots.length, 3);
  assert.equal((await admin("PUT", "featured/order", { ids: [ids[4], ids[2], ids[3]] })).status, 200);
  assert.equal((await admin("PUT", "featured/order", { ids: [ids[4]] })).status, 409);
  assert.equal((await admin("PUT", "featured/auto-fill", { enabled: "yes" })).status, 422);
  assert.equal((await admin("PUT", "featured/auto-fill", { enabled: false })).status, 200);
  assert.equal((await j(await admin("GET", "featured/slots"))).auto_fill, false);
});

await test("featured endpoint returns an empty, non-cacheable response when there are no active placements", async () => {
  db.raw.prepare("UPDATE spotlight_profiles SET featured_until=NULL,featured_source=NULL,featured_order=NULL").run();
  const response = await pub("GET", "featured");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual((await j(response)).profiles, []);
});

await test("the legacy featured endpoint and profile PATCH add placements (never retire the others) and respect the cap", async () => {
  db.raw.prepare("UPDATE spotlight_profiles SET featured_until=NULL,featured_source=NULL").run();
  const [a, b, c, d, e] = [1, 2, 3, 4, 5].map(() => addProfile());
  db.raw.prepare("UPDATE spotlight_profiles SET featured_until=NULL,featured_source=NULL").run();
  assert.equal((await admin("PUT", "featured", { profile_id: a, expected_current_id: null })).status, 200);
  assert.equal((await admin("PUT", "featured", { profile_id: b, expected_current_id: null })).status, 200, "a second placement does not retire the first");
  assert.equal((await j(await admin("GET", "featured/slots"))).slots.length, 2);
  assert.equal((await admin("PUT", "featured", { profile_id: c, expected_current_id: "f".repeat(20) })).status, 409, "stale expected_current_id is rejected");
  assert.equal((await admin("PUT", "featured", { profile_id: c })).status, 422, "expected_current_id is still required");
  await admin("PUT", "featured", { profile_id: c, expected_current_id: null });
  await admin("PUT", "featured", { profile_id: d, expected_current_id: null });
  const over = await admin("PUT", "featured", { profile_id: e, expected_current_id: null });
  assert.equal(over.status, 409, "a fifth manual placement is refused without naming one to replace");
  assert.equal((await admin("PUT", "featured", { profile_id: e, expected_current_id: a })).status, 200);
  assert.equal((await j(await admin("GET", "featured/slots"))).slots.length, 4);
});

await test("editorial candidates: filter by category/status, approve/decline, change category, record interview", async () => {
  const cand = addProfile({ editorial_status: "candidate", editorial_category: "startup", editorial_consent_at: t0 - 100 });
  addProfile({ editorial_opt_in: 0, editorial_status: "none", editorial_category: null, editorial_story: null });
  const all = await j(await admin("GET", "weekly/candidates"));
  assert.ok(all.candidates.every((c: any) => c.story !== undefined));
  assert.equal(all.candidates.some((c: any) => c.id === cand), true);
  assert.equal(all.candidates.every((c: any) => !("contact_email" in c)), true, "candidate list exposes no contact data");
  assert.equal((await j(await admin("GET", "weekly/candidates?category=startup&status=candidate"))).candidates.every((c: any) => c.editorial_category === "startup"), true);
  assert.equal((await admin("GET", "weekly/candidates?category=wizard")).status, 422);
  assert.equal((await admin("GET", "weekly/candidates?status=bogus")).status, 422);
  assert.equal((await admin("PATCH", `weekly/candidates/${cand}`, { editorial_status: "bogus" })).status, 422);
  assert.equal((await admin("PATCH", `weekly/candidates/${cand}`, { editorial_category: "wizard" })).status, 422);
  assert.equal((await admin("PATCH", `weekly/candidates/${cand}`, {})).status, 422);
  const noConsent = addProfile({ editorial_status: "candidate", editorial_consent_at: null });
  assert.equal((await admin("PATCH", `weekly/candidates/${noConsent}`, { editorial_status: "approved" })).status, 409, "editorial approval requires recorded applicant consent");
  const unpublished = addProfile({ editorial_status: "candidate", editorial_consent_at: t0 - 100, status: "pending" });
  assert.equal((await admin("PATCH", `weekly/candidates/${unpublished}`, { editorial_status: "approved" })).status, 409, "editorial approval requires an approved published listing");
  const incompleteStory = addProfile({ editorial_status: "candidate", editorial_consent_at: t0 - 100, editorial_story: "{}" });
  assert.equal((await admin("PATCH", `weekly/candidates/${incompleteStory}`, { editorial_status: "approved" })).status, 422, "editorial approval requires a complete applicant story");
  const expired = addProfile({ editorial_status: "candidate", listing_expires_at: t0 - 1 });
  assert.equal((await admin("PATCH", `weekly/candidates/${expired}`, { editorial_status: "approved" })).status, 409, "an expired listing cannot be approved for editorial consideration");
  assert.equal((await admin("POST", "weekly", { week_start: weekStartDate(t0), profile_id: expired })).status, 409, "an expired listing cannot be selected for the weekly feature");
  assert.equal((await admin("PATCH", `weekly/candidates/${cand}`, { editorial_status: "approved", editorial_category: "indie", interview_completed: true })).status, 200);
  const row = db.raw.prepare("SELECT editorial_status,editorial_category,interview_completed_at,editorial_reviewed_at FROM spotlight_profiles WHERE id=?").get(cand) as any;
  assert.equal(row.editorial_status, "approved"); assert.equal(row.editorial_category, "indie");
  assert.ok(row.interview_completed_at && row.editorial_reviewed_at);
  assert.equal((await admin("PATCH", `weekly/candidates/${"e".repeat(20)}`, { editorial_status: "approved" })).status, 404);
});

await test("end-to-end weekly workflow through the API: select → edit → approval → schedule → publish → public pages + archive", async () => {
  const winner = addProfile({
    website_url: "https://weekly-example.test/",
    download_links: JSON.stringify([{ type: "generic", url: "https://weekly-example.test/download" }]),
  });
  const week = weekStartDate(t0);
  assert.equal((await j(await admin("GET", "weekly"))).timezone, "Africa/Johannesburg");
  assert.equal((await admin("POST", "weekly", { week_start: addWeeks(week, -1), profile_id: winner })).status, 422);
  assert.equal((await admin("POST", "weekly", { week_start: week, profile_id: "bad" })).status, 422);
  const noConsent = addProfile({ editorial_consent_at: null });
  assert.equal((await admin("POST", "weekly", { week_start: week, profile_id: noConsent })).status, 409, "selection independently requires recorded editorial consent");
  const incomplete = addProfile({ editorial_story: "{}" });
  assert.equal((await admin("POST", "weekly", { week_start: week, profile_id: incomplete })).status, 422, "selection independently validates every required applicant answer");
  const created = await j(await admin("POST", "weekly", { week_start: week, profile_id: winner, category: "business" }));
  const id = created.feature.id;
  assert.equal(created.feature.status, "draft");
  assert.equal((await pub("GET", "weekly/" + created.feature.slug)).status, 404, "draft is not public");
  assert.equal((await admin("POST", `weekly/${id}/schedule`)).status, 422, "no applicant approval yet");
  assert.equal((await admin("POST", `weekly/${id}/publish`)).status, 422);
  assert.equal((await admin("PATCH", `weekly/${id}`, { headline: "Building for makers", article: "not an array" })).status, 422);
  assert.equal((await admin("PATCH", `weekly/${id}`, { headline: "Building for makers", category: "wizard" })).status, 422);
  const edited = await j(await admin("PATCH", `weekly/${id}`, { headline: "Building for makers", article: [{ heading: "Hello", body: "<img src=x onerror=alert(1)> plain text" }, { heading: "Empty", body: "   " }] }));
  assert.equal(edited.feature.article.length, 1, "empty sections are dropped");
  assert.equal((await admin("POST", `weekly/${id}/approval`, { note: "" })).status, 422, "approval needs a factual audit note");
  assert.equal((await admin("POST", `weekly/${id}/approval`, { note: "   " })).status, 422, "whitespace is not an approval record");
  assert.equal((await admin("POST", `weekly/${id}/approval`, { note: "Approved by email on 19 Dec 2026" })).status, 200);
  assert.equal((await admin("POST", `weekly/${id}/publish`)).status, 200);
  const current = await j(await pub("GET", "weekly"));
  assert.equal(current.current.slug, created.feature.slug);
  assert.equal(current.current.category_label, "Business of the Week");
  assert.ok(current.current.article[0].body.includes("<img"), "text is returned verbatim; the page must escape it (stored as plain text, never HTML)");
  const raw = JSON.stringify(current);
  for (const secret of ["owner", "secret-hash", "Approved by email", "created_by", "profile_id"]) assert.equal(raw.includes(secret), false, `public weekly must not leak ${secret}`);
  assert.equal((await pub("GET", "weekly/" + created.feature.slug)).status, 200);
  assert.equal((await pub("GET", "weekly/not-a-feature")).status, 404);
  assert.equal((await pub("GET", "weekly/bad slug!")).status, 404);
  assert.equal((await pub("GET", "weekly/archive?limit=0")).status, 422);
  assert.equal((await pub("GET", "weekly/archive?before=junk")).status, 422);
  assert.equal((await j(await pub("GET", "weekly/archive"))).entries.length, 0, "the current winner is not duplicated in previous winners");
  // Engagement counters: aggregate only, current feature only, bots ignored, same-site origin required.
  assert.equal((await j(await pub("POST", `weekly/${created.feature.slug}/event`, { type: "view" }))).counted, true);
  assert.equal((await j(await pub("POST", `weekly/${created.feature.slug}/event`, { type: "website" }))).counted, true);
  assert.equal((await j(await pub("POST", `weekly/${created.feature.slug}/event`, { type: "download" }))).counted, true);
  assert.equal((await pub("POST", `weekly/${created.feature.slug}/event`, { type: "bogus" })).status, 422);
  assert.equal((await pub("POST", `weekly/${created.feature.slug}/event`, { event_id: "not-a-uuid", type: "view" })).status, 422);
  const replayId = "11111111-1111-4111-8111-111111111111";
  assert.equal((await j(await pub("POST", `weekly/${created.feature.slug}/event`, { event_id: replayId, type: "view" }))).counted, true);
  assert.equal((await j(await pub("POST", `weekly/${created.feature.slug}/event`, { event_id: replayId, type: "view" }))).counted, false, "replaying the same event ID must not increment analytics twice");

  const eventRequest = (headers: Record<string, string>) => handleSpotlightPublic(new Request(
    `https://worker.test/api/public/spotlight/weekly/${created.feature.slug}/event`,
    { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://www.boztik.com", ...headers }, body: JSON.stringify({ type: "view", event_id: "22222222-2222-4222-8222-222222222222" }) },
  ), `weekly/${created.feature.slug}/event`, env, {} as never);
  for (const header of [{ DNT: "1" }, { "Sec-GPC": "1" }, { Authorization: "Bearer admin-token" }]) {
    assert.equal((await j(await eventRequest(header))).counted, false, "privacy opt-outs and administrator previews are excluded");
  }

  db.raw.prepare("UPDATE spotlight_weekly SET website_url=?,download_links=? WHERE id=?").run(
    "javascript:alert(1)", JSON.stringify([{ type: "generic", url: "javascript:alert(1)" }]), id,
  );
  assert.equal((await j(await pub("POST", `weekly/${created.feature.slug}/event`, { type: "website" }))).counted, false, "an unsafe legacy website cannot receive click attribution");
  assert.equal((await j(await pub("POST", `weekly/${created.feature.slug}/event`, { type: "download" }))).counted, false, "unsafe legacy downloads cannot receive click attribution");
  db.raw.prepare("UPDATE spotlight_weekly SET website_url=NULL,download_links=NULL WHERE id=?").run(id);
  assert.equal((await j(await pub("POST", `weekly/${created.feature.slug}/event`, { type: "website" }))).counted, false, "a missing website cannot receive click attribution");
  assert.equal((await j(await pub("POST", `weekly/${created.feature.slug}/event`, { type: "download" }))).counted, false, "missing downloads cannot receive click attribution");
  const analytics = await j(await admin("GET", `weekly/${id}/analytics`));
  assert.equal(analytics.totals.views, 2);
  assert.equal(analytics.totals.download_clicks, 1);
  assert.equal(analytics.totals.website_clicks, 1);
  const evil = await handleSpotlightPublic(new Request(`https://worker.test/api/public/spotlight/weekly/${created.feature.slug}/event`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: JSON.stringify({ type: "view" }) }), `weekly/${created.feature.slug}/event`, env, {} as never);
  assert.equal(evil.status, 403);
  // Locked after publication.
  assert.equal((await admin("PATCH", `weekly/${id}`, { headline: "changed" })).status, 409);
});

await test("public weekly current, slug and archive reads select only public DTO fields", async () => {
  const weeklySql: string[] = [];
  const originalPrepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    if (sql.includes("FROM spotlight_weekly") && sql.trimStart().toUpperCase().startsWith("SELECT")) weeklySql.push(sql);
    return originalPrepare(sql);
  }) as typeof db.prepare;
  try {
    const current = await j(await pub("GET", "weekly"));
    assert.ok(current.current?.slug, "current weekly feature remains available");
    await pub("GET", "weekly/" + current.current.slug);
    await pub("GET", "weekly/archive");
  } finally {
    db.prepare = originalPrepare;
  }
  assert.equal(weeklySql.length, 4, "current route, archive route and slug route use the expected bounded reads");
  const expected = "selectid,slug,category,week_start,display_name,tagline,headline,intro,article,editorial_image_key,main_image_key,website_url,social_links,download_links,published_at,starts_at,ends_at,statusfromspotlight_weekly";
  for (const sql of weeklySql) {
    const normalized = sql.replaceAll(/\s/g, "").toLowerCase();
    assert.ok(normalized.startsWith(expected), "public weekly query uses only the weekly public DTO projection");
    for (const privateField of ["profile_id", "applicant_approved_at", "applicant_approval_note", "created_by", "updated_by"]) {
      assert.equal(normalized.includes(privateField), false, `public weekly query excludes ${privateField}`);
    }
  }
});

await test("weekly approval, scheduling and manual publishing recheck the source listing expiry", async () => {
  const winner = addProfile();
  const week = addWeeks(weekStartDate(t0), 1);
  const selected = await j(await admin("POST", "weekly", { week_start: week, profile_id: winner }));
  const id = selected.feature.id;
  await admin("PATCH", `weekly/${id}`, { headline: "An expiring applicant" });
  await admin("POST", `weekly/${id}/approval`, { note: "Applicant approved the final copy" });
  db.raw.prepare("UPDATE spotlight_profiles SET listing_expires_at=? WHERE id=?").run(t0 - 1, winner);
  assert.equal((await admin("POST", `weekly/${id}/schedule`)).status, 409);
  assert.equal((await admin("POST", `weekly/${id}/publish`)).status, 409);
  const publicWeekly = await j(await pub("GET", "weekly"));
  assert.notEqual(publicWeekly.current?.slug, selected.feature.slug, "an expired source cannot appear as the current weekly feature");
});

await test("public profile image reads are rate limited before database and R2 access", async () => {
  const limitedEnv = { ...env, RATE_LIMIT_PUBLIC_PER_MINUTE: "1" };
  const ip = "198.51.100.219";
  const request = () => handleSpotlightPublic(new Request(
    "https://worker.test/api/public/spotlight/image/" + hex(999999),
    { method: "GET", headers: { "CF-Connecting-IP": ip } },
  ), "image/" + hex(999999), limitedEnv, {} as never);
  assert.equal((await request()).status, 404);
  assert.equal((await request()).status, 404);
  assert.equal((await request()).status, 404);
  assert.equal((await request()).status, 429, "the fourth request exceeds the configured three-request image burst");
});

await test("public profile images are not cacheable and become unavailable immediately after listing expiry", async () => {
  const profileId = addProfile();
  const imageKey = `spotlight/${profileId}/${"d".repeat(16)}`;
  db.raw.prepare("UPDATE spotlight_profiles SET image_key=?,image_size=4,image_content_type='image/png' WHERE id=?").run(imageKey, profileId);
  bucket.objects.set(imageKey, 4);
  (bucket as any).get = async (key: string) => (bucket.objects.has(key) ? { body: new Blob(["png!"]).stream() } : null);

  const image = await pub("GET", "image/" + profileId);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("Cache-Control"), "no-store", "published profile images must not remain cached after expiry or removal");
  assert.equal(image.headers.get("X-Content-Type-Options"), "nosniff");

  db.raw.prepare("UPDATE spotlight_profiles SET listing_expires_at=? WHERE id=?").run(t0 - 1, profileId);
  const expired = await pub("GET", "image/" + profileId);
  assert.equal(expired.status, 404, "an expired listing image must no longer be served");
});

await test("weekly images are served only for published/archived entries and only the snapshotted keys", async () => {
  const winner = addProfile();
  const key = `spotlight/${winner}/${"a".repeat(16)}`;
  db.raw.prepare("UPDATE spotlight_profiles SET editorial_image_key=?,editorial_image_content_type='image/png' WHERE id=?").run(key, winner);
  bucket.objects.set(key, 4);
  (bucket as any).get = async (k: string) => (bucket.objects.has(k) ? { body: new Blob(["png!"]).stream() } : null);
  const week = addWeeks(weekStartDate(t0), 1);
  const created = await j(await admin("POST", "weekly", { week_start: week, profile_id: winner }));
  const slug = created.feature.slug;
  assert.equal((await pub("GET", `weekly/image/${slug}/editorial`)).status, 404, "draft image is private");
  const adminImg = await admin("GET", `weekly/candidates/${winner}/image`);
  assert.equal(adminImg.status, 200, "an administrator can preview the editorial photograph");
  assert.equal(adminImg.headers.get("Cache-Control"), "private, no-store");
  assert.equal((await admin("GET", `weekly/candidates/${winner}/image`, undefined, "")).status, 401);
  db.raw.prepare("UPDATE spotlight_weekly SET status='archived' WHERE slug=?").run(slug);
  const served = await pub("GET", `weekly/image/${slug}/editorial`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal((await pub("GET", `weekly/image/${slug}/../secret`)).status, 404);
  assert.equal((await pub("GET", `weekly/image/${slug}/other`)).status, 404);
});

await test("support-link validates amounts server-side, is USD only, one-off, and requires a same-site origin for POST", async () => {
  for (const [amount, url] of [[2, "https://paypal.me/angry5p1c3/2USD"], ["5", "https://paypal.me/angry5p1c3/5USD"], [10, "https://paypal.me/angry5p1c3/10USD"], ["12.5", "https://paypal.me/angry5p1c3/12.50USD"]] as const) {
    const body = await j(await pub("POST", "support-link", { amount }));
    assert.equal(body.url, url); assert.equal(body.currency, "USD"); assert.equal(body.recurring, false);
  }
  assert.equal((await j(await pub("GET", "support-link?amount=7"))).url, "https://paypal.me/angry5p1c3/7USD");
  for (const bad of ["0", "-1", "abc", "501", "1e2", "5.555", "javascript:alert(1)"]) assert.equal((await pub("POST", "support-link", { amount: bad })).status, 422, `rejects ${bad}`);
  assert.equal((await pub("GET", "support-link")).status, 422);
  const evil = await handleSpotlightPublic(new Request("https://worker.test/api/public/spotlight/support-link", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: JSON.stringify({ amount: 5 }) }), "support-link", env, {} as never);
  assert.equal(evil.status, 403);
});

await test("deleting a profile keeps images referenced by the weekly archive and preserves the archive entry", async () => {
  const winner = addProfile();
  const mainKey = `spotlight/${winner}/${"b".repeat(16)}`, galleryKey = `spotlight/${winner}/${"c".repeat(16)}`;
  db.raw.prepare("UPDATE spotlight_profiles SET image_key=?,image_size=4,image_content_type='image/png' WHERE id=?").run(mainKey, winner);
  db.raw.prepare("INSERT INTO spotlight_gallery_images(profile_id,position,image_key,image_size,image_content_type,created_at) VALUES(?,?,?,?,?,?)").run(winner, 1, galleryKey, 4, "image/png", t0);
  bucket.objects.set(mainKey, 4); bucket.objects.set(galleryKey, 4);
  const created = await j(await admin("POST", "weekly", { week_start: addWeeks(weekStartDate(t0), 2), profile_id: winner }));
  await admin("PATCH", `weekly/${created.feature.id}`, { headline: "A public weekly snapshot" });
  await admin("POST", `weekly/${created.feature.id}/approval`, { note: "Applicant approved the final copy" });
  await admin("POST", `weekly/${created.feature.id}/publish`);
  const del = await admin("DELETE", "profile/" + winner);
  assert.equal(del.status, 200);
  assert.equal(bucket.objects.has(mainKey), true, "archived main image survives");
  assert.equal(bucket.objects.has(galleryKey), false, "unreferenced gallery image is removed");
  const row = db.raw.prepare("SELECT id,profile_id,display_name FROM spotlight_weekly WHERE id=?").get(created.feature.id) as any;
  assert.equal(row.profile_id, null); assert.equal(row.display_name, "Studio " + Number(BigInt("0x" + winner)));
});

await test("deleting a profile removes images referenced only by a private weekly draft", async () => {
  const winner = addProfile();
  const mainKey = `spotlight/${winner}/${"f".repeat(16)}`;
  db.raw.prepare("UPDATE spotlight_profiles SET image_key=?,image_size=4,image_content_type='image/png' WHERE id=?").run(mainKey, winner);
  bucket.objects.set(mainKey, 4);
  const created = await j(await admin("POST", "weekly", { week_start: addWeeks(weekStartDate(t0), 3), profile_id: winner }));
  const deleted = await admin("DELETE", "profile/" + winner);
  assert.equal(deleted.status, 200);
  assert.equal(bucket.objects.has(mainKey), false, "a private draft must not keep its source image in R2");
  const row = db.raw.prepare("SELECT profile_id,status,main_image_key FROM spotlight_weekly WHERE id=?").get(created.feature.id) as any;
  assert.equal(row.profile_id, null, "deleting the source profile preserves the weekly draft row without its foreign key");
  assert.equal(row.status, "draft");
  assert.equal(row.main_image_key, mainKey, "the private snapshot remains an admin record, not a public image");
  assert.equal(await pub("GET", `weekly/image/${created.feature.slug}/main`).then(response => response.status), 404);
});

await test("public profile DTO sanitizes legacy website URLs before returning them", async () => {
  const base = {
    id: "a".repeat(20), slug: "safe-profile", display_name: "Safe Profile",
    tagline: "A useful tagline", description: "A profile description.", category: "creator",
    status: "published", featured_until: null, created_at: t0,
    social_links: "{}", download_links: null
  };
  for (const unsafe of [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "https://user:pass@example.com",
    "https://example.com:8443/path",
    "http://example.com"
  ]) {
    assert.equal(publicDto({ ...base, website_url: unsafe }).website_url, null, `public DTO rejects ${unsafe}`);
  }
  assert.equal(publicDto({ ...base, website_url: "https://example.com/work" }).website_url, "https://example.com/work");
  assert.equal(publicDto({ ...base, website_url: "example.com/work" }).website_url, "https://example.com/work");

  const id = addProfile({ website_url: "javascript:alert(1)" });
  const profileResponse = await pub("GET", "profile/studio-" + n);
  assert.equal(profileResponse.status, 200);
  assert.equal((await j(profileResponse)).profile.website_url, null, "profile API must omit unsafe legacy website destinations");
  const directoryResponse = await pub("GET", "");
  assert.equal(directoryResponse.status, 200);
  const listed = await j(directoryResponse);
  assert.equal(listed.profiles.find((profile: any) => profile.id === id)?.website_url, null, "directory API must use the same safe public DTO");
});

console.log(`\nspotlight-v2-routes: ${passed} tests passed`);
