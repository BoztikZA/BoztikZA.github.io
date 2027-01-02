// Approved exception: this is the only Spotlight module allowed to import Learning.
// It intentionally re-uses only the transport primitives and documents their coupling.
// Importing ../learning/paypal initially loads Learning modules; it does not share
// Spotlight purchases, entitlements or Learning tables.
import type { Env } from "../types";
import { HttpError } from "../types";
import { accessToken, paypalFetch as learningPaypalFetch, verifySignature } from "../learning/paypal";

export interface SpotlightPaypalConfig {
  enabled: boolean;
  env: "sandbox" | "live";
  base: string;
  missing: readonly string[];
}

async function withSpotlightPaypalErrors<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof HttpError && error.code === "paypal_unavailable") {
      throw new HttpError(error.status, error.code, "PayPal is temporarily unavailable for Spotlight. Please retry later.");
    }
    throw error;
  }
}

export function paypalFetch(url: string, init: RequestInit): Promise<Response> {
  return withSpotlightPaypalErrors(() => learningPaypalFetch(url, init));
}

export function spotlightAccessToken(env: Env, cfg: SpotlightPaypalConfig): Promise<string> {
  return withSpotlightPaypalErrors(() => accessToken(env, { ...cfg, missing: [...cfg.missing] } as Parameters<typeof accessToken>[1]));
}

export function spotlightVerifySignature(env: Env, cfg: SpotlightPaypalConfig, request: Request, rawBody: string): Promise<boolean> {
  return withSpotlightPaypalErrors(() => verifySignature(env, { ...cfg, missing: [...cfg.missing] } as Parameters<typeof verifySignature>[1], request, rawBody));
}
