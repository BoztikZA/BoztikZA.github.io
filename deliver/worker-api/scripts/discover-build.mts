// Generates the static Boztik Discover pages from discover/data/picks.json.
//   npm run discover:build    write files and the sitemap block
//   npm run discover:check    fail if any generated file is out of date
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openLastmodLedger } from "./lib/sitemap-lastmod.mts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const check = process.argv.includes("--check");
const lastmods = openLastmodLedger({ file: join(root, "deliver/worker-api/scripts/data/sitemap-lastmod.json"), check });
const editorial = new Map<string, [string, string, string]>();
const data = JSON.parse(readFileSync(join(root, "discover/data/picks.json"), "utf8"));
const approved = new Set<string>(data.approvedPicks ?? []);
const heldPaths = new Set<string>(data.picks.filter((p: any) => p.held === true).map((p: any) => `/discover/item/${p.slug}/`));
data.picks = data.picks.filter((p: any) => p.held !== true);
for (const p of data.picks) p.related = p.related.filter(([u]: [string, string]) => !heldPaths.has(u));
const isPick = (p: any) => p.pick === true && approved.has(p.slug);
const SITE = "https://www.boztik.com";
const CSS_V = "5", JS_V = "6";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const TYPE: Record<string, string> = { free_software: "Free software", freemium: "Freemium", free_resource: "Free online tool" };

