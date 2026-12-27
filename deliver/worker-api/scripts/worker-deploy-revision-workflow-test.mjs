import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(new URL("../../../.github/workflows/deploy-worker.yml", import.meta.url), "utf8");
const verifyStart = workflow.indexOf("      - name: Verify deployed Worker revision");
const verifyEnd = workflow.indexOf("      - name: Verify public Premium API contract", verifyStart);
assert.ok(verifyStart >= 0 && verifyEnd > verifyStart, "revision verification step must exist");
const verifyStep = workflow.slice(verifyStart, verifyEnd);

assert.match(verifyStep, /EXPECTED_WORKER_BUILD_SHA="\$\(git rev-parse HEAD\)" node --input-type=module/);
assert.doesNotMatch(verifyStep, /\$\{\{\s*env\.WORKER_BUILD_SHA\s*\}\}/,
  "runtime GITHUB_ENV values must not be read from the expression env context");
assert.match(workflow, /wrangler deploy --dry-run --var "WORKER_BUILD_SHA:\$\{WORKER_BUILD_SHA\}"/);
assert.match(workflow, /wrangler deploy --var "WORKER_BUILD_SHA:\$\{WORKER_BUILD_SHA\}"/);

console.log("Worker deployment revision workflow checks passed (4 assertions).");
