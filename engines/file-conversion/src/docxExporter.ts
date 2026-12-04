import { createHash } from "node:crypto";
import type { StudioDocument, TextRun } from "@ai-office-suite/shared-contracts";
import { isSafeDocumentHref, validateSafeImageDataUri } from "@ai-office-suite/validation";
import {
  AlignmentType,
  Document,
  ExternalHyperlink,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun as DocxTextRun,
  WidthType,
} from "docx";

function mapAlignment(align?: string) {
  switch (align) {
    case "center":
      return AlignmentType.CENTER;
    case "right":
      return AlignmentType.RIGHT;
    case "justify":
      return AlignmentType.JUSTIFIED;
    default:
      return AlignmentType.LEFT;
  }
}

const NAMED_DOCX_COLORS: Record<string, string> = {
  black: "000000",
  white: "FFFFFF",
  red: "FF0000",
  blue: "0000FF",
  green: "008000",
  yellow: "FFFF00",
  gray: "808080",
  grey: "808080",
  navy: "000080",
  teal: "008080",
  orange: "FFA500",
  purple: "800080",
  silver: "C0C0C0",
  maroon: "800000",
  olive: "808000",
  lime: "00FF00",
  aqua: "00FFFF",
  fuchsia: "FF00FF",
};

export function normalizeDocxHexColor(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const hex6 = trimmed.match(/^#?([0-9a-fA-F]{6})$/);
  if (hex6) return hex6[1]!.toUpperCase();
  const hex3 = trimmed.match(/^#?([0-9a-fA-F]{3})$/);
  if (hex3) {
    const [r, g, b] = hex3[1]!;
    return `${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  const rgbMatch = trimmed.match(
    /^rgba?\(\s*(25[0-5]|2[0-4]\d|1?\d?\d)\s*,\s*(25[0-5]|2[0-4]\d|1?\d?\d)\s*,\s*(25[0-5]|2[0-4]\d|1?\d?\d)(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i,
  );
  if (rgbMatch) {
    const toHex = (s: string) => Number.parseInt(s, 10).toString(16).padStart(2, "0").toUpperCase();
    return `${toHex(rgbMatch[1]!)}${toHex(rgbMatch[2]!)}${toHex(rgbMatch[3]!)}`;
  }
  const lower = trimmed.toLowerCase();
  return Object.hasOwn(NAMED_DOCX_COLORS, lower) ? NAMED_DOCX_COLORS[lower] : undefined;
}

function buildSingleDocxTextRun(run: TextRun, isLink = false): DocxTextRun {
  const fontName = run.marks?.fontFamily ?? "Noto Sans Khmer";
  return new DocxTextRun({
    text: run.text,
    bold: run.marks?.bold,
    italics: run.marks?.italic,
    underline: run.marks?.underline || isLink ? {} : undefined,
    color: normalizeDocxHexColor(run.marks?.color) ?? (isLink ? "1D4ED8" : undefined),
    size: run.marks?.fontSizePt ? Math.round(run.marks.fontSizePt * 2) : undefined,
    font: {
      ascii: fontName,
      hAnsi: fontName,
      cs: "Noto Sans Khmer",
      eastAsia: fontName,
    },
  });
}

function buildDocxRuns(runs: TextRun[]): Array<DocxTextRun | ExternalHyperlink> {
  const children: Array<DocxTextRun | ExternalHyperlink> = [];
  let idx = 0;
  while (idx < runs.length) {
    const run = runs[idx]!;
    const safeHref = run.marks?.href && isSafeDocumentHref(run.marks.href) ? run.marks.href.trim() : null;
    if (!safeHref) {
      children.push(buildSingleDocxTextRun(run, false));
      idx++;
      continue;
    }
    const grouped: DocxTextRun[] = [buildSingleDocxTextRun(run, true)];
    let nextIdx = idx + 1;
    while (nextIdx < runs.length) {
      const nextRun = runs[nextIdx]!;
      const nextHref =
        nextRun.marks?.href && isSafeDocumentHref(nextRun.marks.href) ? nextRun.marks.href.trim() : null;
      if (nextHref !== safeHref) break;
      grouped.push(buildSingleDocxTextRun(nextRun, true));
      nextIdx++;
    }
    children.push(
      new ExternalHyperlink({
        link: safeHref,
        children: grouped,
      }),
    );
    idx = nextIdx;
  }
  return children;
}

function parseRasterImageDimensions(
  bytes: Buffer,
  mime: "image/png" | "image/jpeg" | "image/webp",
): { width: number; height: number } | null {
  if (mime === "image/png" && bytes.length >= 24) {
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    ) {
      const width = bytes.readUInt32BE(16);
      const height = bytes.readUInt32BE(20);
      if (width > 0 && height > 0) return { width, height };
    }
  } else if (mime === "image/jpeg" && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) break;
      const marker = bytes[offset + 1]!;
      if (marker === 0xd9 || marker === 0xda) break;
      const segLen = bytes.readUInt16BE(offset + 2);
      if (segLen < 2) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 8 < bytes.length) {
        const height = bytes.readUInt16BE(offset + 5);
        const width = bytes.readUInt16BE(offset + 7);
        if (width > 0 && height > 0) return { width, height };
      }
      offset += 2 + segLen;
    }
  } else if (
    mime === "image/webp" &&
    bytes.length >= 30 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    const chunk = bytes.subarray(12, 16).toString("ascii");
    if (chunk === "VP8X" && bytes.length >= 30) {
      const width = 1 + bytes.readUIntLE(24, 3);
      const height = 1 + bytes.readUIntLE(27, 3);
      if (width > 0 && height > 0) return { width, height };
    } else if (chunk === "VP8L" && bytes.length >= 25) {
      const b0 = bytes[21]!;
      const b1 = bytes[22]!;
      const b2 = bytes[23]!;
      const b3 = bytes[24]!;
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      if (width > 0 && height > 0) return { width, height };
    } else if (chunk === "VP8 " && bytes.length >= 30) {
      const width = bytes.readUInt16LE(26) & 0x3fff;
      const height = bytes.readUInt16LE(28) & 0x3fff;
      if (width > 0 && height > 0) return { width, height };
    }
  }
  return null;
}

export async function exportToDocxBuffer(doc: StudioDocument): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [];
  const webpMediaHashes = new Set<string>();
  const webpPartPaths: string[] = [];

  for (const block of doc.blocks) {
    if (block.type === "paragraph") {
      children.push(
        new Paragraph({
          alignment: mapAlignment(block.alignment),
          children: buildDocxRuns(block.runs),
          spacing: { after: 140, line: 300 },
        }),
      );
    } else if (block.type === "heading") {
      const headingLevel =
        block.level === 1
          ? HeadingLevel.HEADING_1
          : block.level === 2
            ? HeadingLevel.HEADING_2
            : HeadingLevel.HEADING_3;
      children.push(
        new Paragraph({
          heading: headingLevel,
          alignment: mapAlignment(block.alignment),
          children: buildDocxRuns(block.runs),
          spacing: { before: 200, after: 120 },
        }),
      );
    } else if (block.type === "bullet_list" || block.type === "ordered_list") {
      for (let i = 0; i < block.items.length; i++) {
        const itemRuns = block.items[i] ?? [{ text: "" }];
        children.push(
          new Paragraph({
            bullet: block.type === "bullet_list" ? { level: 0 } : undefined,
            children:
              block.type === "ordered_list"
                ? [
                    new DocxTextRun({
                      text: `${i + 1}. `,
                      font: { ascii: "Noto Sans Khmer", hAnsi: "Noto Sans Khmer", cs: "Noto Sans Khmer", eastAsia: "Noto Sans Khmer" },
                    }),
                    ...buildDocxRuns(itemRuns),
                  ]
                : buildDocxRuns(itemRuns),
            spacing: { after: 80 },
          }),
        );
      }
    } else if (block.type === "table") {
      const rows = block.rows.map((row, rowIdx) =>
        new TableRow({
          tableHeader: block.hasHeaderRow && rowIdx === 0,
          children: row.map((cell) =>
            new TableCell({
              ...(cell.colspan && cell.colspan > 1 ? { columnSpan: cell.colspan } : {}),
              ...(cell.rowspan && cell.rowspan > 1 ? { rowSpan: cell.rowspan } : {}),
              shading:
                block.hasHeaderRow && rowIdx === 0
                  ? { type: ShadingType.CLEAR, fill: "E2E8F0" }
                  : undefined,
              children: [
                new Paragraph({
                  children: buildDocxRuns(cell.runs),
                }),
              ],
            }),
          ),
        }),
      );
      children.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows,
        }),
      );
      children.push(new Paragraph({ text: "" }));
    } else if (block.type === "page_break") {
      children.push(new Paragraph({ children: [new PageBreak()] }));
    } else if (block.type === "linked_metric_placeholder") {
      children.push(
        new Paragraph({
          children: [
            new DocxTextRun({
              text: `[Linked Metric (${block.metric.mode}): ${block.metric.displayLabel} = ${block.metric.cachedFormattedValue} · Period: ${block.metric.reportingPeriod}]`,
              italics: true,
              color: "92400E",
              font: { ascii: "Noto Sans Khmer", hAnsi: "Noto Sans Khmer", cs: "Noto Sans Khmer", eastAsia: "Noto Sans Khmer" },
            }),
          ],
          spacing: { after: 120 },
        }),
      );
    } else if (block.type === "image") {
      const validated = validateSafeImageDataUri(block.src);
      if (!validated.ok) continue;
      const imgBytes = Buffer.from(validated.base64, "base64");
      const intrinsic = parseRasterImageDimensions(imgBytes, validated.mime);
      const width =
        typeof block.widthPx === "number" && Number.isInteger(block.widthPx) && block.widthPx >= 32 && block.widthPx <= 1600
          ? block.widthPx
          : intrinsic
            ? Math.min(600, Math.max(32, intrinsic.width))
            : 320;
      const height =
        intrinsic && intrinsic.width > 0
          ? Math.max(16, Math.round((width * intrinsic.height) / intrinsic.width))
          : Math.max(16, Math.round(width * 0.75));
      const docxImageType =
        validated.mime === "image/png"
          ? "png"
          : validated.mime === "image/jpeg"
            ? "jpg"
            : ("webp" as unknown as "png");
      if (validated.mime === "image/webp") {
        const digest = createHash("sha1").update(imgBytes).digest("hex");
        if (!webpMediaHashes.has(digest)) {
          webpMediaHashes.add(digest);
          webpPartPaths.push(`/word/media/image${webpMediaHashes.size}.webp`);
        }
      }
      children.push(
        new Paragraph({
          alignment: mapAlignment(block.alignment),
          children: [
            new ImageRun({
              type: docxImageType,
              data: imgBytes,
              transformation: { width, height },
              altText: {
                name: block.id,
                title: block.caption ?? block.alt,
                description: block.alt || block.caption || "Embedded image",
              },
            }),
          ],
          spacing: { after: block.caption ? 60 : 140 },
        }),
      );
      if (block.caption) {
        children.push(
          new Paragraph({
            alignment: mapAlignment(block.alignment),
            children: [
              new DocxTextRun({
                text: block.caption,
                italics: true,
                size: 18,
                color: "475569",
                font: {
                  ascii: "Noto Sans Khmer",
                  hAnsi: "Noto Sans Khmer",
                  cs: "Noto Sans Khmer",
                  eastAsia: "Noto Sans Khmer",
                },
              }),
            ],
            spacing: { after: 120 },
          }),
        );
      }
    }
  }

  const mmToTwips = (mm: number) => Math.round((mm / 25.4) * 1440);
  const pageDims =
    doc.layout.size === "Letter"
      ? { width: 12240, height: 15840 }
      : { width: 11906, height: 16838 }; // A4 in twips

  const docxDocument = new Document({
    title: doc.title,
    creator: "AI Office Suite",
    sections: [
      {
        properties: {
          page: {
            size:
              doc.layout.orientation === "landscape"
                ? { width: pageDims.height, height: pageDims.width }
                : pageDims,
            margin: {
              top: mmToTwips(doc.layout.marginsMm.top),
              right: mmToTwips(doc.layout.marginsMm.right),
              bottom: mmToTwips(doc.layout.marginsMm.bottom),
              left: mmToTwips(doc.layout.marginsMm.left),
            },
          },
        },
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new DocxTextRun({
                    text: doc.layout.headerText,
                    size: 18,
                    color: "64748B",
                    font: { ascii: "Noto Sans Khmer", hAnsi: "Noto Sans Khmer", cs: "Noto Sans Khmer", eastAsia: "Noto Sans Khmer" },
                  }),
                ],
              }),
            ],
          }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new DocxTextRun({
                    text: `${doc.layout.footerText}   `,
                    size: 18,
                    color: "64748B",
                    font: { ascii: "Noto Sans Khmer", hAnsi: "Noto Sans Khmer", cs: "Noto Sans Khmer", eastAsia: "Noto Sans Khmer" },
                  }),
                  ...(doc.layout.showPageNumbers
                    ? [
                        new DocxTextRun({
                          text: "Page ",
                          size: 18,
                          color: "64748B",
                          font: { ascii: "Inter", hAnsi: "Inter", cs: "Noto Sans Khmer", eastAsia: "Inter" },
                        }),
                        new DocxTextRun({
                          children: [PageNumber.CURRENT],
                          size: 18,
                          color: "64748B",
                          font: { ascii: "Inter", hAnsi: "Inter", cs: "Noto Sans Khmer", eastAsia: "Inter" },
                        }),
                        new DocxTextRun({
                          text: " of ",
                          size: 18,
                          color: "64748B",
                          font: { ascii: "Inter", hAnsi: "Inter", cs: "Noto Sans Khmer", eastAsia: "Inter" },
                        }),
                        new DocxTextRun({
                          children: [PageNumber.TOTAL_PAGES],
                          size: 18,
                          color: "64748B",
                          font: { ascii: "Inter", hAnsi: "Inter", cs: "Noto Sans Khmer", eastAsia: "Inter" },
                        }),
                      ]
                    : []),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });

  for (const partPath of webpPartPaths) {
    docxDocument.ContentTypes.addOverride("image/webp", partPath);
  }

  return Packer.toBuffer(docxDocument);
}
