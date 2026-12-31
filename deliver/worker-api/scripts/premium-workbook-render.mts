// Renders a validated Premium workbook source to PDF. Offline only: nothing is uploaded.
//   npx tsx scripts/premium-workbook-render.mts <workbook.json> <out.pdf> [course.json]
// The course file is optional. When given, module ids are checked against it, as the content check does.
// Exit code 1 if validation fails or the PDF cannot be written.
import { readFileSync, writeFileSync } from "node:fs";
import { renderWorkbookPdf, type WorkbookSource } from "../src/learning/premium/workbook-pdf.ts";
import { courseModuleIds, validateWorkbookContent } from "../src/learning/premium/content-schema.ts";

const [workbookPath, outPath, coursePath] = process.argv.slice(2);
if (!workbookPath || !outPath) {
  console.error("usage: premium-workbook-render.mts <workbook.json> <out.pdf> [course.json]");
  process.exit(2);
}
const source = JSON.parse(readFileSync(workbookPath, "utf8"));
const moduleIds = coursePath ? courseModuleIds(JSON.parse(readFileSync(coursePath, "utf8"))) : ["m01", "m02", "m03", "m04"];
const errors = validateWorkbookContent(source, moduleIds, source.slug);
if (errors.length) {
  console.error("workbook FAIL");
  errors.forEach((e) => console.error("   - " + e));
  process.exit(1);
}
const sourceDateEpoch = process.env.SOURCE_DATE_EPOCH;
let metadataDate = new Date();
if (sourceDateEpoch !== undefined) {
  if (!/^\\d+$/.test(sourceDateEpoch)) throw new Error("SOURCE_DATE_EPOCH must be a non-negative Unix timestamp in seconds.");
  metadataDate = new Date(Number(sourceDateEpoch) * 1000);
  if (!Number.isFinite(metadataDate.getTime())) throw new Error("SOURCE_DATE_EPOCH is outside the supported date range.");
}
const pdf = await renderWorkbookPdf(source as WorkbookSource, metadataDate);
writeFileSync(outPath, pdf);
console.log(`wrote ${outPath} (${pdf.byteLength} bytes)`);
