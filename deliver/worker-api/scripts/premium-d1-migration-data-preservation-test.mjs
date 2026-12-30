import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const MIGRATIONS = join(HERE, "../migrations");
const db = new DatabaseSync(":memory:");

function apply(name) {
  db.exec(readFileSync(join(MIGRATIONS, name), "utf8"));
}
function row(sql, ...params) {
  const result = db.prepare(sql).get(...params);
  return result === undefined ? undefined : { ...result };
}
function rows(sql, ...params) {
  return db.prepare(sql).all(...params).map((result) => ({ ...result }));
}

function indexColumns(table, indexName) {
  const indexes = db.prepare("PRAGMA index_list(" + JSON.stringify(table) + ")").all();
  const index = indexes.find((item) => item.name === indexName);
  assert.ok(index, `expected index ${indexName} on ${table}`);
  return {
    unique: Boolean(index.unique),
    partial: Boolean(index.partial),
    columns: db.prepare("PRAGMA index_info(" + JSON.stringify(indexName) + ")").all().map((item) => item.name),
  };
}
function primaryKeyColumns(table) {
  return db.prepare("PRAGMA table_info(" + JSON.stringify(table) + ")").all()
    .filter((column) => column.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((column) => column.name);
}

try {
  db.exec("PRAGMA foreign_keys = ON");

  // Minimal pre-Premium schema required by the migrations under test.
  db.exec(`
    CREATE TABLE learning_learners (id TEXT PRIMARY KEY);
    INSERT INTO learning_learners (id) VALUES ('learner-fixture');
    CREATE TABLE learning_certificates (
      id TEXT PRIMARY KEY,
      learner_id TEXT NOT NULL,
      issued_at INTEGER NOT NULL
    );
    INSERT INTO learning_certificates (id, learner_id, issued_at)
      VALUES ('cert-fixture', 'learner-fixture', 1700000000);
  `);

  apply("0041_learning_lesson_engagement.sql");
  apply("0042_learning_premium.sql");
  apply("0043_learning_premium_content.sql");
  apply("0044_learning_premium_exam.sql");
  apply("0045_learning_premium_progress.sql");

  // Seed real-looking records before the migrations that rebuild or update tables.
  db.prepare(`
    INSERT INTO learning_lesson_visits (learner_id, course_slug, lesson_id, started_at)
    VALUES (?, ?, ?, ?)
  `).run("learner-fixture", "advanced-cybersecurity", "lesson-01", 1700000001);

  db.prepare(`
    INSERT INTO learning_purchases
      (id, reference, learner_id, course_slug, amount_cents, currency, paypal_order_id, paypal_capture_id, paypal_env,
       status, activation_status, refunded_cents, created_at, updated_at, completed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run("purchase-fixture", "BZP-FIXTURE-0001", "learner-fixture",
    "advanced-cybersecurity", 500, "USD", "ORDER-FIXTURE", "CAPTURE-FIXTURE", "live", "completed", "active",
    0, 1700000100, 1700000200, 1700000200);

  db.prepare(`
    INSERT INTO learning_entitlements
      (id, learner_id, course_slug, source, purchase_id, status, revoke_source,
       email_hash, granted_at, revoked_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run("entitlement-fixture", "learner-fixture", "advanced-cybersecurity",
    "purchase", "purchase-fixture", "revoked", "refund", "hash-fixture",
    1700000200, 1700000300, 1700000300);

  db.prepare(`
    INSERT INTO learning_premium_exam_attempts
      (id, learner_id, course_slug, exam_sha256, pass_mark, question_ids,
       started_at, submitted_at, score_percent, passed)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
  `).run("attempt-old", "learner-fixture", "advanced-cybersecurity",
    "exam-digest-fixture", 70, '["q1","q2"]', 1700000400);
  db.prepare(`
    INSERT INTO learning_premium_exam_attempts
      (id, learner_id, course_slug, exam_sha256, pass_mark, question_ids,
       started_at, submitted_at, score_percent, passed)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
  `).run("attempt-new", "learner-fixture", "advanced-cybersecurity",
    "exam-digest-fixture", 70, '["q3","q4"]', 1700000500);
  db.prepare(`
    INSERT INTO learning_premium_exam_attempts
      (id, learner_id, course_slug, exam_sha256, pass_mark, question_ids,
       started_at, submitted_at, score_percent, passed)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run("attempt-completed", "learner-fixture", "advanced-cybersecurity",
    "exam-digest-fixture", 70, '["q5"]', 1699999900, 1700000000, 80, 1);

  db.prepare(`
    INSERT INTO learning_premium_lesson_visits
      (learner_id, course_slug, lesson_id, started_at)
    VALUES (?, ?, ?, ?)
  `).run("learner-fixture", "advanced-cybersecurity", "lesson-01", 1700000600);
  db.prepare(`
    INSERT INTO learning_premium_lesson_checks
      (learner_id, course_slug, lesson_id, check_id, completed_at)
    VALUES (?, ?, ?, ?, ?)
  `).run("learner-fixture", "advanced-cybersecurity", "lesson-01", "check-01", 1700000700);
  db.prepare(`
    INSERT INTO learning_premium_lesson_completions
      (learner_id, course_slug, lesson_id, completed_at)
    VALUES (?, ?, ?, ?)
  `).run("learner-fixture", "advanced-cybersecurity", "lesson-01", 1700000800);

  const originalPurchase = row("SELECT * FROM learning_purchases WHERE id = ?", "purchase-fixture");
  const originalEntitlement = row("SELECT * FROM learning_entitlements WHERE id = ?", "entitlement-fixture");
  const originalCertificate = row("SELECT id, learner_id, issued_at FROM learning_certificates WHERE id = ?", "cert-fixture");

  // 0046 must refuse duplicates without changing or closing either learner attempt.
  const oldAttempt = row("SELECT * FROM learning_premium_exam_attempts WHERE id = ?", "attempt-old");
  const newAttempt = row("SELECT * FROM learning_premium_exam_attempts WHERE id = ?", "attempt-new");
  assert.throws(() => apply("0046_learning_premium_exam_integrity.sql"), /UNIQUE constraint failed/);
  assert.deepEqual(row("SELECT * FROM learning_premium_exam_attempts WHERE id = ?", "attempt-old"), oldAttempt);
  assert.deepEqual(row("SELECT * FROM learning_premium_exam_attempts WHERE id = ?", "attempt-new"), newAttempt);
  assert.equal(row("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?",
    "uq_learning_premium_one_open_attempt"), undefined, "a failed duplicate check must not create a partial unique index");
  db.prepare("DELETE FROM learning_premium_exam_attempts WHERE id = ?").run("attempt-old");
  apply("0046_learning_premium_exam_integrity.sql");
  const remainingAttempt = row("SELECT * FROM learning_premium_exam_attempts WHERE id = ?", "attempt-new");
  assert.deepEqual(remainingAttempt, newAttempt, "the migration must preserve the active attempt byte-for-byte");
  assert.equal(newAttempt.submitted_at, null, "newest attempt must remain open");
  assert.equal(newAttempt.question_ids, '["q3","q4"]');
  assert.deepEqual(
    row("SELECT submitted_at, score_percent, passed FROM learning_premium_exam_attempts WHERE id = ?",
      "attempt-completed"),
    { submitted_at: 1700000000, score_percent: 80, passed: 1 },
    "integrity migration must not modify already-submitted attempts"
  );
  assert.throws(() => db.prepare(`
    INSERT INTO learning_premium_exam_attempts
      (id, learner_id, course_slug, exam_sha256, pass_mark, question_ids, started_at)
    VALUES ('attempt-third', 'learner-fixture', 'advanced-cybersecurity',
      'exam-digest-fixture', 70, '[]', 1700000550)
  ` ).run(), /UNIQUE constraint failed/, "partial unique index must reject a second open attempt");

  // 0047 rebuilds progress tables. Existing values must survive; legacy rows get an empty digest.
  apply("0047_learning_premium_progress_versions.sql");
  assert.deepEqual(
    row("SELECT learner_id, course_slug, course_sha256, lesson_id, started_at FROM learning_premium_lesson_visits"),
    { learner_id: "learner-fixture", course_slug: "advanced-cybersecurity", course_sha256: "", lesson_id: "lesson-01", started_at: 1700000600 }
  );
  assert.deepEqual(
    row("SELECT learner_id, course_slug, course_sha256, lesson_id, check_id, completed_at FROM learning_premium_lesson_checks"),
    { learner_id: "learner-fixture", course_slug: "advanced-cybersecurity", course_sha256: "", lesson_id: "lesson-01", check_id: "check-01", completed_at: 1700000700 }
  );
  assert.deepEqual(
    row("SELECT learner_id, course_slug, course_sha256, lesson_id, completed_at FROM learning_premium_lesson_completions"),
    { learner_id: "learner-fixture", course_slug: "advanced-cybersecurity", course_sha256: "", lesson_id: "lesson-01", completed_at: 1700000800 }
  );

  // Rebuilt progress tables must retain the intended composite primary keys and query indexes.
  assert.deepEqual(primaryKeyColumns("learning_premium_lesson_visits"),
    ["learner_id", "course_slug", "course_sha256", "lesson_id"]);
  assert.deepEqual(primaryKeyColumns("learning_premium_lesson_checks"),
    ["learner_id", "course_slug", "course_sha256", "lesson_id", "check_id"]);
  assert.deepEqual(primaryKeyColumns("learning_premium_lesson_completions"),
    ["learner_id", "course_slug", "course_sha256", "lesson_id"]);
  assert.deepEqual(indexColumns("learning_premium_lesson_visits", "idx_learning_premium_lesson_visits_course"),
    { unique: false, partial: false, columns: ["learner_id", "course_slug", "course_sha256"] });
  assert.deepEqual(indexColumns("learning_premium_lesson_checks", "idx_learning_premium_lesson_checks_course"),
    { unique: false, partial: false, columns: ["learner_id", "course_slug", "course_sha256"] });
  assert.deepEqual(indexColumns("learning_premium_lesson_completions", "idx_learning_premium_lesson_completions_course"),
    { unique: false, partial: false, columns: ["learner_id", "course_slug", "course_sha256", "completed_at"] });

  // The same lesson may be tracked for a new course digest, but never duplicated within one digest.
  db.prepare(`
    INSERT INTO learning_premium_lesson_visits
      (learner_id, course_slug, course_sha256, lesson_id, started_at)
    VALUES ('learner-fixture', 'advanced-cybersecurity', 'digest-v2', 'lesson-01', 1700000610)
  `).run();
  assert.throws(() => db.prepare(`
    INSERT INTO learning_premium_lesson_visits
      (learner_id, course_slug, course_sha256, lesson_id, started_at)
    VALUES ('learner-fixture', 'advanced-cybersecurity', 'digest-v2', 'lesson-01', 1700000611)
  `).run(), /UNIQUE constraint failed/, "progress primary key must reject duplicates within one content digest");

  apply("0048_learning_premium_exam_option_orders.sql");
  apply("0049_learning_premium_exam_review_unlocks.sql");
  apply("0050_learning_premium_certificates.sql");

  assert.deepEqual(
    row("SELECT id, learner_id, issued_at FROM learning_certificates WHERE id = ?", "cert-fixture"),
    originalCertificate,
    "adding Premium certificate columns must preserve every existing certificate field"
  );
  assert.deepEqual(
    row("SELECT certificate_source, course_sha256, exam_sha256 FROM learning_certificates WHERE id = ?", "cert-fixture"),
    { certificate_source: "free", course_sha256: null, exam_sha256: null }
  );

  // 0051 rebuilds entitlements and extends the CHECK constraint. Verify the old row and new enum value.
  apply("0051_learning_premium_payment_reversals.sql");
  assert.deepEqual(
    row("SELECT * FROM learning_entitlements WHERE id = ?", "entitlement-fixture"),
    originalEntitlement,
    "entitlement rebuild must preserve every existing column value"
  );
  db.prepare(`
    INSERT INTO learning_entitlements
      (id, learner_id, course_slug, source, status, revoke_source,
       granted_at, updated_at)
    VALUES ('entitlement-reversal', 'learner-fixture', 'another-course',
      'manual', 'revoked', 'reversal', 1700000900, 1700001000)
  `).run();
  assert.throws(() => db.prepare(`
    INSERT INTO learning_entitlements
      (id, learner_id, course_slug, source, status, granted_at, updated_at)
    VALUES ('entitlement-duplicate', 'learner-fixture', 'advanced-cybersecurity',
      'manual', 'active', 1700000900, 1700001000)
  `).run(), /UNIQUE constraint failed/,
    "entitlement rebuild must retain one-entitlement-per-learner/course uniqueness");

  for (const [column, value] of [
    ["reference", "BZP-FIXTURE-0001"],
    ["paypal_order_id", "ORDER-FIXTURE"],
    ["paypal_capture_id", "CAPTURE-FIXTURE"],
  ]) {
    assert.throws(() => db.prepare(`
      INSERT INTO learning_purchases
        (id, reference, learner_id, course_slug, amount_cents, currency, paypal_order_id,
         paypal_capture_id, paypal_env, status, activation_status, created_at, updated_at)
      VALUES ('duplicate-${column}', ?, 'learner-fixture', 'duplicate-course', 500, 'USD',
        ?, ?, 'live', 'pending', 'none', 1700001000, 1700001000)
    `).run(
      column === "reference" ? value : `BZP-DUP-${column}`,
      column === "paypal_order_id" ? value : `ORDER-DUP-${column}`,
      column === "paypal_capture_id" ? value : `CAPTURE-DUP-${column}`,
    ), /UNIQUE constraint failed/, `learning_purchases.${column} must remain unique`);
  }

  // The entitlement rebuild must retain both lookup indexes and enforce the expanded enum safely.
  assert.deepEqual(indexColumns("learning_entitlements", "idx_learning_entitlements_course"),
    { unique: false, partial: false, columns: ["course_slug", "status"] });
  assert.deepEqual(indexColumns("learning_entitlements", "idx_learning_entitlements_email"),
    { unique: false, partial: false, columns: ["email_hash", "course_slug"] });
  assert.throws(() => db.prepare(`
    INSERT INTO learning_entitlements
      (id, learner_id, course_slug, source, status, revoke_source, granted_at, updated_at)
    VALUES ('bad-revoke-source', 'learner-fixture', 'bad-course-1', 'manual', 'revoked',
      'unknown', 1700000900, 1700001000)
  `).run(), /CHECK constraint failed/, "unknown entitlement revoke sources must be rejected");
  assert.throws(() => db.prepare(`
    INSERT INTO learning_entitlements
      (id, learner_id, course_slug, source, status, revoke_source, granted_at, updated_at)
    VALUES ('bad-entitlement-source', 'learner-fixture', 'bad-course-2', 'external', 'active',
      NULL, 1700000900, 1700001000)
  `).run(), /CHECK constraint failed/, "unknown entitlement sources must be rejected");
  assert.throws(() => db.prepare(`
    INSERT INTO learning_entitlements
      (id, learner_id, course_slug, source, status, revoke_source, granted_at, updated_at)
    VALUES ('bad-entitlement-status', 'learner-fixture', 'bad-course-3', 'manual', 'pending',
      NULL, 1700000900, 1700001000)
  `).run(), /CHECK constraint failed/, "unknown entitlement statuses must be rejected");

  const purchaseAfter = row("SELECT * FROM learning_purchases WHERE id = ?", "purchase-fixture");
  const preservedPurchaseFields = Object.fromEntries(
    Object.keys(originalPurchase).map((key) => [key, purchaseAfter[key]])
  );
  assert.deepEqual(preservedPurchaseFields, originalPurchase, "payment reversal columns must not alter existing purchase data");
  assert.equal(purchaseAfter.reversed_cents, 0);
  assert.equal(purchaseAfter.reversed_at, null);

  apply("0052_learning_premium_exam_draft_versions.sql");
  db.prepare(`
    INSERT INTO learning_premium_content
      (course_slug, kind, r2_key, sha256, size_bytes, version, published_at, published_by)
    VALUES ('advanced-cybersecurity', 'course', 'learning-premium/course.pdf',
      'content-digest-fixture', 1024, 1, 1700001100, 'admin-fixture')
  `).run();
  apply("0053_learning_premium_storage_provider.sql");
  db.prepare(`
    INSERT INTO learning_premium_events (event_id, event_type, order_id, received_at, processed_at, attempts, last_error)
    VALUES ('event-before-0054', 'PAYMENT.CAPTURE.COMPLETED', 'order-fixture', 1700001400, NULL, 2, 'previous retry')
  `).run();
  apply("0054_learning_premium_webhook_claims.sql");
  apply("0055_learning_premium_purchase_claims.sql");
  apply("0056_learning_premium_checkout_recovery.sql");
  assert.deepEqual(
    row("SELECT reconciliation_token, reconciliation_until, checkout_create_token, checkout_create_until, checkout_create_origin FROM learning_purchases WHERE id = ?", "purchase-fixture"),
    { reconciliation_token: null, reconciliation_until: null, checkout_create_token: null, checkout_create_until: null, checkout_create_origin: null },
    "existing purchases must begin with no active reconciliation claim",
  );
  assert.deepEqual(indexColumns("learning_purchases", "uq_learning_purchases_one_open_per_learner_course"),
    { unique: true, partial: true, columns: ["learner_id", "course_slug"] });
  db.prepare(`
    INSERT INTO learning_purchases
      (id, reference, learner_id, course_slug, amount_cents, currency, paypal_env, status, created_at, updated_at)
    VALUES ('open-purchase-one', 'BZP-OPEN-ONE', 'learner-fixture', 'open-course', 500, 'USD', 'sandbox', 'pending', 1700001500, 1700001500)
  `).run();
  assert.throws(() => db.prepare(`
    INSERT INTO learning_purchases
      (id, reference, learner_id, course_slug, amount_cents, currency, paypal_env, status, created_at, updated_at)
    VALUES ('open-purchase-two', 'BZP-OPEN-TWO', 'learner-fixture', 'open-course', 500, 'USD', 'sandbox', 'approved', 1700001501, 1700001501)
  `).run(), /UNIQUE constraint failed/,
    "a learner cannot hold two pending or approved checkouts for the same course");
  assert.deepEqual(
    row("SELECT event_id, event_type, order_id, received_at, processed_at, attempts, last_error, processing_token, processing_until FROM learning_premium_events WHERE event_id = ?", "event-before-0054"),
    {
      event_id: "event-before-0054", event_type: "PAYMENT.CAPTURE.COMPLETED", order_id: "order-fixture",
      received_at: 1700001400, processed_at: null, attempts: 2, last_error: "previous retry",
      processing_token: null, processing_until: null,
    },
    "the additive claim migration preserves existing webhook history and starts old rows unclaimed",
  );

  // Validate the remaining migration-created uniqueness, lookup indexes and CHECK constraints.
  assert.deepEqual(indexColumns("learning_certificates", "idx_learning_cert_source_learner"),
    { unique: false, partial: false, columns: ["certificate_source", "learner_id", "issued_at"] });
  assert.throws(() => db.prepare(`
    INSERT INTO learning_certificates
      (id, learner_id, issued_at, certificate_source)
    VALUES ('bad-certificate-source', 'learner-fixture', 1700001200, 'unknown')
  `).run(), /CHECK constraint failed/, "certificate source must remain constrained to supported values");

  assert.deepEqual(primaryKeyColumns("learning_premium_exam_review_unlocks"),
    ["learner_id", "course_slug", "exam_sha256"]);
  assert.deepEqual(indexColumns("learning_premium_exam_review_unlocks", "idx_learning_premium_exam_review_unlocks_course"),
    { unique: false, partial: false, columns: ["course_slug", "exam_sha256"] });
  db.prepare(`
    INSERT INTO learning_premium_exam_review_unlocks
      (learner_id, course_slug, exam_sha256, unlocked_at)
    VALUES ('learner-fixture', 'advanced-cybersecurity', 'exam-v1', 1700001300)
  `).run();
  assert.throws(() => db.prepare(`
    INSERT INTO learning_premium_exam_review_unlocks
      (learner_id, course_slug, exam_sha256, unlocked_at)
    VALUES ('learner-fixture', 'advanced-cybersecurity', 'exam-v1', 1700001301)
  `).run(), /UNIQUE constraint failed/, "review unlock must be unique per learner/course/exam digest");

  assert.deepEqual(indexColumns("learning_premium_content", "idx_learning_premium_content_provider"),
    { unique: false, partial: false, columns: ["storage_provider", "kind"] });
  assert.throws(() => db.prepare(`
    UPDATE learning_premium_content SET storage_provider = 'unknown'
    WHERE course_slug = 'advanced-cybersecurity' AND kind = 'course'
  `).run(), /CHECK constraint failed/, "content storage provider must reject unknown backends");

  assert.equal(row("SELECT option_orders_json FROM learning_premium_exam_attempts WHERE id = ?", "attempt-new").option_orders_json, "{}");
  assert.equal(row("SELECT draft_version FROM learning_premium_exam_attempts WHERE id = ?", "attempt-new").draft_version, 0);
  assert.equal(row("SELECT storage_provider FROM learning_premium_content WHERE course_slug = ? AND kind = ?", "advanced-cybersecurity", "course").storage_provider, "r2");

  const repeatableMigrationState = {
    purchase: row("SELECT * FROM learning_purchases WHERE id = ?", "purchase-fixture"),
    entitlement: row("SELECT * FROM learning_entitlements WHERE id = ?", "entitlement-fixture"),
    attempt: row("SELECT * FROM learning_premium_exam_attempts WHERE id = ?", "attempt-new"),
    progress: rows("SELECT * FROM learning_premium_lesson_completions"),
    content: row("SELECT * FROM learning_premium_content WHERE course_slug = ? AND kind = ?",
      "advanced-cybersecurity", "course"),
  };
  for (const migration of [
    "0041_learning_lesson_engagement.sql",
    "0042_learning_premium.sql",
    "0043_learning_premium_content.sql",
    "0044_learning_premium_exam.sql",
    "0045_learning_premium_progress.sql",
    "0046_learning_premium_exam_integrity.sql",
    "0049_learning_premium_exam_review_unlocks.sql",
  ]) apply(migration);
  assert.deepEqual({
    purchase: row("SELECT * FROM learning_purchases WHERE id = ?", "purchase-fixture"),
    entitlement: row("SELECT * FROM learning_entitlements WHERE id = ?", "entitlement-fixture"),
    attempt: row("SELECT * FROM learning_premium_exam_attempts WHERE id = ?", "attempt-new"),
    progress: rows("SELECT * FROM learning_premium_lesson_completions"),
    content: row("SELECT * FROM learning_premium_content WHERE course_slug = ? AND kind = ?",
      "advanced-cybersecurity", "course"),
  }, repeatableMigrationState, "CREATE IF NOT EXISTS migrations must not change existing records when repeated");

  const integrity = rows("PRAGMA integrity_check");
  assert.deepEqual(integrity, [{ integrity_check: "ok" }]);
  assert.deepEqual(rows("PRAGMA foreign_key_check"), []);
  assert.equal(row("SELECT started_at FROM learning_lesson_visits WHERE learner_id = ?", "learner-fixture").started_at, 1700000001);

  console.log("Premium D1 migration data-preservation fixtures passed.");
  console.log("Covered: duplicate open attempts fail without mutation, active exam preservation, versioned progress rebuilds, existing certificates, entitlement rebuild/reversal, payment uniqueness and preservation, defaults, indexes and foreign keys.");
} finally {
  db.close();
}
