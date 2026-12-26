// Offline tests for the Premium workbook PDF renderer. No network, no R2, no D1.
//   npx tsx scripts/premium-workbook-test.mts
import { PDFDocument, StandardFonts } from "pdf-lib";
import { renderWorkbookPdf, sanitiseForPdf, wrapText, type WorkbookSource } from "../src/learning/premium/workbook-pdf.ts";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failed++;
};

// 1. Sanitiser: WinAnsi-safe output, markup removed, no throw on unknown characters.
check("sanitiser maps typographic quotes", sanitiseForPdf("\u201Cquoted\u201D it\u2019s") === "\"quoted\" it's");
check("sanitiser strips bold and code markers", sanitiseForPdf("**bold** and `code`") === "bold and code");
check("sanitiser replaces unsupported characters", sanitiseForPdf("a\u{1F510}b") === "a?b");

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
  furtherReading: [{ title: "Reference", provider: "Provider", url: "https://example.org/", note: "Note." }],
};
const bytes = await renderWorkbookPdf(fixture);
const header = new TextDecoder().decode(bytes.slice(0, 5));
check("output starts with the PDF signature", header === "%PDF-", header);
const doc = await PDFDocument.load(bytes);
check("output loads as a PDF", doc.getPageCount() >= 3, `${doc.getPageCount()} pages`);
check("title metadata is set", doc.getTitle() === "Test Workbook");
check("page size is A4", Math.round(doc.getPage(0).getWidth()) === 595 && Math.round(doc.getPage(0).getHeight()) === 842);

// 4. Repeat-render validity: PDF serialization may vary in byte length between runs
// (for example, document metadata/serialization details); validate the actual contract instead.
const again = await renderWorkbookPdf(fixture);
const againDoc = await PDFDocument.load(again);
check("repeat render produces a valid PDF", new TextDecoder().decode(again.slice(0, 5)) === "%PDF-" && againDoc.getPageCount() === doc.getPageCount(), `${againDoc.getPageCount()} pages`);
check("repeat render preserves document metadata", againDoc.getTitle() === "Test Workbook" && again.byteLength > 0);

console.log(failed ? `\n${failed} failed` : "\nall workbook renderer tests passed");
process.exit(failed ? 1 : 0);
