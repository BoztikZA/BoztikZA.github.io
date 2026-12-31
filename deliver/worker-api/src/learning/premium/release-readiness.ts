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
  { id: "legal_privacy_review", status: "pending", requiredEvidence: "Documented legal/privacy review of learner terms, privacy disclosures, payment/refund handling and data retention." },
  { id: "human_accessibility_review", status: "waived_by_owner", requiredEvidence: "Owner directed that the formal human accessibility review be skipped for this candidate. This is a waiver, not an accessibility approval: the PDF remains untagged and the HTML alternative has automated checks only; do not claim screen-reader certification or full accessibility conformance." },
  { id: "learner_pilot", status: "pending", requiredEvidence: "Recorded learner pilot covering comprehension, timing, ambiguity, assessment usability and issue resolution." },
  { id: "content_owner_approval", status: "pending", requiredEvidence: "Explicit owner approval tied to exact Course 1 source manifest and final learner artifact hashes." },
  { id: "isolated_restore_rehearsal", status: "pending", requiredEvidence: "Successful isolated D1 restore, schema/data reconciliation and Worker recovery evidence for a named non-production target." },
  { id: "paypal_sandbox_acceptance", status: "partial", requiredEvidence: "Owner-confirmed successful purchase/payment recording exists; cancellation, duplicate delivery, refund, reversal and recovery scenarios remain unevidenced." },
  { id: "live_payment_and_release_approval", status: "not_authorized", requiredEvidence: "Separate explicit approval for production migration, asset publication, live payment configuration, checkout activation and release." },
  { id: "independent_cybersecurity_sme_review", status: "waived_by_owner", requiredEvidence: "Owner explicitly waived this review because no reviewer was available. No independent expert approval, accreditation or professional certification is claimed." },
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
      note: "Technical readiness is not launch authorization. Every pending/partial/not_authorized gate requires its own evidence and review. The owner-directed SME and accessibility-review waivers are disclosed, not represented as completed reviews. The PDF remains untagged; automated HTML checks are not a human accessibility assessment.",
    },
  };
}
