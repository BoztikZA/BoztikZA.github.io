// Real-SQL test harness: applies every migration to an in-memory SQLite database (node:sqlite) and exposes the
// small D1 surface the Worker uses (prepare/bind/first/all/run/batch). Shared by the Spotlight 2.0 tests.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";

class Statement {
  args: unknown[] = [];
  constructor(readonly db: TestD1, readonly sql: string) {}
  bind(...args: unknown[]) { this.args = args; return this; }
  async first() { return (this.db.raw.prepare(this.sql).get(...(this.args as never[])) as any) ?? null; }
  async all() { return { results: this.db.raw.prepare(this.sql).all(...(this.args as never[])) as any[] }; }
  async run() { const r = this.db.raw.prepare(this.sql).run(...(this.args as never[])); return { meta: { changes: Number(r.changes) } }; }
}
export class TestD1 {
  raw = new DatabaseSync(":memory:");
  constructor() {
    this.raw.exec("PRAGMA foreign_keys=ON");
    const dir = new URL("../../migrations/", import.meta.url);
    for (const file of readdirSync(dir).filter(n => n.endsWith(".sql")).sort()) this.raw.exec(readFileSync(new URL(file, dir), "utf8"));
  }
  prepare(sql: string) { return new Statement(this, sql); }
  async batch(statements: Statement[]) {
    const results: unknown[] = [];
    this.raw.exec("BEGIN");
    try { for (const s of statements) results.push(await s.run()); this.raw.exec("COMMIT"); return results; }
    catch (error) { this.raw.exec("ROLLBACK"); throw error; }
  }
}
export class Bucket {
  objects = new Map<string, number>();
  fail = new Set<string>();
  async put(key: string, value: Uint8Array | ArrayBuffer) { this.objects.set(key, (value as Uint8Array).byteLength ?? (value as ArrayBuffer).byteLength); }
  async get(key: string) { return this.objects.has(key) ? { body: new Blob(["x"]).stream() } : null; }
  async head(key: string) { return this.objects.has(key) ? { size: this.objects.get(key) } : null; }
  async delete(key: string) { if (this.fail.has(key)) throw new Error("R2 delete failed"); this.objects.delete(key); }
  async list() { return { objects: [...this.objects].map(([key, size]) => ({ key, size, uploaded: new Date() })), truncated: false, cursor: undefined }; }
}

