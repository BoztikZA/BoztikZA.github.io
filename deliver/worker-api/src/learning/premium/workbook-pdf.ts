// Boztik Learning Premium: workbook PDF renderer (A4 portrait, print-friendly, vector only, standard fonts).
// Input is a validated workbook source (see content-schema.ts). Output is a Uint8Array ready for private R2 storage.
// Standard fonts only support WinAnsi characters, so text is sanitised before drawing. Anything outside that set is
// replaced with "?" rather than failing the render, and the content check reports such characters beforehand.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

/** Accurate neutral wording for source notes in both draft and published workbooks. */
export const FURTHER_READING_INTRO = "These sources were reviewed during workbook preparation. Verify the current source before relying on it; web addresses and releases can change.";

export interface WorkbookSource {
  slug: string;
  title: string;
  subtitle: string;
  edition: string;
  intro: string[];
  howToUse: string[];
  chapters: { title: string; moduleId: string; objectives: string[]; blocks: Json[] }[];
  glossary: { term: string; definition: string }[];
  furtherReading: { id: string; title: string; provider: string; url: string; note: string }[];
}
type Json = Record<string, any>;

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 56;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BOTTOM = 60;
const TOP = PAGE_H - 64;

const INK = rgb(0.07, 0.09, 0.08);
const MUTED = rgb(0.36, 0.4, 0.38);
const RULE = rgb(0.75, 0.78, 0.76);
const HEAD_FILL = rgb(0.9, 0.95, 0.9);
const BOX_FILL = rgb(0.955, 0.965, 0.955);
const GREEN = rgb(0.255, 0.545, 0.063);
const TONE_COLOUR: Record<string, ReturnType<typeof rgb>> = {
  tip: rgb(0.255, 0.545, 0.063),
  key: rgb(0.2, 0.4, 0.65),
  warning: rgb(0.75, 0.42, 0.1),
  example: rgb(0.45, 0.3, 0.6),
};

/** Return true only when section content already occupies the current page. */
export function shouldStartSectionOnNewPage(currentY: number, topY: number): boolean {
  return currentY < topY;
}

/** Return true when an exercise block must move to a fresh page to remain together. */
export function shouldMoveExerciseToNewPage(currentY: number, requiredHeight: number, bottomY = BOTTOM): boolean {
  return currentY - requiredHeight < bottomY;
}

/** Reserve the actual vertical space consumed by the reflection paragraph and its three writing lines. */
export function estimateExerciseReflectionHeight(reflectionLineCount: number): number {
  if (!Number.isInteger(reflectionLineCount) || reflectionLineCount < 0) throw new Error("reflection_line_count_invalid");
  return reflectionLineCount > 0 ? reflectionLineCount * 14.2 + 6 + 3 * 18 : 0;
}

/** Keep a table caption, its header and the first data-row segment together. */
export function shouldMoveTableStartToNewPage(
  currentY: number,
  captionHeight: number,
  headerHeight: number,
  firstRowHeight: number,
  bottomY = BOTTOM,
): boolean {
  return currentY - captionHeight - headerHeight - firstRowHeight < bottomY;
}

/** Replace characters that WinAnsi cannot encode, so drawing never throws. */
export function sanitiseForPdf(text: string): string {
  const map: Record<string, string> = { "\u2018": "'", "\u2019": "'", "\u201C": '"', "\u201D": '"', "\u2022": "\u2022", "\u2013": "-", "\u2014": "-", "\u2026": "...", "\u2192": "->", "\u2264": "<=", "\u2265": ">=" };
  let out = "";
  for (const ch of text.replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1")) {
    const m = map[ch];
    if (m !== undefined) out += m;
    else {
      const code = ch.codePointAt(0) ?? 0;
      out += (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || ch === "\u2022" ? ch : code === 0x0a ? "\n" : "?";
    }
  }
  return out;
}

/** Break text into lines that fit maxWidth. Very long words are split by character. */
export function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const para of sanitiseForPdf(text).split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= maxWidth) { line = next; continue; }
      if (line) lines.push(line);
      if (font.widthOfTextAtSize(word, size) <= maxWidth) { line = word; continue; }
      let chunk = "";
      for (const ch of word) {
        if (font.widthOfTextAtSize(chunk + ch, size) > maxWidth && chunk) { lines.push(chunk); chunk = ch; }
        else chunk += ch;
      }
      line = chunk;
    }
    lines.push(line);
  }
  return lines;
}

