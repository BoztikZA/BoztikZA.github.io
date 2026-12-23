import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanSpotlightText, conciseSpotlightDescription, conciseSpotlightBlurb, heroCardMarkup } from "../../../spotlight/home-cards.js";

const source = readFileSync(new URL("../../../spotlight/spotlight-home.js", import.meta.url), "utf8");
const checks = [
  ["bounds homepage Spotlight requests with a ten-second abort timeout", /new AbortController\(\)[\s\S]*setTimeout\(\(\) => controller\.abort\(\), 10000\)/],
  ["passes the abort signal to fetch", /fetch\(API \+ "\?limit=" \+ DISCOVER_LIMIT,[\s\S]*signal: controller\.signal/],
  ["requires the public API success envelope and a profiles array", /data\.ok !== true \|\| !Array\.isArray\(data\.profiles\)/],
  ["rejects profile records without an id, display name or slug", /typeof profile\.id === "string"[\s\S]*typeof profile\.display_name === "string"[\s\S]*typeof profile\.slug === "string"/],
  ["does not silently treat an unusable non-empty response as an empty directory", /data\.profiles\.length > 0 && valid\.length === 0[\s\S]*no usable profile records/],
  ["clears the request timeout and resets the busy state", /finally \{[\s\S]*clearTimeout\(timeout\)[\s\S]*setAttribute\("aria-busy", "false"\)/],
  ["provides a visitor retry action after a temporary failure", /data-spotlight-retry[\s\S]*host\.addEventListener\("click"[\s\S]*loadProfiles\(\)/],
  ["keeps server-controlled featured rotation instead of client-side rotation", /The server owns the 24-hour rotation schedule[\s\S]*renderProfiles\(featured/],
  ["caps the homepage preview strip to a smaller curated selection", /const HOMEPAGE_PREVIEW_LIMIT = 6[\s\S]*selectHomepagePreview/],
];

for (const [name, pattern] of checks) {
  assert.match(source, pattern, name);
  console.log("  ok  " + name);
}

// Homepage card quality checks
{
  const noisy = cleanSpotlightText("Prepaid mobile service. Official WYNCELL channels: Instagram: https://instagram.com/x");
  assert.equal(noisy, "Prepaid mobile service.");
  const fallback = conciseSpotlightDescription({ category: "design", description: "", tagline: "" });
  assert.equal(fallback, "Reviewed design profile on Boztik Spotlight.");
  assert.equal(conciseSpotlightBlurb({ tagline: "", description: "Independent photo restoration studio." }), "Independent photo restoration studio.");

  const hero = heroCardMarkup({
    id: "test-1",
    slug: "test-studio-1",
    display_name: "Test Studio",
    category: "design",
    tagline: "Visual identity & print design",
    description: "Independent design studio creating brand systems. This profile was written by an AI assistant.",
    website_url: "https://example.com",
    social_links: { instagram: "https://instagram.com/example" },
    images: [],
    featured: true,
  });
  assert.ok(!hero.includes("hm-spotlight-socials"), "homepage hero card should keep full social links on the profile page");
  assert.ok(!hero.includes("written by an AI assistant"), "homepage hero card should strip submission boilerplate");
  assert.ok(hero.includes("View profile &amp; links"), "homepage hero card should provide one primary destination link");
  console.log("  ok  homepage Spotlight cards clean copy, omit social bars and keep one primary destination");
}

console.log("\\nspotlight-home-client: " + (checks.length + 1) + " checks passed");
