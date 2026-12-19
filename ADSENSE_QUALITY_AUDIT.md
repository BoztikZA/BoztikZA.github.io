# Boztik — Phase 36.1 AdSense Findings Validation

**Validation date:** 20 December 2026

**Repository:** `BoztikZA/BoztikZA.github.io`

**Source of truth:** `main` / `origin/main`, commit `49f56f0daa6812a42c3e3b12e790aa10fac29b84`

**Validation branch:** `docs/phase-36-1-audit-validation`
**Purpose:** Validate the previous Phase 36 audit against current repository files and live public responses. This is a documentation-only audit, not a Phase 37 implementation.

## Scope and method

- Confirmed `main` was clean except for the existing untracked `ADSENSE_QUALITY_AUDIT.md`; fetched `origin/main` and confirmed it matched `HEAD`. Created the validation branch from that commit. The existing report was read and updated, not discarded.
- Parsed the sitemap and compared each URL with its corresponding repository HTML page. Sent full HTTP GET requests to every sitemap URL and checked final status/URL, title, H1, canonical, `robots` meta and `X-Robots-Tag`.
- Counted published lessons from the nine `learning/courses/*/course.json` files. A text parser counted lesson-specific instructional blocks, excluded checks and code blocks, and removed exact repeated blocks. This is a rough content-quantity measure, not a Google metric or a substitute for editorial review.
- Read the public Discover and Spotlight pages and client-side rendering/failure code. Directly fetched their public APIs and summarized the responses without recording profile identities.
- Read `ads.txt`, inspected AdSense loader and ad-unit markup, and checked representative noindex/functional URLs by GET.
- **Not performed:** browser-rendered or mobile inspection, JavaScript-disabled visual testing, end-to-end API outage simulation, a full editorial fact-check, a cross-web plagiarism scan, Search Console inspection, or AdSense-account inspection. No browser-rendered result is claimed.

## Evidence classifications

- **VERIFIED ISSUE** — a confirmed defect, discrepancy or incomplete state in the inspected evidence.
- **VERIFIED STRENGTH** — a positive condition directly supported by the evidence.
- **UNVERIFIED / ACCESS REQUIRED** — a fact that cannot be established from the available source or public responses.
- **RECOMMENDATION** — optional or conditional work with a direct visitor/content-quality benefit; not a claimed Google requirement.

Priorities indicate practical remediation order, not a prediction of AdSense review outcome.

## Executive assessment

The previous report overstated several risks and contained an inventory error. The current repository and live HTTP checks show:

- The sitemap has **56 distinct URLs**, all corresponding to repository pages. Every URL returned HTTP 200 without a redirect; all 56 returned a title, an H1, and a self-matching canonical. No response had an `X-Robots-Tag` header. There were no canonical mismatches or indexable canonical pages omitted from the sitemap in the audited HTML.
- There are **19 distinct root-level guide articles**, not 20. `guide-logo-variations.html` occurs once in the sitemap and exists once in the root. The prior audit table repeated its row; this was a report error, not a duplicate page.
- There are **nine published courses and 205 lessons**. All nine public course JSON files returned HTTP 200. Parsed lesson content comprises about **103,879 unique instructional word tokens** across 1,733 non-check, non-code blocks after exact repeated-block removal. This is a rough structural measure; it does not establish accuracy or learner outcomes.
- The public Discover API returned 120 current records with summaries, while its indexable pages also contain substantial static guidance. The live API response proves the data endpoint is available, not that every visitor/browser successfully renders it.
- The Spotlight API returned 30 profiles on its first page, with another page indicated. Those 30 records had descriptions, taglines, websites and media; descriptions averaged 90 words, with no exact duplicate or obvious placeholder description in that sample. This does not certify every profile's truthfulness or editorial quality.
- AdSense loader code appears on 33 HTML pages; **no manual AdSense ad-unit markup** (`<ins class="adsbygoogle">`) was found. A loader does not prove that ads are served. Auto Ads, account page exclusions, consent configuration and actual ad rendering remain unverified.

No evidence found in this validation supports a broad rewrite, removal of whole sections, a required word-count increase, or a claim that the absence of a named author violates AdSense policy. The principal remaining unknowns are account-side review state and browser-rendered behavior.

## Findings