interface Cat { slug: string; name: string; title: string; description: string; h1: string; intro: string; index: boolean; feed: boolean; empty: string; extra: string }
const official = (links: [string, string][]) => `<ul class="dc-official">${links.map(([u, t]) => `<li><a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(t)} <span aria-hidden="true">↗</span></a></li>`).join("")}</ul>`;
const CATS: Cat[] = [
  { slug: "free-games", name: "Free Games", index: true, feed: true,
    title: "Free PC Games: Current Epic and Steam Giveaways | Boztik Discover",
    description: "Time-limited free PC games from the Epic Games Store and Steam, with claim windows, plus how free-to-keep differs from free-to-play.",
    h1: "Free PC games you can claim now",
    intro: "Confirmed giveaways from official store data, with claim windows where the store provides them.",
    empty: "No confirmed free-to-keep giveaway is listed here right now. The official pages below always have the latest.",
    extra: `<section class="dc-prose"><h2>Free to keep or free to play?</h2><p><strong>Free to keep</strong> means a normally paid base game is temporarily offered at no cost. Complete the store's claim or checkout process before the promotion ends; after a successful claim, the game is normally added to your library under that store's terms. <strong>Free to play</strong> games can be started without buying the base game, but optional purchases may apply. A <strong>free weekend</strong> is different: it grants temporary access. On Steam, the game can remain visible in your Library after the event, but you can only uninstall it; continued play requires buying the full version. Steam's <strong>Free to Keep</strong> promotion instead grants a permanent game licence when you successfully claim it during the offer window. A permanent licence is not ownership of the game's underlying intellectual property.</p><h2>What qualifies as a giveaway?</h2><p>Boztik separates time-limited 100% discounts on a full base game from permanently free-to-play titles, free weekends, demos, DLC-only offers and subscription trials. Those offers are not interchangeable. A free add-on may still require a paid base game. Some subscription trials automatically renew into paid subscriptions; others do not. Check the provider's renewal, cancellation and payment terms before signing up.</p><h2>Check the offer before you claim</h2><ol><li><strong>Confirm the exact product.</strong> Make sure the offer is for the full base game, not just an expansion, cosmetic item, demo or trial.</li><li><strong>Check platform and region.</strong> Confirm that the game supports your PC or operating system and that the promotion is available in your store region.</li><li><strong>Read the deadline.</strong> Check the end date and time shown by the store, including the time zone. Do not rely on a countdown copied from another website.</li><li><strong>Verify the final price.</strong> On the official store page or checkout, confirm that the full base game is displayed at zero cost, then complete the store's claim process. A discount that leaves a balance is not a free claim.</li><li><strong>Use the official account and domain.</strong> Sign in directly through the Epic Games Store or Steam. Avoid claim links sent through unsolicited messages or unfamiliar giveaway pages.</li></ol><h2>How to read a free-game listing</h2><p>A promotion can be genuine and still have conditions. Epic says its free promotions must be claimed within the stated period; for its weekly free-game giveaway, a successful claim remains in the account library even if the game is not downloaded immediately. The store may also require a supported account, launcher or region. Check the game in your library rather than assuming that visiting the offer page was enough. Steam Free Weekend access, demos and subscription benefits should not be described as a permanent game licence unless the provider explicitly grants one.</p><h2>Official sources</h2><p>Use the live store pages for current offers and regional terms. Read the platform rules for the difference between temporary access and a permanent licence.</p>${official([["https://store.epicgames.com/en-US/free-games", "Epic Games Store free games"], ["https://www.epicgames.com/help/c-32735058/c-36403860/a18376734?lang=en-US", "Epic: free promotion claim deadlines"], ["https://partner.steamgames.com/doc/marketing/discounts/freetokeep", "Steamworks: Free to Keep licence"], ["https://partner.steamgames.com/doc/marketing/discounts/freeweekends", "Steamworks: Free Weekend access"]])}</section>` },
  { slug: "game-deals", name: "Game Deals", index: false, feed: true,
    title: "PC Game Deals in USD | Boztik Discover", description: "Reviewed PC game discounts with prices shown in USD when reliable pricing and exchange rates are available.",
    h1: "PC game deals", intro: "Discounts are reviewed before they appear. Prices are shown in USD when a reliable source price and exchange rate are available.",
    empty: "No reviewed game deals are live at the moment.",
    extra: `<section class="dc-prose"><h2>Official sources</h2>${official([["https://store.steampowered.com/specials", "Steam specials"], ["https://store.epicgames.com/en-US/", "Epic Games Store"]])}</section>` },
  { slug: "software-deals", name: "Software Deals", index: false, feed: true,
    title: "Software Deals | Boztik Discover", description: "Manually checked discounts on productivity, creative and security software.",
    h1: "Software deals", intro: "Each deal is checked by hand before it is listed, with price, currency and any end date.",
    empty: "No checked software deals are live at the moment. In the meantime, the free options in Useful Software cost nothing.",
    extra: `<section class="dc-prose"><h2>How to judge a software deal</h2><ul><li>Is it a one-off licence or a subscription that renews at full price?</li><li>Is the seller the publisher or an authorised reseller? Very cheap keys from unknown sellers can be revoked.</li><li>Is there a free tool that already does the job?</li></ul></section>` },
  { slug: "useful-software", name: "Useful Software", index: true, feed: true,
    title: "Useful Free Software for Creative and Everyday Work | Boztik Discover",
    description: "Practical software worth knowing: photo, vector and painting tools and password managers, with pricing and honest limits.",
    h1: "Useful software, with the limits stated", intro: "A short list rather than an endless directory. Each page says what the tool does, what it costs and where it falls short.",
    empty: "", extra: `<section class="dc-prose"><h2>Which tool fits the job?</h2><p>These applications solve different problems. They are not interchangeable, and the right starting point depends on the type of work:</p><ul><li><strong>Photo retouching and image composition:</strong> start with <a href="/discover/item/gimp/">GIMP</a>. It edits pixel-based images and is suited to retouching, restoration and combining photographs.</li><li><strong>Digital drawing and painting:</strong> try <a href="/discover/item/krita/">Krita</a>. Its brush-led workflow is designed for illustration and painted artwork.</li><li><strong>Logos, icons and scalable illustrations:</strong> use <a href="/discover/item/inkscape/">Inkscape</a>. It works with vector artwork, which can be resized without the pixelation you get when enlarging a small raster image.</li><li><strong>Passwords and secure notes:</strong> <a href="/discover/item/bitwarden/">Bitwarden</a> is a password manager, not a graphics application. It helps keep unique credentials organised across devices.</li></ul><h2>Before you install or use a tool</h2><ol><li>Check that the current version supports your operating system and that your computer has enough memory and storage for the files you work with.</li><li>Download from the developer's official website. Avoid download buttons on unfamiliar mirror sites and check the publisher before running an installer.</li><li>Open a copy of a real-world sample file. Test whether layers, fonts, colour, transparency and export settings survive the workflow you need.</li><li>Keep an editable project file and a separate final export. Confirm the format your client, printer or platform actually requires.</li><li>Check the licences for fonts, brushes, plug-ins, stock images and templates separately. A free application does not automatically make every asset inside a project free for commercial use.</li></ol><p><strong>Quick distinction:</strong> raster editors work with pixels; vector editors work with paths and shapes. Keep a vector master such as SVG for scalable logo artwork, then export the formats needed for delivery. Our <a href="/guide-logo-file-formats.html">logo file-format guide</a> explains the common hand-off formats.</p></section>` },
  { slug: "free-finds", name: "Free Finds", index: false, feed: true,
    title: "Free Online Tools and Resources | Boztik Discover", description: "Free online tools and resources that solve a real problem, from image compression to browser editing.",
    h1: "Free finds worth bookmarking", intro: "Free online tools and resources, described plainly so you know what you are getting.",
    empty: "", extra: `<section class="dc-prose"><h2>More free things from Boztik</h2><ul><li><a href="/creative-toolkit.html">Creative Toolkit</a>: a free browser extension for image inspection and editing.</li><li><a href="/learning/">Learning Hub</a>: free self-paced courses.</li><li><a href="/guides.html">Guides</a>: practical photo and design walkthroughs.</li></ul></section><section class="dc-prose"><h2>A safer workflow for browser-based editing</h2><p>For a one-off edit, a browser tool can save you installing a desktop application. Use this short checklist before you start:</p><ol><li><strong>Keep an untouched original.</strong> Work on a copy and give the exported file a new name. Compression, resizing and flattening can discard information.</li><li><strong>Check privacy before opening client files.</strong> Photopea says its image processing runs on your device, but that should not be assumed of every online editor. Read the tool's own privacy information before using confidential material.</li><li><strong>Choose the output for the job.</strong> Keep a layered project as PSD when you may need to edit it again. For a finished image, use JPEG for most photographs or PNG when transparency or crisp interface graphics matter. See our <a href="/guide-jpeg-png-tiff.html">guide to JPEG, PNG and TIFF</a>.</li><li><strong>Inspect the export.</strong> Compare it with the original at full size, check fine edges and colour, and confirm the pixel dimensions before uploading or sending it.</li></ol><p>If a large layered file makes the browser slow or behaves differently from desktop software, try a smaller copy or use a dedicated editor. Our <a href="/guide-layers-and-masks.html">layers and masks guide</a> explains the basics.</p></section>` },
  { slug: "tech-news", name: "Tech News", index: false, feed: true,
    title: "Technology News That Matters | Boztik Discover", description: "Concise daily summaries of practical technology, mobile, OS and AI developments, with links to the source reporting.",
    h1: "Technology developments worth your time", intro: "Daily 24-hour briefings summarise selected technology coverage in Boztik’s own words and link to the original publisher.",
    empty: "No current technology news summaries are published right now.", extra: "" },
  { slug: "gaming-news", name: "Gaming News", index: false, feed: true,
    title: "PC & Console Gaming News | Boztik Discover", description: "Concise daily summaries of notable gaming releases, industry updates and developer news, with links to the source reporting.",
    h1: "Gaming news worth reading", intro: "Daily 24-hour briefings summarise selected gaming coverage in Boztik’s own words, separately from free game giveaways.",
    empty: "No current gaming news summaries are published right now.", extra: "" },
  { slug: "editors-picks", name: "Editor’s Picks", index: false, feed: true,
    title: "Editor’s Picks: Selected Tools and Discoveries | Boztik Discover", description: "Hand-selected tools and discoveries from Boztik, chosen for practical value.",
    h1: "Editor’s picks", intro: "Selected by hand for practical value. A pick is not a paid placement; anything sponsored or affiliate-linked is labelled.",
    empty: "No Editor’s Picks have been published yet.", extra: "" },
];

