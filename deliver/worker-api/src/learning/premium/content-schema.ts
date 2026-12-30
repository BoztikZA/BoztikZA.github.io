// Boztik Learning Premium: validation for PRIVATE course content and exam banks.
// Pure functions (no Worker or R2 imports) so the same rules run in the admin upload route, in the Worker tests
// and in the offline authoring check (scripts/premium-content-check.mts).
//
// Course content uses the same block vocabulary as the free courses (p, h, list, callout, steps, table, code,
// exercise, check) so the existing lesson player can render it, with stricter depth requirements.
import type { ExamQuestion } from "../types";

export const LESSON_ID_RE = /^m\d{2}-l\d{2}$/;
export const MODULE_ID_RE = /^m\d{2}$/;
export const MAX_COURSE_JSON_BYTES = 3 * 1024 * 1024;
export const MAX_EXAM_JSON_BYTES = 1024 * 1024;
export const MAX_WORKBOOK_BYTES = 25 * 1024 * 1024;

export const MIN_LESSONS = 8;
export const MAX_LESSONS = 12;
export const MIN_LESSON_WORDS = 1400;
export const MIN_EXAM_QUESTIONS = 40;

const BLOCK_TYPES = new Set(["p", "h", "list", "callout", "steps", "table", "code", "exercise", "check"]);
const CALLOUT_TONES = new Set(["tip", "warning", "key", "example"]);
const CHECK_KINDS = new Set(["single", "multi", "truefalse"]);
const EXAM_KINDS = new Set(["single", "scenario", "multi", "truefalse"]);

type Json = Record<string, any>;
const isStr = (v: unknown, min = 1): v is string => typeof v === "string" && v.trim().length >= min;
const isArr = (v: unknown, min = 0): v is unknown[] => Array.isArray(v) && v.length >= min;

export function blockText(b: Json): string[] {
  if (!b || typeof b !== "object" || Array.isArray(b)) return [];
  switch (b.type) {
    case "p": case "h": case "code": return [b.text ?? ""];
    case "list": return b.items ?? [];
    case "callout": return [b.title ?? "", b.text ?? ""];
    case "steps": return [b.title ?? "", ...(b.items ?? []).flatMap((i: Json) => [i.title, i.text])];
    case "table": return [b.caption ?? "", ...(b.headers ?? []), ...(b.rows ?? []).flat()];
    case "exercise": return [b.title ?? "", b.intro ?? "", ...(b.tasks ?? []), b.reflection ?? ""];
    case "check": return [b.prompt ?? "", ...(b.options ?? []), b.explain ?? ""];
    default: return [];
  }
}
export const wordCount = (strings: string[]): number => strings.join(" ").split(/\s+/).filter(Boolean).length;