export async function renderWorkbookPdf(w: WorkbookSource, metadataDate: Date = new Date()): Promise<Uint8Array> {
  if (!(metadataDate instanceof Date) || !Number.isFinite(metadataDate.getTime())) {
    throw new Error("workbook_pdf_metadata_date_invalid");
  }
  const doc = await PDFDocument.create();
  // Explicit metadata timestamps make offline release renders reproducible when
  // the caller supplies SOURCE_DATE_EPOCH; Worker personalisation keeps its normal current date.
  doc.setCreationDate(metadataDate);
  doc.setModificationDate(metadataDate);
  doc.setTitle(sanitiseForPdf(w.title));
  doc.setAuthor("Boztik Learning");
  doc.setSubject(sanitiseForPdf(w.subtitle));
  doc.setProducer("Boztik Learning Premium");
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);

  let page: PDFPage = doc.addPage([PAGE_W, PAGE_H]);
  let y = TOP;
  const pages: PDFPage[] = [page];
  const running = sanitiseForPdf(w.title);

  const newPage = () => {
    page = doc.addPage([PAGE_W, PAGE_H]);
    pages.push(page);
    y = TOP;
    page.drawText(running, { x: MARGIN, y: PAGE_H - 36, size: 8, font: regular, color: MUTED });
    page.drawLine({ start: { x: MARGIN, y: PAGE_H - 42 }, end: { x: PAGE_W - MARGIN, y: PAGE_H - 42 }, thickness: 0.5, color: RULE });
  };
  const need = (h: number) => { if (y - h < BOTTOM) newPage(); };
  const gap = (h: number) => { y -= h; };
  // Reuse a pristine page if the preceding block already advanced to it.
  const startSectionPage = () => { if (shouldStartSectionOnNewPage(y, TOP)) newPage(); };

  const paragraph = (text: string, size = 10.5, font = regular, colour = INK, indent = 0) => {
    const lines = wrapText(text, font, size, CONTENT_W - indent);
    const lh = size * 1.42;
    for (const line of lines) {
      need(lh);
      page.drawText(line, { x: MARGIN + indent, y: y - size, size, font, color: colour });
      y -= lh;
    }
    gap(6);
  };

  const heading = (text: string, size = 13) => {
    // Keep a heading with at least a little of the content that follows it.
    need(size * 2.2 + 48);
    gap(6);
    page.drawText(sanitiseForPdf(text), { x: MARGIN, y: y - size, size, font: bold, color: INK });
    y -= size * 1.6;
  };

  const callout = (tone: string, title: string, text: string) => {
    const colour = TONE_COLOUR[tone] ?? GREEN;
    const lines = wrapText(text, regular, 10, CONTENT_W - 24);
    let offset = 0;
    let continued = false;
    while (offset < lines.length || (!lines.length && !continued)) {
      // Bound the heading so malformed metadata cannot create an unrenderable title-only panel.
      const safeTitle = sanitiseForPdf(title).slice(0, 240);
      const label = `${tone.toUpperCase()}: ${safeTitle}${continued ? " (continued)" : ""}`;
      const titleLines = wrapText(label, bold, 9.5, CONTENT_W - 28);
      const headerHeight = Math.max(18, titleLines.length * 12);
      // Include the trailing panel gap in the page-fit calculation as well as the box itself.
      const availableLines = Math.floor((y - BOTTOM - headerHeight - 30) / 13.5);
      if (availableLines < 1) {
        newPage();
        continued = true;
        continue;
      }
      const count = Math.min(lines.length - offset, availableLines);
      const chunk = lines.slice(offset, offset + count);
      const h = headerHeight + 10 + chunk.length * 13.5 + 10;
      const top = y;
      page.drawRectangle({ x: MARGIN, y: top - h, width: CONTENT_W, height: h, color: BOX_FILL, borderColor: RULE, borderWidth: 0.5 });
      page.drawRectangle({ x: MARGIN, y: top - h, width: 4, height: h, color: colour });
      titleLines.forEach((line, i) => page.drawText(line, { x: MARGIN + 14, y: top - 15 - i * 12, size: 9.5, font: bold, color: colour }));
      let cy = top - headerHeight - 8;
      for (const line of chunk) { page.drawText(line, { x: MARGIN + 14, y: cy, size: 10, font: regular, color: INK }); cy -= 13.5; }
      y = top - h - 10;
      offset += count;
      if (offset < lines.length) { newPage(); continued = true; }
      else break;
    }
  };

  const table = (headers: string[], rows: string[][], caption?: string) => {
    const colCount = headers.length;
    const size = 9;
    // Each column is at least as wide as its longest word, so short words never break mid-word.
    // The remaining width is shared in proportion to text length.
    const cellsByCol = headers.map((h, i) => [h, ...rows.map((r) => r[i] ?? "")].map((t) => sanitiseForPdf(t)));
    const minWidths = cellsByCol.map((cells) => Math.max(...cells.flatMap((t) => t.split(/\s+/)).map((w) => regular.widthOfTextAtSize(w, size) + 14)));
    const weights = cellsByCol.map((cells) => Math.max(8, ...cells.map((t) => t.length)));
    const minTotal = minWidths.reduce((a, b) => a + b, 0);
    const spare = Math.max(0, CONTENT_W - minTotal);
    const weightTotal = weights.reduce((a, b) => a + b, 0);
    const widths = minTotal >= CONTENT_W
      ? minWidths.map((m) => (m * CONTENT_W) / minTotal)
      : minWidths.map((m, i) => m + (spare * (weights[i] ?? 0)) / weightTotal);
    const lh = 11.5;
    const maxLinesPerPage = Math.max(1, Math.floor((TOP - BOTTOM - 20) / lh));
    const headerLines = Math.max(1, ...headers.map((cell, i) => wrapText(cell, bold, size, (widths[i] ?? 0) - 10).length));
    const headerHeight = headerLines * lh + 10;
    const firstRowLines = rows.length
      ? Math.max(1, ...rows[0]!.map((cell, i) => wrapText(cell ?? "", regular, size, (widths[i] ?? 0) - 10).length))
      : 0;
    const firstRowChunkLines = firstRowLines
      ? Math.max(1, Math.min(firstRowLines, maxLinesPerPage - headerLines))
      : 0;
    const firstRowHeight = firstRowChunkLines * lh + (firstRowLines ? 10 : 0);
    const captionHeight = caption
      ? wrapText(caption, bold, 9, CONTENT_W).length * 9 * 1.42 + 6
      : 0;

    // Preflight the complete table start, not just its header row. Otherwise a
    // header can fit at the bottom of a page while the first data row moves to
    // the next page, leaving a stranded header behind.
    if (shouldMoveTableStartToNewPage(y, captionHeight, headerHeight, firstRowHeight)) newPage();
    if (caption) paragraph(caption, 9, bold, MUTED);

    const drawRow = (cells: string[], isHead: boolean) => {
      const wrapped = cells.map((c, i) => wrapText(c ?? "", isHead ? bold : regular, size, (widths[i] ?? 0) - 10));
      const rowLines = Math.max(1, ...wrapped.map((l) => l.length));
      // Keep ordinary rows together. Split exceptionally tall rows into aligned
      // continuation segments so a single long cell cannot draw below the footer.
      // Reserve padding for both the data row and a repeated header on continuation pages.
      const headerLinesForRow = isHead ? 0 : headerLines;
      const chunkSize = Math.max(1, Math.min(rowLines, maxLinesPerPage - headerLinesForRow));
      let offset = 0;
      while (offset < rowLines) {
        const count = Math.min(chunkSize, rowLines - offset);
        const h = count * lh + 10;
        const previousPage = page;
        need(h);
        // If a normal row moves to a fresh page, repeat the table headings.
        if (!isHead && page !== previousPage) drawRow(headers, true);
        let x = MARGIN;
        page.drawRectangle({ x: MARGIN, y: y - h, width: CONTENT_W, height: h, color: isHead ? HEAD_FILL : undefined, borderColor: RULE, borderWidth: 0.5 });
        for (let i = 0; i < colCount; i++) {
          (wrapped[i] ?? []).slice(offset, offset + count).forEach((line, li) => page.drawText(line, { x: x + 5, y: y - 12 - li * lh, size, font: isHead ? bold : regular, color: INK }));
          x += widths[i] ?? 0;
        }
        y -= h;
        offset += count;
        if (offset < rowLines) {
          newPage();
          if (!isHead) drawRow(headers, true);
        }
      }
    };
    drawRow(headers, true);
    for (const r of rows) drawRow(r, false);
    gap(10);
  };

  const code = (label: string, text: string) => {
    paragraph(label, 9, bold, MUTED);
    const lines = sanitiseForPdf(text).split("\n");
    for (const line of lines) {
      const wrapped = wrapText(line || " ", mono, 8.5, CONTENT_W - 16);
      for (const wl of wrapped) {
        need(12);
        page.drawRectangle({ x: MARGIN, y: y - 12, width: CONTENT_W, height: 12, color: BOX_FILL });
        page.drawText(wl, { x: MARGIN + 8, y: y - 9, size: 8.5, font: mono, color: INK });
        y -= 12;
      }
    }
    gap(8);
  };

  const writingLine = (label: string) => {
    need(34);
    if (label) paragraph(label, 10);
    need(24);
    page.drawLine({ start: { x: MARGIN + 14, y: y - 4 }, end: { x: PAGE_W - MARGIN, y: y - 4 }, thickness: 0.5, color: RULE });
    gap(18);
  };

  const exercise = (b: Json) => {
    // Tasks ending in a blank ("Label: ____") become a prompt followed by a writing line.
    const prompts = (b.tasks as string[]).map((task) => {
      const prompt = task.replace(/[:\s]*_{3,}\s*$/, "").trim();
      return `[  ]  ${prompt}`;
    });
    const writingLineHeight = (label: string) =>
      label ? wrapText(label, regular, 10, CONTENT_W).length * 14.2 + 24 : 18;
    const reflectionText = b.reflection ? `Reflection: ${b.reflection}` : "";
    const reflectionLines = reflectionText ? wrapText(reflectionText, bold, 10, CONTENT_W).length : 0;
    // paragraph() consumes 14.2pt per line plus a 6pt gap; each writingLine
    // consumes an 18pt gap. The final 24pt reserve satisfies its last fit check.
    const reflectionHeight = reflectionLines ? reflectionLines * 14.2 + 6 + 3 * 18 + 24 : 0;
    const introHeight = wrapText(b.intro, regular, 10, CONTENT_W).length * 14.2 + 6;
    const taskHeight = prompts.reduce((total, prompt) => total + writingLineHeight(prompt), 0);
    const fullHeight = 30 + introHeight + taskHeight + (reflectionText ? reflectionHeight : 24) + 60 + 4;

    // Prefer keeping a complete worksheet on one page whenever it fits.
    // For larger exercises, keep the final two prompts and reflection together.
    if (fullHeight <= TOP - BOTTOM && shouldMoveExerciseToNewPage(y, fullHeight)) {
      newPage();
    } else {
      const tailPrompts = prompts.slice(Math.max(0, prompts.length - 2));
      const tailHeight = tailPrompts.reduce((total, prompt) => total + writingLineHeight(prompt), 0) +
        (reflectionText ? reflectionHeight : 24);
      if (tailHeight > 0 && tailHeight <= TOP - BOTTOM && shouldMoveExerciseToNewPage(y, tailHeight)) newPage();
    }

    need(60);
    page.drawRectangle({ x: MARGIN, y: y - 22, width: CONTENT_W, height: 22, color: HEAD_FILL });
    page.drawText(sanitiseForPdf(`Worksheet: ${b.title}`), { x: MARGIN + 8, y: y - 15, size: 10, font: bold, color: INK });
    y -= 30;
    paragraph(b.intro, 10);
    for (const prompt of prompts) writingLine(prompt);
    if (reflectionText) {
      need(reflectionHeight);
      paragraph(reflectionText, 10, bold, MUTED);
      for (let i = 0; i < 3; i++) writingLine("");
    }
    gap(4);
  };

  const steps = (b: Json) => {
    paragraph(b.title, 11, bold);
    (b.items as Json[]).forEach((item, i) => {
      paragraph(`${i + 1}. ${item.title}. ${item.text}`, 10, regular, INK, 10);
    });
  };

  const diagram = (b: Json) => {
    const labels = (b.steps as string[]).map((s) => sanitiseForPdf(s));
    paragraph(b.caption, 9, bold, MUTED);
    const boxW = 280;
    labels.forEach((label, i) => {
      const lines = wrapText(label, bold, 10, boxW - 20);
      const h = lines.length * 13 + 14;
      need(h + 16);
      const x = (PAGE_W - boxW) / 2;
      page.drawRectangle({ x, y: y - h, width: boxW, height: h, color: HEAD_FILL, borderColor: GREEN, borderWidth: 0.8 });
      lines.forEach((line, li) => page.drawText(line, { x: x + 10, y: y - 14 - li * 13, size: 10, font: bold, color: INK }));
      y -= h;
      if (i < labels.length - 1) {
        need(16);
        page.drawText("v", { x: PAGE_W / 2 - 4, y: y - 12, size: 10, font: bold, color: GREEN });
        y -= 16;
      }
    });
    gap(8);
  };

  const renderBlock = (b: Json) => {
    switch (b.type) {
      case "p": return paragraph(b.text);
      case "h": return heading(b.text, 11.5);
      case "list": return (b.items as string[]).forEach((item, i) => paragraph(`${b.ordered ? `${i + 1}.` : "\u2022"}  ${item}`, 10.5, regular, INK, 12));
      case "callout": return callout(b.tone, b.title, b.text);
      case "steps": return steps(b);
      case "table": return table(b.headers, b.rows, b.caption);
      case "code": return code(b.label, b.text);
      case "exercise": return exercise(b);
      case "diagram": return diagram(b);
      default: throw new Error(`Unsupported workbook block type: ${b.type}`);
    }
  };

  // Cover page
  page.drawRectangle({ x: 0, y: PAGE_H - 210, width: PAGE_W, height: 210, color: rgb(0.02, 0.03, 0.024) });
  page.drawText("BOZTIK LEARNING PREMIUM", { x: MARGIN, y: PAGE_H - 70, size: 10, font: bold, color: rgb(0.557, 1, 0.239) });
  const titleLines = wrapText(w.title, bold, 24, CONTENT_W);
  titleLines.forEach((line, i) => page.drawText(line, { x: MARGIN, y: PAGE_H - 110 - i * 30, size: 24, font: bold, color: rgb(1, 1, 1) }));
  y = PAGE_H - 250;
  for (const line of wrapText(w.subtitle, regular, 13, CONTENT_W)) { page.drawText(line, { x: MARGIN, y, size: 13, font: regular, color: INK }); y -= 18; }
  y -= 14;
  paragraph(`Workbook edition ${w.edition}`, 10, bold, MUTED);
  y -= 10;
  paragraph("This workbook is for the enrolled learner's personal study. Do not share or redistribute it. Lab and client work must follow the authorisation rules taught in the course.", 10, regular, MUTED);
  paragraph("Boztik courses are not formally accredited and do not guarantee employment or any income outcome.", 10, regular, MUTED);

  newPage();
  heading("Introduction", 16);
  w.intro.forEach((p) => paragraph(p));
  heading("How to use this workbook", 13);
  w.howToUse.forEach((p) => paragraph(`\u2022  ${p}`, 10.5, regular, INK, 12));

  for (const ch of w.chapters) {
    startSectionPage();
    paragraph(`Module ${ch.moduleId.replace("m", "")}`, 9, bold, GREEN);
    heading(ch.title, 17);
    heading("Objectives", 11.5);
    ch.objectives.forEach((o) => paragraph(`\u2022  ${o}`, 10.5, regular, INK, 12));
    for (const b of ch.blocks) renderBlock(b);
  }

  startSectionPage();
  heading("Glossary", 16);
  table(["Term", "Meaning"], w.glossary.map((g) => [g.term, g.definition]));

  startSectionPage();
  heading("Further reading", 16);
  paragraph(FURTHER_READING_INTRO, 9.5, regular, MUTED);
  for (const r of w.furtherReading) {
    paragraph(sanitiseForPdf(`[${r.id}] ${r.title}`), 10.5, bold);
    paragraph(`${r.provider}. ${r.url}`, 9.5, regular, MUTED, 10);
    paragraph(r.note, 10, regular, INK, 10);
  }

  // Footer with page numbers, written after all pages exist.
  const total = pages.length;
  pages.forEach((p, i) => {
    if (i === 0) return;
    p.drawText(`Page ${i + 1} of ${total}`, { x: PAGE_W - MARGIN - 60, y: 30, size: 8, font: regular, color: MUTED });
    p.drawText("Boztik Learning Premium", { x: MARGIN, y: 30, size: 8, font: regular, color: MUTED });
  });

  return doc.save({ useObjectStreams: true });
}


