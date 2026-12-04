import type { Express, Request } from "express";
import type { ActorContext } from "@ai-office-suite/shared-contracts";
import {
  buildDocumentFromTemplate,
  computeDocumentRevisionDiff,
  CORPORATE_DOCUMENT_TEMPLATES,
  getDocumentTemplateSummary,
} from "@ai-office-suite/document-engine";
import {
  createDocumentSchema,
  importDocxRequestSchema,
  listDocumentsQuerySchema,
  paginationQuerySchema,
  restoreVersionRequestSchema,
  updateDocumentSchema,
} from "@ai-office-suite/validation";
import type { CreateDocumentGatewayInput, DocumentGateway } from "../documentGateway.ts";

const MAX_PG_INT32 = 2_147_483_647;
const MAX_DOCX_IMPORT_BYTES = 10 * 1024 * 1024;
const SAFE_DOCUMENT_ID_PARAM = /^[^\s/\\]{1,160}$/;

export function parseStrictRevisionParam(raw: string): number | null {
  if (!/^\d{1,10}$/.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_PG_INT32) return null;
  return n;
}

export function isValidDocumentIdParam(raw: string): boolean {
  return SAFE_DOCUMENT_ID_PARAM.test(raw) && !raw.includes("..");
}

export function safeDownloadFilename(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "");
  return cleaned.slice(0, 120) || "document";
}

export interface ConcurrencyGate {
  tryAcquire(): (() => void) | null;
  getActive(): number;
}

export interface DocumentRoutesDeps {
  gateway: DocumentGateway;
  getActor: (req: Request) => ActorContext;
  pdfExportGate: ConcurrencyGate;
}

