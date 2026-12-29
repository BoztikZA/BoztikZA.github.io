// Generates the static HTML for /learning/ (home, one page per course, and the app shells), plus the sitemap block.
// One template → header, footer, SEO tags and the global disclaimer can never drift between pages.
//   npm run learning:pages           write
//   npm run learning:pages -- --check  fail if committed output is stale (CI)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GLOBAL_DISCLAIMER } from "../src/learning/certificate-pdf.ts";
import { LEARNING_CATEGORIES } from "../src/learning/types.ts";
import { PREMIUM_COURSES, PREMIUM_PRICE_CENTS, PREMIUM_CURRENCY } from "../src/learning/premium/catalogue.ts";
import { LEARNING_RESOURCES } from "./learning-resources.mts";
import { openLastmodLedger } from "./lib/sitemap-lastmod.mts";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "../../..");
const ORIGIN = "https://www.boztik.com";
const check = process.argv.includes("--check");
// Page-specific sitemap dates (and Article dateModified): see scripts/lib/sitemap-lastmod.mts. Never a deploy date.
const lastmods = openLastmodLedger({ file: join(ROOT, "deliver/worker-api/scripts/data/sitemap-lastmod.json"), check });
const V = "20261213b";

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function formatDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return [hours ? `${hours} hr${hours === 1 ? "" : "s"}` : "", remainder ? `${remainder} min` : ""].filter(Boolean).join(" ");
}
// A semantic breadcrumb trail: <nav aria-label="Breadcrumb"><ol>…</ol></nav>, current page marked with
// aria-current="page" and not a link. Visual styling is unchanged (still the .lh-crumbs class).
function crumbs(items: { label: string; href?: string }[]): string {
  const lis = items.map((it, i) => {
    const isLast = i === items.length - 1;
    const inner = it.href && !isLast ? `<a href="${it.href}">${esc(it.label)}</a>` : `<span aria-current="page">${esc(it.label)}</span>`;
    return `<li>${inner}</li>`;
  }).join("");
  return `<nav aria-label="Breadcrumb"><ol class="lh-crumbs">${lis}</ol></nav>`;
}
const catalogue = JSON.parse(readFileSync(join(ROOT, "learning/data/courses.json"), "utf8")).courses as any[];
// Each illustration must match the course's own subject, not just reuse whatever was free. No "computer/productivity"
// or "marketing" illustration exists yet, so these two fall back to the illustration for their own category
// (career-professional-skills / business-entrepreneurship) rather than an unrelated one (ai / data).
const ILLUSTRATION: Record<string, string> = { "practical-ai-productivity": "ai", "cybersecurity-digital-safety": "cyber", "data-analysis-spreadsheets": "data", "advanced-workplace-productivity": "career", "digital-marketing-social-media": "business", "project-management-coordination": "career", "graphic-design-fundamentals": "design", "small-business-entrepreneurship": "business", "career-launch-professional-readiness": "career" };
// One real, non-invented practical outcome per course, taken from that course's own final project brief.
const OUTCOME: Record<string, string> = Object.fromEntries(
  catalogue.map((c) => {
    const full = JSON.parse(readFileSync(join(ROOT, `learning/courses/${c.slug}/course.json`), "utf8"));
    return [c.slug, full.finalProject?.title as string | undefined];
  }).filter(([, title]) => Boolean(title)),
);

const CATEGORY_TEXT: Record<string, { name: string; blurb: string }> = {
  "ai-emerging-technology": { name: "AI & Emerging Technology", blurb: "Use AI tools well, check what they produce and stay ahead of new technology." },
  "cybersecurity-digital-safety": { name: "Cybersecurity & Digital Safety", blurb: "Protect your accounts, devices and information from everyday threats." },
  "data-analytics": { name: "Data & Analytics", blurb: "Turn messy numbers into clear answers using spreadsheets and sound reasoning." },
  "computer-digital-skills": { name: "Computer & Digital Skills", blurb: "Confident everyday computing, from files and email to online tools." },
  "design-creativity": { name: "Design & Creativity", blurb: "Visual thinking, editing and creative craft." },
  "business-entrepreneurship": { name: "Business & Entrepreneurship", blurb: "Start, price, market and run a small business." },
  "programming-development": { name: "Programming & Development", blurb: "Learn to build software, from first principles to real projects." },
  "career-professional-skills": { name: "Career & Professional Skills", blurb: "CVs, interviews, communication and workplace skills." },
};
const COMING_SOON = "Something exciting is on the way! We're developing new learning experiences for this category. New courses will be added soon.";
const PREMIUM_DETAILS: Record<string, { status: "in-development" | "planned"; statusLabel: string; audience: string; focus: string; outcome: string }> = {
  "advanced-cybersecurity-ethical-hacking": {
    status: "in-development", statusLabel: "In development · first release",
    audience: "For learners with foundational IT knowledge who want a disciplined next step into ethical hacking and defensive security practice.",
    focus: "Study authorised testing in controlled labs: scope and permission, asset discovery, web application security, authentication and access control, evidence handling, risk prioritisation, remediation and retesting. Practice only on systems you own or are explicitly authorised to test.",
    outcome: "A professional security assessment report with scoped findings, supporting evidence, risk rationale, remediation actions and retest notes.",
  },
  "professional-digital-marketing-seo-social-media": {
    status: "planned", statusLabel: "Planned · coming soon",
    audience: "For business owners, freelancers, marketers and creators who need a repeatable way to plan campaigns and judge whether the work is producing useful results.",
    focus: "Connect audience research and positioning with search intent, SEO planning, useful content, social channel selection, campaign calendars, calls to action and performance measurement.",
    outcome: "A practical campaign portfolio with an audience profile, keyword map, content calendar, channel plan, sample assets and a performance report.",
  },
  "practical-ai-business-automation": {
    status: "planned", statusLabel: "Planned · coming soon",
    audience: "For operators, freelancers and small teams looking to reduce repetitive administration while keeping people responsible for important decisions.",
    focus: "Map repeatable workflows, select suitable AI and no-code tools, protect sensitive information, design human review and exception handling, test outputs and measure whether automation saves time.",
    outcome: "A documented workflow map, tested automation prototype, human-review checkpoints and a before-and-after time-saved measure.",
  },
};
// Prospective customers preview a course on the PUBLIC Premium catalogue (anchor `#course-<slug>`).
// The private, authenticated learner course page must never be a marketing destination.
const PREMIUM_PREVIEW_PATH = "/learning/premium/";
const premiumCard = (course: typeof PREMIUM_COURSES[number]) => {
  const detail = PREMIUM_DETAILS[course.slug];
  if (!detail) throw new Error(`Missing Premium marketing detail for ${course.slug}`);
  const price = "$" + (PREMIUM_PRICE_CENTS / 100).toFixed(0) + " " + PREMIUM_CURRENCY;
  return `<article class="lh-premium-card" data-premium-course="${esc(course.slug)}">
        <div class="lh-premium-card__top"><span class="lh-premium-label">PREMIUM COURSE</span><span class="lh-premium-status lh-premium-status--${detail.status}">${esc(detail.statusLabel)}</span></div>
        <p class="lh-premium-card__category">${esc(course.category)}</p>
        <h3>${esc(course.title)}</h3>
        <p class="lh-premium-card__summary">${esc(course.summary)}</p>
        <div class="lh-premium-card__detail"><h4>Who it is for</h4><p>${esc(detail.audience)}</p></div>
        <div class="lh-premium-card__detail"><h4>What the course covers</h4><p>${esc(detail.focus)}</p></div>
        <div class="lh-premium-card__outcome"><strong>Practical outcome</strong><p>${esc(detail.outcome)}</p></div>
        <div class="lh-premium-card__price"><strong>${price}</strong><span>planned one-time price · lifetime access after release</span></div>
        ${course.slug === "advanced-cybersecurity-ethical-hacking" ? `<div class="lh-premium-card__actions"><a class="lh-btn lh-btn--primary" href="${PREMIUM_PREVIEW_PATH}#course-${encodeURIComponent(course.slug)}">View course preview</a></div>` : `<p class="lh-premium-card__coming-note">Course details and enrolment will be announced when this programme is ready.</p>`}
      </article>`;
};

