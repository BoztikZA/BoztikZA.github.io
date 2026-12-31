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
  };
}
