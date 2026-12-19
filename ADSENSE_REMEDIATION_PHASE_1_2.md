# AdSense quality remediation — Phases 1 and 2

## Scope and branch

- Original implementation branch: `fix/adsense-quality-remediation`, based on `f57e9ad`.
- Pull request: [#174 — Improve indexable page quality for AdSense readiness](https://github.com/BoztikZA/BoztikZA.github.io/pull/174).
- Merged to `main` on 19 December 2026 using squash merge.
- Merge commit: `719579cce156b838b5058f76e1e4247c9076655f`.
- Production deployment: GitHub Pages deployment workflow completed successfully for this commit (run `50490989367`); homepage and `ads.txt` smoke tests passed.
- Worker API checks (run `50490989383`) and Learning Hub quality checks (run `50490989349`) completed successfully.
- The separate audit input `ADSENSE_QUALITY_AUDIT.md` was not committed.

## Changes made

### Navigation
### Guides and Learning Hub navigation clarity

A follow-up inspection found that the 19 individual guide articles and the guide directory labelled their current `guides.html` navigation destination as “Learn”, even though that destination is the practical Guides library and the separate Learning Hub lives at `/learning/`. The current navigation label on all 20 guide pages is now “Guides”. A public-site regression test checks that the guide pages do not mislabel this destination as “Learn”. This corrects the destination label without changing the page layout or removing the separate Learning Hub links.


The guide navigation correction was implemented in PR #174: the guide library is labelled `Guides`, while `Learn` remains the separate Learning Hub destination. A regression test protects this distinction.

### Homepage clarity

The homepage platform introduction now states, in one concise paragraph, that Boztik brings together creative services and tools, curated Discover resources, free Learning Hub courses, reviewed Spotlight profiles and practical creative guides. This preserves the existing design and avoids unsupported claims.

### Discover usefulness and failure states

Discover retains its static editorial guidance, official-source links, verification labels and static software library. Its existing single public API request now has a ten-second timeout that remains active through both response-header receipt and JSON-body parsing. A failed or timed-out request follows the existing truthful fallback path instead of leaving a loading message indefinitely. Free Games continues to direct visitors to the official Epic and Steam pages; other feeds direct visitors back to the curated Discover overview. No request, listing, offer, source or backend logic was added.

### Discover indexability

Editor’s Picks is explicitly noindex, like the other thin/generated Discover routes. The generator asserts that Tech News, Gaming News, Game Deals, Software Deals, Free Finds, Editor’s Picks and the dynamic item shell cannot enter the Discover sitemap block. Free Finds currently contains one curated listing; it remains available through Discover navigation, but is noindexed and excluded from the sitemap until the collection has enough breadth to justify indexing. The generated page and sitemap were updated to match the generator.

### Spotlight directory resilience

Spotlight already supplied static directory context, review information, a useful empty state and a substantive weekly fallback. Its existing directory request now times out after ten seconds and displays the existing retryable unavailable state rather than loading forever. No profile, submission, visibility, rotation, privacy or backend behaviour changed.

## Phase 1.3 — indexable content quality pass

The content review found that the photo-scanning guide gave overly broad surface-cleaning advice and treated a single scan resolution as a default for most prints. It now recommends careful edge handling, explains when clean hands or gloves are appropriate, cautions against brushing or rubbing fragile photographic surfaces, and points readers to a hand-operated air bulb rather than canned air. The resolution guidance is now qualified by print size, intended use and the scanner’s optical capability; it explains that interpolation cannot recover missing detail. Current Library of Congress preservation and digitisation references are linked in the guide.

Reading-time labels were corrected where they materially overstated or understated the reading effort. Several logo-development and print/colour workflow guides were labelled as 7–9 minute reads despite containing roughly 480–740 words; their estimates are now 3–4 minutes. The AI/manual editing and JPEG/PNG/TIFF guide estimates were also aligned between the article metadata and the “At a glance” panel. The Guides library cards were then aligned with their corresponding article metadata, and a regression test now checks that the two remain consistent.

A sitemap review identified Free Finds as a category with one current listing. Its individual Photopea guide remains indexable and contains a practical workflow, limitations and hand-off advice. The category landing page remains accessible to visitors but is noindexed and removed from the sitemap until the curated collection has enough breadth to support a useful search landing page. A regression test protects this decision.

The Creative Toolkit landing page and both SoftwareApplication structured-data blocks were stale and under-described the product. They now cover the confirmed Image Inspector, reverse image search, print checks, colour tools, font detection, screenshot capture, Image Lab and browser-based photo-editing capabilities. The exact minor version is intentionally omitted: the official Chrome Web Store page currently displays 4.1.0 while independent trackers report newer versions, so the public records are inconsistent. Older Version 4 screenshots are explicitly identified as such. Source: [official Chrome Web Store listing](https://chromewebstore.google.com/detail/boztik-creative-toolkit/maaebbajegilfcpmljlpcclebdpngign).

Five Learning resource articles and their resource-library cards had inflated reading-time estimates of 6–8 minutes for roughly 580–715 words. Those labels now use a consistent four-minute estimate.

Spotlight of the Week currently contains an empty “coming soon” state and no published archive entries. It remains accessible through Spotlight navigation, but is now noindex, excluded from the sitemap and does not load AdSense until a real feature and useful archive content are published. Its metadata now describes the selection process rather than promising a current story or past winners.

These changes are targeted quality corrections, not a word-count exercise. No author credentials, user testimonials, reviews or product claims were invented.

## Files modified

- `index.html`
- `discover/discover.js`
- `spotlight/spotlight.js`
- `deliver/worker-api/scripts/discover-build.mts`
- Generated Discover pages: overview, category pages, the five published item guides and the dynamic item shell, solely to update the Discover script version.

### Additional Phase 1.3 content files

- `creative-toolkit.html`, `index.html`: current Toolkit feature copy and SoftwareApplication structured data.
- `guide-scanning-old-photos.html`: safer handling, cleaning and qualified scan-resolution guidance.
- Guide reading-time corrections: `guide-ai-vs-professional-editing.html`, `guide-jpeg-png-tiff.html`, `guide-logo-design-brief.html`, `guide-logo-variations.html`, `guide-logo-brand-guidelines.html`, `guide-prepare-photos-for-print.html`, `guide-photo-colour-management.html`, `guide-sharpening-and-noise-reduction.html`, `guide-logo-typography.html`, `guide-logo-colour.html`, `guide-logo-file-formats.html`.
- `learning/resources/` articles and resource index, plus `deliver/worker-api/scripts/learning-resources.mts` and the sitemap lastmod ledger.
- `discover/free-finds/index.html`, `spotlight/weekly/index.html`, `sitemap.xml`: temporary noindex decisions and sitemap exclusions for thin/empty landing pages.
- `guides.html`: guide-library reading times aligned with each article; `sitemap.xml` dates refreshed for changed public content.
- `deliver/worker-api/scripts/discover-build.mts`, `deliver/worker-api/scripts/public-site-test.mjs`: generator safeguards and regression coverage, including guide-card/article reading-time consistency.


## Verification performed

Validation completed on code commit `8d2726561f34ad86acc61a6ccac8121980bdf8df` (the following commit updates this report only).

| Check | Actual result |
| --- | --- |
| Cloudflare Pages PR preview build | Passed. This is a preview build only; no production deployment occurred. |
| Learning Hub generated catalogue, static pages and sitemap | Passed. |
| Learning Hub Worker type-check and complete regression suite | Passed. |
| Worker browser JavaScript syntax | Passed. |
| Local D1 migration validation | Passed; validation only, no production migration was applied. |
| Worker TypeScript check and Wrangler configuration dry run | Passed. |
| `npm run test:public-site` | Passed: 24 tests, including guide navigation, reading-time consistency, noindex and sitemap safeguards. |
| `npm run test:discover` | Passed: 52 tests plus duplicate-query test. |
| `npm run test:command-centre` | Passed: 12 tests. |
| `npm run test:sitemap-lastmod` | Passed: 9 tests. |
| Worker unit, delivery-list, retention, analytics, client and Spotlight regression suites | Passed as part of the complete Worker API workflow. |
| `npm run discover:check` | Passed: all 16 generated Discover files are up to date. |

The automated suites validate the existing fallback/error handling and static output. The follow-up timeout correction keeps the deadline active until JSON parsing completes; a dedicated browser-level simulation of a stalled response body has not yet been run. The Discover and Spotlight suites intentionally print simulated storage-error messages while testing recovery paths; their commands exited successfully.

A production crawl of every sitemap URL, canonical and robots response, browser/mobile review, and Search Console indexation verification have not been performed. The preview build is not evidence of production deployment or live-site behaviour.

## Remaining problems and risks

- Browser/mobile testing and an end-to-end stalled-request simulation were not run. The ten-second timeout was not directly simulated; its source wiring was inspected, while existing automated tests validate the fallback/error paths used after a failed request.
- A live crawl of every sitemap URL, canonical and robots response was not run in this local implementation. Production availability and Search Console indexing remain unverified.
- Spotlight’s real-world directory value still depends on having enough approved, useful live profiles; this cannot be solved truthfully with static code.
- A ten-second timeout may show a retry state on an unusually slow connection. It prevents indefinite loading and leaves the existing retry path available.

## Owner approval or later-phase work

- Confirm live Spotlight profile quality and moderation volume before another AdSense review.
- Verify current external product facts, legal/privacy wording and retention statements with the owner or appropriate adviser.
- Perform a production crawl, mobile/browser review and Search Console indexation review before reapplying.
- Consider richer first-party Discover reviews only when there is genuine, current hands-on editorial material to support them.

## Current production verification — 19 December 2026

- Main branch contains merge commit `719579c`.
- GitHub Pages deployment workflow completed successfully. Its deployment step and post-deploy homepage/`ads.txt` smoke tests passed.
- Worker API checks completed successfully, including the existing unit and analytics regression tests.
- Learning Hub quality checks completed successfully, including catalogue/page/sitemap generation and the complete regression suite.
- The live scanning guide was fetched from the public site after deployment. It displays the corrected 300–400 PPI starting guidance, qualified 600 PPI advice, and the updated preservation sources. The earlier concern that the live page still showed the old recommendation was incorrect; the public page was already showing the corrected text.
- A full production crawl, mobile browser review, live canonical/robots audit across every sitemap URL, Search Console live URL inspection, and a browser-level stalled-response-body simulation remain outstanding.
- The root homepage entry in `sitemap.xml` still has a stale `lastmod` date of 2026-12-13 even though `index.html` was changed in PR #174 on 2026-12-19. This follow-up corrects that sitemap date.

## Next remediation phase

Continue with a page-by-page factual and editorial review of indexable Guides, Learning Hub, Services, Portfolio, Discover and Spotlight. Prioritise specific inaccuracies, unsupported claims, missing limitations, weak examples, outdated references, indexability mistakes and meaningful static content. Do not expand pages merely to increase word count, invent author credentials or testimonials, or change backend services as part of content remediation.

The audit should distinguish source-verified findings from owner confirmations and from issues that require Search Console or AdSense account access. AdSense approval is not guaranteed.
