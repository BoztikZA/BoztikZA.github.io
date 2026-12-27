// Generates the two derived artefacts from learning/courses/*/course.json + rules.json:
//   src/learning/manifest.generated.ts   Worker-side rules (lesson ids, pass marks). NO answers.
//   learning/data/courses.json           public catalogue used by the Learning homepage.
//   npm run learning:build           write
//   npm run learning:build -- --check   fail if the committed files are stale (used by CI)
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { CourseRules } from "../src/learning/types.ts";
import { LEARNING_CATEGORIES } from "../src/learning/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "../../..");
const COURSES = join(ROOT, "learning/courses");
const OUT_TS = join(here, "../src/learning/manifest.generated.ts");
const OUT_JSON = join(ROOT, "learning/data/courses.json");
const check = process.argv.includes("--check");

interface RuleEntry {
  passMark: number; practicalPassMark: number | null; bankQuestionCount: number;
  /** Optional per-course shape. Absent = the original contract (10 modules, whole 30-question bank per attempt). */
  moduleCount?: number; minBankQuestions?: number; questionsPerAttempt?: number;
  attemptPolicy?: { maxAttempts: number; requireVerifiedEmail: true };
  certificateWording?: "completion";
}
const rules = JSON.parse(readFileSync(join(COURSES, "rules.json"), "utf8")) as Record<string, RuleEntry>;
const slugs = readdirSync(COURSES, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(COURSES, d.name, "course.json"))).map((d) => d.name).sort((a, b) => { const o = Object.keys(rules); const ia = o.indexOf(a), ib = o.indexOf(b); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b); }); // display order = key order in rules.json

const manifest: CourseRules[] = [];
const catalogue: Record<string, unknown>[] = [];
for (const slug of slugs) {
  const c = JSON.parse(readFileSync(join(COURSES, slug, "course.json"), "utf8"));
  if (c.slug !== slug) throw new Error(`${slug}: course.json slug mismatch`);
  if (!(LEARNING_CATEGORIES as readonly string[]).includes(c.category)) throw new Error(`${slug}: unknown category ${c.category}`);
  const r = rules[slug];
  if (!r || !(r.passMark > 0 && r.passMark <= 100)) throw new Error(`${slug}: missing/invalid rules.json entry`);
  const lessons = c.modules.flatMap((m: any) => m.lessons);
  if (!c.finalProject || !c.finalProject.title || !(c.finalProject.brief || c.finalProject.summary) || !Array.isArray(c.finalProject.deliverables) || c.finalProject.deliverables.length < 3 || !Array.isArray(c.finalProject.criteria) || c.finalProject.criteria.length < 3) throw new Error(`${slug}: finalProject is required and must include a title, brief/summary, at least three deliverables and three assessment criteria`);
  if (!Array.isArray(c.finalProject.criterionEvidence) || c.finalProject.criterionEvidence.length !== c.finalProject.criteria.length || c.finalProject.criterionEvidence.some((item: unknown) => typeof item !== "string" || item.trim().length < 40)) throw new Error(`${slug}: each final-project review criterion needs one meaningful evidence prompt`);
  if (!Array.isArray(c.references) || c.references.length < 4 || c.references.length > 5) throw new Error(`${slug}: references must contain four to five curated external sources`);
  const referenceUrls = new Set<string>();
  for (const [index, ref] of c.references.entries()) {
    if (!ref || typeof ref.title !== "string" || !ref.title.trim() || typeof ref.provider !== "string" || !ref.provider.trim() || typeof ref.description !== "string" || ref.description.trim().length < 40) throw new Error(`${slug}: reference ${index + 1} needs a title, provider and learner-focused description`);
    let parsedUrl: URL;
    try { parsedUrl = new URL(ref.url); } catch { throw new Error(`${slug}: reference ${index + 1} has an invalid URL`); }
    if (parsedUrl.protocol !== "https:") throw new Error(`${slug}: reference ${index + 1} must use HTTPS`);
    if (referenceUrls.has(parsedUrl.href)) throw new Error(`${slug}: duplicate reference URL ${parsedUrl.href}`);
    referenceUrls.add(parsedUrl.href);
  }
  const questionCount = r.bankQuestionCount;
  if (!Number.isInteger(questionCount) || questionCount < 1) throw new Error(`${slug}: rules.json needs an exact bankQuestionCount`);
  if (r.minBankQuestions != null && questionCount < r.minBankQuestions) throw new Error(`${slug}: bankQuestionCount ${questionCount} is below the minimum ${r.minBankQuestions}`);
  if (r.moduleCount != null && r.moduleCount !== c.modules.length) throw new Error(`${slug}: rules.json says ${r.moduleCount} modules, course.json has ${c.modules.length}`);
  if (r.questionsPerAttempt != null && !(Number.isInteger(r.questionsPerAttempt) && r.questionsPerAttempt >= 10 && r.questionsPerAttempt <= questionCount)) throw new Error(`${slug}: questionsPerAttempt must be an integer between 10 and the bank size (${questionCount})`);
  if (r.attemptPolicy && !(Number.isInteger(r.attemptPolicy.maxAttempts) && r.attemptPolicy.maxAttempts >= 1 && r.attemptPolicy.maxAttempts <= 10 && r.attemptPolicy.requireVerifiedEmail === true)) throw new Error(`${slug}: invalid attemptPolicy`);
  // Optional fields are emitted only when configured in rules.json.
  manifest.push({
    slug, title: c.title, category: c.category, passMark: r.passMark, practicalPassMark: r.practicalPassMark,
    questionCount,
    ...(r.questionsPerAttempt != null ? { questionsPerAttempt: r.questionsPerAttempt } : {}),
    ...(r.attemptPolicy ? { attemptPolicy: r.attemptPolicy } : {}),
    ...(r.certificateWording ? { certificateWording: r.certificateWording } : {}),
    moduleIds: c.modules.map((m: any) => m.id), lessonIds: lessons.map((l: any) => l.id),
  });
  catalogue.push({
    slug, title: c.title, subtitle: c.subtitle, category: c.category, level: c.level, summary: c.summary,
    estimatedHours: c.estimatedHours, modules: c.modules.length, lessons: lessons.length,
    minutes: lessons.reduce((n: number, l: any) => n + (l.minutes || 0), 0),
    passMark: r.passMark, practicalPassMark: r.practicalPassMark, questionCount: exam.length,
    ...(r.questionsPerAttempt != null ? { questionsPerAttempt: r.questionsPerAttempt } : {}),
    ...(r.attemptPolicy ? { maxAttempts: r.attemptPolicy.maxAttempts } : {}),
  });
}

const ts = `// GENERATED by scripts/learning-build.mts from learning/courses/*. Do not edit by hand.\n// Contains lesson ids and pass marks only. Exam answers live in ./exams/* and are never generated here.\nimport type { CourseRules } from "./types";\n\nexport const COURSE_RULES: CourseRules[] = ${JSON.stringify(manifest, null, 2)};\n`;
const json = JSON.stringify({ version: 1, courses: catalogue }, null, 2) + "\n";

function sync(path: string, body: string) {
  const current = existsSync(path) ? readFileSync(path, "utf8") : null;
  if (check) { if (current !== body) { console.error(`STALE: ${path} — run npm run learning:build`); process.exitCode = 1; } return; }
  mkdirSync(dirname(path), { recursive: true });
  if (current !== body) writeFileSync(path, body);
  console.log(`${current === body ? "unchanged" : "wrote"} ${path}`);
}
sync(OUT_TS, ts);
sync(OUT_JSON, json);
