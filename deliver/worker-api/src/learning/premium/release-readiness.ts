// Aggregated, read-only Premium release preflight for the authenticated Command Centre.
// This is an operator diagnostic only: it never applies migrations, publishes assets, enables checkout,
// changes entitlements, or authorises live payments.
import type { Env } from "../../types";
import {
  PREMIUM_COURSES,
  PREMIUM_PURCHASABLE_COURSE_SLUGS,
  premiumConfig,
} from "./catalogue";
import { inspectPremiumDatabaseReadiness } from "./database-readiness";
import { inspectPremiumStorageReadiness } from "./storage";
import { inspectPremiumContentStorageReadiness } from "./supabase-content-storage";

type AssetKind = "course" | "exam" | "workbook";
type PublishedAsset = {
  course_slug: string;
  kind: AssetKind;
  sha256: string;
  size_bytes: number;
  version: number;
  storage_provider: "r2" | "supabase" | null;
};

const ASSET_KINDS: readonly AssetKind[] = ["course", "exam", "workbook"];

// Human, operational and payment evidence is deliberately separate from technical readiness.
// These states are conservative release-record defaults; they cannot be changed by a green
// infrastructure preflight. Update only when the corresponding evidence has been reviewed.
const EXTERNAL_RELEASE_GATES = [
  { gateId: "G02", id: "scope_and_learning_design", title: "Scope, outcomes and learning design", status: "pending", requiredEvidence: "Owner review and learner-facing revalidation of the final course scope, outcomes, workload and learning design." },
  { gateId: "G03", id: "independent_cybersecurity_sme_review", title: "Independent cybersecurity subject-matter review", status: "waived_by_owner", requiredEvidence: "Owner explicitly waived this review because no reviewer was available. No independent expert approval, accreditation or professional certification is claimed." },
  { gateId: "G04", id: "assessment_quality", title: "Assessment blueprint and item quality", status: "pending", requiredEvidence: "Final assessment blueprint, coverage and item-quality evidence, including pilot findings and disposition of ambiguous or defective questions." },
  { gateId: "G05", id: "workbook_quality", title: "Workbook visual and functional quality", status: "pending", requiredEvidence: "Final visual and functional inspection of the exact learner workbook PDF, including page layout, links, text extraction and artifact hash." },
  { gateId: "G06", id: "human_accessibility_review", title: "Human accessibility review", status: "waived_by_owner", requiredEvidence: "Owner directed that the formal human accessibility review be skipped for this candidate. This is a waiver, not an accessibility approval: the PDF remains untagged and the HTML alternative has automated checks only; do not claim screen-reader certification or full accessibility conformance." },
  { gateId: "G07", id: "learner_pilot", title: "Learner pilot", status: "pending", requiredEvidence: "Recorded adult-volunteer pilot covering comprehension, timing, ambiguity, assessment usability, consent, anonymised findings and issue resolution. Do not claim psychometric validation." },
  { gateId: "G08", id: "legal_privacy_review", title: "Legal and learner-terms review", status: "pending", requiredEvidence: "Qualified review of learner terms, digital-content terms, payment/refund handling and applicable legal obligations, with documented decisions and required revisions." },
  { gateId: "G09", id: "privacy_review", title: "Privacy and data-protection review", status: "pending", requiredEvidence: "Qualified review of privacy disclosures, personal-data flows, retention, processors, learner rights and incident handling, with documented decisions and required revisions." },
  { gateId: "G10", id: "application_security_review", title: "Release-specific application security", status: "partial", requiredEvidence: "An internal static threat model is recorded in the private assessment repository, and automated payment/access tests cover webhook trust, IDOR, entitlement misuse, content-key traversal and dependency/build checks. Exact production-build reconciliation, log-sensitivity review, independent penetration testing and security sign-off remain open." },
  { gateId: "G11", id: "identity_entitlement_verification", title: "Identity and entitlement verification", status: "partial", requiredEvidence: "Main-branch automated coverage includes 51 Premium access/authorization tests and 43 exam lifecycle tests for learner isolation, access denial, revocation, refund/reversal, expiry, progress isolation and certificate ownership. The deployed Worker predates the current source revision, so exact production-build and live negative-path verification remain open." },
  { gateId: "G12", id: "paypal_sandbox_acceptance", title: "PayPal Sandbox acceptance", status: "partial", requiredEvidence: "The main-branch payment suite contains 56 automated scenarios covering idempotent checkout recovery, duplicate/concurrent webhooks, invalid signatures, wrong amount/currency, refunds, reversals, capture failures and sandbox/live mismatch. Only the happy path is confirmed against the real PayPal Sandbox; provider-side cancellation, refund, reversal, delayed delivery and recovery scenarios still need real Sandbox evidence." },
  { gateId: "G13", id: "storage_delivery_verification", title: "Private storage and content delivery", status: "partial", requiredEvidence: "Read-only production inspection confirms both Premium Supabase buckets are private with the configured 3 MiB JSON and 50 MiB PDF limits; both contain zero objects and the production D1 Premium content inventory is empty. Exact release-build authenticated delivery, access-denied, integrity and recovery-copy tests remain open." },
  { gateId: "G14", id: "isolated_restore_rehearsal", title: "D1 backup restore and recovery rehearsal", status: "partial", requiredEvidence: "Isolated 0053-to-0056 D1 restore and data/schema reconciliation completed for named non-production target; evidence: docs/premium-course1-g14-isolated-restore-evidence-2026-12-31.md. Remaining: documented RPO/RTO, named recovery owner, operational rollback/forward-fix runbook and separately evidenced Worker recovery exercise. Production D1 must remain untouched." },
  { gateId: "G15", id: "runtime_configuration_preflight", title: "Runtime and production configuration", status: "partial", requiredEvidence: "Read-only Cloudflare inspection confirms the deployed Worker revision and D1/R2 bindings, PayPal credential secret names, and disabled-by-default state: LEARNING_PREMIUM_ENABLED is absent. PAYPAL_ENV is a secret whose value is not exposed by the API, so sandbox/live separation is not verified. Production D1 migration ledger remains at 0053_learning_premium_storage_provider.sql; source main contains migrations 0054–0056, which were applied only to the isolated recovery target. Deployed Worker version 9767c6a2-9280-488c-94e3-ea26a0c0e327 also predates the current main-branch checkout recovery code; exact release-build reconciliation and sandbox confirmation remain open." },
  { gateId: "G16", id: "functional_integration_testing", title: "End-to-end functional integration", status: "partial", requiredEvidence: "Automated main-branch coverage includes 56 payment tests, 51 Premium access tests, 43 exam lifecycle tests and 10 private content-storage tests. A complete end-to-end run against the exact deployed release, real PayPal Sandbox events and published Premium assets is still blocked because Premium is disabled and the production asset inventory is empty." },
  { gateId: "G17", id: "device_performance_testing", title: "Device, browser and performance testing", status: "partial", requiredEvidence: "The main-branch CI completed its Chromium-backed browser/regression workflow successfully. Representative physical-device coverage, slow-network/interruption testing, concurrency/load measurements and performance acceptance remain outstanding." },
  { gateId: "G18", id: "observability_alerting", title: "Observability and alerting", status: "partial", requiredEvidence: "Read-only Cloudflare inspection confirms Worker logs are enabled and persisted, but query-string redaction is currently disabled and traces are disabled; actionable alert coverage, log-sensitivity review, monitoring owner and incident runbook sign-off remain unverified. Source Wrangler config now sets redact_query_string=true; this does not change the deployed Worker until a separately approved deployment." },
  { gateId: "G19", id: "support_operations_readiness", title: "Support and operational readiness", status: "pending", requiredEvidence: "Published support ownership, learner issue handling, refund/escalation process, incident response, backup ownership and recovery responsibilities." },
  { gateId: "G20", id: "marketing_claims_review", title: "Marketing and product-claims review", status: "pending", requiredEvidence: "Review of public course, pricing, credential and outcome claims for accuracy; remove unsupported certification, accreditation, job-outcome or guaranteed-results claims." },
  { gateId: "G21", id: "analytics_validation", title: "Analytics and privacy validation", status: "pending", requiredEvidence: "Verification of event accuracy, consent/disclosure behavior, minimisation, retention and separation of operational analytics from learner-sensitive records." },
  { gateId: "G22", id: "release_traceability", title: "Release evidence and traceability", status: "pending", requiredEvidence: "A traceable release manifest linking source commit, course JSON, exam JSON, workbook PDF, policy versions, test evidence, known limitations and resolved/deferred issues." },
  { gateId: "G23", id: "content_owner_approval", title: "Content-owner acceptance", status: "pending", requiredEvidence: "Explicit dated owner approval tied to exact Course 1 source manifest and final learner artifact hashes, pilot report, limitations, policies and issue disposition." },
  { gateId: "G24", id: "live_payment_and_release_approval", title: "Production payment and launch authorization", status: "not_authorized", requiredEvidence: "Separate explicit approval for production migration, asset publication, live payment configuration, checkout activation and public release. This register never grants that approval." },
  { gateId: "G25", id: "post_launch_monitoring_plan", title: "Post-launch monitoring and review", status: "pending", requiredEvidence: "Approved post-launch monitoring window, health indicators, support escalation, rollback criteria, owner responsibilities and review schedule. This gate becomes actionable only after separately authorized launch." },
] as const;