### FV-01 — Previous guide inventory repeated one article

- **Classification:** VERIFIED ISSUE (in the previous audit document only)
- **Priority:** Low
- **Affected URL/file:** `ADSENSE_QUALITY_AUDIT.md`; `sitemap.xml`; root `guide-*.html`
- **Evidence:** The prior report's guide table contained `guide-logo-variations.html` twice, while the repository contains 19 root guide HTML files and the sitemap contains 19 unique guide URLs. The URL appears once in the sitemap.
- **Why it matters:** An incorrect inventory undermines audit conclusions and remediation planning. It did not create an extra public URL or duplicate sitemap entry.
- **Recommended action:** Corrected in this report. No website change is indicated.

### FV-02 — Guide inventory and article structures

- **Classification:** VERIFIED STRENGTH
- **Priority:** Low
- **Affected URLs/files:** The 19 guide URLs below; corresponding root `guide-*.html`; `guides.html`
- **Evidence:** All 19 sitemap guide URLs map to distinct files and canonical URLs. Each article has a distinct H1 and topic-specific H2 structure. The approximate article-body text measured from source ranges from about 610 to 1,600 words after removing navigation, headers, footers, scripts and styles. Several longer guides contain explicit steps, tables, worked examples, troubleshooting or sources; the shorter logo guides are focused checklists/workflows rather than empty stubs.
- **Why it matters:** The inspected pages provide different practical topics and are not thin placeholder shells. The ranges are descriptive only; Google does not prescribe a word count.
- **Recommended action:** Preserve the existing set. Make future edits only for an identified accuracy, clarity, accessibility or usefulness issue. A cross-web plagiarism scan and exhaustive fact-check were not performed.

**Complete indexable guide list (19):**

1. `/guide-photo-restoration.html`
2. `/guide-object-removal.html`
3. `/guide-natural-portrait-retouching.html`
4. `/guide-faded-photo-colour-correction.html`
5. `/guide-scanning-old-photos.html`
6. `/guide-ai-vs-professional-editing.html`
7. `/guide-overedited-look.html`
8. `/guide-layers-and-masks.html`
9. `/guide-image-resolution-dpi.html`
10. `/guide-jpeg-png-tiff.html`
11. `/guide-logo-design-brief.html`
12. `/guide-logo-typography.html`
13. `/guide-logo-colour.html`
14. `/guide-logo-variations.html`
15. `/guide-logo-file-formats.html`
16. `/guide-logo-brand-guidelines.html`
17. `/guide-prepare-photos-for-print.html`
18. `/guide-photo-colour-management.html`
19. `/guide-sharpening-and-noise-reduction.html`

### FV-03 — Published Learning Hub course and lesson content

- **Classification:** VERIFIED STRENGTH
- **Priority:** Low
- **Affected URLs/files:** `/learning/`; all `/learning/courses/<slug>/`; `learning/data/courses.json`; nine `learning/courses/*/course.json`; `learning/js/player.js`
- **Evidence:** The catalogue and repository contain nine courses. The course JSON files contain the following lesson counts and all nine matching public `course.json` endpoints returned HTTP 200:

  | Course | Lessons |
  |---|---:|
  | Practical AI Productivity | 28 |
  | Cybersecurity & Digital Safety | 29 |
  | Data Analysis & Spreadsheet Skills | 25 |
  | Advanced Workplace Productivity | 18 |
  | Digital Marketing & Social Media | 21 |
  | Project Management & Coordination | 24 |
  | Graphic Design Fundamentals | 20 |
  | Small Business & Entrepreneurship | 20 |
  | Career Launch & Professional Readiness | 20 |
  | **Total** | **205** |

- **Content quantity method/result:** Parsed lesson-block text from the underlying JSON, excluding quiz/check and code blocks, and excluding 245 word tokens from exact repeated blocks. The result is approximately 103,879 lesson-specific word tokens in 1,733 instructional blocks (paragraphs, headings, callouts, tables, steps, exercises and lists), or about 507 per lesson. The parser ignores page navigation, scripts, styles, footers and HTML templates because it reads the lesson JSON directly. Its tokenization is approximate and is not an SEO quality score.
- **Educational-value assessment:** The inspected schemas and lessons include explanations, examples, practical exercises, reflection prompts and knowledge checks. For example, the AI course explains model limitations and asks learners to apply the material; the data course is organized around a practice dataset. These are substantive learning structures, not course-title-only shells.
- **Why it matters:** The Learning Hub is a significant source of user-facing value and should not be bulk-shortened or expanded for an arbitrary length target.
- **Recommended action:** Preserve the course library and its ad-free status. Continue subject-specific fact review as tools and guidance change. This source audit does not certify every statement, the quality of grading, or measured learner outcomes.

