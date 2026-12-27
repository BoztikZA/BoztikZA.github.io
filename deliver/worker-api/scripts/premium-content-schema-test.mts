// Regression tests for Premium course study-time metadata.
//   npm run test:premium-content-schema
import assert from "node:assert/strict";
import { validateCourseContent } from "../src/learning/premium/content-schema.ts";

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

console.log("Premium course study-time validation: 4 assertions passed");
