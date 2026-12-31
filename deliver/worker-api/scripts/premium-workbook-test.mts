// Offline tests for the Premium workbook PDF renderer. No network, no R2, no D1.
//   npx tsx scripts/premium-workbook-test.mts
import { PDFDocument, StandardFonts } from "pdf-lib";
import { FURTHER_READING_INTRO, MAX_PERSONALIZED_WORKBOOK_BYTES, estimateExerciseReflectionHeight, personaliseWorkbookPdf, renderWorkbookPdf, sanitiseForPdf, shouldMoveExerciseToNewPage, shouldMoveTableStartToNewPage, shouldStartSectionOnNewPage, wrapText, type WorkbookSource } from "../src/learning/premium/workbook-pdf.ts";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failed++;
};

// 1. Sanitiser: WinAnsi-safe output, markup removed, no throw on unknown characters.
check("sanitiser maps typographic quotes", sanitiseForPdf("\u201Cquoted\u201D it\u2019s") === "\"quoted\" it's");
check("sanitiser strips bold and code markers", sanitiseForPdf("**bold** and `code`") === "bold and code");
check("sanitiser replaces unsupported characters", sanitiseForPdf("a\u{1F510}b") === "a?b");
check("section start reuses an already fresh page", !shouldStartSectionOnNewPage(777, 777));
check("section start creates a page after content", shouldStartSectionOnNewPage(776, 777));
check("exercise block moves when the remaining page space is insufficient", shouldMoveExerciseToNewPage(180, 150, 60));
check("exercise block stays when all prompts and reflection fit", !shouldMoveExerciseToNewPage(260, 150, 60));
check("one-line reflection reserves all three writing lines", estimateExerciseReflectionHeight(1) === 74.2);
check("multi-line reflection reserves each text line and all writing lines", estimateExerciseReflectionHeight(3) === 102.6);
check("missing reflection reserves no reflection space", estimateExerciseReflectionHeight(0) === 0);
check("reflection height rejects invalid line counts", (() => { try { estimateExerciseReflectionHeight(-1); return false; } catch { return true; } })());
check("further-reading wording does not claim publication", FURTHER_READING_INTRO.includes("during workbook preparation") && !FURTHER_READING_INTRO.includes("when the course was published"));
check("table moves when its header fits but the first data row would not", shouldMoveTableStartToNewPage(100, 0, 20, 21, 60));
check("table caption moves with its header and first data row", shouldMoveTableStartToNewPage(100, 12, 20, 21, 60));
check("table start stays when caption, header and first data row fit", !shouldMoveTableStartToNewPage(130, 12, 20, 21, 60));

// 2. Wrapping: long words are split rather than overflowing.
const font = await PDFDocument.create().then((d) => d.embedFont(StandardFonts.Helvetica));
const wrapped = wrapText("supercalifragilisticexpialidocious_".repeat(4), font, 10, 120);
check("long unbroken word is split across lines", wrapped.length > 1 && wrapped.every((l) => font.widthOfTextAtSize(l, 10) <= 120 + 0.01));

// 3. Full render: a minimal workbook produces a valid multi-page PDF with its metadata.
const fixture: WorkbookSource = {
  slug: "test-course",
  title: "Test Workbook",
  subtitle: "Fixture for renderer tests",
  edition: "1.0",
  intro: ["First intro paragraph.", "Second intro paragraph."],
  howToUse: ["Step one.", "Step two.", "Step three."],
  chapters: [
    {
      title: "Chapter 1: Fixture",
      moduleId: "m01",
      objectives: ["Objective one", "Objective two", "Objective three"],
      blocks: [
        { type: "p", text: "Body text. ".repeat(60) },
        { type: "h", text: "A heading" },
        { type: "callout", tone: "warning", title: "Careful", text: "Warning text." },
        { type: "table", caption: "A table", headers: ["Col A", "Col B"], rows: [["one", "two"], ["three", "four"]] },
        { type: "code", label: "A command", text: "echo one\necho two" },
        { type: "steps", title: "Steps", items: [{ title: "First", text: "Do this." }, { title: "Second", text: "Do that." }, { title: "Third", text: "Finish." }] },
        { type: "diagram", caption: "A flow", steps: ["Start", "Middle", "End"] },
        { type: "exercise", title: "Worksheet", intro: "Complete the tasks.", tasks: ["Name: ____________________", "Describe the result"], reflection: "What did you learn?" },
      ],
    },
  ],
  glossary: [{ term: "Term", definition: "Definition." }],
  furtherReading: [{ id: "R1", title: "Reference", provider: "Provider", url: "https://example.org/", note: "Note." }],
};
const bytes = await renderWorkbookPdf(fixture);
const header = new TextDecoder().decode(bytes.slice(0, 5));
check("output starts with the PDF signature", header === "%PDF-", header);
const doc = await PDFDocument.load(bytes);
check("output loads as a PDF", doc.getPageCount() >= 3, `${doc.getPageCount()} pages`);
check("title metadata is set", doc.getTitle() === "Test Workbook");
check("page size is A4", Math.round(doc.getPage(0).getWidth()) === 595 && Math.round(doc.getPage(0).getHeight()) === 842);

