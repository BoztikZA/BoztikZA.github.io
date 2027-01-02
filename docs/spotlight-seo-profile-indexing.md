# Boztik Spotlight — Individual Profile SEO & Indexing Architecture

## 1. Current State (Problem)

Public profiles currently load client-side through:
`https://www.boztik.com/spotlight/profile.html?slug=<slug>`

Because the HTML file is static and shared across all slugs, it carries:
`<meta name="robots" content="noindex,follow">`

This prevents individual approved profiles from being indexed cleanly by search engines with unique titles, meta descriptions, canonical URLs, Open Graph tags, and structured data.

Meanwhile, the Cloudflare Worker **already** has a server-rendered route:
`GET https://deliver-api.boztik.com/api/public/spotlight/share/:slug`
(`deliver/worker-api/src/routes/spotlight.ts:301-332`), which generates dynamic `<title>`, `<meta name="description">`, Open Graph, and Twitter Card tags — but returns `X-Robots-Tag: noindex` and redirects visitors back to `profile.html?slug=...`.

## 2. Recommended Architecture-Compatible Solution

Do **not** introduce a heavy SPA/SSR framework. Use the existing Cloudflare Pages + Cloudflare Worker stack:

### Option A (Recommended): Server-Rendered Profile Route via Cloudflare Worker
Route `https://www.boztik.com/spotlight/p/<slug>/` through a Worker route (or Pages Function calling D1 / the existing public profile query):

- Query strictly:
  `WHERE slug=? AND status='published' AND suspended=0 AND (listing_expires_at IS NULL OR listing_expires_at>?)`
- **If found (approved, published, live, not suspended):**
  - Return HTTP `200`, `Content-Type: text/html; charset=utf-8`, `X-Robots-Tag: index,follow`.
  - Render full semantic HTML containing:
    - Unique `<title>`: `<display_name> — <category> | Boztik Spotlight`
    - Unique `<meta name="description">` from approved `tagline` / `description` (truncated cleanly at ≤160 chars, HTML-escaped).
    - `<link rel="canonical" href="https://www.boztik.com/spotlight/p/<slug>/">`
    - Open Graph (`og:type="profile"`, `og:title`, `og:description`, `og:url`, `og:image`, `og:image:alt`) & Twitter Card tags.
    - JSON-LD (`BreadcrumbList` + `Person` or `Organization` with `name`, `description`, `url`, `sameAs` for verified `https://` website/social links only).
    - Descriptive `<img alt="...">` using approved `display_name` and `category`.
    - Visible breadcrumbs (`Home / Spotlight / <display_name>`).
    - Full approved public description, category, website, social links, and approved gallery.
    - Never render `contact_email`, `owner_token_hash`, pending edit drafts, or internal moderation notes.
- **If pending, rejected, suspended, private, or unpublished:**
  - Return HTTP `404` with `X-Robots-Tag: noindex,nofollow`.
- **If previously published and expired/removed:**
  - Return HTTP `410 Gone` (or `404`) with `X-Robots-Tag: noindex,follow` and a link back to `/spotlight/`.
- **Legacy URL preservation:**
  - Keep `spotlight/profile.html?slug=<slug>` working. Once `/spotlight/p/<slug>/` is live, return a `301` redirect from `/spotlight/profile.html?slug=<slug>` or point its canonical tag to `/spotlight/p/<slug>/`.

### Dynamic Sitemap
Expose a generated sitemap endpoint (or build-time artifact) containing **only** approved, published, non-suspended, non-expired profiles:
- `GET /sitemap-spotlight.xml` (or appended during CI build) referencing `https://www.boztik.com/spotlight/p/<slug>/` with `<lastmod>` derived from `updated_at`/`published_at`.
- Strictly exclude draft, pending, rejected, suspended, expired, and private profiles, plus `/spotlight/status/` and `/spotlight/submit/`.

## 3. Why Not Implemented Directly in This Frontend PR?

Modifying Cloudflare Worker routes, DNS/Pages route bindings, or D1 queries belongs in the backend PR stack alongside PR #620 and PR #670. Keeping `spotlight/profile.html` as `noindex,follow` today prevents thin duplicate pages from being indexed before the real SSR profile route exists.
