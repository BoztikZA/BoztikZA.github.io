// Regression tests for Premium course study-time metadata.
//   npm run test:premium-content-schema
import assert from "node:assert/strict";
import { courseLessonIds, courseModuleIds, validateCourseContent, validateExamBank, validateWorkbookContent } from "../src/learning/premium/content-schema.ts";

function fixture(estimatedHours: string) {
  return {
    slug: "advanced-cybersecurity-ethical-hacking",
    title: "Fixture course",
    subtitle: "A fixture",
    category: "Cybersecurity",
    level: "Intermediate",
    summary: "A course validation fixture.",
    description: "A course validation fixture.",
    estimatedHours,
    prerequisites: "None.",
    outcomes: ["Outcome one", "Outcome two", "Outcome three"],
    audience: ["Audience one", "Audience two", "Audience three"],
    furtherLearning: ["Next one", "Next two", "Next three"],
    modules: [1, 2, 3].map((n) => ({
      id: `m0${n}`,
      title: `Module ${n}`,
      summary: "A sufficiently descriptive module summary.",
      objectives: ["Objective one", "Objective two"],
      lessons: [{
        id: `m0${n}-l01`,
        title: `Lesson ${n}`,
        minutes: 60,
        blocks: [],
      }],
    })),
    finalProject: {
      title: "Final project",
      brief: "A sufficiently long final project brief for the validation fixture.",
      deliverables: ["One", "Two", "Three", "Four"],
      criteria: ["One", "Two", "Three", "Four"],
    },
    references: [],
  };
}

function estimateErrors(value: string) {
  return validateCourseContent(fixture(value)).filter((error) => error.startsWith("estimatedHours"));
}

assert.deepEqual(estimateErrors("3–4 hours"), [], "the minimum estimate may equal guided lesson time");
assert.equal(
  estimateErrors("2–4 hours").some((error) => error.includes("must cover guided lesson time")),
  true,
  "the lower bound must not understate the sum of lesson minutes",
);
assert.equal(
  estimateErrors("four to six hours").some((error) => error.includes("numeric range")),
  true,
  "the estimate must use an explicit numeric hour range",
);
assert.equal(
  estimateErrors("5–3 hours").some((error) => error.includes("positive range")),
  true,
  "the maximum must not be lower than the minimum",
);


