// Guards the two GitHub Pages deploy rules that otherwise only fail after merging to main
// (see .github/workflows/deploy-pages.yml). Run: tsx scripts/pages-artifact-test.mts
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const LOADER = "pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-3739684241868984";

const urls = [...read("sitemap.xml").matchAll(/<loc>https:\/\/(?:www\.)?boztik\.com(\/[^<]*)<\/loc>/g)].map((m) => m[1]!);
assert.ok(urls.length > 0, "sitemap lists page URLs");

// The Learning Hub and selected non-content pages are deliberately ad-free.
const adFreePages = new Set([
  "privacy.html",
  "terms.html",
  "contact.html",
  "support.html",
  "deliver.html",
  "guides.html",
]);
const files = urls.map((u) => (u.endsWith("/") ? `${u}index.html` : /\.[a-z0-9]+$/i.test(u) ? u : `${u}/index.html`).slice(1));
const missingFiles = files.filter((file) => !existsSync(join(root, file)));
assert.deepEqual(missingFiles, [], "every sitemap page exists");
const missingLoaders = files
  .filter((file) => !file.startsWith("learning/") && !adFreePages.has(file))
  .filter((file) => !read(file).includes(LOADER));
assert.deepEqual(missingLoaders, [], "every ad-eligible non-Learning sitemap page carries the AdSense loader");
const unexpectedLoaders = [...adFreePages].filter((file) => read(file).includes(LOADER));
assert.deepEqual(unexpectedLoaders, [], "non-content pages remain free of the AdSense loader");

// llms.txt is public; the filtered artifact must not drop it.
assert.match(read(".github/workflows/deploy-pages.yml"), /\bllms\.txt\b/, "llms.txt is staged for Pages");

