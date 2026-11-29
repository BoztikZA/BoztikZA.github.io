# Creative Toolkit analytics rollout

This feature adds a separate Command Centre report for outbound extension-store referrals.

## What it measures
- Clicks from tagged Boztik pages to Chrome Web Store and Microsoft Edge Add-ons.
- Coarse browser family, store destination, page placement and broad referrer category.
- Daily aggregates using the existing SAST analytics day boundary.

It does **not** measure completed installs or store downloads. The stores do not provide a reliable installation callback to Boztik's website. Use the publisher dashboards for confirmed install figures where those are available.

## Data and storage safeguards
- Migration `0025_toolkit_install_analytics.sql` creates a small D1 aggregate table.
- No R2 objects are created. No extension packages, screenshots, visitor files or other media are uploaded.
- No per-click rows, session identifiers, names, email addresses, raw IP addresses, raw user-agent strings or full referrer URLs are stored.
- The public endpoint is same-origin checked, category-validated, rate-limited and controlled by `PAGE_ANALYTICS_ALLOWED`.
- The public tracker honours Do Not Track, Global Privacy Control and the Command Centre's `boztik_analytics_optout=1` preference.

## Production rollout
The GitHub Pages frontend and the Cloudflare Worker are deployed separately. After the PR is merged and the repository is updated locally:

1. Open PowerShell in `D:\\Boztik Website\\deliver\\worker-api`.
2. Run `npm ci` if dependencies are not installed.
3. Apply the additive D1 migration: `npm run db:migrate:remote`.
4. Confirm Wrangler reports migration `0025_toolkit_install_analytics.sql` as applied.
5. Deploy the Worker: `npm run deploy`.
6. Open Command Centre → Analytics, choose a period, and refresh the Creative Toolkit section.
7. Test a store link from the homepage or Creative Toolkit page. The selected period should show one additional click after refresh.

The existing public pages remain functional if the Worker deployment is delayed: the new tracker fails silently and never blocks store navigation. The new Command Centre panel will show an unavailable-route message until the Worker deployment is complete.

## Rollback
The feature is additive. If necessary, revert the frontend and Worker code in Git. Leave the aggregate table in place; do not drop it as part of a routine rollback. No existing analytics or Deliver tables are changed.
