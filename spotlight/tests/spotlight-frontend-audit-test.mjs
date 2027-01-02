// Targeted regression tests for PR #671 Spotlight frontend audit.
// Run: node spotlight/tests/spotlight-frontend-audit-test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

import * as api from "../services/spotlight-api.js";
import { buildCampaignDraftFromProfile, canShowCampaignNow } from "../campaigns/campaign-popup.js";
import { filterPremiumShowcaseProfiles } from "../spotlight-showcase.js";

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log("  ok ", name);
  passed++;
}

await test("homepage mounts both Spotlight sections without duplicate #sp-weekly-strip", () => {
  const html = read("index.html");
  assert.match(html, /id="sp-home-featured-creators"/);
  assert.match(html, /id="sp-home-weekly-editorial"/);
  assert.doesNotMatch(html, /id="sp-weekly-strip"/);
  assert.doesNotMatch(html, /src="spotlight\/weekly-strip\.js/);
  assert.match(html, /src="spotlight\/spotlight-showcase\.js/);
});

await test("no internal PR numbers leak into customer-facing HTML or JS", () => {
  for (const file of [
    "spotlight/index.html",
    "spotlight/profile.html",
    "spotlight/weekly/index.html",
    "spotlight/status/index.html",
    "spotlight/status/membership-panel.js",
    "spotlight/spotlight-showcase.js",
    "spotlight/campaigns/campaign-popup.js",
  ]) {
    assert.doesNotMatch(read(file), /PR #\d+/i, `${file} should not mention internal PR numbers`);
  }
});

await test("membership catalogue matches PR #620 pricing, currency, term and non-renewal", () => {
  assert.equal(api.SPOTLIGHT_MEMBERSHIP_CATALOGUE.free.priceCents, 0);
  assert.equal(api.SPOTLIGHT_MEMBERSHIP_CATALOGUE.featured.priceCents, 200);
  assert.equal(api.SPOTLIGHT_MEMBERSHIP_CATALOGUE.featured.currency, "USD");
  assert.equal(api.SPOTLIGHT_MEMBERSHIP_CATALOGUE.featured.termDays, 30);
  assert.equal(api.SPOTLIGHT_MEMBERSHIP_CATALOGUE.featured.recurring, false);
  assert.equal(api.SPOTLIGHT_MEMBERSHIP_CATALOGUE.premium.priceCents, 500);
  assert.equal(api.SPOTLIGHT_MEMBERSHIP_CATALOGUE.premium.currency, "USD");
  assert.equal(api.SPOTLIGHT_MEMBERSHIP_CATALOGUE.premium.termDays, 30);
  assert.equal(api.SPOTLIGHT_MEMBERSHIP_CATALOGUE.premium.recurring, false);
});

await test("safeSpotlightImageUrl allows only Spotlight image routes", () => {
  assert.equal(
    api.safeSpotlightImageUrl("https://deliver-api.boztik.com/api/public/spotlight/image/abc123"),
    "https://deliver-api.boztik.com/api/public/spotlight/image/abc123"
  );
  assert.equal(
    api.safeSpotlightImageUrl("https://deliver-api.boztik.com/api/public/spotlight/weekly/image/my-slug/editorial"),
    "https://deliver-api.boztik.com/api/public/spotlight/weekly/image/my-slug/editorial"
  );
  assert.equal(api.safeSpotlightImageUrl("https://deliver-api.boztik.com/api/public/spotlight/profile/foo"), "");
  assert.equal(api.safeSpotlightImageUrl("https://evil.example/api/public/spotlight/image/x"), "");
  assert.equal(api.safeSpotlightImageUrl("javascript:alert(1)"), "");
});

await test("safeSpotlightRelativeUrl rejects path traversal and external origins", () => {
  assert.equal(api.safeSpotlightRelativeUrl("/spotlight/profile.html?slug=test-creator"), "/spotlight/profile.html?slug=test-creator");
  assert.equal(api.safeSpotlightRelativeUrl("https://evil.example/spotlight/"), "");
  assert.equal(api.safeSpotlightRelativeUrl("/spotlight/../admin"), "");
  assert.equal(api.safeSpotlightRelativeUrl("//evil.example/spotlight/"), "");
});

await test("expiry and eligibility helpers fail closed for expired/suspended/unpublished profiles", () => {
  const now = 1_800_000_000;
  assert.equal(api.isFeaturedActive({ featured: true, status: "published", featured_until: now + 60 }, now), true);
  assert.equal(api.isFeaturedActive({ featured: true, status: "published", featured_until: now - 1 }, now), false);
  assert.equal(api.isFeaturedActive({ featured: true, status: "pending", featured_until: now + 60 }, now), false);
  assert.equal(api.isFeaturedActive({ featured: true, status: "published", suspended: true, featured_until: now + 60 }, now), false);
  assert.equal(api.isPremiumEligible({ effective_tier: "premium", status: "published", membership_expires_at: now + 60 }, now), true);
  assert.equal(api.isPremiumEligible({ effective_tier: "premium", status: "published", membership_expires_at: now - 1 }, now), false);
  assert.equal(api.isPremiumEligible({ featured: true, status: "published", featured_until: now + 60 }, now), false);
});

await test("buildCampaignDraftFromProfile fails closed unless published Premium and uses gallery fallback", () => {
  const now = 1_800_000_000;
  assert.equal(buildCampaignDraftFromProfile({ effective_tier: "featured", display_name: "Test", slug: "test-biz", status: "published" }, now), null);
  assert.equal(buildCampaignDraftFromProfile({ effective_tier: "premium", display_name: "Test", slug: "test-biz", status: "pending" }, now), null);
  assert.equal(buildCampaignDraftFromProfile({ effective_tier: "premium", display_name: "Test", slug: "test-biz", status: "published", suspended: true }, now), null);

  const draft = buildCampaignDraftFromProfile({
    id: "prof-1",
    slug: "studio-north",
    display_name: "Studio North",
    category: "design",
    tagline: "Brand systems for independent teams.",
    effective_tier: "premium",
    status: "published",
    membership_expires_at: now + 3600,
    images: [{ position: 1, url: "https://deliver-api.boztik.com/api/public/spotlight/image/prof-1/1" }],
  }, now);
  assert.ok(draft);
  assert.equal(draft.status, "pending_admin_review");
  assert.equal(draft.imageUrl, "https://deliver-api.boztik.com/api/public/spotlight/image/prof-1/1");
  assert.equal(draft.headline, "Discover Studio North");
});

await test("campaign route blocking prevents interrupting learning, forms, status and payments", () => {
  for (const blocked of ["/learning/", "/spotlight/submit/", "/spotlight/status/", "/deliver-v3/", "/contact.html", "/support.html"]) {
    assert.equal(canShowCampaignNow("camp-1", blocked, 1_800_000_000_000), false, `${blocked} must be blocked`);
  }
});

await test("SEO indexability rules match current architecture", () => {
  const index = read("spotlight/index.html");
  assert.match(index, /<meta name="robots" content="index,follow">/);
  assert.match(index, /<link rel="canonical" href="https:\/\/www\.boztik\.com\/spotlight\/">/);
  assert.match(index, /CollectionPage/);
  assert.match(index, /BreadcrumbList/);
  assert.match(read("spotlight/profile.html"), /<meta name="robots" content="noindex,follow">/);
  assert.match(read("spotlight/status/index.html"), /noindex,nofollow/);
  assert.match(read("spotlight/status/index.html"), /no-referrer/);
  assert.match(read("sitemap.xml"), /<loc>https:\/\/www\.boztik\.com\/spotlight\/<\/loc>/);
  assert.doesNotMatch(read("sitemap.xml"), /spotlight\/status/);
});

await test("checkout rejects invalid profileId/token without network call", async () => {
  const res = await api.startMembershipCheckout({ profileId: "../bad", token: "short", productCode: "SPOTLIGHT_PREMIUM" });
  assert.equal(res.ok, false);
  assert.equal(res.available, false);
});

await test("missing backend stubs return available: false without fake data", async () => {
  const camp = await api.fetchActivePromotionalCampaign();
  assert.equal(camp.available, false);
  assert.equal(camp.campaign, null);
  const queue = await api.fetchOwnerWeeklyQueueStatus();
  assert.equal(queue.available, false);
  assert.equal(queue.application, null);
  const purchases = await api.fetchOwnerPurchaseHistory();
  assert.equal(purchases.available, false);
  assert.deepEqual(purchases.purchases, []);
});

await test("homepage Premium carousel excludes Featured, Free, expired, suspended and unpublished profiles at runtime", () => {
  const now = 1_800_000_000;
  const fixture = [
    { id: "p-active", slug: "active-premium", effective_tier: "premium", status: "published", suspended: false, membership_expires_at: now + 3600 },
    { id: "p-featured", slug: "active-featured", effective_tier: "featured", featured: true, status: "published", featured_until: now + 3600 },
    { id: "p-free", slug: "free-member", effective_tier: "free", featured: false, status: "published" },
    { id: "p-expired", slug: "expired-premium", effective_tier: "premium", status: "published", membership_expires_at: now - 1 },
    { id: "p-suspended", slug: "suspended-premium", effective_tier: "premium", status: "published", suspended: true, membership_expires_at: now + 3600 },
    { id: "p-unpub", slug: "pending-premium", effective_tier: "premium", status: "pending", membership_expires_at: now + 3600 },
    { id: "p-no-expiry", slug: "missing-expiry-premium", effective_tier: "premium", status: "published" },
  ];
  const result = filterPremiumShowcaseProfiles(fixture, now);
  assert.deepEqual(result.map((p) => p.id), ["p-active"]);
  assert.deepEqual(filterPremiumShowcaseProfiles([], now), []);
  assert.deepEqual(filterPremiumShowcaseProfiles(null, now), []);
  assert.deepEqual(filterPremiumShowcaseProfiles(undefined, now), []);
  const featuredOnly = fixture.filter((p) => p.id === "p-featured");
  assert.deepEqual(filterPremiumShowcaseProfiles(featuredOnly, now), []);
});

await test("fetchMembershipPurchaseStatus rejects missing or invalid purchaseId/token without network call", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error("network must not be called for invalid inputs");
  };
  try {
    const validToken = "a".repeat(43);
    for (const [id, tok] of [
      ["../bad", validToken],
      ["", validToken],
      ["valid-purchase-id", "short"],
      ["valid-purchase-id", ""],
      ["valid-purchase-id", undefined],
    ]) {
      const res = await api.fetchMembershipPurchaseStatus(id, tok);
      assert.equal(res.ok, false);
      assert.equal(res.available, false);
      assert.equal(res.status, 400);
    }
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await test("fetchMembershipPurchaseStatus uses POST with JSON token body and no query-string token", async () => {
  const originalFetch = globalThis.fetch;
  const captured = [];
  globalThis.fetch = async (url, init) => {
    captured.push({ url: String(url), init });
    return new Response(JSON.stringify({ ok: true, purchase: { id: "purchase-123", status: "completed" } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    const token = "A".repeat(43);
    const res = await api.fetchMembershipPurchaseStatus("purchase-123", token);
    assert.equal(res.ok, true);
    assert.equal(res.available, true);
    assert.equal(captured.length, 1);
    const [{ url, init }] = captured;
    assert.equal(url, "https://deliver-api.boztik.com/api/public/spotlight/paypal/status/purchase-123");
    assert.ok(!url.includes("?token="), "owner token must not appear in query string");
    assert.ok(!url.includes(token), "owner token must not appear in URL");
    assert.equal(init.method, "POST");
    assert.equal(init.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(init.body), { token });
    assert.equal(init.credentials, "omit");
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    assert.equal(init.referrerPolicy, "no-referrer");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

console.log(`\nspotlight-frontend-audit: ${passed} tests passed`);
