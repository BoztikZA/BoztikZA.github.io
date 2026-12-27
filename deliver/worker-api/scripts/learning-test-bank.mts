// Synthetic assessment fixtures for automated tests only. Never use this data in production.
import { createHash } from "node:crypto";
import { getCourse } from "../src/learning/core.ts";
import { COURSE_RULES } from "../src/learning/manifest.generated.ts";
import type { ExamQuestion } from "../src/learning/types.ts";

export function testBankFor(slug: string): ExamQuestion[] {
  const course = getCourse(slug);
  const modules = course.moduleIds;
  const base = Math.floor(course.questionCount / modules.length);
  const remainder = course.questionCount % modules.length;
  const questions: ExamQuestion[] = [];
  for (let moduleIndex = 0; moduleIndex < modules.length; moduleIndex++) {
    const moduleId = modules[moduleIndex]!;
    const count = base + (moduleIndex < remainder ? 1 : 0);
    for (let i = 0; i < count; i++) {
      const kind = i % 13 === 0 ? "truefalse" : i % 11 === 0 ? "multi" : i % 7 === 0 ? "scenario" : "single";
      const options = kind === "truefalse" ? ["True", "False"] : ["Synthetic option A", "Synthetic option B", "Synthetic option C", "Synthetic option D"];
      const correct = kind === "multi" ? [0, 2] : kind === "truefalse" ? [i % 2] : [i % 4];
      questions.push({
        id: `test-${slug}-${moduleId}-${i + 1}`,
        module: moduleId,
        kind,
        prompt: `Synthetic test-only assessment prompt for ${slug}, ${moduleId}, item ${i + 1}: choose the best option.`,
        options,
        correct,
        explain: "This synthetic explanation exists only to exercise automated grading and response filtering; it is not course content and must never be used in a learner-facing production assessment."
      });
    }
  }
  return questions;
}

export function seedTestExamBank(db: any, slug: string): string {
  const questions = testBankFor(slug);
  const canonical = JSON.stringify({ schemaVersion: 1, courseSlug: slug, questionCount: questions.length, questions });
  const version = createHash("sha256").update(canonical, "utf8").digest("hex");
  db.prepare("INSERT OR IGNORE INTO learning_exam_bank_versions (course_slug, bank_version, schema_version, question_count, content_sha256, imported_at) VALUES (?, ?, 1, ?, ?, ?)")
    .run(slug, version, questions.length, version, Math.floor(Date.now() / 1000));
  for (const [position, q] of questions.entries()) {
    db.prepare("INSERT OR IGNORE INTO learning_exam_bank_questions (course_slug, bank_version, question_id, question_position, module_id, kind, prompt, options_json, correct_indexes_json, explanation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(slug, version, q.id, position, q.module, q.kind, q.prompt, JSON.stringify(q.options), JSON.stringify(q.correct), q.explain);
  }
  db.prepare("INSERT INTO learning_exam_bank_active (course_slug, bank_version, activated_at) VALUES (?, ?, ?) ON CONFLICT(course_slug) DO UPDATE SET bank_version=excluded.bank_version, activated_at=excluded.activated_at")
    .run(slug, version, Math.floor(Date.now() / 1000));
  return version;
}

export function seedAllTestExamBanks(db: any): void {
  for (const course of COURSE_RULES) seedTestExamBank(db, course.slug);
}
