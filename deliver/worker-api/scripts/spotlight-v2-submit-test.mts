// Spotlight 2.0 application tests through the real public submit handler (multipart), real SQL schema.
import assert from "node:assert/strict";
import { TestD1, Bucket } from "./support/test-d1.mts";
import { handleSpotlightPublic } from "../src/routes/spotlight.ts";

const db = new TestD1();
const bucket = new Bucket();
const env: any = { DB: db, BUCKET: bucket, AUTH_TOKEN_SALT: "salt", RATE_LIMIT_PUBLIC_PER_MINUTE: "100000", ALLOWED_ORIGINS: "https://www.boztik.com", STORAGE_LIMIT_BYTES: String(3 * 1024 ** 3) };
db.raw.prepare("UPDATE storage_state SET limit_bytes=? WHERE id=1").run(3 * 1024 ** 3);

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), c => c.charCodeAt(0));
const png = (name = "a.png") => new File([PNG], name, { type: "image/png" });
let n = 0;
const story = (over: Record<string, string> = {}) => ({
  story_about: "I build small tools for makers.", story_inspiration: "A frustrating weekend project.", story_challenge: "Finding enough time.",
  story_proud: "Shipping the first release.", story_different: "It is small and honest.", story_ambitions: "Reach a thousand users.",
  story_advice: "Start before you feel ready.", story_extra: "", ...over,
});

let ip = 0;
async function submit(fields: Record<string, string | File | string[] | File[] | null>, opts: { origin?: string } = {}) {
  n += 1; ip += 1;
  const form = new FormData();
  const base: Record<string, any> = {
    display_name: "Studio " + n, tagline: "Small tools for makers " + n, description: "A description long enough to be a real listing for testing purposes " + n + ".",
    category: "creator", contact_email: `applicant${n}@example.test`, website_url: "https://example.test/" + n, consent: "on", main_image: png("main.png"),
  };
  for (const [k, v] of Object.entries({ ...base, ...fields })) {
    if (v === null || v === undefined) continue;
    if (Array.isArray(v)) for (const item of v) form.append(k, item as never); else form.append(k, v as never);
  }
  const req = new Request("https://worker.test/api/public/spotlight/submit", { method: "POST", body: form, headers: { Origin: opts.origin ?? "https://www.boztik.com", "CF-Connecting-IP": `203.0.113.${ip % 250}` } });
  const res = await handleSpotlightPublic(req, "submit", env, {} as never);
  return { res, body: (await res.json()) as any, name: "Studio " + n };
}
const row = (name: string) => db.raw.prepare("SELECT * FROM spotlight_profiles WHERE display_name=?").get(name) as any;
const count = () => (db.raw.prepare("SELECT COUNT(*) c FROM spotlight_profiles").get() as any).c;
const objects = () => bucket.objects.size;

let passed = 0;
const test = async (name: string, fn: () => Promise<void>) => { try { await fn(); passed += 1; console.log("  ok  " + name); } catch (e) { console.error("  FAIL " + name); throw e; } };

await test("a regular application needs none of the editorial fields and stores none of them", async () => {
  const { res, body, name } = await submit({ editorial_category: "creator", ...story(), editorial_image: png("sneaky.png") }); // editorial data WITHOUT opt-in
  assert.equal(res.status, 201); assert.ok(body.owner_token);
  const r = row(name);
  assert.equal(r.editorial_opt_in, 0); assert.equal(r.editorial_status, "none");
  assert.equal(r.editorial_story, null); assert.equal(r.editorial_category, null); assert.equal(r.editorial_image_key, null);
  assert.equal(r.editorial_consent_at, null);
  assert.equal(r.status, "pending"); assert.equal(r.application_status, "new");
  assert.equal(objects(), 1, "only the main image was stored; the un-opted editorial photo was ignored");
});

await test("each of the four categories is accepted when the applicant opts in, with story, consent and a separate photo", async () => {
  for (const category of ["business", "creator", "indie", "startup"]) {
    const before = objects();
    const { res, body, name } = await submit({ editorial_opt_in: "on", editorial_category: category, editorial_consent: "on", ...story(), editorial_image: png("me.png") });
    assert.equal(res.status, 201, `${category}: ${JSON.stringify(body)}`);
    const r = row(name);
    assert.equal(r.editorial_opt_in, 1); assert.equal(r.editorial_category, category); assert.equal(r.editorial_status, "candidate");
    assert.ok(r.editorial_consent_at);
    assert.equal(JSON.parse(r.editorial_story).about, "I build small tools for makers.");
    assert.notEqual(r.editorial_image_key, r.image_key, "the editorial photograph is separate from the logo/promotional image");
    assert.match(r.editorial_image_key, /^spotlight\/[a-f0-9]{20}\/[a-f0-9]{16}$/);
    assert.equal(r.editorial_image_content_type, "image/png"); assert.ok(r.editorial_image_size > 0);
    assert.equal(objects(), before + 2, "main + editorial photo stored");
    assert.equal(r.description.includes("I build small tools"), false, "the story is stored apart from the public listing description");
  }
});

await test("the editorial photograph is optional even when opted in", async () => {
  const { res, name } = await submit({ editorial_opt_in: "on", editorial_category: "indie", editorial_consent: "on", ...story() });
  assert.equal(res.status, 201); assert.equal(row(name).editorial_image_key, null);
});