### FV-04 — Discover pages combine static editorial guidance with live listings

- **Classification:** VERIFIED STRENGTH
- **Priority:** Medium
- **Affected URLs/files:** `/discover/`; `/discover/free-games/`; `/discover/useful-software/`; `/discover/item/{gimp,krita,inkscape,bitwarden,photopea}/`; `discover/discover.js`
- **Evidence:** The indexable overview has static guidance and a clear separation between live news/offers and curated software. Free Games contains static explanations of free-to-keep versus free-to-play, claim checks, region/deadline cautions and official store sources. Useful Software includes four static software cards, selection guidance, installation cautions and links to five individual guides. Each indexable software detail page contains use cases/limitations plus a practical workflow or hand-off section; the pages are not just outbound links.
- **Live API evidence:** A full GET to `https://deliver-api.boztik.com/api/public/discover` returned HTTP 200 and 120 records, all with summaries (average about 39 words); the response included technology/gaming news, offers, free games and software categories. The client renders API text using `textContent` and has a request timeout/fallback path.
- **Why it matters:** Live current material and static guidance can complement one another. The result is useful when the API is available, but news summaries and offer cards are curation/aggregation, not original Boztik reporting.
- **Recommended action:** Preserve source attribution, official verification links, the static explanations and truthful failure states. Avoid describing external news summaries as original reporting. Confirm current product/price facts when next edited.

### FV-05 — Browser-rendered Discover behavior remains unverified

- **Classification:** UNVERIFIED / ACCESS REQUIRED
- **Priority:** Medium
- **Affected URLs/files:** `/discover/`; `/discover/free-games/`; `/discover/useful-software/`; `discover/discover.js`
- **Evidence:** The HTML response contains useful static content, and the public API currently returns data. Both observations are direct HTTP/source evidence only; no browser-rendered session or JavaScript-disabled visual test was run.
- **Why it matters:** Direct API availability does not prove that a particular browser renders cards, filters and fallback text correctly, or that API failures remain usable on every device.
- **Recommended action:** In Phase 37, test normal, empty, timeout and failed API states in a real browser at desktop and mobile widths. Do not treat this unknown as a confirmed defect.

### FV-06 — Spotlight currently has live, substantive public profiles

- **Classification:** VERIFIED STRENGTH
- **Priority:** Low
- **Affected URL/files:** `/spotlight/`; `spotlight/spotlight.js`; `spotlight/profile.js`; public endpoint `https://deliver-api.boztik.com/api/public/spotlight?limit=30`
- **Evidence:** The public endpoint returned HTTP 200 with 30 profiles on the first page and a next-page cursor. In that sample, all 30 profiles had a description and tagline, an external website and media; descriptions averaged 90.3 words (minimum 16). Descriptions were unique in the sample and none matched obvious placeholder patterns such as “lorem ipsum,” “coming soon,” or “test profile.” The directory card includes the profile name, category, description and link; the profile template adds a fuller profile description and submitted media/links.
- **Why it matters:** This is evidence against the previous assumption that the public directory is empty or necessarily thin. The directory's visitor value is not limited to external links.
- **Recommended action:** Maintain review/moderation and periodically inspect published profiles for truthful, useful descriptions and safe links. Do not restrict legitimate listings based only on this audit.
- **Limit:** This is a snapshot of the first 30 returned records. It does not certify every profile, owner claim, link destination, or moderation decision.

### FV-07 — Spotlight empty/failure handling and weekly feature state