// 3a. Oversized content must paginate through the real renderer rather than
// relying on a capped preflight height while drawing beyond the page boundary.
const oversizedFixture: WorkbookSource = {
  ...fixture,
  chapters: [{
    ...fixture.chapters[0]!,
    blocks: [
      { type: "callout", tone: "warning", title: "Long callout pagination", text: "Callout content. ".repeat(1200) },
      { type: "table", caption: "Long table row pagination", headers: ["Field", "Details"], rows: [["Long row", "cellword ".repeat(2500)]] },
    ],
  }],
};
const oversizedBytes = await renderWorkbookPdf(oversizedFixture);
const oversizedDoc = await PDFDocument.load(oversizedBytes);
check("oversized callout and table row render as a valid multi-page PDF", oversizedDoc.getPageCount() >= 8, `${oversizedDoc.getPageCount()} pages`);

// 4. Repeat-render validity and deterministic release-mode serialization.
const again = await renderWorkbookPdf(fixture);
const againDoc = await PDFDocument.load(again);
check("repeat render produces a valid PDF", new TextDecoder().decode(again.slice(0, 5)) === "%PDF-" && againDoc.getPageCount() === doc.getPageCount(), againDoc.getPageCount() + " pages");
check("repeat render preserves document metadata", againDoc.getTitle() === "Test Workbook" && again.byteLength > 0);
const fixedDate = new Date("2026-12-31T00:00:00.000Z");
const deterministicA = await renderWorkbookPdf(fixture, fixedDate);
const deterministicB = await renderWorkbookPdf(fixture, fixedDate);
check("fixed metadata date produces byte-identical PDF renders", Buffer.compare(Buffer.from(deterministicA), Buffer.from(deterministicB)) === 0);
check("invalid deterministic metadata date is rejected", await renderWorkbookPdf(fixture, new Date(Number.NaN)).then(() => false).catch(() => true));



// 5. Personalised learner copy: a separate first page is added without changing the private master.
const personalised = await personaliseWorkbookPdf(bytes, {
  courseTitle: "Test Workbook",
  learnerName: "Alex Example",
  learnerCode: "LN-ABC23456",
});
const personalisedDoc = await PDFDocument.load(personalised);
check("personalised copy prepends one A4 learner page", personalisedDoc.getPageCount() === doc.getPageCount() + 1);
check("personalised copy identifies the learner in PDF metadata", personalisedDoc.getSubject() === "Prepared for Alex Example · Learner code LN-ABC23456");
check("personalised copy has a distinct title", personalisedDoc.getTitle() === "Test Workbook | Personal Learner Workbook");
check("personalised copy keeps the original workbook pages", personalisedDoc.getPage(1).getWidth() === doc.getPage(0).getWidth() && personalisedDoc.getPage(1).getHeight() === doc.getPage(0).getHeight());
check("personalisation rejects malformed PDF input", await personaliseWorkbookPdf(new TextEncoder().encode("not a PDF"), { courseTitle: "Test", learnerName: "Alex Example", learnerCode: "LN-ABC23456" }).then(() => false).catch(() => true));
check("personalisation enforces the Worker processing size limit", MAX_PERSONALIZED_WORKBOOK_BYTES === 10 * 1024 * 1024);

console.log(failed ? `\n${failed} failed` : "\nall workbook renderer tests passed");
process.exit(failed ? 1 : 0);