await test("opt-in validation: category, every answer and explicit consent are required — and a rejected application saves nothing", async () => {
  const before = { c: count(), o: objects() };
  const cases: Array<[string, Record<string, any>, string]> = [
    ["no category", { editorial_opt_in: "on", editorial_consent: "on", ...story() }, "editorial_category_required"],
    ["bad category", { editorial_opt_in: "on", editorial_category: "wizard", editorial_consent: "on", ...story() }, "editorial_category_required"],
    ["missing consent", { editorial_opt_in: "on", editorial_category: "creator", ...story() }, "editorial_consent_required"],
    ["short answer", { editorial_opt_in: "on", editorial_category: "creator", editorial_consent: "on", ...story({ story_challenge: "short" }) }, "editorial_answer_required"],
    ["blank answer", { editorial_opt_in: "on", editorial_category: "creator", editorial_consent: "on", ...story({ story_advice: "   " }) }, "editorial_answer_required"],
  ];
  for (const [label, fields, code] of cases) {
    const { res, body } = await submit(fields);
    assert.equal(res.status, 422, label); assert.equal(body.code, code, label);
  }
  assert.deepEqual({ c: count(), o: objects() }, before, "nothing was saved and no R2 object was written");
});

await test("editorial photograph validation: type, size and content are enforced; failures roll the whole application back", async () => {
  const before = { c: count(), o: objects() };
  const opted = { editorial_opt_in: "on", editorial_category: "creator", editorial_consent: "on", ...story() };
  assert.equal((await submit({ ...opted, editorial_image: new File(["<svg/>"], "x.svg", { type: "image/svg+xml" }) })).res.status, 415);
  assert.equal((await submit({ ...opted, editorial_image: new File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.png", { type: "image/png" }) })).res.status, 413);
  const fake = await submit({ ...opted, editorial_image: new File([new Uint8Array(64).fill(7)], "fake.png", { type: "image/png" }) });
  assert.equal(fake.res.status, 422, "bytes that are not a PNG are rejected even if labelled image/png");
  assert.deepEqual({ c: count(), o: objects() }, before, "a failed editorial photo leaves no profile and no orphaned R2 objects");
  const ledger = db.raw.prepare("SELECT total_bytes,reserved_bytes FROM storage_state WHERE id=1").get() as any;
  const actual = [...bucket.objects.values()].reduce((a, b) => a + b, 0);
  assert.equal(ledger.total_bytes, actual, "the storage ledger matches what is actually in R2");
  assert.equal(ledger.reserved_bytes, 0, "no reservation is left dangling");
});

await test("app-store and download buttons: Google Play, Apple App Store and generic links are stored; unsafe schemes are rejected", async () => {
  const links = [
    { type: "google_play", url: "https://play.google.com/store/apps/details?id=com.example.app" },
    { type: "apple_app_store", url: "https://apps.apple.com/us/app/example/id123456789" },
    { type: "generic", url: "https://example.test/installer.exe", label: "Get the installer" },
  ];
  const ok = await submit({ download_links: JSON.stringify(links) });
  assert.equal(ok.res.status, 201, JSON.stringify(ok.body));
  const stored = JSON.parse(row(ok.name).download_links);
  assert.equal(stored.length, 3);
  const before = count();
  for (const bad of ["javascript:alert(1)", "data:text/html,<script>1</script>", "http://example.test/insecure", "ftp://example.test/x", "//evil.test/x"]) {
    const res = await submit({ download_links: JSON.stringify([{ type: "generic", url: bad }]) });
    assert.equal(res.res.status, 422, `rejects ${bad}`);
  }
  assert.equal((await submit({ download_links: JSON.stringify([{ type: "google_play", url: "https://evil.test/store/apps/details?id=x" }]) })).res.status, 422, "a Google Play button must point at Google Play");
  assert.equal((await submit({ download_links: JSON.stringify([{ type: "apple_app_store", url: "https://example.test/app" }]) })).res.status, 422, "an App Store button must point at Apple");
  assert.equal((await submit({ download_links: "{not json" })).res.status, 422);
  assert.equal(count(), before);
});

await test("duplicate submissions inside the window create one record; the honeypot stores nothing; cross-site origins are refused", async () => {
  const first = await submit({ display_name: "Duplicate Co", contact_email: "dup@example.test" });
  assert.equal(first.res.status, 201);
  n -= 1;
  const again = await submit({ display_name: "Duplicate Co", contact_email: "dup@example.test" });
  assert.equal(again.body.duplicate, true);
  assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_profiles WHERE display_name='Duplicate Co'").get() as any).c, 1);
  const before = count();
  const bot = await submit({ company_website: "http://spam.test" });
  assert.equal(bot.res.status, 200); assert.equal(count(), before);
  assert.equal((await submit({}, { origin: "https://evil.example" })).res.status, 403);
});

await test("the private editorial data never reaches a public profile response", async () => {
  const { name } = await submit({ editorial_opt_in: "on", editorial_category: "startup", editorial_consent: "on", ...story({ story_about: "UNIQUE-PRIVATE-STORY-TEXT here" }), editorial_image: png() });
  const r = row(name);
  db.raw.prepare("UPDATE spotlight_profiles SET status='published',application_status='published',listing_expires_at=?,published_at=? WHERE id=?").run(Math.floor(Date.now() / 1000) + 86400, Math.floor(Date.now() / 1000), r.id);
  const profile = await handleSpotlightPublic(new Request("https://worker.test/api/public/spotlight/profile/" + r.slug), "profile/" + r.slug, env, {} as never);
  const list = await handleSpotlightPublic(new Request("https://worker.test/api/public/spotlight?limit=50"), "", env, {} as never);
  for (const res of [profile, list]) {
    const text = await res.text();
    for (const secret of ["UNIQUE-PRIVATE-STORY-TEXT", "editorial_story", r.editorial_image_key, "applicant", r.owner_token_hash]) assert.equal(text.includes(secret), false, `public response leaked ${secret}`);
  }
});

console.log(`\nspotlight-v2-submit: ${passed} tests passed`);
