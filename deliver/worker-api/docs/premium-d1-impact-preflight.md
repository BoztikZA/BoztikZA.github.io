# Premium D1 read-only data-impact snapshot

**Preparation only. This command does not authorise or perform a production change.**

Run from `deliver/worker-api` with the Cloudflare account ID you expect Wrangler to be authenticated against:

```bash
CLOUDFLARE_ACCOUNT_ID=<32-character-account-id> npm run db:premium:impact
```

The script performs these checks in order:

1. Calls `wrangler whoami --json` and confirms the active credentials expose the configured account ID.
2. Calls `wrangler d1 info boztik-deliver --json` and confirms the live database UUID is exactly `280c1ef6-fdd7-4dda-90d9-55686e25ea2f`.
3. Reads the D1 migration ledger and requires the latest applied migration to be `0040_spotlight_cleanup_retries.sql`.
4. Checks that none of the Premium migration records or Premium tables already exist.
5. Counts rows in a small fixed allow-list of existing Learning tables that may be relevant to certificate/progress verification.

The output contains migration metadata and aggregate counts only. It does not select learner names, email addresses, payment references, certificate codes, profile content or other row data. Every SQL statement is a single fixed `SELECT`, executed with Wrangler's explicit `--remote --json` flags. The script refuses on an account mismatch, database mismatch, unexpected migration state, missing baseline certificate table, malformed output or query failure.

## Important limits

- This is a point-in-time snapshot, not a backup and not proof that a backup can be restored.
- Counts must be captured again immediately before the approved migration window; normal application activity can change them.
- The script intentionally refuses once any Premium migration/table is present. It is a pre-migration baseline tool, not a post-migration health check.
- It does not run `wrangler d1 migrations apply`, `npm run db:migrate:remote`, export/import, DDL, DML, or any deployment.
- Never commit the snapshot output to Git if it contains operational details that should remain in the private change record.

## Offline test

```bash
npm run test:premium-d1-impact
```

The test uses mocked Wrangler responses and verifies refusal paths. It does not connect to Cloudflare or query production.
