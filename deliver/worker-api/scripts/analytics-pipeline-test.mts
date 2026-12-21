// End-to-end analytics pipeline tests: pure flow logic, idempotent ingestion, reporting windows, period summaries,
// visitor-flow statuses, health, CORS, auth and the browser tracker
// contract. Runs against a real SQLite database built from the repository's ACTUAL migrations (0001 → latest).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import vm from "node:vm";

const loadBundle = async (entryPoint: string) => {
  const result = await build({ entryPoints: [entryPoint], bundle: true, platform: "node", format: "esm", write: false });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}`);
};
const flow = await loadBundle("src/lib/flow.ts");
const dbm = await loadBundle("src/lib/db.ts");
const util = await loadBundle("src/routes/util.ts");
const pub = await loadBundle("src/routes/public.ts");
const admin = await loadBundle("src/routes/admin.ts");
const worker = await loadBundle("src/index.ts");

let checks = 0;
const check = async (name: string, fn: () => void | Promise<void>) => { await fn(); checks += 1; console.log(`  ok  ${name}`); };
const publicRouteSource = readFileSync(new URL("../src/routes/public.ts", import.meta.url), "utf8");
await check("direct Photoshop Battles image fetches are not counted as delivery page views", () => {
  const start = publicRouteSource.indexOf("async function servePhotoshopBattlesImage");
  assert.ok(start >= 0, "direct image handler exists");
  const next = publicRouteSource.indexOf("\n// -----------------------------------------------------------------------------", start);
  const handler = publicRouteSource.slice(start, next >= 0 ? next : undefined);
  assert.doesNotMatch(handler, /recordView\s*\(/, "image asset requests must not increment delivery page-view counters");
});

/** D1-shaped adapter over node:sqlite (prepare/bind/run/all/first + batch in one transaction). */
class SqliteD1 {
  db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }
  prepare(sql: string) {
    const db = this.db; let params: unknown[] = [];
    const stmt = { sql, get params() { return params; },
      bind(...v: unknown[]) { params = v; return this; },
      async run() { const r = db.prepare(sql).run(...params as never[]); return { meta: { changes: Number(r.changes) }, results: [] }; },
      async all() { return { results: db.prepare(sql).all(...params as never[]) }; },
      async first() { return db.prepare(sql).get(...params as never[]) ?? null; } };
    return stmt;
  }
  async batch(stmts: Array<{ sql: string; params: unknown[] }>) {
    this.db.exec("BEGIN");
    try {
      const out = [];
      for (const s of stmts) { const r = this.db.prepare(s.sql).run(...s.params as never[]); out.push({ meta: { changes: Number(r.changes) } }); }
      this.db.exec("COMMIT"); return out;
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
}
const freshDb = () => {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(new URL("../migrations/", import.meta.url)).filter(n => n.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  }
  return db;
};
const NOW = Date.UTC(2026, 9, 25, 10, 0, 0) / 1000; // 2026-10-25 12:00 SAST
const realNow = Date.now;
Date.now = () => NOW * 1000;
const S = (c: string) => c.repeat(32);
const ev = (session_id: string, page: string, seen_at: number) => ({ session_id, page, seen_at });

console.log("visit splitting and session expiry");
await check("30:00 idle keeps the visit, 30:01 starts a new one", () => {
  const same = flow.buildVisits([ev(S("a"), "homepage", 0), ev(S("a"), "guides", 1800)]);
  assert.deepEqual(same, [["homepage", "guides"]]);
  const split = flow.buildVisits([ev(S("a"), "homepage", 0), ev(S("a"), "guides", 1801)]);
  assert.deepEqual(split, [["homepage"], ["guides"]]);
});
await check("one 180-day cookie is several visits, not one giant path", () => {
  const v = flow.buildVisits([ev(S("a"), "homepage", 0), ev(S("a"), "services", 100), ev(S("a"), "homepage", 90000), ev(S("a"), "contact", 90060)]);
  assert.deepEqual(v, [["homepage", "services"], ["homepage", "contact"]]);
});
await check("reloads collapse; events are ordered by time even when delivered out of order", () => {
  const v = flow.buildVisits([ev(S("a"), "guides", 30), ev(S("a"), "homepage", 10), ev(S("a"), "homepage", 11), ev(S("a"), "guides", 31)]);
  assert.deepEqual(v, [["homepage", "guides"]]);
});
await check("equal timestamps keep arrival order (stable)", () => {
  assert.deepEqual(flow.buildVisits([ev(S("a"), "homepage", 5), ev(S("a"), "services", 5), ev(S("a"), "contact", 5)]), [["homepage", "services", "contact"]]);
});
await check("different cookies never merge", () => {
  assert.equal(flow.buildVisits([ev(S("a"), "homepage", 1), ev(S("b"), "services", 2)]).length, 2);
});

console.log("flow metrics from real visits only");
const visits = [["homepage", "services", "contact"], ["homepage", "services"], ["homepage"], ["guides", "tools"], ["homepage", "services", "contact", "support", "about", "guides"]];
const f = flow.computeFlow(visits);
await check("entries, exits, multi/single page counts", () => {
  assert.equal(f.visits, 5); assert.equal(f.multi_page_visits, 4); assert.equal(f.single_page_visits, 1);
  assert.deepEqual(f.entries.find((e: any) => e.page === "homepage"), { page: "homepage", visits: 4 });
  assert.deepEqual(f.exits.map((e: any) => `${e.page}:${e.visits}`).sort(), ["contact:1", "guides:1", "homepage:1", "services:1", "tools:1"]);
});
await check("transition support counts distinct visits and orders by support", () => {
  assert.deepEqual(f.transitions[0], { from: "homepage", to: "services", visits: 3 });
  assert.equal(f.transitions.find((t: any) => t.from === "services" && t.to === "contact").visits, 2);
});
await check("journeys are truncated at 5 steps and flagged; single-page visits are not journeys", () => {
  const long = f.journeys.find((j: any) => j.truncated);
  assert.equal(long.path.length, 5); assert.equal(long.visits, 1);
  assert.ok(!f.journeys.some((j: any) => j.path.length < 2));
});
await check("empty input is empty output, never an error", () => {
  const e = flow.computeFlow([]);
  assert.equal(e.visits, 0); assert.deepEqual(e.transitions, []);
});
await check("per-page entrance/exit totals", () => {
  const ee = flow.pageEntranceExit(visits);
  assert.deepEqual(ee.homepage, { entrances: 4, exits: 1 });
});

console.log("reporting windows and timezone");
await check("period boundaries are SAST local midnights; previous window is adjacent and equal length", () => {
  const env: any = { };
  const w = dbm.periodWindow(env, "7d");
  assert.equal(w.until, "2026-10-25"); assert.equal(w.since, "2026-10-19");
  assert.equal(w.startTs, Date.UTC(2026, 9, 18, 22, 0, 0) / 1000); // 19 Oct 00:00 SAST
  assert.equal(w.previous.until, "2026-10-18"); assert.equal(w.previous.since, "2026-10-12");
  assert.equal(w.previous.endTs, w.startTs - 1);
  assert.equal(dbm.periodWindow(env, "all").previous, null);
});
await check("an event at 23:59:59 SAST belongs to that day; 00:00:00 SAST belongs to the next", () => {
  const env: any = {};
  assert.equal(dbm.localDay(env, Date.UTC(2026, 9, 24, 21, 59, 59) / 1000), "2026-10-24");
  assert.equal(dbm.localDay(env, Date.UTC(2026, 9, 24, 22, 0, 0) / 1000), "2026-10-25");
});

console.log("idempotent ingestion");
{
  const db = freshDb(); const d1: any = new SqliteD1(db);
  // adapter: env.DB.batch receives prepared statements
  const env: any = { DB: { prepare: (sql: string) => d1.prepare(sql), batch: (s: any[]) => d1.batch(s.map(x => ({ sql: x.sql, params: x.params }))) } };
  const views = (page: string) => Number((db.prepare("SELECT COALESCE(SUM(views),0) v FROM page_analytics WHERE page = ?").get(page) as any).v);
  const events = (page: string) => Number((db.prepare("SELECT COUNT(*) n FROM page_session_events WHERE page = ?").get(page) as any).n);
  await check("same event_id sent three times is counted once in BOTH tables", async () => {
    assert.equal(await dbm.recordPageView(env, "guides", S("a"), "evt-aaaaaaaa"), true);
    assert.equal(await dbm.recordPageView(env, "guides", S("a"), "evt-aaaaaaaa"), false);
    assert.equal(await dbm.recordPageView(env, "guides", S("b"), "evt-aaaaaaaa"), false);
    assert.equal(views("guides"), 1); assert.equal(events("guides"), 1);
  });
  await check("same session + page + second (a legacy client retry) is also a duplicate", async () => {
    assert.equal(await dbm.recordPageView(env, "tools", S("c")), true);
    assert.equal(await dbm.recordPageView(env, "tools", S("c")), false);
    assert.equal(views("tools"), 1);
  });
  await check("the counter can never exceed the events + sessionless views (no drift)", async () => {
    assert.equal(await dbm.recordPageView(env, "about"), true);          // sessionless
    assert.equal(await dbm.recordPageView(env, "about", "not-hex"), true);
    assert.equal(views("about"), 2); assert.equal(events("about"), 0);
  });
  await check("unknown / private page keys are never counted", async () => {
    for (const k of ["admin", "privacy", "dashboard", "", "deliver-v3"]) assert.equal(await dbm.recordPageView(env, k, S("d"), "evt-zzzzzzzz"), false);
    assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM page_analytics WHERE page IN ('admin','privacy','dashboard','','deliver-v3')").get() as any).n), 0);
  });
  await check("the Spotlight application page key is accepted", async () => {
    assert.equal(await dbm.recordPageView(env, "spotlight_submit", S("f"), "evt-spotapply01"), true);
    assert.equal(views("spotlight_submit"), 1);
  });
  await check("Learning Hub catalogue and course page keys are accepted; unknown learning keys are not", async () => {
    assert.equal(await dbm.recordPageView(env, "learning", S("g"), "evt-learning001"), true);
    assert.equal(await dbm.recordPageView(env, "learning_course", S("g"), "evt-learning002"), true);
    assert.equal(await dbm.recordPageView(env, "learning_resource", S("g"), "evt-learning004"), true);
    assert.equal(views("learning"), 1); assert.equal(views("learning_course"), 1); assert.equal(views("learning_resource"), 1);
    assert.equal(await dbm.recordPageView(env, "learning_exam", S("g"), "evt-learning003"), false);
  });
}

console.log("period summaries on a seeded database");
{
  const db = freshDb(); const d1: any = new SqliteD1(db);
  const env: any = { DB: { prepare: (sql: string) => d1.prepare(sql), batch: (s: any[]) => d1.batch(s.map((x: any) => ({ sql: x.sql, params: x.params }))) } };
  const t = (iso: string) => Date.parse(iso) / 1000;
  const pv = db.prepare("INSERT INTO page_analytics (day, page, views) VALUES (?, ?, ?)");
  pv.run("2026-10-24", "homepage", 10); pv.run("2026-10-20", "deliver", 100);
  const ts = db.prepare("INSERT INTO traffic_source_visits (session_id, seen_at, source) VALUES (?, ?, ?)");
  ts.run(S("a"), t("2026-10-24T08:00:00Z"), "reddit"); ts.run(S("b"), t("2026-10-24T09:00:00Z"), "direct_unknown"); ts.run(S("c"), t("2026-10-13T09:00:00Z"), "social");

  await check("traffic sources: totals, previous total, first/last visit; empty source rows stay at 0", async () => {
    const r = await dbm.getTrafficSourceSummary(env, "7d");
    assert.equal(r.total, 2); assert.deepEqual(r.previous, { since: "2026-10-12", until: "2026-10-18", total: 1 });
    assert.equal(r.sources.find((s: any) => s.source === "organic_search").visits, 0);
    assert.equal(r.data_since, "2026-10-13");
  });
  await check("page-view summary matches the stored daily rows exactly (reconciliation)", async () => {
    const r = await dbm.getAnalyticsSummary(env, "30d");
    const direct = Number((db.prepare("SELECT SUM(views) v FROM page_analytics WHERE day >= ? AND day <= ?").get(r.period.since, r.period.until) as any).v);
    assert.equal(r.website.total_views, direct);
  });
}

console.log("custom ranges, the today window and trend buckets");
{
  const mkEnv = () => {
    const db = freshDb(); const d1: any = new SqliteD1(db);
    const env: any = { DB: { prepare: (sql: string) => d1.prepare(sql), batch: (s: any[]) => d1.batch(s.map((x: any) => ({ sql: x.sql, params: x.params }))) } };
    return { db, env };
  };
  const t = (iso: string) => Date.parse(iso) / 1000;
  const codeOf = (fn: () => unknown) => { try { fn(); } catch (e: any) { return e.code ?? "no-code"; } return "no-throw"; };

  await check("custom range validation: every bad range is a 422 with a code, never a 500 or a silent fallback", () => {
    const env: any = {};
    const bad: Array<[any, string]> = [
      [{ from: "2026-13-01", to: "2026-13-02" }, "invalid_range"],   // impossible month: Date#toISOString would throw
      [{ from: "2026-02-31", to: "2026-03-02" }, "invalid_range"],   // not a real day
      [{ from: "2026/10/01", to: "2026-10-02" }, "invalid_range"],
      [{ from: "2026-10-15", to: "2026-10-01" }, "invalid_range"],   // reversed
      [{ from: "2026-10-01", to: "2026-10-26" }, "invalid_range"],   // end is in the future (today is 2026-10-25)
      [{ from: "2019-12-31", to: "2020-01-02" }, "invalid_range"],
      [{ from: "2025-01-01", to: "2026-10-25" }, "range_too_long"],
      [{ from: "2026-10-01" }, "invalid_range"],                     // only one end
      [{ period: "custom" }, "invalid_range"],
    ];
    for (const [input, code] of bad) assert.equal(codeOf(() => dbm.resolveWindow(env, input)), code, JSON.stringify(input));
  });
  await check("custom window: whole local days, adjacent equal previous window, ends at local midnight when it is in the past", () => {
    const w = dbm.resolveWindow({}, { from: "2026-10-10", to: "2026-10-16" });
    assert.equal(w.key, "custom"); assert.equal(w.days, 7); assert.equal(w.includesToday, false);
    assert.equal(w.startTs, Date.UTC(2026, 9, 9, 22, 0, 0) / 1000);        // 10 Oct 00:00 SAST
    assert.equal(w.endTs, Date.UTC(2026, 9, 16, 22, 0, 0) / 1000 - 1);     // 16 Oct 23:59:59 SAST
    assert.deepEqual([w.previous.since, w.previous.until], ["2026-10-03", "2026-10-09"]);
    assert.equal(w.previous.endTs, w.startTs - 1);
    const today = dbm.resolveWindow({}, { from: "2026-10-19", to: "2026-10-25" });
    assert.equal(today.includesToday, true); assert.equal(today.endTs, NOW);
  });
  await check("a custom range equal to the 7d preset gives identical windows", () => {
    const a = dbm.resolveWindow({}, "7d"), b = dbm.resolveWindow({}, { from: "2026-10-19", to: "2026-10-25" });
    assert.deepEqual([a.since, a.until, a.startTs, a.endTs, a.days, a.previous], [b.since, b.until, b.startTs, b.endTs, b.days, b.previous]);
  });
  await check("the today window is one local day with yesterday as its comparison; unknown presets fall back to 30d", () => {
    const w = dbm.resolveWindow({}, "today");
    assert.deepEqual([w.since, w.until, w.days, w.previous.since, w.previous.until], ["2026-10-25", "2026-10-25", 1, "2026-10-24", "2026-10-24"]);
    assert.equal(dbm.resolveWindow({}, "bogus").key, "30d");
  });
  await check("a negative UTC offset still starts days at local midnight (previously computed from UTC midnight)", () => {
    const env: any = { ANALYTICS_UTC_OFFSET_MINUTES: -300 };            // UTC-5; NOW = 2026-10-25 05:00 local
    const w = dbm.resolveWindow(env, "7d");
    assert.equal(w.until, "2026-10-25"); assert.equal(w.since, "2026-10-19");
    assert.equal(w.startTs, Date.UTC(2026, 9, 19, 5, 0, 0) / 1000);     // 19 Oct 00:00 at UTC-5 is 05:00 UTC
    assert.equal(dbm.localDay(env, w.startTs), "2026-10-19"); assert.equal(dbm.localDay(env, w.startTs - 1), "2026-10-18");
  });

  const seed = () => {
    const { db, env } = mkEnv();
    const pv = db.prepare("INSERT INTO page_analytics (day, page, views) VALUES (?, ?, ?)");
    // The page counter began on 2026-10-21; 10-23 was a genuinely quiet day (no rows). Today (10-25) is partial.
    pv.run("2026-10-21", "homepage", 10); pv.run("2026-10-22", "homepage", 7);
    pv.run("2026-10-24", "homepage", 5); pv.run("2026-10-24", "tools", 3); pv.run("2026-10-25", "homepage", 4);
    const dm = db.prepare("INSERT INTO delivery_daily_metrics (delivery_id, day, views, downloads) VALUES (?, ?, ?, ?)");
    dm.run("BZ-AAAAAAAA", "2026-10-22", 6, 1); dm.run("BZ-AAAAAAAA", "2026-10-24", 3, 2); dm.run("BZ-BBBBBBBB", "2026-10-24", 1, 0);
    const ev = db.prepare("INSERT INTO page_session_events (session_id, seen_at, page, event_id) VALUES (?, ?, ?, ?)");
    ev.run(S("a"), t("2026-10-25T06:10:00Z"), "homepage", "ev000001"); ev.run(S("a"), t("2026-10-25T06:20:00Z"), "services", "ev000002"); ev.run(S("b"), t("2026-10-25T08:05:00Z"), "homepage", "ev000003");
    ev.run(S("c"), t("2026-10-24T09:00:00Z"), "homepage", "ev000004");
    db.prepare("INSERT INTO deliveries (id, created_at, expires_at, source) VALUES (?, ?, ?, 'private')").run("BZ-AAAAAAAA", t("2026-10-22T08:00:00Z"), t("2026-11-01T00:00:00Z"));
    db.prepare("INSERT INTO site_hourly_metrics (hour, views, downloads) VALUES (?, ?, ?)").run("2026-10-25T09", 2, 1);   // 09:xx local
    db.prepare("INSERT INTO site_hourly_metrics (hour, views, downloads) VALUES (?, ?, ?)").run("2026-10-24T20", 4, 0);
    return { db, env };
  };

  await check("daily trend: null before a collector started, a real 0 after it, partial flag only on today", async () => {
    const { env } = seed();
    const r = await dbm.getAnalyticsTrend(env, "7d");
    assert.equal(r.granularity, "day"); assert.equal(r.buckets.length, 7); assert.equal(r.previous_buckets.length, 7);
    const by = Object.fromEntries(r.buckets.map((b: any) => [b.start, b]));
    assert.equal(by["2026-10-19"].website_views, null);                // before the counter started: NOT 0
    assert.equal(by["2026-10-20"].website_views, null);
    assert.equal(by["2026-10-21"].website_views, 10); // retired Stores page views are no longer part of the fixture
    assert.equal(by["2026-10-23"].website_views, 0);                   // after it started and quiet: a real 0
    assert.deepEqual(r.buckets.filter((b: any) => b.partial).map((b: any) => b.start), ["2026-10-25"]);
    assert.equal(by["2026-10-22"].deliver_views, 6); assert.equal(by["2026-10-21"].deliver_views, null);
    assert.equal(by["2026-10-22"].new_deliveries, 1);
    assert.equal(r.coverage.website_views.since, "2026-10-21"); assert.equal(r.coverage.website_views.basis, "page_analytics");
  });
  await check("trend totals reconcile exactly with the analytics summary for the same window", async () => {
    const { env } = seed();
    for (const key of ["7d", "30d", "90d", "all"]) {
      const tr = await dbm.getAnalyticsTrend(env, key), sm = await dbm.getAnalyticsSummary(env, key);
      assert.equal(tr.totals.current.website_views, sm.website.total_views, `${key} website`);
      assert.equal(tr.totals.current.deliver_views, sm.deliver.types.reduce((a: number, x: any) => a + x.views, 0), `${key} deliver views`);
      assert.equal(tr.totals.current.deliver_downloads, sm.deliver.types.reduce((a: number, x: any) => a + x.downloads, 0), `${key} deliver downloads`);
      if (key !== "all") assert.equal(tr.totals.previous.website_views ?? 0, sm.website.prev_total_views, `${key} previous website`);
    }
  });
  await check("per-page series sum to the summary's per-page totals", async () => {
    const { env } = seed();
    const tr = await dbm.getAnalyticsTrend(env, "30d"), sm = await dbm.getAnalyticsSummary(env, "30d");
    for (const p of sm.website.pages) assert.equal(tr.page_series[p.page].reduce((a: number, n: number | null) => a + (n ?? 0), 0), p.views, p.page);
  });
  await check("previous per-page series sum to the summary's previous per-page totals and align with previous_buckets", async () => {
    const { env } = seed();
    const tr = await dbm.getAnalyticsTrend(env, "30d"), sm = await dbm.getAnalyticsSummary(env, "30d");
    assert.ok(tr.previous_page_series, "daily window has a previous page series");
    for (const p of sm.website.pages) {
      const series = tr.previous_page_series[p.page] ?? [];
      assert.equal(series.reduce((a: number, n: number | null) => a + (n ?? 0), 0), p.prev_views ?? 0, p.page);
      assert.ok(series.length === 0 || series.length === tr.previous_buckets.length, `${p.page} length`);
    }
    const hourly = await dbm.getAnalyticsTrend(env, "today");
    assert.equal(hourly.previous_page_series, null);                    // hourly mode has no per-page series
    assert.equal((await dbm.getAnalyticsTrend(env, "all")).previous_page_series, null); // no comparison window
  });
  await check("a window entirely in the past has no partial bucket; an all-null series stays null (never 0)", async () => {
    const { env } = seed();
    const r = await dbm.getAnalyticsTrend(env, { from: "2026-10-12", to: "2026-10-18" });
    assert.ok(r.buckets.every((b: any) => !b.partial && b.website_views === null));
    assert.equal(r.totals.current.website_views, null);                // nothing measured => null, not 0
    assert.equal(r.period.includes_today, false);
  });
  await check("hourly trend excludes future-dated events inside the current hour", async () => {
    const { env, db } = seed();
    db.prepare("INSERT INTO page_session_events (session_id, seen_at, page, event_id) VALUES (?, ?, ?, ?)")
      .run(S("future-hour"), NOW + 60, "homepage", "futurehour001");
    db.prepare("INSERT INTO deliveries (id, created_at, expires_at, source) VALUES (?, ?, ?, 'private')")
      .run("BZ-FUTURE001", NOW + 60, NOW + 86400);
    const r = await dbm.getAnalyticsTrend(env, "today");
    const current = r.buckets.find((b: any) => b.partial);
    assert.ok(current);
    assert.equal(current.website_views, 0);
    assert.equal(current.new_deliveries, 0);
  });
  await check("hourly 'today' view: 24 buckets, current hour partial, later hours future, website from session events only", async () => {
    const { env } = seed();
    const r = await dbm.getAnalyticsTrend(env, "today");
    assert.equal(r.granularity, "hour"); assert.equal(r.buckets.length, 24); assert.equal(r.previous_buckets.length, 24);
    const h = (n: number) => r.buckets[n];
    assert.equal(h(12).partial, true); assert.equal(h(12).future, false);   // NOW = 12:00 local (SAST)
    assert.ok(r.buckets.slice(13).every((b: any) => b.future && b.website_views === null && b.deliver_views === null));
    assert.equal(h(8).website_views, 2);                                    // 06:10 + 06:20 UTC = 08:10 + 08:20 local
    assert.equal(h(10).website_views, 1);                                   // 08:05 UTC = 10:05 local
    assert.equal(h(9).website_views, 0);
    assert.equal(h(9).deliver_views, 2); assert.equal(h(9).deliver_downloads, 1); assert.equal(h(11).deliver_views, 0);   // hour key 2026-10-25T09 is a LOCAL hour => bucket 9
    assert.equal(r.previous_buckets[20].deliver_views, 4);
    assert.equal(r.coverage.website_views.basis, "session_events");
    assert.equal(r.coverage.website_views.session_coverage_pct, 75);       // 3 recorded of 4 counted today
    assert.equal(r.period.previous.since, "2026-10-24");
  });
  await check("an empty database yields one all-null bucket per series, never an error or fabricated zeros", async () => {
    const { env } = mkEnv();
    for (const key of ["today", "7d", "30d", "all"]) {
      const r = await dbm.getAnalyticsTrend(env, key);
      assert.ok(r.buckets.length >= 1, key);
      assert.ok(r.buckets.every((b: any) => ["website_views", "deliver_views"].every(m => b[m] === null)), key);
      assert.equal(r.totals.current.website_views, null, key);
    }
  });
  await check("summary and trend honour a custom range through the same window", async () => {
    const { env } = seed();
    const w = { from: "2026-10-21", to: "2026-10-24" };
    const sm = await dbm.getAnalyticsSummary(env, w), tr = await dbm.getAnalyticsTrend(env, w), ts = await dbm.getTrafficSourceSummary(env, w), fl = await dbm.getVisitorFlow(env, w);
    assert.equal(sm.website.total_views, 10 + 7 + 5 + 3); // no retired Stores page views
    assert.equal(sm.period.key, "custom"); assert.equal(sm.period.includes_today, false);
    assert.equal(tr.totals.current.website_views, sm.website.total_views); assert.equal(tr.buckets.length, 4);
    assert.equal(ts.period.since, "2026-10-21"); assert.equal(fl.period.until, "2026-10-24");
    assert.equal(fl.events_used, 1);                                         // only the 10-24 session event falls in that window
  });
}

console.log("visitor-flow statuses distinguish quiet traffic from broken instrumentation");
{
  const mk = () => { const db = freshDb(); const d1: any = new SqliteD1(db); return { db, env: { DB: { prepare: (s: string) => d1.prepare(s), batch: (x: any[]) => d1.batch(x.map((y: any) => ({ sql: y.sql, params: y.params }))) } } as any }; };
  await check("no page views and no events => no_page_views_in_period (quiet, not broken)", async () => {
    const { env } = mk(); const r = await dbm.getVisitorFlow(env, "30d");
    assert.equal(r.status, "no_events"); assert.equal(r.reason, "no_page_views_in_period"); assert.equal(r.session_coverage_pct, null);
  });
  await check("page views but ZERO session events => page_views_without_session_events (instrumentation gap)", async () => {
    const { db, env } = mk(); db.prepare("INSERT INTO page_analytics VALUES ('2026-10-24','homepage',50)").run();
    const r = await dbm.getVisitorFlow(env, "30d");
    assert.equal(r.status, "no_events"); assert.equal(r.reason, "page_views_without_session_events"); assert.equal(r.session_coverage_pct, 0);
  });
  await check("a few visits => limited (small sample), real data still returned", async () => {
    const { db, env } = mk(); const base = NOW - 3600;
    db.prepare("INSERT INTO page_analytics VALUES (?, 'homepage', 3)").run(dbm.localDay({}, NOW));
    const i = db.prepare("INSERT INTO page_session_events (session_id, seen_at, page) VALUES (?,?,?)");
    i.run(S("a"), base, "homepage"); i.run(S("a"), base + 20, "services"); i.run(S("b"), base, "homepage");
    const r = await dbm.getVisitorFlow(env, "7d");
    assert.equal(r.status, "limited"); assert.equal(r.visits, 2); assert.equal(r.multi_page_visits, 1);
    assert.deepEqual(r.transitions[0], { from: "homepage", to: "services", visits: 1 });
    assert.equal(r.pages.find((p: any) => p.page === "homepage").entrances, 2);
    assert.equal(r.pages.find((p: any) => p.page === "services").exits, 1);
    assert.equal(r.session_coverage_pct, 100);
  });
  await check(">= 20 visits => ok; coverage is capped at 100% and below 100% when views lack events", async () => {
    const { db, env } = mk(); const base = NOW - 7200;
    db.prepare("INSERT INTO page_analytics VALUES (?, 'homepage', 40)").run(dbm.localDay({}, NOW));
    const i = db.prepare("INSERT INTO page_session_events (session_id, seen_at, page) VALUES (?,?,?)");
    for (let n = 0; n < 20; n++) i.run(n.toString(16).padStart(32, "0"), base + n, "homepage");
    const r = await dbm.getVisitorFlow(env, "7d");
    assert.equal(r.status, "ok"); assert.equal(r.visits, 20); assert.equal(r.session_coverage_pct, 50);
  });
  await check("when the 50,000-event safety cap is reached, the newest events are sampled in chronological order", async () => {
    const { db, env } = mk();
    const insert = db.prepare("INSERT INTO page_session_events (session_id, seen_at, page) VALUES (?, ?, ?)");
    for (let n = 0; n < 50002; n++) {
      insert.run(n.toString(16).padStart(32, "0"), NOW - 50002 + n, n < 2 ? "homepage" : "services");
    }
    db.prepare("INSERT INTO page_analytics VALUES (?, 'homepage', 50002)").run(dbm.localDay({}, NOW));
    const r = await dbm.getVisitorFlow(env, "30d");
    assert.equal(r.events_capped, true);
    assert.equal(r.events_used, 50000);
    assert.equal(r.visits, 50000);
    assert.equal(r.session_coverage_pct, null, "coverage must be unavailable because the event sample is capped");
    assert.ok(r.pages.every((p: any) => p.coverage_pct === null), "per-page coverage must also be unavailable for a capped sample");
    assert.equal(r.entries.some((x: any) => x.page === "homepage"), false, "the two oldest events must be outside the capped sample");
    assert.equal(r.entries.find((x: any) => x.page === "services")?.visits, 50000);
  });
  await check("events outside the window are excluded (previous window / future)", async () => {
    const { db, env } = mk(); db.prepare("INSERT INTO page_session_events (session_id, seen_at, page) VALUES (?,?,'homepage')").run(S("z"), NOW - 40 * 86400);
    assert.equal((await dbm.getVisitorFlow(env, "7d")).visits, 0);
    assert.equal((await dbm.getVisitorFlow(env, "90d")).visits, 1);
  });
  await check("legacy page paths exclude future events and cap the sample at the newest 50,000", async () => {
    const { db, env } = mk();
    const insert = db.prepare("INSERT INTO page_session_events (session_id, seen_at, page) VALUES (?, ?, ?)");
    insert.run(S("f"), NOW + 3600, "contact");
    for (let n = 0; n < 50002; n++) {
      insert.run(n.toString(16).padStart(32, "0"), NOW - 50002 + n, n < 2 ? "homepage" : "services");
    }
    const r = await dbm.getPageFlow(env, 90, 8);
    assert.equal(r.events_capped, true);
    assert.equal(r.events_used, 50000);
    assert.equal(r.paths.find((x: any) => x.path === "homepage"), undefined, "the two oldest events must be outside the capped sample");
    assert.equal(r.paths.find((x: any) => x.path === "services")?.sessions, 50000);
    assert.equal(r.paths.some((x: any) => x.path === "contact"), false, "future-dated events must be excluded");
  });
  await check("legacy page paths preserve insertion order when events share the same second", async () => {
    const { db, env } = mk();
    const session = S("same-second");
    const timestamp = NOW - 120;
    db.prepare("INSERT INTO page_session_events (session_id, seen_at, page) VALUES (?, ?, ?)").run(session, timestamp, "services");
    db.prepare("INSERT INTO page_session_events (session_id, seen_at, page) VALUES (?, ?, ?)").run(session, timestamp, "homepage");
    const r = await dbm.getPageFlow(env, 90, 8);
    assert.deepEqual(r.paths, [{ path: "services → homepage", sessions: 1 }]);
  });
}

console.log("data health");
{
  const db = freshDb(); const d1: any = new SqliteD1(db); const env: any = { DB: { prepare: (s: string) => d1.prepare(s) } };
  await check("empty database: every collector is never received (not 'healthy', not 'failed'); GA4 is not connected", async () => {
    const h = await dbm.getAnalyticsHealth(env);
    for (const k of ["page_views", "sessions", "attribution"]) assert.equal(h.collectors[k].status, "no_data_yet", k);
    assert.equal(h.last_event_at, null); assert.equal(h.ga4.status, "not_connected");
    assert.ok(h.known_gaps.some((g: string) => /No visitor-path/.test(g)));
    assert.ok(h.privacy_exclusions.some((g: string) => /Do Not Track/.test(g)));
  });
  await check("daily page-view health uses local calendar-day age; timestamped collectors keep a 7-day time window", async () => {
    db.prepare("INSERT INTO page_analytics VALUES ('2026-10-18','homepage',9)").run();
    db.prepare("INSERT INTO page_session_events (session_id, seen_at, page) VALUES (?,?,'homepage')").run(S("a"), NOW - 3600);
    db.prepare("INSERT INTO traffic_source_visits (session_id, seen_at, source) VALUES (?,?,'direct_unknown')").run(S("a"), NOW - 8 * 86400);
    const h = await dbm.getAnalyticsHealth(env);
    assert.equal(h.collectors.page_views.status, "quiet", "a last page-view day exactly 7 SAST calendar days ago is quiet");
    assert.equal(h.collectors.sessions.status, "receiving");
    assert.equal(h.collectors.attribution.status, "quiet");
    assert.equal(h.page_views_before_session_tracking, 9);
    assert.equal(h.timezone.label, "UTC+2");
  });
  await check("page-view health remains receiving through the current SAST calendar day", async () => {
    const db2 = freshDb(); const d12: any = new SqliteD1(db2);
    const env2: any = { DB: { prepare: (s: string) => d12.prepare(s) } };
    db2.prepare("INSERT INTO page_analytics VALUES ('2026-10-25','homepage',1)").run();
    const h = await dbm.getAnalyticsHealth(env2);
    assert.equal(h.collectors.page_views.status, "receiving");
  });
  await check("future-dated session and attribution rows are not reported as receiving", async () => {
    const db2 = freshDb(); const d12: any = new SqliteD1(db2);
    const env2: any = { DB: { prepare: (s: string) => d12.prepare(s) } };
    db2.prepare("INSERT INTO page_session_events (session_id, seen_at, page) VALUES (?,?,'homepage')").run(S("f"), NOW + 86400);
    db2.prepare("INSERT INTO traffic_source_visits (session_id, seen_at, source) VALUES (?,?,'direct_unknown')").run(S("f"), NOW + 86400);
    const h = await dbm.getAnalyticsHealth(env2);
    assert.equal(h.collectors.sessions.status, "quiet");
    assert.equal(h.collectors.attribution.status, "quiet");
  });
}

console.log("CORS, validation and authentication");
{
  const env: any = { ALLOWED_ORIGINS: "https://www.boztik.com,https://boztik.com", PUBLIC_ORIGIN: "https://www.boztik.com" };
  const req = (origin: string | null) => new Request("https://deliver-api.boztik.com/api/public/pageview", { method: "OPTIONS", headers: origin ? { Origin: origin } : {} });
  await check("ingest CORS echoes ONLY our own origins with credentials (the sendBeacon preflight fix)", () => {
    const ok = util.corsHeaders(req("https://www.boztik.com"), env, "ingest");
    assert.equal(ok["Access-Control-Allow-Origin"], "https://www.boztik.com"); assert.equal(ok["Access-Control-Allow-Credentials"], "true");
    const bad = util.corsHeaders(req("https://evil.example"), env, "ingest");
    assert.equal(bad["Access-Control-Allow-Origin"], "*"); assert.equal(bad["Access-Control-Allow-Credentials"], undefined);
  });
  await check("admin scope never falls back to a wildcard", () => {
    assert.equal(util.corsHeaders(req("https://evil.example"), env, "admin")["Access-Control-Allow-Origin"], undefined);
  });
  await check("ingest bodies: JSON and text/plain accepted, anything else is 415", () => {
    const r = (type: string) => new Request("https://x.test", { method: "POST", headers: { "Content-Type": type }, body: "{}" });
    util.requireIngestBody(r("application/json")); util.requireIngestBody(r("text/plain;charset=UTF-8"));
    assert.throws(() => util.requireIngestBody(r("application/x-www-form-urlencoded")), /Content-Type/);
  });
  const adminEnv: any = { DB: { prepare: () => ({ bind() { return this; }, async first() { return null; }, async all() { return { results: [] }; } }) }, ALLOWED_ORIGINS: "https://www.boztik.com", AUTH_TOKEN_SALT: "salt-salt-salt-salt" };
  for (const route of ["analytics/visitor-flow", "analytics/health", "analytics/traffic-sources"]) {
    await check(`admin route ${route} rejects unauthenticated requests`, async () => {
      const res = await admin.handleAdmin(new Request(`https://x.test/api/admin/${route}`), route, adminEnv, {});
      assert.equal(res.status, 401);
    });
  }
  await check("public ingest rejects a disallowed Origin with 403", async () => {
    const env2: any = { ...env, PAGE_ANALYTICS_ALLOWED: "1", DB: {} };
    for (const path of ["pageview", "traffic-source"]) {
      const res = await pub.handlePublic(new Request(`https://x.test/api/public/${path}`, { method: "POST", headers: { Origin: "https://evil.example", "Content-Type": "text/plain" }, body: "{}" }), path, env2, {});
      assert.equal(res.status, 403, path);
    }
  });

}

