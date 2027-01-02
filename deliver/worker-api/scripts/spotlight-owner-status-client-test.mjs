import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../../spotlight/status/status.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../../../spotlight/status/index.html", import.meta.url), "utf8");
const apiSource = readFileSync(new URL("../../../spotlight/services/spotlight-api.js", import.meta.url), "utf8");
const checks = [
  ["membership purchase status uses POST with token in the JSON body", /export async function fetchMembershipPurchaseStatus\(purchaseId,\s*token\)/.test(apiSource) && /method:\s*"POST"/.test(apiSource) && /body:\s*JSON\.stringify\(\{\s*token\s*\}\)/.test(apiSource)],
  ["membership purchase status never puts owner tokens in the URL", /fetchMembershipPurchaseStatus[\s\S]*?paypal\/status\/\$\{encodeURIComponent\(purchaseId\)\}/.test(apiSource) && !/\?token=/.test(apiSource)],
  ["owner token is constrained to the expected capability format", /TOKEN_PATTERN\s*=\s*\/\^\[A-Za-z0-9_-\]\{43\}\$\//.test(source)],
  ["status and analytics requests have an abort timeout", /new AbortController\(\)/.test(source) && /setTimeout\(\(\) => controller\.abort\(\), timeoutMs\)/.test(source)],
  ["owner requests omit credentials, cache and referrer data", /credentials:\s*"omit"/.test(source) && /cache:\s*"no-store"/.test(source) && /referrerPolicy:\s*"no-referrer"/.test(source)],
  ["API success envelope and application DTO are validated", /response\.ok && data\.ok === true/.test(source) && /function validApplication\(app\)/.test(source)],
  ["retry is available after transient status failures", /function showLoadError/.test(source) && /retry\.addEventListener\("click", load\)/.test(source)],
  ["repeated status loads are guarded", /if \(loadInProgress\) return/.test(source)],
  ["reply submission is guarded and bounded", /if \(replyInProgress \|\| !ownerToken\) return/.test(source) && /}, 30000\)/.test(source)],
  ["reply form is only reset after a validated successful response", /if \(!sent\.ok \|\| !validApplication\(sent\.data\.application\)\)/.test(source) && /form\.reset\(\)/.test(source)],
  ["public profile link is restricted to the official profile URL", /parsed\.hostname === "www\.boztik\.com"/.test(source) && /parsed\.pathname === "\/spotlight\/profile\.html"/.test(source)],
  ["analytics response data is shape-checked before rendering", /Array\.isArray\(a\.series\)/.test(source) && /Array\.isArray\(a\.sources\)/.test(source) && /function safeCount/.test(source)],
  ["status page remains noindex and nofollow", /name="robots" content="noindex,nofollow"/.test(html)],
  ["status script cache key is versioned", /status\.js\?v=3/.test(html)],
];
for (const [name, ok] of checks) {
  assert.equal(ok, true, name);
  console.log("  ok  " + name);
}
console.log("\nspotlight-owner-status-client: " + checks.length + " checks passed");
