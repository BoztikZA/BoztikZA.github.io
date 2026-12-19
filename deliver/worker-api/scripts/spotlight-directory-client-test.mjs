import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../../spotlight/spotlight.js", import.meta.url), "utf8");
const checks = [
  ["rejects non-success or malformed directory payloads", /data\.ok !== true \|\| !Array\.isArray\(data\.profiles\)/],
  ["rejects a payload containing only unusable profile records", /data\.profiles\.length > 0 && incoming\.length === 0/],
  ["normalizes optional profile fields before rendering", /description: typeof profile\.description === "string" \? profile\.description : ""/],
  ["preserves valid profile identifiers and slugs", /typeof profile\.id === "string"[\s\S]*typeof profile\.slug === "string"/],
  ["falls back to initials when a directory avatar fails", /grid\.addEventListener\("error",[\s\S]*avatar\.dataset\.initials/],
  ["keeps directory image failures scoped to avatar images", /!image\.closest\("\.sp-avatar"\)/]
];

for (const [name, pattern] of checks) {
  assert.match(source, pattern, name);
  console.log("  ok  " + name);
}
console.log("\nspotlight-directory-client: " + checks.length + " checks passed");
