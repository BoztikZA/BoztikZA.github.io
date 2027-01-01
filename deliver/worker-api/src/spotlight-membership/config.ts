import type { Env } from "../types";
import type { SpotlightPaypalConfig } from "./paypal-transport";

export function getSpotlightPaypalConfig(env: Env): SpotlightPaypalConfig {
  const envRaw = env.PAYPAL_ENV;
  const mode: "sandbox" | "live" = envRaw === "live" ? "live" : "sandbox";
  const missing: string[] = [];
  if (envRaw !== undefined && envRaw !== "" && envRaw !== "sandbox" && envRaw !== "live") missing.push("PAYPAL_ENV(invalid)");
  if (!env.PAYPAL_CLIENT_ID) missing.push("PAYPAL_CLIENT_ID");
  if (!env.PAYPAL_CLIENT_SECRET) missing.push("PAYPAL_CLIENT_SECRET");
  if (!env.PAYPAL_WEBHOOK_ID) missing.push("PAYPAL_WEBHOOK_ID");
  if (env.SPOTLIGHT_PAYMENTS_ENABLED !== "1") missing.push("SPOTLIGHT_PAYMENTS_ENABLED=1");
  if (mode === "live" && env.SPOTLIGHT_PAYMENTS_ALLOW_LIVE !== "1") missing.push("SPOTLIGHT_PAYMENTS_ALLOW_LIVE=1");
  return {
    enabled: missing.length === 0,
    env: mode,
    base: mode === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com",
    missing,
  };
}
