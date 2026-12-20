# Boztik Learning — course authoring contract

Each course lives in `learning/courses/<slug>/course.json`. It is the **single source of truth**
for the public course page, the lesson player, and (via a generated manifest) the Worker's
lesson-completion rules. Run `npm run learning:build` in `deliver/worker-api` after editing.

Exam questions are **never** stored here. They live only in the Worker
(`deliver/worker-api/src/learning/exams/<slug>.ts`) so correct answers are never shipped to browsers.
Knowledge checks inside lessons are formative, public, and deliberately different from exam questions.

## course.json

```jsonc
{
  "slug": "practical-ai-productivity",          // matches folder + exam file name
  "title": "…",
  "subtitle": "…",                               // one line
  "category": "ai-emerging-technology",          // one of the 8 category ids
  "level": "Beginner–Intermediate",
  "summary": "≤160 chars. Used for meta description and cards.",
  "description": "2–3 sentences for the course page.",
  "estimatedHours": "5–6 hours",                 // total study time: lessons + independent practice + capstone + assessment
  "outcomes": ["6–8 course-level objectives, each starting with a verb"],
  "audience": ["3–4 short 'who this is for' lines"],
  "prerequisites": "One sentence.",
  "modules": [
    {
      "id": "m01",                               // m01 … m10, in order
      "title": "…",
      "summary": "One sentence.",
      "objectives": ["3–4 module objectives"],
      "lessons": [
        { "id": "m01-l01", "title": "…", "minutes": 8, "blocks": [ /* see below */ ] }
      ]
    }
  ],
  "furtherLearning": ["2–4 plain-text suggestions for what to learn next"],
  "references": [
    {
      "title": "A specific resource title",
      "provider": "The organisation responsible for the resource",
      "url": "https://example.org/official-resource",
      "description": "A short explanation of what the learner can use this resource to explore."
    }
  ], // 4–5 curated, relevant external sources; HTTPS only

  "finalProject": {
    "title": "A practical capstone title",
    "brief": "A realistic task the learner can complete in work, study or a small business.",
    "deliverables": ["Specific evidence or artefacts the learner will produce"],
    "criteria": ["Observable criteria used to review the work"]
  }
}
```

The module count is set per course in `rules.json` (currently 8 or 10); module ids run sequentially from `m01`. Every module has **2–3 lessons**
(lesson ids `m01-l01`, `m01-l02`, …).


The `estimatedHours` range is the total expected study commitment, including guided lessons, independent practice, the final project and assessment. Its lower bound must be at least the sum of all lesson `minutes`. The course page displays that calculated guided lesson time separately so learners can distinguish lesson duration from the full study estimate.

A final project is required for every course. It should combine skills from multiple modules into a realistic, reusable output. List concrete deliverables and observable quality criteria; avoid vague criteria such as “good quality”. Every review criterion must have one matching `criterionEvidence` entry explaining the specific artefact, calculation, record or observation a learner should inspect. Evidence prompts guide self-review; they are not grades or formal accreditation. The course page displays the brief, deliverables, review criteria and matching evidence prompts before enrolment.

## Lesson blocks

| `type` | Fields | Use |
|---|---|---|
| `p` | `text` | A paragraph. 1–4 sentences. |
| `h` | `text` | Sub-heading inside a lesson. |
| `list` | `ordered` (bool), `items[]` | Short lists. |
| `callout` | `tone` (`tip`\|`warning`\|`key`\|`example`), `title`, `text` | Highlighted note. |
| `steps` | `title`, `items[{title,text}]` | A numbered process / simple flow diagram. 3–6 items. |
| `table` | `caption`, `headers[]`, `rows[][]` | Comparisons. Max 6 columns. |
| `code` | `label`, `text` | A sample prompt, formula, or checklist the learner can copy. Plain text. |
| `exercise` | `title`, `intro`, `tasks[]`, `reflection` | A hands-on activity. Learner ticks it as done. |
| `check` | `id`, `kind` (`single`\|`multi`\|`truefalse`), `prompt`, `options[]`, `correct[]`, `explain` | Knowledge check. `correct` is an array of 0-based option indexes. `truefalse` uses options `["True","False"]`. |

Inline formatting inside any `text`/`items`: `**bold**` and `` `code` `` only. **No HTML.** No markdown links
(write the name instead). No emoji.

## Content rules

* Teach like a knowledgeable human instructor. Plain, direct sentences. Concrete examples from everyday life,
  work, and small business. Keep examples globally understandable: do not assume one country, legal system,
  currency, language or public service. Where rules differ, direct learners to the requirements and official
  authorities in their own jurisdiction. Do not use South African-specific names, locations, laws, agencies,
  currencies or examples. If a concept varies by jurisdiction, explain the general principle and direct learners
  to their own official authority.
* **Banned filler:** "In today's fast-paced world", "In the digital age", "delve", "dive in", "unlock the power",
  "game-changer", "it is important to note", "in conclusion", "navigate the landscape", "seamless", "leverage"
  (as a verb), "revolutionise". No sentence that could open any article on any topic.
