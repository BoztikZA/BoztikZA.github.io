// Regression tests for the R2 orphan sweep. Runs against the REAL local D1 runtime (workerd, so D1's own SQL
// limits apply) with every migration applied, and an in-memory R2. Never touches a remote database or bucket.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { getPlatformProxy } from "wrangler";
import { sweepOrphans } from "../src/lib/cleanup";
import type { Env } from "../src/types";

const proxy = await getPlatformProxy<Env>({ configPath: "wrangler.toml", persist: false, remoteBindings: false });
const DB = proxy.env.DB;

// Split on ";" at end of statement after stripping comments (no migration uses triggers or ";" inside literals at EOL).
for (const file of readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort()) {
  const sql = readFileSync(`migrations/${file}`, "utf8").replace(/--.*$/gm, "");
  for (const statement of sql.split(/;\s*$/m).map((s) => s.trim()).filter(Boolean)) await DB.prepare(statement).run();
}
// Fixtures only need the key columns to be real.
await DB.prepare("PRAGMA foreign_keys=OFF").run();

/** Insert a row, filling every NOT NULL column that has no default with a harmless value. */
async function insert(table: string, values: Record<string, unknown>) {
  const columns = (await DB.prepare(`PRAGMA table_info(${table})`).all<any>()).results;
  const sql = (await DB.prepare("SELECT sql FROM sqlite_master WHERE name=?").bind(table).first<{ sql: string }>())!.sql;
  const row: Record<string, unknown> = {};
  for (const c of columns) {
    if (c.name in values) row[c.name] = values[c.name];
    else if ((c.notnull || c.pk) && c.dflt_value === null) {
      const check = new RegExp(`\\b${c.name}\\b[^,]*?CHECK\\s*\\(\\s*${c.name}\\s+IN\\s*\\(\\s*'([^']*)'`, "i").exec(sql)?.[1];
      row[c.name] = check ?? (/INT|REAL/i.test(c.type) ? 1 : `${table}-${c.name}-${Math.random()}`);
    }
  }
  const names = Object.keys(row);
  await DB.prepare(`INSERT INTO ${table}(${names.join(",")}) VALUES(${names.map(() => "?").join(",")})`)
    .bind(...names.map((n) => row[n])).run();
}

const P = "a".repeat(20);
const sk = (n: number) => `spotlight/${P}/${String(n).padStart(16, "0")}`;
const referenced = [
  "deliveries/BZ-TEST/file-a", "deliveries/BZ-TEST/pending-b",
  sk(1), sk(2), sk(3), sk(4), sk(5), "discover/cover-1.webp",
];
await insert("delivery_files", { r2_key: referenced[0] });
await insert("pending_uploads", { r2_key: referenced[1] });
await insert("spotlight_profiles", { id: P, image_key: referenced[2], editorial_image_key: referenced[4] });
await insert("spotlight_gallery_images", { profile_id: P, position: 1, image_key: referenced[3] });
await insert("spotlight_weekly", { editorial_image_key: referenced[5], main_image_key: referenced[6] });
await insert("discover_items", { r2_image_key: referenced[7] });

const orphans = ["deliveries/BZ-GONE/orphan", sk(99), "discover/orphan.webp"];
const old = new Date(Date.now() - 2 * 3600_000);
function bucket(extra: { key: string; uploaded: Date }[] = []) {
  const objects = new Map([...referenced, ...orphans].map((key) => [key, { key, size: 1, uploaded: old }]));
  for (const o of extra) objects.set(o.key, { size: 1, ...o });
  const deleted: string[] = [];
  return {
    deleted,
    async list() { return { objects: [...objects.values()], truncated: false }; },
    async delete(key: string) { deleted.push(key); objects.delete(key); },
  };
}

/** Real D1, except statements matching `broken` are swapped for a query that fails inside D1. */
const failingDb = (broken: RegExp) => ({
  prepare: (sql: string) => DB.prepare(broken.test(sql) ? "SELECT r2_key FROM table_that_does_not_exist" : sql),
  batch: (statements: D1PreparedStatement[]) => DB.batch(statements),
});

