import assert from "node:assert/strict";
import worker from "../src/index.ts";
import type { Env } from "../src/types.ts";

const SHA = "4ad47da6e979fa68834c459349e7ff09fa7c70aa";
const ctx = { waitUntil: (_promise: Promise<unknown>) => undefined } as unknown as ExecutionContext;

async function health(path: string, buildSha?: string) {
  const env = { WORKER_BUILD_SHA: buildSha } as Env;
  const response = await worker.fetch(new Request("https://api.test" + path), env, ctx);
  assert.equal(response.status, 200, path + " should remain public");
  return response.json() as Promise<Record<string, unknown>>;
}

const apiHealth = await health("/api/health", SHA);
assert.equal(apiHealth.status, "ok");
assert.equal(apiHealth.buildSha, SHA);

const publicHealth = await health("/api/public/health", SHA.toUpperCase());
assert.equal(publicHealth.buildSha, SHA);

assert.equal((await health("/api/health")).buildSha, null);
assert.equal((await health("/api/health", "not-a-commit-sha")).buildSha, null);

console.log("Worker build health tests passed (5 assertions).");