* Do not pad. Each lesson targets **280–750 words** of teaching prose across its blocks, with at least one concrete example, and **1–2 `check` blocks** at the end. Use a second check when it adds a distinct applied decision or tests a different important concept; do not add one merely to increase the count. The automated content test enforces the word-count range and check structure. Each module has at least one `exercise`.
* Practical exercises must result in something a learner can inspect: a worksheet, calculation, plan, draft, decision record, diagram, configured safeguard or other named artefact. Make the expected output and scope clear in the intro or tasks. Include an objective checkpoint where the subject allows it (a count, formula result, required fields, test, comparison or evidence standard); for judgement-based work, state what evidence the learner should use rather than pretending there is one correct answer. Tasks should build towards the stated output, be safe to complete independently, and avoid relying on an unexplained earlier screen, unavailable software or a particular country or provider. End with a reflection that asks the learner to evaluate evidence, a trade-off, a limitation or a next action—not merely say whether they enjoyed the task. Do not add arbitrary task counts or word minimums to make an exercise appear substantial.
* No walls of text: alternate paragraphs with a `callout`, `steps`, `table`, or `code` block.
* Be accurate. Do not invent statistics, laws, product features, prices or quotes. Prefer principles and
  verifiable facts. Where a tool's interface changes often, teach the idea, not exact menu paths.
* Curate references as learning destinations, not link-count fillers: prefer a specific official guide, course, standard or topic page over a product homepage, broad feed or sales landing page. The title and description must accurately identify what the linked page contains and explain how it supports this course. Recheck destinations when editing course content; a search result or successful domain response alone does not prove the exact resource is suitable.
* Cybersecurity: defensive recognition and protection only. No intrusion, exploitation, credential-attack,
  malware-building or evasion instructions.
* Knowledge-check ids: `<lessonId>-c1` (and `-c2`).
* Graphic Design Fundamentals knowledge-check explanations must use at least 20 words and explain the design principle behind the correct choice, not merely restate the answer.
* Career Launch & Professional Readiness has two distinct formative knowledge checks per lesson. Every explanation must use at least 20 words and explain the career or workplace reasoning behind the correct choice.
* Small Business & Entrepreneurship has two distinct, applied business-decision formative knowledge checks per lesson. Every explanation must use at least 20 words, and the second-check answer positions are balanced across four options.
* Data Analysis & Spreadsheet Skills has two distinct, applied spreadsheet-decision formative knowledge checks per lesson. Every explanation must use at least 20 words, and the second-check answer positions are balanced across four options.
* Cybersecurity & Digital Safety Fundamentals has two distinct, scenario-based formative knowledge checks per lesson. Every explanation must use at least 20 words and explain the security reasoning behind the correct choice. Across the second checks, correct-answer positions must be balanced across four options.
* Practical Artificial Intelligence & AI Productivity has two distinct, applied-decision formative knowledge checks per lesson. Every explanation must use at least 20 words, and the second-check answer positions are balanced across four options.
* Advanced Workplace Productivity & Digital Collaboration has two distinct applied workplace-decision checks per lesson. Every explanation must use at least 20 words, and second-check answer positions must remain reasonably balanced across all four options.
* Course 3 teaches with its public practice dataset `learning/assets/data/boztik-cafe-practice.csv`.

## Exam banks (Worker only)

`deliver/worker-api/src/learning/exams/<slug>.ts` exports `export const questions: ExamQuestion[]`
(see `src/learning/types.ts`). Each bank must contain at least **3 questions per module** (`module: "m01"` …), with unique ids. A course may draw a smaller balanced set per attempt (`questionsPerAttempt` in `rules.json`); every new attempt uses a cryptographically random seed to select questions across modules, randomise question order and shuffle answer options. Resuming an in-progress attempt must preserve its original question and option order. Keep correct answer positions varied. Build validation checks unique ids, valid module references, option indexes and a minimum of three questions per module.

Maintain a balanced mix by share of the full bank: **45–65% `single`**, **15–25% `scenario`**, **5–20% `multi`**, and **5–20% `truefalse`**. Scenario questions open with a short realistic situation; multi-select prompts say "Select all that apply" and have 2–3 correct answers from 4–5 options. The build rejects duplicate prompts, missing explanations, unsupported kinds, and banks outside these mix ranges.
Every question must be answerable from the specific module material and its objectives, unambiguous (one defensible answer set),
free of "all of the above" / "none of the above", with plausible distractors of similar length. A scenario must test a realistic decision from that subject, not a generic project or writing workflow.
Each explanation must teach why the correct answer is right and clarify the relevant subject-specific distinction; do not reuse generic explanations or template distractors across modules. Do not copy knowledge-check wording. Vary the position of correct options.


### Digital Marketing & Social Media Strategy formative assessments

Each of the 21 lessons contains two distinct formative knowledge checks. The second check is an applied, four-option single-choice decision with one correct answer and at least 20 words of explanatory feedback. Correct-answer positions are balanced across the course; the checks reinforce practical campaign planning, audience research, platform selection, accessible content, SEO, advertising decisions, measurement and conversion improvement.


### Project Management & Professional Coordination formative assessments

Each of the 24 lessons contains two distinct formative knowledge checks. The second check is an applied, four-option single-choice decision with one correct answer and at least 20 words of explanatory feedback. Correct-answer positions are evenly balanced across the four options. Scenarios reinforce project governance, objectives, scope control, estimating, dependencies, resources, risk, coordination, stakeholder communication, performance reporting and closure.


### Workplace Productivity applied judgement refinements

The hybrid-team meeting and AI-assisted reporting lessons use applied single-choice scenarios rather than binary true/false checks. The scenarios assess decision recording for absent colleagues and verification of AI-assisted figures against authoritative source records before release.


### Graphic Design Fundamentals formative assessments

Each of the 20 lessons contains two distinct formative checks. The second check is an applied, four-option single-choice design decision with one correct answer and at least 20 words of explanatory feedback. Correct-answer positions are evenly balanced. Scenarios cover audience and format, hierarchy, brief interpretation, ethical reference use, visual principles, typography, accessible colour, grids, responsive layouts, truthful image editing, licensing, identity systems, print production, portfolio ethics and professional handover.
