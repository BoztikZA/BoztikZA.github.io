// A4 client-facing Spotlight performance report. Vector drawing with the standard PDF fonts; the logo is optional.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { percent, reportNotes, reportSummary, type SpotlightReport } from "./spotlight-report";

const W = 595.28, H = 841.89, M = 44;
const DARK = rgb(0.02, 0.031, 0.024), NEON = rgb(0.557, 1, 0.239), DEEP = rgb(0.255, 0.545, 0.063);
const INK = rgb(0.07, 0.11, 0.08), MUTED = rgb(0.36, 0.41, 0.37), LINE = rgb(0.85, 0.88, 0.84), CARD = rgb(0.955, 0.972, 0.945), WHITE = rgb(1, 1, 1);
const SOURCE_NAMES: Record<string, string> = { direct: "Direct or unknown", directory: "Spotlight directory", featured: "Featured placement", search: "Search engines", social: "Social platforms", other: "Other websites" };

/** The standard fonts only encode Windows-1252: map common punctuation and replace anything else, never throw. */
export function pdfText(value: string): string {
  return String(value ?? "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/…/g, "...")
    .replace(/\s+/g, " ").replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");
}

/** Groups daily rows into at most `max` equal buckets so long periods stay readable. */
export function bucketSeries(series: SpotlightReport["series"], max = 31) {
  const size = Math.max(1, Math.ceil(series.length / max));
  const out: Array<{ from: string; to: string; days: number; views: number; clicks: number }> = [];
  for (let i = 0; i < series.length; i += size) {
    const group = series.slice(i, i + size);
    out.push({ from: group[0]!.day, to: group[group.length - 1]!.day, days: group.length, views: group.reduce((n, d) => n + d.views, 0), clicks: group.reduce((n, d) => n + d.outbound_clicks, 0) });
  }
  return out;
}

export async function renderReportPdf(r: SpotlightReport, logo?: Uint8Array | null): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const name = pdfText(r.profile.display_name);
  pdf.setTitle(`Boztik Spotlight performance report - ${name}`);
  pdf.setAuthor("Boztik Spotlight");
  pdf.setCreator("Boztik Command Centre");
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let image: PDFImage | null = null;
  if (logo?.length) { try { image = await pdf.embedPng(logo); } catch { image = null; } }

  let page!: PDFPage;
  let y = 0;
  const text = (s: string, x: number, at: number, size = 9.5, font: PDFFont = regular, color = INK) => page.drawText(pdfText(s), { x, y: at, size, font, color });
  const fit = (s: string, size: number, font: PDFFont, width: number) => {
    let out = pdfText(s);
    if (font.widthOfTextAtSize(out, size) <= width) return out;
    while (out.length > 1 && font.widthOfTextAtSize(out + "...", size) > width) out = out.slice(0, -1);
    return out + "...";
  };
  const newPage = () => { page = pdf.addPage([W, H]); y = H - M; };
  const need = (height: number) => { if (y - height < M + 20) newPage(); };
  const paragraph = (s: string, size = 9.5, color = INK, indent = 0) => {
    const words = pdfText(s).split(" ");
    let line = "";
    const flush = () => { need(size + 5); text(line, M + indent, y - size, size, regular, color); y -= size + 4.5; line = ""; };
    for (const word of words) {
      const next = line ? line + " " + word : word;
      if (line && regular.widthOfTextAtSize(next, size) > W - 2 * M - indent) { flush(); line = word; } else line = next;
    }
    if (line) flush();
  };
  const heading = (s: string) => { need(60); y -= 12; text(s.toUpperCase(), M, y - 9, 9, bold, DEEP); y -= 15; page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: LINE }); y -= 8; };
  const table = (rows: Array<[string, number]>) => {
    for (const [label, value] of rows) {
      need(17);
      text(fit(label, 9.5, regular, 380), M, y - 11, 9.5);
      const v = value.toLocaleString("en-US");
      text(v, W - M - bold.widthOfTextAtSize(v, 9.5), y - 11, 9.5, bold);
      y -= 17;
      page.drawLine({ start: { x: M, y: y + 1 }, end: { x: W - M, y: y + 1 }, thickness: 0.3, color: LINE });
    }
  };

  newPage();
  page.drawRectangle({ x: 0, y: H - 128, width: W, height: 128, color: DARK });
  page.drawRectangle({ x: 0, y: H - 131, width: W, height: 3, color: NEON });
  let x = M;
  if (image) { page.drawImage(image, { x: M, y: H - 56, width: 30, height: 30 }); x += 40; }
  text("BOZTIK SPOTLIGHT", x, H - 40, 12, bold, NEON);
  text("Performance report", x, H - 53, 8.5, regular, WHITE);
  text(fit(r.profile.display_name, 21, bold, W - 2 * M), M, H - 88, 21, bold, WHITE);
  text(`Reporting period: ${r.period.from} to ${r.period.to}   |   Generated: ${new Date((r.generated_at + 7200) * 1000).toISOString().slice(0, 10)}`, M, H - 108, 9, regular, WHITE);
  const status = r.profile.listing_status === "live" ? "Listing live" : r.profile.listing_status === "expired" ? "Listing ended" : "Not yet published";
  text(`${status}   |   ${r.profile.category.replace(/-/g, " ")}${r.profile.public_url ? "   |   " + r.profile.public_url : ""}`.slice(0, 120), M, H - 121, 7.5, regular, NEON);
  y = H - 150;

  const cards: Array<[string, string]> = [
    ["Profile views", r.totals.views.toLocaleString("en-US")],
    ["Outbound clicks", r.totals.outbound_clicks.toLocaleString("en-US")],
    ["Click rate", r.click_rate === null ? "-" : percent(r.click_rate)],
    ["Featured impressions", r.totals.featured_impressions.toLocaleString("en-US")],
  ];
  const cw = (W - 2 * M - 24) / 4;
  cards.forEach(([label, value], i) => {
    const cx = M + i * (cw + 8);
    page.drawRectangle({ x: cx, y: y - 58, width: cw, height: 58, color: CARD });
    page.drawRectangle({ x: cx, y: y - 58, width: 3, height: 58, color: DEEP });
    text(value, cx + 11, y - 27, 18, bold);
    text(label, cx + 11, y - 46, 8, regular, MUTED);
  });
  y -= 68;

  heading("Summary");
  paragraph(reportSummary(r).join(" "), 10);

  const buckets = bucketSeries(r.series);
  const per = buckets[0]!.days;
  heading(`Profile views over time (${per === 1 ? "daily" : `${per}-day totals`})`);
  need(130);
  const max = Math.max(1, ...buckets.map(b => b.views));
  const chartH = 90, base = y - chartH - 8, left = M + 24, width = W - M - left, slot = width / buckets.length;
  for (const f of [0, 0.5, 1]) page.drawLine({ start: { x: left, y: base + chartH * f }, end: { x: W - M, y: base + chartH * f }, thickness: 0.3, color: LINE });
  text(String(max), M, base + chartH - 3, 7.5, regular, MUTED);
  text("0", M, base - 3, 7.5, regular, MUTED);
  buckets.forEach((b, i) => { if (b.views) page.drawRectangle({ x: left + i * slot + slot * 0.15, y: base, width: slot * 0.7, height: Math.max(1.5, chartH * b.views / max), color: DEEP }); });
  text(r.period.from, left, base - 12, 7.5, regular, MUTED);
  text(r.period.to, W - M - regular.widthOfTextAtSize(r.period.to, 7.5), base - 12, 7.5, regular, MUTED);
  y = base - 20;

  heading("Outbound engagement by type");
  table([
    ["Website clicks", r.totals.website_clicks], ["Social profile clicks", r.totals.social_clicks], ["App Store, Google Play and download clicks", r.totals.download_clicks],
    ["Music and video link clicks", r.totals.media_clicks], ["Other or unclassified clicks", r.totals.other_clicks], ["Total outbound clicks", r.totals.outbound_clicks],
  ]);

  heading("Most popular links");
  if (r.links.length) table(r.links.slice(0, 10).map(l => [l.label, l.clicks] as [string, number]));
  else paragraph("No clicks on individual links have been recorded for this period.", 9.5, MUTED);

  const sources = r.sources.filter(s => s.views);
  if (sources.length) { heading("Where profile visits came from"); table(sources.map(s => [SOURCE_NAMES[s.source] || s.source, s.views] as [string, number])); }

  if (r.totals.player_interactions) {
    heading("Featured media player");
    table([["Plays started", r.totals.player_interactions], ["Plays completed (YouTube only)", r.totals.completed_plays]]);
  }
  if (r.weekly.length) {
    heading("Spotlight of the Week");
    for (const w of r.weekly.slice(0, 6)) paragraph(`Week of ${w.week_start}: ${w.views} feature page views, ${w.website_clicks} website clicks, ${w.download_clicks} download clicks (counted separately from the figures above).`);
  }
  // Keep the explanatory notes together instead of splitting them across a page break.
  need(40 + reportNotes(r).reduce((h, note) => h + Math.ceil(regular.widthOfTextAtSize(pdfText("- " + note), 8.5) / (W - 2 * M - 10)) * 13, 0));
  heading("How to read this report");
  for (const note of reportNotes(r)) paragraph("- " + note, 8.5, MUTED);

  const pages = pdf.getPages();
  pages.forEach((p, i) => p.drawText(`Boztik Spotlight  |  www.boztik.com/spotlight  |  Page ${i + 1} of ${pages.length}`, { x: M, y: 26, size: 7.5, font: regular, color: MUTED }));
  return pdf.save();
}
