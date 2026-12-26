// Read-only production preflight for the Premium D1 schema.
// This module never applies migrations or reads learner/payment rows.
import type { Env } from "../../types";

export const PREMIUM_MIGRATIONS = [
  "0041_learning_lesson_engagement.sql",
  "0042_learning_premium.sql",
  "0043_learning_premium_content.sql",
  "0044_learning_premium_exam.sql",
  "0045_learning_premium_progress.sql",
  "0046_learning_premium_exam_integrity.sql",
  "0047_learning_premium_progress_versions.sql",
  "0048_learning_premium_exam_option_orders.sql",
  "0049_learning_premium_exam_review_unlocks.sql",
  "0050_learning_premium_certificates.sql",
  "0051_learning_premium_payment_reversals.sql",
  "0052_learning_premium_exam_draft_versions.sql",
  "0053_learning_premium_storage_provider.sql",
] as const;

const REQUIRED_COLUMNS: Record<string, readonly string[]> = {
  learning_lesson_visits: ["learner_id", "course_slug", "lesson_id", "started_at"],
  learning_purchases: [
    "id", "reference", "learner_id", "course_slug", "amount_cents", "currency",
    "paypal_order_id", "paypal_capture_id", "paypal_env", "status", "activation_status",
    "note", "activation_error", "paypal_fee_cents", "refunded_cents", "reversed_cents",
    "reversed_at", "created_at", "updated_at", "completed_at", "activated_at",
    "refunded_at", "last_checked_at",
  ],
  learning_entitlements: [
    "id", "learner_id", "course_slug", "source", "purchase_id", "status",
    "revoke_source", "email_hash", "granted_at", "revoked_at", "updated_at",
  ],
  learning_entitlement_events: ["id", "at", "learner_id", "course_slug", "purchase_id", "actor", "action", "reason"],
  learning_premium_events: ["event_id", "event_type", "order_id", "received_at", "processed_at", "attempts", "last_error"],
  learning_premium_content: ["course_slug", "kind", "r2_key", "sha256", "size_bytes", "version", "published_at", "published_by", "storage_provider"],
  learning_workbook_downloads: ["id", "at", "learner_id", "course_slug", "bytes", "sha256"],
  learning_premium_exam_attempts: [
    "id", "learner_id", "course_slug", "exam_sha256", "pass_mark", "question_ids",
    "started_at", "expires_at", "answers_json", "answers_saved_at", "submitted_at",
    "score_percent", "passed", "option_orders_json", "draft_version",
  ],
  learning_premium_lesson_visits: ["learner_id", "course_slug", "course_sha256", "lesson_id", "started_at"],
  learning_premium_lesson_checks: ["learner_id", "course_slug", "course_sha256", "lesson_id", "check_id", "completed_at"],
  learning_premium_lesson_completions: ["learner_id", "course_slug", "course_sha256", "lesson_id", "completed_at"],
  learning_premium_exam_review_unlocks: ["learner_id", "course_slug", "exam_sha256", "unlocked_at"],
  learning_certificates: ["certificate_source", "course_sha256", "exam_sha256"],
};

export type PremiumDatabaseReadiness = {
  status: "ready" | "blocked" | "unavailable";
  ready: boolean;
  migrationTracking: "available" | "unavailable";
  expectedMigrationCount: number;
  appliedMigrationCount: number;
  missingMigrations: string[];
  missingTables: string[];
  missingColumns: Array<{ table: string; columns: string[] }>;
  detailCode: string | null;
};

const unavailable = (): PremiumDatabaseReadiness => ({
  status: "unavailable",
  ready: false,
  migrationTracking: "unavailable",
  expectedMigrationCount: PREMIUM_MIGRATIONS.length,
  appliedMigrationCount: 0,
  missingMigrations: [...PREMIUM_MIGRATIONS],
  missingTables: [],
  missingColumns: [],
  detailCode: "migration_tracking_unavailable",
});

/** Checks the migration ledger and the actual SQLite schema; it is strictly read-only. */
export async function inspectPremiumDatabaseReadiness(env: Env): Promise<PremiumDatabaseReadiness> {
  let applied: Set<string>;
  try {
    const rows = await env.DB.prepare(
      "SELECT name FROM d1_migrations WHERE name IN (" + PREMIUM_MIGRATIONS.map(() => "?").join(", ") + ")",
    ).bind(...PREMIUM_MIGRATIONS).all<{ name: string }>();
    applied = new Set((rows.results ?? []).map((row) => row.name));
  } catch {
    return unavailable();
  }

  try {
    // Table-valued SQLite PRAGMA functions let us inspect the fixed allow-list in one
    // read. Names are authored constants, never request input. This keeps checkout's
    // fail-closed preflight bounded to two D1 reads total.
    const columnQuery = Object.keys(REQUIRED_COLUMNS).map((table) =>
      `SELECT '${table}' AS table_name, name FROM pragma_table_info('${table}')`
    ).join(" UNION ALL ");
    const columnRows = await env.DB.prepare(columnQuery).all<{ table_name: string; name: string }>();
    const columnsByTable = new Map<string, Set<string>>();
    for (const row of columnRows.results ?? []) {
      const columns = columnsByTable.get(row.table_name) ?? new Set<string>();
      columns.add(row.name);
      columnsByTable.set(row.table_name, columns);
    }

    const missingTables: string[] = [];
    const missingColumns: Array<{ table: string; columns: string[] }> = [];
    for (const [table, required] of Object.entries(REQUIRED_COLUMNS)) {
      const present = columnsByTable.get(table);
      if (!present?.size) {
        missingTables.push(table);
        continue;
      }
      const missing = required.filter((column) => !present.has(column));
      if (missing.length) missingColumns.push({ table, columns: missing });
    }

    const missingMigrations = PREMIUM_MIGRATIONS.filter((name) => !applied.has(name));
    const ready = missingMigrations.length === 0 && missingTables.length === 0 && missingColumns.length === 0;
    return {
      status: ready ? "ready" : "blocked",
      ready,
      migrationTracking: "available",
      expectedMigrationCount: PREMIUM_MIGRATIONS.length,
      appliedMigrationCount: applied.size,
      missingMigrations,
      missingTables,
      missingColumns,
      detailCode: null,
    };
  } catch {
    return {
      ...unavailable(),
      migrationTracking: "available",
      appliedMigrationCount: applied.size,
      missingMigrations: PREMIUM_MIGRATIONS.filter((name) => !applied.has(name)),
      detailCode: "schema_inspection_failed",
    };
  }
}
