// Public-site regression checks: analytics coverage, headline text, structured data, image sources and links.
// Static and dependency-free: reads the repository files only.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (f) => readFileSync(join(root, f), "utf8");
let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log("  ok ", name); };

const sitemapFiles = [...read("sitemap.xml").matchAll(/<loc>https:\/\/www\.boztik\.com\/([^<]*)<\/loc>/g)]
  .map(([, p]) => (p === "" || p.endsWith("/") ? p + "index.html" : p));
const guides = readdirSync(root).filter((f) => /^guide-[a-z0-9-]+\.html$/.test(f));

function allHtmlFiles(dir = "") {
  const base = join(root, dir);
  return readdirSync(base, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return [".git", "node_modules", "deliver"].includes(entry.name) ? [] : allHtmlFiles(path);
    return entry.isFile() && entry.name.endsWith(".html") ? [path] : [];
  });
}


/** Runs js/pageview.js against a fake browser and returns the page key it would report. */
function countedAs(pathname) {
  let key = null;
  const context = {
    location: { pathname, search: "", protocol: "https:", hostname: "www.boztik.com" },
    navigator: { sendBeacon: () => true },
    document: { cookie: "", referrer: "", readyState: "complete" },
    window: { addEventListener() {} },
    sessionStorage: { getItem: () => null, setItem() {} },
    Blob: class { constructor(parts) { const b = JSON.parse(parts[0]); if (b.page) key = b.page; } },
    URL, URLSearchParams,
  };
  vm.runInNewContext(read("js/pageview.js"), context);
  return key;
}

/** Runs the GA4 action tracker and returns the events emitted for one eligible link click. */
function trackedActions({ dnt = "0", windowDnt = "0", gpc = false, cookie = "" } = {}) {
  const listeners = new Map();
  const emitted = [];
  const link = { getAttribute: () => "https://www.linkedin.com/company/boztik", closest: () => null };
  const context = {
    location: { pathname: "/", href: "https://www.boztik.com/", hostname: "www.boztik.com" },
    navigator: { doNotTrack: dnt, globalPrivacyControl: gpc },
    document: { cookie, addEventListener: (name, fn) => listeners.set(name, fn) },
    window: { doNotTrack: windowDnt, gtag: (...args) => emitted.push(args) },
    URL,
  };
  vm.runInNewContext(read("js/boztik-events.js"), context);
  const click = listeners.get("click");
  if (click) click({ type: "click", target: { closest: () => link } });
  return emitted;
}

test("GA4 action tracking honours DNT, GPC and the existing browser opt-out", () => {
  for (const options of [{ dnt: "1" }, { windowDnt: "1" }, { gpc: true }, { cookie: "boztik_analytics_optout=1" }]) {
    assert.equal(trackedActions(options).length, 0, JSON.stringify(options));
  }
  assert.equal(trackedActions().length, 1, "ordinary browser should still record an eligible click");
});

test("every guide article is counted as 'guides' by the first-party page counter", () => {
  assert.ok(guides.length >= 19);
  for (const g of guides) assert.equal(countedAs("/" + g), "guides", g);
});
test("guide pages label their current navigation destination as Guides, not Learn", () => {
  const guidePages = ["guides.html", ...guides];
  for (const page of guidePages) {
    const html = read(page);
    assert.match(html, /<a href="guides\.html" aria-current="page">Guides<\/a>/, page + ": current guide navigation should be labelled Guides");
    assert.doesNotMatch(html, /<a href="guides\.html" aria-current="page">Learn<\/a>/, page + ": guide directory must not be confused with the Learning Hub");
  }
});
test("Site-wide navigation labels the Guides library separately from the Learning Hub", () => {
  const pages = [
    "about.html", "terms.html", "support.html", "contact.html",
    "deliver.html", "services.html", "portfolio.html", "privacy.html",
    "creative-toolkit.html",
  ];
  for (const page of pages) {
    const html = read(page);
    assert.match(html, /<a href="guides\.html">Guides<\/a>/, page + ": guides.html must be labelled Guides");
    assert.doesNotMatch(html, /<a href="guides\.html">Learn<\/a>/, page + ": Learn should not point to the Guides library");
  }
});

test("Image resolution guide distinguishes image PPI from printer DPI", () => {
  const page = read("guide-image-resolution-dpi.html");
  assert.match(page, /PPI and DPI are related, but they are not interchangeable/);
  assert.match(page, /DPI<\/dfn> \(dots per inch\) describes how many dots of ink a printer lays down/);
  assert.doesNotMatch(page, /For editing purposes you can treat them as the same thing/i);
  assert.ok(page.includes("helpx.adobe.com/photoshop/desktop/crop-resize-transform/resize-adjust-resolution/printed-image-resolution.html"));
});

test("Guide library reading times match the corresponding article metadata", () => {
  const library = read("guides.html");
  const cards = library.split('<li class="gh-card').slice(1).map((part) => part.split("</li>")[0]);
  const readTime = (html) => html.split("<span>").slice(1).map((part) => part.split("</span>")[0])
    .find((value) => value.endsWith(" min read") && Number.isInteger(Number(value.split(" ")[0])));
  for (const guide of guides) {
    const card = cards.find((body) => body.includes('href="' + guide + '"'));
    assert.ok(card, guide + ": guide should have a library card");
    const cardTime = readTime(card);
    const article = read(guide);
    const meta = article.split('<div class="gd-meta">')[1]?.split("</div>")[0] || "";
    const articleTime = readTime(meta);
    assert.ok(articleTime, guide + ": article reading time should exist");
    assert.equal(cardTime, articleTime, guide + ": library card and article reading times should match");
    const glance = article.split('<aside class="gd-glance"')[1]?.split("</aside>")[0] || "";
    const glanceTime = glance.match(/<dt>Reading time<\/dt>\s*<dd>About (\d+) minutes?<\/dd>/)?.[1] + " min read";
    assert.equal(glanceTime, articleTime, guide + ": at-a-glance and article reading times should match");
  }
});