export async function inspectPremiumReleaseReadiness(env: Env, fetcher: typeof fetch = fetch) {
  const [database, workbookStorage, contentStorage] = await Promise.all([
    inspectPremiumDatabaseReadiness(env),
    inspectPremiumStorageReadiness(env, fetcher),
    inspectPremiumContentStorageReadiness(env, fetcher),
  ]);
  const config = premiumConfig(env);
  const blockers: string[] = [];

  if (!database.ready) blockers.push("premium_database_not_ready");
  if (workbookStorage.status !== "ready") blockers.push("premium_workbook_storage_not_ready");
  if (contentStorage.status !== "ready") blockers.push("premium_content_storage_not_ready");
  if (!config.enabled) blockers.push("premium_payments_not_enabled");

  let publishedAssets: PublishedAsset[] = [];
  let publicationStatus: "available" | "unavailable" | "not_checked" = "not_checked";
  if (database.ready) {
    try {
      const rows = await env.DB.prepare(
        `SELECT course_slug, kind, sha256, size_bytes, version, storage_provider
           FROM learning_premium_content
          WHERE course_slug IN (${PREMIUM_COURSES.map(() => "?").join(", ")})
            AND kind IN ('course', 'exam', 'workbook')`,
      ).bind(...PREMIUM_COURSES.map((course) => course.slug)).all<PublishedAsset>();
      publishedAssets = rows.results ?? [];
      publicationStatus = "available";
    } catch {
      publicationStatus = "unavailable";
      blockers.push("premium_publication_inventory_unavailable");
    }
  }

  const courses = PREMIUM_COURSES.map((course) => {
    const rows = publishedAssets.filter((row) => row.course_slug === course.slug);
    const assets = Object.fromEntries(ASSET_KINDS.map((kind) => {
      const row = rows.find((item) => item.kind === kind);
      const validMetadata = !!row &&
        /^[a-f0-9]{64}$/.test(row.sha256) &&
        Number.isSafeInteger(row.size_bytes) && row.size_bytes > 0 &&
        Number.isSafeInteger(row.version) && row.version > 0 &&
        (row.storage_provider === "r2" || row.storage_provider === "supabase");
      return [kind, row ? {
        published: true,
        metadataValid: validMetadata,
        version: Number.isSafeInteger(row.version) ? row.version : null,
        sha256: /^[a-f0-9]{64}$/.test(row.sha256) ? row.sha256 : null,
        sizeBytes: Number.isSafeInteger(row.size_bytes) ? row.size_bytes : null,
        storageProvider: row.storage_provider === "r2" || row.storage_provider === "supabase" ? row.storage_provider : null,
      } : { published: false, metadataValid: false, version: null, sha256: null, sizeBytes: null, storageProvider: null }];
    })) as Record<AssetKind, { published: boolean; metadataValid: boolean; version: number | null; sha256: string | null; sizeBytes: number | null; storageProvider: "r2" | "supabase" | null }>;
    const complete = ASSET_KINDS.every((kind) => assets[kind].published && assets[kind].metadataValid);
    const purchasable = PREMIUM_PURCHASABLE_COURSE_SLUGS.has(course.slug);
    if (purchasable && !complete) blockers.push(`premium_course_assets_incomplete:${course.slug}`);
    return {
      slug: course.slug,
      title: course.title,
      purchasable,
      assets,
      publicationComplete: complete,
      checkoutReady: purchasable && complete && config.enabled && database.ready &&
        workbookStorage.status === "ready" && contentStorage.status === "ready",
    };
  });

  const ready = blockers.length === 0 && courses.some((course) => course.checkoutReady);
  return {
    status: ready ? "ready" as const : "blocked" as const,
    ready,
    checkedAt: new Date().toISOString(),
    blockers: [...new Set(blockers)],
    payments: {
      enabled: config.enabled,
      environment: config.env,
      missingConfiguration: config.missing,
      livePaymentsRequireSeparateExplicitApproval: true,
      livePaymentsAuthorised: false,
    },
    database,
    storage: { workbook: workbookStorage, courseContent: contentStorage },
    publication: { status: publicationStatus, courses },
    // This is the actual launch-control view. "ready" above means technical checkout
    // preflight only; it never implies legal, human, operational or owner approval.
    launchApproval: {
      status: "blocked" as const,
      authorized: false,
      gates: EXTERNAL_RELEASE_GATES,
      blockingGateCount: EXTERNAL_RELEASE_GATES.filter((gate) =>
        gate.status !== "waived_by_owner"
      ).length,
      pendingGateCount: EXTERNAL_RELEASE_GATES.filter((gate) => gate.status === "pending").length,
      partialGateCount: EXTERNAL_RELEASE_GATES.filter((gate) => gate.status === "partial").length,
      notAuthorizedGateCount: EXTERNAL_RELEASE_GATES.filter((gate) => gate.status === "not_authorized").length,
      waivedGateCount: EXTERNAL_RELEASE_GATES.filter((gate) => gate.status === "waived_by_owner").length,
      note: "Technical readiness is not launch authorization. Every pending/partial/not_authorized gate requires its own evidence and review. The owner-directed SME and accessibility-review waivers are disclosed, not represented as completed reviews. The PDF remains untagged; automated HTML checks are not a human accessibility assessment.",
    },
  };
}
