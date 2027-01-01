// Approved exception: this is the only Spotlight module allowed to import Learning.
// It intentionally re-uses only the transport primitives and documents their coupling.
// Importing ../learning/paypal initially loads Learning modules; it does not share
// Spotlight purchases, entitlements or Learning tables.
import type { Env } from "../types";
import { accessToken, paypalFetch, verifySignature } from "../learning/paypal";

export interface SpotlightPaypalConfig {
  enabled: boolean;
  env: "sandbox" | "live";
  base: string;
  missing: readonly string[];
}

export { paypalFetch };

export function spotlightAccessToken(env: Env, cfg: SpotlightPaypalConfig): Promise<string> {
  return accessToken(env, { ...cfg, missing: [...cfg.missing] } as Parameters<typeof accessToken>[1]);
}

export function spotlightVerifySignature(env: Env, cfg: SpotlightPaypalConfig, request: Request, rawBody: string): Promise<boolean> {
  return verifySignature(env, { ...cfg, missing: [...cfg.missing] } as Parameters<typeof verifySignature>[1], request, rawBody);
}
