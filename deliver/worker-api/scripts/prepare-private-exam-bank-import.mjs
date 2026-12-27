#!/usr/bin/env node
// Builds a private D1 import artifact from a clean, explicitly reviewed checkout
// of BoztikZA/boztik-assessment-source. It never runs migrations or contacts D1.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, mkdir, open, realpath } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC_REPO_ROOT = resolve(HERE, "../../..");
const COURSES = {
  "advanced-workplace-productivity": { questions: 64, modules: 8 },
  "career-launch-professional-readiness": { questions: 60, modules: 10 },
  "cybersecurity-digital-safety": { questions: 60, modules: 10 },
  "data-analysis-spreadsheets": { questions: 60, modules: 10 },
  "digital-marketing-social-media": { questions: 64, modules: 8 },
  "graphic-design-fundamentals": { questions: 60, modules: 10 },
  "practical-ai-productivity": { questions: 60, modules: 10 },
  "project-management-coordination": { questions: 64, modules: 8 },
  "small-business-entrepreneurship": { questions: 60, modules: 10 }
};
const sql = (value) => "'" + String(value).replace(/'/g, "''") + "'";
const isInside = (parent, candidate) => {
  const rel = relative(parent, candidate);
  return rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !rel.startsWith(sep));
};
const sha256 = (value) => createHash("sha256").update(value, "utf8").digest("hex");

export async function verifyPrivateCheckout(sourceRoot, expectedCommit) {
  if (!/^[a-f0-9]{40}$/.test(expectedCommit || "")) throw new Error("Expected private commit must be a full 40-character SHA.");
  const root = await realpath(resolve(sourceRoot));
  const git = async (...args) => (await execFileAsync("git", ["-C", root, ...args], { windowsHide: true })).stdout.trim();
  if (await realpath(await git("rev-parse", "--show-toplevel")) !== root) throw new Error("Source path must be the private repository root.");
  const head = await git("rev-parse", "HEAD");
  if (head !== expectedCommit) throw new Error("Private source checkout does not match the reviewed commit.");
  if (await git("status", "--porcelain", "--untracked-files=all")) throw new Error("Private source checkout must be clean.");
  const remote = (await git("remote", "get-url", "origin"))
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/\.git$/, "").replace(/\/$/, "").toLowerCase();
  if (remote !== "https://github.com/boztikza/boztik-assessment-source") throw new Error("Origin must be BoztikZA/boztik-assessment-source.");
  return { root, head };
}

