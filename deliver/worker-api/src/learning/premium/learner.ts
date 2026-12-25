// Learner-facing premium summary: what they own and what they have bought.
import type { Env } from "../../types";
import type { Learner } from "../core";
import { PREMIUM_COURSES } from "./catalogue";
import { publicPurchase } from "./purchases";
import type { PurchaseRow } from "./entitlements";

export async function listLearnerPremium(env: Env, learner: Learner) {
  const ents = await env.DB.prepare("SELECT course_slug, granted_at FROM learning_entitlements WHERE learner_id = ? AND status = 'active'")
    .bind(learner.id).all<{ course_slug: string; granted_at: number }>();
  const owned = new Set((ents.results ?? []).map((e) => e.course_slug));
  const purchases = await env.DB.prepare("SELECT * FROM learning_purchases WHERE learner_id = ? ORDER BY created_at DESC LIMIT 20")
    .bind(learner.id).all<PurchaseRow>();
  return {
    owned: (ents.results ?? []).map((e) => ({ courseSlug: e.course_slug, grantedAt: e.granted_at })),
    purchases: (purchases.results ?? []).map((p) => publicPurchase(p, owned.has(p.course_slug) && (p.activation_status === "active"))),
    catalogue: PREMIUM_COURSES.map((c) => ({ slug: c.slug, title: c.title, owned: owned.has(c.slug) })),
  };
}
