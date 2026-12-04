import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type {
  ChartSpec,
  PresentationSlide,
  StudioPresentation,
} from "@ai-office-suite/shared-contracts";
import { escapeHtml as esc, validateChartSpecSafety } from "@ai-office-suite/validation";
import {
  buildHardenedChromiumArgs,
  buildSanitizedSubprocessEnv,
  cleanupTempDirBestEffort,
  countPdfPages,
  detectChromiumBinary,
  PDF_RENDER_CSP_META,
  PdfExportError,
  resolveLocalFontFacesCss,
  sanitizeCssColor,
  sanitizeSafeImageDataUri,
} from "@ai-office-suite/file-conversion";

const execFileAsync = promisify(execFile);

function safeColor(raw: unknown, fallback: string): string {
  return sanitizeCssColor(raw) ?? fallback;
}

function renderSimpleChartSvg(spec: ChartSpec, widthPx: number, heightPx: number, lang: "en" | "km" | "bilingual"): string {
  const safety = validateChartSpecSafety(spec);
  if (!safety.safe) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}">
      <rect width="100%" height="100%" fill="#F8FAFC" stroke="#CBD5E1" rx="8" />
      <text x="24" y="40" font-size="13" fill="#B91C1C">${esc(`Blocked unsafe chart specification: ${safety.reasons[0] ?? "UNSAFE_CHART_SPEC"}`)}</text>
    </svg>`;
  }

  const title = lang === "km" ? spec.titleKm : spec.titleEn;
  const cats = spec.categories;
  const colors = ["#2563EB", "#94A3B8", "#0EA5E9", "#10B981", "#F59E0B"];
  const padL = 70;
  const padB = 45;
  const padT = 56;
  const plotW = Math.max(120, widthPx - padL - 30);
  const plotH = Math.max(100, heightPx - padT - padB);

  if (spec.kind === "pie" || spec.kind === "donut") {
    const primarySeries = spec.series[0];
    const items = cats.map((cat, idx) => {
      const pt = primarySeries?.values[idx];
      const val = typeof pt?.value === "number" && Number.isFinite(pt.value) ? Math.max(0, pt.value) : 0;
      return { label: cat, formatted: pt?.formatted ?? String(val), val };
    });
    const total = items.reduce((acc, item) => acc + item.val, 0);
    const cx = Math.round(widthPx * 0.34);
    const cy = Math.round(padT + plotH * 0.5);
    const radius = Math.max(40, Math.min(plotW * 0.32, plotH * 0.44));
    let angle = -Math.PI / 2;
    const slices: string[] = [];
    const legend: string[] = [];
    items.forEach((item, idx) => {
      const color = colors[idx % colors.length]!;
      const share = total > 0 ? item.val / total : 0;
      const sweep = share * Math.PI * 2;
      if (sweep > 0.001) {
        const end = angle + sweep;
        const x1 = cx + radius * Math.cos(angle);
        const y1 = cy + radius * Math.sin(angle);
        const x2 = cx + radius * Math.cos(end);
        const y2 = cy + radius * Math.sin(end);
        const largeArc = sweep > Math.PI ? 1 : 0;
        if (sweep >= Math.PI * 2 - 0.0001) {
          slices.push(`<circle cx="${cx}" cy="${cy}" r="${radius.toFixed(1)}" fill="${color}" />`);
        } else {
          slices.push(
            `<path d="M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${radius.toFixed(1)} ${radius.toFixed(1)} 0 ${largeArc} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${color}" />`,
          );
        }
        angle = end;
      }
      const ly = padT + 18 + idx * 24;
      const lx = Math.round(widthPx * 0.62);
      legend.push(`<rect x="${lx}" y="${ly - 10}" width="12" height="12" rx="2" fill="${color}" />`);
      legend.push(`<text x="${lx + 18}" y="${ly}" font-size="12" fill="#0F172A">${esc(`${item.label}: ${item.formatted}`)}</text>`);
    });
    if (spec.kind === "donut") {
      slices.push(`<circle cx="${cx}" cy="${cy}" r="${(radius * 0.52).toFixed(1)}" fill="#FFFFFF" />`);
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}">
      <rect width="100%" height="100%" fill="#FFFFFF" stroke="#E2E8F0" rx="8" />
      <text x="${padL}" y="24" font-size="15" font-weight="700" fill="#0F172A">${esc(title)}</text>
      ${slices.join("\n")}
      ${legend.join("\n")}
    </svg>`;
  }

  const allVals = spec.series
    .flatMap((s) => s.values.map((v) => v.value))
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const minVal = Math.min(0, ...allVals);
  const maxVal = Math.max(0, ...allVals);
  const span = Math.max(1, maxVal - minVal);
  const zeroY = padT + (maxVal / span) * plotH;

  if (spec.kind === "line" || spec.kind === "area") {
    const shapes: string[] = [];
    const stepX = cats.length > 1 ? plotW / (cats.length - 1) : 0;
    spec.series.forEach((ser, si) => {
      const color = colors[si % colors.length]!;
      const pts: Array<{ x: number; y: number; formatted: string }> = cats.map((_, ci) => {
        const pt = ser.values[ci];
        const rawVal = pt?.value;
        const val = typeof rawVal === "number" && Number.isFinite(rawVal) ? rawVal : 0;
        const x = cats.length === 1 ? padL + plotW / 2 : padL + ci * stepX;
        const y = padT + ((maxVal - val) / span) * plotH;
        return { x, y, formatted: pt?.formatted ?? "" };
      });
      const pointsAttr = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
      if (spec.kind === "area" && pts.length >= 2) {
        const first = pts[0]!;
        const last = pts[pts.length - 1]!;
        shapes.push(
          `<polygon points="${first.x.toFixed(1)},${zeroY.toFixed(1)} ${pointsAttr} ${last.x.toFixed(1)},${zeroY.toFixed(1)}" fill="${color}" fill-opacity="0.16" />`,
        );
      }
      if (pts.length >= 2) {
        shapes.push(`<polyline fill="none" stroke="${color}" stroke-width="2.5" points="${pointsAttr}" />`);
      }
      pts.forEach((p) => {
        shapes.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="${color}" />`);
        if (p.formatted) {
          shapes.push(`<text x="${p.x.toFixed(1)}" y="${(p.y - 8).toFixed(1)}" text-anchor="middle" font-size="11" fill="#0F172A">${esc(p.formatted)}</text>`);
        }
      });
    });
    cats.forEach((cat, ci) => {
      const x = cats.length === 1 ? padL + plotW / 2 : padL + ci * stepX;
      shapes.push(`<text x="${x.toFixed(1)}" y="${(padT + plotH + 22).toFixed(1)}" text-anchor="middle" font-size="13" fill="#334155">${esc(cat)}</text>`);
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}">
      <rect width="100%" height="100%" fill="#FFFFFF" stroke="#E2E8F0" rx="8" />
      <text x="${padL}" y="24" font-size="15" font-weight="700" fill="#0F172A">${esc(title)}</text>
      <line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${padL + plotW}" y2="${zeroY.toFixed(1)}" stroke="#94A3B8" stroke-width="1.5" />
      ${shapes.join("\n")}
    </svg>`;
  }

  const groupW = cats.length > 0 ? plotW / cats.length : plotW;
  const seriesCount = Math.max(1, spec.series.length);
  const barW = Math.max(12, Math.min(44, (groupW * 0.72) / seriesCount));

  const bars: string[] = [];
  cats.forEach((cat, ci) => {
    const gx = padL + ci * groupW + (groupW - barW * seriesCount) / 2;
    spec.series.forEach((ser, si) => {
      const pt = ser.values[ci];
      const rawVal = pt?.value;
      const val = typeof rawVal === "number" && Number.isFinite(rawVal) ? rawVal : 0;
      const h = (Math.abs(val) / span) * plotH;
      const bx = gx + si * (barW + 4);
      const by = val >= 0 ? zeroY - h : zeroY;
      const labelY = val >= 0 ? by - 8 : zeroY + h + 13;
      const color = colors[si % colors.length]!;
      bars.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" fill="${color}" rx="3" />`);
      bars.push(`<text x="${(bx + barW / 2).toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" font-size="11" fill="#0F172A">${esc(pt?.formatted ?? "")}</text>`);
    });
    bars.push(`<text x="${(padL + ci * groupW + groupW / 2).toFixed(1)}" y="${(padT + plotH + 22).toFixed(1)}" text-anchor="middle" font-size="13" fill="#334155">${esc(cat)}</text>`);
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}">
    <rect width="100%" height="100%" fill="#FFFFFF" stroke="#E2E8F0" rx="8" />
    <text x="${padL}" y="24" font-size="15" font-weight="700" fill="#0F172A">${esc(title)}</text>
    <line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${padL + plotW}" y2="${zeroY.toFixed(1)}" stroke="#94A3B8" stroke-width="1.5" />
    ${bars.join("\n")}
  </svg>`;
}

function renderSlideHtml(slide: PresentationSlide, deck: StudioPresentation): string {
  const primaryColor = safeColor(deck.theme.primaryColor, "#2563EB");
  const textColor = safeColor(deck.theme.textColor, "#0F172A");
  const bgColor = safeColor(deck.theme.backgroundColor, "#FFFFFF");

  const items = slide.elements
    .slice()
    .sort((a, b) => a.zIndex - b.zIndex)
    .map((el) => {
      const leftPx = Math.round(el.bounds.xIn * 96);
      const topPx = Math.round(el.bounds.yIn * 96);
      const wPx = Math.round(el.bounds.wIn * 96);
      const hPx = Math.round(el.bounds.hIn * 96);
      const baseStyle = `position:absolute;left:${leftPx}px;top:${topPx}px;width:${wPx}px;height:${hPx}px;box-sizing:border-box;`;

      if (el.type === "shape") {
        const fill = safeColor(el.fillColor, "#E2E8F0");
        return `<div style="${baseStyle}background:${fill};border-radius:${el.shapeKind === "round_rect" ? "8px" : "0"};"></div>`;
      }
      if (el.type === "connector") {
        const lineColor = safeColor(el.lineColor, "#64748B");
        const stroke = Number.isFinite(el.strokeWidthPt) ? Math.min(24, Math.max(0.5, el.strokeWidthPt)) : 1;
        return `<div style="${baseStyle}border-top:${stroke}px solid ${lineColor};"></div>`;
      }
      if (el.type === "image") {
        const safeUri = sanitizeSafeImageDataUri(el.dataUriBase64);
        if (!safeUri) {
          return `<div style="${baseStyle}background:#F1F5F9;border:1px dashed #94A3B8;display:flex;align-items:center;justify-content:center;font-size:11pt;color:#64748B;">Blocked unsafe image URI</div>`;
        }
        return `<img src="${safeUri}" alt="${esc(el.altText)}" style="${baseStyle}object-fit:contain;" />`;
      }
      if (el.type === "text") {
        const elColor = safeColor(el.color, textColor);
        const fontSize = Number.isFinite(el.fontSizePt) ? Math.min(144, Math.max(6, el.fontSizePt)) : 14;
        return `<div style="${baseStyle}font-size:${fontSize}pt;font-weight:${el.bold ? 700 : 400};color:${elColor};line-height:1.45;white-space:pre-wrap;overflow-wrap:break-word;">${esc(el.text)}</div>`;
      }
      if (el.type === "metric") {
        const label = deck.language === "km" ? el.labelKm : el.labelEn;
        return `<div style="${baseStyle}background:#F8FAFC;border:1px solid #CBD5E1;border-radius:10px;padding:16px;">
          <div style="font-size:12pt;color:#475569;margin-bottom:8px;">${esc(label)}</div>
          <div style="font-size:24pt;font-weight:700;color:${primaryColor};">${esc(el.metricRef.cachedFormattedValue)}</div>
          <div style="font-size:10pt;color:#64748B;margin-top:8px;">${esc(el.metricRef.reportingPeriod)}</div>
        </div>`;
      }
      if (el.type === "table") {
        const head = `<tr>${el.headers.map((h) => `<th style="background:${primaryColor};color:#fff;padding:8px 12px;text-align:left;border:1px solid #CBD5E1;">${esc(h)}</th>`).join("")}</tr>`;
        const rows = el.rows
          .map(
            (r) =>
              `<tr>${r.map((c) => `<td style="padding:8px 12px;border:1px solid #CBD5E1;color:#0F172A;">${esc(c)}</td>`).join("")}</tr>`,
          )
          .join("");
        return `<div style="${baseStyle}"><table style="width:100%;border-collapse:collapse;font-size:12pt;"><thead>${head}</thead><tbody>${rows}</tbody></table></div>`;
      }
      return `<div style="${baseStyle}">${renderSimpleChartSvg(el.chartSpec, wPx, hPx, deck.language)}</div>`;
    })
    .join("\n");

  return `<section class="slide" style="position:relative;width:1280px;height:720px;background:${bgColor};overflow:hidden;page-break-after:always;break-after:page;">${items}</section>`;
}

export function buildPresentationHtml(deck: StudioPresentation, slideIndex?: number): string {
  const fontCss = resolveLocalFontFacesCss();
  const targetSlides =
    slideIndex !== undefined && deck.slides[slideIndex]
      ? [deck.slides[slideIndex]!]
      : deck.slides.filter((s) => !s.hidden);
  return `<!DOCTYPE html>
<html lang="km">
<head>
  <meta charset="UTF-8" />
  ${PDF_RENDER_CSP_META}
  <title>${esc(deck.title)}</title>
  <style>
    ${fontCss}
    @page { size: 1280px 720px; margin: 0; }
    html, body { margin: 0; padding: 0; font-family: 'Inter', 'Noto Sans Khmer', 'Kantumruy Pro', sans-serif; }
  </style>
</head>
<body>${targetSlides.map((s) => renderSlideHtml(s, deck)).join("\n")}</body>
</html>`;
}

export async function exportPresentationPdf(deck: StudioPresentation): Promise<{
  pdfBuffer: Buffer;
  pageCount: number;
  engine: "chromium-harfbuzz";
}> {
  const browserPath = detectChromiumBinary();
  if (!browserPath) {
    throw new PdfExportError(503, "PDF_RENDERER_UNAVAILABLE", "No Chromium or Edge binary detected.");
  }
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ai-office-pptx-pdf-"));
  const userDataDir = path.join(tmpDir, "profile");
  const htmlPath = path.join(tmpDir, "deck.html");
  const pdfPath = path.join(tmpDir, "deck.pdf");
  try {
    writeFileSync(htmlPath, buildPresentationHtml(deck), "utf8");
    const fileUrl = pathToFileURL(htmlPath).href;
    try {
      await execFileAsync(
        browserPath,
        [
          ...buildHardenedChromiumArgs(),
          `--user-data-dir=${userDataDir}`,
          "--no-pdf-header-footer",
          `--print-to-pdf=${pdfPath}`,
          fileUrl,
        ],
        { timeout: 25_000, windowsHide: true, shell: false, env: buildSanitizedSubprocessEnv(tmpDir) },
      );
    } catch (err) {
      throw new PdfExportError(
        500,
        "PDF_RENDER_FAILED",
        `Chromium presentation PDF render failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const pdfBuffer = readFileSync(pdfPath);
    if (pdfBuffer.byteLength < 5 || pdfBuffer.subarray(0, 5).toString("ascii") !== "%PDF-") {
      throw new PdfExportError(500, "INVALID_PDF_OUTPUT", "Rendered presentation PDF output lacked valid %PDF- header.");
    }
    return { pdfBuffer, pageCount: countPdfPages(pdfBuffer), engine: "chromium-harfbuzz" };
  } finally {
    cleanupTempDirBestEffort(tmpDir);
  }
}

export async function renderPresentationSlideScreenshot(
  deck: StudioPresentation,
  slideIndex: number,
  outputPngPath: string,
): Promise<{ pngPath: string; byteLength: number }> {
  const browserPath = detectChromiumBinary();
  if (!browserPath) {
    throw new PdfExportError(503, "PDF_RENDERER_UNAVAILABLE", "No Chromium or Edge binary detected.");
  }
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ai-office-slide-shot-"));
  const userDataDir = path.join(tmpDir, "profile");
  const htmlPath = path.join(tmpDir, "slide.html");
  try {
    writeFileSync(htmlPath, buildPresentationHtml(deck, slideIndex), "utf8");
    const fileUrl = pathToFileURL(htmlPath).href;
    try {
      await execFileAsync(
        browserPath,
        [
          ...buildHardenedChromiumArgs(),
          `--user-data-dir=${userDataDir}`,
          "--window-size=1280,720",
          `--screenshot=${path.resolve(outputPngPath)}`,
          fileUrl,
        ],
        { timeout: 25_000, windowsHide: true, shell: false, env: buildSanitizedSubprocessEnv(tmpDir) },
      );
    } catch (err) {
      throw new PdfExportError(
        500,
        "SLIDE_SCREENSHOT_FAILED",
        `Chromium slide screenshot render failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return { pngPath: outputPngPath, byteLength: readFileSync(outputPngPath).byteLength };
  } finally {
    cleanupTempDirBestEffort(tmpDir);
  }
}
