// Validates every Boztik Learning course against the authoring contract in learning/courses/README.md.
//   npm run test:learning-content                      # all courses
//   COURSE=practical-ai-productivity npm run test:learning-content   # one course (while others are in progress)
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExamQuestion } from "../src/learning/types.ts";
import { LEARNING_CATEGORIES } from "../src/learning/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const COURSES_DIR = join(here, "../../../learning/courses");
const EXAMS_DIR = join(here, "../src/learning/exams");

const REGIONAL_REFERENCE = /\b(?:South Africa(?:n)?|SARS|POPIA|Information Regulator|ZAR|Western Cape|Gauteng|KwaZulu[- ]Natal|Eastern Cape|Free State|Northern Cape|North West Province|Mpumalanga|Limpopo|Johannesburg|Cape Town|Durban|Pretoria|Bloemfontein|Polokwane|Gqeberha|Port Elizabeth|East London|Pietermaritzburg|Stellenbosch|Umhlanga|Soweto|load[- ]shedding|Thandi|Ayanda|Naledi|Thabo|Pieter|Ruan|Karabo|Amahle|Sipho|Bongani|Lerato|Nomsa|Zanele|Nkosazana|Mandla|Sibusiso|Mpho|Kgosi|Themba|Lindiwe|Zinhle|Nandi|Boitumelo|Tshepo|isiZulu|Sesotho|Afrikaans|Xhosa|spaza|township tourism|African contexts)\b|\bR\s?\d{2,}(?:[,.]\d{2})?\b|\.(?:co|gov|org|ac|net)\.za\b/i;

const BANNED = [
  "in today's fast-paced", "in today’s fast-paced", "in the digital age", "delve", "dive in", "dive into", "unlock the power",
  "game-changer", "game changer", "it is important to note", "it's important to note", "it’s important to note", "in conclusion",
  "navigate the landscape", "seamless", "leverage", "revolutionise", "revolutionize", "ever-evolving", "ever evolving",
  "cutting-edge", "in the realm of", "tapestry", "embark on",
];
const EMOJI = /\p{Extended_Pictographic}/u;
const BLOCKS = new Set(["p", "h", "list", "callout", "steps", "table", "code", "exercise", "check"]);
const slugFilter = process.env.COURSE?.trim();
// Per-course shape. Drawn exams may use a compact bank or a larger retake bank, provided each module has enough candidates for a balanced sample.
interface ShapeRule { moduleCount?: number; questionsPerAttempt?: number; minBankQuestions?: number }
const RULES = JSON.parse(readFileSync(join(COURSES_DIR, "rules.json"), "utf8")) as Record<string, ShapeRule>;

let failures = 0;
let passed = 0;
function test(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve().then(fn).then(
    () => { passed++; console.log(`  ok  ${name}`); },
    (e) => { failures++; console.log(`  FAIL ${name}\n       ${String(e.message).split("\n").join("\n       ")}`); },
  );
}

