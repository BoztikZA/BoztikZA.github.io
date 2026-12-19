import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../../spotlight/submit/submit.js", import.meta.url), "utf8");
const checks = [
  ["tracks an in-flight submission and blocks duplicate submit events", /let submissionInProgress = false[\s\S]*if \(submissionInProgress\) return;[\s\S]*submissionInProgress = true/],
  ["uses an AbortController for the application upload", /const controller = new AbortController\(\)[\s\S]*signal: controller\.signal/],
  ["starts a bounded 60-second timeout when the network upload begins", /timeout = window\.setTimeout\(\(\) => controller\.abort\(\), 60000\)[\s\S]*fetch\(API,[\s\S]*signal: controller\.signal/],
  ["does not report a timeout as a definite failure or encourage immediate resubmission", /submission request timed out[\s\S]*couldn't confirm whether your application was received[\s\S]*don't submit again immediately/],
  ["handles uncertain network failures without discarding the applicant's form", /couldn't confirm whether your application reached Boztik[\s\S]*don't submit again immediately/],
  ["requires a valid JSON success envelope before treating the response as received", /!data \|\| typeof data !== "object" \|\| Array\.isArray\(data\) \|\| data\.ok !== true/],
  ["handles duplicate-window responses without inventing a new owner link", /data\.duplicate === true[\s\S]*done\.querySelector\("\.sp-owner-link"\)[\s\S]*form\.hidden = true/],
  ["requires the private owner token for a new successful application", /typeof data\.owner_token !== "string" \|\| !data\.owner_token\.trim\(\)/],
  ["only resets the form after a confirmed new submission", /typeof data\.owner_token !== "string"[\s\S]*form\.reset\(\)/],
  ["clears the timeout and releases the in-flight lock on every outcome", /finally \{[\s\S]*clearTimeout\(timeout\)[\s\S]*submissionInProgress = false[\s\S]*button\.disabled = false/],
];

for (const [name, pattern] of checks) {
  assert.match(source, pattern, name);
  console.log("  ok  " + name);
}

console.log("\nspotlight-submit-client: " + checks.length + " checks passed");