let passed = 0;
async function test(name: string, fn: () => Promise<void>) { await fn(); passed += 1; console.log(`  ok  ${name}`); }
const run = async (overrides: Partial<Record<keyof Env, unknown>>) => {
  const BUCKET = bucket([{ key: "deliveries/BZ-NEW/in-flight", uploaded: new Date() }, { key: "learning/unmanaged", uploaded: old }]);
  const env = { ...proxy.env, BUCKET, ...overrides } as unknown as Env;
  return { BUCKET, result: sweepOrphans(env) };
};

console.log("\nR2 orphan sweep");
try {
  await test("local D1 rejects more than five compound SELECT terms (the production failure)", async () => {
    const union = (n: number) => Array.from({ length: n }, (_, i) => `SELECT ${i}`).join(" UNION ");
    await DB.prepare(union(5)).all();
    await assert.rejects(() => DB.prepare(union(6)).all(), /too many terms in compound SELECT/);
  });

  await test("deletes only unreferenced objects; every reference source is honoured", async () => {
    const { BUCKET, result } = await run({});
    assert.deepEqual(await result, { deleted: 3, failed: 0 });
    assert.deepEqual([...BUCKET.deleted].sort(), [...orphans].sort());
  });

  for (const [source, pattern] of Object.entries({
    "delivery_files.r2_key": /r2_key FROM delivery_files/,
    "pending_uploads.r2_key": /r2_key FROM pending_uploads/,
    "spotlight_profiles.image_key": /SELECT image_key AS r2_key FROM spotlight_profiles/,
    "spotlight_gallery_images.image_key": /FROM spotlight_gallery_images/,
    "spotlight_profiles.editorial_image_key": /editorial_image_key AS r2_key FROM spotlight_profiles/,
    "spotlight_weekly.editorial_image_key": /editorial_image_key AS r2_key FROM spotlight_weekly/,
    "spotlight_weekly.main_image_key": /main_image_key AS r2_key FROM spotlight_weekly/,
    "discover_items.r2_image_key": /FROM discover_items/,
  })) {
    await test(`a failed ${source} query deletes nothing and names the source`, async () => {
      const logged: string[] = [];
      const original = console.error;
      console.error = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
      try {
        const { BUCKET, result } = await run({ DB: failingDb(pattern) });
        await assert.rejects(() => result, (e: Error) => e.message.includes(source));
        assert.deepEqual(BUCKET.deleted, []);
        assert.ok(logged.some((line) => line.includes(source)), "failing source is logged");
      } finally { console.error = original; }
    });
  }

  await test("a failed batch that cannot be reproduced query-by-query still aborts", async () => {
    const original = console.error; console.error = () => {};
    try {
      const { BUCKET, result } = await run({ DB: { prepare: (s: string) => DB.prepare(s), batch: async () => { throw new Error("D1 overloaded"); } } });
      await assert.rejects(() => result, /D1 overloaded/);
      assert.deepEqual(BUCKET.deleted, []);
    } finally { console.error = original; }
  });

  await test("a short or unsuccessful batch response aborts", async () => {
    for (const reply of [[], Array(8).fill({ success: false, results: [] }), Array(8).fill({ success: true })]) {
      const { BUCKET, result } = await run({ DB: { prepare: (s: string) => DB.prepare(s), batch: async () => reply } });
      await assert.rejects(() => result, /incomplete/);
      assert.deepEqual(BUCKET.deleted, []);
    }
  });

  await test("ORPHAN_SWEEP_DRY_RUN=1 reports candidates and deletes nothing", async () => {
    const lines: string[] = [];
    const original = console.log; console.log = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
    let outcome;
    try {
      const { BUCKET, result } = await run({ ORPHAN_SWEEP_DRY_RUN: "1" });
      outcome = { value: await result, deleted: BUCKET.deleted };
    } finally { console.log = original; }
    assert.deepEqual(outcome.value, { deleted: 0, failed: 0 });
    assert.deepEqual(outcome.deleted, []);
    for (const key of orphans) assert.ok(lines.some((line) => line.includes(key)));
  });

  console.log(`\n${passed} passed, 0 failed\n`);
} finally {
  await proxy.dispose();
}
