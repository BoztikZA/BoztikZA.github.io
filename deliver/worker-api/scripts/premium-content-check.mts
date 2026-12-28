// Offline authoring check for PRIVATE Premium content. Usage:
//   npx tsx scripts/premium-content-check.mts <dir>      # dir holds <slug>.course.json and <slug>.exam.json per course
// Nothing is uploaded; nothing is written. Exit code 1 if any file fails validation.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { PREMIUM_COURSES } from "../src/learning/premium/catalogue.ts";
import { courseModuleIds, validateCourseContent, validateExamBank, validateWorkbookContent, wordCount, blockText } from "../src/learning/premium/content-schema.ts";

const dir = process.argv[2];
const only = process.argv[3];
if (!dir) { console.error("usage: premium-content-check.mts <dir>"); process.exit(2); }
let failed = 0;
for (const c of PREMIUM_COURSES) {
  if (only && c.slug !== only) continue;
  const cf = join(dir, `${c.slug}.course.json`), ef = join(dir, `${c.slug}.exam.json`);
  if (!existsSync(cf)) { console.log(`MISSING ${cf}`); failed++; continue; }
  const course = JSON.parse(readFileSync(cf, "utf8"));
  const errs = validateCourseContent(course, c.slug);
  const words = (course.modules ?? []).flatMap((m: any) => m.lessons ?? []).reduce((n: number, l: any) => n + wordCount((l.blocks ?? []).flatMap(blockText)), 0);
  console.log(`${c.slug}: course ${errs.length ? "FAIL" : "ok"} (${words} words)`);
  errs.slice(0, 40).forEach((e) => console.log("   - " + e));
  failed += errs.length;
  if (!existsSync(ef)) { console.log(`MISSING ${ef}`); failed++; continue; }
  const exam = JSON.parse(readFileSync(ef, "utf8"));
  const eerrs = validateExamBank(exam, courseModuleIds(course), c.slug);
  console.log(`${c.slug}: exam ${eerrs.length ? "FAIL" : "ok"} (${exam.questions?.length ?? 0} questions)`);
  eerrs.slice(0, 40).forEach((e) => console.log("   - " + e));
  failed += eerrs.length;
  const wf = join(dir, `${c.slug}.workbook.json`);
  if (!existsSync(wf)) { console.log(`MISSING ${wf}`); failed++; continue; }
  const werrs = validateWorkbookContent(JSON.parse(readFileSync(wf, "utf8")), courseModuleIds(course), c.slug);
  console.log(`${c.slug}: workbook ${werrs.length ? "FAIL" : "ok"}`);
  werrs.slice(0, 40).forEach((e) => console.log("   - " + e));
  failed += werrs.length;
}
process.exit(failed ? 1 : 0);