export function registerDocumentRoutes(app: Express, deps: DocumentRoutesDeps): void {
  const { gateway, getActor, pdfExportGate } = deps;

  app.param("id", (_req, res, next, idValue: string) => {
    if (!isValidDocumentIdParam(idValue)) {
      res.status(400).json({ error: "Invalid document id parameter", code: "INVALID_DOCUMENT_ID" });
      return;
    }
    next();
  });

  app.get("/api/documents", async (req, res, next) => {
    try {
      const actor = getActor(req);
      const parsed = listDocumentsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid document list query", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const page = await gateway.listDocuments(actor, parsed.data);
      res.json(page);
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/documents/templates", (req, res, next) => {
    try {
      getActor(req);
      res.json({ templates: CORPORATE_DOCUMENT_TEMPLATES });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/documents", async (req, res, next) => {
    try {
      const actor = getActor(req);
      const parsed = createDocumentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid document payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const rawBody = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const explicitLanguage = typeof rawBody.language === "string" ? parsed.data.language : undefined;

      let gatewayInput: CreateDocumentGatewayInput = {
        title: parsed.data.title ?? "Untitled Document",
        language: parsed.data.language,
        ...(parsed.data.layout ? { layout: parsed.data.layout } : {}),
        ...(parsed.data.blocks ? { blocks: parsed.data.blocks } : {}),
      };

      if (parsed.data.templateId) {
        if (!getDocumentTemplateSummary(parsed.data.templateId)) {
          res.status(400).json({
            error: `Unknown document template '${parsed.data.templateId}'.`,
            code: "UNKNOWN_TEMPLATE_ID",
          });
          return;
        }
        const templated = buildDocumentFromTemplate(parsed.data.templateId, {
          tenantId: actor.tenantId,
          workspaceId: actor.workspaceId,
          ...(parsed.data.title ? { title: parsed.data.title } : {}),
          ...(explicitLanguage ? { language: explicitLanguage } : {}),
          ...(parsed.data.layout ? { layout: parsed.data.layout } : {}),
          createdBy: actor.userId,
        });
        gatewayInput = {
          title: templated.title,
          language: templated.language,
          layout: templated.layout,
          blocks:
            parsed.data.blocks && parsed.data.blocks.length > 0
              ? parsed.data.blocks
              : templated.blocks,
        };
      }

      const created = await gateway.createDocument(actor, gatewayInput);
      res.status(201).json({ document: created });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/documents/seed-bilingual-fixture", async (req, res, next) => {
    try {
      const actor = getActor(req);
      const created = await gateway.seedBilingualFixture(actor);
      res.status(201).json({ document: created });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/documents/import/docx", async (req, res, next) => {
    try {
      const actor = getActor(req);
      const parsed = importDocxRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid DOCX import payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const buffer = Buffer.from(parsed.data.contentBase64, "base64");
      if (buffer.byteLength > MAX_DOCX_IMPORT_BYTES) {
        res.status(413).json({
          error: "Decoded DOCX exceeds 10 MB maximum upload size.",
          code: "PAYLOAD_TOO_LARGE",
        });
        return;
      }
      const imported = await gateway.importDocx(actor, parsed.data.filename, buffer);
      res.status(201).json(imported);
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/documents/:id", async (req, res, next) => {
    try {
      const actor = getActor(req);
      const doc = await gateway.getDocument(actor, req.params.id);
      res.json({ document: doc });
    } catch (err) {
      next(err);
    }
  });

  app.put("/api/documents/:id", async (req, res, next) => {
    try {
      const actor = getActor(req);
      const parsed = updateDocumentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid update payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const updated = await gateway.updateDocument(actor, req.params.id, parsed.data);
      res.json({ document: updated });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/documents/:id/versions", async (req, res, next) => {
    try {
      const actor = getActor(req);
      const parsed = paginationQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid pagination query", code: "VALIDATION_ERROR", details: parsed.error.flatten() });
        return;
      }
      const page = await gateway.listVersionsPage(actor, req.params.id, {
        ...(typeof parsed.data.limit === "number" ? { limit: parsed.data.limit } : {}),
        ...(typeof parsed.data.offset === "number" ? { offset: parsed.data.offset } : {}),
        ...(parsed.data.order ? { order: parsed.data.order } : {}),
      });
      res.json(page);
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/documents/:id/versions/:fromRev/diff/:toRev", async (req, res, next) => {
    try {
      const actor = getActor(req);
      const fromRev = parseStrictRevisionParam(req.params.fromRev);
      const toRev = parseStrictRevisionParam(req.params.toRev);
      if (fromRev === null || toRev === null) {
        res.status(400).json({ error: "Invalid revision numbers (must be integers 1..2147483647)", code: "VALIDATION_ERROR" });
        return;
      }
      const { fromDoc, toDoc } = await gateway.getVersionsForDiff(actor, req.params.id, fromRev, toRev);
      if (!fromDoc || !toDoc) {
        res.status(404).json({ error: "Requested document revision not found", code: "VERSION_NOT_FOUND" });
        return;
      }
      const diff = computeDocumentRevisionDiff(fromDoc, toDoc);
      res.json({ diff });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/documents/:id/versions/:revision/restore", async (req, res, next) => {
    try {
      const actor = getActor(req);
      const rev = parseStrictRevisionParam(req.params.revision);
      if (rev === null) {
        res.status(400).json({ error: "Invalid revision number (must be integer 1..2147483647)", code: "VALIDATION_ERROR" });
        return;
      }
      const bodyParsed = restoreVersionRequestSchema.safeParse(req.body ?? {});
      if (!bodyParsed.success) {
        res.status(400).json({ error: "Invalid restore request body", code: "VALIDATION_ERROR", details: bodyParsed.error.flatten() });
        return;
      }
      const restored = await gateway.restoreVersion(
        actor,
        req.params.id,
        rev,
        typeof bodyParsed.data.expectedRevision === "number"
          ? { expectedRevision: bodyParsed.data.expectedRevision }
          : undefined,
      );
      res.json({ document: restored });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/documents/:id/export/docx", async (req, res, next) => {
    try {
      const actor = getActor(req);
      const { buffer, filename } = await gateway.exportDocx(actor, req.params.id);
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      );
      res.setHeader("Content-Disposition", `attachment; filename="${safeDownloadFilename(filename)}"`);
      res.send(buffer);
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/documents/:id/export/pdf", async (req, res, next) => {
    const release = pdfExportGate.tryAcquire();
    if (!release) {
      res.setHeader("Retry-After", "2");
      res.status(503).json({
        error: "PDF export workers are currently at capacity. Please retry shortly.",
        code: "SERVICE_BUSY",
        retryAfterSeconds: 2,
      });
      return;
    }
    try {
      const actor = getActor(req);
      const result = await gateway.exportPdf(actor, req.params.id);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${safeDownloadFilename(result.filename)}"`);
      res.setHeader("X-Pdf-Engine", result.engine);
      res.send(result.pdfBuffer);
    } catch (err) {
      next(err);
    } finally {
      release();
    }
  });

  app.get("/api/documents/:id/audit", async (req, res, next) => {
    try {
      const actor = getActor(req);
      const parsed = paginationQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid pagination query", code: "VALIDATION_ERROR", details: parsed.error.flatten() });
        return;
      }
      const page = await gateway.listAuditEventsPage(actor, req.params.id, {
        ...(typeof parsed.data.limit === "number" ? { limit: parsed.data.limit } : {}),
        ...(typeof parsed.data.offset === "number" ? { offset: parsed.data.offset } : {}),
      });
      res.json(page);
    } catch (err) {
      next(err);
    }
  });
}
