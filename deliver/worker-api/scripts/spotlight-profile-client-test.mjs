import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { safeSocialUrl, socialLinksMarkup } from "../../../spotlight/social-links.js";
import { safeDownloadUrl, downloadButtonsMarkup } from "../../../spotlight/downloads.js";
import { describeVideo, mediaLinkCardMarkup } from "../../../spotlight/media.js";
import { safeWebsite } from "../../../spotlight/showcase.js";

const source = readFileSync(new URL("../../../spotlight/profile.js", import.meta.url), "utf8");
const page = readFileSync(new URL("../../../spotlight/profile.html", import.meta.url), "utf8");
const styles = readFileSync(new URL("../../../spotlight/profile.css", import.meta.url), "utf8");
const checks = [
  ["rejects missing or malformed profile slugs before making a request", /if \(!slug \|\| !\/\^\[a-z0-9-\]\{3,120\}\$\/\.test\(slug\)\)/],
  ["bounds profile requests with an abort timeout", /new AbortController\(\)[\s\S]*setTimeout\(\(\) => controller\.abort\(\), PROFILE_REQUEST_TIMEOUT_MS\)/],
  ["requests JSON without sending browser credentials", /headers: \{ Accept: "application\/json" \}[\s\S]*credentials: "omit"/],
  ["handles an unpublished or missing profile separately", /response\.status === 404[\s\S]*no longer published/],
  ["checks the successful API envelope and profile identity", /data\.ok !== true[\s\S]*profile\.slug !== slug[\s\S]*profile\.display_name/],
  ["handles invalid JSON as a recoverable service error", /response\.json\(\)[\s\S]*unreadable profile response/],
  ["offers a retry action after transient failures", /data-profile-retry[\s\S]*addEventListener\("click", load/],
  ["explains timeout recovery to visitors", /error\?\.name === "AbortError"[\s\S]*request took too long/],
  ["always clears the request timeout", /finally \{\s*clearTimeout\(timeout\)/],
  ["preserves existing profile content and gallery rendering", /renderGallery\(images, profile\.display_name\)[\s\S]*sp-profile-about[\s\S]*bindGallery\(images, profile\.display_name\)/],
  ["accepts only canonical public Spotlight image URLs", /url\.username \|\| url\.password \|\| url\.port \|\| url\.search \|\| url\.hash[\s\S]*a-f0-9.*20/],
  ["keeps the gallery stage recoverable after an image fails", /bindStageImage[\s\S]*image\.hidden = true[\s\S]*stageContainer\.append\(fallback\)/],
  ["replaces the stage image on thumbnail selection so another image can load", /stage\.replaceWith\(nextImage\)[\s\S]*stage = nextImage[\s\S]*nextImage\.src = selected\.url/],
  ["hides failed thumbnails instead of leaving blank controls", /sp-gallery-thumb img[\s\S]*button\.hidden = true[\s\S]*button\.disabled = true/],
  ["provides a fallback for unavailable Spotify and YouTube artwork", /bindMediaArtworkFallbacks[\s\S]*sp-media-thumb img[\s\S]*thumb\.dataset\.platform === "spotify" \? "♫" : "▶"[\s\S]*sp-media-thumb-placeholder/],
];

assert.ok(page.includes("profile.js?v=22"), "profile script cache key is refreshed");
console.log("  ok  refreshes the profile script cache key");
assert.ok(source.includes("  } finally {\n    clearTimeout(timeout);\n  }\n}\n\nload();"), "profile loader closes after its finally block");
console.log("  ok  closes the loader after its finally block");

for (const [name, pattern] of checks) {
  assert.match(source, pattern, name);
  console.log("  ok  " + name);
}
assert.match(styles, /\.sp-gallery-fallback[\s\S]*text-align:center/, "gallery fallback has visible, readable styling");
console.log("  ok  styles the accessible gallery fallback message");

assert.equal(safeWebsite("https://creator.example/work"), "https://creator.example/work");
assert.equal(safeWebsite("javascript:alert(1)"), "");
assert.equal(safeSocialUrl("instagram", "https://instagram.com/creator"), "https://instagram.com/creator");
assert.equal(safeSocialUrl("instagram", "https://instagram.com.evil.example/creator"), null);
assert.equal(safeDownloadUrl("generic", "https://creator.example/download"), "https://creator.example/download");
assert.equal(safeDownloadUrl("generic", "javascript:alert(1)"), "");
const socialMarkup = socialLinksMarkup({ instagram: "https://instagram.com/creator" }, "Creator");
const downloadMarkup = downloadButtonsMarkup([{ type: "generic", url: "https://creator.example/download" }]);
const videoMarkup = mediaLinkCardMarkup(describeVideo({ platform: "youtube", kind: "video", id: "dQw4w9WgXcQ" }));
for (const markup of [socialMarkup, downloadMarkup, videoMarkup]) {
  assert.ok(markup.includes('target="_blank"') && markup.includes('rel="noopener noreferrer"'));
}
assert.ok(videoMarkup.includes('href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"'));
console.log("  ok  website, social, download and media destinations remain validated safe outbound links");

console.log("\nspotlight-profile-client: " + checks.length + " checks passed");
