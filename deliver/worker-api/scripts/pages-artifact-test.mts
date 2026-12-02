// Guards the two GitHub Pages deploy rules that otherwise only fail after merging to main
// (see .github/workflows/deploy-pages.yml). Run: tsx scripts/pages-artifact-test.mts
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const LOADER = "pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-3739684241868984";

const urls = [...read("sitemap.xml").matchAll(/<loc>https:\/\/(?:www\.)?boztik\.com(\/[^<]*)<\/loc>/g)].map((m) => m[1]!);
assert.ok(urls.length > 0, "sitemap lists page URLs");

// The Learning Hub is deliberately ad-free.
const missing = urls
  .filter((u) => !u.startsWith("/learning/"))
  .map((u) => (u.endsWith("/") ? `${u}index.html` : /\.[a-z0-9]+$/i.test(u) ? u : `${u}/index.html`).slice(1))
  .filter((file) => !existsSync(join(root, file)) || !read(file).includes(LOADER));
assert.deepEqual(missing, [], "every non-Learning sitemap page exists and carries the AdSense loader");

// llms.txt is public; the filtered artifact must not drop it.
assert.match(read(".github/workflows/deploy-pages.yml"), /\bllms\.txt\b/, "llms.txt is staged for Pages");

console.log(`Pages artifact rules: 2 passed (${urls.length} sitemap URLs)`);
