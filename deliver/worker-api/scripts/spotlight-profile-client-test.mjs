import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../../spotlight/profile.js", import.meta.url), "utf8");
const page = readFileSync(new URL("../../../spotlight/profile.html", import.meta.url), "utf8");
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
  ["preserves existing profile content and gallery rendering", /renderGallery\(images, profile\.display_name\)[\s\S]*sp-profile-about[\s\S]*bindGallery\(images, profile\.display_name\)/]
];

assert.ok(page.includes("profile.js?v=21"), "profile script cache key is refreshed");
console.log("  ok  refreshes the profile script cache key");
assert.ok(source.includes("  } finally {\\n    clearTimeout(timeout);\\n  }\\n}\\n\\nload();"), "profile loader closes after its finally block");
console.log("  ok  closes the loader after its finally block");

for (const [name, pattern] of checks) {
  assert.match(source, pattern, name);
  console.log("  ok  " + name);
}
console.log("\nspotlight-profile-client: " + checks.length + " checks passed");