// 60-question Course 1 exam-bank guardrails: 15 questions per module and
// balanced single-answer positions. This is a synthetic fixture; private
// learner content remains outside the repository.
function examFixture(correctIndexes: number[]) {
  return {
    passMark: 70,
    questionsPerAttempt: 30,
    questions: Array.from({ length: 60 }, (_, i) => ({
      id: `course1-q${String(i + 1).padStart(2, "0")}`,
      module: `m${String(Math.floor(i / 15) + 1).padStart(2, "0")}`,
      kind: "single",
      prompt: `Scenario question ${i + 1}: choose the most defensible professional action.`,
      options: ["First defensible option", "Second defensible option", "Third defensible option", "Fourth defensible option"],
      correct: [correctIndexes[i]!],
      explain: "This explanation identifies the governing evidence and explains why the keyed response is the most defensible choice.",
    })),
  };
}
const balancedExam = examFixture(Array.from({ length: 60 }, (_, i) => Math.floor(i / 15)));
assert.deepEqual(
  validateExamBank(balancedExam, ["m01", "m02", "m03", "m04"]),
  [],
  "a 60-question bank with 15 questions per module and balanced answer positions must validate",
);
// Course 1 Revision 2.2 has a stricter, course-specific assessment blueprint.
const course1Modules = ["m01", "m02", "m03", "m04"];
const course1BlueprintExam = {
  passMark: 70,
  questionsPerAttempt: 30,
  questions: Array.from({ length: 60 }, (_, i) => {
    const isMulti = i % 15 === 14;
    return {
      id: `course1-blueprint-q${String(i + 1).padStart(2, "0")}`,
      module: course1Modules[Math.floor(i / 15)]!,
      kind: isMulti ? "multi" : i % 7 === 0 ? "scenario" : "single",
      prompt: `Course 1 assessment scenario ${i + 1}: choose the most defensible professional response.`,
      options: ["First defensible response", "Second defensible response", "Third defensible response", "Fourth defensible response"],
      correct: isMulti ? [0, 2] : [i % 4],
      explain: "This explanation identifies the relevant evidence and explains why the keyed response is the most defensible choice.",
    };
  }),
};
assert.deepEqual(
  validateExamBank(course1BlueprintExam, course1Modules, "advanced-cybersecurity-ethical-hacking"),
  [],
  "the exact Course 1 60-question blueprint must validate",
);
assert.equal(
  validateExamBank(balancedExam, course1Modules, "professional-digital-marketing-seo-social-media").length,
  0,
  "Course 1's exact blueprint must not constrain future Premium courses",
);
assert.ok(
  validateExamBank({ ...course1BlueprintExam, questionsPerAttempt: 25 }, course1Modules, "advanced-cybersecurity-ethical-hacking").some((error) => error.includes("questionsPerAttempt must be exactly 30")),
  "Course 1 must reject a different attempt size",
);
assert.ok(
  validateExamBank({ ...course1BlueprintExam, passMark: 75 }, course1Modules, "advanced-cybersecurity-ethical-hacking").some((error) => error.includes("passMark must be exactly 70")),
  "Course 1 must reject a different pass mark",
);
const wrongModuleBalance = {
  ...course1BlueprintExam,
  questions: course1BlueprintExam.questions.map((question, index) => index === 0 ? { ...question, module: "m02" } : question),
};
assert.ok(
  validateExamBank(wrongModuleBalance, course1Modules, "advanced-cybersecurity-ethical-hacking").some((error) => error.includes("module m01 must have exactly 15")),
  "Course 1 must reject uneven module allocations",
);
const wrongKindMix = {
  ...course1BlueprintExam,
  questions: course1BlueprintExam.questions.map((question, index) => index === 14 ? { ...question, kind: "single", correct: [0] } : question),
};
assert.ok(
  validateExamBank(wrongKindMix, course1Modules, "advanced-cybersecurity-ethical-hacking").some((error) => error.includes("56 single/scenario and 4 multi-select")),
  "Course 1 must reject an incorrect question-kind mix",
);
assert.ok(
  validateExamBank({ ...course1BlueprintExam, questions: course1BlueprintExam.questions.slice(1) }, course1Modules, "advanced-cybersecurity-ethical-hacking").some((error) => error.includes("exactly 60 questions")),
  "Course 1 must reject a bank with fewer than 60 questions",
);
const imbalancedAnswerPositions = {
  ...course1BlueprintExam,
  questions: course1BlueprintExam.questions.map((question, index) => index === 0 ? { ...question, correct: [1] } : question),
};
assert.ok(
  validateExamBank(imbalancedAnswerPositions, course1Modules, "advanced-cybersecurity-ethical-hacking").some((error) => error.includes("answer position 1 must be correct exactly 14 times")),
  "Course 1 must reject an imbalanced single/scenario answer-position distribution",
);
const wrongOptionCount = {
  ...course1BlueprintExam,
  questions: course1BlueprintExam.questions.map((question, index) => index === 0 ? { ...question, options: question.options.slice(0, 3) } : question),
};
assert.ok(
  validateExamBank(wrongOptionCount, course1Modules, "advanced-cybersecurity-ethical-hacking").some((error) => error.includes("must have exactly four options")),
  "Course 1 must reject single/scenario questions that break the four-option blueprint",
);
const biasedExam = examFixture(Array.from({ length: 60 }, (_, i) => i < 31 ? 0 : 1));
assert.equal(
  validateExamBank(biasedExam, ["m01", "m02", "m03", "m04"]).some((error) => error.includes("answer position 1")),
  true,
  "the schema validator must reject a 60-question bank where one answer position exceeds 50%",
);
assert.equal(
  validateExamBank({ ...balancedExam, questionsPerAttempt: 19 }, ["m01", "m02", "m03", "m04"]).some((error) => error.includes("questionsPerAttempt")),
  true,
  "the schema validator must reject an attempt size below its supported minimum of 20",
);

