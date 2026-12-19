/** Guards the generated-page sitemap dates and the Discover About section against silent regressions. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { editorialHash, openLastmodLedger } from "./lib/sitemap-lastmod.mts";

const root = new URL("../../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
let passed = 0;
const test = (name: string, fn: () => void) => { fn(); passed += 1; console.log("  ok  " + name); };
const dir = mkdtempSync(join(tmpdir(), "lastmod-"));
const file = join(dir, "ledger.json");

test("hash ignores line-ending differences but not content", () => {
  assert.equal(editorialHash("t", "d", "a\r\nb"), editorialHash("t", "d", "a\nb"));
  assert.notEqual(editorialHash("t", "d", "a"), editorialHash("t", "d", "b"));
  assert.notEqual(editorialHash("ab", "c", "x"), editorialHash("a", "bc", "x"));
});
test("a new page is dated today, or by a real seed when one is supplied", () => {
  const a = openLastmodLedger({ file, check: false, today: "2026-12-10" });
  assert.equal(a.resolve("/p/", "T", "D", "body"), "2026-12-10");
  assert.deepEqual(a.finish(), []);
  const seeded = openLastmodLedger({ file: join(dir, "seeded.json"), check: false, today: "2026-12-10", seed: { "/q/": "2026-11-26" } });
  assert.equal(seeded.resolve("/q/", "T", "D", "body"), "2026-11-26");
  seeded.finish();
});
test("unchanged content keeps its recorded date on a later day", () => {
  const later = openLastmodLedger({ file, check: false, today: "2027-01-15" });
  assert.equal(later.resolve("/p/", "T", "D", "body"), "2026-12-10");
  assert.deepEqual(later.finish(), []);
});
test("changed content is stamped with the day of the change", () => {
  const later = openLastmodLedger({ file, check: false, today: "2027-01-15" });
  assert.equal(later.resolve("/p/", "T", "D", "body edited"), "2027-01-15");
  later.finish();
  assert.equal(openLastmodLedger({ file, check: true, today: "2027-02-01" }).resolve("/p/", "T", "D", "body edited"), "2027-01-15");
});
test("check mode flags changed or unrecorded content and never writes the ledger", () => {
  const before = readFileSync(file, "utf8");
  const c = openLastmodLedger({ file, check: true, today: "2027-03-01" });
  c.resolve("/p/", "T", "D", "something else again");
  c.resolve("/new/", "T", "D", "x");
  assert.deepEqual(c.finish(), ["/p/", "/new/"]);
  assert.equal(readFileSync(file, "utf8"), before);
});
test("future or malformed seed dates are rejected", () => {
  assert.throws(() => openLastmodLedger({ file: join(dir, "s2.json"), check: false, today: "2026-12-10", seed: { "/x/": "2027-01-01" } }).resolve("/x/", "T", "D", "b"));
  assert.throws(() => openLastmodLedger({ file: join(dir, "s3.json"), check: false, today: "2026-12-10", seed: { "/x/": "yesterday" } }).resolve("/x/", "T", "D", "b"));
});
test("the Discover About section lives in the generator, so a rebuild cannot remove it", () => {
  assert.match(read("deliver/worker-api/scripts/discover-build.mts"), /dc-about-title/);
  assert.match(read("discover/index.html"), /<h2 id="dc-about-title">About Boztik Discover<\/h2>/);
});
test("every ledger date is a real past date and matches its sitemap entry", () => {
  const ledgerFile = "deliver/worker-api/scripts/data/sitemap-lastmod.json";
  assert.ok(existsSync(new URL(ledgerFile, root)), "ledger file exists");
  const ledger = JSON.parse(read(ledgerFile)) as Record<string, { hash: string; lastmod: string }>;
  const sitemap = read("sitemap.xml");
  const today = new Date().toISOString().slice(0, 10);
  for (const [path, e] of Object.entries(ledger)) {
    assert.match(e.lastmod, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(e.lastmod <= today, `${path} is dated in the future`);
    assert.ok(sitemap.includes(`<loc>https://www.boztik.com${path}</loc><lastmod>${e.lastmod}</lastmod>`), `${path}: sitemap lastmod differs from the ledger`);
  }
});
test("no sitemap date is in the future", () => {
  const today = new Date().toISOString().slice(0, 10);
  for (const m of read("sitemap.xml").matchAll(/<lastmod>([^<]+)<\/lastmod>/g)) assert.ok(m[1]! <= today, `future lastmod ${m[1]}`);
});

test("Learning Hub publisher commits the sitemap lastmod ledger with generated pages", () => {
  const workflow = read(".github/workflows/learning-hub-quality.yml");
  assert.match(workflow, /git add[^\n]*deliver\/worker-api\/scripts\/data\/sitemap-lastmod\.json/);
});

rmSync(dir, { recursive: true, force: true });
console.log(`${passed} passed, 0 failed`);
