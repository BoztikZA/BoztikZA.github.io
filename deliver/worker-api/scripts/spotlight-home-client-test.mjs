import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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
];

for (const [name, pattern] of checks) {
  assert.match(source, pattern, name);
  console.log("  ok  " + name);
}

console.log("\\nspotlight-home-client: " + checks.length + " checks passed");
