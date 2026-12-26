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
      (id, reference, learner_id, course_slug, amount_cents, currency, paypal_env,
       status, activation_status, refunded_cents, created_at, updated_at, completed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run("purchase-fixture", "BZP-FIXTURE-0001", "learner-fixture",
    "advanced-cybersecurity", 500, "USD", "live", "completed", "active",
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

  // 0046 must close all but the newest open attempt, without changing its identity.
  apply("0046_learning_premium_exam_integrity.sql");
  const oldAttempt = row("SELECT * FROM learning_premium_exam_attempts WHERE id = ?", "attempt-old");
  const newAttempt = row("SELECT * FROM learning_premium_exam_attempts WHERE id = ?", "attempt-new");
  assert.notEqual(oldAttempt.submitted_at, null, "older duplicate open attempt must be closed");
  assert.equal(oldAttempt.score_percent, null);
  assert.equal(oldAttempt.passed, null);
  assert.equal(newAttempt.submitted_at, null, "newest attempt must remain open");
  assert.equal(newAttempt.question_ids, '["q3","q4"]');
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

  assert.equal(row("SELECT option_orders_json FROM learning_premium_exam_attempts WHERE id = ?", "attempt-new").option_orders_json, "{}");
  assert.equal(row("SELECT draft_version FROM learning_premium_exam_attempts WHERE id = ?", "attempt-new").draft_version, 0);
  assert.equal(row("SELECT storage_provider FROM learning_premium_content WHERE course_slug = ? AND kind = ?", "advanced-cybersecurity", "course").storage_provider, "r2");

  const integrity = rows("PRAGMA integrity_check");
  assert.deepEqual(integrity, [{ integrity_check: "ok" }]);
  assert.deepEqual(rows("PRAGMA foreign_key_check"), []);
  assert.equal(row("SELECT started_at FROM learning_lesson_visits WHERE learner_id = ?", "learner-fixture").started_at, 1700000001);

  console.log("Premium D1 migration data-preservation fixtures passed.");
  console.log("Covered: duplicate open exams, versioned progress rebuilds, existing certificates, entitlement rebuild/reversal, purchase preservation, defaults, indexes and foreign keys.");
} finally {
  db.close();
}
