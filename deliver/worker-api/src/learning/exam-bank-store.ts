// Runtime access to private, immutable D1 exam-bank versions.
import type { Env } from "../types";
import { HttpError } from "../types";
import type { ExamQuestion, QuestionKind } from "./types";

interface VersionRow {
  bank_version: string;
  schema_version: number;
  question_count: number;
  content_sha256: string;
}
interface QuestionRow {
  question_id: string;
  question_position: number;
  module_id: string;
  kind: QuestionKind;
  prompt: string;
  options_json: string;
  correct_indexes_json: string;
  explanation: string;
}
export interface LoadedExamBank {
  version: string;
  questions: ExamQuestion[];
}

function unavailable(): HttpError {
  return new HttpError(503, "exam_bank_unavailable", "This assessment is temporarily unavailable. Please try again later.");
}
function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function loadExamBank(env: Env, courseSlug: string, requestedVersion?: string): Promise<LoadedExamBank> {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(courseSlug)) throw new HttpError(404, "exam_not_found", "This course has no assessment yet.");
  const version = requestedVersion
    ? await env.DB.prepare(
        "SELECT bank_version, schema_version, question_count, content_sha256 FROM learning_exam_bank_versions WHERE course_slug = ? AND bank_version = ?",
      ).bind(courseSlug, requestedVersion).first<VersionRow>()
    : await env.DB.prepare(
        `SELECT v.bank_version, v.schema_version, v.question_count, v.content_sha256
           FROM learning_exam_bank_active a
           JOIN learning_exam_bank_versions v
             ON v.course_slug = a.course_slug AND v.bank_version = a.bank_version
          WHERE a.course_slug = ?`,
      ).bind(courseSlug).first<VersionRow>();
  if (!version || version.schema_version !== 1 || !/^[a-f0-9]{64}$/.test(version.bank_version) ||
      version.content_sha256 !== version.bank_version || !Number.isInteger(version.question_count) ||
      version.question_count < 1 || version.question_count > 1000) throw unavailable();

  const result = await env.DB.prepare(
    `SELECT question_id, question_position, module_id, kind, prompt, options_json, correct_indexes_json, explanation
       FROM learning_exam_bank_questions
      WHERE course_slug = ? AND bank_version = ?
      ORDER BY question_position ASC`,
  ).bind(courseSlug, version.bank_version).all<QuestionRow>();
  const rows = result.results ?? [];
  if (rows.length !== version.question_count) throw unavailable();

  const questions: ExamQuestion[] = [];
  const ids = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    let options: unknown, correct: unknown;
    try {
      options = JSON.parse(row.options_json);
      correct = JSON.parse(row.correct_indexes_json);
    } catch { throw unavailable(); }
    if (row.question_position !== i || !row.question_id || ids.has(row.question_id) ||
        !/^m(?:0[1-9]|10)$/.test(row.module_id) ||
        !["single", "scenario", "multi", "truefalse"].includes(row.kind) ||
        typeof row.prompt !== "string" || row.prompt.trim().length < 12 ||
        !Array.isArray(options) || options.length < 2 || options.length > 20 ||
        !options.every((x) => typeof x === "string" && x.trim().length > 0) ||
        !Array.isArray(correct) || correct.length < 1 ||
        !correct.every((x) => Number.isInteger(x) && x >= 0 && x < options.length) ||
        new Set(correct).size !== correct.length ||
        (row.kind !== "multi" && correct.length !== 1) ||
        (row.kind === "multi" && correct.length < 2) ||
        typeof row.explanation !== "string" || row.explanation.trim().length < 20) throw unavailable();
    ids.add(row.question_id);
    questions.push({
      id: row.question_id,
      module: row.module_id,
      kind: row.kind,
      prompt: row.prompt,
      options: options as string[],
      correct: correct as number[],
      explain: row.explanation,
    });
  }

  // Recreate the canonical source object so the runtime verifies the exact immutable version.
  const canonical = JSON.stringify({ schemaVersion: 1, courseSlug, questionCount: questions.length, questions });
  const digest = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)));
  if (digest !== version.bank_version) throw unavailable();
  return { version: version.bank_version, questions };
}