- **Classification:** VERIFIED STRENGTH
- **Priority:** Low
- **Affected URLs/files:** `/spotlight/`; `/spotlight/profile.html`; `/spotlight/weekly/`; `spotlight/spotlight.js`; `spotlight/profile.js`; `spotlight/spotlight-home.js`
- **Evidence:** Directory requests time out after 10 seconds and failure state presents a retry action and “Directory unavailable” text instead of silently reporting zero profiles. The profile template has loading and failure messages. Homepage Spotlight has explicit no-feature and unavailable fallbacks. On 20 December 2026, the public weekly endpoint returned no current feature and an empty archive; `/spotlight/weekly/` accurately says a feature is coming soon, is `noindex,follow`, is omitted from the sitemap and has no AdSense loader.
- **Why it matters:** A currently empty weekly feature is not an indexable content gap, and the main directory has verified live profiles. Timeout/fallback code is visible in source, although its behavior under simulated failure was not exercised.
- **Recommended action:** Keep the weekly route noindex and out of the sitemap until it has a current feature/archive worth indexing. Browser-test the failure state in Phase 37; no code change is justified by the present evidence.

### FV-08 — Sitemap, canonical and HTTP response consistency

- **Classification:** VERIFIED STRENGTH
- **Priority:** Low
- **Affected URLs/files:** All 56 URLs in `sitemap.xml`; `robots.txt`
- **Evidence:** Sitemap contains 56 distinct `<loc>` URLs, all mapped to repository HTML files. Full GET requests to all 56 URLs returned HTTP 200 with no redirects; all had a title and H1; all 56 canonical URLs exactly matched their sitemap URLs. 27 pages had an explicit robots meta directive and 29 relied on the default index/follow behavior. None had an `X-Robots-Tag` response header. There are no noindex URLs in the sitemap, and no canonical-bearing indexable HTML page outside it was found in the repository scan.
- **Why it matters:** No sitemap status, redirect, canonical mismatch, duplicate URL or indexable-page omission was found in this check.
- **Recommended action:** Keep the current generation/indexation safeguards. This snapshot does not prove Google has crawled, indexed or accepted these URLs.

### FV-09 — Noindex is distinct from robots.txt restrictions

- **Classification:** VERIFIED STRENGTH
- **Priority:** Low
- **Affected URLs/files:** The 26 source HTML pages carrying noindex; `robots.txt`
- **Evidence:** Noindex is used for 26 utility, transactional, private-shell, generated or unfinished pages, including `/learning/dashboard/`, `/learning/exam/`, `/learning/learn/`, `/learning/resume/`, `/learning/thanks/`, `/learning/verify/`, `/spotlight/submit/`, `/spotlight/status/`, `/spotlight/profile.html`, `/spotlight/weekly/`, generated Discover categories/item shell, legacy tool pages and `/404.html`. These pages are not in the sitemap. Representative live GETs returned HTTP 200 with the expected noindex meta; no `X-Robots-Tag` header was present.
- **Robots distinction:** `User-agent: *` disallows `/deliver/`. Named AdSense/Google advertising crawlers also disallow `/deliver/` and `/deliver-v3/`; Googlebot is not generally disallowed from `/deliver-v3/`, allowing it to read the page-level noindex directives. Robots blocking and noindex are different controls: a blocked crawler cannot fetch a page to read its meta directive.
- **Why it matters:** Private and operational routes should not be surfaced as editorial pages, and the crawler directives should be interpreted correctly.
- **Recommended action:** Preserve the distinction and keep private routes out of the sitemap. No current mismatch was identified.

### FV-10 — AdSense code is present, but ad delivery is not established by source

- **Classification:** VERIFIED STRENGTH (code separation) / UNVERIFIED / ACCESS REQUIRED (actual ad delivery)
- **Priority:** Medium
- **Affected files:** `index.html`; `about.html`; `services.html`; `portfolio.html`; `creative-toolkit.html`; 19 `guide-*.html`; `discover/index.html`, `discover/free-games/index.html`, `discover/useful-software/index.html`, five `discover/item/*/index.html`; `spotlight/index.html`; `ads.txt`
- **Evidence:** The AdSense loader script is present on 33 HTML pages: the homepage, About, Services, Portfolio, Creative Toolkit, 19 guide articles, eight indexable Discover pages and the Spotlight directory. No manual `<ins class="adsbygoogle">` unit markup was found in the repository. The loader is absent from all Learning pages, noindex functional/private pages, the Guides landing page, Privacy, Terms, Contact, Support, Deliver and the empty Spotlight weekly page. `ads.txt` contains the publisher declaration `google.com, pub-3739684241868984, DIRECT, f08c47fec0942fa2`.
- **Why it matters:** The source indicates where the AdSense library can load, not whether an ad was actually served, how Auto Ads behaved, or whether a particular rendered page met ad-balance expectations.
- **Recommended action:** Preserve Learning's ad-free treatment. Verify Auto Ads, page exclusions, consent and actual placements in the AdSense account/browser before reapplication. Do not infer either ad display or account-level exclusion from the absence of a manual slot.
- **Access limitation:** AdSense account controls and real ad rendering were not available to this audit.

