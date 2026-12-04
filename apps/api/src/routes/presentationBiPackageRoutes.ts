import type { Express, Request } from "express";
import { z } from "zod";
import type {
  ActorContext,
  ArtifactRevisionReference,
  PresentationSlide,
  PresentationTheme,
} from "@ai-office-suite/shared-contracts";
import type { ConcurrencyGate } from "./documentRoutes.ts";
import type { StudioArtifactStore } from "../studioArtifactStore.ts";
import {
  collectionPaginationQuerySchema,
  handleStudioRouteError,
  isValidStudioIdParam,
  safeStudioDownloadFilename,
  setNoStoreHeaders,
} from "./spreadsheetRoutes.ts";

const slideGeometrySchema = z.object({
  xIn: z.number().finite(),
  yIn: z.number().finite(),
  wIn: z.number().positive().finite(),
  hIn: z.number().positive().finite(),
  rotationDeg: z.number().finite().optional(),
});

const slideElementSchema = z.object({
  elementId: z.string().trim().min(1).max(120),
  type: z.enum(["text", "shape", "connector", "image", "table", "chart", "metric"]),
  bounds: slideGeometrySchema,
  zIndex: z.number().int(),
  locked: z.boolean(),
  altText: z.string().max(1_000),
}).passthrough();

const presentationSlideSchema = z.object({
  slideId: z.string().trim().min(1).max(120),
  order: z.number().int().min(1),
  layoutId: z.enum(["title", "kpi_summary", "chart_story", "table_focus", "comparison", "priorities"]),
  title: z.string().max(300),
  elements: z.array(slideElementSchema).max(200),
  speakerNotes: z.string().max(10_000),
  hidden: z.boolean().optional(),
  readingOrder: z.array(z.string().max(120)).max(200),
  sourceRefs: z.array(z.record(z.string(), z.unknown())).max(100),
});

const presentationThemeSchema: z.ZodType<PresentationTheme> = z.object({
  themeId: z.string().trim().min(1).max(120),
  version: z.number().int().min(1),
  name: z.string().trim().min(1).max(200),
  primaryColor: z.string().trim().min(1).max(40),
  accentColor: z.string().trim().min(1).max(40),
  backgroundColor: z.string().trim().min(1).max(40),
  textColor: z.string().trim().min(1).max(40),
  fontLatin: z.string().trim().min(1).max(100),
  fontKhmer: z.string().trim().min(1).max(100),
  slideWidthIn: z.number().positive(),
  slideHeightIn: z.number().positive(),
});

const createPresentationSchema = z.object({
  title: z.string().trim().min(1).max(200),
  language: z.enum(["en", "km", "bilingual"]).optional(),
  scopeLabel: z.string().trim().max(200).optional(),
  themeId: z.string().trim().max(120).optional(),
  slides: z.array(presentationSlideSchema).min(1).max(100).optional(),
});

const updatePresentationSchema = z.object({
  expectedRevision: z.number().int().min(1).max(2_147_483_647),
  title: z.string().trim().min(1).max(200).optional(),
  language: z.enum(["en", "km", "bilingual"]).optional(),
  scopeLabel: z.string().trim().max(200).optional(),
  themeId: z.string().trim().max(120).optional(),
  theme: presentationThemeSchema.optional(),
  slides: z.array(presentationSlideSchema).min(1).max(100),
});

const exportPptxSchema = z.object({
  includeSpeakerNotes: z.boolean().optional(),
  includeHiddenSlides: z.boolean().optional(),
});

const createBiReportSchema = z.object({
  title: z.string().trim().min(1).max(200),
  datasetManifestId: z.string().trim().min(1).max(160).optional(),
  datasetVersion: z.number().int().min(1).optional(),
});

const chartKindSchema = z.enum([
  "kpi",
  "bar",
  "column",
  "grouped_bar",
  "stacked_bar",
  "line",
  "pie",
  "table",
]);

const workspaceRoleSchema = z.enum([
  "owner",
  "administrator",
  "workspace_manager",
  "billing_admin",
  "auditor",
  "editor",
  "reviewer",
  "viewer",
]);

const biQuerySchema = z.object({
  departments: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  region: z.string().trim().max(80).optional(),
  currency: z.enum(["USD", "KHR"]).optional(),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  periodEndExclusive: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  language: z.enum(["en", "km"]).optional(),
  theme: z.enum(["light", "dark"]).optional(),
  interactionSeq: z.number().int().min(1).optional(),
  chartKindOverride: z.record(z.string().min(1).max(80), chartKindSchema).optional(),
  allowedDepartments: z.union([z.literal("ALL"), z.array(z.string().trim().min(1).max(80)).max(20)]).optional(),
  allowedColumns: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  dataScopePolicy: z
    .object({
      policyId: z.string().trim().min(1).max(120).optional(),
      policyVersion: z.number().int().min(1).optional(),
      principalRole: workspaceRoleSchema.optional(),
      allowedDepartments: z.union([z.literal("ALL"), z.array(z.string().trim().min(1).max(80)).max(20)]).optional(),
      allowedColumns: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
      canExportUnderlyingDetail: z.boolean().optional(),
      canPublish: z.boolean().optional(),
    })
    .optional(),
});

