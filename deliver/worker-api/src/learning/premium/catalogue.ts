// Boztik Learning Premium: server-side catalogue. Prices and slugs live HERE, never in the browser.
// Only public marketing metadata is kept in this file (the repository is public). Lesson bodies, exam banks and
// workbooks live in private Supabase Storage; verified R2 copies are retained for recovery.
import type { Env } from "../../types";
import { HttpError } from "../../types";
import { paypalConfig, type PaypalConfig } from "../paypal";

export const PREMIUM_PRICE_CENTS = 500;
export const PREMIUM_CURRENCY = "USD" as const;
// This launch bundle is deliberately limited to these three named courses; future Premium courses are excluded.
export const PREMIUM_LAUNCH_BUNDLE_COURSE_SLUGS = [
  "advanced-cybersecurity-ethical-hacking",
  "professional-digital-marketing-seo-social-media",
  "practical-ai-business-automation",
] as const;
export const PREMIUM_LAUNCH_BUNDLE_PRICE_CENTS = 1200;
export const PURCHASE_REF_RE = /^BZP-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/;

// Only the first planned release can become saleable. Add another slug here only
// after its course is intentionally released; complete content alone is not enough.
export const PREMIUM_PURCHASABLE_COURSE_SLUGS: ReadonlySet<string> = new Set([
  "advanced-cybersecurity-ethical-hacking",
]);

export interface PremiumCourse {
  slug: string;
  title: string;
  category: string;
  summary: string;
}

export const PREMIUM_COURSES: readonly PremiumCourse[] = [
  {
    slug: "advanced-cybersecurity-ethical-hacking",
    title: "Advanced Cybersecurity and Ethical Hacking",
    category: "Cybersecurity",
    summary: "Authorised, controlled-lab security testing built on OWASP, NIST and CISA guidance, from reconnaissance to a professional report.",
  },
  {
    slug: "professional-digital-marketing-seo-social-media",
    title: "Professional Digital Marketing, SEO and Social Media",
    category: "Marketing",
    summary: "Plan, run and measure search, social and email marketing for a real business, with a working campaign as your final project.",
  },
  {
    slug: "practical-ai-business-automation",
    title: "Practical AI and Business Automation",
    category: "AI and automation",
    summary: "Find the repetitive work in a business, automate it safely with AI and no-code tools, and prove the time saved.",
  },
];

export function findPremiumCourse(slug: unknown): PremiumCourse | null {
  return typeof slug === "string" ? PREMIUM_COURSES.find((c) => c.slug === slug) ?? null : null;
}
export function getPremiumCourse(slug: unknown): PremiumCourse {
  const c = findPremiumCourse(slug);
  if (!c) throw new HttpError(404, "premium_course_not_found", "That Premium course does not exist.");
  return c;
}

/** Premium needs its own switch AND the PayPal credentials. The contributions switch is irrelevant here. */
export function premiumConfig(env: Env): PaypalConfig {
  const base = paypalConfig(env);
  const missing = base.missing.filter((m) => m !== "LEARNING_CONTRIBUTIONS_ENABLED=1");
  if (env.LEARNING_PREMIUM_ENABLED !== "1") missing.push("LEARNING_PREMIUM_ENABLED=1");
  return { ...base, enabled: missing.length === 0, missing };
}

export function publicPremiumConfig(env: Env) {
  return {
    enabled: premiumConfig(env).enabled,
    currency: PREMIUM_CURRENCY,
    priceCents: PREMIUM_PRICE_CENTS,
    courses: PREMIUM_COURSES.map((c) => ({ slug: c.slug, title: c.title, category: c.category, summary: c.summary })),
  };
}
