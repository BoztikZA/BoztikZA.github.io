// Admin activity trail. Recorded centrally so individual routes stay untouched.
// Best-effort by design: it can never change, delay or fail the request it describes (including before
// migration 0032 has been applied). Only a route label, a record id and a few allow-listed flags are stored.
import type { Env } from "../types";
import { nowSec } from "./db";

/** Rows kept. Old entries are pruned on insert so the table cannot grow without bound. */
export const ACTIVITY_KEEP = 1000;
const MAX_BODY = 4096;
const FLAG_KEYS = ["action", "status", "editors_pick", "featured", "enabled", "completed"] as const;
/** Reserved capacity / byte transfer steps and read-only helpers: noise, not decisions. */
const IGNORED_AREAS = new Set(["uploads", "analytics", "reddit-metadata"]);
const AUTH_EVENTS: Record<string, string> = {
  "login": "Signed in",
  "totp/recovery-login": "Signed in with a recovery code",
  "totp/enrollment/confirm": "Authenticator app enrolled",
  "reset-password": "Password reset",
  "backup-recovery": "Backup recovery used",
  "backup-code/regenerate": "Backup code regenerated",
};
const ID_RE = /^(dc-[a-f0-9]{20}|BZ-[A-Za-z0-9-]{1,40}|pr-[a-f0-9]{12}|[a-f0-9]{20}|[a-z0-9-]{3,40})$/i;

/** Reads the few flags worth recording from a clone of the request. Call BEFORE the body is consumed. */
export function captureFlags(request: Request): Promise<Record<string, unknown>> {
  if (request.method !== "PATCH" && request.method !== "POST" && request.method !== "PUT") return Promise.resolve({});
  if (!(request.headers.get("Content-Type") ?? "").includes("application/json")) return Promise.resolve({});
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY) return Promise.resolve({});
  return request.clone().text().then((raw) => {
    if (raw.length > MAX_BODY) return {};
    const body = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of FLAG_KEYS) {
      const v = body?.[key];
      if (typeof v === "boolean" || (typeof v === "string" && /^[a-z_ -]{1,30}$/i.test(v))) out[key] = v;
    }
    return out;
  }).catch(() => ({}));
}

/** Turns a successful mutating request into a short, readable entry, or null when it is not worth recording. */
export function describeActivity(method: string, path: string, flags: Record<string, unknown>): { area: string; action: string; target: string } | null {
  if (method === "GET" || method === "OPTIONS" || method === "HEAD") return null;
  if (path.startsWith("/api/auth/")) {
    const label = AUTH_EVENTS[path.slice("/api/auth/".length)];
    return label ? { area: "security", action: label, target: "" } : null;
  }
  if (!path.startsWith("/api/admin/")) return null;
  const seg = path.slice("/api/admin/".length).split("/").filter(Boolean);
  const area = seg[0] ?? "";
  if (!area || IGNORED_AREAS.has(area)) return null;
  const target = seg.slice(1).find((s) => ID_RE.test(s) && /\d/.test(s)) ?? "";
  const tail = seg.slice(1).filter((s) => s !== target).join(" ");

  const flag = typeof flags.action === "string" ? flags.action
    : typeof flags.status === "string" ? `status ${flags.status}`
    : typeof flags.editors_pick === "boolean" ? (flags.editors_pick ? "added to Editorial Selection" : "removed from Editorial Selection")
    : typeof flags.featured === "boolean" ? (flags.featured ? "featured" : "unfeatured")
    : typeof flags.enabled === "boolean" ? (flags.enabled ? "enabled" : "paused")
    : flags.completed === true ? "marked completed" : "";
  const verb = method === "DELETE" ? "deleted" : method === "POST" ? "created or run" : "updated";
  return { area, action: [tail, flag || verb].filter(Boolean).join(": ").slice(0, 120), target: target.slice(0, 60) };
}

export async function recordActivity(env: Env, method: string, path: string, flags: Record<string, unknown>): Promise<void> {
  try {
    const entry = describeActivity(method, path, flags);
    if (!entry) return;
    await env.DB.prepare("INSERT INTO admin_activity (at, area, action, target) VALUES (?1, ?2, ?3, ?4)")
      .bind(nowSec(), entry.area, entry.action, entry.target).run();
    await env.DB.prepare("DELETE FROM admin_activity WHERE id <= (SELECT MAX(id) FROM admin_activity) - ?1").bind(ACTIVITY_KEEP).run();
  } catch (e) {
    console.warn("activity log skipped", e instanceof Error ? e.message : String(e));
  }
}