test("Logo Development guides provide multiple relevant further-reading sources", () => {
  const logoGuides = [
    "guide-logo-design-brief.html",
    "guide-logo-typography.html",
    "guide-logo-variations.html",
  ];
  for (const guide of logoGuides) {
    const article = read(guide);
    const sources = article.split('<aside class="gd-sources"')[1]?.split("</aside>")[0] || "";
    const links = [...sources.matchAll(/<a[^>]+href="https:/g)];
    assert.ok(links.length >= 2, guide + ": further reading should include at least two relevant external sources");
  }
});



test("weekly Spotlight is counted; private learning pages are not", () => {
  assert.equal(countedAs("/spotlight/weekly/"), "spotlight");
  for (const p of ["/learning/exam/", "/learning/dashboard/", "/deliver-v3/dashboard.html"]) assert.equal(countedAs(p), null, p);
});
test("Sitemap excludes client delivery guidance and private delivery routes", () => {
  const urls = [...read("sitemap.xml").matchAll(/<loc>(https:\/\/www\.boztik\.com[^<]*)<\/loc>/g)].map(([, url]) => new URL(url).pathname);
  for (const path of urls) {
    assert.notEqual(path, "/deliver.html", "client delivery guidance should not be promoted through the public sitemap");
    assert.equal(/^\/deliver(?:-v3)?\//.test(path), false, path + " is a private delivery route");
  }
  assert.equal(urls.some((path) => /delivery|deliver/i.test(path)), false, "sitemap should not contain client delivery URLs");
});

test("Spotlight of the Week stays accessible but is noindex while its feature and archive are empty", () => {
  const page = read("spotlight/weekly/index.html");
  assert.match(page, /<meta name="robots" content="noindex,follow">/);
  assert.ok(!page.includes("adsbygoogle.js"), "empty weekly placeholder should not load AdSense");
  assert.ok(!sitemapFiles.includes("spotlight/weekly/index.html"), "empty weekly placeholder must not be in the sitemap");
  assert.match(page, /This week&rsquo;s feature is coming soon/);
});
test("Spotlight of the Week has substantive server-rendered content when no feature is live", () => {
  const page = read("spotlight/weekly/index.html");
  assert.match(page, /This week&rsquo;s feature is coming soon/);
  assert.match(page, /How Spotlight of the Week works/);
  assert.match(page, /How selection works/);
  assert.match(page, /Selection is editorial, limited and never guaranteed/);
  assert.match(page, /Make your application useful/);
  assert.doesNotMatch(page, /Loading this week&rsquo;s feature/);
});
test("Free Finds stays accessible but is noindex until its curated collection has more depth", () => {
  const page = read("discover/free-finds/index.html");
  const generator = read("deliver/worker-api/scripts/discover-build.mts");
  assert.match(page, /<meta name="robots" content="noindex, follow">/);
  assert.ok(!page.includes("adsbygoogle.js"), "noindex landing page should not load AdSense");
  assert.ok(!sitemapFiles.includes("discover/free-finds/index.html"), "noindex category must not be in the sitemap");
  assert.match(generator, /slug: "free-finds", name: "Free Finds", index: false/);
  assert.ok(generator.includes('"/discover/free-finds/"'), "generator must guard the noindex category path");
  assert.match(page, /Free finds worth bookmarking/);
});
test("Free Games pages provide useful server-rendered claim guidance and official store fallbacks", () => {
  const page = read("discover/free-games/index.html");
  const overview = read("discover/index.html");
  for (const phrase of ["What qualifies as a giveaway?", "free weekends", "subscription trials", "Check platform and region", "Verify the final price", "Official sources"]) {
    assert.ok(page.toLowerCase().includes(phrase.toLowerCase()), "Free Games guide should explain " + phrase);
  }
  assert.ok(page.includes("store.epicgames.com/en-US/free-games"));
  assert.ok(page.includes("store.steampowered.com/search/?maxprice=free&amp;specials=1"));
  assert.ok(!page.includes("Loading current listings…"), "indexed Free Games page should not leave a blank loading-only feed");
  for (const phrase of ["permanent game licence", "continued play requires buying the full version", "renewal, cancellation and payment terms", "claim process", "Epic says its free promotions must be claimed"]) {
    assert.ok(page.toLowerCase().includes(phrase.toLowerCase()), "Free Games guide should accurately explain " + phrase);
  }
  assert.ok(page.includes("partner.steamgames.com/doc/marketing/discounts/freetokeep"));
  assert.ok(page.includes("partner.steamgames.com/doc/marketing/discounts/freeweekends"));
  assert.ok(page.includes("epicgames.com/help/c-32735058/c-36403860/a18376734"));
  assert.ok(overview.includes("How to check a free-game offer"));
  assert.ok(overview.includes("Live giveaway cards are checked from current store data"));
  assert.ok(overview.includes("store.epicgames.com/en-US/free-games"));
  assert.ok(overview.includes("store.steampowered.com/search/?maxprice=free&amp;specials=1"));
});

test("Discover API failure links to game stores only on free-game feeds", () => {
  const discover = read("discover/discover.js");
  assert.match(discover, /var gameFeed = kind === "free-now" \|\| target\.getAttribute\("data-category"\) === "free-games"/);
  assert.match(discover, /Live listings are temporarily unavailable\. You can return to the Discover overview for the curated library and other sections\./);
  assert.match(discover, /home\.href = "\/discover\/"/);
  assert.ok(discover.indexOf("if (gameFeed)") < discover.indexOf('a1.href = "https://store.epicgames.com/en-US/free-games"'));
});

test("headlines keep a space between visual line breaks (search engines and screen readers read the text)", () => {
  for (const f of sitemapFiles) {
    for (const [h] of read(f).matchAll(/<h[12]\b[^>]*>[\s\S]*?<\/h[12]>/g)) {
      assert.ok(!/[^\s>]<br\s*\/?>/.test(h), `${f}: ${h}`);
      assert.ok(!/[a-z]<\/span><span\b/i.test(h), `${f}: ${h}`);
    }
  }
});
test("structured data on every sitemap page is valid JSON", () => {
  for (const f of sitemapFiles)
    for (const [, json] of read(f).matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g))
      assert.doesNotThrow(() => JSON.parse(json), f);
});
test("guide breadcrumb structured data matches each visible article and canonical URL", () => {
  for (const g of guides) {
    const html = read(g);
    const canonical = html.split('<link rel="canonical" href="')[1]?.split('"')[0];
    const visible = html.split('<nav aria-label="Breadcrumb"><ol class="gd-crumbs">')[1]?.split("</ol>")[0];
    const current = visible?.split('<li aria-current="page">')[1]?.split("</li>")[0];
    const blocks = html.split('<script type="application/ld+json">').slice(1).map((part) => part.split("</script>")[0]);
    const breadcrumb = blocks.map((json) => JSON.parse(json)).find((data) => data["@type"] === "BreadcrumbList");
    assert.ok(breadcrumb, g + ": breadcrumb structured data should exist");
    const last = breadcrumb.itemListElement.at(-1);
    assert.equal(last.name, current, g + ": final breadcrumb label should match visible article title");
    assert.equal(last.item, canonical, g + ": final breadcrumb URL should match canonical URL");
  }
});
test("Discover API outage fallback keeps game-store links limited to game feeds and gives other feeds a safe route back", () => {
  const source = read("discover/discover.js");
  const fallback = source.split("function unavailable(target, kind) {")[1]?.split("\n  }")[0] || "";
  assert.ok(fallback.includes('home.href = "/discover/"'), "non-game feeds should offer a route back to the Discover overview");
  assert.ok(fallback.includes("state(gameFeed"), "fallback should distinguish game feeds from other categories");
  assert.ok(fallback.includes("Epic Games Store free games") && fallback.includes("Steam specials"), "official store links should remain available for game feeds");
  assert.ok(fallback.includes("if (gameFeed)"), "official store links must be conditional on a game feed");
  assert.ok(!fallback.includes("guidance and resources on this page remain available"), "fallback must not claim resources exist on every category page");
});
test("Individual Discover tool guides include verified workflows and accurate file or account hand-off advice", () => {
  const expectations = {
    gimp: ["Practical workflow", "XCF is GIMP's native project format", "CMYK"],
    krita: ["Practical workflow", "KRA is Krita's native format", "PSD"],
    inkscape: ["Practical workflow", "SVG is Inkscape's native vector format", "convert text to paths"],
    bitwarden: ["Practical workflow", "cannot retrieve or reset a standard personal account's master password", "recovery code"],
    photopea: ["Practical workflow", "opened files stay on the device", "shared or compromised computer"]
  };
  for (const [slug, phrases] of Object.entries(expectations)) {
    const page = read(`discover/item/${slug}/index.html`);
    for (const phrase of phrases) assert.ok(page.toLowerCase().includes(phrase.toLowerCase()), `${slug} guide should include: ${phrase}`);
    assert.match(page, /Files and hand-off/);
    if (slug === "krita") assert.equal(page.toLowerCase().includes("darktable"), false, "held-back tools must not appear in published guide copy");
  }
});

test("Useful Software explains tool selection, raster versus vector work and safe installation", () => {
  const page = read("discover/useful-software/index.html");
  assert.match(page, /Which tool fits the job\?/);
  assert.match(page, /Photo retouching and image composition/);
  assert.match(page, /Digital drawing and painting/);
  assert.match(page, /Logos, icons and scalable illustrations/);
  assert.match(page, /raster editors work with pixels; vector editors work with paths and shapes/i);
  assert.match(page, /Download from the developer's official website/);
  assert.match(page, /Check the licences for fonts, brushes, plug-ins, stock images and templates separately/);
});

test("Free Finds includes a practical browser-editing workflow and file-safety guidance", () => {
  const page = read("discover/free-finds/index.html");
  assert.match(page, /A safer workflow for browser-based editing/);
  assert.match(page, /Check privacy before opening client files/);
  assert.match(page, /Keep a layered project as PSD/);
  assert.match(page, /guide-jpeg-png-tiff\.html/);
  assert.match(page, /guide-layers-and-masks\.html/);
});

test("Deliver page stylesheet markup contains no literal escaped newline", () => {
  assert.equal(read("deliver.html").includes(String.fromCharCode(92) + "n"), false);
});
test("homepage Discover picks time out stalled requests and render from whichever source responds", () => {
  const source = read("js/home-discover-picks.js");
  assert.match(source, /var FETCH_TIMEOUT_MS = 8000/);
  assert.match(source, /Promise\.race\(\[request, timeout\]\)/);
  assert.match(source, /controller\.abort\(\)/);
  assert.match(source, /fetchJson\(API\)\.catch\(function \(\) \{ return null; \}\)/);
  assert.match(source, /fetchJson\(LIBRARY_URL\)\.catch\(function \(\) \{ return null; \}\)/);
  assert.match(source, /if \(!apiData && !libItems\.length\)/);
  assert.match(source, /window\.clearTimeout\(timeoutId\)/);
});

test("homepage Discover highlights keep useful directory links available without live data", () => {
  const homepage = read("index.html");
  const fallback = homepage.split('<div class="home-discover-picks__fallback">')[1]?.split("</div>")[0] || "";
  for (const path of ["/discover/free-games/", "/discover/useful-software/", "/discover/free-finds/"]) {
    assert.ok(fallback.includes('href="' + path + '"'), "server-rendered fallback should link to " + path);
  }
  assert.ok(fallback.includes("Live highlights are loading"));
  const source = read("js/home-discover-picks.js");
  const states = source.split("function fallbackState()")[1]?.split("function imageFor(item)")[0] || "";
  assert.ok(states.includes("temporarily unavailable"));
  assert.ok(states.includes("No active live highlights"));
  assert.equal(states.includes("grid.replaceChildren"), false, "unavailable live data must not erase the useful server-rendered fallback");
});

test("homepage editorial copy explains practical value, source checks and qualification limits", () => {
  const homepage = read("index.html");
  assert.ok(homepage.includes("Start with the task, then compare supported devices, essential features, learning curve, ongoing costs and privacy terms."));
  assert.ok(homepage.includes("approved profiles from independent businesses, makers and creators"));
  assert.ok(homepage.includes("Compare images, review sharpness and compression indicators"));
  assert.ok(homepage.includes("Nine free, self-paced courses"));
  assert.ok(homepage.includes("Certificates are Boztik-issued and non-accredited."));
  assert.ok(homepage.includes("check the details that matter before acting: cost, eligibility, region, expiry, privacy and system requirements."));
  assert.ok(homepage.includes("A listing is a starting point for your own decision, not a blanket endorsement."));
  assert.ok(homepage.includes("Spotlight profiles are reviewed before publication"));
  assert.ok(homepage.includes("make relevant limitations clear"));
});

test("homepage search and social metadata describe the full Boztik offer without version-bound keywords", () => {
  const homepage = read("index.html");
  const title = homepage.match(/<title>(.*?)<\/title>/)?.[1] || "";
  const description = homepage.match(/<meta name="description" content="([^"]+)">/)?.[1] || "";
  const ogTitle = homepage.match(/<meta property="og:title" content="([^"]+)">/)?.[1] || "";
  const ogDescription = homepage.match(/<meta property="og:description" content="([^"]+)">/)?.[1] || "";
  const twitterTitle = homepage.match(/<meta name="twitter:title" content="([^"]+)">/)?.[1] || "";
  const twitterDescription = homepage.match(/<meta name="twitter:description" content="([^"]+)">/)?.[1] || "";
  assert.equal(title, "Boztik | Digital Tools, Creative Services &amp; Premium Learning");
  assert.equal(ogTitle, title);
  assert.equal(twitterTitle, title);
  assert.ok(/curated digital tools/i.test(description));
  assert.ok(/nine free courses/i.test(description));
  assert.ok(/Premium cybersecurity, marketing and AI training/i.test(description));
  assert.ok(/human-led photo editing/i.test(description));
  assert.equal(ogDescription, description);
  assert.equal(twitterDescription, description);
  assert.doesNotMatch(description, /V5\.0\.0|version 5/i);
  const blocks = [...homepage.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(([, json]) => JSON.parse(json));
  const graph = blocks.find((data) => Array.isArray(data["@graph"]));
  const organization = graph?.["@graph"].find((item) => item["@type"] === "Organization");
  assert.ok(organization?.description.includes("human-led photo restoration and editing"));
  assert.ok(organization?.description.includes("reviewed creator and business profiles through Spotlight"));
});