interface PageOpts { analytics?: boolean; path: string; title: string; description: string; robots?: "index" | "noindex"; body: string; script?: string; jsonld?: unknown[] | ((lastmod: string) => unknown[]); bodyClass?: string; ogImage?: string; ogType?: "website" | "article"; sitemapPriority?: string; sitemapChangefreq?: string }

const NAV = `<header>
    <nav class="navbar" aria-label="Primary navigation">
      <a href="/index.html" class="logo-area">
        <img src="/learning/assets/img/boztik-mark.png" alt="Boztik logo" width="130" height="120">
        <div><span class="logo-title">BOZTIK</span><span class="logo-subtitle">Discover · Create · Learn · Grow</span></div>
      </a>
      <button class="nav-toggle" type="button" aria-label="Open navigation menu" aria-expanded="false" aria-controls="primary-navigation"><span class="nav-toggle__label">Menu</span><span class="nav-toggle__icon" aria-hidden="true"></span></button>
      <div class="nav-links" id="primary-navigation">
        <a href="/index.html">Home</a>
        <a href="/services.html">Services</a>
        <a href="/portfolio.html">Portfolio</a>
        <a href="/deliver.html">Deliver</a>
        <a href="/creative-toolkit.html">Creative Toolkit</a>
        <a href="/guides.html">Guides</a>
        <a class="nav-learning-link" href="/learning/" aria-label="Boztik Learning Hub" aria-current="page">Learn</a>
        <a href="/discover/">Discover</a>
        <a class="nav-spotlight-link" href="/spotlight/" aria-label="Explore Boztik Spotlight">Spotlight</a>
        <a href="/about.html">About</a>
        <a href="/support.html">Support</a>
        <a href="/contact.html">Contact</a>
      </div>
    </nav>
  </header>`;

const FOOTER = `<footer>
    <img src="/learning/assets/brand/boztik-learning-mark.svg" alt="Boztik Learning" class="footer-logo" width="96" height="96">
    <h3>BOZTIK LEARNING HUB</h3>
    <p>The learning pillar of Boztik: free, practical, independently developed courses. Not formally accredited; certificates record completion or achievement.</p>
    <div class="footer-links">
      <a href="/index.html">Boztik Home</a>
      <a href="/learning/">All courses</a>
      <a href="/learning/resources/">Free learning resources</a>
      <a href="/learning/dashboard/">My learning</a>
      <a href="/learning/verify/">Verify a certificate</a>
      <a href="/creative-toolkit.html">Creative Toolkit</a>
      <a href="/discover/">Discover</a>
      <a href="/spotlight/">Spotlight</a>
      <a href="/services.html">Creative Services</a>
      <a href="/guides.html">Guides</a>
      <a href="/learning/privacy/">Learning privacy</a>
      <a href="/privacy.html">Privacy</a>
      <a href="/terms.html">Terms</a>
      <a href="/contact.html">Contact</a>
    </div>
    <div class="copyright">© 2026 Boztik. All Rights Reserved.</div>
  </footer>`;

function page(o: Omit<PageOpts, "jsonld"> & { jsonld?: unknown[] }): string {
  const canonical = `${ORIGIN}${o.path}`;
  const og = o.ogImage ?? `${ORIGIN}/images/boztik-og.png`;
  const assetVersion = o.path === "/learning/" ? "20261226b" : o.path === "/learning/thanks/" ? "20261213b" : V;
  const index = (o.robots ?? "index") === "index";
  // Keep small generated catalogue statistics readable without changing editorial body hashes.
  const body = o.body
    .replace(`<strong>${catalogue.length}</strong>launch courses`, `<strong>${catalogue.length}</strong> launch courses`)
    .replace(/(\d+) course available/g, (_, count) => `${count} course${count === "1" ? "" : "s"} available`);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <script>document.documentElement.className += ' js';</script>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(o.title)}</title>
  <meta name="description" content="${esc(o.description)}">
  <meta name="robots" content="${index ? "index, follow, max-image-preview:large" : "noindex, nofollow"}">
  <meta name="author" content="Boztik">
  <meta name="theme-color" content="#8eff3d">
  <meta name="referrer" content="no-referrer">
  <link rel="canonical" href="${canonical}">
  <meta property="og:title" content="${esc(o.title)}">
  <meta property="og:description" content="${esc(o.description)}">
  <meta property="og:type" content="${o.ogType ?? "website"}">
  <meta property="og:site_name" content="Boztik">
  <meta property="og:url" content="${canonical}">
  <meta property="og:image" content="${og}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:type" content="image/png">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(o.title)}">
  <meta name="twitter:description" content="${esc(o.description)}">
  <meta name="twitter:image" content="${og}">
  <link rel="icon" type="image/svg+xml" href="/learning/assets/brand/favicon.svg">
  <link rel="icon" type="image/png" sizes="32x32" href="/learning/assets/brand/favicon-32.png">
  <link rel="apple-touch-icon" href="/learning/assets/brand/favicon-180.png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Plus+Jakarta+Sans:wght@600;700;800&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/styles-premium.css?v=20261127a">
  <link rel="stylesheet" href="/learning/learning.css?v=${assetVersion}">
${(o.jsonld ?? []).map((j) => `  <script type="application/ld+json">${JSON.stringify(j).replace(/</g, "\\u003c")}</script>`).join("\n")}
</head>
<body class="lh${o.bodyClass ? " " + o.bodyClass : ""}">
  <a class="lh-skip-link" href="#main-content">Skip to content</a>
  ${NAV}
  <main id="main-content">
${body}
  </main>
  ${FOOTER}