// Malformed nested entries must produce validation errors, not crash the
// offline checker or the admin upload path while it gathers additional errors.
const malformedModules = {
  modules: [
    null,
    { id: "m02", lessons: [null] },
    { id: "m03", lessons: [null] },
  ],
};
const malformedModuleErrors = validateCourseContent({ ...fixture("1–2 hours"), ...malformedModules });
assert.equal(
  malformedModuleErrors.some((error) => error.includes("module must be an object")),
  true,
  "null module entries must produce a validation error",
);
assert.equal(
  malformedModuleErrors.some((error) => error.includes("lesson must be an object")),
  true,
  "null lesson entries must produce a validation error",
);
assert.deepEqual(
  courseModuleIds({ modules: [null, { id: "m01" }, { id: 7 }, { id: "m02" }] }),
  ["m01", "m02"],
  "module ID extraction must ignore malformed entries",
);
assert.deepEqual(
  courseLessonIds({ modules: [null, { lessons: [null, { id: "m01-l01" }, { id: 7 }] }] }),
  ["m01-l01"],
  "lesson ID extraction must ignore malformed entries",
);
const malformedBlocks = fixture("3–4 hours");
for (const module of malformedBlocks.modules) (module.lessons[0] as { blocks: unknown[] }).blocks = Array(8).fill(null);
const malformedBlockErrors = validateCourseContent(malformedBlocks);
assert.equal(
  malformedBlockErrors.some((error) => error.includes("unknown block type")),
  true,
  "null lesson blocks must produce validation errors without crashing word-count extraction",
);
const malformedWorkbook = {
  title: "Fixture workbook",
  subtitle: "Validation fixture",
  edition: "1.0",
  intro: ["This is a sufficiently long first introduction paragraph.", "This is a sufficiently long second introduction paragraph."],
  howToUse: ["First instruction", "Second instruction", "Third instruction"],
  chapters: ["m01", "m02", "m03"].map((moduleId) => ({
    title: "Fixture chapter",
    moduleId,
    objectives: ["One", "Two", "Three"],
    blocks: Array(6).fill(null),
  })),
  glossary: Array.from({ length: 25 }, (_, i) => ({ term: `Term ${i}`, definition: "A sufficiently long glossary definition." })),
  furtherReading: Array.from({ length: 8 }, (_, i) => ({ id: `R${i + 1}`, title: `Reference ${i}`, provider: "Provider", note: "A reference note.", url: "https://example.org/" })),
};
const malformedWorkbookErrors = validateWorkbookContent(malformedWorkbook, ["m01", "m02", "m03"]);
assert.equal(
  malformedWorkbookErrors.some((error) => error.includes("unknown block type")),
  true,
  "null workbook blocks must produce validation errors without crashing chapter word-count extraction",
);

const missingReferenceIdWorkbook = {
  ...malformedWorkbook,
  furtherReading: malformedWorkbook.furtherReading.map((reference, index) =>
    index === 0
      ? { title: reference.title, provider: reference.provider, note: reference.note, url: reference.url }
      : reference
  ),
};
assert.equal(
  validateWorkbookContent(missingReferenceIdWorkbook, ["m01", "m02", "m03"])
    .some((error) => error.includes("furtherReading 1: a non-empty id is required")),
  true,
  "every further-reading reference must have a non-empty ID",
);

const duplicateReferenceIdWorkbook = {
  ...malformedWorkbook,
  furtherReading: malformedWorkbook.furtherReading.map((reference, index) =>
    index === 1 ? { ...reference, id: "R1" } : reference
  ),
};
assert.equal(
  validateWorkbookContent(duplicateReferenceIdWorkbook, ["m01", "m02", "m03"])
    .some((error) => error.includes("duplicate reference id")),
  true,
  "further-reading reference IDs must be unique",
);

console.log("Premium course study-time, 60-question exam and malformed-content schema validation: 15 assertions passed");