console.log("browser tracker contract (real beacon path)");
{
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  const run = (file: string, { path = "/", dnt = "0", gpc = false, beacon = true, blockCookies = false, cryptoUnavailable = false, malformedCookie = false } = {}) => {
    const sent: Array<{ kind: string; url: string; type: string; body: string }> = [];
    const listeners = new Map<string, (e?: any) => void>();
    class FakeBlob { parts: string[]; opts: { type: string }; constructor(parts: string[], opts: { type: string }) { this.parts = parts; this.opts = opts; } }
    const nav: any = { doNotTrack: dnt, globalPrivacyControl: gpc };
    if (beacon) nav.sendBeacon = (url: string, blob: FakeBlob) => { sent.push({ kind: "beacon", url, type: blob.opts.type, body: blob.parts.join("") }); return true; };
    const store = new Map<string, string>();
    const cookieStore = new Map<string, string>();
    const document: any = {
      readyState: "complete",
      referrer: "",
      addEventListener: (n: string, l: any) => listeners.set(`doc:${n}`, l),
      get cookie() {
        const stored = Array.from(cookieStore.entries()).map(([key, value]) => key + "=" + encodeURIComponent(value));
        if (malformedCookie) stored.push("boztik_anon_session=%E0%A4%A");
        return stored.join("; ");
      },
      set cookie(value: string) {
        const pair = value.split(";")[0];
        const separator = pair.indexOf("=");
        if (separator > 0 && !blockCookies) cookieStore.set(pair.slice(0, separator), decodeURIComponent(pair.slice(separator + 1)));
      },
    };
    const ctx: any = {
      navigator: nav, Blob: FakeBlob, URL, URLSearchParams, Uint8Array, Math, Date, Object, JSON,
      window: { crypto: cryptoUnavailable ? undefined : webcrypto, doNotTrack: dnt, addEventListener: (n: string, l: any) => listeners.set(n, l) },
      document,
      sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
      location: { pathname: path, hostname: "www.boztik.com", protocol: "https:", search: "" },
      fetch: (url: string, o: any) => { sent.push({ kind: "fetch", url, type: o.headers["Content-Type"], body: o.body }); return Promise.resolve({ ok: true }); },
    };
    vm.runInNewContext(read(file), ctx);
    return { sent, listeners, ctx };
  };
  await check("page view + attribution go out as text/plain beacons (no CORS preflight) with an event_id", () => {
    const { sent } = run("../../../js/pageview.js");
    assert.equal(sent.length, 2);
    for (const s of sent) { assert.equal(s.kind, "beacon"); assert.match(s.type, /^text\/plain/); JSON.parse(s.body); }
    const pv = JSON.parse(sent.find(s => s.url.endsWith("/pageview"))!.body);
    assert.equal(pv.page, "homepage"); assert.match(pv.event_id, /^[a-f0-9]{24}$/); assert.match(pv.session_id, /^[a-f0-9]{32}$/);
  });
  await check("blocked session cookies preserve aggregate page views without inventing visitor journeys", () => {
    const { sent } = run("../../../js/pageview.js", { blockCookies: true });
    const pageViews = sent.filter(s => s.url.endsWith("/pageview"));
    assert.equal(pageViews.length, 1, "the page load must still be counted");
    const pv = JSON.parse(pageViews[0].body);
    assert.equal(pv.page, "homepage");
    assert.equal(pv.session_id, undefined, "no synthetic per-load visitor ID should be sent");
    assert.match(pv.event_id, /^[a-f0-9]{24}$/);
    assert.equal(sent.some(s => s.url.endsWith("/traffic-source")), false, "attribution also requires persistent cookies");
  });
  await check("malformed percent-encoded analytics cookies do not stop page-view collection", () => {
    const { sent } = run("../../../js/pageview.js", { malformedCookie: true });
    const pageView = sent.find(s => s.url.endsWith("/pageview"));
    assert.ok(pageView);
    assert.match(JSON.parse(pageView.body).session_id, /^[a-f0-9]{32}$/);
  });
  await check("browsers without Web Crypto count aggregate page views without inventing visitor or event IDs", () => {
    const { sent } = run("../../../js/pageview.js", { cryptoUnavailable: true });
    const pageViews = sent.filter(s => s.url.endsWith("/pageview"));
    assert.equal(pageViews.length, 1);
    const pv = JSON.parse(pageViews[0].body);
    assert.equal(pv.page, "homepage");
    assert.equal(pv.session_id, undefined);
    assert.equal(pv.event_id, undefined);
    assert.equal(sent.some(s => s.url.endsWith("/traffic-source")), false);
  });
  await check("new guide articles and Spotlight applications use current page keys", () => {
    for (const [path, key] of [["/guide-faded-photo-colour-correction.html", "guides"], ["/guide-natural-portrait-retouching.html", "guides"], ["/spotlight/submit/", "spotlight_submit"]] as const) {
      const pv = JSON.parse(run("../../../js/pageview.js", { path }).sent.find(s => s.url.endsWith("/pageview"))!.body);
      assert.equal(pv.page, key, path);
    }
  });
  await check("Learning Hub: catalogue and course landing pages are counted; lessons, exams and learner pages never are", () => {
    for (const [path, key] of [["/learning/", "learning"], ["/learning/index.html", "learning"], ["/learning/courses/practical-ai-productivity/", "learning_course"], ["/learning/courses/data-analysis-spreadsheets/", "learning_course"]] as const) {
      const pv = JSON.parse(run("../../../js/pageview.js", { path }).sent.find(s => s.url.endsWith("/pageview"))!.body);
      assert.equal(pv.page, key, path);
    }
    for (const path of ["/learning/learn/", "/learning/exam/", "/learning/dashboard/", "/learning/resume/", "/learning/thanks/", "/learning/verify/", "/learning/courses/", "/learning/courses/x/y/", "/learning/privacy/"]) {
      assert.equal(run("../../../js/pageview.js", { path }).sent.length, 0, path);
    }
  });
  await check("boztik_action: Learning links are classified, with path-only destinations and the right position", () => {
    const events: any[] = [];
    const click = (pathname: string, href: string, closest: string) => {
      events.length = 0;
      const { listeners, ctx } = run("../../../js/boztik-events.js", { path: pathname });
      ctx.window.gtag = (_e: string, name: string, p: any) => events.push({ name, ...p });
      ctx.location.href = `https://www.boztik.com${pathname}`;
      const a: any = { getAttribute: () => href, closest: (sel: string) => (sel === "a[href]" ? a : sel.includes(closest) ? a : null) };
      listeners.get("doc:click")!({ type: "click", target: { closest: (sel: string) => (sel === "a[href]" ? a : null) } });
      return events[0];
    };
    const hub = click("/", "/learning/", "__none__"); assert.equal(hub.action, "learning_hub"); assert.equal(hub.destination, "/learning/"); assert.equal(hub.page_key, "homepage");
    const frag = click("/", "/learning/#courses", "__none__"); assert.equal(frag.action, "learning_hub"); assert.equal(frag.destination, "/learning/");
    const course = click("/", "/learning/courses/cybersecurity-digital-safety/", "__none__"); assert.equal(course.action, "learning_course"); assert.equal(course.destination, "/learning/courses/cybersecurity-digital-safety/");
    const nav = click("/services.html", "/learning/", ".navbar"); assert.equal(nav.position, "nav"); assert.equal(nav.page_key, "services");
    assert.equal(click("/learning/", "/learning/courses/practical-ai-productivity/", "__none__").page_key, "learning");
    assert.equal(click("/", "/learning/dashboard/", "__none__"), undefined, "private learner pages are never reported");
    for (const e of [hub, frag, course, nav]) assert.ok(!/[?#]/.test(e.destination));
  });
  await check("retired redirect URLs are not counted as separate pages", () => {
    for (const path of ["/discover.html", "/image-inspector.html", "/creative-assistant.html", "/creative-studio.html"]) {
      assert.equal(run("../../../js/pageview.js", { path }).sent.length, 0, path);
    }
  });
  await check("fetch fallback is used only when sendBeacon is unavailable, still text/plain, credentials omitted", () => {
    const { sent } = run("../../../js/pageview.js", { beacon: false });
    assert.ok(sent.length === 2 && sent.every(s => s.kind === "fetch" && /^text\/plain/.test(s.type)));
  });
  for (const [label, o] of [["Do Not Track", { dnt: "1" }], ["Global Privacy Control", { gpc: true }]] as const) {
    await check(`${label} sends nothing from any tracker`, () => {
      assert.equal(run("../../../js/pageview.js", o).sent.length, 0);
    });
  }
  await check("private / unlisted pages send nothing", () => {
    for (const p of ["/privacy.html", "/deliver-v3/dashboard.html", "/deliver-v3/index.html", "/robots.txt"]) assert.equal(run("../../../js/pageview.js", { path: p }).sent.length, 0, p);
  });

}


console.log("Creative Toolkit store-referral analytics");
{
  const db = freshDb(); const d1: any = new SqliteD1(db);
  const env: any = {
    DB: { prepare: (sql: string) => d1.prepare(sql), batch: (s: any[]) => d1.batch(s.map((x: any) => ({ sql: x.sql, params: x.params }))) },
    PAGE_ANALYTICS_ALLOWED: "1", RATE_LIMIT_PUBLIC_PER_MINUTE: "120",
    PUBLIC_ORIGIN: "https://www.boztik.com", ALLOWED_ORIGINS: "https://www.boztik.com,https://boztik.com",
    ANALYTICS_UTC_OFFSET_MINUTES: "120",
  };
  await check("daily aggregate stores browser, store, placement and source without visitor identifiers", async () => {
    await dbm.recordToolkitInstallClick(env, { browser: "chrome", store: "chrome_web_store", placement: "homepage", source: "reddit" });
    await dbm.recordToolkitInstallClick(env, { browser: "chrome", store: "chrome_web_store", placement: "homepage", source: "reddit" });
    await dbm.recordToolkitInstallClick(env, { browser: "brave", store: "chrome_web_store", placement: "creative_toolkit", source: "google" });
    await dbm.recordToolkitInstallClick(env, { browser: "edge", store: "edge_addons", placement: "support", source: "direct" });
    const rows = db.prepare("SELECT * FROM toolkit_install_daily ORDER BY browser").all() as any[];
    assert.equal(rows.length, 3);
    assert.equal(rows.reduce((n, row) => n + row.clicks, 0), 4);
    assert.ok(!("session_id" in rows[0]) && !("event_id" in rows[0]) && !("ip" in rows[0]) && !("user_agent" in rows[0]));
  });
  await check("report returns accurate aggregate breakdowns and a daily series", async () => {
    const r = await dbm.getToolkitInstallSummary(env, "all");
    assert.equal(r.total, 4);
    assert.deepEqual(Object.fromEntries(r.by_browser.map((x: any) => [x.browser, x.clicks])), { chrome: 2, brave: 1, edge: 1 });
    assert.deepEqual(r.by_store.map((x: any) => [x.store, x.clicks]), [["chrome_web_store", 3], ["edge_addons", 1]]);
    assert.deepEqual(Object.fromEntries(r.by_placement.map((x: any) => [x.placement, x.clicks])), { homepage: 2, creative_toolkit: 1, support: 1 });
    assert.equal(r.series.reduce((n: number, x: any) => n + x.clicks, 0), 4);
    assert.equal(r.data_since, "2026-10-25");
  });
  await check("public ingest validates categories and records no raw visitor data", async () => {
    const body = JSON.stringify({ browser: "edge", store: "edge_addons", placement: "about", source: "direct" });
    const good = await pub.handlePublic(new Request("https://api.test/api/public/toolkit-install-click", { method: "POST", headers: { Origin: "https://www.boztik.com", "Content-Type": "text/plain" }, body }), "toolkit-install-click", env, {} as any);
    assert.equal(good.status, 200);
    const bad = await pub.handlePublic(new Request("https://api.test/api/public/toolkit-install-click", { method: "POST", headers: { Origin: "https://www.boztik.com", "Content-Type": "text/plain" }, body: JSON.stringify({ browser: "unknown", store: "edge_addons", placement: "about", source: "direct" }) }), "toolkit-install-click", env, {} as any);
    assert.equal(bad.status, 422);
    const missingOrigin = await pub.handlePublic(new Request("https://api.test/api/public/toolkit-install-click", { method: "POST", headers: { "Content-Type": "text/plain" }, body }), "toolkit-install-click", env, {} as any);
    assert.equal(missingOrigin.status, 403);
    const summary = await dbm.getToolkitInstallSummary(env, "all");
    assert.equal(summary.total, 5);
  });
}


await check("Creative Toolkit referral tracker records a store click with coarse browser and source only", () => {
  const sent: any[] = [];
  const listeners = new Map<string, (e?: any) => void>();
  class FakeBlob { parts: string[]; opts: { type: string }; constructor(parts: string[], opts: { type: string }) { this.parts = parts; this.opts = opts; } }
  const ctx: any = {
    navigator: { userAgent: "Mozilla/5.0 Chrome/130.0.0.0", sendBeacon: (url: string, blob: FakeBlob) => { sent.push({ url, type: blob.opts.type, body: blob.parts.join("") }); return true; } },
    Blob: FakeBlob, URL,
    window: {},
    document: { cookie: "", referrer: "https://www.reddit.com/r/chrome_extensions/", addEventListener: (n: string, l: any) => listeners.set(n, l) },
    location: { pathname: "/creative-toolkit.html", hostname: "www.boztik.com", protocol: "https:" },
    fetch: () => { throw new Error("beacon should be used"); },
  };
  vm.runInNewContext(readFileSync(new URL("../../../js/toolkit-install-analytics.js", import.meta.url), "utf8"), ctx);
  const link = { getAttribute: (name: string) => ({ "data-toolkit-store": "chrome_web_store", "data-toolkit-placement": "creative_toolkit" } as any)[name] ?? null };
  listeners.get("click")!({ type: "click", target: { closest: (selector: string) => selector === "a[data-toolkit-store]" ? link : null } });
  assert.equal(sent.length, 1); assert.match(sent[0].type, /^text\/plain/);
  assert.equal(sent[0].url, "https://deliver-api.boztik.com/api/public/toolkit-install-click");
  assert.deepEqual(JSON.parse(sent[0].body), { browser: "chrome", store: "chrome_web_store", placement: "creative_toolkit", source: "reddit" });
});
await check("Creative Toolkit referral tracker honours opt-out, DNT and GPC", () => {
  for (const opts of [{ cookie: "boztik_analytics_optout=1" }, { dnt: "1" }, { gpc: true }]) {
    const listeners = new Map<string, any>();
    const ctx: any = {
      navigator: { userAgent: "Chrome", doNotTrack: opts.dnt, globalPrivacyControl: opts.gpc },
      window: { doNotTrack: opts.dnt },
      document: { cookie: opts.cookie || "", referrer: "", addEventListener: (n: string, l: any) => listeners.set(n, l) },
      location: { pathname: "/", hostname: "www.boztik.com", protocol: "https:" },
    };
    vm.runInNewContext(readFileSync(new URL("../../../js/toolkit-install-analytics.js", import.meta.url), "utf8"), ctx);
    assert.equal(listeners.size, 0);
  }
});

Date.now = realNow;
console.log(`\nAll ${checks} analytics pipeline checks passed.`);

console.log("all-time trend truncation reports the actual visible window");
{
  const savedNow = Date.now;
  Date.now = () => NOW * 1000;
  const db = freshDb(); const d1: any = new SqliteD1(db);
  const env: any = { DB: { prepare: (sql: string) => d1.prepare(sql), batch: (s: any[]) => d1.batch(s.map((x: any) => ({ sql: x.sql, params: x.params }))) } };
  db.prepare("INSERT INTO page_analytics (day, page, views) VALUES (?, ?, ?)").run("2025-10-01", "homepage", 7);
  db.prepare("INSERT INTO page_analytics (day, page, views) VALUES (?, ?, ?)").run("2026-10-25", "homepage", 3);
  const trend = await dbm.getAnalyticsTrend(env, "all");
  await check("all-time period start matches the oldest displayed bucket after the 366-day cap", () => {
    assert.equal(trend.truncated, true);
    assert.equal(trend.buckets.length, 366);
    assert.equal(trend.period.since, trend.buckets[0].start);
    assert.equal(trend.period.since, "2025-10-25");
    assert.equal(trend.totals.current.website_views, 3);
    assert.equal(trend.coverage.website_views.since, "2025-10-01");
  });
  db.close();
  Date.now = savedNow;
}