const words = (s: string) => (s.match(/[\p{L}\p{N}'’-]+/gu) ?? []).length;
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
const jaccard = (a: string, b: string) => {
  const A = new Set(norm(a).split(" ")), B = new Set(norm(b).split(" "));
  const inter = [...A].filter((x) => B.has(x)).length;
  return inter / (A.size + B.size - inter || 1);
};

function lessonText(blocks: any[]): string {
  const out: string[] = [];
  for (const b of blocks) {
    switch (b.type) {
      case "p": case "h": case "code": out.push(b.text ?? ""); break;
      case "list": out.push(...(b.items ?? [])); break;
      case "callout": out.push(b.title ?? "", b.text ?? ""); break;
      case "steps": out.push(b.title ?? "", ...(b.items ?? []).flatMap((i: any) => [i.title, i.text])); break;
      case "table": out.push(b.caption ?? "", ...(b.headers ?? []), ...(b.rows ?? []).flat()); break;
      case "exercise": out.push(b.title ?? "", b.intro ?? "", ...(b.tasks ?? []), b.reflection ?? ""); break;
      case "check": out.push(b.prompt ?? "", ...(b.options ?? []), b.explain ?? ""); break;
    }
  }
  return out.join(" \n ");
}
/** Teaching prose only (what a learner reads), excluding the quiz-style check block. */
function proseWords(blocks: any[]): number {
  return words(lessonText(blocks.filter((b) => b.type !== "check")));
}

const slugs = readdirSync(COURSES_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(COURSES_DIR, d.name, "course.json")))
  .map((d) => d.name)
  .filter((s) => !slugFilter || s === slugFilter);

console.log(`Validating ${slugs.length} course(s): ${slugs.join(", ") || "(none)"}`);
if (slugs.length === 0) { console.log("FAIL no courses found"); process.exit(1); }

for (const slug of slugs) {
  console.log(`\n${slug}`);
  const course = JSON.parse(readFileSync(join(COURSES_DIR, slug, "course.json"), "utf8"));
  const knowledgePrompts: string[] = [];

  await test("top-level fields are present and well-formed", () => {
    assert.equal(course.slug, slug, "slug must match the folder name");
    assert.doesNotMatch(JSON.stringify(course), /\bbcurrency units\b/i, "course contains corrupted brand terminology");
    assert.doesNotMatch(JSON.stringify(course), REGIONAL_REFERENCE, "course contains South African names or references");
    for (const f of ["title", "subtitle", "level", "summary", "description", "estimatedHours", "prerequisites"]) {
      assert.equal(typeof course[f], "string", `${f} must be a string`);
      assert.ok(course[f].trim().length > 3, `${f} is empty`);
    }
    assert.ok((LEARNING_CATEGORIES as readonly string[]).includes(course.category), `unknown category ${course.category}`);
    assert.ok(course.summary.length <= 160, `summary is ${course.summary.length} chars (max 160)`);
    assert.ok(Array.isArray(course.outcomes) && course.outcomes.length >= 6 && course.outcomes.length <= 8, "outcomes must list 6–8 items");
    assert.ok(Array.isArray(course.audience) && course.audience.length >= 3 && course.audience.length <= 4, "audience must list 3–4 items");
    assert.ok(Array.isArray(course.furtherLearning) && course.furtherLearning.length >= 2 && course.furtherLearning.length <= 4, "furtherLearning must list 2–4 items");
    assert.ok(Array.isArray(course.references) && course.references.length >= 4 && course.references.length <= 5, "references must list 4–5 curated sources");
    const referenceUrls = new Set<string>();
    for (const ref of course.references) {
      assert.ok(ref.title?.trim() && ref.provider?.trim() && typeof ref.description === "string" && ref.description.trim().length >= 40, "each reference needs a title, provider and a useful description of at least 40 characters");
      assert.equal(new URL(ref.url).protocol, "https:", "references must use HTTPS");
      assert.ok(!referenceUrls.has(ref.url), `duplicate reference URL: ${ref.url}`);
      referenceUrls.add(ref.url);
    }
    assert.ok(!course.furtherLearning.some((item: string) => /continue with related boztik courses|develop the final project with feedback/i.test(item)), "furtherLearning must give course-specific next steps, not generic filler");
  });

  await test("total study estimate covers the calculated guided lesson time", () => {
    const estimate = course.estimatedHours.match(/^(\d+(?:\.\d+)?)\s*(?:–|-|to)\s*(\d+(?:\.\d+)?)\s*hours?$/i);
    assert.ok(estimate, "estimatedHours must use a clear range such as 5–6 hours");
    const minimumHours = Number(estimate[1]);
    const maximumHours = Number(estimate[2]);
    assert.ok(maximumHours >= minimumHours, "estimatedHours maximum must not be below its minimum");
    const guidedLessonMinutes = course.modules.flatMap((module: any) => module.lessons).reduce((total: number, lesson: any) => total + lesson.minutes, 0);
    assert.ok(guidedLessonMinutes > 0, "course must have a positive guided lesson duration");
    assert.ok(minimumHours * 60 >= guidedLessonMinutes, `minimum total study estimate (${minimumHours} hours) must cover ${guidedLessonMinutes} minutes of guided lessons`);
  });

  await test("final project has a usable submission brief, deliverables and review criteria", () => {
    const project = course.finalProject;
    assert.ok(project && typeof project.title === "string" && project.title.trim().length > 5, "finalProject needs a clear title");
    assert.ok(typeof (project.brief ?? project.summary) === "string" && (project.brief ?? project.summary).trim().length >= 40, "finalProject needs a meaningful brief or summary");
    assert.ok(Array.isArray(project.deliverables) && project.deliverables.length >= 3, "finalProject needs at least three deliverables");
    for (const [i, item] of project.deliverables.entries()) {
      const description = typeof item === "string" ? item : `${item.title ?? ""} ${item.description ?? ""}`;
      assert.ok(description.trim().length >= 20, `deliverable ${i + 1} needs a clear description`);
    }
    assert.ok(Array.isArray(project.criteria) && project.criteria.length >= 3, "finalProject needs at least three review criteria");
    for (const [i, criterion] of project.criteria.entries()) {
      assert.ok(typeof criterion === "string" && criterion.trim().length >= 20, `review criterion ${i + 1} must be a meaningful sentence`);
    }
    assert.equal(new Set(project.criteria.map(norm)).size, project.criteria.length, "final project review criteria must be distinct");
    assert.ok(Array.isArray(project.criterionEvidence) && project.criterionEvidence.length === project.criteria.length, "each review criterion needs one evidence prompt");
    for (const [i, evidence] of project.criterionEvidence.entries()) {
      assert.ok(typeof evidence === "string" && evidence.trim().length >= 40, `criterion evidence ${i + 1} must explain what a learner should inspect`);
    }
    if (slug === "small-business-entrepreneurship") {
      assert.match(project.criterionEvidence[1], /pricing worksheet.*variable-cost.*contribution.*break-even/i, "pricing criterion evidence must directly inspect the pricing and break-even deliverable");
      assert.match(project.criterionEvidence[2], /cash-flow forecast.*receipts and payments.*low-sales scenario.*operational/i, "cash-flow criterion evidence must inspect timing and operating constraints");
    }
    if (slug === "project-management-coordination") {
      assert.match(project.criterionEvidence[1], /work breakdown structure.*three-point.*dependency.*critical-path calculation.*float.*buffer/i, "schedule evidence must inspect estimates, dependency logic and the calculated critical path");
      assert.match(project.criterionEvidence[4], /planned value \(PV\).*earned value \(EV\).*actual cost \(AC\).*cost variance \(CV\).*schedule variance \(SV\).*CPI.*SPI.*EAC/i, "progress evidence must inspect earned-value calculations and source reconciliation");
      assert.match(project.criterionEvidence[5], /baseline and actual dates, costs and scope.*schedule and budget variances.*approved changes/i, "closure evidence must compare actual outcomes with the approved baselines");
    }
    if (slug === "graphic-design-fundamentals") {
      assert.match(project.brief, /printed menu.*poster.*digital promotional material/i, "the project brief must name the print and digital applications required");
      assert.ok(course.modules.slice(0, 8).every((module: any) => !/\bapply\b.*\bto a practical, evidence-led task\b/i.test(module.summary)), "the first eight module summaries must not retain the old generic objective template");
      assert.ok(project.deliverables.some((item: string) => /menu design.*print.*phone-readable digital/i.test(item)), "the deliverables must include a print menu and phone-readable version");
      assert.ok(project.deliverables.some((item: string) => /research board.*source links or credits.*licence or permission/i.test(item)), "the research deliverable must require traceable sources and rights status");
      assert.match(course.description, /8–10 hours in total.*5 hours 44 minutes.*practice and the final project/i, "the course description must explain how lesson time fits within the total study estimate");
      assert.match(project.criterionEvidence[0], /final visual system.*message.*audience needs.*hierarchy/i, "communication evidence must inspect the final design against its message and audience");
      assert.match(project.criterionEvidence[1], /typography, colour, hierarchy and layout specifications.*legibility checks/i, "readability evidence must inspect the actual visual specifications and legibility");
      assert.match(project.criterionEvidence[2], /logo and supporting assets.*menu, poster and social formats.*recognition/i, "identity evidence must inspect the logo and all required applications");
      assert.match(project.criterionEvidence[3], /final menu, poster and two adapted social layouts.*dimensions.*colour mode.*resolution/i, "production evidence must inspect every required final asset and its technical export details");
      assert.match(project.criterionEvidence[4], /design rationale.*brief.*testing.*research-board source and licence notes.*permissions/i, "presentation evidence must connect design decisions to the brief, research sources and permissions");
    }
    if (slug === "advanced-workplace-productivity") {
      assert.match(project.criterionEvidence[0], /schedule.*prioritisation framework.*task board.*document workflow.*report/i, "usability criterion evidence must cover every project deliverable");
      assert.match(project.criterionEvidence[1], /actionable tasks.*owners.*dates.*priorities.*definitions of done/i, "task-management criterion evidence must inspect the task board");
      assert.match(project.criterionEvidence[2], /complete week.*focus blocks.*admin time.*buffers/i, "schedule criterion evidence must inspect the weekly schedule");
    }
  });

  await test("final-project evidence prompts are distinct and criterion-specific", () => {
    const evidence = course.finalProject.criterionEvidence;
    assert.equal(new Set(evidence.map(norm)).size, evidence.length, "each review criterion needs a distinct evidence prompt");
    for (const [i, prompt] of evidence.entries()) {
      assert.ok(words(prompt) >= 8, `criterion evidence ${i + 1} must state an inspectable learner action`);
      assert.ok(!/\b(?:demonstrate your understanding|show what you learned|explain the topic)\b/i.test(prompt), `criterion evidence ${i + 1} must not use generic evidence language`);
    }
  });

  await test("Career Launch final-project evidence maps each criterion to inspectable application evidence", () => {
    if (slug !== "career-launch-professional-readiness") return;
    const evidence = course.finalProject.criterionEvidence;
    assert.match(evidence[0], /target role description.*essential.*preferred.*truthful evidence/i, "role-analysis evidence must map requirements to honest proof or gaps");
    assert.match(evidence[1], /tailored CV and application.*achievement statements.*supported/i, "application evidence must inspect tailored, supportable claims");
    assert.match(evidence[2], /three STAR examples.*context.*personal actions.*outcomes.*interview questions.*follow-up/i, "interview evidence must inspect structured examples and professional follow-up");
    assert.match(evidence[3], /work sample.*contribution.*confidential information.*professional boundaries/i, "portfolio evidence must establish contribution and confidentiality");
    assert.match(evidence[4], /dated 30-, 60- and 90-day goals.*learning activities.*review measure/i, "development-plan evidence must inspect dated goals and review measures");
  });

  await test("Cybersecurity final-project evidence inspects defensive scope, controls and recovery", () => {
    if (slug !== "cybersecurity-digital-safety") return;
    const evidence = course.finalProject.criterionEvidence;
    assert.match(evidence[0], /own or are authorised.*scope.*passwords.*recovery secrets/i, "scope evidence must enforce authorisation and exclude secrets");
    assert.match(evidence[1], /likelihood.*impact.*supporting observation.*priority/i, "risk evidence must show the basis for prioritisation");
    assert.match(evidence[2], /unique passwords.*password manager.*MFA.*recovery codes.*safe sharing.*privacy/i, "control evidence must inspect the core account and privacy safeguards");
    assert.match(evidence[3], /backup scope.*frequency.*storage separation.*restoration check/i, "recovery evidence must inspect backup design and restoration");
    assert.match(evidence[4], /safe first actions.*named incident.*trusted contact.*suspicious message/i, "incident evidence must inspect safe response steps and trusted contact routes");
    assert.match(evidence[5], /dated actions.*owners.*completion evidence.*review date/i, "improvement evidence must be dated, owned and verifiable");
  });

  await test("Data Analysis final-project evidence traces cleaning, calculations and recommendations", () => {
    if (slug !== "data-analysis-spreadsheets") return;
    const evidence = course.finalProject.criterionEvidence;
    assert.match(evidence[0], /unchanged source copy.*cleaning log.*correction.*exclusion.*reason/i, "data-cleaning evidence must preserve the source and document decisions");
    assert.match(evidence[1], /labelled fields.*consistent data types.*formulas.*inspected and refreshed/i, "workbook evidence must be reusable and inspectable");
    assert.match(evidence[2], /formulas used.*independent recalculations.*reconciliation checks.*two findings/i, "calculation evidence must include independent verification");
    assert.match(evidence[3], /three clearly stated business questions.*summary tables or PivotTables.*traceable source fields/i, "analysis evidence must connect questions to source-backed summaries");
    assert.match(evidence[4], /each KPI.*reporting period.*chart.*visual suits.*data limitations/i, "dashboard evidence must define measures and disclose limitations");
    assert.match(evidence[5], /observed figures.*interpretation.*recommended action.*workbook cells.*QA exceptions/i, "report evidence must trace recommendations and disclose unresolved QA issues");
  });

  await test("Digital Marketing final-project evidence inspects campaign assumptions, claims and measurement", () => {
    if (slug !== "digital-marketing-social-media") return;
    const evidence = course.finalProject.criterionEvidence;
    assert.match(evidence[0], /business goal.*measurable objectives.*baselines.*targets.*deadlines.*budget.*capacity/i, "objective evidence must include measurable and resourced targets");
    assert.match(evidence[1], /audience evidence.*observed facts.*assumptions.*customer journey/i, "audience evidence must distinguish research from assumptions");
    assert.match(evidence[2], /sample posts.*claim checks.*permissions.*alt text.*clear next action/i, "content evidence must inspect accuracy, permissions and accessibility");
    assert.match(evidence[3], /search intent.*page or content mapped.*local listing.*without promising rankings/i, "SEO evidence must connect intent to content and avoid ranking guarantees");
    assert.match(evidence[4], /calculations and source data.*margin check.*fictional data.*caveats/i, "performance evidence must inspect calculations, source data and caveats");
    assert.match(evidence[5], /prioritised experiment.*hypothesis.*measure.*owner.*review date/i, "optimisation evidence must define a test and accountable review");
  });

  await test("Digital Marketing course copy explains study time and distinguishes owned from platform-hosted channels", () => {
    if (slug !== "digital-marketing-social-media") return;
    assert.match(course.description, /21 guided lessons take about 4 hours.*remaining time for practical exercises.*final project/i, "study estimate must explain guided lesson time and independent work");
    const ownedChannels = course.modules.find((m: any) => m.id === "m01").lessons.find((l: any) => l.id === "m01-l01").blocks.find((b: any) => b.type === "p" && /Owned channels/.test(b.text));
    assert.match(ownedChannels.text, /permission-based email list.*platform-hosted channels/i, "owned assets must be distinguished from platform-hosted profiles and catalogues");
    const copy = JSON.stringify(course);
    assert.doesNotMatch(copy, /\b(?:your|the)\s+a messaging app\b|\ba messaging app Business\b|\bthe a messaging app\b/i, "messaging-app wording must not contain malformed replacement phrases");
    assert.doesNotMatch(copy, /\bR\d+(?:[,.]\d{2})?\b|\bR____/i, "fictional currency examples and templates must not retain rand symbols");
  });

  await test("Practical AI final-project evidence inspects workflow value, verification and human control", () => {
    if (slug !== "practical-ai-productivity") return;
    const evidence = course.finalProject.criterionEvidence;
    assert.match(evidence[0], /task map.*reason AI is or is not suitable.*before-and-after workflow/i, "workflow evidence must justify whether AI adds value");
    assert.match(evidence[1], /reusable prompt template.*test run.*context.*constraints.*output format/i, "prompt evidence must include a reusable template and test");
    assert.match(evidence[2], /source links or source notes.*checked claims.*correction log.*unsupported or inaccurate/i, "verification evidence must trace sources and corrections");
    assert.match(evidence[3], /safe-use note.*prohibited information.*approved-tool boundaries.*copyright or likeness.*disclosure/i, "safety evidence must inspect privacy, rights and disclosure decisions");
    assert.match(evidence[4], /original input.*AI draft.*human corrections.*final approved version/i, "human-review evidence must show the changes before approval");
    assert.match(evidence[5], /baseline and final time.*correction effort.*error types.*output quality.*limitations/i, "evaluation evidence must measure quality and risk as well as speed");
  });

  const shape = RULES[slug] ?? {};
  const expectedModules = shape.moduleCount ?? 10;
  const drawn = shape.questionsPerAttempt != null; // new-style course: bank larger than one attempt
  await test(`exactly ${expectedModules} modules m01–m${String(expectedModules).padStart(2, "0")}, 2–3 lessons each, with objectives`, () => {
    assert.equal(course.modules.length, expectedModules, `must have ${expectedModules} modules`);
    course.modules.forEach((m: any, i: number) => {
      const id = `m${String(i + 1).padStart(2, "0")}`;
      assert.equal(m.id, id, `module ${i + 1} must have id ${id}`);
      assert.ok(m.title && m.summary, `${id} needs title and summary`);
      assert.ok(Array.isArray(m.objectives) && m.objectives.length >= 3 && m.objectives.length <= 4, `${id} needs 3–4 objectives`);
      assert.ok(m.lessons.length >= 2 && m.lessons.length <= 3, `${id} must have 2–3 lessons (has ${m.lessons.length})`);
      m.lessons.forEach((l: any, j: number) => {
        assert.equal(l.id, `${id}-l${String(j + 1).padStart(2, "0")}`, `lesson id in ${id} position ${j + 1}`);
        assert.ok(l.title && Number.isInteger(l.minutes) && l.minutes >= 3 && l.minutes <= 25, `${l.id} needs a title and 3–25 minutes`);
      });
    });
  });

  await test("every block uses a known type and has its required fields", () => {
    for (const m of course.modules) for (const l of m.lessons) {
      assert.ok(Array.isArray(l.blocks) && l.blocks.length >= 5, `${l.id} has too few blocks`);
      for (const [i, b] of l.blocks.entries()) {
        const where = `${l.id} block ${i + 1} (${b.type})`;
        assert.ok(BLOCKS.has(b.type), `${where}: unknown block type`);
        const str = (v: unknown, n: string) => assert.ok(typeof v === "string" && v.trim().length > 0, `${where}: ${n} must be a non-empty string`);
        const arr = (v: unknown, n: string, min = 1) => assert.ok(Array.isArray(v) && v.length >= min, `${where}: ${n} must be an array of ≥${min}`);
        if (b.type === "p" || b.type === "h") str(b.text, "text");
        if (b.type === "code") { str(b.label, "label"); str(b.text, "text"); }
        if (b.type === "list") { assert.equal(typeof b.ordered, "boolean", `${where}: ordered must be boolean`); arr(b.items, "items", 2); b.items.forEach((x: unknown) => str(x, "item")); }
        if (b.type === "callout") { assert.ok(["tip", "warning", "key", "example"].includes(b.tone), `${where}: bad tone`); str(b.title, "title"); str(b.text, "text"); }
        if (b.type === "steps") { str(b.title, "title"); arr(b.items, "items", 3); assert.ok(b.items.length <= 6, `${where}: max 6 steps`); b.items.forEach((x: any) => { str(x.title, "step title"); str(x.text, "step text"); }); }
        if (b.type === "table") { arr(b.headers, "headers", 2); assert.ok(b.headers.length <= 6, `${where}: max 6 columns`); arr(b.rows, "rows", 2); b.rows.forEach((r: unknown[]) => assert.equal(r.length, b.headers.length, `${where}: every row needs ${b.headers.length} cells`)); }
        if (b.type === "exercise") { str(b.title, "title"); str(b.intro, "intro"); arr(b.tasks, "tasks", 2); str(b.reflection, "reflection"); }
        if (b.type === "check") {
          str(b.id, "id"); str(b.prompt, "prompt"); str(b.explain, "explain");
          assert.ok(["single", "multi", "truefalse"].includes(b.kind), `${where}: bad kind`);
          arr(b.options, "options", 2); arr(b.correct, "correct", 1);
          assert.ok(b.correct.every((c: number) => Number.isInteger(c) && c >= 0 && c < b.options.length), `${where}: correct index out of range`);
          assert.equal(new Set(b.correct).size, b.correct.length, `${where}: duplicate correct index`);
          if (b.kind === "single") assert.equal(b.correct.length, 1, `${where}: single needs exactly one correct`);
          if (b.kind === "multi") assert.ok(b.correct.length >= 2 && b.options.length >= 4, `${where}: multi needs ≥2 correct of ≥4 options`);
          if (b.kind === "truefalse") assert.deepEqual(b.options, ["True", "False"], `${where}: truefalse options must be ["True","False"]`);
          knowledgePrompts.push(b.prompt);
        }
      }
    }
  });

  await test("each lesson ends with a knowledge check; check ids are unique and well-named", () => {
    const seen = new Set<string>();
    for (const m of course.modules) for (const l of m.lessons) {
      const checks = l.blocks.filter((b: any) => b.type === "check");
      assert.ok(checks.length >= 1 && checks.length <= 2, `${l.id} needs 1–2 checks (has ${checks.length})`);
      assert.equal(l.blocks[l.blocks.length - 1].type, "check", `${l.id} must end with a check`);
      checks.forEach((c: any, k: number) => {
        assert.equal(c.id, `${l.id}-c${k + 1}`, `${l.id}: check id must be ${l.id}-c${k + 1}`);
        assert.ok(!seen.has(c.id), `duplicate check id ${c.id}`); seen.add(c.id);
      });
    }
  });

  await test("formative checks have distinct prompts, unique options and useful explanatory feedback", () => {
    const prompts = new Set<string>();
    for (const module of course.modules) for (const lesson of module.lessons) {
      for (const check of lesson.blocks.filter((block: any) => block.type === "check")) {
        const prompt = norm(check.prompt);
        assert.ok(!prompts.has(prompt), `duplicate formative prompt: ${check.id}`);
        prompts.add(prompt);
        assert.equal(new Set(check.options.map((option: string) => option.toLowerCase().replace(/\s+/g, " ").trim())).size, check.options.length, `${check.id} options must be distinct`);
        assert.ok(words(check.explain) >= 20, `${check.id} needs at least 20 words of explanatory feedback`);
      }
    }
  });

  await test("every module has at least one practical exercise", () => {
    for (const m of course.modules) {
      const n = m.lessons.flatMap((l: any) => l.blocks).filter((b: any) => b.type === "exercise").length;
      assert.ok(n >= 1, `${m.id} has no exercise block`);
    }
  });

  await test("lessons are a sensible length (280–750 words of teaching prose)", () => {
    const bad: string[] = [];
    let total = 0;
    for (const m of course.modules) for (const l of m.lessons) {
      const n = proseWords(l.blocks); total += n;
      if (n < 280 || n > 750) bad.push(`${l.id}: ${n} words`);
    }
    assert.equal(bad.length, 0, `out of range → ${bad.join("; ")}`);
    console.log(`       (${total} words of teaching prose in total)`);
  });

  await test("the reviewed entrepreneurship lessons teach distinct, subject-specific concepts", () => {
    if (slug !== "small-business-entrepreneurship") return;
    const ids = ["m01-l01","m01-l02","m02-l01","m02-l02","m03-l01","m03-l02","m04-l01","m04-l02","m05-l01","m05-l02","m06-l01","m06-l02","m07-l01","m07-l02","m08-l01","m08-l02","m09-l01","m09-l02","m10-l01","m10-l02"];
    const lessons = ids.map((id) => course.modules.flatMap((m: any) => m.lessons).find((l: any) => l.id === id));
    assert.ok(lessons.every(Boolean), "all reviewed entrepreneurship lesson ids must exist");
    const texts = lessons.map((l: any) => lessonText(l.blocks.filter((b: any) => b.type !== "check")));
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        assert.ok(jaccard(texts[i], texts[j]) < 0.72, `${ids[i]} and ${ids[j]} are too similar to teach distinct business concepts`);
      }
    }
    const required = [
      ["founder readiness", "weekly hours available", "starting capital", "maximum affordable experiment"],
      ["assumption register", "impact", "uncertainty", "success threshold", "paid trial"],
      ["customer problem", "workarounds", "direct competitors", "doing nothing", "opportunity statement"],
      ["opportunity scoring", "willingness to pay", "evidence", "legal", "ethical"],
      ["customer discovery", "market validation", "recent behaviour", "independent participants", "contradictory"],
      ["demand test", "qualified leads", "paid pilot", "success threshold", "proceed", "revise", "stop"],
      ["value proposition", "customer outcome", "pain", "credible benefit", "differentiation"],
      ["deliverables", "exclusions", "revision limits", "pricing structure", "delivery economics"],
      ["business model", "customer segment", "value", "channels", "key activities", "resources", "partners", "revenue", "positioning", "assumptions"],
      ["direct competitors", "substitutes", "informal providers", "do-it-yourself", "doing nothing", "comparison criteria", "positioning statement", "defensible"],
      ["fixed costs", "variable costs", "unit economics", "contribution per unit", "selling price", "variable cost", "labour", "payment fees"],
      ["break-even", "fixed costs", "contribution per unit", "gross margin", "contribution margin", "markup", "sales volume", "capacity"],
      ["cash flow", "cash-flow forecast", "opening cash balance", "working capital", "dated receipts", "closing cash", "late payments", "cash shortfall"],
      ["bookkeeping", "reconcile", "bank statements", "supporting evidence", "tax obligations", "tax authority", "owner drawings", "financial records"],
      ["operating process", "customer journey", "service standards", "supplier scorecard", "total cost", "lead time", "quality checks", "rework"],
      ["risk register", "likelihood", "impact", "continuity plan", "recovery", "data minimisation", "access", "privacy", "data protection"],
      ["customer segment", "customer outcome", "pain", "credible benefit", "value proposition", "qualified leads", "acquisition cost", "conversion", "retention"],
      ["customer journey", "service standards", "complaint", "root cause", "remedy", "escalate", "retention"],
      ["90-day roadmap", "milestone", "owner", "success threshold", "paid pilot", "proceed", "revise", "stop", "founder pitch"],
      ["business case", "direct competitors", "substitutes", "informal providers", "do-it-yourself", "doing nothing", "positioning statement", "contribution per sale", "break-even", "downside scenario"],
    ];
    texts.forEach((body, i) => {
      const bodyNorm = norm(body);
      for (const term of required[i]) assert.ok(bodyNorm.includes(norm(term)), `${ids[i]} must teach its subject-specific concept: ${term}`);
    });
  });

  await test("the reviewed career-launch lessons teach distinct, subject-specific concepts", () => {
    if (slug !== "career-launch-professional-readiness") return;
    const ids = ["m01-l01","m01-l02","m02-l01","m02-l02","m03-l01","m03-l02","m04-l01","m04-l02","m05-l01","m05-l02","m06-l01","m06-l02","m07-l01","m07-l02","m08-l01","m08-l02","m09-l01","m09-l02","m10-l01","m10-l02"];
    const lessons = ids.map((id) => course.modules.flatMap((m: any) => m.lessons).find((l: any) => l.id === id));
    assert.ok(lessons.every(Boolean), "all reviewed career-launch lesson ids must exist");
    const texts = lessons.map((l: any) => lessonText(l.blocks.filter((b: any) => b.type !== "check")));
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        assert.ok(jaccard(texts[i], texts[j]) < 0.72, `${ids[i]} and ${ids[j]} are too similar to teach distinct career concepts`);
      }
    }
    const required = [
      ["skills inventory", "transferable skills", "work values", "evidence portfolio", "capability"],
      ["gap analysis", "essential requirements", "desirable criteria", "smart", "milestones"],
      ["job market", "job advertisements", "essential criteria", "desirable criteria", "requirements matrix"],
      ["employer", "fit scorecard", "verified facts", "working hours", "recruitment fees"],
      ["curriculum vitae", "reverse chronological", "achievement", "professional profile", "references"],
      ["tailoring", "evidence matrix", "essential criteria", "desirable criteria", "exaggerating"],
      ["cover letter", "star", "situation", "task", "result"],
      ["subject line", "cc", "bcc", "confidential", "secure channel"],
      ["portfolio", "case study", "work samples", "contribution", "confidentiality", "permission", "copyright", "attribution"],
      ["digital presence", "professional identity", "privacy", "multi-factor authentication", "recruitment scams", "official careers page"],
      ["interview", "job description", "evidence bank", "star", "situation", "task", "action", "result"],
      ["active listening", "clarification", "panel interview", "follow-up", "recruitment timeline", "feedback"],
      ["agenda", "meeting record", "action", "owner", "due date", "status update", "blocker"],
      ["responsibility map", "handover", "dependency", "constructive", "escalate", "accountable"],
      ["professional conduct", "integrity", "professional boundaries", "conflict of interest", "confidentiality", "privacy", "data protection", "disclose"],
      ["digital professionalism", "multi-factor authentication", "artificial intelligence", "human review", "verify", "copyright", "disclose"],
      ["problem statement", "symptom", "baseline", "root cause", "hypothesis", "evidence"],
      ["decision criteria", "pilot", "balancing measure", "baseline", "continuous improvement", "reversibility"],
      ["gap analysis", "target role", "capability", "evidence inventory", "learning goal", "networking"],
      ["first 90 days", "onboarding", "stakeholders", "decision authority", "performance measures", "review"],
    ];
    texts.forEach((body, i) => {
      const bodyNorm = norm(body);
      for (const term of required[i]) assert.ok(bodyNorm.includes(norm(term)), `${ids[i]} must teach its subject-specific concept: ${term}`);
    });
  });
  await test("digital-marketing lessons have two distinct applied formative checks with clear feedback", () => {
    if (slug !== "digital-marketing-social-media") return;
    const lessons = course.modules.flatMap((m: any) => m.lessons);
    assert.equal(lessons.length, 21, "digital marketing course must retain 21 lessons");
    const prompts: string[] = [];
    const positions = [0, 0, 0, 0];
    for (const lesson of lessons) {
      const checks = lesson.blocks.filter((b: any) => b.type === "check");
      assert.equal(checks.length, 2, `${lesson.id} must have exactly two formative checks`);
      assert.equal(checks[0].id, `${lesson.id}-c1`);
      assert.equal(checks[1].id, `${lesson.id}-c2`);
      assert.notEqual(norm(checks[0].prompt), norm(checks[1].prompt), `${lesson.id} checks must test distinct decisions`);
      for (const check of checks) prompts.push(norm(check.prompt));
      const second = checks[1];
      assert.equal(second.kind, "single", `${lesson.id}-c2 must be applied single-choice`);
      assert.equal(second.options.length, 4, `${lesson.id}-c2 must have four options`);
      assert.equal(second.correct.length, 1, `${lesson.id}-c2 must have one correct answer`);
      assert.ok(second.explain.trim().length > 0 && words(second.explain) >= 20, `${lesson.id}-c2 needs at least 20 words of explanatory feedback`);
      positions[second.correct[0]]++;
    }
    assert.equal(new Set(prompts).size, prompts.length, "digital marketing check prompts must be globally unique");
    assert.deepEqual(positions, [5, 5, 5, 6], "second-check correct answers must be evenly balanced across four positions");
  });

  await test("project-management lessons have two distinct applied formative checks with clear feedback", () => {
    if (slug !== "project-management-coordination") return;
    const lessons = course.modules.flatMap((m: any) => m.lessons);
    assert.equal(lessons.length, 24, "project management course must retain 24 lessons");
    const prompts: string[] = [];
    const positions = [0, 0, 0, 0];
    const ids = new Set<string>();
    for (const lesson of lessons) {
      const checks = lesson.blocks.filter((b: any) => b.type === "check");
      assert.equal(checks.length, 2, `${lesson.id} must have exactly two formative checks`);
      assert.equal(checks[0].id, `${lesson.id}-c1`);
      assert.equal(checks[1].id, `${lesson.id}-c2`);
      for (const check of checks) {
        assert.ok(!ids.has(check.id), `duplicate project management check id: ${check.id}`);
        ids.add(check.id);
        prompts.push(norm(check.prompt));
      }
      assert.notEqual(norm(checks[0].prompt), norm(checks[1].prompt), `${lesson.id} checks must test distinct decisions`);
      const second = checks[1];
      assert.equal(second.kind, "single", `${lesson.id}-c2 must be applied single-choice`);
      assert.equal(second.options.length, 4, `${lesson.id}-c2 must have four options`);
      assert.equal(new Set(second.options.map((x: string) => norm(x))).size, 4, `${lesson.id}-c2 options must be unique`);
      assert.equal(second.correct.length, 1, `${lesson.id}-c2 must have one correct answer`);
      assert.ok(Number.isInteger(second.correct[0]) && second.correct[0] >= 0 && second.correct[0] < 4, `${lesson.id}-c2 answer index must be valid`);
      assert.ok(words(second.explain) >= 20, `${lesson.id}-c2 needs at least 20 words of explanatory feedback`);
      positions[second.correct[0]]++;
    }
    assert.equal(new Set(prompts).size, prompts.length, "project management check prompts must be globally unique");
    assert.deepEqual(positions, [6, 6, 6, 6], "second-check correct answers must be evenly balanced across four positions");
  });

  await test("the reviewed digital-marketing lessons teach distinct, measurable campaign concepts", () => {
    if (slug !== "digital-marketing-social-media") return;
    const ids = ["m07-l01","m07-l02","m07-l03","m08-l03"];
    const lessons = ids.map((id) => course.modules.flatMap((m: any) => m.lessons).find((l: any) => l.id === id));
    assert.ok(lessons.every(Boolean), "all reviewed digital-marketing lesson ids must exist");
    const texts = lessons.map((l: any) => lessonText(l.blocks.filter((b: any) => b.type !== "check")));
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        assert.ok(jaccard(texts[i], texts[j]) < 0.72, `${ids[i]} and ${ids[j]} are too similar to teach distinct marketing concepts`);
      }
    }
    const required = [["reach","impressions","frequency","engagement rate","click-through rate","ctr","denominator","baseline","metric definition"],["conversion","funnel","cost per acquisition","cpa","return on ad spend","roas","contribution margin","variable costs","profit"],["data dictionary","baseline","attribution","attribution window","correlation","causation","owner","due date"],["campaign review","funnel","capacity","consent","permission","case study","decision log","sample"]];
    texts.forEach((body, i) => {
      const bodyNorm = norm(body);
      for (const term of required[i]) assert.ok(bodyNorm.includes(norm(term)), `${ids[i]} must teach its subject-specific concept: ${term}`);
    });
  });


  await test("the reviewed digital-marketing foundation lessons teach distinct, actionable concepts", () => {
    if (slug !== "digital-marketing-social-media") return;
    const ids = ["m03-l01","m04-l02","m05-l02","m06-l01"];
    const lessons = ids.map((id) => course.modules.flatMap((m: any) => m.lessons).find((l: any) => l.id === id));
    assert.ok(lessons.every(Boolean), "all reviewed digital-marketing foundation lesson ids must exist");
    const texts = lessons.map((l: any) => lessonText(l.blocks.filter((b: any) => b.type !== "check")));
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        assert.ok(jaccard(texts[i], texts[j]) < 0.72, `${ids[i]} and ${ids[j]} are too similar to teach distinct marketing concepts`);
      }
    }
    const required = [
      ["audience evidence", "capacity score", "channel role", "review date"],
      ["hook", "substance", "call to action", "one variable", "sales intent"],
      ["search intent", "indexing", "noindex", "canonical", "sitemap"],
      ["tracking sheet", "qualified enquiry", "approval point", "contingency", "pause rule"],
    ];
    texts.forEach((body, i) => {
      const bodyNorm = norm(body);
      for (const term of required[i]) assert.ok(bodyNorm.includes(norm(term)), `${ids[i]} must teach its subject-specific concept: ${term}`);
    });
  });

  await test("the reviewed practical-AI lessons teach distinct, safe workflow practices", () => {
    if (slug !== "practical-ai-productivity") return;
    const ids = ["m04-l03","m06-l01","m07-l01","m07-l02"];
    const lessons = ids.map((id) => course.modules.flatMap((m: any) => m.lessons).find((l: any) => l.id === id));
    assert.ok(lessons.every(Boolean), "all reviewed practical-AI lesson ids must exist");
    const texts = lessons.map((l: any) => lessonText(l.blocks.filter((b: any) => b.type !== "check")));
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        assert.ok(jaccard(texts[i], texts[j]) < 0.72, `${ids[i]} and ${ids[j]} are too similar to teach distinct AI workflow concepts`);
      }
    }
    const required = [
      ["prompt", "specific failure", "original brief", "factual accuracy", "candidate"],
      ["minimum information", "approved service", "credentials", "send", "delete", "forward"],
      ["escalation rules", "distressed", "human", "facts sheet dated"],
      ["objective claim", "supporting document", "measurable facts", "clinically proven", "publishing"],
    ];
    texts.forEach((body, i) => {
      const bodyNorm = norm(body);
      for (const term of required[i]) assert.ok(bodyNorm.includes(norm(term)), `${ids[i]} must teach its subject-specific concept: ${term}`);
    });
  });

  await test("Workplace Productivity replaces binary checks on hybrid communication and AI accountability with applied decisions", () => {
    if (slug !== "advanced-workplace-productivity") return;
    const lessons = course.modules.flatMap((m: any) => m.lessons);
    for (const id of ["m05-l02", "m06-l03"]) {
      const lesson = lessons.find((l: any) => l.id === id);
      assert.ok(lesson, `${id} must exist`);
      const check = lesson.blocks.find((b: any) => b.type === "check" && b.id === `${id}-c1`);
      assert.ok(check, `${id}-c1 must exist`);
      assert.equal(check.kind, "single", `${id}-c1 must use an applied single-choice scenario`);
      assert.equal(check.options.length, 4, `${id}-c1 must have four options`);
      assert.equal(check.correct.length, 1, `${id}-c1 must have one correct answer`);
      assert.ok(words(check.explain) >= 20, `${id}-c1 needs at least 20 words of explanatory feedback`);
    }
    const hybrid = lessons.find((l: any) => l.id === "m05-l02");
    assert.ok(norm(hybrid.blocks.find((b: any) => b.type === "check" && b.id.endsWith("-c1")).prompt).includes("absent"),
      "hybrid communication scenario must test keeping absent colleagues informed");
    const ai = lessons.find((l: any) => l.id === "m06-l03");
    assert.ok(norm(ai.blocks.find((b: any) => b.type === "check" && b.id.endsWith("-c1")).prompt).includes("source register"),
      "AI accountability scenario must test source verification before report release");
  });

  await test("the workplace prioritisation lesson distinguishes scored factors from its effort tie-breaker", () => {
    if (slug !== "advanced-workplace-productivity") return;
    const lesson = course.modules.flatMap((m: any) => m.lessons).find((l: any) => l.id === "m01-l02");
    assert.ok(lesson, "m01-l02 must exist");
    const heading = lesson.blocks.find((b: any) => b.type === "h" && b.text === "Score three factors; use effort to break ties");
    assert.ok(heading, "heading must accurately describe the three scored factors");
    const table = lesson.blocks.find((b: any) => b.type === "table" && b.caption === "A simple priority score");
    assert.ok(table, "the priority score table must exist");
    assert.deepEqual(table.headers, ["Question", "Low (1)", "Medium (2)", "High (3)"]);
    assert.deepEqual(table.rows.map((r: string[]) => r[0]), ["Deadline pressure", "Impact if missed", "People waiting"]);
    assert.ok(norm(lessonText(lesson.blocks)).includes("effort breaks ties"), "effort must be described as a tie-breaker, not a fourth scored factor");
  });

  await test("Workplace Productivity has two distinct applied checks per lesson with explanatory feedback and balanced answers", () => {
    if (slug !== "advanced-workplace-productivity") return;
    const lessons = course.modules.flatMap((m: any) => m.lessons);
    assert.equal(lessons.length, 18, "Workplace Productivity must retain its 18-lesson curriculum");
    const secondCheckPositions = [0, 0, 0, 0];
    const ids = new Set<string>();
    for (const lesson of lessons) {
      const checks = lesson.blocks.filter((b: any) => b.type === "check");
      assert.equal(checks.length, 2, `${lesson.id} must have exactly two formative checks`);
      const [first, second] = checks;
      for (const check of checks) {
        assert.ok(!ids.has(check.id), `duplicate workplace check id: ${check.id}`);
        ids.add(check.id);
        assert.ok(words(check.explain) >= 20, `${check.id} explanation must contain at least 20 words`);
      }
      assert.ok(jaccard(first.prompt, second.prompt) < 0.7, `${lesson.id} checks must assess distinct decisions or concepts`);
      assert.equal(second.kind, "single", `${second.id} must be an applied single-choice decision`);
      assert.equal(second.options.length, 4, `${second.id} must have four answer options`);
      assert.equal(second.correct.length, 1, `${second.id} must have exactly one correct answer`);
      assert.ok(Number.isInteger(second.correct[0]) && second.correct[0] >= 0 && second.correct[0] < 4, `${second.id} must identify a valid correct option`);
      secondCheckPositions[second.correct[0]]++;
    }
    assert.ok(Math.max(...secondCheckPositions) - Math.min(...secondCheckPositions) <= 3,
      `Workplace second-check answers must be reasonably balanced across four positions: ${secondCheckPositions.join(", ")}`);
  });

  await test("Graphic Design Fundamentals has two distinct applied checks per lesson with balanced answer positions", () => {
    if (slug !== "graphic-design-fundamentals") return;
    const lessons = course.modules.flatMap((m: any) => m.lessons);
    assert.equal(lessons.length, 20, "Graphic Design Fundamentals must retain 20 lessons");
    const positions = [0, 0, 0, 0];
    const ids = new Set<string>();
    const prompts: string[] = [];
    for (const lesson of lessons) {
      const checks = lesson.blocks.filter((b: any) => b.type === "check");
      assert.equal(checks.length, 2, `${lesson.id} must have exactly two formative checks`);
      const [first, second] = checks;
      for (const check of checks) {
        assert.ok(!ids.has(check.id), `duplicate graphic design check id: ${check.id}`);
        ids.add(check.id);
        prompts.push(norm(check.prompt));
        assert.ok(words(check.explain) >= 20, `${check.id} needs at least 20 words of explanatory feedback`);
      }
      assert.notEqual(norm(first.prompt), norm(second.prompt), `${lesson.id} checks must assess distinct decisions`);
      assert.equal(second.id, `${lesson.id}-c2`);
      assert.equal(second.kind, "single", `${second.id} must be applied single-choice`);
      assert.equal(second.options.length, 4, `${second.id} must have four options`);
      assert.equal(new Set(second.options.map((x: string) => norm(x))).size, 4, `${second.id} options must be unique`);
      assert.equal(second.correct.length, 1, `${second.id} must have one correct answer`);
      assert.ok(Number.isInteger(second.correct[0]) && second.correct[0] >= 0 && second.correct[0] < 4, `${second.id} answer index must be valid`);
      positions[second.correct[0]]++;
    }
    assert.equal(new Set(prompts).size, prompts.length, "graphic design check prompts must be globally unique");
    assert.deepEqual(positions, [5, 5, 5, 5], "second-check answers must be evenly balanced across four positions");
  });

  await test("the reviewed cybersecurity lessons teach current password and phishing-resistant MFA guidance", () => {
    if (slug !== "cybersecurity-digital-safety") return;
    const ids = ["m02-l01","m03-l02"];
    const lessons = ids.map((id) => course.modules.flatMap((m: any) => m.lessons).find((l: any) => l.id === id));
    assert.ok(lessons.every(Boolean), "both reviewed cybersecurity lesson ids must exist");
    const texts = lessons.map((l: any) => lessonText(l.blocks.filter((b: any) => b.type !== "check")));
    assert.ok(jaccard(texts[0], texts[1]) < 0.72, "password and MFA lessons must teach distinct concepts");
    const password = norm(texts[0]);
    for (const term of ["15 characters", "single factor", "multi factor authentication", "eight", "composition rules", "routine password changes", "public examples"]) {
      assert.ok(password.includes(norm(term)), `m02-l01 must teach current password guidance: ${term}`);
    }
    const mfa = norm(texts[1]);
    for (const term of ["fido webauthn", "phishing resistant", "passkey", "authenticator app", "number matching", "last resort", "one time codes"]) {
      assert.ok(mfa.includes(norm(term)), `m03-l02 must distinguish MFA methods accurately: ${term}`);
    }
  });

  await test("the reviewed graphic-design lessons teach distinct, subject-specific concepts", () => {
    if (slug !== "graphic-design-fundamentals") return;
    const ids = ["m01-l01","m01-l02","m02-l01","m02-l02","m03-l01","m03-l02","m04-l01","m04-l02","m05-l01","m05-l02","m06-l01","m06-l02","m07-l01","m07-l02","m08-l01","m08-l02","m09-l01","m09-l02","m10-l01","m10-l02"];
    const lessons = ids.map((id) => course.modules.flatMap((m: any) => m.lessons).find((l: any) => l.id === id));
    assert.ok(lessons.every(Boolean), "all reviewed lesson ids must exist");
    const texts = lessons.map((l: any) => lessonText(l.blocks.filter((b: any) => b.type !== "check")));
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        assert.ok(jaccard(texts[i], texts[j]) < 0.72, `${ids[i]} and ${ids[j]} are too similar to teach distinct topics`);
      }
    }
    const required = [
      ["audience", "message", "context", "constraints"],
      ["hierarchy", "contrast", "scale", "reading path"],
      ["brief", "deliverables", "specifications", "approval"],
      ["moodboard", "references", "visual direction", "usage rights"],
      ["negative space", "value", "texture", "scale"],
      ["balance", "contrast", "rhythm", "alignment"],
      ["x-height", "ascenders", "serif", "licence"],
      ["leading", "tracking", "line length", "responsive"],
      ["hue", "value", "saturation", "analogous"],
      ["contrast ratio", "4.5:1", "wcag", "colour alone"],
      ["margins", "columns", "gutters", "alignment"],
      ["breakpoints", "reading order", "intermediate widths", "fluid"],
      ["shot plan", "establishing", "medium", "close-ups"],
      ["non-destructive", "white balance", "licence", "releases"],
      ["wordmark", "lettermark", "combination mark", "negative space"],
      ["design tokens", "typography", "templates", "governance"],
      ["bleed", "safe margins", "effective resolution", "colour profile"],
      ["wcag", "4.5:1", "alternative text", "keyboard focus"],
      ["case study", "authorship", "critique", "decision log"],
      ["clear space", "logo variants", "type hierarchy", "version date"],
    ];
    texts.forEach((body, i) => {
      const bodyNorm = norm(body);
      for (const term of required[i]) assert.ok(bodyNorm.includes(norm(term)), `${ids[i]} must teach its subject-specific concept: ${term}`);
    });
  });

  await test("Career Launch has two distinct applied knowledge checks per lesson with explanatory feedback", () => {
    if (slug !== "career-launch-professional-readiness") return;
    const short: string[] = [];
    for (const module of course.modules) for (const lesson of module.lessons) {
      const checks = lesson.blocks.filter((b: any) => b.type === "check");
      assert.equal(checks.length, 2, `${lesson.id} must have two formative knowledge checks`);
      assert.deepEqual(checks.map((c: any) => c.id), [`${lesson.id}-c1`, `${lesson.id}-c2`], `${lesson.id} check ids must be ordered and unique`);
      for (const check of checks) {
        const count = words(check.explain);
        if (count < 20) short.push(`${check.id}: ${count} words`);
      }
      assert.notEqual(norm(checks[0].prompt), norm(checks[1].prompt), `${lesson.id} checks must test distinct decisions`);
      assert.ok(Number.isInteger(checks[1].correct[0]), `${lesson.id} second check must have one correct answer`);
    }
    const secondCheckPositions = [0, 0, 0, 0];
    for (const module of course.modules) for (const lesson of module.lessons) {
      const second = lesson.blocks.find((b: any) => b.type === "check" && b.id.endsWith("-c2"));
      secondCheckPositions[second.correct[0]]++;
    }
    assert.deepEqual(secondCheckPositions, [5, 5, 5, 5], "second-check correct answers must be evenly distributed across four option positions");
    assert.deepEqual(short, [], `Career Launch knowledge-check explanations need at least 20 words: ${short.join("; ")}`);
  });

  await test("Cybersecurity has two applied knowledge checks per lesson with balanced answers and explanatory feedback", () => {
    if (slug !== "cybersecurity-digital-safety") return;
    const short: string[] = [];
    const secondCheckPositions = [0, 0, 0, 0];
    const existingSpecialChecks = new Set(["m01-l02", "m03-l02", "m04-l02", "m05-l02", "m06-l02", "m09-l02", "m10-l03"]);
    for (const module of course.modules) for (const lesson of module.lessons) {
      const checks = lesson.blocks.filter((b: any) => b.type === "check");
      assert.equal(checks.length, 2, `${lesson.id} must have two formative knowledge checks`);
      assert.deepEqual(checks.map((c: any) => c.id), [`${lesson.id}-c1`, `${lesson.id}-c2`], `${lesson.id} check ids must be ordered and unique`);
      for (const check of checks) {
        const count = words(check.explain);
        if (count < 20) short.push(`${check.id}: ${count} words`);
      }
      assert.notEqual(norm(checks[0].prompt), norm(checks[1].prompt), `${lesson.id} checks must test distinct security decisions`);
      if (!existingSpecialChecks.has(lesson.id)) {
        const second = checks[1];
        assert.equal(second.kind, "single", `${lesson.id} new second check must be single-choice`);
        assert.equal(second.options.length, 4, `${lesson.id} new second check must have four options`);
        assert.equal(second.correct.length, 1, `${lesson.id} new second check must have one correct answer`);
        assert.ok(Number.isInteger(second.correct[0]) && second.correct[0] >= 0 && second.correct[0] < 4, `${lesson.id} new second check answer index must be valid`);
        secondCheckPositions[second.correct[0]]++;
      }
    }
    assert.deepEqual(secondCheckPositions, [6, 6, 5, 5], "New Cybersecurity second-check answers must be balanced across four option positions");
    assert.deepEqual(short, [], `Cybersecurity knowledge-check explanations need at least 20 words: ${short.join("; ")}`);
  });

  await test("Small Business has two distinct applied decision checks per lesson with balanced answers and explanatory feedback", () => {
    if (slug !== "small-business-entrepreneurship") return;
    const short: string[] = [];
    const secondCheckPositions = [0, 0, 0, 0];
    for (const module of course.modules) for (const lesson of module.lessons) {
      const checks = lesson.blocks.filter((b: any) => b.type === "check");
      assert.equal(checks.length, 2, `${lesson.id} must have two formative knowledge checks`);
      assert.deepEqual(checks.map((c: any) => c.id), [`${lesson.id}-c1`, `${lesson.id}-c2`], `${lesson.id} check ids must be ordered and unique`);
      for (const check of checks) {
        const count = words(check.explain);
        if (count < 20) short.push(`${check.id}: ${count} words`);
      }
      assert.notEqual(norm(checks[0].prompt), norm(checks[1].prompt), `${lesson.id} checks must test distinct business decisions`);
      const second = checks[1];
      assert.equal(second.kind, "single", `${lesson.id} second check must be single-choice`);
      assert.equal(second.options.length, 4, `${lesson.id} second check must have four options`);
      assert.equal(second.correct.length, 1, `${lesson.id} second check must have one correct answer`);
      assert.ok(Number.isInteger(second.correct[0]) && second.correct[0] >= 0 && second.correct[0] < 4, `${lesson.id} second check answer index must be valid`);
      secondCheckPositions[second.correct[0]]++;
    }
    assert.deepEqual(secondCheckPositions, [5, 5, 5, 5], "Small Business second-check answers must be balanced across four option positions");
    assert.deepEqual(short, [], `Small Business knowledge-check explanations need at least 20 words: ${short.join("; ")}`);
  });

  await test("Data Analysis has two distinct applied spreadsheet checks per lesson with balanced answers and explanatory feedback", () => {
    if (slug !== "data-analysis-spreadsheets") return;
    const short: string[] = [];
    const secondCheckPositions = [0, 0, 0, 0];
    for (const module of course.modules) for (const lesson of module.lessons) {
      const checks = lesson.blocks.filter((b: any) => b.type === "check");
      assert.equal(checks.length, 2, `${lesson.id} must have two formative knowledge checks`);
      assert.deepEqual(checks.map((c: any) => c.id), [`${lesson.id}-c1`, `${lesson.id}-c2`], `${lesson.id} check ids must be ordered and unique`);
      for (const check of checks) {
        const count = words(check.explain);
        if (count < 20) short.push(`${check.id}: ${count} words`);
      }
      assert.notEqual(norm(checks[0].prompt), norm(checks[1].prompt), `${lesson.id} checks must test distinct spreadsheet decisions`);
      const second = checks[1];
      assert.equal(second.kind, "single", `${lesson.id} second check must be single-choice`);
      assert.equal(second.options.length, 4, `${lesson.id} second check must have four options`);
      assert.equal(second.correct.length, 1, `${lesson.id} second check must have one correct answer`);
      assert.ok(Number.isInteger(second.correct[0]) && second.correct[0] >= 0 && second.correct[0] < 4, `${lesson.id} second check answer index must be valid`);
      secondCheckPositions[second.correct[0]]++;
    }
    assert.deepEqual(secondCheckPositions, [6, 6, 6, 7], "Data Analysis second-check answers must be balanced across four option positions");
    assert.deepEqual(short, [], `Data Analysis knowledge-check explanations need at least 20 words: ${short.join("; ")}`);
  });

  await test("Graphic Design module objectives are specific, distinct and not template filler", () => {
    if (slug !== "graphic-design-fundamentals") return;
    const objectives = course.modules.flatMap((module: any) => module.objectives.map((objective: string) => norm(objective)));
    assert.equal(objectives.length, 30, "Graphic Design Fundamentals must retain three objectives in each of ten modules");
    assert.equal(new Set(objectives).size, objectives.length, "module objectives must be distinct across the course");
    const generic = [
      "explain the principles of",
      "apply turning a client request into a design problem to a realistic brief or workplace situation",
      "evaluate a result using evidence constraints and feedback"
    ];
    for (const phrase of generic) {
      assert.ok(!objectives.some((objective: string) => objective.includes(norm(phrase))), `generic module objective remains: ${phrase}`);
    }
    for (const module of course.modules) {
      assert.equal(module.objectives.length, 3, `${module.id} must retain three module-specific objectives`);
      assert.ok(module.objectives.every((objective: string) => objective.trim().length >= 55), `${module.id} objectives must state meaningful learner actions`);
    }
  });

  await test("Cybersecurity module objectives are specific, distinct and action-focused", () => {
    if (slug !== "cybersecurity-digital-safety") return;
    const objectives = course.modules.flatMap((module: any) => module.objectives.map((objective: string) => norm(objective)));
    assert.equal(objectives.length, 40, "Cybersecurity must retain four objectives in each of ten modules");
    assert.equal(new Set(objectives).size, objectives.length, "module objectives must be distinct across the course");
    for (const module of course.modules) {
      assert.equal(module.objectives.length, 4, `${module.id} must retain four module-specific objectives`);
      assert.ok(module.objectives.every((objective: string) => objective.trim().length >= 55), `${module.id} objectives must state meaningful learner actions`);
    }
  });

  await test("Graphic Design knowledge-check explanations teach the reason behind the answer", () => {
    if (slug !== "graphic-design-fundamentals") return;
    const short: string[] = [];
    for (const module of course.modules) for (const lesson of module.lessons) {
      for (const check of lesson.blocks.filter((b: any) => b.type === "check")) {
        const count = words(check.explain);
        if (count < 20) short.push(`${check.id}: ${count} words`);
      }
    }
    assert.deepEqual(short, [], `knowledge-check explanations need at least 20 words: ${short.join("; ")}`);
  });

  await test("no banned filler phrases, no HTML, no emoji, no markdown links", () => {
    const text = JSON.stringify(course, null, 0);
    const lower = lessonText(course.modules.flatMap((m: any) => m.lessons.flatMap((l: any) => l.blocks))).toLowerCase() + " " + [course.summary, course.description, ...course.outcomes].join(" ").toLowerCase();
    for (const phrase of BANNED) assert.ok(!lower.includes(phrase), `banned phrase "${phrase}"`);
    const body = lessonText(course.modules.flatMap((m: any) => m.lessons.flatMap((l: any) => l.blocks)));
    assert.ok(!/<[a-z/][^>]*>/i.test(body), "HTML tags are not allowed in lesson text");
    assert.ok(!EMOJI.test(text), "emoji are not allowed");
    assert.ok(!/\[[^\]]+\]\([^)]+\)/.test(body), "markdown links are not allowed");
    assert.ok(!/https?:\/\//i.test(body), "do not include raw URLs in lessons");
  });

  // ------------------------------------------------------------------ exam bank
  const examPath = join(EXAMS_DIR, `${slug}.ts`);
  await test("an exam bank exists for the course", () => { assert.ok(existsSync(examPath), `missing ${examPath}`); });
  if (!existsSync(examPath)) continue;
  const questions: ExamQuestion[] = (await import(pathToFileURL(examPath).href)).questions;
  await test("Digital Marketing exam examples use consistent fictional currency and platform-neutral channel wording", () => {
    if (slug !== "digital-marketing-social-media") return;
    const copy = JSON.stringify(questions);
    assert.doesNotMatch(copy, /\bR\d+(?:[,.]\d{2})?\b|WhatsApp/i, "exam examples must not reintroduce rand amounts or a single-provider dependency");
    const roas = questions.find((q) => q.id === "dm-52");
    assert.ok(roas, "ROAS question dm-52 must exist");
    assert.match(roas.explain, /CU 9,000 divided by CU 2,000 equals 4\.5.*CU 4\.50.*CU 1 spent/i, "ROAS feedback must use the correct fictional currency unit");
    const owned = questions.find((q) => q.id === "dm-02");
    assert.ok(owned && /website and a consented customer list/i.test(owned.explain) && !/catalogue/i.test(owned.explain), "owned-channel feedback must not classify platform-hosted catalogues as directly owned");
    const channel = questions.find((q) => q.id === "dm-18");
    assert.ok(channel && /business messaging app/i.test(channel.prompt), "channel question must use the course's neutral terminology");
  });


  await test(drawn ? `exam: ≥${shape.minBankQuestions} questions, balanced across modules, unique ids with one prefix` : "exam: exactly 30 questions, 3 per module, unique ids with one prefix", () => {
    if (drawn) {
      assert.ok(questions.length >= (shape.minBankQuestions ?? 60), `has ${questions.length} questions`);
      assert.ok(questions.length <= 99, "ids use two digits: at most 99 questions");
      assert.ok(questions.length > (shape.questionsPerAttempt as number), "bank must contain alternate questions so a new attempt can differ");
    } else assert.equal(questions.length, 30, `has ${questions.length} questions`);
    const ids = new Set(questions.map((q) => q.id));
    assert.equal(ids.size, questions.length, "duplicate question ids");
    const prefixes = new Set(questions.map((q) => q.id.replace(/-\d+$/, "")));
    assert.equal(prefixes.size, 1, `ids must share one prefix (found ${[...prefixes].join(", ")})`);
    questions.forEach((q, i) => assert.match(q.id, new RegExp(`^${[...prefixes][0]}-${String(i + 1).padStart(2, "0")}$`), `question ${i + 1} id should be ${[...prefixes][0]}-${String(i + 1).padStart(2, "0")}`));
    const moduleIds = course.modules.map((m: any) => m.id);
    for (const mid of moduleIds) {
      const n = questions.filter((q) => q.module === mid).length;
      if (drawn) assert.ok(n >= Math.ceil((shape.questionsPerAttempt as number) / moduleIds.length) && n <= 12, `module ${mid} needs enough candidates for a balanced attempt (has ${n})`);
      else assert.equal(n, 3, `module ${mid} must have exactly 3 questions`);
    }
    assert.ok(questions.every((q) => moduleIds.includes(q.module)), "a question references an unknown module");
  });

  if (slug === "career-launch-professional-readiness") {
    await test("exam: every Career Launch explanation is distinct and question-specific", () => {
      const explanations = questions.map((q) => norm(q.explain));
      assert.equal(new Set(explanations).size, questions.length, "answer explanations must not be reused across different questions");
    });
  }

  if (slug === "practical-ai-productivity") {
    await test("exam: Practical AI has 60 distinct explanations and six assessment candidates in every module", () => {
      const explanations = questions.map((q) => norm(q.explain));
      assert.equal(questions.length, 60, "Practical AI bank must contain 60 questions");
      assert.equal(new Set(explanations).size, questions.length, "answer explanations must not be reused across different questions");
      for (const module of course.modules) {
        assert.equal(questions.filter((q) => q.module === module.id).length, 6, `${module.id} must have six exam questions`);
      }
      const allText = norm(questions.map((q) => q.prompt + " " + q.options.join(" ") + " " + q.explain).join(" "));
      for (const term of ["narrow ai", "training data", "hallucination", "generative ai", "output format", "primary source", "meeting notes", "data minimisation", "deepfake", "disclosure", "reusable prompt", "time saved"]) {
        assert.ok(allText.includes(norm(term)), `Practical AI exam must assess the course concept: ${term}`);
      }
    });
  }

  if (slug === "practical-ai-productivity") {
    await test("formative checks: every Practical AI lesson has two distinct applied checks with balanced second-check answers", () => {
      const lessons = course.modules.flatMap((module: any) => module.lessons);
      const positions = [0, 0, 0, 0];
      assert.equal(lessons.length, 28, "Practical AI course must contain 28 lessons");
      for (const lesson of lessons) {
        const checks = lesson.blocks.filter((block: any) => block.type === "check");
        assert.equal(checks.length, 2, `${lesson.id} must have exactly two formative checks`);
        assert.deepEqual(checks.map((check: any) => check.id), [`${lesson.id}-c1`, `${lesson.id}-c2`], `${lesson.id} checks must be ordered and uniquely identified`);
        assert.ok(norm(checks[0].prompt) !== norm(checks[1].prompt), `${lesson.id} checks must test distinct decisions`);
        for (const check of checks) {
          assert.equal(check.kind, "single", `${check.id} must use the applied single-choice format`);
          assert.ok(check.prompt.trim().length >= 20, `${check.id} prompt must be meaningful`);
          assert.equal(check.options.length, 4, `${check.id} must have four options`);
          assert.equal(new Set(check.options.map(norm)).size, 4, `${check.id} options must be distinct`);
          assert.equal(check.correct.length, 1, `${check.id} must have one correct answer`);
          assert.ok(Number.isInteger(check.correct[0]) && check.correct[0] >= 0 && check.correct[0] < 4, `${check.id} correct answer index must be valid`);
          assert.ok(words(check.explain) >= 20, `${check.id} explanation must contain at least 20 words`);
        }
        positions[checks[1].correct[0]]++;
      }
      assert.deepEqual(positions, [7, 7, 7, 7], "second-check correct answers must be evenly distributed across all four positions");
      const prompts = lessons.flatMap((lesson: any) => lesson.blocks.filter((block: any) => block.type === "check").map((check: any) => norm(check.prompt)));
      assert.equal(new Set(prompts).size, prompts.length, "Practical AI formative prompts must be unique across the course");
    });
  }

  if (slug === "cybersecurity-digital-safety") {
    await test("exam: every Cybersecurity explanation is distinct and all ten modules have six assessment candidates", () => {
      const explanations = questions.map((q) => norm(q.explain));
      assert.equal(questions.length, 60, "Cybersecurity bank must contain 60 questions");
      assert.equal(new Set(explanations).size, questions.length, "answer explanations must not be reused across different questions");
      for (const module of course.modules) {
        assert.equal(questions.filter((q) => q.module === module.id).length, 6, `${module.id} must have six exam questions`);
      }
      const allText = norm(questions.map((q) => q.prompt + " " + q.options.join(" ") + " " + q.explain).join(" "));
      for (const term of ["password manager", "passkey", "recovery codes", "phishing", "qr code", "ransomware", "three copies", "https", "data protection", "sim swap", "guest network", "risk register", "forwarding rules"]) {
        assert.ok(allText.includes(norm(term)), `Cybersecurity exam must assess the course concept: ${term}`);
      }
    });
  }

  if (slug === "data-analysis-spreadsheets") {
    await test("exam: every Data Analysis explanation is distinct and assessment covers all ten modules evenly", () => {
      const explanations = questions.map((q) => norm(q.explain));
      assert.equal(new Set(explanations).size, questions.length, "answer explanations must not be reused across different questions");
      for (const module of course.modules) {
        assert.equal(questions.filter((q) => q.module === module.id).length, 6, `${module.id} must have six exam questions`);
      }
      const allText = norm(questions.map((q) => q.prompt + " " + q.options.join(" ") + " " + q.explain).join(" "));
      for (const term of ["data quality", "absolute reference", "duplicate", "sumif", "pivottable", "subtotal", "chart", "sample", "dashboard", "reconcile"]) {
        assert.ok(allText.includes(norm(term)), `Data Analysis exam must assess the course concept: ${term}`);
      }
    });
  }

  if (slug === "graphic-design-fundamentals") {
    await test("exam: every Graphic Design explanation is distinct and question-specific", () => {
      const explanations = questions.map((q) => norm(q.explain));
      assert.equal(new Set(explanations).size, questions.length, "answer explanations must not be reused across different questions");
    });
  }

  if (slug === "small-business-entrepreneurship") {
    await test("exam: every Small Business Entrepreneurship explanation is distinct and teaches a business-specific decision", () => {
      const explanations = questions.map((q) => norm(q.explain));
      assert.equal(new Set(explanations).size, questions.length, "answer explanations must not be reused across different questions");
      const allText = norm(questions.map((q) => q.prompt + " " + q.options.join(" ") + " " + q.explain).join(" "));
      for (const term of ["cash flow", "contribution", "supplier", "customer", "business model", "break-even", "working capital", "value proposition", "launch"]) {
        assert.ok(allText.includes(norm(term)), `Small Business exam must assess the course's business concepts: ${term}`);
      }
      const generic = [
        "define the intended outcome and test decisions against evidence",
        "the problem, audience, constraints and evidence still needed",
        "compare the output with the original objective and relevant evidence",
        "return to the brief, define acceptance criteria"
      ];
      for (const phrase of generic) assert.ok(!allText.includes(norm(phrase)), `generic assessment template remains: ${phrase}`);
    });

    await test("exam: Small Business multi-select keys include every defensible control and launch component", () => {
      const expected = new Map([
        ["sbe-29", [0, 1, 2]],
        ["sbe-35", [0, 1, 2]],
        ["sbe-41", [0, 1, 2]],
        ["sbe-47", [0, 1, 2]],
        ["sbe-53", [0, 1, 2]],
        ["sbe-59", [0, 1, 2]]
      ]);
      for (const [id, correct] of expected) {
        const question = questions.find((q) => q.id === id);
        assert.ok(question, `${id}: expected question exists`);
        assert.deepEqual(question.correct, correct, `${id}: correct answer key must include all valid selections`);
      }
      const breakEven = questions.find((q) => q.id === "sbe-35");
      assert.match(breakEven?.prompt ?? "", /directly in the break-even-units formula after contribution per unit has been calculated/i,
        "break-even question must distinguish direct formula inputs from inputs used to derive contribution");
      const requiredCombinedConcepts = new Map([
        ["sbe-29", /critical partner dependencies/i],
        ["sbe-41", /personal and business transactions distinguishable/i],
        ["sbe-47", /response plan for service disruption/i],
        ["sbe-53", /support and cancellation terms/i],
        ["sbe-59", /risk mitigations and fallback actions/i]
      ]);
      for (const [id, pattern] of requiredCombinedConcepts) {
        const question = questions.find((q) => q.id === id);
        assert.ok(question && question.options.some((option) => pattern.test(option)),
          `${id}: valid business control must remain represented in the options`);
      }
    });
  }

  await test("exam: each question is well-formed and unambiguous in shape", () => {
    for (const q of questions) {
      assert.ok(["single", "scenario", "multi", "truefalse"].includes(q.kind), `${q.id}: bad kind`);
      assert.ok(q.prompt.trim().length >= 15, `${q.id}: prompt too short`);
      assert.ok(words(q.explain) >= 12, `${q.id}: explanation must contain at least 12 words`);
      assert.ok(q.options.every((option) => typeof option === "string" && option.trim().length > 0), `${q.id}: options must be non-empty`);
      assert.ok(new Set(q.options.map(norm)).size === q.options.length, `${q.id}: duplicate options`);
      assert.ok(Array.isArray(q.correct) && q.correct.length > 0, `${q.id}: at least one correct answer is required`);
      assert.ok(q.correct.every((c) => Number.isInteger(c) && c >= 0 && c < q.options.length), `${q.id}: correct index out of range`);
      assert.equal(new Set(q.correct).size, q.correct.length, `${q.id}: duplicate correct index`);
      if (q.kind === "truefalse") { assert.deepEqual(q.options, ["True", "False"], `${q.id}: truefalse options`); assert.equal(q.correct.length, 1, `${q.id}: one correct`); }
      if (q.kind === "single" || q.kind === "scenario") { assert.ok(q.options.length >= 4 && q.options.length <= 5, `${q.id}: needs 4–5 options`); assert.equal(q.correct.length, 1, `${q.id}: exactly one correct`); }
      if (q.kind === "multi") { assert.ok(q.options.length >= 4 && q.options.length <= 5, `${q.id}: needs 4–5 options`); assert.ok(q.correct.length >= 2 && q.correct.length <= 3, `${q.id}: 2–3 correct`); assert.match(q.prompt, /select all that apply/i, `${q.id}: multi prompt must say "Select all that apply"`); }
      for (const o of q.options) assert.ok(!/^(all|none) of the (above|these)/i.test(o.trim()) && !/^both /i.test(o.trim()), `${q.id}: "all/none of the above" style options are not allowed`);
      assert.ok(!EMOJI.test(JSON.stringify(q)), `${q.id}: no emoji`);
      assert.ok(!/<[a-z/][^>]*>/i.test(q.prompt + q.options.join(" ")), `${q.id}: no HTML`);
    }
  });

  await test("exam: kind mix and answer-position spread are healthy", () => {
    const count = (k: string) => questions.filter((q) => q.kind === k).length;
    const scale = Math.max(1, Math.floor(questions.length / 30)); // the original thresholds are for 30 questions
    assert.ok(count("single") >= 14 * scale, `needs ≥${14 * scale} single (has ${count("single")})`);
    assert.ok(count("scenario") >= 5 * scale, `needs ≥${5 * scale} scenario (has ${count("scenario")})`);
    assert.ok(count("multi") >= 2 * scale, `needs ≥${2 * scale} multi (has ${count("multi")})`);
    assert.ok(count("truefalse") >= 2 * scale, `needs ≥${2 * scale} truefalse (has ${count("truefalse")})`);
    const singles = questions.filter((q) => q.kind === "single" || q.kind === "scenario");
    const byPos: Record<number, number> = {};
    for (const q of singles) byPos[q.correct[0] as number] = (byPos[q.correct[0] as number] ?? 0) + 1;
    const worst = Math.max(...Object.values(byPos));
    assert.ok(worst / singles.length <= 0.4, `correct answer sits in the same position too often (${JSON.stringify(byPos)})`);
    for (let position = 0; position < 4; position++) {
      assert.ok((byPos[position] ?? 0) > 0, `correct answers must use option position ${position} in the source bank`);
    }
    const tf = questions.filter((q) => q.kind === "truefalse");
    const trueShare = tf.filter((q) => q.correct[0] === 0).length / Math.max(1, tf.length);
    assert.ok(trueShare >= 0.25 && trueShare <= 0.75, `true/false keys should not favour one response excessively (True share: ${Math.round(trueShare * 100)}%)`);
  });

  await test("exam: no banned phrases, and questions are distinct from the public knowledge checks", () => {
    const blob = questions.map((q) => `${q.prompt} ${q.options.join(" ")} ${q.explain}`).join(" ").toLowerCase();
    assert.doesNotMatch(blob, REGIONAL_REFERENCE, "exam bank contains South African names or references");
    for (const phrase of BANNED) assert.ok(!blob.includes(phrase), `banned phrase "${phrase}" in exam bank`);
    for (const q of questions) {
      for (const kp of knowledgePrompts) assert.ok(jaccard(q.prompt, kp) < 0.7, `${q.id} is too similar to a public knowledge check: "${kp.slice(0, 70)}…"`);
    }
    for (let i = 0; i < questions.length; i++) for (let j = i + 1; j < questions.length; j++) {
      assert.ok(jaccard((questions[i] as ExamQuestion).prompt, (questions[j] as ExamQuestion).prompt) < 0.8, `${(questions[i] as ExamQuestion).id} and ${(questions[j] as ExamQuestion).id} are near-duplicates`);
    }
  });
}

await test("downloadable practice dataset contains no South African names or references", () => {
  const datasetPath = join(COURSES_DIR, "../assets/data/boztik-cafe-practice.csv");
  if (!existsSync(datasetPath)) return;
  assert.doesNotMatch(readFileSync(datasetPath, "utf8"), REGIONAL_REFERENCE, "practice dataset contains South African names or references");
});

console.log(`\nlearning-content: ${passed} checks passed${failures ? `, ${failures} FAILED` : ""}`);
if (failures) process.exit(1);
