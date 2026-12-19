# AdSense quality remediation — Phases 1 and 2

## Scope and branch

- Branch: `fix/adsense-quality-remediation`
- Base: `main` / `origin/main` at `f57e9ad`
- Branch push: performed to the PR branch. Production deployment and merge: not performed.
- Audit input: `ADSENSE_QUALITY_AUDIT.md` was deliberately left untracked and unchanged.

## Changes made

### Navigation
### Guides and Learning Hub navigation clarity

A follow-up inspection found that the 19 individual guide articles and the guide directory labelled their current `guides.html` navigation destination as “Learn”, even though that destination is the practical Guides library and the separate Learning Hub lives at `/learning/`. The current navigation label on all 20 guide pages is now “Guides”. A public-site regression test checks that the guide pages do not mislabel this destination as “Learn”. This corrects the destination label without changing the page layout or removing the separate Learning Hub links.


The reported `Learn` navigation mismatch was inspected across public HTML. No current visible `Learn` link targets `guides.html`: the links already lead to `/learning/`, while `Guides` remains a separate destination. No mechanical navigation rewrite was made.

### Homepage clarity

The homepage platform introduction now states, in one concise paragraph, that Boztik brings together creative services and tools, curated Discover resources, free Learning Hub courses, reviewed Spotlight profiles and practical creative guides. This preserves the existing design and avoids unsupported claims.

### Discover usefulness and failure states

Discover retains its static editorial guidance, official-source links, verification labels and static software library. Its existing single public API request now has a ten-second timeout that remains active through both response-header receipt and JSON-body parsing. A failed or timed-out request follows the existing truthful fallback path instead of leaving a loading message indefinitely. Free Games continues to direct visitors to the official Epic and Steam pages; other feeds direct visitors back to the curated Discover overview. No request, listing, offer, source or backend logic was added.

### Discover indexability

Editor’s Picks is now explicitly noindex, like the other thin/generated Discover category pages. The generator also asserts that Tech News, Gaming News, Game Deals, Software Deals, Editor’s Picks and the dynamic item shell cannot enter the Discover sitemap block. The generated pages were rebuilt to reference the timeout-enabled Discover script.

### Spotlight directory resilience

Spotlight already supplied static directory context, review information, a useful empty state and a substantive weekly fallback. Its existing directory request now times out after ten seconds and displays the existing retryable unavailable state rather than loading forever. No profile, submission, visibility, rotation, privacy or backend behaviour changed.

## Files modified

- `index.html`
- `discover/discover.js`
- `spotlight/spotlight.js`
- `deliver/worker-api/scripts/discover-build.mts`
- Generated Discover pages: overview, category pages, the five published item guides and the dynamic item shell, solely to update the Discover script version.

## Verification performed

| Check | Actual result |
| --- | --- |
| `node --check discover/discover.js` | Passed |
| `node --check spotlight/spotlight.js` | Passed |
| `npm run discover:build` | Passed; generated pages rebuilt |
| `npm run test:discover` | Passed: 52 Discover tests plus duplicate-query test |
| `npm run discover:check` | Passed: 16 generated pages up to date |
| `npm run test:sitemap-lastmod` | Passed: 9 tests |
| `npm run test:spotlight-seo` | Passed: 6 tests |
| `npm run test:public-site` | Passed: 20 tests |
| `npm run test:spotlight` | Passed: Spotlight regression suite |
| Static checks | Passed: no `Learn` link targets `guides.html`; required noindex Discover paths are absent from `sitemap.xml`; every sitemap page has exactly one H1; `git diff --check` passed |

The automated suites validate existing fallback/error handling and static output. The follow-up timeout correction keeps the deadline active until JSON parsing completes; a dedicated browser-level simulation of a stalled response body has not yet been run. The Discover and Spotlight suites intentionally print simulated storage-error messages while testing recovery paths; their commands exited successfully.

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

## Commit

The implementation is committed on the separate GitHub branch; the audit input is excluded from the commit. Follow-up timeout correction: `1b9ce4cb8620c06e04d19134343cc0937f5904bd`. The subsequent documentation commit is `15ebc1af57b15e188c8ba30e6c9027a6c8b4ca42`. GitHub Actions PR workflow run `50488446914` completed successfully for that head commit. Browser-level stalled-body simulation and live production verification remain outstanding.