### FV-11 — Publisher identity and editorial responsibility

- **Classification:** VERIFIED STRENGTH / RECOMMENDATION
- **Priority:** Low
- **Affected URLs/files:** `/`; `/about.html`; `/services.html`; `/portfolio.html`; guide articles; Learning pages
- **Evidence:** The homepage identifies Boztik's creative services and broader platform; About is titled “About the Creator” and uses a first-person creator-led description; Services and Portfolio explain real offerings and show examples; guide pages link to About and identify Boztik as publisher/author. No personal name or credential claim is necessary to understand the published business model.
- **Why it matters:** Clear purpose and honest ownership help users evaluate the source. Google’s helpful-content self-assessment suggests author/site background as a trust question, not a universal author credential requirement.
- **Recommended action:** Optional: keep editorial ownership and review responsibility clear where it helps the reader. Add identity or experience details only with owner approval. Do not invent qualifications, business credentials, testimonials or personal data; do not treat lack of a named author as an AdSense violation.

### FV-12 — Account/review and Search Console facts cannot be established here

- **Classification:** UNVERIFIED / ACCESS REQUIRED
- **Priority:** High (reapplication gate, not a confirmed site defect)
- **Affected URL/files:** AdSense site entry and account settings; Search Console property for `https://www.boztik.com/`
- **Evidence:** No AdSense or Search Console account access was available. Public HTTP responses cannot reveal review status, manual actions, indexed URL decisions, consent configuration, Auto Ads exclusions or Google's prior rejection rationale.
- **Why it matters:** These external facts may affect reapplication readiness, but cannot honestly be presented as verified repository findings.
- **Recommended action:** Owner should check the current AdSense site status, policy center and page exclusions, plus Search Console indexing/manual actions/sitemap processing, before requesting a review.

## Complete sitemap inventory (56 indexable URLs)

All entries returned HTTP 200, no redirect, a title and H1, and an exact self-canonical on 20 December 2026.

**Main site (11):** `/`; `/services.html`; `/creative-toolkit.html`; `/portfolio.html`; `/guides.html`; `/about.html`; `/deliver.html`; `/support.html`; `/contact.html`; `/privacy.html`; `/terms.html`.

**Guides (19):** `/guide-photo-restoration.html`; `/guide-object-removal.html`; `/guide-natural-portrait-retouching.html`; `/guide-faded-photo-colour-correction.html`; `/guide-scanning-old-photos.html`; `/guide-ai-vs-professional-editing.html`; `/guide-overedited-look.html`; `/guide-layers-and-masks.html`; `/guide-image-resolution-dpi.html`; `/guide-jpeg-png-tiff.html`; `/guide-logo-design-brief.html`; `/guide-logo-typography.html`; `/guide-logo-colour.html`; `/guide-logo-variations.html`; `/guide-logo-file-formats.html`; `/guide-logo-brand-guidelines.html`; `/guide-prepare-photos-for-print.html`; `/guide-photo-colour-management.html`; `/guide-sharpening-and-noise-reduction.html`.

**Discover (8):** `/discover/`; `/discover/free-games/`; `/discover/useful-software/`; `/discover/item/gimp/`; `/discover/item/krita/`; `/discover/item/inkscape/`; `/discover/item/bitwarden/`; `/discover/item/photopea/`.

**Learning Hub (17):** `/learning/`; `/learning/courses/practical-ai-productivity/`; `/learning/courses/cybersecurity-digital-safety/`; `/learning/courses/data-analysis-spreadsheets/`; `/learning/courses/advanced-workplace-productivity/`; `/learning/courses/digital-marketing-social-media/`; `/learning/courses/project-management-coordination/`; `/learning/courses/graphic-design-fundamentals/`; `/learning/courses/small-business-entrepreneurship/`; `/learning/courses/career-launch-professional-readiness/`; `/learning/resources/`; `/learning/resources/write-better-ai-prompts/`; `/learning/resources/spot-and-report-phishing/`; `/learning/resources/clean-spreadsheet-data/`; `/learning/resources/build-your-first-pivottable/`; `/learning/resources/add-online-course-certificates-to-your-cv/`; `/learning/privacy/`.