const learningHome = read("learning/index.html");
const premiumHome = read("learning/premium/index.html");
assert.match(learningHome, /All nine Free Learning courses, their assessments and certificates are free/);
assert.match(learningHome, /Premium Learning is separate paid training/);
assert.doesNotMatch(learningHome, /Every course, assessment and certificate is free/);
assert.match(learningHome, /\/learning\/premium\/#course-advanced-cybersecurity-ethical-hacking/);
assert.match(premiumHome, /rel="canonical" href="https:\/\/www\.boztik\.com\/learning\/premium\/"/);
assert.match(read("sitemap.xml"), /https:\/\/www\.boztik\.com\/learning\/premium\//);

async function verifyStagedLearningArtifact(artifactRoot: string) {
  const artifact = path.resolve(artifactRoot);
  assert.ok(existsSync(join(artifact, "learning/index.html")), "staged Learning homepage exists");
  const stagedHome = readFileSync(join(artifact, "learning/index.html"), "utf8");
  const stagedPremium = readFileSync(join(artifact, "learning/premium/index.html"), "utf8");
  const stagedCatalogueScript = readFileSync(join(artifact, "learning/premium/js/catalogue.js"), "utf8");
  const stagedApiHelpers = readFileSync(join(artifact, "learning/premium/js/api-helpers.js"), "utf8");
  const stagedMarketing = JSON.parse(readFileSync(join(artifact, "learning/premium/data/courses.json"), "utf8"));

  assert.match(stagedPremium, /rel="canonical" href="https:\/\/www\.boztik\.com\/learning\/premium\/"/);
  assert.match(stagedHome, /\/learning\/premium\/#course-advanced-cybersecurity-ethical-hacking/);
  assert.match(stagedPremium, /\/learning\/premium\/js\/catalogue\.js/);
  assert.match(stagedCatalogueScript, /from "\.\/api-helpers\.js/);
  assert.match(stagedCatalogueScript, /optional self-guided capstone \(not submitted to or graded by Boztik\)/, "Course 1 preview discloses that the capstone is not graded");
  assert.match(stagedCatalogueScript, /does not certify practical penetration-testing competence/, "Course 1 preview limits the certificate claim to learning and exam achievement");
  assert.match(stagedCatalogueScript, /all 14 mapped learning objectives represented/, "Course 1 exam description matches the objective-aware sampler");
  assert.match(stagedCatalogueScript, /does not affect certificate eligibility/, "Course 1 capstone is not presented as a certificate requirement");

  assert.match(stagedApiHelpers, /from "\.\.\/\.\.\/js\/core\.js/);
  assert.ok(existsSync(join(artifact, "learning/js/core.js")), "Premium catalogue's shared JS dependency is staged");
  assert.ok(existsSync(join(artifact, "learning/learning.css")), "Learning stylesheet is staged");
  assert.ok(existsSync(join(artifact, "styles-premium.css")), "shared premium stylesheet is staged");
  assert.ok(existsSync(join(artifact, "js/site.js")), "shared site navigation script is staged");

  const stagedPremiumRoot = join(artifact, "learning/premium");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = join(dir, entry.name);
      assert.ok(!entry.isSymbolicLink(), `Premium artifact must not contain symlinks: ${absolute}`);
      if (entry.isDirectory()) walk(absolute);
      else if (entry.isFile()) files.push(path.relative(stagedPremiumRoot, absolute).replace(/\\/g, "/"));
      else assert.fail(`Unexpected Premium artifact entry: ${absolute}`);
    }
  };
  walk(stagedPremiumRoot);
  assert.deepEqual(files.sort(), [
    "course/index.html",
    "data/courses.json",
    "exam/exam.css",
    "exam/index.html",
    "index.html",
    "js/api-helpers.js",
    "js/catalogue.js",
    "js/course.js",
    "js/exam-logic.js",
    "js/exam.js",
    "js/learn.js",
    "js/render-blocks.js",
    "js/return.js",
    "learn/index.html",
    "return/index.html",
  ], "only explicitly allowlisted public catalogue files are staged");
  for (const shell of ["course", "learn", "exam", "return"]) {
    const html = readFileSync(join(stagedPremiumRoot, shell, "index.html"), "utf8");
    assert.match(html, /<meta name="robots" content="noindex, nofollow">/, `${shell} app shell stays noindex`);
    assert.match(html, /type="module" src="\/learning\/premium\/js\//, `${shell} app shell loads its client module`);
  }

  const slugs = [
    "advanced-cybersecurity-ethical-hacking",
    "professional-digital-marketing-seo-social-media",
    "practical-ai-business-automation",
  ];
  assert.deepEqual(stagedMarketing.courses.map((course: { slug: string }) => course.slug), slugs);
  const publicFields = new Set(["slug", "title", "category", "level", "summary", "targetLearner", "outcomes", "skills", "modules", "notFor"]);
  for (const course of stagedMarketing.courses) {
    assert.ok(Object.keys(course).every((key) => publicFields.has(key)), `${course.slug} contains only approved marketing fields`);
    assert.ok(course.modules.every((module: unknown) => typeof module === "string"), `${course.slug} exposes module titles only`);
  }
  assert.doesNotMatch(JSON.stringify(stagedMarketing), /"(?:blocks|lessons|questions|correct|answers|workbook[A-Za-z]*)"\s*:/);

  const freeCourseSlugs = [...new Set([...stagedHome.matchAll(/href="\/learning\/courses\/([^/"#?]+)\/"/g)].map((match) => match[1]!))];
  assert.equal(freeCourseSlugs.length, 9, "all nine free course links remain in the staged homepage");

  const server = createServer((request, response) => {
    let pathname: string;
    try { pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname); }
    catch { response.writeHead(400).end(); return; }
    const target = path.resolve(artifact, "." + pathname);
    if (target !== artifact && !target.startsWith(artifact + path.sep)) {
      response.writeHead(403).end();
      return;
    }
    let file = target;
    if (pathname.endsWith("/") || (existsSync(file) && statSync(file).isDirectory())) file = join(file, "index.html");
    if (!existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200).end(request.method === "HEAD" ? undefined : readFileSync(file));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const get = async (url: string, expected: number) => {
    const response = await fetch(new URL(url, baseUrl));
    assert.equal(response.status, expected, `${url} should return HTTP ${expected}`);
    return response.text();
  };
  try {
    await get("/learning/", 200);
    const preview = await get("/learning/premium/#course-advanced-cybersecurity-ethical-hacking", 200);
    assert.match(preview, /id="app"/);
    await get("/learning/premium/data/courses.json", 200);
    await get("/learning/premium/js/catalogue.js", 200);
    await get("/learning/premium/js/api-helpers.js", 200);
    await get("/learning/js/core.js", 200);
    for (const slug of freeCourseSlugs) await get(`/learning/courses/${slug}/`, 200);

    for (const appShell of ["course", "learn", "exam", "return"]) {
      await get(`/learning/premium/${appShell}/`, 200);
    }
    for (const privatePath of [
      "/learning/premium/data/advanced-cybersecurity-ethical-hacking.course.json",
      "/learning/premium/workbooks/advanced-cybersecurity-ethical-hacking.pdf",
      "/learning/premium/exam/questions.json",
    ]) await get(privatePath, 404);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
  console.log(`Staged Learning artifact: homepage, Premium preview, catalogue dependencies, 9 free courses and private-content exclusions passed.`);
}

const artifactArgument = process.argv[2];
if (artifactArgument) await verifyStagedLearningArtifact(artifactArgument);
console.log(`Pages artifact rules passed (${urls.length} sitemap URLs${artifactArgument ? "; staged Learning artifact verified" : ""}).`);