export function buildExamBankImportSql(banks, importedAt = 0) {
  if (!Array.isArray(banks) || banks.length !== 9) throw new Error("Exactly nine free-course exam banks are required.");
  if (!Number.isInteger(importedAt) || importedAt < 0) throw new Error("Invalid import timestamp.");
  const seen = new Set();
  const statements = [];
  const expected = [];
  let total = 0;

  for (const bank of banks) {
    if (!bank || !Object.hasOwn(COURSES, bank.courseSlug) || seen.has(bank.courseSlug)) throw new Error("Missing, duplicate or unexpected course bank.");
    seen.add(bank.courseSlug);
    const courseRules = COURSES[bank.courseSlug];
    const expectedCount = courseRules.questions;
    if (bank.schemaVersion !== 1 || bank.questionCount !== expectedCount || !Array.isArray(bank.questions) || bank.questions.length !== expectedCount) {
      throw new Error("Schema or question count mismatch: " + bank.courseSlug);
    }
    const ids = new Set();
    const promptKeys = new Set();
    const moduleCounts = new Map();
    const kindCounts = { single: 0, scenario: 0, multi: 0, truefalse: 0 };
    for (const [index, q] of bank.questions.entries()) {
      const where = bank.courseSlug + " question " + (index + 1);
      if (!q || typeof q.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(q.id) || ids.has(q.id)) throw new Error("Missing or duplicate question ID: " + where);
      ids.add(q.id);
      if (typeof q.module !== "string" || !/^m(?:0[1-9]|10)$/.test(q.module) || Number(q.module.slice(1)) > courseRules.modules) throw new Error("Invalid module: " + where);
      moduleCounts.set(q.module, (moduleCounts.get(q.module) || 0) + 1);
      if (!["single", "scenario", "multi", "truefalse"].includes(q.kind)) throw new Error("Invalid question kind: " + where);
      if (typeof q.prompt !== "string" || q.prompt.trim().length < 12) throw new Error("Invalid prompt: " + where);
      const promptKey = q.prompt.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
      if (promptKeys.has(promptKey)) throw new Error("Duplicate question prompt: " + where);
      promptKeys.add(promptKey);
      kindCounts[q.kind]++;
      if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 20 || q.options.some((x) => typeof x !== "string" || !x.trim())) throw new Error("Invalid options: " + where);
      if (!Array.isArray(q.correct) || q.correct.length < 1 || new Set(q.correct).size !== q.correct.length || q.correct.some((x) => !Number.isInteger(x) || x < 0 || x >= q.options.length)) throw new Error("Invalid correct indexes: " + where);
      if (q.kind !== "multi" && q.correct.length !== 1) throw new Error("Single-answer kind must have exactly one answer: " + where);
      if (q.kind === "multi" && (q.correct.length < 2 || q.correct.length > 3)) throw new Error("Multi kind must have two or three answers: " + where);
      if (typeof q.explain !== "string" || q.explain.trim().length < 20) throw new Error("Explanation is missing or too short: " + where);
    }

    const kindRanges = { single: [0.45, 0.65], scenario: [0.15, 0.25], multi: [0.05, 0.20], truefalse: [0.05, 0.20] };
    for (const [kind, [min, max]] of Object.entries(kindRanges)) {
      const share = kindCounts[kind] / expectedCount;
      if (share < min || share > max) throw new Error("Question kind distribution is outside the approved range: " + bank.courseSlug + " / " + kind);
    }
    const expectedPerModule = expectedCount / courseRules.modules;
    for (let moduleNumber = 1; moduleNumber <= courseRules.modules; moduleNumber++) {
      const moduleId = "m" + String(moduleNumber).padStart(2, "0");
      if (moduleCounts.get(moduleId) !== expectedPerModule) throw new Error("Module question distribution mismatch: " + bank.courseSlug + " / " + moduleId);
    }

    // The digest is the immutable bank version. Re-importing identical content is idempotent.
    const canonical = JSON.stringify(bank);
    const version = sha256(canonical);
    const course = bank.courseSlug;
    statements.push(
      "INSERT OR IGNORE INTO learning_exam_bank_versions (course_slug,bank_version,schema_version,question_count,content_sha256,imported_at) VALUES (" +
      [course, version].map(sql).join(",") + ",1," + expectedCount + "," + sql(version) + "," + importedAt + ");"
    );
    for (const [position, q] of bank.questions.entries()) {
      statements.push(
        "INSERT OR IGNORE INTO learning_exam_bank_questions (course_slug,bank_version,question_id,question_position,module_id,kind,prompt,options_json,correct_indexes_json,explanation) VALUES (" +
        [course, version, q.id].map(sql).join(",") + "," + position + "," + [q.module, q.kind, q.prompt, JSON.stringify(q.options), JSON.stringify(q.correct), q.explain].map(sql).join(",") + ");"
      );
    }
    expected.push({ courseSlug: course, version, questionCount: expectedCount });
    total += expectedCount;
  }
  if (seen.size !== 9 || total !== 552) throw new Error("Nine-course release total does not reconcile.");
  // Surface any legacy in-progress attempts that could not be pinned by question ID.
  // Source removal must wait until this result is empty after manual reconciliation/expiry.
  statements.push("SELECT course_slug, COUNT(*) AS unpinned_legacy_attempts FROM learning_attempts WHERE status='in_progress' AND bank_version IS NULL GROUP BY course_slug;");
  return {
    sql: "-- PRIVATE EXAM ANSWER DATA. Keep this file outside the public repository.\n" +
      "-- Contains 552 questions across nine courses. Never publish or commit this artifact.\n" +
      statements.join("\n") + "\n",
    activationSql: buildExamBankActivationSql(expected, importedAt),
    banks: expected,
    total
  };
}

export function buildExamBankActivationSql(expected, activatedAt) {
  if (!Array.isArray(expected) || expected.length !== 9) {
    throw new Error("Expected 9 course banks for activation.");
  }
  const statements = ["BEGIN IMMEDIATE;"];
  for (const { courseSlug: course, version, questionCount: expectedCount } of expected) {
    statements.push(
      "INSERT INTO learning_exam_bank_active (course_slug,bank_version,activated_at) " +
      "SELECT " + sql(course) + "," + sql(version) + "," + activatedAt +
      " WHERE (SELECT COUNT(*) FROM learning_exam_bank_questions WHERE course_slug=" + sql(course) + " AND bank_version=" + sql(version) + ")=" + expectedCount +
      " AND EXISTS (SELECT 1 FROM learning_exam_bank_versions WHERE course_slug=" + sql(course) + " AND bank_version=" + sql(version) +
      " AND question_count=" + expectedCount + " AND content_sha256=" + sql(version) + ") " +
      "ON CONFLICT(course_slug) DO UPDATE SET bank_version=excluded.bank_version, activated_at=excluded.activated_at;"
    );
    statements.push(
      "UPDATE learning_attempts SET bank_version=" + sql(version) +
      " WHERE course_slug=" + sql(course) + " AND status='in_progress' AND bank_version IS NULL" +
      " AND EXISTS (SELECT 1 FROM learning_exam_bank_active WHERE course_slug=" + sql(course) + " AND bank_version=" + sql(version) + ")" +
      " AND NOT EXISTS (SELECT 1 FROM json_each(learning_attempts.question_order) q" +
      " WHERE NOT EXISTS (SELECT 1 FROM learning_exam_bank_questions b WHERE b.course_slug=" + sql(course) +
      " AND b.bank_version=" + sql(version) + " AND b.question_id=q.value));"
    );
  }
  statements.push("COMMIT;");
  return statements.join("\n") + "\n";
}