/** Phrases that mark filler. The check is a floor against lazy drafts, not a measure of quality. */
const FILLER = [/in today'?s (fast-paced|digital|ever-changing)/i, /\bdelve\b/i, /\bunlock the (power|potential)\b/i, /\bgame[- ]changer\b/i, /\bit is important to note that\b/i, /\bin conclusion\b/i];

export function validateCourseContent(input: unknown, expectedSlug?: string): string[] {
  const errs: string[] = [];
  const bad = (m: string) => errs.push(m);
  if (!input || typeof input !== "object") return ["content must be a JSON object"];
  const c = input as Json;
  if (expectedSlug && c.slug !== expectedSlug) bad(`slug must be "${expectedSlug}"`);
  for (const k of ["slug", "title", "subtitle", "category", "level", "summary", "description", "estimatedHours", "prerequisites"]) if (!isStr(c[k])) bad(`${k} is required`);
  for (const k of ["outcomes", "audience", "furtherLearning"]) if (!isArr(c[k], 3) || !(c[k] as unknown[]).every((x) => isStr(x))) bad(`${k} needs at least 3 text entries`);
  if (!isArr(c.modules, 3)) { bad("at least 3 modules are required"); return errs; }

  const lessonIds = new Set<string>(); const checkIds = new Set<string>(); const moduleIds = new Set<string>();
  let lessonCount = 0;
  for (const [mi, m] of (c.modules as Json[]).entries()) {
    const mw = `module ${mi + 1}`;
    if (!m || typeof m !== "object" || Array.isArray(m)) { bad(`${mw}: module must be an object`); continue; }
    if (!MODULE_ID_RE.test(m?.id ?? "") || moduleIds.has(m.id)) bad(`${mw}: id must be unique and look like m01`); else moduleIds.add(m.id);
    if (m.id !== `m${String(mi + 1).padStart(2, "0")}`) bad(`${mw}: ids must run m01, m02, … in order`);
    if (!isStr(m.title) || !isStr(m.summary, 20)) bad(`${mw}: title and summary are required`);
    if (!isArr(m.objectives, 2)) bad(`${mw}: at least 2 objectives`);
    if (!isArr(m.lessons, 1)) { bad(`${mw}: needs lessons`); continue; }
    for (const [li, l] of (m.lessons as Json[]).entries()) {
      const where = `${m.id}/lesson ${li + 1}`;
      if (!l || typeof l !== "object" || Array.isArray(l)) { bad(`${where}: lesson must be an object`); continue; }
      lessonCount++;
      if (!LESSON_ID_RE.test(l?.id ?? "") || lessonIds.has(l.id)) bad(`${where}: id must be unique and look like m01-l01`); else lessonIds.add(l.id);
      if (l.id !== `${m.id}-l${String(li + 1).padStart(2, "0")}`) bad(`${where}: id must be ${m.id}-l${String(li + 1).padStart(2, "0")}`);
      if (!isStr(l.title, 5)) bad(`${where}: title required`);
      if (!Number.isInteger(l.minutes) || l.minutes < 15 || l.minutes > 60) bad(`${where}: minutes must be 15–60`);
      if (!isArr(l.blocks, 8)) { bad(`${where}: needs at least 8 blocks`); continue; }
      let checks = 0, exercises = 0, examples = 0, headings = 0;
      for (const [bi, b] of (l.blocks as Json[]).entries()) {
        const bw = `${where} block ${bi + 1}`;
        if (!b || !BLOCK_TYPES.has(b.type)) { bad(`${bw}: unknown block type`); continue; }
        if (b.type === "p" || b.type === "h") { if (!isStr(b.text)) bad(`${bw}: text required`); if (b.type === "h") headings++; }
        if (b.type === "code" && (!isStr(b.label) || !isStr(b.text))) bad(`${bw}: code needs label and text`);
        if (b.type === "list" && (typeof b.ordered !== "boolean" || !isArr(b.items, 2))) bad(`${bw}: list needs ordered:boolean and 2+ items`);
        if (b.type === "callout") { if (!CALLOUT_TONES.has(b.tone) || !isStr(b.title) || !isStr(b.text)) bad(`${bw}: callout needs tone, title, text`); if (b.tone === "example") examples++; }
        if (b.type === "steps" && (!isStr(b.title) || !isArr(b.items, 3) || b.items.length > 8 || !(b.items as Json[]).every((i) => isStr(i?.title) && isStr(i?.text)))) bad(`${bw}: steps need a title and 3–8 items with title and text`);
        if (b.type === "table") {
          if (!isArr(b.headers, 2) || b.headers.length > 6 || !isArr(b.rows, 2) || !b.rows.every((r: unknown) => Array.isArray(r) && r.length === b.headers.length)) bad(`${bw}: table needs 2–6 headers and 2+ rows of matching width`);
        }
        if (b.type === "exercise") { exercises++; if (!isStr(b.title) || !isStr(b.intro) || !isArr(b.tasks, 2) || !isStr(b.reflection)) bad(`${bw}: exercise needs title, intro, 2+ tasks, reflection`); }
        if (b.type === "check") {
          checks++;
          if (!isStr(b.id) || checkIds.has(b.id)) bad(`${bw}: check id must be unique`); else checkIds.add(b.id);
          if (!CHECK_KINDS.has(b.kind) || !isStr(b.prompt) || !isArr(b.options, 2) || !isArr(b.correct, 1) || !isStr(b.explain, 30)) bad(`${bw}: check is incomplete`);
          else if (!(b.correct as unknown[]).every((i) => Number.isInteger(i) && (i as number) >= 0 && (i as number) < b.options.length)) bad(`${bw}: check.correct out of range`);
          else if (b.kind === "single" && b.correct.length !== 1) bad(`${bw}: single needs exactly one correct`);
          else if (b.kind === "multi" && (b.correct.length < 2 || b.options.length < 4)) bad(`${bw}: multi needs 2+ correct of 4+ options`);
        }
      }
      if (checks < 2) bad(`${where}: needs at least 2 knowledge checks`);
      if (exercises < 1) bad(`${where}: needs at least 1 exercise`);
      if (examples < 1) bad(`${where}: needs at least 1 worked example or case study (callout tone "example")`);
      if (headings < 2) bad(`${where}: needs at least 2 headings`);
      const text = (l.blocks as Json[]).flatMap(blockText);
      const words = wordCount(text);
      if (words < MIN_LESSON_WORDS) bad(`${where}: ${words} words; premium lessons need at least ${MIN_LESSON_WORDS}`);
      for (const re of FILLER) if (re.test(text.join(" "))) bad(`${where}: contains filler phrasing (${re.source})`);
    }
  }
  if (lessonCount < MIN_LESSONS || lessonCount > MAX_LESSONS) bad(`course needs ${MIN_LESSONS}–${MAX_LESSONS} lessons (has ${lessonCount})`);

  // The advertised study range includes guided lessons plus independent practice,
  // the final project and assessment. It must never understate guided lesson time.
  const estimate = typeof c.estimatedHours === "string"
    ? c.estimatedHours.trim().match(/^(\d+(?:\.\d+)?)\s*(?:–|-|to)\s*(\d+(?:\.\d+)?)\s*hours?$/i)
    : null;
  if (!estimate) {
    bad("estimatedHours must be a numeric range such as \"14–18 hours\"");
  } else {
    const minimum = Number(estimate[1]);
    const maximum = Number(estimate[2]);
    if (!Number.isFinite(minimum) || !Number.isFinite(maximum) || minimum <= 0 || maximum < minimum) {
      bad("estimatedHours must be a positive range with the maximum at least the minimum");
    } else {
      const guidedMinutes = (c.modules as Json[]).flatMap((m) => m && typeof m === "object" && Array.isArray(m.lessons) ? m.lessons : [])
        .reduce((total, lesson) => total + (Number.isInteger(lesson?.minutes) && lesson.minutes > 0 ? lesson.minutes : 0), 0);
      if (minimum * 60 < guidedMinutes) {
        bad(`estimatedHours lower bound (${minimum} hours) must cover guided lesson time (${Math.ceil(guidedMinutes / 60 * 10) / 10} hours)`);
      }
    }
  }

  const fp = c.finalProject;
  if (!fp || !isStr(fp.title) || !isStr(fp.brief, 80) || !isArr(fp.deliverables, 4) || !isArr(fp.criteria, 4)) bad("finalProject needs title, brief, 4+ deliverables and 4+ criteria");
  if (!isArr(c.references, 5)) bad("at least 5 references are required");
  else for (const [i, r] of (c.references as Json[]).entries()) {
    if (!isStr(r?.title) || !isStr(r?.provider) || !isStr(r?.description) || !/^https:\/\/[^\s]+$/.test(r?.url ?? "")) bad(`reference ${i + 1}: title, provider, description and an https url are required`);
  }
  return errs;
}

export interface ExamFile { passMark: number; questionsPerAttempt?: number; questions: ExamQuestion[] }

export function validateExamBank(input: unknown, moduleIds: string[], expectedSlug?: string): string[] {
  const errs: string[] = [];
  const bad = (m: string) => errs.push(m);
  if (!input || typeof input !== "object") return ["exam must be a JSON object"];
  const e = input as Json;
  if (!Number.isInteger(e.passMark) || e.passMark < 50 || e.passMark > 95) bad("passMark must be an integer 50–95");
  if (!isArr(e.questions, MIN_EXAM_QUESTIONS)) { bad(`at least ${MIN_EXAM_QUESTIONS} questions are required`); return errs; }
  if (e.questionsPerAttempt != null && (!Number.isInteger(e.questionsPerAttempt) || e.questionsPerAttempt < 20 || e.questionsPerAttempt > e.questions.length)) bad("questionsPerAttempt must be an integer between 20 and the bank size");
  const ids = new Set<string>(); const perModule = new Map<string, number>();
  for (const [i, q] of (e.questions as Json[]).entries()) {
    const w = `question ${i + 1}`;
    if (!isStr(q?.id) || ids.has(q.id)) { bad(`${w}: id must be unique`); continue; } ids.add(q.id);
    if (!moduleIds.includes(q.module)) bad(`${w}: module "${q.module}" is not a course module`); else perModule.set(q.module, (perModule.get(q.module) ?? 0) + 1);
    if (!EXAM_KINDS.has(q.kind)) bad(`${w}: bad kind`);
    if (!isStr(q.prompt, 15)) bad(`${w}: prompt too short`);
    if (!isArr(q.options, 2) || q.options.length > 6 || !q.options.every((o: unknown) => isStr(o))) { bad(`${w}: 2–6 text options required`); continue; }
    if (new Set((q.options as string[]).map((o) => o.trim().toLowerCase())).size !== q.options.length) bad(`${w}: duplicate options`);
    if (!isArr(q.correct, 1) || !(q.correct as unknown[]).every((x) => Number.isInteger(x) && (x as number) >= 0 && (x as number) < q.options.length) || new Set(q.correct).size !== q.correct.length) { bad(`${w}: correct indexes invalid`); continue; }
    if (q.kind === "multi" ? q.correct.length < 2 : q.correct.length !== 1) bad(`${w}: ${q.kind} has the wrong number of correct answers`);
    if (q.kind === "truefalse" && JSON.stringify(q.options) !== '["True","False"]') bad(`${w}: truefalse options must be ["True","False"]`);
    if (!isStr(q.explain, 60)) bad(`${w}: explanation must actually explain (60+ characters)`);
  }
  for (const m of moduleIds) if ((perModule.get(m) ?? 0) < 4) bad(`module ${m} needs at least 4 exam questions (has ${perModule.get(m) ?? 0})`);
  // A bank where one position is always right is gameable.
  const positions = new Map<number, number>();
  for (const q of e.questions as Json[]) if (q.kind !== "truefalse" && q.correct?.length === 1) positions.set(q.correct[0], (positions.get(q.correct[0]) ?? 0) + 1);
  const single = [...positions.values()].reduce((a, b) => a + b, 0);
  for (const [pos, n] of positions) if (single >= 20 && n / single > 0.5) bad(`answer position ${pos + 1} is correct in ${Math.round((100 * n) / single)}% of single-answer questions; rebalance`);

  // Course 1 has a deliberately fixed assessment blueprint. Keep this rule
  // scoped to its slug so later Premium courses can adopt different designs.
  if (expectedSlug === "advanced-cybersecurity-ethical-hacking") {
    const expectedModules = ["m01", "m02", "m03", "m04"];
    if (moduleIds.length !== expectedModules.length || expectedModules.some((id) => !moduleIds.includes(id))) {
      bad("Course 1 assessment requires exactly the four modules m01–m04");
    }
    if (e.questions.length !== 60) bad(`Course 1 assessment requires exactly 60 questions (has ${e.questions.length})`);
    if (e.questionsPerAttempt !== 30) bad("Course 1 questionsPerAttempt must be exactly 30");
    if (e.passMark !== 70) bad("Course 1 passMark must be exactly 70");

    const exactModuleCounts = new Map(expectedModules.map((id) => [id, 0]));
    let singleOrScenarioCount = 0;
    let multiCount = 0;
    let otherKindCount = 0;
    for (const q of e.questions as Json[]) {
      if (q && typeof q === "object" && !Array.isArray(q)) {
        if (exactModuleCounts.has(q.module)) exactModuleCounts.set(q.module, exactModuleCounts.get(q.module)! + 1);
        if (q.kind === "single" || q.kind === "scenario") singleOrScenarioCount++;
        else if (q.kind === "multi") multiCount++;
        else otherKindCount++;
      } else {
        otherKindCount++;
      }
    }
    for (const [moduleId, count] of exactModuleCounts) {
      if (count !== 15) bad(`Course 1 module ${moduleId} must have exactly 15 questions (has ${count})`);
    }
    if (singleOrScenarioCount !== 56 || multiCount !== 4 || otherKindCount !== 0) {
      bad(`Course 1 requires 56 single/scenario and 4 multi-select questions (has ${singleOrScenarioCount} single/scenario, ${multiCount} multi-select, ${otherKindCount} other)`);
    }

    // The approved Rev 2.2 blueprint uses four-option single/scenario questions
    // with an even answer-key distribution. This prevents a visible answer-position
    // pattern from undermining the assessment even when the overall bank is valid.
    const answerPositionCounts = [0, 0, 0, 0];
    for (const [index, q] of (e.questions as Json[]).entries()) {
      if (!q || typeof q !== "object" || Array.isArray(q) || (q.kind !== "single" && q.kind !== "scenario")) continue;
      if (!Array.isArray(q.options) || q.options.length !== 4) {
        bad(`Course 1 question ${index + 1}: single/scenario questions must have exactly four options`);
        continue;
      }
      if (Array.isArray(q.correct) && q.correct.length === 1 && Number.isInteger(q.correct[0]) && q.correct[0] >= 0 && q.correct[0] < 4) {
        const position = q.correct[0] as number;
        answerPositionCounts[position] = (answerPositionCounts[position] ?? 0) + 1;
      }
    }
    for (const [position, count] of answerPositionCounts.entries()) {
      if (count !== 14) bad(`Course 1 answer position ${position + 1} must be correct exactly 14 times across the 56 single/scenario questions (has ${count})`);
    }
  }
  return errs;
}

export function courseModuleIds(c: Json): string[] {
  if (!c || typeof c !== "object" || !Array.isArray(c.modules)) return [];
  return c.modules.flatMap((m: unknown) => m && typeof m === "object" && !Array.isArray(m) && isStr((m as Json).id) ? [(m as Json).id] : []);
}
export function courseLessonIds(c: Json): string[] {
  if (!c || typeof c !== "object" || !Array.isArray(c.modules)) return [];
  return c.modules.flatMap((m: unknown) => {
    if (!m || typeof m !== "object" || Array.isArray(m) || !Array.isArray((m as Json).lessons)) return [];
    return (m as Json).lessons.flatMap((l: unknown) => l && typeof l === "object" && !Array.isArray(l) && isStr((l as Json).id) ? [(l as Json).id] : []);
  });
}

// ---------------------------------------------------------------------------
// Workbook content (source for the generated PDF). Same blocks as lessons, plus "diagram", minus "check".
// ---------------------------------------------------------------------------
const WORKBOOK_BLOCKS = new Set(["p", "h", "list", "callout", "steps", "table", "code", "exercise", "diagram"]);
export const MIN_WORKBOOK_CHAPTER_WORDS = 500;

export function validateWorkbookContent(input: unknown, moduleIds: string[], expectedSlug?: string): string[] {
  const errs: string[] = [];
  const bad = (m: string) => errs.push(m);
  if (!input || typeof input !== "object") return ["workbook must be a JSON object"];
  const w = input as Json;
  if (expectedSlug && w.slug !== expectedSlug) bad(`slug must be "${expectedSlug}"`);
  for (const k of ["title", "subtitle", "edition"]) if (!isStr(w[k])) bad(`${k} is required`);
  if (!isArr(w.intro, 2) || !(w.intro as unknown[]).every((x) => isStr(x, 40))) bad("intro needs 2+ paragraphs");
  if (!isArr(w.howToUse, 3) || !(w.howToUse as unknown[]).every((x) => isStr(x, 10))) bad("howToUse needs 3+ entries");
  if (!isArr(w.chapters, 3)) { bad("at least 3 chapters are required"); }
  else {
    const covered = new Set<string>();
    for (const [i, ch] of (w.chapters as Json[]).entries()) {
      const cw = `chapter ${i + 1}`;
      if (!isStr(ch?.title)) bad(`${cw}: title required`);
      if (!moduleIds.includes(ch?.moduleId)) bad(`${cw}: moduleId must be a course module`); else covered.add(ch.moduleId);
      if (!isArr(ch?.objectives, 3)) bad(`${cw}: at least 3 objectives`);
      if (!isArr(ch?.blocks, 6)) { bad(`${cw}: needs at least 6 blocks`); continue; }
      let exercises = 0;
      for (const [bi, b] of (ch.blocks as Json[]).entries()) {
        const bw = `${cw} block ${bi + 1}`;
        if (!b || !WORKBOOK_BLOCKS.has(b.type)) { bad(`${bw}: unknown block type`); continue; }
        if ((b.type === "p" || b.type === "h") && !isStr(b.text)) bad(`${bw}: text required`);
        if (b.type === "code" && (!isStr(b.label) || !isStr(b.text))) bad(`${bw}: code needs label and text`);
        if (b.type === "list" && (typeof b.ordered !== "boolean" || !isArr(b.items, 2))) bad(`${bw}: list needs ordered:boolean and 2+ items`);
        if (b.type === "callout" && (!CALLOUT_TONES.has(b.tone) || !isStr(b.title) || !isStr(b.text))) bad(`${bw}: callout needs tone, title, text`);
        if (b.type === "steps" && (!isStr(b.title) || !isArr(b.items, 3) || !(b.items as Json[]).every((i) => isStr(i?.title) && isStr(i?.text)))) bad(`${bw}: steps need a title and 3+ items`);
        if (b.type === "table" && (!isArr(b.headers, 2) || b.headers.length > 6 || !isArr(b.rows, 2) || !b.rows.every((r: unknown) => Array.isArray(r) && r.length === b.headers.length))) bad(`${bw}: table needs 2–6 headers and 2+ rows of matching width`);
        if (b.type === "exercise") { exercises++; if (!isStr(b.title) || !isStr(b.intro) || !isArr(b.tasks, 2) || !isStr(b.reflection)) bad(`${bw}: exercise needs title, intro, 2+ tasks, reflection`); }
        if (b.type === "diagram" && (!isStr(b.caption) || !isArr(b.steps, 3) || b.steps.length > 7 || !(b.steps as unknown[]).every((s) => isStr(s) && (s as string).length <= 40))) bad(`${bw}: diagram needs a caption and 3–7 short labels (40 characters max)`);
      }
      if (exercises < 2) bad(`${cw}: needs at least 2 worksheet exercises`);
      const words = wordCount((ch.blocks as Json[]).flatMap(blockText));
      if (words < MIN_WORKBOOK_CHAPTER_WORDS) bad(`${cw}: ${words} words; at least ${MIN_WORKBOOK_CHAPTER_WORDS} needed`);
    }
    for (const m of moduleIds) if (!covered.has(m)) bad(`no chapter covers module ${m}`);
  }
  if (!isArr(w.glossary, 25) || !(w.glossary as Json[]).every((g) => isStr(g?.term) && isStr(g?.definition, 20))) bad("glossary needs 25+ entries with term and definition");
  if (!isArr(w.furtherReading, 8)) bad("furtherReading needs 8+ entries");
  else {
    const referenceIds = new Set<string>();
    for (const [i, r] of (w.furtherReading as Json[]).entries()) {
      const id = typeof r?.id === "string" ? r.id.trim() : "";
      if (!id) bad(`furtherReading ${i + 1}: a non-empty id is required`);
      else if (referenceIds.has(id)) bad(`furtherReading ${i + 1}: duplicate reference id "${id}"`);
      else referenceIds.add(id);

      if (!isStr(r?.title) || !isStr(r?.provider) || !isStr(r?.note) || !/^https:\/\/[^\s]+$/.test(r?.url ?? "")) {
        bad(`furtherReading ${i + 1}: title, provider, note and an https url are required`);
      }
    }
  }
  return errs;
}
