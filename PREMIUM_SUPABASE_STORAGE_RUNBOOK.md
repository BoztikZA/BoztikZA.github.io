# Premium Supabase Storage runbook

The authoritative Premium Course 1 release checklist is [docs/premium-course1-release-runbook.md](docs/premium-course1-release-runbook.md). This document summarises the storage contract and the operational safeguards.

## Storage layout

All three Premium learner deliverables use private Supabase Storage:

| Asset | Private bucket | Allowed MIME | Bucket limit |
|---|---|---|---:|
| Course JSON | `premium-course-content` | `application/json` only | exactly 3 MiB |
| Exam JSON | `premium-course-content` | `application/json` only | exactly 3 MiB |
| Workbook PDF | `premium-workbooks` | `application/pdf` only | at least 10 MiB |

The Worker enforces its own lower per-asset limits. In particular, the workbook application limit is 10 MiB even if the private bucket permits 50 MiB. The existing 50 MiB workbook bucket configuration is therefore compatible with the Worker.

The Worker is the only component that uses `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Never expose the service-role secret in browser code, public configuration, Pages assets, Git, logs, screenshots or support messages.

## Publication and recovery model

- D1 is the source of truth for the active provider, immutable object key, SHA-256 digest, byte size and publication version.
- Course/exam JSON is uploaded to the private `premium-course-content` bucket and read back through an authenticated Worker request. The Worker also retains a verified R2 recovery copy before advancing the D1 pointer to Supabase.
- Workbook PDFs are copied from R2 to the private `premium-workbooks` bucket. The Worker performs a separate authenticated read-back and verifies exact byte count and SHA-256 before switching the D1 provider pointer.
- A failed upload or read-back does not advance D1 to the new publication. Previously published content remains active.
- R2 recovery copies are retained. No automatic fallback or automatic object deletion is performed.
- Authenticated administrators can use the audited restore action to switch a Supabase-backed course, exam or workbook to its verified R2 recovery copy. The Supabase object is retained.

## Readiness endpoints

The Command Centre's **Check Supabase setup** action calls both authenticated, read-only checks:

- `GET /api/admin/learning/premium/content-storage-readiness` — validates the private JSON bucket.
- `GET /api/admin/learning/premium/storage-readiness` — validates the private PDF bucket.

Both must report `ready`. These checks inspect bucket configuration only. They do not upload, download, migrate, delete, or modify objects, D1, or Worker secrets. They are not proof of a complete end-to-end learner flow.

## Production setup — separate approval required

Do not create buckets, configure Worker secrets, publish production assets, migrate production records, run D1 migrations, deploy the Worker, or enable checkout based only on a passing PR.

After explicit approval, an operator must:

1. In the correct Boztik Deliver Supabase project, create or verify `premium-course-content` as private, exactly 3 MiB, JSON-only.
2. Verify `premium-workbooks` is private, allows at least 10 MiB, and is PDF-only.
3. Configure `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` as Worker-only secrets through the approved Cloudflare secret-management process.
4. Deploy the reviewed Worker version through the separately approved release process.
5. Run both read-only readiness checks and require both to report `ready`.
6. Publish the independently approved course JSON, exam JSON and final workbook PDF. Verify their D1 digests, byte counts, provider values and publication versions.
7. Test an authorized learner's outline, lesson, exam, progress, certificate and personalised workbook flows. Confirm unauthenticated and unentitled access is rejected.
8. Verify rollback to R2 using the audited admin controls and confirm the Supabase copies remain retained.

## Important safeguards

- Do not make either Premium bucket public.
- Do not add broad Storage RLS policies for browser access. The Worker uses a server-side service-role secret and the private bucket; the secret must remain server-only.
- Do not expose Supabase object URLs, signed URLs, or service credentials to learners.
- Do not use the unrelated `deliveries` bucket for Premium course content.
- Do not delete R2 or Supabase objects as part of normal publication or rollback.
- Treat a missing bucket, invalid MIME/size setting, failed read-back, digest mismatch, or incomplete readiness response as a hard blocker.
- A passing automated test or PR check is not production approval and does not replace independent cybersecurity SME, legal/privacy, assessment-validity, accessibility, pilot and PayPal sandbox review.
