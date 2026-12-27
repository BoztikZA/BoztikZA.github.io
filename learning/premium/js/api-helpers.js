// Small helpers shared by the Premium pages. All requests go through the existing api() wrapper, which sends the
// learner's private-link token and clears it when the server says the session is no longer valid.
import { api, session, ApiError } from "../../js/core.js";

export const PREMIUM_CODE = {
  premiumAccess: "premium_access_required",
};

export async function fetchPremiumAccount() {
  if (!session.get()) return { owned: new Set(), certificates: [], purchases: [] };
  try {
    const me = await api("GET", "premium/me");
    return {
      owned: new Set((me.owned || []).map((o) => o.courseSlug)),
      certificates: Array.isArray(me.certificates) ? me.certificates : [],
      purchases: Array.isArray(me.purchases) ? me.purchases : [],
    };
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.code === "invalid_session")) return { owned: new Set(), certificates: [], purchases: [] };
    throw e;
  }
}

export function slugParam(value) {
  return typeof value === "string" && /^[a-z0-9-]{3,80}$/.test(value) ? value : null;
}

export function lessonParam(value) {
  return typeof value === "string" && /^m\d{2}-l\d{2}$/.test(value) ? value : null;
}