const pushToDeckSchema = z.object({
  presentationId: z.string().trim().min(1).max(160).optional(),
  slideId: z.string().trim().min(1).max(120).optional(),
  visualId: z.string().trim().min(1).max(120).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  departments: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  region: z.string().trim().max(80).optional(),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  periodEndExclusive: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  language: z.enum(["en", "km"]).optional(),
});

const createReportingPackageSchema = z.object({
  title: z.string().trim().min(1).max(200),
  reportingPeriod: z
    .object({
      start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      endExclusive: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    })
    .optional(),
  classification: z.enum(["public", "internal", "confidential", "restricted"]).optional(),
  audiencePolicy: z.string().trim().min(1).max(120).optional(),
  artifactIds: z.array(z.string().trim().min(1).max(160)).max(50).optional(),
  artifactRevisions: z
    .array(
      z.object({
        artifactId: z.string().trim().min(1).max(160),
        kind: z.enum(["document", "spreadsheet", "presentation", "dashboard", "dataset", "reporting_package"]),
        revision: z.number().int().min(1),
        contentSha256: z.string().regex(/^[a-f0-9]{64}$/i),
        restoredFromRevision: z.number().int().min(1).optional(),
        createdBy: z.string().trim().min(1).max(120),
        createdAt: z.string().trim().min(1).max(80),
      }),
    )
    .max(50)
    .optional(),
});

const approvePackageSchema = z.object({
  packageVersion: z.number().int().min(1).optional(),
});

const publishPackageSchema = z.object({
  packageVersion: z.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
  deliveryTarget: z.string().trim().max(120).optional(),
  externalTarget: z.string().trim().max(300).optional(),
  externalDeliveryTargets: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
  destinationUrl: z.string().trim().max(500).optional(),
  webhookUrl: z.string().trim().max(500).optional(),
  emailRecipients: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
});

export interface PresentationBiPackageRoutesDeps {
  store: StudioArtifactStore;
  getActor: (req: Request) => ActorContext;
  pdfExportGate?: ConcurrencyGate;
}