export function verifyExamBankRelease(db, expected) {
  if (!Array.isArray(expected) || expected.length !== 9) {
    throw new Error("Release verification requires all 9 expected course banks.");
  }
  const seenCourses = new Set();
  let totalQuestions = 0;
  for (const item of expected) {
    const { courseSlug, version, questionCount } = item;
    const rules = COURSES[courseSlug];
    if (!rules || seenCourses.has(courseSlug) || questionCount !== rules.questions) {
      throw new Error("Unexpected or duplicate course in release verification: " + courseSlug);
    }
    seenCourses.add(courseSlug);
    const vRow = db.prepare(
      "SELECT bank_version, schema_version, question_count, content_sha256 FROM learning_exam_bank_versions WHERE course_slug = ? AND bank_version = ?"
    ).get(courseSlug, version);
    if (!vRow || vRow.schema_version !== 1 || vRow.question_count !== questionCount || vRow.content_sha256 !== version) {
      throw new Error("Version metadata verification failed for " + courseSlug);
    }
    const rows = db.prepare(
      "SELECT question_id, question_position, module_id, kind, prompt, options_json, correct_indexes_json, explanation " +
      "FROM learning_exam_bank_questions WHERE course_slug = ? AND bank_version = ? ORDER BY question_position ASC"
    ).all(courseSlug, version);
    if (rows.length !== questionCount) {
      throw new Error("Stored question count mismatch for " + courseSlug + ": expected " + questionCount + ", got " + rows.length);
    }
    const ids = new Set();
    const moduleCounts = new Map();
    const questions = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.question_position !== i) {
        throw new Error("Non-sequential question_position in " + courseSlug + " at index " + i);
      }
      if (!r.question_id || ids.has(r.question_id)) {
        throw new Error("Duplicate or missing question_id in " + courseSlug + ": " + r.question_id);
      }
      ids.add(r.question_id);
      const options = JSON.parse(r.options_json);
      const correct = JSON.parse(r.correct_indexes_json);
      if (!Array.isArray(options) || options.length < 2 || options.length > 20 ||
          !options.every((x) => typeof x === "string" && x.trim().length > 0)) {
        throw new Error("Invalid options_json in " + courseSlug + " / " + r.question_id);
      }
      if (!Array.isArray(correct) || correct.length < 1 ||
          !correct.every((x) => Number.isInteger(x) && x >= 0 && x < options.length) ||
          new Set(correct).size !== correct.length ||
          (r.kind !== "multi" && correct.length !== 1) ||
          (r.kind === "multi" && correct.length < 2)) {
        throw new Error("Invalid correct_indexes_json in " + courseSlug + " / " + r.question_id);
      }
      if (typeof r.prompt !== "string" || r.prompt.trim().length < 12 ||
          typeof r.explanation !== "string" || r.explanation.trim().length < 20) {
        throw new Error("Invalid prompt or explanation in " + courseSlug + " / " + r.question_id);
      }
      moduleCounts.set(r.module_id, (moduleCounts.get(r.module_id) ?? 0) + 1);
      questions.push({
        id: r.question_id,
        module: r.module_id,
        kind: r.kind,
        prompt: r.prompt,
        options,
        correct,
        explain: r.explanation
      });
    }
    const perModule = questionCount / rules.modules;
    for (let m = 1; m <= rules.modules; m++) {
      const modId = "m" + String(m).padStart(2, "0");
      if (moduleCounts.get(modId) !== perModule) {
        throw new Error("Module coverage mismatch in " + courseSlug + " / " + modId);
      }
    }
    const digest = sha256(JSON.stringify({ schemaVersion: 1, courseSlug, questionCount: questions.length, questions }));
    if (digest !== version) {
      throw new Error("Recomputed SHA-256 digest mismatch for " + courseSlug);
    }
    totalQuestions += rows.length;
  }
  if (seenCourses.size !== 9 || totalQuestions !== 552) {
    throw new Error("Release verification failed: expected 9 courses and 552 questions.");
  }
  return { verifiedCourses: 9, totalQuestions: 552 };
}

