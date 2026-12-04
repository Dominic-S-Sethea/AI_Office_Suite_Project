import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import type { ActorContext, StudioDocument } from "@ai-office-suite/shared-contracts";
import {
  createDocumentBodySchema,
  createDocumentSchema,
  documentBlockSchema,
  isSafeDocumentHref,
  textMarksSchema,
  validateSafeImageDataUri,
} from "@ai-office-suite/validation";
import {
  analyzeKhmerText,
  buildDocumentFromTemplate,
  computeDocumentRevisionDiff,
  CORPORATE_DOCUMENT_TEMPLATES,
  DocumentEngineError,
  findAndReplaceInDocument,
  getBlockPlainText,
  normalizeAndSanitizeBlocks,
} from "@ai-office-suite/document-engine";
import { fromTiptapJson, toTiptapJson } from "@ai-office-suite/document-engine/tiptap-codec";
import {
  buildPrintableHtml,
  exportToDocxBuffer,
  importFromDocxBuffer,
} from "@ai-office-suite/file-conversion";
import { createApiApp } from "../apps/api/src/app.ts";

// Valid 1x1 PNG raster image
const VALID_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

// Valid 1x1 JPEG raster image (SOI + APP0 + DQT + SOF0 + DHT + SOS + EOI)
const VALID_JPEG_DATA_URI =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

// Valid 1x1 WebP raster image (VP8)
const VALID_WEBP_DATA_URI =
  "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";

const TEST_ACTOR: ActorContext = {
  tenantId: "tenant_m2",
  workspaceId: "ws_m2",
  userId: "user_editor_m2",
  role: "editor",
};