/** Upper bound for dynamic per-learner PDF processing in the Worker. */
export const MAX_PERSONALIZED_WORKBOOK_BYTES = 10 * 1024 * 1024;

export interface WorkbookPersonalisation {
  courseTitle: string;
  learnerName: string;
  learnerCode: string;
}

/**
 * Prepends a private learner-copy page to the verified master workbook.
 * The master remains unchanged in R2; the personalised bytes exist only for this response.
 */
export async function personaliseWorkbookPdf(masterBytes: Uint8Array, details: WorkbookPersonalisation): Promise<Uint8Array> {
  if (!(masterBytes instanceof Uint8Array) || masterBytes.byteLength < 8 || masterBytes.byteLength > MAX_PERSONALIZED_WORKBOOK_BYTES) {
    throw new Error("workbook_size_invalid");
  }
  const learnerName = sanitiseForPdf(details.learnerName.trim().slice(0, 80));
  const learnerCode = details.learnerCode.replace(/[^A-Za-z0-9-]/g, "").slice(0, 32);
  const courseTitle = sanitiseForPdf(details.courseTitle.trim().slice(0, 120));
  if (!learnerName || !learnerCode || !courseTitle) throw new Error("workbook_personalisation_invalid");

  const doc = await PDFDocument.load(masterBytes, { updateMetadata: false });
  if (doc.getPageCount() < 1 || doc.getPageCount() > 120) throw new Error("workbook_page_count_invalid");
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.insertPage(0, [PAGE_W, PAGE_H]);

  page.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: PAGE_H, color: rgb(0.985, 0.99, 0.985) });
  page.drawRectangle({ x: 0, y: PAGE_H - 245, width: PAGE_W, height: 245, color: rgb(0.025, 0.04, 0.03) });
  page.drawRectangle({ x: 0, y: PAGE_H - 249, width: PAGE_W, height: 4, color: rgb(0.557, 1, 0.239) });
  page.drawText("BOZTIK LEARNING PREMIUM", { x: MARGIN, y: PAGE_H - 66, size: 10, font: bold, color: rgb(0.557, 1, 0.239) });
  page.drawText("PERSONALISED LEARNER COPY", { x: MARGIN, y: PAGE_H - 112, size: 11, font: bold, color: rgb(0.82, 0.9, 0.84) });

  let y = PAGE_H - 160;
  for (const line of wrapText(courseTitle, bold, 23, CONTENT_W)) {
    page.drawText(line, { x: MARGIN, y, size: 23, font: bold, color: rgb(1, 1, 1) });
    y -= 29;
  }

  y = PAGE_H - 315;
  page.drawText("PREPARED FOR", { x: MARGIN, y, size: 9, font: bold, color: GREEN });
  y -= 34;
  for (const line of wrapText(learnerName, bold, 19, CONTENT_W)) {
    page.drawText(line, { x: MARGIN, y, size: 19, font: bold, color: INK });
    y -= 25;
  }
  y -= 22;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 0.8, color: RULE });
  y -= 28;
  page.drawText("UNIQUE LEARNER CODE", { x: MARGIN, y, size: 9, font: bold, color: MUTED });
  y -= 24;
  page.drawText(learnerCode, { x: MARGIN, y, size: 15, font: bold, color: INK });

  y -= 62;
  const note = [
    "This personalised copy is issued for the named learner's individual study and includes the published course workbook that follows.",
    "Your learner code identifies your learning profile. It is not a password, sign-in link or proof of payment.",
    "Your course access is governed by your Boztik Learning account and entitlement. Do not share or redistribute this workbook.",
  ];
  for (const paragraphText of note) {
    for (const line of wrapText(paragraphText, regular, 10, CONTENT_W)) {
      page.drawText(line, { x: MARGIN, y, size: 10, font: regular, color: MUTED });
      y -= 15;
    }
    y -= 9;
  }
  page.drawText("The original course workbook begins on the next page.", { x: MARGIN, y: 82, size: 9, font: bold, color: GREEN });

  doc.setTitle(`${courseTitle} | Personal Learner Workbook`);
  doc.setAuthor("Boztik Learning");
  doc.setSubject(`Prepared for ${learnerName} · Learner code ${learnerCode}`);
  doc.setProducer("Boztik Learning Premium");
  return doc.save({ useObjectStreams: true });
}