test("homepage distinguishes its four platform destinations from the separate photo-editing service", () => {
  const homepage = read("index.html");
  const paths = homepage.split('<section class="home-paths"')[1]?.split("</section>")[0] || "";
  assert.ok(paths.includes('href="/discover/"'), "Discover should be one of the four platform destinations");
  assert.ok(paths.includes('href="/spotlight/"'), "Spotlight should be one of the four platform destinations");
  assert.ok(paths.includes('href="creative-toolkit.html"'), "Creative Toolkit should be one of the four platform destinations");
  assert.ok(paths.includes('href="/learning/"'), "Learning Hub should be one of the four platform destinations");
  assert.ok(paths.includes('href="services.html"'), "human-led photo editing should have a separate service route");
  assert.ok(paths.includes("four distinct destinations"));
  assert.equal(paths.includes("four practical ways"), false, "the introduction must not mix the service with the four platform destinations");
  const about = homepage.split('<section class="home-about')[1]?.split("</section>")[0] || "";
  assert.ok(about.includes("four distinct destinations"));
  assert.ok(about.includes("offered separately through Creative Services"));
});

test("homepage explains the distinct roles of Discover, practical guides and reviewed profiles", () => {
  const homepage = read("index.html");
  assert.ok(homepage.includes("four distinct destinations"));
  assert.ok(homepage.includes("Discover links to original sources"));
  assert.ok(homepage.includes('href="guides.html"'), "the homepage should link to the practical Guides library");
  assert.ok(homepage.includes("Browse photo editing guides"));
  assert.ok(homepage.includes("Spotlight profiles are reviewed before publication"));
  assert.ok(homepage.includes("Boztik-issued, non-accredited certificates"));
  assert.equal(homepage.includes("Discover highlights resources with source links"), false);
});

