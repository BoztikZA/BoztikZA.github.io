# G14 — isolated D1 restore and reconciliation evidence

**Recorded:** 2026-12-31  
**Course candidate:** Advanced Cybersecurity and Ethical Hacking, v2.7.0 / course revision 2.2  
**Gate disposition:** PARTIAL — isolated restore and data reconciliation completed; operational recovery planning remains open.  
**Related change:** [PR #665 — preserve D1 recovery migration ledger order](https://github.com/BoztikZA/BoztikZA.github.io/pull/665)  
**Merged commit:** `0e7ddacfa9a892fc3757bac3f9776fb92a98a244`

## 1. Source backup identity and offline validation

- Backup: `boztik-deliver-production-2026-12-30-verified.sql`
- Size: 5,346,345 bytes
- SHA-256: `03bcac6a754b51ee6f89c5082f232501fb45890f102589f3b845522286a007ed`
- Backup SQLite `PRAGMA integrity_check`: `ok`.
- Backup SQLite `PRAGMA foreign_key_check`: zero violations.
- Source migration ledger: 55 entries, latest `0053_learning_premium_storage_provider.sql`.
- Source data schema: 79 user tables.

The backup itself is not committed to this repository. It contains sensitive operational and account data; this evidence records identity and aggregate validation only, not raw records or credentials.

## 2. Isolated restore target and execution boundary

- Cloudflare D1 target: `boztik-deliver-recovery-20261231`
- Database ID: `2980c0e9-6b33-466e-a4a2-54e1e49ef2f7`
- The target was verified empty before import.
- Import completed successfully: 18,273 queries processed; reported database size 6.61 MB.
- Migrations `0054_learning_premium_webhook_claims.sql`, `0055_learning_premium_purchase_claims.sql` and `0056_learning_premium_checkout_recovery.sql` were applied to this isolated target.
- No production D1 import, restore, migration or data mutation was performed.

## 3. Post-restore verification

The isolated-target postflight was run twice and returned `ISOLATED_RESTORE_VERIFIED`.

- Migration ledger: 58 entries, ending at 0056.
- Required schema objects: 182 verified.
- Required column sets: 5 verified.
- Critical indexes: 3 verified.
- Remote `PRAGMA quick_check`: `ok`.
- Foreign-key violations: zero.
- Aggregate row-count reconciliation: matched across all 79 tables.

The Cloudflare remote query API denied `PRAGMA integrity_check` with `SQLITE_AUTH`. Therefore, the remote postflight reports the full check as unavailable through that API; it does not misrepresent `quick_check` as a full integrity check.

## 4. Exported snapshot reconciliation

An export of the isolated target was loaded into local SQLite for independent full integrity and source comparison.

- Local exported-snapshot `PRAGMA integrity_check`: `ok`.
- Local exported-snapshot `PRAGMA foreign_key_check`: zero violations.
- Source and restored schema: 79 tables each; no missing or unexpected tables.
- All 78 non-ledger data tables matched source row counts.
- Source migration ledger: 55 entries; restored ledger: 58 entries.
- Original 55 migration entries and their order were preserved; migrations 0054–0056 were appended.

Result: `PASS: ALL 78 DATA TABLES MATCH AND MIGRATION HISTORY IS PRESERVED`.

This local full integrity result applies to the exported snapshot, not to a direct remote `PRAGMA integrity_check`.

## 5. Root cause and corrective change

The historical ledger contained duplicate migration-number prefixes whose applied order differed from lexical filename order (including the two `0030_*` and two `0033_*` migrations). The rehearsal expected-ledger construction had sorted filenames and therefore could incorrectly reject a valid restored history.

PR #665 corrected expected-ledger construction to preserve the existing applied ledger sequence and append pending migrations in their defined application order. Exact migration membership, count and uniqueness validation remain enforced; validation was not weakened. The change also updates the isolated postflight to use the supported remote `quick_check`, disclose the full-check API limitation, and avoid emitting per-table row-count details.

PR #665 was squash-merged to `main` as `0e7ddacfa9a892fc3757bac3f9776fb92a98a244`. The pull-request worker checks and Pages preview checks passed before merge; the post-merge Worker API workflow was observed running at the time of the release-register update.

## 6. Scope limits and remaining G14 work

**Completed evidence:** backup identity and offline integrity; isolated import; migrations 0054–0056; postflight; exported snapshot full integrity; foreign-key checks; schema and aggregate data reconciliation; preservation of historical migration-ledger order.

**Still required before G14 can be marked PASS:**

1. Approve and document recovery objectives (RPO and RTO) for the Premium service.
2. Name the accountable recovery owner and backup/restore operator.
3. Document and review an operational rollback/forward-fix runbook, including decision points and safe recovery boundaries.
4. Perform and record a separately scoped Worker recovery exercise against a non-production environment, including exact Worker build/config identity and outcome.

These remaining requirements are not inferred from the database restore rehearsal. G14 is therefore **PARTIAL**, not PASS.

## 7. Explicit production boundary

The isolated recovery exercise did not deploy a Worker, change production D1, publish Premium assets to Supabase or R2, enable Premium checkout, configure live PayPal, create learner entitlements, or publish the course for sale.

Production D1 `boztik-deliver` (ID `280c1ef6-fdd7-4dda-90d9-55686e25ea2f`) was not used as a restore or migration target. No production recovery, migration, publication, deployment or payment activation is authorized by this evidence.

## 8. Evidence decision

**G14 = PARTIAL.** The isolated D1 restore and data/schema reconciliation are verified. Operational recovery objectives, ownership, runbook and Worker recovery exercise remain open. This evidence does not authorize production operations or course launch.