**Spotlight (1):** `/spotlight/`.

## Official Google guidance checked

These are official sources used to ground the recommendations. Google’s guidance does not establish a universal word count, page count, named-author requirement, or guaranteed AdSense approval outcome.

- [Google AdSense content and user experience](https://support.google.com/adsense/answer/10015918) — unique and valuable content, user experience, originality, duplication and navigation.
- [Google Publisher Policies](https://support.google.com/adsense/answer/10502938) — publisher policy requirements; no content-policy violation was identified by this source-only review.
- [Creating helpful, reliable, people-first content](https://developers.google.com/search/docs/fundamentals/creating-helpful-content) — self-assessment includes originality, usefulness and source background; it explicitly rejects writing to a supposed preferred word count.
- [Spam policies for Google Web Search](https://developers.google.com/search/docs/essentials/spam-policies) — relevant to content created primarily to manipulate Search, doorway pages, scraped content and inaccessible JavaScript content.
- [Understand JavaScript SEO basics](https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics) — Google processes JavaScript through crawl, rendering and indexing stages; JavaScript can be indexed, but successful rendering should be tested.
- [Robots meta tag and `X-Robots-Tag` specifications](https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag) and [Introduction to robots.txt](https://developers.google.com/search/docs/crawling-indexing/robots/intro) — page-level noindex and crawl restrictions are distinct; crawlers must be allowed to fetch a page to read its meta directive.

The site owner's prior rejection label is recorded as **“Low-value content” (16 December 2026)**. This audit cannot verify the account notice itself or determine Google's page-specific reasoning.

## Final status

1. **Confirmed issues requiring remediation:** No confirmed in-repository content, sitemap, canonical, HTTP-status or ad-unit defect requiring site changes was found in this validation. The confirmed error in the previous audit's guide table has been corrected here. Browser-rendered behavior and account-side controls remain unchecked, not confirmed defects.
2. **Areas already satisfactory:** The 19-guide inventory is distinct and substantive; nine courses contain 205 lessons with meaningful instructional structures; curated Discover pages add practical static guidance; the live first-page Spotlight sample contains described profiles; all sitemap URLs were consistent on GET; private/functional pages use noindex or crawler restrictions as appropriate; Learning remains ad-free in source.
3. **Items requiring Search Console or AdSense access:** AdSense site-review status and rejection details; account policy center; Auto Ads and page exclusions; consent messaging; actual ads served; Search Console sitemap/canonical/indexing decisions; manual actions/security issues. None is claimed as verified.
4. **Prioritised Phase 37 remediation plan (not started):**
   - **P1 — Owner-side readiness check:** review the AdSense account and Search Console property, record the actual status and close any account-side issues before considering reapplication.
   - **P2 — Browser-rendered QA:** inspect `/discover/`, `/discover/free-games/`, `/spotlight/` and a dynamic profile at desktop/mobile sizes; test normal, empty, slow and failed API states. Confirm displayed content and noindex behavior after rendering. Implement code changes only if this identifies a reproducible defect.
   - **P3 — UGC/editorial quality spot-check:** review published Spotlight profiles across pagination for meaningful descriptions, accurate categories and safe outbound destinations; sample Discover summaries against their attributed sources. Correct only concrete inaccuracies, moderation failures or misleading states.
   - **P4 — Targeted maintenance:** update a Guide, course or software page only when a specific factual error, obsolete instruction or user-observed usability problem is found. Preserve ad-free Learning and do not rewrite for word count.
5. **Ready to reapply?** The content and technical source evidence is materially stronger than a thin/empty-site scenario, and this validation found no confirmed repository blocker. **Readiness cannot yet be confirmed** because account state, indexing decisions, consent/exclusions and rendered browser behavior are not verified. Do not reapply until P1–P3 are complete and any concrete defects found are resolved. AdSense approval remains Google's decision.
