# Premium Supabase workbook storage runbook

This runbook describes the application-level controls for the dedicated private Supabase Storage bucket used for Premium workbook PDFs.

## Current safety model

- The bucket name is fixed in the Worker as `premium-workbooks`.
- The Worker verifies that the bucket exists, is private, has a 10 MiB file-size limit, and allows only `application/pdf`.
- The Supabase service-role credential is read only by the Worker. It must never be exposed to browser code, generated pages, logs, or support messages.
- D1 is the source of truth for the active provider and immutable workbook key.
- R2 remains the rollback copy after migration. Migration does not delete the R2 object.
- The Worker changes the D1 provider pointer only after a separate authenticated Supabase read-back passes exact byte-count and SHA-256 checks.
- A failed upload or read-back leaves R2 active. There is no automatic fallback and no automatic object deletion.

## Read-only readiness preflight

Before attempting a workbook migration, an authenticated Command Centre admin can call:

`GET /api/admin/learning/premium/storage-readiness`

This performs only an authenticated GET of the dedicated bucket configuration. It does not create a bucket, list or download workbook objects, upload files, change D1, or write secrets. The response reports one bounded status:

- `not_configured` — one or both Worker secrets are absent.
- `invalid_configuration` — the project URL or required configuration is invalid.
- `bucket_unavailable` — the bucket is missing or Supabase could not be reached/authenticated.
- `bucket_invalid` — the bucket exists but does not meet the private/10 MiB/PDF-only contract.
- `ready` — the exact bucket configuration passed validation.

The response never includes the project URL, service-role credential, or raw upstream response. A `ready` result is a point-in-time configuration check, not authorization to migrate a workbook; migration still requires a separate reviewed release and an audited per-course action.

## Production prerequisites

Before enabling migration in production:

1. Create a dedicated Storage bucket named `premium-workbooks`.
2. Set it to private.
3. Set the file-size limit to 10 MiB.
4. Restrict allowed MIME types to `application/pdf`.
5. Configure `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` as Worker secrets. Do not put either value in client-side configuration.
6. Confirm the deployed Worker can read the bucket configuration and list/read objects using its server-side credential.

The existing `deliveries` bucket is not a substitute and must not be reused for Premium workbooks.

## Migrate a published workbook

Use the authenticated Command Centre route:

`POST /api/admin/learning/premium/content/{courseSlug}/migrate-workbook`

The JSON body must include a meaningful `reason` of 10–300 characters. The Worker:

1. Verifies the currently published R2 master against its size and SHA-256 metadata.
2. Uploads to the matching immutable key in the dedicated bucket.
3. Reads the object back in a separate request and verifies exact bytes and SHA-256.
4. Changes the D1 provider pointer with compare-and-swap only if the publication has not changed.
5. Retains the R2 object and writes an audit event.

If upload succeeds but read-back fails, D1 remains on R2. Correct the underlying availability/configuration issue and retry the same migration route. The retry uses the same immutable key and verifies the object again before switching the pointer.

## Restore the active workbook to R2

Use the authenticated Command Centre route:

`POST /api/admin/learning/premium/content/{courseSlug}/restore-r2`

Include a meaningful `reason`. The Worker verifies the retained R2 object and uses compare-and-swap before changing the active provider pointer. The Supabase copy is retained. A concurrent republish causes a conflict instead of restoring a stale pointer.

## Read-only Supabase orphan inventory

Use:

`POST /api/admin/learning/premium/content/supabase-orphans`

Example body:

```json
{
  "graceDays": 7,
  "limit": 50,
  "reason": "Review aged unreferenced Premium workbook objects"
}
```

The route requires the existing admin session and a written audit reason. It:

- Lists only under `learning-premium/workbooks/` in the fixed `premium-workbooks` bucket.
- Uses name-sorted, bounded pages and rejects malformed, repeated, or unexpected object entries.
- Compares object keys with the published D1 workbook pointers before and after the remote scan.
- Reports only objects older than the selected 7–90 day grace period as candidates.
- Reports missing creation timestamps as unknown age; unknown-age objects are not classified as stale.
- Caps the displayed candidate list while reporting the complete candidate count.
- Writes success/failure audit events without recording credentials or raw upstream responses.

**An inventory candidate is not authorization to delete it.** The route is read-only and never deletes objects. Any future cleanup operation must be separately designed with explicit review, a second current-pointer check, retention protections, and its own approval/audit trail.

## Recovery and incident handling

- **Bucket missing or public/misconfigured:** do not migrate. Correct the bucket settings, then retry after the Worker verifies the exact private configuration.
- **Upload failure:** R2 remains active. Review availability and retry.
- **Read-back failure after upload:** R2 remains active; retry is safe because the immutable object key is reused and read-back is repeated.
- **Publication changed during migration:** refresh the publication state and retry only against the current row. Do not force a provider pointer.
- **Supabase download failure after migration:** use the explicit audited R2 restore route after verifying the retained R2 copy. Do not add automatic fallback.
- **Inventory is incomplete or malformed:** treat the result as unavailable, not as an empty inventory. Do not delete anything based on a failed or partial scan.
- **Object age is unknown:** leave it unclassified and retained until trustworthy age evidence exists.

## Scope

This application code and runbook do not create the production bucket, configure Worker secrets, migrate production objects, deploy production code, or merge pull requests. Those remain separate, explicitly reviewed operational steps.