describe("Milestone M2 — Document Studio Authoring, Safe Links/Images, Bilingual Templates, Find & Replace, and DOCX/PDF Round-Trip", () => {
  describe("1. Safe TextMarks.href & ImageBlock validation", () => {
    it("accepts https:// and mailto: links and rejects javascript:, data:, vbscript:, file:, http:, and relative URLs", () => {
      expect(isSafeDocumentHref("https://example.com/reports/2026?q=1&lang=km")).toBe(true);
      expect(isSafeDocumentHref("mailto:finance@company.example?subject=Q4%20Summary")).toBe(true);
      expect(textMarksSchema.safeParse({ bold: true, href: "https://gov.kh/docs" }).success).toBe(true);
      expect(textMarksSchema.safeParse({ href: "mailto:board@company.example" }).success).toBe(true);

      const unsafeUrls = [
        "javascript:alert(1)",
        "JAVASCRIPT:alert(document.cookie)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox(1)",
        "file:///etc/passwd",
        "http://insecure.example/path",
        "/relative/path",
        "//evil.example/payload",
        `https://example.com/${"a".repeat(2040)}`,
      ];
      for (const badHref of unsafeUrls) {
        expect(isSafeDocumentHref(badHref)).toBe(false);
        expect(textMarksSchema.safeParse({ href: badHref }).success).toBe(false);
      }
    });

    it("accepts PNG, JPEG, and WebP ImageBlocks <= 2 MB and rejects SVG, external URLs, and oversize images", () => {
      for (const [idx, src] of [VALID_PNG_DATA_URI, VALID_JPEG_DATA_URI, VALID_WEBP_DATA_URI].entries()) {
        expect(validateSafeImageDataUri(src).ok).toBe(true);
        const parsed = documentBlockSchema.safeParse({
          id: `img_${idx}`,
          type: "image",
          src,
          alt: "Corporate Seal",
          widthPx: 320,
          caption: "Phnom Penh Office",
          alignment: "center",
        });
        expect(parsed.success).toBe(true);
      }

      // Reject SVG, external URL, file URI, > 2 MB decoded payload, and invalid widthPx
      const svgUri = "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+";
      expect(validateSafeImageDataUri(svgUri).ok).toBe(false);
      expect(
        documentBlockSchema.safeParse({
          id: "img_svg",
          type: "image",
          src: svgUri,
          alt: "SVG Attack",
        }).success,
      ).toBe(false);

      expect(
        documentBlockSchema.safeParse({
          id: "img_http",
          type: "image",
          src: "https://evil.example/track.png",
          alt: "External Image",
        }).success,
      ).toBe(false);

      const over2MbBase64 = "A".repeat(Math.ceil((2 * 1024 * 1024 + 64) / 3) * 4);
      expect(validateSafeImageDataUri(`data:image/png;base64,${over2MbBase64}`).ok).toBe(false);

      expect(
        documentBlockSchema.safeParse({
          id: "img_bad_width",
          type: "image",
          src: VALID_PNG_DATA_URI,
          alt: "Bad width",
          widthPx: 16,
        }).success,
      ).toBe(false);

      expect(
        documentBlockSchema.safeParse({
          id: "img_float_width",
          type: "image",
          src: VALID_PNG_DATA_URI,
          alt: "Float width",
          widthPx: 200.5,
        }).success,
      ).toBe(false);
    });

    it("normalizes, extracts plain text, diffs, and Tiptap-round-trips links and image blocks safely", () => {
      const baseDoc = buildDocumentFromTemplate("blank", {
        tenantId: TEST_ACTOR.tenantId,
        workspaceId: TEST_ACTOR.workspaceId,
        title: "Link & Image Test",
        createdBy: TEST_ACTOR.userId,
      });

      baseDoc.blocks = [
        {
          id: "blk_links",
          type: "paragraph",
          alignment: "left",
          runs: [
            { text: "Read " },
            { text: "Portal", marks: { bold: true, href: "https://portal.example.com" } },
            { text: " or " },
            { text: "Bypassed", marks: { href: "javascript:alert(1)" } },
          ],
        },
        {
          id: "img_seal",
          type: "image",
          src: VALID_PNG_DATA_URI,
          alt: "Company Seal",
          widthPx: 240,
          caption: "Official Seal",
          alignment: "center",
        },
      ];

      const sanitized = normalizeAndSanitizeBlocks(baseDoc.blocks);
      expect(sanitized[0]?.type).toBe("paragraph");
      if (sanitized[0]?.type === "paragraph") {
        expect(sanitized[0].runs[1]?.marks?.href).toBe("https://portal.example.com");
        expect(sanitized[0].runs[3]?.marks?.href).toBeUndefined();
      }
      expect(getBlockPlainText(sanitized[1]!)).toBe("[Image: Company Seal — Official Seal]");

      const tiptap = toTiptapJson({ ...baseDoc, blocks: sanitized });
      const roundTripped = fromTiptapJson(tiptap, sanitized);
      expect(roundTripped).toHaveLength(2);
      expect(roundTripped[0]?.type).toBe("paragraph");
      if (roundTripped[0]?.type === "paragraph") {
        expect(roundTripped[0].runs[1]?.marks?.href).toBe("https://portal.example.com");
        expect(roundTripped[0].runs[3]?.marks?.href).toBeUndefined();
      }
      expect(roundTripped[1]).toMatchObject({
        id: "img_seal",
        type: "image",
        src: VALID_PNG_DATA_URI,
        alt: "Company Seal",
        widthPx: 240,
        caption: "Official Seal",
        alignment: "center",
      });

      const nextDoc: StudioDocument = {
        ...baseDoc,
        revision: 2,
        blocks: [
          ...sanitized,
          {
            id: "img_added",
            type: "image",
            src: VALID_WEBP_DATA_URI,
            alt: "Added Diagram",
          },
        ],
      };
      const diff = computeDocumentRevisionDiff({ ...baseDoc, blocks: sanitized }, nextDoc);
      expect(diff.summary.added).toBe(1);
      expect(diff.blocks[0]?.afterText).toBe("[Image: Added Diagram]");
    });
  });

  describe("2. Bilingual Corporate Templates", () => {
    it("exposes all 5 templates and builds valid StudioDocuments for every templateId", () => {
      const expectedIds = [
        "blank",
        "monthly-management-report",
        "corporate-memo-km",
        "board-minutes-bilingual",
        "quarterly-financial-summary",
      ];
      expect(CORPORATE_DOCUMENT_TEMPLATES.map((t) => t.templateId)).toEqual(expectedIds);

      for (const tpl of CORPORATE_DOCUMENT_TEMPLATES) {
        expect(tpl.nameEn.length).toBeGreaterThan(0);
        expect(tpl.nameKm.length).toBeGreaterThan(0);
        const doc = buildDocumentFromTemplate(tpl.templateId, {
          tenantId: TEST_ACTOR.tenantId,
          workspaceId: TEST_ACTOR.workspaceId,
          createdBy: TEST_ACTOR.userId,
        });
        expect(doc.blocks.length).toBeGreaterThanOrEqual(2);
        const validation = createDocumentBodySchema.safeParse({
          title: doc.title,
          language: doc.language,
          layout: doc.layout,
          blocks: doc.blocks,
          templateId: tpl.templateId,
        });
        expect(validation.success).toBe(true);
      }

      const memoDoc = buildDocumentFromTemplate("corporate-memo-km", {
        tenantId: TEST_ACTOR.tenantId,
        workspaceId: TEST_ACTOR.workspaceId,
        createdBy: TEST_ACTOR.userId,
      });
      expect(memoDoc.language).toBe("km");
      expect(memoDoc.blocks.map(getBlockPlainText).join("\n")).toContain("លិខិតរដ្ឋបាល");

      const minutesDoc = buildDocumentFromTemplate("board-minutes-bilingual", {
        tenantId: TEST_ACTOR.tenantId,
        workspaceId: TEST_ACTOR.workspaceId,
        createdBy: TEST_ACTOR.userId,
      });
      expect(minutesDoc.blocks.map(getBlockPlainText).join("\n")).toContain("កំណត់ហេតុប្រជុំ");

      expect(() =>
        buildDocumentFromTemplate("does-not-exist", {
          tenantId: TEST_ACTOR.tenantId,
          workspaceId: TEST_ACTOR.workspaceId,
          createdBy: TEST_ACTOR.userId,
        }),
      ).toThrowError(DocumentEngineError);
    });
  });

  describe("3. Khmer-grapheme-safe findAndReplaceInDocument", () => {
    it("never splits Khmer coeng subscripts or dependent vowels when matching base consonants, and honors matchCase, wholeBlock, and all flags", () => {
      const doc = buildDocumentFromTemplate("blank", {
        tenantId: TEST_ACTOR.tenantId,
        workspaceId: TEST_ACTOR.workspaceId,
        title: "Khmer Find & Replace",
        createdBy: TEST_ACTOR.userId,
      });
      doc.blocks = [
        {
          id: "blk_km",
          type: "paragraph",
          alignment: "left",
          runs: [
            // First word "ក្រុមហ៊ុន" starts with cluster "ក្រុ" (ក + ្ + រ + ុ); second word "កម្ពុជា" starts with standalone cluster "ក"
            { text: "ក្រុមហ៊ុនកម្ពុជា ", marks: { bold: true } },
            { text: "Portal", marks: { href: "https://example.com" } },
          ],
        },
        {
          id: "blk_case",
          type: "paragraph",
          alignment: "left",
          runs: [{ text: "Alpha alpha ALPHA" }],
        },
        {
          id: "blk_whole",
          type: "paragraph",
          alignment: "left",
          runs: [{ text: "Exact Whole Block" }],
        },
        {
          id: "blk_img",
          type: "image",
          src: VALID_PNG_DATA_URI,
          alt: "Alpha",
        },
      ];

      // 1. Searching "ក" must NOT match inside "ក្រុ" (coeng cluster) and ONLY match standalone "ក" in "កម្ពុជា"
      const kmRes = findAndReplaceInDocument(doc, {
        findText: "ក",
        replaceText: "ខ",
      });
      expect(kmRes.matchCount).toBe(1);
      expect(kmRes.replacedCount).toBe(1);
      const kmBlock = kmRes.document.blocks[0];
      expect(kmBlock?.type).toBe("paragraph");
      if (kmBlock?.type === "paragraph") {
        expect(kmBlock.runs[0]?.text).toBe("ក្រុមហ៊ុនខម្ពុជា ");
        expect(kmBlock.runs[0]?.marks?.bold).toBe(true);
        expect(kmBlock.runs[1]?.marks?.href).toBe("https://example.com");
        expect(analyzeKhmerText(kmBlock.runs[0]!.text).danglingCoengCount).toBe(0);
      }

      // 2. Searching partial "ក្រ" must NOT match "ក្រុ" because dependent vowel U+17BB belongs to the same grapheme cluster
      const partialRes = findAndReplaceInDocument(doc, {
        findText: "ក្រ",
        replaceText: "ខ",
      });
      expect(partialRes.matchCount).toBe(0);
      expect(partialRes.replacedCount).toBe(0);

      // 3. matchCase=true vs matchCase=false and all=false vs all=true
      const caseSensitive = findAndReplaceInDocument(doc, {
        findText: "Alpha",
        replaceText: "Beta",
        matchCase: true,
        all: true,
      });
      expect(caseSensitive.matchCount).toBe(1);
      expect(getBlockPlainText(caseSensitive.document.blocks[1]!)).toBe("Beta alpha ALPHA");

      const firstOnly = findAndReplaceInDocument(doc, {
        findText: "alpha",
        replaceText: "Gamma",
        matchCase: false,
        all: false,
      });
      expect(firstOnly.matchCount).toBe(3);
      expect(firstOnly.replacedCount).toBe(1);
      expect(getBlockPlainText(firstOnly.document.blocks[1]!)).toBe("Gamma alpha ALPHA");

      // 4. wholeBlock=true matches only exact full block text (and never touches ImageBlock)
      const wholeMiss = findAndReplaceInDocument(doc, {
        findText: "Whole Block",
        replaceText: "Updated",
        wholeBlock: true,
      });
      expect(wholeMiss.matchCount).toBe(0);

      const wholeHit = findAndReplaceInDocument(doc, {
        findText: "exact whole block",
        replaceText: "Replaced Block",
        matchCase: false,
        wholeBlock: true,
      });
      expect(wholeHit.matchCount).toBe(1);
      expect(wholeHit.replacedCount).toBe(1);
      expect(getBlockPlainText(wholeHit.document.blocks[2]!)).toBe("Replaced Block");
      expect(wholeHit.document.blocks[3]).toEqual(doc.blocks[3]);
    });
  });

  describe("4. DOCX & PDF Round-Trip with Links and Raster Images", () => {
    it("exports and re-imports DOCX preserving https/mailto links and PNG/JPEG/WebP images, and renders safe escaped PDF HTML", async () => {
      const doc = buildDocumentFromTemplate("blank", {
        tenantId: TEST_ACTOR.tenantId,
        workspaceId: TEST_ACTOR.workspaceId,
        title: "Round-Trip Links & Images",
        createdBy: TEST_ACTOR.userId,
      });
      doc.blocks = [
        {
          id: "blk_h",
          type: "heading",
          level: 1,
          alignment: "left",
          runs: [{ text: "សង្ខេបឯកសារ · Summary", marks: { bold: true, fontFamily: "Kantumruy Pro" } }],
        },
        {
          id: "blk_p_link",
          type: "paragraph",
          alignment: "left",
          runs: [
            { text: "Reference: " },
            { text: "Ministry Portal", marks: { bold: true, href: "https://example.com/report?a=1&b=2" } },
            { text: " · Email: " },
            { text: "audit@company.example", marks: { href: "mailto:audit@company.example" } },
          ],
        },
        {
          id: "img_png",
          type: "image",
          src: VALID_PNG_DATA_URI,
          alt: "Seal <PNG>",
          widthPx: 120,
          alignment: "center",
        },
        {
          id: "img_jpeg",
          type: "image",
          src: VALID_JPEG_DATA_URI,
          alt: "Photo JPEG",
          widthPx: 140,
        },
        {
          id: "img_webp",
          type: "image",
          src: VALID_WEBP_DATA_URI,
          alt: "Chart WebP",
          widthPx: 160,
        },
      ];

      // DOCX Export + ZIP inspection + Re-import
      const docxBuffer = await exportToDocxBuffer(doc);
      const zipEntries = unzipSync(docxBuffer);
      const docXml = Buffer.from(zipEntries["word/document.xml"]!).toString("utf8");
      const relsXml = Buffer.from(zipEntries["word/_rels/document.xml.rels"]!).toString("utf8");
      const contentTypesXml = Buffer.from(zipEntries["[Content_Types].xml"]!).toString("utf8");

      expect(docXml).toContain("w:hyperlink");
      expect(relsXml).toContain("https://example.com/report?a=1&amp;b=2");
      expect(relsXml).toContain("mailto:audit@company.example");
      expect(contentTypesXml).toContain("image/webp");
      expect(Object.keys(zipEntries).some((k) => k.startsWith("word/media/"))).toBe(true);

      const imported = await importFromDocxBuffer({
        buffer: docxBuffer,
        filename: "links-images.docx",
        tenantId: doc.tenantId,
        workspaceId: doc.workspaceId,
        actorId: TEST_ACTOR.userId,
      });

      const importedRuns = imported.document.blocks
        .filter((b): b is Extract<StudioDocument["blocks"][number], { type: "paragraph" }> => b.type === "paragraph")
        .flatMap((b) => b.runs);
      expect(importedRuns.some((r) => r.marks?.href === "https://example.com/report?a=1&b=2")).toBe(true);
      expect(importedRuns.some((r) => r.marks?.href === "mailto:audit@company.example")).toBe(true);

      const importedImages = imported.document.blocks.filter(
        (b): b is Extract<StudioDocument["blocks"][number], { type: "image" }> => b.type === "image",
      );
      expect(importedImages).toHaveLength(3);
      expect(importedImages.map((img) => img.src)).toEqual([
        VALID_PNG_DATA_URI,
        VALID_JPEG_DATA_URI,
        VALID_WEBP_DATA_URI,
      ]);
      expect(importedImages[0]?.alt).toBe("Seal <PNG>");
      expect(importedImages[1]?.alt).toBe("Photo JPEG");
      expect(importedImages[2]?.alt).toBe("Chart WebP");

      // PDF Printable HTML escaping & unsafe block rejection
      const adversarialDoc: StudioDocument = {
        ...doc,
        blocks: [
          ...doc.blocks,
          {
            id: "blk_xss_link",
            type: "paragraph",
            runs: [{ text: "Bad <script>alert(1)</script>", marks: { href: "javascript:alert(1)" } }],
          },
          {
            id: "img_svg_attack",
            type: "image",
            src: "data:image/svg+xml;base64,PHN2Zy8+",
            alt: 'bad" onerror="alert(1)',
          },
        ],
      };

      const printableHtml = buildPrintableHtml(adversarialDoc);
      expect(printableHtml).toContain(
        `<a href="https://example.com/report?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">`,
      );
      expect(printableHtml).toContain(
        `<a href="mailto:audit@company.example" target="_blank" rel="noopener noreferrer">`,
      );
      expect(printableHtml).toContain(`<img src="${VALID_PNG_DATA_URI}" alt="Seal &lt;PNG&gt;"`);
      expect(printableHtml).toContain(`<img src="${VALID_WEBP_DATA_URI}" alt="Chart WebP"`);
      expect(printableHtml).not.toContain("javascript:alert");
      expect(printableHtml).not.toContain("data:image/svg+xml");
      expect(printableHtml).not.toContain("<script>alert(1)</script>");
      expect(printableHtml).toContain("Blocked unsafe image");
    });
  });

  describe("5. Document Templates & Creation API Routes", () => {
    let server: http.Server;
    let baseUrl = "";

    beforeAll(async () => {
      const app = createApiApp({ inMemory: true });
      await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", () => {
          const addr = server.address();
          if (addr && typeof addr === "object") {
            baseUrl = `http://127.0.0.1:${addr.port}`;
          }
          resolve();
        });
      });
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it("serves GET /api/documents/templates and creates templated documents via POST /api/documents while rejecting invalid templates/links/images", async () => {
      const headers = {
        "Content-Type": "application/json",
        "x-workspace-role": "editor",
        "x-user-id": TEST_ACTOR.userId,
        "x-tenant-id": TEST_ACTOR.tenantId,
        "x-workspace-id": TEST_ACTOR.workspaceId,
      };

      const tplRes = await fetch(`${baseUrl}/api/documents/templates`, { headers });
      expect(tplRes.status).toBe(200);
      const tplJson = (await tplRes.json()) as { templates: typeof CORPORATE_DOCUMENT_TEMPLATES };
      expect(tplJson.templates).toHaveLength(5);
      expect(tplJson.templates.map((t) => t.templateId)).toContain("corporate-memo-km");

      // Create using corporate-memo-km without explicit language -> uses template's km language & blocks
      const createMemoRes = await fetch(`${baseUrl}/api/documents`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "សេចក្តីជូនដំណឹងផ្ទៃក្នុង",
          templateId: "corporate-memo-km",
        }),
      });
      expect(createMemoRes.status).toBe(201);
      const memoBody = (await createMemoRes.json()) as { document: StudioDocument };
      expect(memoBody.document.language).toBe("km");
      expect(memoBody.document.blocks.map(getBlockPlainText).join("\n")).toContain("លិខិតរដ្ឋបាល");

      // Create with unknown templateId -> 400
      const unknownRes = await fetch(`${baseUrl}/api/documents`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "Invalid",
          templateId: "non-existent-template",
        }),
      });
      expect(unknownRes.status).toBe(400);
      const unknownJson = (await unknownRes.json()) as { code: string };
      expect(unknownJson.code).toBe("UNKNOWN_TEMPLATE_ID");

      // Reject unsafe href & SVG image via API schema validation
      const unsafeLinkRes = await fetch(`${baseUrl}/api/documents`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "Unsafe Link",
          blocks: [
            {
              id: "blk_bad",
              type: "paragraph",
              runs: [{ text: "Click", marks: { href: "javascript:alert(1)" } }],
            },
          ],
        }),
      });
      expect(unsafeLinkRes.status).toBe(400);

      const unsafeImgRes = await fetch(`${baseUrl}/api/documents`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "Unsafe SVG",
          blocks: [
            {
              id: "img_svg",
              type: "image",
              src: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
              alt: "SVG",
            },
          ],
        }),
      });
      expect(unsafeImgRes.status).toBe(400);
    });
  });
});
