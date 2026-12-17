// Regression and query-plan test for Discover duplicate detection.
// Uses the real migration set through SqliteD1; no network or production database access.
import assert from "node:assert/strict";
import { SqliteD1 } from "./lib/sqlite-d1.mts";

const db = new SqliteD1();
const insert = db.raw.prepare(`
  INSERT INTO discover_items
    (id, slug, dedupe_key, source_id, source_url, canonical_url, title, category, offer_type, first_seen_at, updated_at)
  VALUES (?, ?, ?, 'manual', ?, ?, ?, 'free-finds', 'free_resource', 1, 1)
`);
const rows = [
  ["dc-00000000000000000001", "item-one", "key-one", "https://example.test/a", "https://example.test/a", "Same title"],
  ["dc-00000000000000000002", "item-two", "key-two", "https://example.test/b", "https://example.test/b", "same title"],
  ["dc-00000000000000000003", "item-three", "key-three", "https://example.test/a?copy=1", "https://example.test/a", "Different title"],
  ["dc-00000000000000000004", "item-four", "key-four", "https://example.test/c", "https://example.test/c", "Unrelated item"],
] as const;
for (const row of rows) insert.run(...row);

const duplicateSql = `
  SELECT d.id,
    (SELECT COUNT(*) FROM discover_items x WHERE x.id<>d.id AND x.canonical_url=d.canonical_url)
    +
    (SELECT COUNT(*) FROM discover_items x WHERE x.id<>d.id AND lower(x.title)=lower(d.title) AND x.canonical_url<>d.canonical_url)
    AS duplicates
  FROM discover_items d WHERE d.id=?
`;
const result = db.raw.prepare(duplicateSql).get("dc-00000000000000000001") as { id: string; duplicates: number };
assert.equal(result.duplicates, 2, "same canonical URL and case-insensitive title matches are counted once per row");

const plan = db.raw.prepare("EXPLAIN QUERY PLAN " + duplicateSql).all("dc-00000000000000000001") as Array<{ detail: string }>;
const details = plan.map((entry) => entry.detail).join("\n");
assert.match(details, /idx_discover_items_canonical/, "canonical URL duplicate lookup uses its existing index");
assert.match(details, /idx_discover_items_title_lower/, "case-insensitive title duplicate lookup uses the new expression index");

console.log("  ok Discover duplicate query preserves matching semantics and uses both indexes");
