// Command Centre performance reviews (every 15 days) and the admin activity feed. Session required on every route.
// The report itself is assembled in the browser from the existing analytics endpoints; this stores the result
// and owns the schedule, so the due date survives closed browsers and other devices.
import type { Env } from "../types";
import { HttpError } from "../types";
import { requireSession } from "../lib/auth";
import { nowSec } from "../lib/db";
import { error, json, readJson, requireJson, wrap } from "./util";

export const REVIEW_INTERVAL_SEC = 15 * 86400;
const MAX_BODY = 256 * 1024;
const MAX_REPORT = 100_000;
const MAX_NOTES = 4_000;
const MAX_SPAN_DAYS = 366;

type Row = Record<string, any>;

/** Routes under /api/admin/reviews and /api/admin/activity. `path` is relative to /api/admin/. */
export function handleReviewsAdmin(request: Request, path: string, env: Env): Promise<Response> {
  return wrap(async () => {
    await requireSession(request, env);
    const method = request.method;
    const url = new URL(request.url);
    if (path === "activity") return method === "GET" ? listActivity(url, env) : error("Method not allowed", 405);
    if (path === "reviews") {
      if (method === "GET") return listReviews(env);
      if (method === "POST") return saveReview(request, env);
      return error("Method not allowed", 405);
    }
    const id = /^reviews\/(rv-[a-f0-9]{20})$/.exec(path)?.[1];
    if (id && method === "GET") {
      const row = await env.DB.prepare("SELECT * FROM performance_reviews WHERE id=?").bind(id).first<Row>();
      return row ? json({ ok: true, review: row }) : error("Not found", 404);
    }
    if (id && method === "PATCH") return updateReview(request, env, id);
    return error("Not found", 404);
  });
}

/** Due 15 days after the last COMPLETED review. Viewing or generating never moves the date. */
export function reviewSchedule(lastGeneratedAt: number | null, lastCompletedAt: number | null, now: number) {
  const nextDueAt = lastCompletedAt === null ? null : lastCompletedAt + REVIEW_INTERVAL_SEC;
  return {
    interval_days: REVIEW_INTERVAL_SEC / 86400,
    last_generated_at: lastGeneratedAt,
    last_completed_at: lastCompletedAt,
    next_due_at: nextDueAt,
    due: nextDueAt === null || nextDueAt <= now,
  };
}

async function listReviews(env: Env): Promise<Response> {
  const [rows, last] = await Promise.all([
    env.DB.prepare("SELECT id, period_from, period_to, generated_at, completed_at, notes FROM performance_reviews ORDER BY generated_at DESC LIMIT 60").all<Row>(),
    env.DB.prepare("SELECT MAX(generated_at) AS generated, MAX(completed_at) AS completed FROM performance_reviews").first<Row>(),
  ]);
  return json({ ok: true, reviews: rows.results ?? [], schedule: reviewSchedule(last?.generated ?? null, last?.completed ?? null, nowSec()) });
}

async function listActivity(url: URL, env: Env): Promise<Response> {
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 25));
  const rows = (await env.DB.prepare("SELECT id, at, area, action, target FROM admin_activity ORDER BY id DESC LIMIT ?1").bind(limit).all<Row>()).results ?? [];
  return json({ ok: true, items: rows });
}

const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && Number.isFinite(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

function boundedText(v: unknown, max: number, name: string): string {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw new HttpError(422, "invalid_field", `${name} must be text.`);
  if (v.length > max) throw new HttpError(422, "too_long", `${name} is limited to ${max} characters.`);
  return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

/** Regenerating the same still-open period replaces that draft, so history never fills with duplicates. */
async function saveReview(request: Request, env: Env): Promise<Response> {
  requireJson(request);
  const body = await readJson(request, MAX_BODY);
  const { period_from: from, period_to: to } = body;
  if (!isDay(from) || !isDay(to) || from > to) throw new HttpError(422, "invalid_period", "Choose a valid report period.");
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > MAX_SPAN_DAYS) throw new HttpError(422, "invalid_period", "A report can cover at most one year.");
  const report = boundedText(body.report_md, MAX_REPORT, "Report");
  if (!report.trim()) throw new HttpError(422, "empty_report", "The report is empty.");
  const data = JSON.stringify(body.data && typeof body.data === "object" ? body.data : {});
  if (data.length > MAX_REPORT) throw new HttpError(422, "too_long", "The report data is too large to store.");
  const notes = boundedText(body.notes, MAX_NOTES, "Notes");
  const now = nowSec();

  const open = await env.DB.prepare("SELECT id FROM performance_reviews WHERE period_from=?1 AND period_to=?2 AND completed_at IS NULL LIMIT 1")
    .bind(from, to).first<{ id: string }>();
  if (open) {
    // Empty notes never wipe notes typed earlier.
    await env.DB.prepare("UPDATE performance_reviews SET generated_at=?1, report_md=?2, data_json=?3, notes=CASE WHEN ?4='' THEN notes ELSE ?4 END WHERE id=?5")
      .bind(now, report, data, notes, open.id).run();
    return json({ ok: true, id: open.id, replaced: true });
  }
  const id = `rv-${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  await env.DB.prepare("INSERT INTO performance_reviews (id, period_from, period_to, generated_at, report_md, data_json, notes) VALUES (?1,?2,?3,?4,?5,?6,?7)")
    .bind(id, from, to, now, report, data, notes).run();
  return json({ ok: true, id, replaced: false }, 201);
}

async function updateReview(request: Request, env: Env, id: string): Promise<Response> {
  requireJson(request);
  const body = await readJson(request, 16 * 1024);
  const sets: string[] = [], args: unknown[] = [];
  // Completing twice keeps the first timestamp, so a double tap can never push the schedule out.
  if (body.completed === true) { sets.push("completed_at=COALESCE(completed_at, ?)"); args.push(nowSec()); }
  if (body.notes !== undefined) { sets.push("notes=?"); args.push(boundedText(body.notes, MAX_NOTES, "Notes")); }
  if (!sets.length) throw new HttpError(422, "no_changes", "Nothing to change.");
  const result = await env.DB.prepare(`UPDATE performance_reviews SET ${sets.join(", ")} WHERE id=?`).bind(...args, id).run();
  return (result.meta.changes ?? 0) ? json({ ok: true }) : error("Not found", 404);
}
