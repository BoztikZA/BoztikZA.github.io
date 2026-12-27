import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const migration = readFileSync(new URL("../migrations/0043_learning_exam_bank_storage.sql", import.meta.url), "utf8");

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(migration);
  return db;
}

function insertVersion(db, slug = "sample-course", version = "a".repeat(64), count = 1) {
  db.prepare("INSERT INTO learning_exam_bank_versions (course_slug, bank_version, schema_version, question_count, content_sha256, imported_at) VALUES (?, ?, 1, ?, ?, 100)")
    .run(slug, version, count, "b".repeat(64));
}

function insertQuestion(db, slug = "sample-course", version = "a".repeat(64), id = "q-001") {
  db.prepare("INSERT INTO learning_exam_bank_questions (course_slug, bank_version, question_id, question_position, module_id, kind, prompt, options_json, correct_indexes_json, explanation) VALUES (?, ?, ?, 0, 'm01', 'single', 'A sufficiently detailed question prompt', '[\"A\",\"B\"]', '[1]', 'A sufficiently detailed explanation that gives the learner the reasoning behind the correct choice.')")
    .run(slug, version, id);
}

test("creates versioned banks, private question rows and a per-course active pointer", () => {
  const db = database();
  try {
    insertVersion(db);
    insertQuestion(db);
    db.prepare("INSERT INTO learning_exam_bank_active (course_slug, bank_version, activated_at) VALUES (?, ?, ?)")
      .run("sample-course", "a".repeat(64), 200);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM learning_exam_bank_questions").get().n, 1);
    assert.equal(db.prepare("SELECT bank_version FROM learning_exam_bank_active WHERE course_slug = ?").get("sample-course").bank_version, "a".repeat(64));
  } finally { db.close(); }
});

test("rejects an active pointer to a missing bank version", () => {
  const db = database();
  try {
    assert.throws(() => db.prepare("INSERT INTO learning_exam_bank_active (course_slug, bank_version, activated_at) VALUES (?, ?, ?)")
      .run("sample-course", "c".repeat(64), 200), /FOREIGN KEY constraint failed/);
  } finally { db.close(); }
});

test("rejects malformed JSON, too few options and too-short explanations", () => {
  const db = database();
  try {
    insertVersion(db);
    assert.throws(() => db.prepare("INSERT INTO learning_exam_bank_questions (course_slug, bank_version, question_id, question_position, module_id, kind, prompt, options_json, correct_indexes_json, explanation) VALUES (?, ?, 'bad-json', 1, 'm01', 'single', 'A sufficiently detailed question prompt', 'not-json', '[1]', 'A sufficiently detailed explanation that gives the learner the reasoning behind the correct choice.')")
      .run("sample-course", "a".repeat(64)));
    assert.throws(() => db.prepare("INSERT INTO learning_exam_bank_questions (course_slug, bank_version, question_id, question_position, module_id, kind, prompt, options_json, correct_indexes_json, explanation) VALUES (?, ?, 'one-option', 1, 'm01', 'single', 'A sufficiently detailed question prompt', '[\"A\"]', '[0]', 'A sufficiently detailed explanation that gives the learner the reasoning behind the correct choice.')")
      .run("sample-course", "a".repeat(64)));
    assert.throws(() => db.prepare("INSERT INTO learning_exam_bank_questions (course_slug, bank_version, question_id, question_position, module_id, kind, prompt, options_json, correct_indexes_json, explanation) VALUES (?, ?, 'short-explanation', 1, 'm01', 'single', 'A sufficiently detailed question prompt', '[\"A\",\"B\"]', '[1]', 'Too short.')")
      .run("sample-course", "a".repeat(64)));
  } finally { db.close(); }
});

test("prevents imported bank versions and question records from being changed or deleted", () => {
  const db = database();
  try {
    insertVersion(db);
    insertQuestion(db);
    assert.throws(() => db.prepare("UPDATE learning_exam_bank_versions SET question_count = 2 WHERE course_slug = ?").run("sample-course"), /immutable/);
    assert.throws(() => db.prepare("DELETE FROM learning_exam_bank_versions WHERE course_slug = ?").run("sample-course"), /immutable/);
    assert.throws(() => db.prepare("UPDATE learning_exam_bank_questions SET explanation = 'tampered' WHERE question_id = ?").run("q-001"), /immutable/);
    assert.throws(() => db.prepare("DELETE FROM learning_exam_bank_questions WHERE question_id = ?").run("q-001"), /immutable/);
  } finally { db.close(); }
});

test("supports safe version activation without mutating historical question data", () => {
  const db = database();
  try {
    insertVersion(db, "sample-course", "a".repeat(64));
    insertQuestion(db, "sample-course", "a".repeat(64), "q-001");
    insertVersion(db, "sample-course", "c".repeat(64));
    insertQuestion(db, "sample-course", "c".repeat(64), "q-002");
    db.prepare("INSERT INTO learning_exam_bank_active (course_slug, bank_version, activated_at) VALUES (?, ?, ?)").run("sample-course", "a".repeat(64), 200);
    db.prepare("UPDATE learning_exam_bank_active SET bank_version = ?, activated_at = ? WHERE course_slug = ?").run("c".repeat(64), 300, "sample-course");
    assert.equal(db.prepare("SELECT question_id FROM learning_exam_bank_questions WHERE bank_version = ?").get("a".repeat(64)).question_id, "q-001");
    assert.equal(db.prepare("SELECT question_id FROM learning_exam_bank_questions WHERE bank_version = ?").get("c".repeat(64)).question_id, "q-002");
    assert.equal(db.prepare("SELECT bank_version FROM learning_exam_bank_active WHERE course_slug = ?").get("sample-course").bank_version, "c".repeat(64));
  } finally { db.close(); }
});