test("homepage guide discovery gives visitors specific photo and brand-design paths", () => {
  const homepage = read("index.html");
  assert.ok(homepage.includes("Go beyond today's highlights: choose tools and build skills."));
  assert.ok(homepage.includes("EVERGREEN DISCOVERY &amp; PRACTICAL GUIDES"));
  assert.ok(homepage.includes("The daily highlights above surface timely finds."));
  assert.ok(homepage.includes("Choose software with confidence"));
  assert.ok(homepage.includes("supported devices, essential features, learning curve, ongoing costs and privacy terms"));
  assert.equal(homepage.includes("<h3>Digital finds</h3>"), false, "the evergreen section should not repeat the daily Discover highlights card title");
  assert.ok(homepage.includes("scan and restore old photographs"));
  assert.ok(homepage.includes("remove objects carefully and keep portrait retouching natural"));
  assert.ok(homepage.includes("choose file formats and print resolution"));
  assert.ok(homepage.includes('href="guides.html?category=logo-development"'));
  assert.ok(homepage.includes("Build a more consistent identity"));
  const platformCss = read("homepage-platform.css");
  assert.ok(platformCss.includes(".homepage .home-discover-card--featured {"));
  assert.equal(platformCss.includes("home-discover-card--soon"), false);
  assert.ok(homepage.includes("flexible logo variations"));
  assert.equal(homepage.includes("Good things are easier to find."), false);
  assert.ok(homepage.includes("<h3>Choose software with confidence</h3>"));
  assert.ok(homepage.includes("home-discover-card--featured"));
  assert.equal(homepage.includes("home-discover-card--soon"), false);
  assert.ok(homepage.includes("<h3>Ideas &amp; know-how</h3>"));
  assert.ok(homepage.includes("Browse photo editing guides"));
  assert.ok(homepage.includes("Build a more consistent identity"));
});

test("homepage Learning Hub course summaries match the authoritative course catalogue", () => {
  const homepage = read("index.html");
  const catalogue = JSON.parse(read("learning/data/courses.json"));
  assert.equal(catalogue.courses.length, 9, "homepage course count should match the published catalogue");
  for (const course of catalogue.courses) {
    const card = homepage.match(new RegExp('<a class="home-learning__course"[^>]*data-learning-course="' + course.slug + '"[\\s\\S]*?<em>([^<]+)</em>'));
    assert.ok(card, course.slug + ": homepage should include a course card");
    assert.equal(
      card[1],
      course.modules + " modules · " + course.lessons + " lessons · about " + course.estimatedHours,
      course.slug + ": homepage workload details should match the Learning Hub catalogue"
    );
  }
});

test("homepage service overview distinguishes common photo-editing needs", () => {
  const homepage = read("index.html");
  assert.ok(homepage.includes("Photo restoration addresses damage, fading and colour shifts."));
  assert.ok(homepage.includes("Portrait retouching refines distractions"));
  assert.ok(homepage.includes("object removal rebuilds areas around unwanted elements"));
  assert.ok(homepage.includes("image enhancement improves tone, colour and detail"));
  assert.ok(homepage.includes("how much information it still holds"));
});

test("homepage Creative Toolkit descriptions stay useful beyond a specific release version", () => {
  const homepage = read("index.html");
  assert.ok(homepage.includes("Creative Toolkit is a free browser extension for visual inspection and design analysis."));
  assert.ok(homepage.includes("Explore Creative Toolkit</a>"));
  assert.equal(homepage.includes("Creative Toolkit V5.0.0"), false);
});

