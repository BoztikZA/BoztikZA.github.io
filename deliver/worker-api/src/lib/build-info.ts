import type { Env } from "../types";

/** Return only a validated Git commit SHA; never echo arbitrary Worker variables. */
export function workerBuildSha(env: Pick<Env, "WORKER_BUILD_SHA">): string | null {
  const value = env.WORKER_BUILD_SHA?.trim() ?? "";
  return /^[a-f0-9]{40}$/i.test(value) ? value.toLowerCase() : null;
}