const nav = `<a href="/index.html">Home</a><a href="/discover/" aria-current="page">Discover</a><a href="/services.html">Services</a><a href="/portfolio.html">Portfolio</a><a href="/deliver.html">Deliver</a><a href="/creative-toolkit.html">Creative Toolkit</a><a href="/guides.html">Guides</a><a href="/learning/">Learn</a><a class="nav-spotlight-link" href="/spotlight/">Spotlight</a><a href="/about.html">About</a><a href="/support.html">Support</a><a href="/contact.html">Contact</a>`;
const footer = `<footer><img src="/images/boztik-mark.png" alt="Boztik logo" class="footer-logo" width="320" height="295" loading="lazy" decoding="async"><h3>BOZTIK</h3><p>Useful discoveries, creative tools, independent creators and practical learning.</p><div class="footer-links"><a href="/index.html">Home</a><a href="/creative-toolkit.html">Creative Toolkit</a><a href="/discover/">Discover</a><a href="/spotlight/">Spotlight</a><a href="/services.html">Creative Services</a><a href="/learning/">Learning Hub</a><a href="/guides.html">Guides</a><a href="/portfolio.html">Portfolio</a><a href="/about.html">About</a><a href="/support.html">Support</a><a href="/contact.html">Contact</a><a href="/privacy.html">Privacy</a><a href="/terms.html">Terms</a></div><div class="copyright">© 2026 Boztik. All Rights Reserved.</div></footer>`;