export function registerPresentationBiPackageRoutes(
  app: Express,
  deps: PresentationBiPackageRoutesDeps,
): void {
  const { store, getActor, pdfExportGate } = deps;

  // =========================================================================
  // PRESENTATION STUDIO ROUTES
  // =========================================================================

  app.get("/api/presentations", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const parsedQuery = collectionPaginationQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        res.status(400).json({ error: "Invalid pagination query", code: "VALIDATION_ERROR", issues: parsedQuery.error.issues });
        return;
      }
      const page = await store.listPresentationsPage(actor, parsedQuery.data);
      res.json({ presentations: page.items, total: page.total, limit: page.limit, offset: page.offset });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/presentations", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const parsed = createPresentationSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid presentation payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const presentation = await store.createPresentation(actor, {
        ...parsed.data,
        slides: parsed.data.slides as unknown as PresentationSlide[] | undefined,
      });
      res.status(201).json({ presentation });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.get("/api/presentations/:id", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid presentation id", code: "INVALID_PRESENTATION_ID" });
        return;
      }
      const actor = getActor(req);
      const presentation = await store.getPresentation(actor, req.params.id);
      res.json({ presentation });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.put("/api/presentations/:id", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid presentation id", code: "INVALID_PRESENTATION_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = updatePresentationSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid presentation update payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const presentation = await store.updatePresentation(actor, req.params.id, {
        ...parsed.data,
        slides: parsed.data.slides as unknown as PresentationSlide[],
      });
      res.json({ presentation });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/presentations/:id/export/pptx", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid presentation id", code: "INVALID_PRESENTATION_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = exportPptxSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid PPTX export payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const result = await store.exportPresentationPptx(actor, req.params.id, {
        includeSpeakerNotes: parsed.data.includeSpeakerNotes ?? true,
        includeHiddenSlides: parsed.data.includeHiddenSlides ?? false,
      });
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      );
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${safeStudioDownloadFilename(result.filename, "presentation.pptx")}"`,
      );
      res.send(result.buffer);
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/presentations/:id/export/pdf", async (req, res, next) => {
    const release = pdfExportGate ? pdfExportGate.tryAcquire() : () => undefined;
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
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid presentation id", code: "INVALID_PRESENTATION_ID" });
        return;
      }
      const actor = getActor(req);
      const result = await store.exportPresentationPdf(actor, req.params.id);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${safeStudioDownloadFilename(result.filename, "presentation.pdf")}"`,
      );
      res.setHeader("X-Pdf-Engine", result.engine);
      res.send(result.pdfBuffer);
    } catch (err) {
      handleStudioRouteError(err, res, next);
    } finally {
      release();
    }
  });

  // =========================================================================
  // INTELLIGENCE BI STUDIO ROUTES
  // =========================================================================

  app.get("/api/bi/reports", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const parsedQuery = collectionPaginationQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        res.status(400).json({ error: "Invalid pagination query", code: "VALIDATION_ERROR", issues: parsedQuery.error.issues });
        return;
      }
      const page = await store.listBiReportsPage(actor, parsedQuery.data);
      res.json({ reports: page.items, total: page.total, limit: page.limit, offset: page.offset });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/bi/reports", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const parsed = createBiReportSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid BI report payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const report = await store.createBiReport(actor, parsed.data);
      res.status(201).json({ report });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.get("/api/bi/reports/:id", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid BI report id", code: "INVALID_REPORT_ID" });
        return;
      }
      const actor = getActor(req);
      const report = await store.getBiReport(actor, req.params.id);
      res.json({ report });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/bi/reports/:id/query", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid BI report id", code: "INVALID_REPORT_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = biQuerySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid BI query payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const mergedPolicy = {
        ...parsed.data.dataScopePolicy,
        ...(parsed.data.allowedDepartments !== undefined
          ? { allowedDepartments: parsed.data.allowedDepartments }
          : {}),
        ...(parsed.data.allowedColumns !== undefined
          ? { allowedColumns: parsed.data.allowedColumns }
          : {}),
      };
      const result = await store.queryBiReport(actor, req.params.id, {
        departments: parsed.data.departments,
        region: parsed.data.region,
        currency: parsed.data.currency,
        periodStart: parsed.data.periodStart,
        periodEndExclusive: parsed.data.periodEndExclusive,
        language: parsed.data.language,
        theme: parsed.data.theme,
        interactionSeq: parsed.data.interactionSeq,
        chartKindOverride: parsed.data.chartKindOverride,
        dataScopePolicy: Object.keys(mergedPolicy).length > 0 ? mergedPolicy : undefined,
      });
      res.json(result);
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/bi/reports/:id/push-to-deck", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid BI report id", code: "INVALID_REPORT_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = pushToDeckSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid push-to-deck payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const result = await store.pushBiReportToDeck(actor, req.params.id, parsed.data);
      res.json(result);
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  // =========================================================================
  // WORKFLOW REPORTING PACKAGES & OUTBOX ROUTES
  // =========================================================================

  app.get("/api/workflow/packages", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const parsedQuery = collectionPaginationQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        res.status(400).json({ error: "Invalid pagination query", code: "VALIDATION_ERROR", issues: parsedQuery.error.issues });
        return;
      }
      const page = await store.listReportingPackagesPage(actor, parsedQuery.data);
      res.json({ packages: page.items, total: page.total, limit: page.limit, offset: page.offset });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/workflow/packages", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const parsed = createReportingPackageSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid reporting package payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const created = await store.createReportingPackage(actor, {
        ...parsed.data,
        artifactRevisions: parsed.data.artifactRevisions as ArtifactRevisionReference[] | undefined,
      });
      res.status(201).json({ package: created });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.get("/api/workflow/packages/:id", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid package id", code: "INVALID_PACKAGE_ID" });
        return;
      }
      const actor = getActor(req);
      const pkg = await store.getReportingPackage(actor, req.params.id);
      res.json({ package: pkg });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/workflow/packages/:id/approve", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid package id", code: "INVALID_PACKAGE_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = approvePackageSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid approve payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const approved = await store.approveReportingPackage(actor, req.params.id, parsed.data.packageVersion);
      res.json({ package: approved });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/workflow/packages/:id/publish", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid package id", code: "INVALID_PACKAGE_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = publishPackageSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid publish payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const result = await store.publishReportingPackage(actor, req.params.id, parsed.data);
      res.json(result);
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.get("/api/workflow/outbox", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const parsedQuery = collectionPaginationQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        res.status(400).json({ error: "Invalid pagination query", code: "VALIDATION_ERROR", issues: parsedQuery.error.issues });
        return;
      }
      const page = await store.listOutboxEventsPage(actor, parsedQuery.data);
      res.json({ events: page.items, total: page.total, limit: page.limit, offset: page.offset });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });
}
