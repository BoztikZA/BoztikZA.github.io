# Premium Supabase workbook storage runbook

This runbook covers the application controls and the separately gated operator steps for the dedicated private Supabase Storage bucket used for Premium workbook PDFs.

## Current safety model

- The bucket name is fixed in the Worker as `premium-workbooks`.
- The Worker verifies that the bucket exists, is private, has an exact 10 MiB (10,485,760-byte) file-size limit, and allows only the `application/pdf` MIME type.
- The Supabase service-role credential is read only by the Worker. It must never be exposed to browser code, generated pages, source control, logs, screenshots, or support messages.
- D1 is the source of truth for the active provider and immutable workbook key.
- R2 remains the rollback copy after migration. Migration does not delete the R2 object.
- The Worker changes the D1 provider pointer only after a separate authenticated Supabase read-back passes exact byte-count and SHA-256 checks.
- A failed upload or read-back leaves R2 active. There is no automatic fallback and no automatic object deletion.
- The existing `deliveries` bucket is unrelated and must not be reused for Premium workbooks.

## Read-only readiness preflight

An authenticated Command Centre admin can use **Check Supabase setup**, which calls:

`GET /api/admin/learning/premium/storage-readiness`

This performs only an authenticated GET of the dedicated bucket configuration. It does not create a bucket, list or download workbook objects, upload files, change D1, or write secrets. The response reports one bounded status:

- `not_configured` — one or both Worker secrets are absent.
- `invalid_configuration` — the project URL or required configuration is invalid.
- `bucket_unavailable` — the bucket is missing or Supabase could not be reached/authenticated.
- `bucket_invalid` — the bucket exists but does not meet the private/10 MiB/PDF-only contract.
- `ready` — the exact bucket configuration passed validation.

The response never includes the project URL, service-role credential, or raw upstream response. A `ready` result is a point-in-time configuration check only. It does **not** verify object listing, upload, download, read-back integrity, or migration readiness end-to-end, and it is not authorization to migrate a workbook.

## Production setup checklist — do not perform without explicit approval

These are manual production changes, separate from application code and pull-request checks. Do not infer approval to perform them from a passing PR or a successful preview deployment.

### 1. Create the dedicated bucket in Supabase

In the correct Supabase project (**Boztik Deliver**, project ref `hwcxxotgtqchcriascti`):

1. Open **Storage** in the Supabase Dashboard.
2. Create a new bucket named exactly `premium-workbooks`.
3. Keep **Public bucket** disabled.
4. Set the file-size limit to exactly **10 MiB** (10,485,760 bytes).
5. Set allowed MIME types to exactly one entry: `application/pdf`.
6. Save and verify the bucket details in the Dashboard.

Do not create it in another project, change the existing `deliveries` bucket, or make the Premium bucket public. Do not create or modify bucket metadata using direct SQL; use the Supabase Storage Dashboard/API.

### 2. Configure Worker secrets

Only after the bucket has been reviewed and created:

1. Open the Cloudflare dashboard for the Worker that serves `deliver-api.boztik.com`.
2. Under the Worker’s **Settings → Variables and Secrets**, add:
   - `SUPABASE_URL`: the HTTPS project URL for the approved Boztik Deliver Supabase project (origin only; no path, query, or trailing custom endpoint).
   - `SUPABASE_SERVICE_ROLE_KEY`: the project’s service-role secret.
3. Store both as encrypted secrets where the dashboard offers that option. Never add them to Pages build variables, public environment files, D1, GitHub, client-side JavaScript, or a commit.
4. Save the settings and follow Cloudflare’s required deployment/restart procedure for the Worker environment.
5. Do not paste either secret into this runbook, a chat message, a screenshot, a test fixture, or a support ticket.

The service-role key is highly privileged. Restrict dashboard access to trusted operators. If it is exposed, rotate it in Supabase and update the Worker secret immediately.

### 3. Verify configuration without moving content

1. Sign in to the deployed Command Centre with an authorized admin account.
2. Open the Premium Supabase storage section and select **Check Supabase setup**.
3. Continue only if the result is `ready`.
4. If the result is not `ready`, stop. Correct the project/bucket/secret configuration and repeat the read-only check. Do not work around a failed check or weaken the bucket contract.
5. Record the date, operator, result, and non-sensitive reference to the change. Never record secret values.

This preflight confirms only that the Worker can authenticate and read the bucket’s configuration. It does not prove that a workbook can be uploaded or downloaded.

## Controlled workbook migration — separate approval required

Do not migrate any production workbook until the course master PDF, publication metadata, learner entitlement/download path, personalized PDF output, rollback procedure, and production release have been reviewed. A passing CI run or `ready` preflight is not sufficient approval.

Use the authenticated Command Centre action, which calls:

`POST /api/admin/learning/premium/content/{courseSlug}/migrate-workbook`

The JSON body must include a meaningful `reason` of 10–300 characters. For each individually approved course, the Worker:

1. Verifies the currently published R2 master against its size and SHA-256 metadata.
2. Uploads to the matching immutable key in the dedicated bucket.
3. Reads the object back in a separate request and verifies exact bytes and SHA-256.
4. Changes the D1 provider pointer with compare-and-swap only if the publication has not changed.
5. Retains the R2 object and writes an audit event.

Migrate one course at a time. After each approved migration, verify the active provider in the Command Centre and test the learner download using an authorized test enrolment. Confirm the downloaded personalized PDF contains the expected learner name and unique learner code, opens correctly, and does not expose the master object URL or service-role credential. Do not use a real learner’s personal data for a test unless that use is authorized.

If upload succeeds but read-back fails, D1 remains on R2. Correct the underlying availability/configuration issue and retry the same migration route. The retry uses the same immutable key and verifies the object again before switching the pointer.

## Restore the active workbook to R2

Use the authenticated Command Centre restore action, which calls:

`POST /api/admin/learning/premium/content/{courseSlug}/restore-r2`

Include a meaningful audit `reason`. The Worker verifies the retained R2 object and uses compare-and-swap before changing the active provider pointer. The Supabase copy is retained. A concurrent republish causes a conflict instead of restoring a stale pointer.

After a restore, verify that the active provider is R2 and that an authorized learner download succeeds. Do not delete the Supabase copy as part of recovery.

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

- **Bucket missing or public/misconfigured:** do not migrate. Correct the bucket settings, then rerun the read-only readiness check.
- **Readiness check says unavailable:** check the project URL, Worker secret presence, Supabase availability, and service-role credential validity without exposing secret values. Do not migrate.
- **Upload failure:** R2 remains active. Review availability and retry only after the cause is understood.
- **Read-back failure after upload:** R2 remains active; retry is safe because the immutable object key is reused and read-back is repeated.
- **Publication changed during migration:** refresh the publication state and retry only against the current row. Do not force a provider pointer.
- **Supabase download failure after migration:** use the explicit audited R2 restore route after verifying the retained R2 copy. Do not add automatic fallback.
- **Inventory is incomplete or malformed:** treat the result as unavailable, not as an empty inventory. Do not delete anything based on a failed or partial scan.
- **Object age is unknown:** leave it unclassified and retained until trustworthy age evidence exists.
- **Service-role credential exposure:** stop storage operations, rotate the credential in Supabase, update the Worker secret through the approved secret-management process, and review access/audit records.

## Scope and approval gates

This runbook is operational guidance only. It does not create the production bucket, configure Worker secrets, migrate production objects, deploy production code, or merge pull requests. Each of those is a separate action requiring explicit review and approval. Keep R2 intact until the Supabase path has been proven and the rollback path remains available.