export function activateExamBankRelease(db, expected, activatedAt) {
  verifyExamBankRelease(db, expected);
  db.exec("BEGIN IMMEDIATE;");
  try {
    for (const { courseSlug: course, version, questionCount: expectedCount } of expected) {
      db.exec(
        "INSERT INTO learning_exam_bank_active (course_slug,bank_version,activated_at) " +
        "SELECT " + sql(course) + "," + sql(version) + "," + activatedAt +
        " WHERE (SELECT COUNT(*) FROM learning_exam_bank_questions WHERE course_slug=" + sql(course) + " AND bank_version=" + sql(version) + ")=" + expectedCount +
        " AND EXISTS (SELECT 1 FROM learning_exam_bank_versions WHERE course_slug=" + sql(course) + " AND bank_version=" + sql(version) +
        " AND question_count=" + expectedCount + " AND content_sha256=" + sql(version) + ") " +
        "ON CONFLICT(course_slug) DO UPDATE SET bank_version=excluded.bank_version, activated_at=excluded.activated_at;"
      );
    }
    const activeRows = db.prepare("SELECT course_slug, bank_version FROM learning_exam_bank_active").all();
    if (activeRows.length !== 9) {
      throw new Error("Atomic activation failed: expected 9 active pointers, found " + activeRows.length);
    }
    const activeMap = new Map(activeRows.map((r) => [r.course_slug, r.bank_version]));
    for (const { courseSlug, version } of expected) {
      if (activeMap.get(courseSlug) !== version) {
        throw new Error("Atomic activation failed: active pointer mismatch for " + courseSlug);
      }
    }
    for (const { courseSlug: course, version } of expected) {
      db.exec(
        "UPDATE learning_attempts SET bank_version=" + sql(version) +
        " WHERE course_slug=" + sql(course) + " AND status='in_progress' AND bank_version IS NULL" +
        " AND EXISTS (SELECT 1 FROM learning_exam_bank_active WHERE course_slug=" + sql(course) + " AND bank_version=" + sql(version) + ")" +
        " AND NOT EXISTS (SELECT 1 FROM json_each(learning_attempts.question_order) q" +
        " WHERE NOT EXISTS (SELECT 1 FROM learning_exam_bank_questions b WHERE b.course_slug=" + sql(course) +
        " AND b.bank_version=" + sql(version) + " AND b.question_id=q.value));"
      );
    }
    db.exec("COMMIT;");
  } catch (error) {
    try { db.exec("ROLLBACK;"); } catch {}
    throw error;
  }
  return { activatedCourses: expected.length };
}

async function main() {
  const args = process.argv.slice(2);
  const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const sourceRoot = value("--private-source");
  const expectedCommit = value("--expected-private-commit");
  const outputArg = value("--output");
  if (!sourceRoot || !expectedCommit || !outputArg) {
    throw new Error("Usage: node scripts/prepare-private-exam-bank-import.mjs --private-source <private-checkout> --expected-private-commit <40-char-sha> --output <private-output.sql>");
  }
  const { root, head } = await verifyPrivateCheckout(sourceRoot, expectedCommit);
  const publicRoot = await realpath(PUBLIC_REPO_ROOT);
  const output = resolve(outputArg);
  const outputDir = await realpath(dirname(output));
  if (isInside(publicRoot, output) || isInside(publicRoot, outputDir)) throw new Error("Import artifact must be written outside the public repository.");
  if (isInside(root, output) || isInside(root, outputDir)) throw new Error("Import artifact must be written outside the private source checkout.");
  const banks = [];
  for (const [slug, rules] of Object.entries(COURSES)) {
    const file = resolve(root, "free-courses", slug, "exam-bank.json");
    if (!isInside(root, file)) throw new Error("Private source path escapes checkout.");
    const realFile = await realpath(file);
    if (!isInside(root, realFile)) throw new Error("Exam bank symlink escapes private checkout: " + slug);
    const bank = JSON.parse(await readFile(realFile, "utf8"));
    if (bank.courseSlug !== slug || bank.questionCount !== rules.questions) throw new Error("Course metadata mismatch: " + slug);
    banks.push(bank);
  }
  const result = buildExamBankImportSql(banks, Math.floor(Date.now() / 1000));
  await mkdir(outputDir, { recursive: true });
  const handle = await open(output, "wx", 0o600);
  try { await handle.writeFile(result.sql, "utf8"); await handle.chmod(0o600); }
  finally { await handle.close(); }
  console.log(JSON.stringify({ privateCommit: head, total: result.total, banks: result.banks, output: output, bytes: Buffer.byteLength(result.sql) }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
