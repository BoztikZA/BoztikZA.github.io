// Regression and query-plan test for the page-flow analytics query.
// Runs against the complete repository migration chain, including pending production migrations.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";

const bundle = await build({ entryPoints: ["src/lib/db.ts"], bundle: true, platform: "node", format: "esm", write: false });
const dbm = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);
const db = new DatabaseSync(":memory:");
for (const file of readdirSync(new URL("../migrations/", import.meta.url)).filter(name => name.endsWith(".sql")).sort()) {
  db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8"));
}

const insert = db.prepare("INSERT INTO page_session_events (session_id, seen_at, page) VALUES (?, ?, ?)");
insert.run("session-a", 100, "homepage");
insert.run("session-a", 100, "services");
insert.run("session-a", 200, "contact");
insert.run("session-a", 4000, "guides"); // separate visit after the session gap
insert.run("session-b", 150, "homepage");
insert.run("session-b", 250, "tools");

const plan = db.prepare("EXPLAIN QUERY PLAN SELECT session_id, page, seen_at FROM page_session_events WHERE seen_at >= ? ORDER BY seen_at ASC, session_id ASC, page ASC").all(0) as Array<{ detail: string }>;
const details = plan.map(row => row.detail).join("\n");
assert.match(details, /SEARCH page_session_events USING COVERING INDEX idx_page_session_events_flow \(seen_at>\?\)/, "date filter must seek the covering flow index");
assert.doesNotMatch(details, /USE TEMP B-TREE FOR ORDER BY/, "index order should satisfy the query without a sort");

const d1 = {
  prepare(sql: string) {
    let params: unknown[] = [];
    return {
      bind(...values: unknown[]) { params = values; return this; },
      async all() { return { results: db.prepare(sql).all(...params as never[]) }; },
      async first() { return db.prepare(sql).get(...params as never[]) ?? null; },
      async run() { const result = db.prepare(sql).run(...params as never[]); return { meta: { changes: Number(result.changes) } }; }
    };
  }
};
const realNow = Date.now;
Date.now = () => 10_000_000;
try {
  const actual = await dbm.getPageFlow({ DB: d1 }, 30, 8);
  assert.deepEqual(actual.paths, [
    { path: "guides", sessions: 1 },
    { path: "homepage → services → contact", sessions: 1 },
    { path: "homepage → tools", sessions: 1 }
  ]);
  assert.equal(actual.events_used, 6);
  assert.equal(actual.events_capped, false);
} finally {
  Date.now = realNow;
  db.close();
}
console.log("  ok page-flow analytics preserves journey output and reports bounded-query metadata");
