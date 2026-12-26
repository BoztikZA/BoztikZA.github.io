# Premium workbook storage migration runbook

Status: implementation plan only. This document does not change production storage, create a bucket, upload files, or alter learner delivery.

## Decision

Keep Cloudflare Worker + D1 as the authority for learner identity, PayPal verification, entitlement checks, download throttling, and audit records. Move only Premium workbook master PDF bytes to a dedicated **private** Supabase Storage bucket named `premium-workbooks`.

Keep the existing R2 objects as rollback copies until the Supabase copies and the Worker read path have passed the verification and soak criteria below. Do not reuse the existing Deliver `deliveries` bucket.

## Required server configuration

The Worker will eventually need these backend-only settings:

- `SUPABASE_URL` — project URL.
- `SUPABASE_SERVICE_ROLE_KEY` — secret; never expose to browser code, HTML, logs, or repository files.
- `PREMIUM_SUPABASE_BUCKET` — `premium-workbooks`.

The bucket must remain private. Browser clients must not receive a service-role key or a reusable public master-file URL. The Worker must check the learner entitlement before retrieving any workbook bytes.

## Migration phases

### Phase 0 — inventory and baseline (read-only)

- Enumerate every published Premium workbook row in D1.
- Read the referenced R2 object and verify its size and SHA-256 against D1 metadata.
- Record the course slug, object key, version, byte count, and digest in a migration report.
- Confirm the Supabase project is healthy and the target bucket does not already exist.
- Do not overwrite or delete any object.

### Phase 1 — private storage and adapter

- Create the dedicated private bucket with a conservative file-size limit and PDF MIME allow-list.
- Add a server-only Supabase Storage adapter to the Worker.
- Keep the storage provider explicit in the publication metadata; do not infer provider from a filename or URL.
- Keep R2 as the default provider until migration verification is complete.
- Treat non-2xx responses, missing objects, size mismatches, and digest mismatches as failures. Never silently fall back to an unverified copy.

### Phase 2 — controlled copy

- Copy one published workbook at a time from R2 to Supabase.
- Verify the uploaded object's size and SHA-256 by reading it back.
- Only after read-back verification, atomically update that workbook's storage-provider pointer in D1 using a version compare-and-swap.
- If any step fails, leave the D1 pointer on R2 and retain both copies for investigation.
- Make the operation idempotent so a retry cannot publish a partial or unverified object.

### Phase 3 — learner delivery

- Keep entitlement validation, learner/course isolation, throttling, download audit, personalized copy generation, and `private, no-store` response headers in the Worker.
- Retrieve the master from the provider recorded in D1.
- Verify the master size and SHA-256 before personalisation.
- Do not return a Supabase URL or storage credential to the browser.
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