test("homepage photo-editing copy explains the brief, feasibility review and pay-what-you-want process", () => {
  const homepage = read("index.html");
  assert.ok(homepage.includes("Send the highest-quality original, describe what should change and what must stay."));
  assert.ok(homepage.includes("review what the file can support"));
  assert.ok(homepage.includes("agree the scope with you before editing"));
  assert.ok(homepage.includes("before deciding what to pay"));
  assert.ok(homepage.includes("The right approach depends on the original file"));
  assert.ok(homepage.includes("how much information it still holds"));
  assert.equal(homepage.includes("have it done properly."), false, "homepage should avoid an unqualified quality promise");
});

test("homepage preloads the actual first showcase WebP image", () => {
  const homepage = read("index.html");
  const hero = homepage.match(/<article class="showcase__slide is-active"[\s\S]*?<picture>[\s\S]*?<source srcset="([^"]+)" type="image\/webp"/);
  const preload = homepage.match(/<link rel="preload" as="image" href="([^"]+)" type="image\/webp" fetchpriority="high">/);
  assert.ok(hero, "first active showcase slide should expose a WebP hero image");
  assert.ok(preload, "homepage should preload its high-priority hero image");
  assert.equal(preload[1], hero[1], "preload must target the actual first hero image");
});
test("local links and image sources on sitemap pages resolve to files", () => {
  for (const f of sitemapFiles) {
    for (const [, url] of read(f).matchAll(/\s(?:href|src|srcset)="([^"]+)"/g)) {
      if (/^([a-z]+:|\/\/|#)/i.test(url)) continue;
      const path = url.split(/[?#]/)[0];
      if (!path) continue;
      let target = normalize(path.startsWith("/") ? path.slice(1) : join(dirname(f), path));
      if (target === "." || target.endsWith("/") || !/\.[a-z0-9]+$/i.test(target)) target = join(target, "index.html");
      assert.ok(existsSync(join(root, target)), `${f} -> ${url}`);
    }
  }
});

test("public sitemap pages do not link to retired Stores routes", () => {
  const retiredRoute = /(?:^|\/)stores(?:\.html)?\/?$/i;
  for (const f of sitemapFiles) {
    for (const [, href] of read(f).matchAll(/\shref="([^"]+)"/g)) {
      if (/^(?:[a-z]+:|\/\/|#)/i.test(href)) continue;
      const path = href.split(/[?#]/)[0];
      assert.equal(retiredRoute.test(path), false, f + " -> " + href);
    }
  }
});
test("all public HTML pages are free of retired Boztik Stores navigation, footer links and storefront references", () => {
  const forbidden = ["nav-store-link", "Boztik Stores", "store-promotion-grid", "js/stores.js", "redbubble.com", "teepublic.com"];
  for (const f of allHtmlFiles()) {
    const html = read(f);
    for (const token of forbidden) assert.equal(html.includes(token), false, `${f} contains ${token}`);
  }
  const retired = read("stores.html");
  assert.ok(retired.includes("name=\"robots\" content=\"noindex,follow\""));
  assert.ok(retired.includes("https://www.boztik.com/"));
  assert.ok(retired.includes("window.location.replace(\"/\")"));
});
test("rotating discovery popup no longer includes the retired Stores promotion", () => {
  const popup = read("deliver-v3/js/spotlight-invitation.js");
  assert.equal(popup.includes('id: "stores"'), false);
  assert.equal(popup.includes("Boztik Stores"), false);
  assert.equal(popup.includes("stores.html"), false);
});

test("premium discovery notifications are site-wide, campaign-aware and protect learner workflows", () => {
  const popup = read("deliver-v3/js/spotlight-invitation.js");
  const site = read("js/site.js");
  for (const token of [
    "featured-today", "TODAY'S FEATURED SPOTLIGHT", "spotlight-weekly",
    "spotlight-join", "Support Boztik", "MAX_PER_WEEK = 5",
    "DISMISS_DAYS = 7", "CLICK_DAYS = 30", "prefers-reduced-motion",
    "google_ads_iframe", "globalPrivacyControl", "aria-modal", "fc-consent-root", "\\/learning\\/learn",
    "\\/learning\\/exam", "\\/learning\\/dashboard", "\\/learning\\/resume",
    "\\/spotlight\\/submit"
  ]) assert.ok(popup.includes(token), "notification system should include " + token);
  assert.ok(site.includes("__boztikDiscoveryNotificationLoader"), "shared site loader should initialise promotions");
  assert.equal(read("index.html").includes("initSpotlightInvitation(null"), false, "homepage must not initialise a duplicate popup");
  assert.equal(read("support.html").includes("initSpotlightInvitation(null"), false, "support page must not initialise a duplicate popup");
  for (const file of ["spotlight/index.html", "spotlight/profile.html", "spotlight/weekly/index.html"]) {
    assert.ok(read(file).includes("/deliver-v3/js/spotlight-invitation.js"), file + " should load the shared promotion module");
  }
  assert.equal(read("spotlight/submit/index.html").includes("/deliver-v3/js/spotlight-invitation.js"), false, "Spotlight application form must remain uninterrupted");
});

test("AdSense loader is absent from legal, contact, support, delivery and guide-directory pages", () => {
  for (const page of ["privacy.html","terms.html","contact.html","support.html","deliver.html","guides.html"]) {
    assert.equal(read(page).includes("pagead.googlesyndication.com/pagead/js/adsbygoogle.js"), false, page + ": this page should not load AdSense");
  }
});
test("site privacy and terms describe the dedicated Learning Hub privacy notice and current payment routes", () => {
  assert.ok(read("privacy.html").includes('href="/learning/privacy/"'), "site-wide Privacy Policy should link to the Learning Hub privacy notice");
  assert.ok(read("terms.html").includes("optional Learning Hub contributions processed through PayPal"), "Terms should identify the current Learning Hub contribution processor");
  assert.ok(read("terms.html").includes("commissioned edits paid through PayPal or Ko-fi"), "Terms should identify the current commissioned-work payment options");
});


test("about page explains the four Boztik platform destinations and separates photo-editing services", () => {
  const about = read("about.html");
  const ecosystem = about.split('<section class="about-ecosystem')[1]?.split("</section>")[0] || "";
  for (const [href, label] of [
    ["/discover/", "Discover"],
    ["/spotlight/", "Spotlight"],
    ["creative-toolkit.html", "Creative Toolkit"],
    ["/learning/", "Learning Hub"]
  ]) {
    assert.ok(ecosystem.includes('href="' + href + '"'), label + " should be included as a platform destination");
    assert.ok(ecosystem.includes("<h3>" + label + "</h3>"), label + " should have a clear destination heading");
  }
  assert.equal(ecosystem.includes('href="deliver.html"'), false, "client delivery should not be presented as a public platform destination");
  assert.ok(ecosystem.includes('href="guides.html"'), "practical guides should remain discoverable as supporting resources");
  assert.ok(ecosystem.includes('href="services.html"'), "photo-editing services should have a separate pathway");
  assert.ok(ecosystem.includes("four platform destinations"));
  assert.ok(ecosystem.includes("Boztik-issued, non-accredited certificates"));
});

test("about page search and social metadata describe Boztik consistently", () => {
  const about = read("about.html");
  const title = about.split("<title>")[1]?.split("</title>")[0] || "";
  const description = about.split('<meta name="description" content="')[1]?.split('"')[0] || "";
  assert.ok(title.includes("About Boztik"));
  assert.ok(about.includes('<meta property="og:title" content="' + title + '">'));
  assert.ok(about.includes('<meta name="twitter:title" content="' + title + '">'));
  assert.ok(about.includes('<meta property="og:description" content="' + description + '">'));
  assert.ok(about.includes('<meta name="twitter:description" content="' + description + '">'));
  assert.ok(description.includes("photo editing"));
  assert.ok(description.includes("browser tools"));
  assert.ok(description.includes("free self-paced learning"));
  assert.ok(about.includes("human-led photo editing, practical browser tools, digital discovery, independent creator profiles, free learning and practical guides"));
});


test("support page explains voluntary tips, agreed commissioned payments and payment checks", () => {
  const support = read("support.html");
  assert.ok(support.includes("Tips are voluntary"));
  assert.ok(support.includes("scope and price have already been agreed"));
  assert.ok(support.includes("Check the details first"));
  assert.ok(support.includes("Know what is included"));
  assert.ok(support.includes("Confirm the amount"));
  assert.ok(support.includes('href="terms.html">Terms of Service</a>'));
  assert.ok(support.includes("Delivery is not automatic"));
  assert.ok(support.includes("What if my payment cannot be matched?"));
  const description = support.match(/<meta name="description" content="([^"]+)">/)?.[1] || "";
  assert.ok(description.includes("optional tips"));
  assert.ok(support.includes('<meta property="og:description" content="' + description + '">'));
  assert.ok(support.includes('<meta name="twitter:description" content="' + description + '">'));
  assert.ok(support.includes('<meta name="twitter:title" content="Support &amp; Payment | Boztik">'));
  assert.doesNotMatch(support, /Found my work through Reddit/);
  assert.doesNotMatch(support, /Looking for something beyond a tip/);
});


test("homepage trust section links to inspectable work, source information, review limits and privacy", () => {
  const homepage = read("index.html");
  const trust = homepage.split('<section class="home-paths home-trust"')[1]?.split("</section>")[0] || "";
  assert.ok(trust.includes('href="portfolio.html"'), "trust section should link to inspectable portfolio examples");
  assert.ok(trust.includes("source images, finished results and notes"), "portfolio evidence should be described accurately");
  assert.ok(trust.includes('href="/discover/"'), "trust section should link to original-source-led Discover");
  assert.ok(trust.includes("Where a link is an affiliate link, it is identified as such."));
  assert.ok(trust.includes("reviewed before publication"));
  assert.ok(trust.includes("not a certification or endorsement"));
  assert.ok(trust.includes("cannot guarantee traffic, enquiries or sales"));
  assert.ok(trust.includes('href="privacy.html"'), "trust section should link to the Privacy Policy");
  assert.ok(trust.includes("certificates are issued by Boztik and are non-accredited"));
  assert.ok(trust.includes('href="terms.html"'));
  assert.ok(trust.includes('href="about.html"'));
  assert.ok(trust.includes('href="contact.html"'));
});

test("homepage Spotlight guidance helps applicants create useful profiles without promising outcomes", () => {
  const homepage = read("index.html");
  const section = homepage.split('<section class="home-spotlight-guidance"')[1]?.split("</section>")[0] || "";
  assert.ok(section.includes("What makes a useful Spotlight profile?"));
  for (const phrase of [
    "Explain what you offer",
    "Show genuine work",
    "Give visitors a next step",
    "own or have permission to share",
    "links work and lead to the right place",
    "Spotlight of the Week",
    "selection is not guaranteed",
    "approval before publication"
  ]) assert.ok(section.includes(phrase), "homepage Spotlight guidance should include: " + phrase);
  assert.ok(section.includes('href="spotlight/submit/"'), "guidance should link to the existing application");
  assert.ok(section.includes("additional editorial answers and consent"));
  assert.ok(homepage.includes("FREE 30-DAY LISTING"));
  assert.ok(homepage.includes("cannot guarantee traffic, enquiries or sales"));
  const css = read("homepage-platform.css");
  assert.match(css, /home-spotlight-guidance__grid/);
  assert.match(css, /@media \(max-width:760px\)/);
});

test("homepage Discover cards preserve editorial context for selected evergreen tools", () => {
  const source = read("js/home-discover-picks.js");
  const picks = JSON.parse(read("discover/data/picks.json"));
  for (const slug of ["gimp", "krita", "inkscape", "bitwarden", "photopea"]) {
    const item = picks.picks.find((pick) => pick.slug === slug);
    assert.ok(item?.why, slug + " should explain why the discovery matters");
    assert.ok(item?.who, slug + " should identify who benefits");
    assert.ok(item?.perspective, slug + " should include an original Boztik perspective");
    assert.ok(item?.next_step, slug + " should give visitors a useful next step");
  }
  assert.match(source, /Boztik's practical take/);
  assert.match(source, /Why it matters/);
  assert.match(source, /Who benefits/);
  assert.match(source, /Boztik's perspective/);
  assert.match(source, /What to do next/);
  assert.match(source, /editorialByKey/);
});




test("homepage Creative Toolkit section presents its core capabilities and local processing", () => {
  const homepage = read("index.html");
  const toolkit = homepage.split('<section id="downloads"')[1]?.split('<section class="home-learning"')[0] || "";
  assert.ok(toolkit.includes('class="hm-toolkit__highlights"'));
  for (const phrase of [
    "Image comparison",
    "Side-by-side, slider and pixel-difference views",
    "Image quality indicators",
    "Sharpness, compression, dimensions and file checks",
    "Colour &amp; contrast checking",
    "WCAG AA/AAA checks",
    "Website design analysis",
    "Sampled colours, typography, spacing and CSS details",
    "Processed locally in your browser"
  ]) {
    assert.ok(toolkit.includes(phrase), "homepage Toolkit section should include: " + phrase);
  }
});

test("homepage Learning Hub explains practical outputs for all nine courses", () => {
  const homepage = read("index.html");
  const learning = homepage.split('<section class="home-learning hm-section"')[1]?.split('<section class="home-services hm-section"')[0] || "";
  const courseIds = [
    "practical-ai-productivity",
    "cybersecurity-digital-safety",
    "data-analysis-spreadsheets",
    "advanced-workplace-productivity",
    "digital-marketing-social-media",
    "project-management-coordination",
    "graphic-design-fundamentals",
    "small-business-entrepreneurship",
    "career-launch-professional-readiness"
  ];
  for (const id of courseIds) {
    const card = learning.match(new RegExp('<a class="home-learning__course"[^>]*data-learning-course="' + id + '"[\\s\\S]*?<\\/a>'))?.[0] || "";
    assert.ok(card, id + " should remain linked from the homepage");
    assert.ok(card.includes('class="home-learning__outcome"'), id + " should explain a practical course outcome");
    assert.ok(card.includes("href="), id + " should retain its course destination");
  }
  assert.ok(learning.includes("applied exercises, knowledge checks and a final project"));
  assert.ok(learning.includes("non-accredited certificate"));
  const learningCss = read("homepage-learning.css");
  assert.match(learningCss, /home-learning__outcome/);
});

test("homepage Discover cards distinguish third-party summaries from Boztik editorial context", () => {
  const source = read("js/home-discover-picks.js");
  assert.match(source, /cleanSourceSummary/);
  assert.match(source, /sourceLabelFor/);
  assert.match(source, /hasEditorialCommentary/);
  assert.match(source, /editorialNoteFor/);
  assert.match(source, /verificationNoteFor/);
  assert.match(source, /home-discover-picks__editorial/);
  assert.match(source, /home-discover-picks__reminder/);
  assert.match(source, /Source & terms check/);
  assert.match(source, /Boztik editorial note/);
  assert.doesNotMatch(source, /Free\/open-source desktop tool/);
  assert.doesNotMatch(source, /optional in-game purchases/);
});

test("Learning Hub presents Premium and Free courses as separate, accurately labelled collections", () => {
  const page = read("learning/index.html");
  const generator = read("deliver/worker-api/scripts/learning-pages.mts");
  const premiumStart = page.indexOf('id="premium-courses"');
  const freeStart = page.indexOf('<section class="lh-section" id="courses">');
  assert.ok(premiumStart > 0 && freeStart > premiumStart, "Premium collection should appear before the separate Free catalogue");
  const premium = page.slice(premiumStart, freeStart);
  for (const [slug, title, outcome] of [
    ["advanced-cybersecurity-ethical-hacking", "Advanced Cybersecurity and Ethical Hacking", "professional security assessment report"],
    ["professional-digital-marketing-seo-social-media", "Professional Digital Marketing, SEO and Social Media", "campaign portfolio"],
    ["practical-ai-business-automation", "Practical AI and Business Automation", "automation prototype"]
  ]) {
    const card = premium.split('data-premium-course="' + slug + '"')[1]?.split("</article>")[0] || "";
    assert.ok(card, slug + " should have a Premium course card");
    assert.ok(card.includes(title), slug + " should use its course title");
    assert.ok(card.toLowerCase().includes(outcome.toLowerCase()), slug + " should state a tangible project outcome");
    assert.ok(card.includes("$5 USD"), slug + " should show the planned price");
    assert.ok(card.includes("lifetime access"), slug + " should explain the planned access term");
  }
  assert.match(premium, /In development · first release/);
  assert.equal((premium.match(/Planned · coming soon/g) || []).length, 2);
  assert.match(premium, /No payment is being requested/);
  assert.match(page, /Every course in this section is free/);
  assert.match(page, /All nine Free Learning courses, their assessments and certificates are free/);
  assert.match(page, /Premium Learning is separate paid training/);
  assert.doesNotMatch(page, /Every course, assessment and certificate is free/);
  assert.match(premium, /Cybersecurity is the first planned release; Digital Marketing and AI Automation are Coming Soon/);
  assert.match(page, /Explore 9 free courses across practical skill areas/);
  assert.match(page, /Free Online Courses &amp; Premium Skills Training \| Boztik Learning/);
  assert.match(generator, /PREMIUM_COURSES\.map\(premiumCard\)/);
  assert.match(generator, /PREMIUM_PRICE_CENTS/);
  assert.doesNotMatch(generator, /PREMIUM_LAUNCH_BUNDLE_PRICE_CENTS|launchBundleCourses|premiumBundlePanel/,
    "the public Learning page generator must not advertise an unapproved bundle");
  assert.doesNotMatch(premium, /LIMITED THREE-COURSE BUNDLE|\$12 USD|Save \$3 USD|launch bundle/i,
    "the public Premium catalogue must not advertise an unapproved bundle");
  assert.match(premium, /Each Premium course is planned at \$5 USD as a one-time payment/);
  assert.match(premium, /Planned · coming soon/);
});

test("every public Premium preview link opens the public catalogue at the course, never the private learner page", () => {
  const PUBLIC_PREVIEW = "/learning/premium/#course-advanced-cybersecurity-ethical-hacking";
  const premiumHrefs = (html) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]).filter((h) => h.startsWith("/learning/premium/"));

  const homepage = read("index.html");
  const homeSection = homepage.slice(homepage.indexOf('<section class="home-premium hm-section"'), homepage.indexOf('<section class="home-learning hm-section"'));
  assert.deepEqual(premiumHrefs(homeSection), [PUBLIC_PREVIEW, PUBLIC_PREVIEW], "homepage: card CTA and section CTA both use the public catalogue");

  const learning = read("learning/index.html");
  const learningSection = learning.slice(learning.indexOf('id="premium-courses"'), learning.indexOf('<section class="lh-section" id="courses">'));
  assert.deepEqual(premiumHrefs(learningSection), [PUBLIC_PREVIEW], "Learning page: only the launched course links to a preview, and it is the public one");

  // The generated page and its generator must agree, so regenerating cannot bring the private link back.
  const generator = read("deliver/worker-api/scripts/learning-pages.mts");
  assert.match(generator, /PREMIUM_PREVIEW_PATH = "\/learning\/premium\/"/);
  assert.match(generator, /\$\{PREMIUM_PREVIEW_PATH\}#course-/);
  assert.doesNotMatch(generator, /learning\/premium\/course\//, "the generator never links to the private learner page");

  // Site-wide: apart from the Premium app itself, no page may send visitors to the private course route.
  const offenders = allHtmlFiles()
    .map((f) => f.replace(/\\/g, "/"))
    .filter((f) => !f.startsWith("learning/premium/")
      && !f.startsWith("_site/learning/premium/")
      && read(f).includes("/learning/premium/course/"));
  assert.deepEqual(offenders, [], "public pages must not link to /learning/premium/course/");
  assert.doesNotMatch(read("sitemap.xml"), /learning\/premium\/(?:course|learn|exam|return)\//, "private learner pages stay out of the sitemap");
  for (const page of ["course", "learn", "exam", "return"]) {
    const shell = read(`learning/premium/${page}/index.html`);
    assert.match(shell, /<meta name="robots" content="noindex, nofollow">/, `private ${page} page stays noindex`);
    assert.match(shell, /nine free, practical courses and separate paid Premium programmes/, `private ${page} page distinguishes Free and Premium`);
  }
});

test("the public Premium catalogue exposes a stable course anchor, the full overview and a gated purchase CTA", () => {
  const page = read("learning/premium/index.html");
  const catalogue = read("learning/premium/js/catalogue.js");
  assert.match(page, /<meta name="robots" content="index, follow">/, "the public catalogue is indexable");
  assert.match(page, /\.lh-premium-target/, "the linked course card has a visible highlight in the Boztik neon green");
  assert.match(page, /8eff3d/i);
  // Stable per-course anchor and navigation to it (cards are built after load, so the script must scroll itself).
  assert.match(catalogue, /courseAnchorId\s*=\s*\(slug\)\s*=>\s*`course-\$\{slug\}`/);
  assert.match(catalogue, /id:\s*courseAnchorId\(c\.slug\)/);
  assert.match(catalogue, /hashchange/);
  assert.match(catalogue, /scrollIntoView/);
  assert.match(catalogue, /\^course-\[a-z0-9-\]\{3,80\}\$/, "only well-formed course anchors are acted on");
  // The overview shows everything a buyer needs.
  for (const heading of ["What you will be able to do", "What is inside", "Skills you will develop", "Who it is for", "Not for"]) assert.ok(catalogue.includes(heading), heading);
  assert.match(catalogue, /lifetime access/);
  assert.match(catalogue, /verified by Boztik's server/);
  // The purchase CTA only exists when checkout is genuinely available; every unavailable state precedes it.
  const owned = catalogue.indexOf("if (owned) action");
  const nonPurchasable = catalogue.indexOf("else if (c.slug !== CYBERSECURITY_COURSE_SLUG)");
  const unpublished = catalogue.indexOf("else if (available === false)");
  const notEnabled = catalogue.indexOf("else if (enabled === false)");
  const readinessUnknown = catalogue.indexOf("else if (available !== true || enabled !== true)");
  const buy = catalogue.indexOf("else action = h(\"button\"");
  assert.ok(owned > 0 && nonPurchasable > owned && unpublished > nonPurchasable && notEnabled > unpublished &&
    readinessUnknown > notEnabled && buy > readinessUnknown, "Buy is the last branch, reached only when published AND enabled");
  // Checkout stays on the existing server-side flow: the browser never reports or grants payment.
  assert.match(catalogue, /api\("POST", "premium\/checkout"/);
  assert.match(catalogue, /window\.location\.assign\(r\.approveUrl\)/);
  assert.doesNotMatch(catalogue, /premium\/purchases|\/verify|entitle|grant/i, "the catalogue never verifies or grants access itself");
  // Visitors without a session never call learner-only endpoints.
  assert.match(catalogue, /api\("GET", "config", undefined, \{ auth: false \}\)/);
  assert.match(catalogue, /api\("GET", "premium\/catalogue", undefined, \{ auth: false \}\)/);
  // Private page: authenticated outline call and no marketing copy of its own.
  const course = read("learning/premium/js/course.js");
  assert.match(course, /api\("GET", `premium\/courses\/\$\{slug\}\/outline`\)/);
  assert.doesNotMatch(course, /courses\.json/);
  assert.match(course, /\/learning\/premium\/#course-/, "the private page offers visitors a way back to the public overview");
});

test("homepage gives Premium courses a substantive showcase without mislabelling the nine Free courses", () => {
  const homepage = read("index.html");
  const premiumStart = homepage.indexOf('<section class="home-premium hm-section"');
  const freeStart = homepage.indexOf('<section class="home-learning hm-section"');
  assert.ok(premiumStart > 0 && freeStart > premiumStart, "Premium showcase should appear before the Free course list");
  const premium = homepage.slice(premiumStart, freeStart);
  for (const slug of [
    "advanced-cybersecurity-ethical-hacking",
    "professional-digital-marketing-seo-social-media",
    "practical-ai-business-automation"
  ]) assert.ok(premium.includes('data-premium-course="' + slug + '"'), slug + " should be discoverable on the homepage");
  assert.match(premium, /authorised approach to security assessment in controlled labs/i);
  assert.match(premium, /keyword map, content calendar/);
  assert.match(premium, /human-review checkpoints/);
  assert.ok((premium.match(/\$5 USD/g) || []).length >= 4, "the showcase should state the course price and lifetime access policy");
  assert.doesNotMatch(premium, /\$12 USD|Save \$3 USD|launch bundle/i, "no unapproved three-course bundle should be advertised");
  assert.match(premium, /Preview only · enrolment closed/);
  assert.match(premium, /planned one-time price · not available to purchase/);
  assert.ok(!premium.includes("Launch pending · $5 USD"), "the old launch-pending badge must not return");
  assert.ok(!premium.includes("Preview Advanced Cybersecurity ($5 USD)"), "the preview CTA must not imply a purchasable price");
  assert.match(premium, /View course preview/);
  assert.match(premium, /Enrolment opens only after the lessons/);
  assert.match(premium, /href="\/learning\/premium\/#course-advanced-cybersecurity-ethical-hacking"/,
    "the preview CTA opens the PUBLIC Premium catalogue at the Cybersecurity course");
  assert.doesNotMatch(premium, /\/learning\/premium\/course\//, "prospects are never sent to the private learner page");
  const free = homepage.slice(freeStart, homepage.indexOf('<section class="home-services hm-section"', freeStart));
  assert.match(free, /9 FREE, SELF-PACED COURSES/);
  assert.match(free, /no course fee/);
  assert.match(free, /Boztik-issued, non-accredited certificate/);
  assert.match(homepage, /nine free courses, Premium cybersecurity, marketing and AI training/);
  const css = read("homepage-learning.css");
  assert.match(css, /home-premium__grid/);
  assert.match(css, /@media\(max-width:640px\)/);
  assert.match(css, /FIRST RELEASE/);
});

console.log(`\n${passed} passed, 0 failed`);
