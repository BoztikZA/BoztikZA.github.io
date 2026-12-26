# Premium workbook storage migration runbook

Status: first code tranche implemented on the draft feature branch; not released. The D1 provider migration, Worker adapter, audited admin copy operation, and provider-aware learner workbook retrieval are implemented in code. No production bucket has been created, no secrets have been configured, no workbook has been copied, and no production data or R2 object has been changed.

## Decision

Keep Cloudflare Worker + D1 as the authority for learner identity, PayPal verification, entitlement checks, download throttling, and audit records. Move only Premium workbook master PDF bytes to a dedicated **private** Supabase Storage bucket named `premium-workbooks`.

Keep the existing R2 objects as rollback copies until the Supabase copies and the Worker read path have passed the verification and soak criteria below. Do not reuse the existing Deliver `deliveries` bucket.

## Required server configuration

The Worker will eventually need these backend-only settings:

- `SUPABASE_URL` — project URL.
- `SUPABASE_SERVICE_ROLE_KEY` — secret; never expose to browser code, HTML, logs, or repository files.
- The bucket name is currently a fixed server-side constant: `premium-workbooks` (not a browser setting).

The bucket must remain private. Browser clients must not receive a service-role key or a reusable public master-file URL. The Worker must check the learner entitlement before retrieving any workbook bytes.

## Migration phases

### Phase 0 — inventory and baseline (read-only)

- Enumerate every published Premium workbook row in D1.
- Read the referenced R2 object and verify its size and SHA-256 against D1 metadata.
- Record the course slug, object key, version, byte count, and digest in a migration report.
- Confirm the Supabase project is healthy and the target bucket does not already exist.
- Do not overwrite or delete any object.

### Phase 1 — private storage and adapter

- [ ] Create the dedicated private bucket with `public = false`, `file_size_limit = 10485760` (10 MiB), and `allowed_mime_types = ["application/pdf"]` only. The Worker now reads the bucket configuration through the authenticated Storage API before Supabase workbook reads and before any migration upload; a missing, public, or differently restricted bucket fails closed.
- [x] Add a server-only Supabase Storage adapter to the Worker. Requests require HTTPS and a Supabase project host; the service-role key is used only in server-side headers.
- [x] Add an explicit `storage_provider` field to D1 publication metadata. Existing rows default to `r2`; the existing `r2_key` is retained as the immutable object key for either provider.
- [x] Keep R2 as the default provider until a workbook is individually verified.
- [x] Treat non-2xx responses, missing objects, size mismatches, and digest mismatches as failures. No unverified fallback is used.
- [x] Stream Supabase workbook responses into a fixed-size buffer capped by the published byte count; reject immediately when the stream crosses the limit, even when `Content-Length` is absent or incorrect.
- [ ] Create/configure the private bucket and set Worker secrets only after the code PR is reviewed and merged with explicit approval. Keep bucket visibility and restrictions locked down in Supabase; the Worker rechecks configuration at access time, but cannot prevent a project administrator from making a public object URL accessible outside the Worker.

### Phase 2 — controlled copy

- [x] Add the admin-only endpoint `POST /api/admin/learning/premium/content/{courseSlug}/migrate-workbook`; it requires the existing admin session and a written reason for the audit log.
- [x] Add explicit rollback endpoint `POST /api/admin/learning/premium/content/{courseSlug}/restore-r2`; it verifies the retained R2 master before switching the D1 pointer and keeps the Supabase copy.
- [x] Copy one published workbook at a time from R2 to Supabase using the private Storage API.
- [x] Verify the uploaded object's size and SHA-256 with a separate authenticated read-back.
- [x] Only after read-back verification, update that workbook's provider pointer in D1 using a compare-and-swap against object key, digest, size, and publication version.
- [x] If any step fails, leave the D1 pointer on R2 and retain both copies for investigation.
- [x] Make retries idempotent and verify an already-migrated object before reporting success.
- [x] Record failed migration and rollback outcomes in the admin audit log with course, publication version, provider, bounded error code, and operator reason; never log service credentials or raw upstream response bodies.
- [x] Ensure a newly published workbook always returns to R2 as its provider until that new version is migrated and verified.
- [ ] Run the migration against the real private bucket after bucket setup, secret configuration, tests, and explicit release approval.

### Phase 3 — learner delivery

- Keep entitlement validation, learner/course isolation, throttling, download audit, personalized copy generation, and `private, no-store` response headers in the Worker.
- [x] Retrieve the master from the provider recorded in D1 for workbook downloads; course and exam JSON remain on R2.
- Verify the master size and SHA-256 before personalisation.
- [x] Do not return a Supabase URL or storage credential to the browser.
- Measure Worker CPU and memory with representative PDFs and test on mobile-sized clients before release. A passing CI run alone does not establish safe production CPU headroom.

### Phase 4 — verification and rollback

Required checks:

1. Two different entitled learners receive different personalized copies.
2. A learner without entitlement receives no workbook bytes.
3. Revoked access is rejected on the next request.
4. The master object remains unchanged.
5. The personalized download checksum and byte count are logged.
6. Missing, malformed, oversized, or digest-mismatched masters fail closed.
7. Supabase outage or timeout does not expose a public URL or bypass entitlement checks.
8. A rollback pointer change restores R2 delivery without deleting the Supabase copy.
9. Repeated migration requests are safe and do not create duplicate publication versions.
10. Worker CPU, memory, latency, and error rates are measured for the largest supported workbook.

R2 originals must not be deleted as part of this migration. Removal requires a separate retention decision after a successful production soak and explicit approval.

## Existing independent Supabase security finding

The Supabase security advisor reports that `public.delivery_files_orphan_archive` has RLS disabled. The advisor's suggested SQL is:

```sql
ALTER TABLE public.delivery_files_orphan_archive
ENABLE ROW LEVEL SECURITY;
```

Do not run this blindly: enabling RLS without appropriate policies can break legitimate access. Inspect the table's intended access path and policies, then handle it in a separate reviewed security change. It is not part of the Premium workbook migration.

## Release controls

- Work on a dedicated feature branch and open a draft PR.
- Require CI and review of the cumulative diff before merge.
- Do not merge, deploy, change production secrets, or delete R2 objects without explicit approval.