${o.analytics ? `  <script defer src="/js/pageview.js?v=4"></script>\n` : ""}  <script src="/js/site.js?v=20261205-discover"></script>
${o.script ? `  <script type="module" src="${o.script}?v=${assetVersion}"></script>\n` : ""}</body>
</html>
`;
}

const iconSvg = (id: string) => `<svg aria-hidden="true"><use href="/learning/assets/img/icons.svg#i-${id}"/></svg>`;
const disclaimerHtml = `<div class="lh-disclaimer">${GLOBAL_DISCLAIMER.map((p) => `<p>${esc(p)}</p>`).join("")}</div>`;

function card(c: any): string {
  const outcome = OUTCOME[c.slug];
  return `<article class="lh-card" data-course="${c.slug}" data-category="${c.category}" data-search="${esc(`${c.title} ${c.summary} ${CATEGORY_TEXT[c.category]?.name ?? ""}`.toLowerCase())}">
        <img class="lh-card__img" src="/learning/assets/img/course-${ILLUSTRATION[c.slug] ?? "ai"}.svg" alt="" width="800" height="450" loading="lazy">
        <div class="lh-card__body">
          <div class="lh-meta"><span class="lh-chip lh-chip--free">Free</span><span class="lh-chip lh-chip--extensive">Extensive course</span><span class="lh-chip">${esc(c.level)}</span><span class="lh-chip">${esc(c.estimatedHours)}</span></div>
          <h3 class="lh-card__title"><a href="/learning/courses/${c.slug}/">${esc(c.title)}</a></h3>
          <p class="lh-muted">${esc(c.summary)}</p>
          ${outcome ? `<p class="lh-card__outcome"><strong>You'll build:</strong> ${esc(outcome)}</p>` : ""}
          <div data-progress></div>
          <div class="lh-card__foot"><span class="lh-muted">${c.modules} modules · ${c.lessons} lessons</span><a class="lh-btn lh-btn--primary lh-btn--sm" data-cta href="/learning/courses/${c.slug}/">View course</a></div>
        </div>
      </article>`;
}

const pages: { path: string; html: string }[] = [];
const sitemap: { loc: string; priority: string; changefreq: string; lastmod: string }[] = [];
const add = (o: PageOpts) => {
  const indexable = (o.robots ?? "index") === "index";
  const lastmod = indexable ? lastmods.resolve(o.path, o.title, o.description, o.body) : "";
  pages.push({ path: o.path, html: page(typeof o.jsonld === "function" ? { ...o, jsonld: o.jsonld(lastmod) } : o) });
  if (indexable) sitemap.push({ loc: `${ORIGIN}${o.path}`, priority: o.sitemapPriority ?? (o.path === "/learning/" ? "0.8" : "0.7"), changefreq: o.sitemapChangefreq ?? "weekly", lastmod });
};

// ---------------------------------------------------------------------------- Home
const liveCats = new Set(catalogue.map((c) => c.category));
add({
  path: "/learning/",
  title: "Free Online Courses & Premium Skills Training | Boztik Learning",
  description: `Explore ${catalogue.length} free online courses in AI, cybersecurity, data, design, business and career skills, plus separate paid Premium programmes, with Cybersecurity as the first planned release.`,
  script: "/learning/js/home.js",
  analytics: true,
  jsonld: [
    { "@context": "https://schema.org", "@type": "CollectionPage", name: "Boztik Learning Hub", url: `${ORIGIN}/learning/`, description: `${catalogue.length} free, self-paced Boztik courses across ${LEARNING_CATEGORIES.filter((id) => liveCats.has(id)).length} skill categories. Premium Learning is separate paid training, with Cybersecurity as the first planned release and Digital Marketing and AI Automation coming soon.`, isPartOf: { "@type": "WebSite", name: "Boztik", url: `${ORIGIN}/` } },
    { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
      { "@type": "ListItem", position: 1, name: "Boztik", item: `${ORIGIN}/` },
      { "@type": "ListItem", position: 2, name: "Learning Hub", item: `${ORIGIN}/learning/` } ] },
    { "@context": "https://schema.org", "@type": "ItemList", itemListElement: catalogue.map((c, i) => ({ "@type": "ListItem", position: i + 1, url: `${ORIGIN}/learning/courses/${c.slug}/`, name: c.title })) },
  ],
  body: `
    <section class="lh-hero">
      <div class="lh-wrap lh-hero__grid">
        <div>
          ${crumbs([{ label: "Boztik", href: "/index.html" }, { label: "Learning Hub" }])}
          <img src="/learning/assets/brand/boztik-learning-logo-dark.svg" alt="Boztik Learning" width="260" height="64" style="height:52px;width:auto">
          <h1>Free online courses and Premium training for practical skills</h1>
          <p class="lh-lead">Build useful digital, creative and business skills through self-paced lessons, applied exercises and honest assessments. Choose a free course today or explore the upcoming Premium programmes designed around deeper, job-relevant projects.</p>
          <div class="lh-btnrow" style="margin-top:26px"><a class="lh-btn lh-btn--primary" href="#courses">Browse 9 free courses</a><a class="lh-btn" href="#premium-courses">Explore Premium training</a></div>
          <div class="lh-stats"><span><strong>${catalogue.length}</strong> free courses</span><span><strong>$5 USD</strong> planned Premium price per course</span><span><strong>No account</strong> needed for free learning</span></div>
          <p class="lh-trust-note"><a href="#certificates">Free certificates on completion</a> — issued by Boztik after you pass; non-accredited.</p>
        </div>
        <img class="lh-hero__art" src="/learning/assets/img/completion.svg" alt="Steps rising towards a summit flag" width="400" height="220">
      </div>
    </section>
 
    <section class="lh-section lh-premium-section" id="premium-courses" aria-labelledby="premium-courses-title">
      <div class="lh-wrap">
        <span class="lh-eyebrow">Premium learning · Professional development</span>
        <h2 class="bz-section-title" id="premium-courses-title" style="margin:10px 0 8px">Premium courses built around real work</h2>
        <p class="lh-lead lh-premium-intro">Free Learning offers nine free courses. Premium Learning is a separate paid collection in development for learners who want more depth than a short introduction: structured teaching, course-specific workbooks, applied practice, a final knowledge assessment and a clear project outcome. Cybersecurity is the first planned release; Digital Marketing and AI Automation are Coming Soon. Each Premium course is planned at $5 USD as a one-time payment with lifetime access after release.</p>
        <div class="lh-premium-grid">
          ${PREMIUM_COURSES.map(premiumCard).join("\n          ")}
        </div>
        <div class="lh-premium-includes">
          <h3>What a Premium release is being built to include</h3>
          <ul class="lh-outcomes">
            <li>A structured syllabus with detailed lessons and practical examples, not just a collection of links.</li>
            <li>A dedicated workbook with exercises, working templates and space to record decisions and evidence.</li>
            <li>Scenario-based assessment with explanations that test understanding and applied judgement.</li>
            <li>A Boztik-issued, non-accredited certificate after the required assessment is passed.</li>
            <li>Lifetime access to the purchased course after payment is confirmed.</li>
          </ul>
        </div>
        <p class="lh-premium-release-note">Release status is shown on each course. Enrolment will open only when that course's lessons, workbook, assessment and secure learner access have been completed and checked. No payment is being requested for courses marked in development or coming soon.</p>
      </div>
    </section>

    <section class="lh-section" id="learning-support" hidden aria-labelledby="learning-support-title">
      <div class="lh-wrap">
        <div class="lh-panel lh-panel--neon lh-contrib lh-contrib--home">
          <div class="lh-split">
            <div>
              <span class="lh-eyebrow">Keep learning open</span>
              <h2 class="bz-section-title" id="learning-support-title" style="margin:10px 0 12px">Help keep practical learning free for everyone.</h2>
              <p class="lh-contrib__lead">Boztik Learning is free to use. If these courses or resources have been useful, you can optionally help cover hosting, improve existing lessons and develop new courses.</p>
              <p class="lh-contrib__free">All nine Free Learning courses, assessments and certificates stay free. Premium Learning programmes are separate paid courses. Supporting Boztik is never a requirement.</p>
              <p class="lh-contrib__fine">This is a voluntary contribution, not a charitable donation or a purchase. PayPal handles payment securely; Boztik never receives or stores your card details.</p>
            </div>
            <div>
              <h3 class="lh-contrib__choice-title" id="learning-support-choice">Choose an amount (optional)</h3>
              <div class="lh-amounts" id="learning-support-amounts" role="group" aria-labelledby="learning-support-choice">
                <button class="lh-amount" type="button" data-contribution-amount="500" aria-pressed="false"><b>$5</b><small>Supporter</small></button>
                <button class="lh-amount" type="button" data-contribution-amount="1000" aria-pressed="false"><b>$10</b><small>Learning advocate</small></button>
                <button class="lh-amount" type="button" data-contribution-amount="1500" aria-pressed="false"><b>$15</b><small>Course builder</small></button>
                <button class="lh-amount" type="button" data-contribution-amount="2000" aria-pressed="false"><b>$20</b><small>Generous supporter</small></button>
              </div>
              <div class="lh-field">
                <label for="learning-support-custom">Or enter another amount in US dollars</label>
                <input id="learning-support-custom" type="text" inputmode="decimal" autocomplete="off" maxlength="9" placeholder="5 – 500" aria-describedby="learning-support-summary learning-support-error">
              </div>
              <p class="lh-contrib__summary" id="learning-support-summary" aria-live="polite">Choose an amount to continue. Supporting Boztik is entirely optional.</p>
              <p class="lh-error" id="learning-support-error" role="alert"></p>
              <div class="lh-btnrow" style="margin-top:12px">
                <button class="lh-btn lh-btn--primary" id="learning-support-checkout" type="button">Continue securely with PayPal</button>
              </div>
              <p class="lh-contrib__fine">Payments are confirmed by PayPal's secure server notification. A return to this website alone does not count as payment.</p>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="lh-section" id="continue" hidden><div class="lh-wrap"><span class="lh-eyebrow">Welcome back</span><h2 style="margin:10px 0 18px">Continue where you left off</h2><div class="lh-grid lh-grid--3" id="continue-grid"></div></div></section>

    <section class="lh-section" id="courses">
      <div class="lh-wrap">
        <span class="lh-eyebrow">Free online courses</span>
        <h2 class="bz-section-title" style="margin:10px 0 8px">Explore 9 free courses across practical skill areas</h2>
        <p class="lh-lead" style="margin-bottom:24px">Every course in this section is free. Choose a subject, review the course outline and work through guided lessons, knowledge checks and a final assessment. There is no purchase required to enrol, study or earn a Boztik certificate.</p>

        <div class="lh-catnav" id="categories-trust" role="group" aria-label="Filter courses by category">
          <button type="button" class="lh-catnav__btn is-active" data-filter="all" aria-pressed="true">All courses <span class="lh-catnav__count">${catalogue.length}</span></button>
          ${LEARNING_CATEGORIES.filter((id) => liveCats.has(id)).map((id) => {
            const count = catalogue.filter((c) => c.category === id).length;
            return `<button type="button" class="lh-catnav__btn" data-filter="${id}" aria-pressed="false">${iconSvg(id)}${esc(CATEGORY_TEXT[id]!.name)} <span class="lh-catnav__count">${count}</span></button>`;
          }).join("\n          ")}
        </div>

        <div class="lh-field lh-search">
          <label for="course-search">Search courses</label>
          <input id="course-search" type="search" autocomplete="off" placeholder="Try “spreadsheets”, “branding”, “AI”…">
        </div>
        <div class="lh-catnav__status">
          <p id="course-results-count" class="lh-muted" role="status" aria-live="polite">Showing all ${catalogue.length} courses</p>
          <button type="button" id="course-filter-reset" class="lh-btn lh-btn--sm lh-btn--quiet" hidden>Clear filters</button>
        </div>

        <div id="course-catalogue">
          ${LEARNING_CATEGORIES.filter((id) => liveCats.has(id)).map((id) => {
            const inCat = catalogue.filter((c) => c.category === id);
            const t = CATEGORY_TEXT[id]!;
            return `<div class="lh-catgroup" data-category-group="${id}">
            <div class="lh-cathead"><span class="lh-cat__icon">${iconSvg(id)}</span><div><h3>${esc(t.name)}</h3><p class="lh-muted">${esc(t.blurb)} · ${inCat.length} course${inCat.length === 1 ? "" : "s"}</p></div></div>
            <div class="lh-grid lh-grid--3">
          ${inCat.map(card).join("\n          ")}
            </div>
          </div>`;
          }).join("\n          ")}
        </div>
        <p id="course-empty" class="lh-muted lh-empty" hidden>No courses match your search. <button type="button" id="course-empty-reset" class="lh-text-link">Clear filters</button> to see every course.</p>
      </div>
    </section>

    <section class="lh-section lh-resource-feature" id="resources" style="padding-top:0">
      <div class="lh-wrap">
        <span class="lh-eyebrow">Free learning resources</span>
        <h2 style="margin:10px 0 8px">Practical answers before you enrol</h2>
        <p class="lh-lead" style="margin-bottom:24px">Explore straightforward guides on AI, online safety, spreadsheets, graphic design, business and career development. Each guide is free and points to a relevant course when you are ready to go deeper.</p>
        <div class="lh-grid lh-grid--3">
          ${LEARNING_RESOURCES.slice(0, 3).map((r) => `<article class="lh-resource-card"><span class="lh-chip">${esc(r.category)}</span><h3><a href="/learning/resources/${r.slug}/">${esc(r.title)}</a></h3><p class="lh-muted">${esc(r.excerpt)}</p><a class="lh-text-link" href="/learning/resources/${r.slug}/">Read guide <span aria-hidden="true">→</span></a></article>`).join("\n          ")}
        </div>
        <p style="margin-top:20px"><a class="lh-btn" href="/learning/resources/">Browse all free learning resources</a></p>
      </div>
    </section>

    <section class="lh-section" id="learner-voices" hidden aria-labelledby="learner-voices-title">
      <div class="lh-wrap">
        <span class="lh-eyebrow">Learner voices</span>
        <h2 class="bz-section-title" id="learner-voices-title" style="margin:10px 0 8px">What learners are saying</h2>
        <p class="lh-lead" id="learner-voices-summary" style="margin-bottom:24px">Feedback from learners who have completed a Boztik course. Reviews are voluntary and appear only after the learner gives permission and Boztik moderates the submission.</p>
        <div class="lh-grid lh-grid--2" id="learner-voices-list" aria-live="polite"></div>
      </div>
    </section>

    <section class="lh-section" id="course-ideas" hidden style="padding-top:0">
      <div class="lh-wrap lh-split">
        <div>
          <span class="lh-eyebrow">Help shape what comes next</span>
          <h2 class="bz-section-title" style="margin:10px 0 12px">What would you like to learn?</h2>
          <p class="lh-muted">Have a practical skill, subject or course idea in mind? Tell us what would be useful. Suggestions are sent privately to the Boztik Learning team and are kept separate from public learner reviews and testimonials.</p>
          <p class="lh-muted" style="margin-top:12px">We consider suggestions when planning future courses. Sending an idea does not guarantee that a course will be created or that we can reply individually.</p>
        </div>
        <form id="course-idea-form" class="lh-panel" style="display:grid;gap:14px">
          <div class="lh-field">
            <label for="course-idea">Course or topic you would like to see</label>
            <input id="course-idea" name="suggestion" type="text" minlength="3" maxlength="100" required placeholder="e.g. Excel dashboards for small businesses">
          </div>
          <div class="lh-field">
            <label for="course-idea-category">Category (optional)</label>
            <select id="course-idea-category" name="category">
              <option value="">Choose a category</option>
              ${LEARNING_CATEGORIES.map((id) => `<option value="${esc(id)}">${esc(CATEGORY_TEXT[id]!.name)}</option>`).join("")}
            </select>
          </div>
          <div class="lh-field">
            <label for="course-idea-reason">What would you want to learn? (optional)</label>
            <textarea id="course-idea-reason" name="reason" rows="3" maxlength="500" placeholder="A sentence or two about the skills or practical problem this course should cover."></textarea>
          </div>
          <div class="lh-sr" aria-hidden="true"><label for="course-idea-website">Leave this field empty</label><input id="course-idea-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
          <p id="course-idea-status" class="lh-muted" role="status" aria-live="polite"></p>
          <button class="lh-btn lh-btn--primary" type="submit">Send course idea</button>
          <p class="lh-contrib__fine">Please do not include private, sensitive or confidential information.</p>
        </form>
      </div>
    </section>

    <section class="lh-section" style="background:var(--lh-panel,#0b110d);border-block:1px solid rgba(246,255,244,.1)">
      <div class="lh-wrap">
        <span class="lh-eyebrow">How it works</span>
        <h2 class="bz-section-title" style="margin:10px 0 24px">Four steps, no account</h2>
        <ol class="lh-steps lh-steps--row">
          <li><h3>Pick a course</h3><p class="lh-muted">Read the outline first. Enrol with your name — email and country are optional. Some intermediate assessments require a verified email.</p></li>
          <li><h3>Learn at your pace</h3><p class="lh-muted">Short lessons with examples, exercises and knowledge checks. Progress saves on our server.</p></li>
          <li><h3>Pass the assessment</h3><p class="lh-muted">Marked on our server. Review your feedback and use any remaining attempts.</p></li>
          <li><h3>Claim your certificate</h3><p class="lh-muted">A print-ready PDF with a unique ID that anyone can verify.</p></li>
        </ol>
      </div>
    </section>

    <section class="lh-section" id="certificates">
      <div class="lh-wrap lh-split">
        <div>
          <span class="lh-eyebrow">Certificates</span>
          <h2 class="bz-section-title" style="margin:10px 0 14px">A certificate you actually earn</h2>
          <p class="lh-muted">Pass the assessment and you can claim a Boztik certificate showing your name, course, completion date, score and pass mark, with a unique ID and public verification page. Certificate wording varies by course.</p>
          <ul class="lh-outcomes" style="margin:18px 0;grid-template-columns:1fr">
            <li>Printed and downloadable as a PDF</li>
            <li>Anyone can verify it by ID — and it shows only what you consent to share</li>
            <li>Free Learning course certificates are never locked behind a payment</li>
          </ul>
          <div class="lh-note lh-note--warn"><strong>Please read: </strong>Boztik courses are independently developed and not formally accredited. Certificates are certificates of completion or achievement, not academic qualifications or professional certifications.</div>
        </div>
        <div class="lh-panel lh-panel--neon">
          <h3 style="margin-bottom:12px">Boztik Learning disclaimer</h3>
          ${disclaimerHtml}
        </div>
      </div>
    </section>

    <section class="lh-section" style="padding-top:0">
      <div class="lh-wrap lh-split">
        <div class="lh-panel">
          <span class="lh-eyebrow">Free Learning courses</span>
          <h2 style="margin:10px 0 12px">Learn for free. Support if you like.</h2>
          <p class="lh-muted">All nine Free Learning courses, their assessments and certificates are free. Premium Learning is separate paid training. After you pass a Free Learning course you will see an optional way to contribute — $5, $10, $15, $20 or an amount of your choice — to help maintain the Learning Hub and develop new courses. It is entirely voluntary, never required, and has no effect on your result or certificate. These are not charitable donations.</p>
        </div>
        <div class="lh-panel lh-faq">
          <h3 style="margin-bottom:12px">Good to know</h3>
          <details><summary>Do I need an account?</summary><p>No. You get a private link that saves your progress. Anyone with that link can open your session, so keep it safe. <a href="/learning/privacy/">How private links work</a>.</p></details>
          <details><summary>Can I learn on my phone?</summary><p>Yes. Every page is built for phones first, and you can pick up on another device with your private link.</p></details>
          <details><summary>What if I fail the assessment?</summary><p>Review the lessons and try again. Retakes are allowed, with a fresh question order each time.</p></details>
          <details><summary>Looking for photo editing help?</summary><p>Our free <a href="/guides.html">photo editing and restoration guides</a> are still available.</p></details>
        </div>
      </div>
    </section>`,
});

// The Premium catalogue is a separately maintained public static page. Include it in
// the sitemap while keeping its private learner shells out of the generated page list.
const premiumMarketingCourses = JSON.parse(readFileSync(join(ROOT, "learning/premium/data/courses.json"), "utf8")).courses;
const premiumCataloguePath = "/learning/premium/";
const premiumCatalogueDescription = "Public previews for paid Premium Learning programmes. Cybersecurity is the first planned release; Digital Marketing and AI Automation are coming soon.";
sitemap.push({
  loc: `${ORIGIN}${premiumCataloguePath}`,
  priority: "0.7",
  changefreq: "monthly",
  lastmod: lastmods.resolve(premiumCataloguePath, "Premium courses — Boztik Learning", premiumCatalogueDescription, JSON.stringify(premiumMarketingCourses)),
});

// ---------------------------------------------------------------------------- Course pages
for (const c of catalogue) {
  const course = JSON.parse(readFileSync(join(ROOT, `learning/courses/${c.slug}/course.json`), "utf8"));
  const guidedLessonTime = formatDuration(c.minutes);
  const estimate = String(c.estimatedHours).match(/(\d+(?:\.\d+)?)\s*(?:–|-|to)\s*(\d+(?:\.\d+)?)\s*hours?/i);
  const minimumHours = estimate ? Number(estimate[1]) : Math.ceil(c.minutes / 60);
  const isoMinutes = `PT${Math.floor(minimumHours)}H${Math.round((minimumHours % 1) * 60)}M`;
  add({
    path: `/learning/courses/${c.slug}/`,
    title: `${c.title} | Boztik Learning`,
    description: c.summary,
    script: "/learning/js/course.js",
    analytics: true,
    // A real, properly sized (1200x630) PNG social preview — not the raw course illustration SVG, which most
    // social platforms (Facebook, X/Twitter, LinkedIn) won't render reliably as an og:image.
    ogImage: `${ORIGIN}/learning/assets/img/social/course-${ILLUSTRATION[c.slug] ?? "ai"}-og.png`,
    jsonld: [
      {
        "@context": "https://schema.org", "@type": "Course", name: c.title, description: course.description, url: `${ORIGIN}/learning/courses/${c.slug}/`,
        provider: { "@type": "Organization", name: "Boztik", url: ORIGIN }, isAccessibleForFree: true, educationalLevel: c.level, inLanguage: "en",
        timeRequired: isoMinutes, teaches: course.outcomes,
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD", category: "Free" },
        hasCourseInstance: { "@type": "CourseInstance", courseMode: "online", courseWorkload: isoMinutes },
      },
      { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
        { "@type": "ListItem", position: 1, name: "Boztik", item: `${ORIGIN}/` },
        { "@type": "ListItem", position: 2, name: "Learning Hub", item: `${ORIGIN}/learning/` },
        { "@type": "ListItem", position: 3, name: c.title, item: `${ORIGIN}/learning/courses/${c.slug}/` } ] },
    ],
    body: `
    <section class="lh-hero" style="padding-block:clamp(32px,6vw,72px)">
      <div class="lh-wrap lh-hero__grid">
        <div>
          ${crumbs([{ label: "Boztik", href: "/index.html" }, { label: "Learning Hub", href: "/learning/" }, { label: CATEGORY_TEXT[c.category]!.name }])}
          <h1>${esc(c.title)}</h1>
          <p class="lh-lead" style="margin-top:14px">${esc(c.subtitle)}</p>
          <div class="lh-meta" style="margin-top:18px"><span class="lh-chip lh-chip--free">Free</span><span class="lh-chip lh-chip--extensive">Extensive course</span><span class="lh-chip">${esc(c.level)}</span><span class="lh-chip">${esc(c.estimatedHours)} total study time</span><span class="lh-chip">${c.modules} modules · ${c.lessons} lessons</span></div>
          <p class="lh-muted" style="margin-top:10px">Guided lesson time: <strong>${esc(guidedLessonTime)}</strong>. The total study estimate includes lessons, independent practice, the final project and assessment. Your actual time will vary with your experience and pace.</p>
          <div class="lh-btnrow" style="margin-top:24px"><button class="lh-btn lh-btn--primary" type="button" id="start-btn" data-course="${c.slug}">Start this course — free</button><a class="lh-btn" href="#syllabus">See the syllabus</a>${course.finalProject ? `<a class="lh-btn" href="#final-project">View final challenge</a>` : ""}</div>
          <div id="progress-slot" style="margin-top:18px;max-width:420px"></div>
        </div>
        <img class="lh-hero__art" src="/learning/assets/img/course-${ILLUSTRATION[c.slug]}.svg" alt="" width="800" height="450">
      </div>
    </section>

    <section class="lh-section"><div class="lh-wrap lh-course-layout">
      <div style="display:grid;gap:48px">
        <div><h2 style="margin-bottom:14px">About this course</h2><p class="lh-muted" style="max-width:68ch">${esc(course.description)}</p><p style="margin-top:12px"><strong>Before you start: </strong><span class="lh-muted">${esc(course.prerequisites)}</span></p></div>
        <div><h2 style="margin-bottom:16px">What you will be able to do</h2><ul class="lh-outcomes">${course.outcomes.map((o: string) => `<li>${esc(o)}</li>`).join("")}</ul></div>
        <div><h2 style="margin-bottom:12px">Who it is for</h2><ul class="lh-outcomes" style="grid-template-columns:1fr">${course.audience.map((o: string) => `<li>${esc(o)}</li>`).join("")}</ul></div>
        <div class="lh-syllabus" id="syllabus"><h2 style="margin-bottom:16px">Syllabus</h2>
          ${course.modules.map((m: any, i: number) => `<details${i === 0 ? " open" : ""}><summary><span class="n">${i + 1}</span>${esc(m.title)}</summary><ul>${m.lessons.map((l: any) => `<li>${esc(l.title)} <span style="opacity:.6">· ${l.minutes} min</span></li>`).join("")}</ul></details>`).join("\n          ")}
        </div>
        ${course.finalProject && Array.isArray(course.finalProject.deliverables) && Array.isArray(course.finalProject.criteria) ? `<section class="lh-panel lh-panel--neon" id="final-project"><span class="lh-eyebrow">Your practical capstone</span><h2 style="margin:10px 0 12px">${esc(course.finalProject.title)}</h2><p class="lh-muted">${esc(course.finalProject.brief ?? course.finalProject.summary ?? "")}</p><h3 style="margin:20px 0 10px">What to submit</h3><ul class="lh-outcomes" style="grid-template-columns:1fr">${course.finalProject.deliverables.map((item: any) => `<li>${typeof item === "string" ? esc(item) : `<strong>${esc(item.title ?? "Deliverable")}</strong>${item.description ? ` — ${esc(item.description)}` : ""}`}</li>`).join("")}</ul><h3 style="margin:20px 0 10px">Self-review before submission</h3><p class="lh-muted" id="capstone-review-note">Use these criteria to review your evidence before you consider the project complete. Tick each item as you check it; selections are temporary and are not saved.</p><ul class="lh-outcomes" style="grid-template-columns:1fr" aria-describedby="capstone-review-note">${course.finalProject.criteria.map((item: string, i: number) => `<li><label style="display:flex;align-items:flex-start;gap:10px;cursor:pointer"><input type="checkbox" aria-label="Self-review criterion ${i + 1}: ${esc(item)}" style="margin-top:4px;flex:0 0 auto"><span><strong>${esc(item)}</strong><br><span class="lh-muted">Evidence to check: ${esc(course.finalProject.criterionEvidence[i])}</span></span></label></li>`).join("")}</ul><p class="lh-muted" style="font-size:.85rem;margin-top:12px">A checked item means you have reviewed the evidence, not that Boztik has formally graded or accredited the work.</p></section>` : ""}
        <div><h2 style="margin-bottom:12px">What to learn next</h2><ul class="lh-outcomes" style="grid-template-columns:1fr">${course.furtherLearning.map((o: string) => `<li>${esc(o)}</li>`).join("")}</ul></div>
        ${Array.isArray(course.references) && course.references.length ? `<section class="lh-panel" aria-labelledby="course-references-title"><span class="lh-eyebrow">Go deeper</span><h2 id="course-references-title" style="margin:10px 0 12px">Further reading &amp; trusted references</h2><p class="lh-muted" style="margin-bottom:16px">Curated resources from recognised organisations to help you explore the topics in this course in more depth.</p><ul class="lh-outcomes" style="grid-template-columns:1fr">${course.references.map((r: any) => `<li><strong><a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a></strong><br><span class="lh-muted">${esc(r.provider)} · ${esc(r.description)}</span></li>`).join("")}</ul><p class="lh-muted" style="font-size:.85rem;margin-top:14px">External resources are provided for further study. Their content and availability may change; links do not imply endorsement or accreditation by Boztik.</p></section>` : ""}
      </div>
      <aside class="lh-course-aside" aria-label="Course details">
        <div class="lh-panel lh-panel--neon">
          <h3 style="margin-bottom:12px">Assessment and certificate</h3>
          <dl class="lh-dl"><dt>Written exam</dt><dd>${c.questionsPerAttempt ? `${c.questionsPerAttempt} questions per attempt` : `${c.questionCount} questions`}</dd>${c.questionsPerAttempt ? `<dt>Question bank</dt><dd>${c.questionCount} questions · random balanced draw</dd>` : ""}<dt>Pass mark</dt><dd>${c.passMark}%</dd>${c.practicalPassMark != null ? `<dt>Practical</dt><dd>8 tasks · ${c.practicalPassMark}% to pass</dd>` : ""}<dt>Retakes</dt><dd>Allowed</dd><dt>Certificate</dt><dd>On passing</dd></dl>
          <p class="lh-muted" style="margin-top:12px;font-size:.92rem">The assessment unlocks when you finish every lesson. It is marked on our server and your certificate is never locked behind a payment.</p>
        </div>
        <div class="lh-panel" id="share-slot"><h3 style="margin-bottom:12px">Learn together</h3></div>
        <div class="lh-panel"><h3 style="margin-bottom:10px">Free, with an optional way to support</h3><p class="lh-muted" style="font-size:.92rem">This course is free. After passing you can choose to contribute towards maintaining the Learning Hub and new courses — never required.</p></div>
      </aside>
    </div></section>

    <section class="lh-section lh-related-resources" style="padding-top:0"><div class="lh-wrap"><span class="lh-eyebrow">Keep learning</span><h2 style="margin:10px 0 18px">Free guides related to this course</h2><div class="lh-grid lh-grid--2">${LEARNING_RESOURCES.filter((r) => r.courseSlug === c.slug).map((r) => `<article class="lh-resource-card"><span class="lh-chip">${esc(r.readTime)}</span><h3><a href="/learning/resources/${r.slug}/">${esc(r.title)}</a></h3><p class="lh-muted">${esc(r.excerpt)}</p><a class="lh-text-link" href="/learning/resources/${r.slug}/">Read guide <span aria-hidden="true">→</span></a></article>`).join("\n")}</div></div></section>

    <section class="lh-section" style="padding-top:0"><div class="lh-wrap" id="discover-slot" data-category="${c.category}" data-slug="${c.slug}"></div></section>

    <section class="lh-section" style="padding-top:0"><div class="lh-wrap lh-narrow"><h3 style="margin-bottom:12px">Disclaimer</h3>${disclaimerHtml}</div></section>`,
  });
}

// ---------------------------------------------------------------------------- Public editorial resources (indexable, static HTML)
const resourceCards = LEARNING_RESOURCES.map((r) => `<article class="lh-resource-card"><span class="lh-chip">${esc(r.category)}</span><h2><a href="/learning/resources/${r.slug}/">${esc(r.title)}</a></h2><p class="lh-muted">${esc(r.excerpt)}</p><div class="lh-resource-meta">${esc(r.readTime)} · Published ${esc(r.publishedAt)}</div><a class="lh-text-link" href="/learning/resources/${r.slug}/">Read guide <span aria-hidden="true">→</span></a></article>`).join("\n");
add({
  path: "/learning/resources/",
  analytics: true,
  title: "Free Digital Skills Guides & Tutorials | Boztik Learning",
  description: "Practical, free beginner-friendly guides to AI prompting, phishing prevention, spreadsheet data cleaning, Excel PivotTables and presenting online learning on your CV.",
  jsonld: [
    { "@context": "https://schema.org", "@type": "CollectionPage", name: "Free Learning Resources", url: `${ORIGIN}/learning/resources/`, description: "Practical free guides from Boztik Learning.", isPartOf: { "@type": "WebSite", name: "Boztik", url: `${ORIGIN}/` } },
    { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
      { "@type": "ListItem", position: 1, name: "Boztik", item: `${ORIGIN}/` },
      { "@type": "ListItem", position: 2, name: "Learning Hub", item: `${ORIGIN}/learning/` },
      { "@type": "ListItem", position: 3, name: "Free learning resources", item: `${ORIGIN}/learning/resources/` } ] },
  ],
  body: `<section class="lh-hero"><div class="lh-wrap">${crumbs([{ label: "Boztik", href: "/index.html" }, { label: "Learning Hub", href: "/learning/" }, { label: "Resources" }])}<span class="lh-eyebrow">Learn something practical</span><h1>Free guides for skills you can use</h1><p class="lh-lead">Clear, practical explanations for everyday digital work. Start with a question, learn the fundamentals and explore a structured course when you want to go further.</p><div class="lh-btnrow" style="margin-top:22px"><a class="lh-btn lh-btn--primary" href="/learning/">Explore free courses</a></div></div></section><section class="lh-section"><div class="lh-wrap"><div class="lh-resource-grid">${resourceCards}</div><p class="lh-note" style="margin-top:28px">These guides are educational resources, not a substitute for professional advice. Check official documentation for current product instructions and security recommendations.</p></div></section>`,
});
const RELATED_RESOURCES: Record<string, string[]> = {
  "write-better-ai-prompts": ["spot-and-report-phishing"],
  "spot-and-report-phishing": ["write-better-ai-prompts"],
  "clean-spreadsheet-data": ["build-your-first-pivottable"],
  "build-your-first-pivottable": ["clean-spreadsheet-data"],
  "add-online-course-certificates-to-your-cv": ["clean-spreadsheet-data", "build-your-first-pivottable"],
};

for (const r of LEARNING_RESOURCES) {
  const url = `${ORIGIN}/learning/resources/${r.slug}/`;
  const course = catalogue.find((c) => c.slug === r.courseSlug);
  const sections = r.sections.map((section) => `<section class="lh-article-section"><h2>${esc(section.heading)}</h2>${section.html}</section>`).join("\n");
  const sources = r.sources.map((source) => `<li><a href="${esc(source.url)}" target="_blank" rel="noopener noreferrer">${esc(source.name)}</a><span>${esc(source.note)}</span></li>`).join("\n");
  const related = (RELATED_RESOURCES[r.slug] ?? []).map((slug) => {
    const item = LEARNING_RESOURCES.find((candidate) => candidate.slug === slug);
    return item ? `<li><a href="/learning/resources/${item.slug}/">${esc(item.title)}</a></li>` : "";
  }).filter(Boolean).join("\n");
  add({
    path: `/learning/resources/${r.slug}/`,
    analytics: true,
    sitemapPriority: "0.6",
    sitemapChangefreq: "monthly",
    title: `${r.title} | Boztik Learning`,
    description: r.description,
    ogType: "article",
    jsonld: (lastmod: string) => [
      { "@context": "https://schema.org", "@type": "Article", headline: r.title, description: r.description, datePublished: r.publishedAt, dateModified: lastmod, author: { "@type": "Organization", name: "Boztik Learning" }, publisher: { "@type": "Organization", name: "Boztik", url: ORIGIN }, mainEntityOfPage: url, inLanguage: "en" },
      { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
        { "@type": "ListItem", position: 1, name: "Boztik", item: `${ORIGIN}/` },
        { "@type": "ListItem", position: 2, name: "Learning Hub", item: `${ORIGIN}/learning/` },
        { "@type": "ListItem", position: 3, name: "Resources", item: `${ORIGIN}/learning/resources/` },
        { "@type": "ListItem", position: 4, name: r.title, item: url } ] },
    ],
    body: `<article class="lh-article"><header class="lh-article-head">${crumbs([{ label: "Boztik", href: "/index.html" }, { label: "Learning Hub", href: "/learning/" }, { label: "Resources", href: "/learning/resources/" }, { label: r.title }])}<span class="lh-eyebrow">${esc(r.category)}</span><h1>${esc(r.title)}</h1><p class="lh-lead">${esc(r.excerpt)}</p><p class="lh-resource-meta">${esc(r.readTime)} · Published ${esc(r.publishedAt)} · Boztik Learning</p></header><div class="lh-article-content">${sections}<section class="lh-article-section lh-related"><h2>Related learning resources</h2><p>Explore a connected topic to build on what you have learned:</p><ul>${related}</ul></section><section class="lh-article-section lh-sources"><h2>Trusted further reading</h2><ul>${sources}</ul></section><aside class="lh-article-cta"><h2>Put the knowledge into practice</h2><p>Continue with a structured course, short lessons, practical exercises and a certificate of achievement assessed by Boztik.</p>${course ? `<a class="lh-btn lh-btn--primary" href="/learning/courses/${course.slug}/">Explore ${esc(course.title)}</a>` : `<a class="lh-btn lh-btn--primary" href="/learning/">Explore the Learning Hub</a>`}</aside><p class="lh-article-disclaimer">Boztik Learning courses are independently developed and not formally accredited. Certificates are certificates of completion or achievement, not academic qualifications or professional certifications.</p></div></article>`,
  });
}

// ---------------------------------------------------------------------------- App shells (private/utility pages: noindex)
const shell = (path: string, title: string, description: string, script: string, intro = "") => add({
  path, title, description, robots: "noindex", script,
  body: `    <div class="lh-wrap lh-section" id="app" aria-live="polite">${intro}<div class="lh-skeleton" role="status" aria-label="Loading"></div><noscript><p class="lh-note lh-note--warn">Boztik Learning needs JavaScript to load lessons and save your progress.</p></noscript></div>`,
});
shell("/learning/learn/", "Lesson — Boztik Learning", "Your Boztik Learning lesson.", "/learning/js/player.js");
shell("/learning/exam/", "Assessment — Boztik Learning", "Your Boztik Learning assessment.", "/learning/js/exam.js");
shell("/learning/dashboard/", "My learning — Boztik Learning", "Your private Boztik Learning dashboard.", "/learning/js/dashboard.js");
shell("/learning/resume/", "Resuming — Boztik Learning", "Resume your Boztik Learning session.", "/learning/js/resume.js");
shell("/learning/thanks/", "Thank you — Boztik Learning", "Thank you for supporting Boztik Learning.", "/learning/js/thanks.js");
shell("/learning/verify/", "Verify a certificate — Boztik Learning", "Check that a Boztik Learning certificate is genuine.", "/learning/js/verify.js");

// Privacy (indexable, static)
add({
  path: "/learning/privacy/",
  sitemapPriority: "0.3",
  sitemapChangefreq: "yearly",
  title: "Boztik Learning privacy and private links",
  description: "How Boztik Learning private session links, progress, certificates, verification and optional contributions handle your information.",
  body: `    <div class="lh-wrap lh-narrow lh-section" style="display:grid;gap:22px">
      ${crumbs([{ label: "Boztik", href: "/index.html" }, { label: "Learning Hub", href: "/learning/" }, { label: "Privacy" }])}
      <h1>Privacy and private links</h1>
      <p class="lh-lead">The short version of what Boztik Learning stores, why, and what you control.</p>
      <h2>Private links (no password, no account)</h2>
      <p class="lh-muted">When you enrol we create a random private link. We store only a hash of it, never the link itself. The link lets you carry on from any device. <strong>Anyone who has your link can open your learning session</strong> — treat it like a key. Course-sharing links never contain it.</p>
      <p class="lh-muted">You also get a one-time recovery code. With your reference and that code you can get a new private link; the old one then stops working. If you lose both, we cannot recover your session, because we have no email-based recovery.</p>
      <h2>What we store</h2>
      <ul class="lh-outcomes" style="grid-template-columns:1fr"><li>Your full name (required, printed on your certificate)</li><li>Your email and country, only if you provide them</li><li>Which lessons you completed, your assessment attempts and scores, and your certificates</li><li>For optional contributions: the amount, status and PayPal order reference. PayPal hosts checkout; we never see or store card details</li></ul>
      <h2>Email verification for selected assessments</h2>
      <p class="lh-muted">Some intermediate courses require you to verify an email address before you can start the final assessment. A six-digit code is sent only for this purpose; it expires after 15 minutes, is single-use and is locked after five incorrect entries. We do not use it for marketing. A separate keyed HMAC identifier links attempts for the same verified email without storing a second plain-text copy. The assessment limit is three started attempts per verified email and course; abandoned and timed-out attempts count too.</p>
      <p class="lh-muted">Deleting a learner session removes the profile, plain-text email, private link and link between that session and the verified email. A keyed pseudonymous email identifier and a minimal course-specific attempt ledger (course, random attempt reference and start time), together with any approved extra-attempt allowance, are retained so creating a new private link cannot reset the three-attempt limit. When no other learner session uses the address, its masked hint is replaced with “deleted”. This identifier is pseudonymous personal data, not fully anonymous data. If you request additional attempts, your reason is visible to authorised Boztik administrators; when you delete your learner session, the original reason is replaced with a deletion marker. The pseudonymous email identity, linked attempt ledger, reapplication records and unused allowances are retained for up to 12 months after the last successful activity on that identity. Successful verification or use refreshes this inactivity period. After 12 months without activity, the identity and its linked ledger and allowances are deleted; any linked plaintext email is cleared from surviving learner sessions. Issued certificates and their public verification records are retained separately. The assessment limit can no longer be enforced for an identity after its 12-month inactivity expiry, so a later return and verification may establish a new assessment identity.</p>
      <h2>Certificate verification</h2>
      <p class="lh-muted">A certificate can be checked by its ID. By default the verification page confirms the course and completion date only. It shows your name and score only if you tick “show my details”, and you can change that later. A person holding your certificate can type the name printed on it to confirm it matches, without the page revealing a name it was not given.</p>
      <h2>Course reviews and course suggestions</h2>
      <p class="lh-muted">After passing a course, you may optionally submit ratings and written feedback. A review is linked to your private learner session and the course so Boztik can confirm that it came from a learner who completed that course. It may include your ratings, review text, chosen display-name format and your separate choices about publication and achievement sharing. Submitting a review is voluntary and has no effect on your result, certificate or course access.</p>
      <p class="lh-muted">A review is never published automatically. Boztik may publish it on the Learning Hub only when you have explicitly agreed to publication and an administrator has approved it. If you do not give publication permission, it remains private feedback for service improvement. You can withdraw publication permission from your dashboard; the review will then be removed from public display. Achievement-sharing permission can be withdrawn separately. Deleting your learner session also deletes its linked review.</p>
      <p class="lh-muted">An optional achievement-sharing preference is separate from review publication. It enables a shareable certificate verification link for your own use; it does not make your review public or change the privacy settings on your certificate verification page.</p>
      <p class="lh-muted">Course suggestions are collected separately from reviews. The suggestion, optional category and explanation are visible only to authorised Boztik administrators for course planning. They are not displayed in the testimonials section. The form does not ask for your name or email; please do not include private or sensitive information.</p>
      <p class="lh-muted">Reviews and their consent and moderation records are retained while the linked learner session exists, unless removed earlier. Deleting your learner session deletes its linked review. Course ideas are kept for course planning and may be removed when no longer useful; no automatic expiry period is currently configured. You can contact Boztik to request removal of a course idea.</p>
      <h2>Your choices</h2>
      <p class="lh-muted">From your dashboard you can delete your session and data at any time, optionally including your certificates. Certificates you keep remain verifiable by ID but stop showing your name publicly.</p>
      <h2>Analytics</h2>
      <p class="lh-muted">The Learning pages do not load advertising scripts or Google Analytics. The course catalogue, course overview pages and public learning resource articles count page views with the same first-party counter used across boztik.com: it stores an anonymous random session cookie, never your name or email, and sends nothing if Do Not Track or Global Privacy Control is on. Lessons, exams, your dashboard, private links and certificate pages are never counted. Lessons and progress use only what is needed to run the service.</p>
      <p class="lh-muted">Questions: <a href="/contact.html">contact Boztik</a>. See also the site-wide <a href="/privacy.html">Privacy Policy</a> and <a href="/terms.html">Terms</a>.</p>
    </div>`,
});

// ---------------------------------------------------------------------------- write
let stale = false;
for (const p of pages) {
  const file = join(ROOT, p.path.replace(/^\//, ""), "index.html");
  const cur = existsSync(file) ? readFileSync(file, "utf8") : null;
  if (check) { if (cur !== p.html) { console.error(`STALE: ${file}`); stale = true; } continue; }
  if (cur !== p.html) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, p.html); console.log("wrote", file.replace(ROOT + "/", "")); }
}

for (const path of lastmods.finish()) { console.error(`STALE: sitemap date ledger (content of ${path} changed without a recorded date)`); stale = true; }

// Sitemap: a delimited block so reruns are idempotent and the rest of the file is untouched.
const START = "  <!-- learning:start -->", END = "  <!-- learning:end -->";
const block = `${START}\n${sitemap.map((s) => `  <url><loc>${s.loc}</loc><lastmod>${s.lastmod}</lastmod><changefreq>${s.changefreq}</changefreq><priority>${s.priority}</priority></url>`).join("\n")}\n${END}`;
const smPath = join(ROOT, "sitemap.xml");
let sm = readFileSync(smPath, "utf8");
const next = sm.includes(START) ? sm.replace(new RegExp(`${START}[\\s\\S]*?${END}`), block) : sm.replace("</urlset>", `${block}\n</urlset>`);
if (check) { if (next !== sm) { console.error("STALE: sitemap.xml"); stale = true; } }
else if (next !== sm) { writeFileSync(smPath, next); console.log("updated sitemap.xml"); }
if (stale) process.exitCode = 1;
