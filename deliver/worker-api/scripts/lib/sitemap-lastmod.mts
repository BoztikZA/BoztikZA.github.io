// Page-specific sitemap <lastmod> for the generated pages (Discover and Learning).
//
// A date here means "the editorial content of this page last changed on this day". It is never a deploy date and never a
// shared data-refresh stamp. How it works:
//   - The ledger (scripts/data/sitemap-lastmod.json) stores, per URL path, a hash of the page's editorial content
//     (title + meta description + main body) together with the date that content was recorded.
//   - Same hash  -> keep the recorded date.
//   - New hash   -> the content changed: `build` stamps today (UTC) and records the new hash; `--check` fails so the
//     ledger is committed together with the change.
//   - Navigation, footer, scripts, asset version strings and structured data are NOT part of the hash, so template,
//     analytics or maintenance changes never move a date.
// Bootstrapping: when a path has no ledger entry yet, SITEMAP_LASTMOD_SEED may point at a JSON file of {path: "YYYY-MM-DD"}
// holding dates taken from real history. Without a seed, a new page is dated today.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface LedgerEntry { hash: string; lastmod: string }
type Ledger = Record<string, LedgerEntry>;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const editorialHash = (...parts: string[]) =>
  createHash("sha256").update(parts.map((p) => p.replace(/\r\n/g, "\n")).join("\u0000")).digest("hex").slice(0, 20);

export function openLastmodLedger(opts: { file: string; check: boolean; today?: string; seed?: Record<string, string> }) {
  const today = opts.today ?? process.env.SITEMAP_TODAY ?? new Date().toISOString().slice(0, 10);
  if (!DATE.test(today)) throw new Error(`Invalid date: ${today}`);
  const ledger: Ledger = existsSync(opts.file) ? JSON.parse(readFileSync(opts.file, "utf8")) : {};
  let seed = opts.seed;
  if (!seed && process.env.SITEMAP_LASTMOD_SEED) seed = JSON.parse(readFileSync(process.env.SITEMAP_LASTMOD_SEED, "utf8"));
  const stale: string[] = [];
  let dirty = false;

  return {
    /** Returns the lastmod for a page's editorial content, stamping today only when that content has actually changed. */
    resolve(path: string, title: string, description: string, body: string): string {
      const hash = editorialHash(title, description, body);
      const entry = ledger[path];
      if (entry && entry.hash === hash) return entry.lastmod;
      if (opts.check) { console.error(`sitemap hash mismatch: ${path}; expected ${hash}; recorded ${entry?.hash ?? "missing"}`); stale.push(path); return entry?.lastmod ?? ""; }
      const seeded = !entry ? seed?.[path] : undefined;
      if (seeded !== undefined && (!DATE.test(seeded) || seeded > today)) throw new Error(`Invalid seed date for ${path}: ${seeded}`);
      const lastmod = seeded ?? today;
      ledger[path] = { hash, lastmod };
      dirty = true;
      return lastmod;
    },
    /** Paths whose content changed without a ledger update (check mode). Writes the ledger in build mode. */
    finish(): string[] {
      if (!opts.check && dirty) {
        const sorted = Object.fromEntries(Object.entries(ledger).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
        mkdirSync(dirname(opts.file), { recursive: true });
        writeFileSync(opts.file, JSON.stringify(sorted, null, 2) + "\n");
      }
      return stale;
    },
  };
}