function page(o: { path: string; title: string; description: string; index: boolean; body: string; ld?: unknown[] }) {
  const url = SITE + o.path;
  editorial.set(o.path, [o.title, o.description, o.body.split(checkedOn).join("{checked}")]);
  return `<!DOCTYPE html>
<!-- Generated by deliver/worker-api/scripts/discover-build.mts. Edit the script or discover/data/picks.json, not this file. -->
<html lang="en">
<head>
  <script>window["gtag_enable_tcf_support"] = true;</script>
  <script async src="https://www.googletagmanager.com/gtag/js?id=G-H8W54EBM20"></script>
  <script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}window['ga-disable-G-H8W54EBM20']=document.cookie.split(';').some(function(part){return part.trim()==='boztik_analytics_optout=1';});gtag('js',new Date());gtag('config','G-H8W54EBM20');</script>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(o.title)}</title>
  <meta name="description" content="${esc(o.description)}">
  <meta name="robots" content="${o.index ? "index, follow, max-image-preview:large" : "noindex, follow"}">
  <meta name="theme-color" content="#8eff3d">
  <meta property="og:site_name" content="Boztik">
  <meta property="og:title" content="${esc(o.title)}">
  <meta property="og:description" content="${esc(o.description)}">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${url}">
  <meta property="og:image" content="${SITE}/images/boztik-og.png">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(o.title)}">
  <meta name="twitter:description" content="${esc(o.description)}">
  <meta name="twitter:image" content="${SITE}/images/boztik-og.png">
  <link rel="canonical" href="${url}">
  <link rel="icon" type="image/png" href="/images/boztik-favicon.png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Plus+Jakarta+Sans:wght@600;700;800&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/styles-premium.css?v=20261128a">
  <link rel="stylesheet" href="/discover/discover.css?v=${CSS_V}">${o.index ? `
  <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-3739684241868984" crossorigin="anonymous"></script>` : ""}${(o.ld ?? []).map((j) => `\n  <script type="application/ld+json">${JSON.stringify(j).replace(/</g, "\\u003c")}</script>`).join("")}
</head>
<body class="dc-page">
  <a class="skip-link" href="#main-content">Skip to main content</a>
  <header><nav class="navbar" aria-label="Primary navigation">
    <a href="/index.html" class="logo-area"><img src="/images/boztik-mark.png" alt="Boztik logo" width="320" height="295"><div><span class="logo-title">BOZTIK</span><span class="logo-subtitle">Discover · Create · Learn · Grow</span></div></a>
    <button class="nav-toggle" type="button" aria-label="Open navigation menu" aria-expanded="false" aria-controls="primary-navigation"><span class="nav-toggle__label">Menu</span><span class="nav-toggle__icon" aria-hidden="true"></span></button>
    <div class="nav-links" id="primary-navigation">${nav}</div>
  </nav></header>
  <main id="main-content" class="dc-main">
${o.body}${o.path.startsWith("/discover/item/") && o.path !== "/discover/item/" ? `
  <aside class="dc-prose dc-about-box" aria-label="Editorial scope"><h2>What “Verified guide” means</h2><p>The label means the product details shown here were checked against the publisher’s official materials on the date stated. It does not mean Boztik has performed a hands-on benchmark, independent security audit or compatibility test. Features, pricing and platform support can change; confirm current details with the publisher before installing or relying on the tool.</p></aside>` : ""}
  </main>
  ${footer}
  <script defer src="/js/pageview.js?v=5"></script>
  <script src="/js/site.js?v=20261205-discover"></script>
  <script defer src="/discover/discover.js?v=${JS_V}"></script>
</body>
</html>
`;
}

const catNav = (current: string) => `<nav class="dc-cats" aria-label="Discover categories"><a href="/discover/"${current === "" ? ' aria-current="page"' : ""}>Overview</a>${CATS.map((c) => `<a href="/discover/${c.slug}/"${current === c.slug ? ' aria-current="page"' : ""}>${esc(c.name)}</a>`).join("")}</nav>`;
const crumbs = (trail: [string, string][]) => `<nav class="dc-crumbs" aria-label="Breadcrumb"><ol>${trail.map(([n, u], i) => i === trail.length - 1 ? `<li aria-current="page">${esc(n)}</li>` : `<li><a href="${u}">${esc(n)}</a></li>`).join("")}</ol></nav>`;
const crumbLd = (trail: [string, string][]) => ({ "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: trail.map(([name, u], i) => ({ "@type": "ListItem", position: i + 1, name, item: SITE + u })) });
const collectionLd = (o: { path: string; name: string; description: string; items?: { name: string; url: string }[] }) => ({
  "@context": "https://schema.org",
  "@type": "CollectionPage",
  name: o.name,
  description: o.description,
  url: SITE + o.path,
  isPartOf: { "@type": "WebSite", name: "Boztik", url: SITE + "/" },
  ...(o.items && o.items.length
    ? {
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: o.items.length,
          itemListElement: o.items.map((it, idx) => ({ "@type": "ListItem", position: idx + 1, name: it.name, url: SITE + it.url })),
        },
      }
    : {}),
});

const pickCard = (p: any) => `<article class="dc-card dc-card--static dc-card--software" data-category="${p.category}" data-slug="${p.slug}" data-search="${esc(`${p.name} ${p.summary} ${p.publisher} ${p.pricing || ""}`.toLowerCase())}"><div class="dc-card__body"><p class="dc-badges"><span class="dc-badge dc-badge--soft">${TYPE[p.type]}</span><span class="dc-badge dc-badge--verified">Verified guide</span>${isPick(p) ? '<span class="dc-badge dc-badge--pick">Editor’s pick</span>' : ""}</p><h3><a href="/discover/item/${p.slug}/">${esc(p.name)}</a></h3><p class="dc-card__summary">${esc(p.summary)}</p><p class="dc-soft-specs"><span><strong>Developer:</strong> ${esc(p.publisher)}</span><span><strong>Licence:</strong> ${esc(p.pricing)}</span></p></div><div class="dc-actions dc-actions--compact"><a class="dc-btn" href="/discover/item/${p.slug}/">Read guide &amp; limits</a><a class="dc-btn dc-share" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">Official site <span aria-hidden="true">↗</span></a></div></article>`;
const grid = (cards: any[]) => `<div class="dc-grid dc-grid--software">${cards.map(pickCard).join("")}</div>`;
const checkedOn = new Date(data.checked + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const itemLink = (slug: string, text: string) => data.picks.some((p: any) => p.slug === slug) ? `<a href="/discover/item/${slug}/">${text}</a>` : text;
const aboutDiscover = `<section class="dc-prose dc-about-box" aria-labelledby="dc-about-title"><h2 id="dc-about-title">About Boztik Discover</h2>
<p>Boztik Discover brings together curated summaries of technology and gaming coverage, verified free PC game giveaways on Steam and the Epic Games Store, and practical free or open-source software.</p>
<p>Time-limited free games appear while their promotional windows are active and drop off once they end. Our long-term software guides cover trusted everyday tools including ${itemLink("gimp", "GIMP")}, ${itemLink("krita", "Krita")}, ${itemLink("inkscape", "Inkscape")}, ${itemLink("photopea", "Photopea")} and ${itemLink("bitwarden", "Bitwarden")}. Explore <a href="/discover/free-games/">Free Games</a>, <a href="/discover/useful-software/">Useful Software</a>, <a href="/discover/free-finds/">Free Finds</a>, <a href="/discover/tech-news/">Technology News</a> and <a href="/discover/gaming-news/">Gaming News</a>.</p>
<p>Putting these tools to work? Pair them with our step-by-step guides on <a href="/guide-layers-and-masks.html">layers and masks</a>, <a href="/guide-jpeg-png-tiff.html">JPEG, PNG and TIFF formats</a> and <a href="/guide-image-resolution-dpi.html">image resolution and DPI</a>.</p></section>`;

const files = new Map<string, string>();
const sitemap: [string, string][] = [["/discover/", "daily"]];

const homeTitle = "Discover Technology News, Gaming, Free Games & Software | Boztik";
const homeDesc = "Explore the latest technology and gaming news, discover free Steam and Epic Games promotions, and find useful free software with Boztik Discover.";

files.set("discover/index.html", page({
  path: "/discover/",
  index: true,
  title: homeTitle,
  description: homeDesc,
  ld: [
    crumbLd([["Home", "/"], ["Discover", "/discover/"]]),
    collectionLd({
      path: "/discover/",
      name: homeTitle,
      description: homeDesc,
      items: [
        { name: "Technology News", url: "/discover/tech-news/" },
        { name: "Gaming News", url: "/discover/gaming-news/" },
        { name: "Free PC Games (Epic & Steam)", url: "/discover/free-games/" },
        { name: "Useful Free Software", url: "/discover/useful-software/" },
        { name: "Free Online Tools & Finds", url: "/discover/free-finds/" },
        ...data.picks.map((p: any) => ({ name: p.name, url: `/discover/item/${p.slug}/` })),
      ],
    }),
  ],
  body: `<section class="dc-hero" aria-labelledby="dc-hero-title">
  <div class="dc-hero__glow" aria-hidden="true"></div>
  <div class="dc-hero__inner">
    <p class="dc-kicker">BOZTIK DISCOVER</p>
    <h1 id="dc-hero-title">Discover what’s <span>worth your attention.</span></h1>
    <p class="dc-hero__lead">Your daily destination for technology news, gaming updates, free games and useful software.</p>
    <div class="dc-hero__shortcuts" role="navigation" aria-label="Quick section shortcuts">
      <a class="dc-shortcut dc-shortcut--primary" href="#tech-news">Technology News</a>
      <a class="dc-shortcut" href="#gaming-news">Gaming News</a>
      <a class="dc-shortcut" href="#free-games">Free Games</a>
      <a class="dc-shortcut" href="#free-software">Free Software</a>
    </div>
    <p class="dc-hero__pulse" data-discover-pulse hidden></p>
  </div>
</section>

<nav class="dc-jumpbar" aria-label="Jump to Discover sections" data-jumpbar>
  <div class="dc-jumpbar__inner">
    <div class="dc-jumpbar__sections" role="list">
      <a href="#tech-news" data-jump="tech-news">Technology</a>
      <a href="#gaming-news" data-jump="gaming-news">Gaming</a>
      <a href="#free-games" data-jump="free-games">Free Games</a>
      <a href="#free-software" data-jump="free-software">Free Software</a>
    </div>
    <div class="dc-jumpbar__archives">
      <a href="/discover/free-games/">Giveaways</a>
      <a href="/discover/useful-software/">Software Directory</a>
      <a href="/discover/free-finds/">Free Finds</a>
    </div>
  </div>
</nav>

<section class="dc-explorer" aria-label="Search and filter Discover" data-discover-explorer hidden>
  <form class="dc-explorer__form" role="search" data-explorer-form>
    <label class="dc-explorer__field dc-explorer__field--search"><span>Search Discover</span><input type="search" name="q" placeholder="Search tech news, gaming, free games, software…" autocomplete="off"></label>
    <label class="dc-explorer__field"><span>Category</span><select name="category"><option value="">All categories</option><option value="tech-news">Technology News</option><option value="gaming-news">Gaming News</option><option value="free-games">Free Games</option><option value="useful-software">Useful Software</option><option value="free-finds">Free Finds</option><option value="game-deals">Game Deals</option><option value="software-deals">Software Deals</option></select></label>
    <label class="dc-explorer__field"><span>Type</span><select name="type"><option value="">All types</option><option value="news">News</option><option value="free_to_keep">Free to keep</option><option value="free_to_play">Free to play</option><option value="free_software">Free software</option><option value="free_resource">Free tools</option><option value="discount">Deals</option></select></label>
    <label class="dc-explorer__field"><span>Sort</span><select name="sort"><option value="latest">Latest</option><option value="ending">Ending soon</option><option value="az">A–Z</option></select></label>
  </form>
  <div class="dc-explorer__results" data-explorer-results hidden>
    <div class="dc-explorer__head"><p class="dc-explorer__count" data-explorer-count></p><button type="button" class="dc-explorer__clear" data-explorer-clear>Clear filters</button></div>
    <div data-explorer-grid></div>
  </div>
</section>

<div data-discover-sections>
  <section id="tech-news" class="dc-section dc-section--tech" aria-labelledby="dc-tech-title">
    <div class="dc-head">
      <div>
        <p class="dc-eyebrow">Daily 24-hour briefing</p>
        <h2 id="dc-tech-title">Technology news</h2>
      </div>
      <div class="dc-head__actions">
        <div class="dc-topics" role="group" aria-label="Filter technology topics" data-tech-topics hidden>
          <button type="button" class="is-active" data-topic="all">All</button>
          <button type="button" data-topic="mobile">Mobile</button>
          <button type="button" data-topic="os">OS &amp; Platforms</button>
          <button type="button" data-topic="ai">AI</button>
        </div>
        <a class="dc-head__more" href="/discover/tech-news/">All tech news <span aria-hidden="true">→</span></a>
      </div>
    </div>
    <div data-feed="news" aria-live="polite"><div class="dc-skeleton-grid" aria-hidden="true"><div class="dc-skeleton dc-skeleton--lead"></div><div class="dc-skeleton"></div><div class="dc-skeleton"></div></div><p class="dc-state dc-state--loading">Loading the latest technology reporting…</p><noscript><p class="dc-state">JavaScript is needed to load live daily briefings. Visit <a href="/discover/tech-news/">Technology News</a>.</p></noscript></div>
  </section>

  <section id="gaming-news" class="dc-section dc-section--gaming" aria-labelledby="dc-gaming-title">
    <div class="dc-head">
      <div>
        <p class="dc-eyebrow dc-eyebrow--gaming">PC, console &amp; industry</p>
        <h2 id="dc-gaming-title">Gaming news</h2>
      </div>
      <div class="dc-head__actions">
        <a class="dc-head__more" href="/discover/gaming-news/">All gaming news <span aria-hidden="true">→</span></a>
      </div>
    </div>
    <div data-feed="gaming" aria-live="polite"><div class="dc-skeleton-grid" aria-hidden="true"><div class="dc-skeleton dc-skeleton--lead"></div><div class="dc-skeleton"></div><div class="dc-skeleton"></div></div><p class="dc-state dc-state--loading">Loading today’s gaming headlines…</p><noscript><p class="dc-state">JavaScript is needed to load live gaming news. Visit <a href="/discover/gaming-news/">Gaming News</a>.</p></noscript></div>
  </section>

  <section id="free-games" class="dc-section dc-section--games" aria-labelledby="dc-free-title">
    <div class="dc-head">
      <div>
        <p class="dc-eyebrow">Steam &amp; Epic Games Store</p>
        <h2 id="dc-free-title">Free PC games</h2>
      </div>
      <div class="dc-head__actions">
        <a class="dc-head__more" href="/discover/free-games/">All free games &amp; guide <span aria-hidden="true">→</span></a>
      </div>
    </div>
    <div data-feed="free-now" aria-live="polite"><p class="dc-state">Live giveaway cards are checked from current store data. If they do not appear, verify the offer directly with the official stores:</p>${official([["https://store.epicgames.com/en-US/free-games", "Epic Games Store free games"], ["https://store.steampowered.com/search/?maxprice=free&specials=1", "Steam: 100% off specials"]])}</div>\n    <section class="dc-prose" aria-labelledby="dc-free-check-title"><h2 id="dc-free-check-title">How to check a free-game offer</h2><p>Look for a 100% discount on the full base game, confirm the promotion end time and region, and make sure the final checkout total is zero. Free weekends, demos, DLC-only promotions and subscription trials are not the same as a permanent free-to-keep claim. Read the <a href="/discover/free-games/">free-games guide</a> before claiming if you are unsure.</p></section>
    <div class="dc-subblock" data-optional hidden>
      <h3 class="dc-subblock__title">Upcoming giveaways</h3>
      <div data-feed="upcoming"></div>
    </div>
    <div class="dc-subblock" data-optional hidden>
      <h3 class="dc-subblock__title">Permanently free-to-play</h3>
      <p class="dc-subblock__note">Free to start at any time; optional in-game purchases may apply.</p>
      <div data-feed="free-to-play"></div>
    </div>
  </section>

  <section id="free-software" class="dc-section dc-section--software" aria-labelledby="dc-soft-title">
    <div class="dc-head">
      <div>
        <p class="dc-eyebrow">Open-source &amp; practical tools</p>
        <h2 id="dc-soft-title">Free &amp; useful software</h2>
      </div>
      <div class="dc-head__actions">
        <a class="dc-head__more" href="/discover/useful-software/">Software directory <span aria-hidden="true">→</span></a>
      </div>
    </div>
    <div data-feed="software" data-quiet></div>
    <div class="dc-subblock dc-library">
      <div class="dc-library__bar">
        <h3 class="dc-subblock__title">Verified Boztik software library</h3>
        <form class="dc-filter" role="search" data-filter hidden>
          <label><span>Filter library</span><input type="search" name="q" placeholder="e.g. photo, password, vector" autocomplete="off"></label>
          <label><span>Category</span><select name="category"><option value="">All categories</option><option value="useful-software">Useful Software</option><option value="free-finds">Free Finds</option></select></label>
        </form>
      </div>
      ${grid(data.picks)}
      <p class="dc-state" data-no-match hidden>Nothing in the curated library matches that search.</p>
      <p class="dc-note">Curated software details checked against official sites on ${checkedOn}.</p>
    </div>
  </section>

  <section class="dc-section" data-optional aria-labelledby="dc-feat-title" hidden>
    <div class="dc-head">
      <div>
        <p class="dc-eyebrow">Checked price drops</p>
        <h2 id="dc-feat-title">Reviewed game &amp; software deals</h2>
      </div>
      <div class="dc-head__actions">
        <a class="dc-head__more" href="/discover/game-deals/">Game deals</a>
        <a class="dc-head__more" href="/discover/software-deals/">Software deals</a>
      </div>
    </div>
    <div data-feed="featured"></div>
  </section>
</div>

${aboutDiscover}
<section class="dc-next" aria-label="More from Boztik">
  <a href="/creative-toolkit.html"><strong>Creative Toolkit</strong><span>Inspect and edit images right in your browser.</span></a>
  <a href="/learning/"><strong>Learning Hub</strong><span>Free self-paced courses in AI, design and cybersecurity.</span></a>
  <a href="/spotlight/"><strong>Spotlight</strong><span>Independent creators, developers and small studios.</span></a>
  <a href="/services.html"><strong>Creative Services</strong><span>Need custom retouching, composites or brand visuals?</span></a>
</section>`,
}));

for (const c of CATS) {
  const picks = data.picks.filter((p: any) => c.slug === "editors-picks" ? isPick(p) : p.category === c.slug);
  const trail: [string, string][] = [["Home", "/"], ["Discover", "/discover/"], [c.name, `/discover/${c.slug}/`]];
  const indexed = c.index;
  if (indexed) sitemap.push([`/discover/${c.slug}/`, c.slug === "free-games" ? "daily" : "weekly"]);
  const initial = c.slug === "free-games" ? `<p class="dc-state">Live offer cards load when current store data is available. You can verify promotions directly with the official stores:</p>${official([["https://store.epicgames.com/en-US/free-games", "Epic Games Store free games"], ["https://store.steampowered.com/search/?maxprice=free&specials=1", "Steam: 100% off specials"]])}` : c.empty ? '<p class="dc-state dc-state--loading">Loading current listings…</p>' : "";
  const live = `<div data-feed="category" data-category="${c.slug}" data-empty="${esc(c.empty)}"${c.empty ? "" : " data-quiet"} aria-live="polite">${initial}</div>`;
  files.set(`discover/${c.slug}/index.html`, page({
    path: `/discover/${c.slug}/`,
    index: indexed,
    title: c.title,
    description: c.description,
    ld: [
      crumbLd(trail),
      collectionLd({
        path: `/discover/${c.slug}/`,
        name: c.title,
        description: c.description,
        items: picks.map((p: any) => ({ name: p.name, url: `/discover/item/${p.slug}/` })),
      }),
    ],
    body: `${crumbs(trail)}<section class="dc-hero dc-hero--small"><h1>${esc(c.h1)}</h1><p>${esc(c.intro)}</p></section>${catNav(c.slug)}
<section class="dc-section" aria-label="Current listings">${live}${picks.length ? grid(picks) + `<p class="dc-note">Library details checked against official sites on ${checkedOn}.</p>` : ""}</section>${c.extra}`,
  }));
}

for (const p of data.picks) {
  const cat = CATS.find((c) => c.slug === p.category)!;
  const path = `/discover/item/${p.slug}/`;
  const trail: [string, string][] = [["Home", "/"], ["Discover", "/discover/"], [cat.name, `/discover/${cat.slug}/`], [p.name, path]];
  sitemap.push([path, "monthly"]);
  const related = data.picks.filter((x: any) => x.slug !== p.slug && x.category === p.category).slice(0, 3);
  const appLd = {
    "@context": "https://schema.org",
    "@type": p.type === "free_resource" ? "WebApplication" : "SoftwareApplication",
    name: p.name,
    description: p.description,
    url: SITE + path,
    applicationCategory: p.category === "free-finds" || ["gimp", "krita", "inkscape"].includes(p.slug) ? "MultimediaApplication" : "UtilitiesApplication",
    publisher: { "@type": "Organization", name: p.publisher },
    ...(p.type === "freemium" ? {} : { offers: { "@type": "Offer", price: "0", priceCurrency: "USD" } }),
  };
  files.set(`discover/item/${p.slug}/index.html`, page({
    path,
    index: true,
    title: `${p.title} | Boztik Discover`,
    description: p.description,
    ld: [crumbLd(trail), appLd],
    body: `${crumbs(trail)}<article class="dc-article"><p class="dc-badges"><span class="dc-badge dc-badge--soft">${TYPE[p.type]}</span><span class="dc-badge dc-badge--verified">Verified guide</span>${isPick(p) ? '<span class="dc-badge dc-badge--pick">Editor’s pick</span>' : ""}</p><h1>${esc(p.title)}</h1><p class="dc-lede">${esc(p.summary)}</p>
<p><a class="dc-btn" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">Visit the official ${esc(p.name)} site <span aria-hidden="true">↗</span></a></p>
<h2>What it does</h2><ul>${p.does.map((d: string) => `<li>${esc(d)}</li>`).join("")}</ul>
<h2>Who it suits</h2><p>${esc(p.who)}</p><h2>Price &amp; licence</h2><p>${esc(p.pricing)}</p><h2>Limits to know about</h2><p>${esc(p.limits)}</p>
<h2>Practical workflow</h2><ol>${(p.workflow ?? []).map((step: string) => `<li>${esc(step)}</li>`).join("")}</ol>
<h2>Files and hand-off</h2><p>${esc(p.handOff ?? "")}</p>
<h2>Related on Boztik</h2><ul>${p.related.map(([u, t]: [string, string]) => `<li><a href="${u}">${esc(t)}</a></li>`).join("")}</ul>
<p class="dc-note">Publisher: ${esc(p.publisher)}. Details checked on ${new Date((p.checkedOn ?? data.checked) + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}. Boztik is not affiliated with ${esc(p.publisher)} and earns nothing from this link.</p></article>
${related.length ? `<section class="dc-section" aria-labelledby="dc-rel"><div class="dc-head"><h2 id="dc-rel">Related discoveries</h2></div>${grid(related)}</section>` : ""}`,
  }));
}

files.set("discover/item/index.html", page({
  path: "/discover/item/",
  index: false,
  title: "Discover listing details | Boztik Discover",
  description: "Summary, source details, dates and the official link for a Boztik Discover listing.",
  body: `${crumbs([["Home", "/"], ["Discover", "/discover/"], ["Listing", "/discover/item/"]])}<div data-item aria-live="polite"><p class="dc-state dc-state--loading">Loading this listing…</p><noscript><p class="dc-state">This page needs JavaScript. <a href="/discover/">Back to Discover</a></p></noscript></div>`,
}));

const lastmodOf = (path: string) => lastmods.resolve(path, ...editorial.get(path)!);
const sitemapPath = join(root, "sitemap.xml");
const current = readFileSync(sitemapPath, "utf8");
const block = `<!-- discover:start -->\n${sitemap.map(([p, f]) => `  <url><loc>${SITE}${p}</loc><lastmod>${lastmodOf(p)}</lastmod><changefreq>${f}</changefreq><priority>${p === "/discover/" ? "0.8" : "0.6"}</priority></url>`).join("\n")}\n  <!-- discover:end -->`;
files.set("sitemap.xml", /<!-- discover:start -->[\s\S]*<!-- discover:end -->/.test(current)
  ? current.replace(/<!-- discover:start -->[\s\S]*<!-- discover:end -->/, block)
  : current.replace("  <!-- learning:start -->", `  ${block}\n  <!-- learning:start -->`));

const noindexDiscoverPaths = ["/discover/tech-news/", "/discover/gaming-news/", "/discover/game-deals/", "/discover/software-deals/", "/discover/free-finds/", "/discover/editors-picks/", "/discover/item/"];
const leakedNoindexPaths = noindexDiscoverPaths.filter((path) => sitemap.some(([entry]) => entry === path));
if (leakedNoindexPaths.length) throw new Error(`Noindex Discover paths must not enter sitemap.xml: ${leakedNoindexPaths.join(", ")}`);

const stale: string[] = [];
for (const path of lastmods.finish()) stale.push(`sitemap date ledger: content of ${path} changed without a recorded date`);
for (const [file, content] of files) {
  const full = join(root, file);
  const old = existsSync(full) ? readFileSync(full, "utf8").replace(/\r\n/g, "\n") : null;
  if (old === content.replace(/\r\n/g, "\n")) continue;
  if (check) stale.push(file);
  else { mkdirSync(dirname(full), { recursive: true }); writeFileSync(full, content); console.log("wrote", file); }
}
if (stale.length) { console.error("Discover pages are out of date. Run: npm run discover:build\n" + stale.join("\n")); process.exit(1); }
console.log(check ? `Discover pages up to date (${files.size} files).` : "Done.");
