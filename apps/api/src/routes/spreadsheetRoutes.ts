import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import type {
  ActorContext,
  SpreadsheetCellRecord,
  SpreadsheetWorksheet,
} from "@ai-office-suite/shared-contracts";
import { AuthorizationError } from "@ai-office-suite/authorization";
import {
  SpreadsheetAiError,
  WorkbookInteroperabilityError,
} from "@ai-office-suite/calculation-engine";
import { DatabaseConflictError } from "@ai-office-suite/database";
import { PdfExportError } from "@ai-office-suite/file-conversion";
import { AuthenticationError } from "@ai-office-suite/identity";
import {
  ChartAdapterError,
  IntelligenceEngineError,
} from "@ai-office-suite/intelligence-engine";
import {
  IntegrationError,
  IntegrationPersistenceError,
} from "@ai-office-suite/integration-engine";
import { PresentationEngineError } from "@ai-office-suite/presentation-engine";
import { WorkerIsolationError } from "@ai-office-suite/workers";
import { StudioStoreError, type SignedSpreadsheetOperationProposal, type StudioArtifactStore } from "../studioArtifactStore.ts";

const SAFE_STUDIO_ID_PARAM = /^[A-Za-z0-9._-]{1,160}$/;

export function isValidStudioIdParam(raw: string): boolean {
  return SAFE_STUDIO_ID_PARAM.test(raw) && !raw.includes("..");
}

export function safeStudioDownloadFilename(raw: string, fallback = "artifact"): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "");
  return cleaned.slice(0, 120) || fallback;
}

export function setNoStoreHeaders(res: Response): void {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
}

export const collectionPaginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
});

export function paginateCollection<T>(
  items: readonly T[],
  options?: { limit?: number; offset?: number },
): { items: T[]; total: number; limit: number; offset: number } {
  const limit =
    typeof options?.limit === "number" && Number.isFinite(options.limit)
      ? Math.max(1, Math.min(200, Math.trunc(options.limit)))
      : 50;
  const offset =
    typeof options?.offset === "number" && Number.isFinite(options.offset)
      ? Math.max(0, Math.min(100_000, Math.trunc(options.offset)))
      : 0;
  return {
    items: items.slice(offset, offset + limit),
    total: items.length,
    limit,
    offset,
  };
}

export function handleStudioRouteError(err: unknown, res: Response, next: NextFunction): void {
  if (
    err instanceof StudioStoreError ||
    err instanceof SpreadsheetAiError ||
    err instanceof WorkbookInteroperabilityError ||
    err instanceof PresentationEngineError ||
    err instanceof IntelligenceEngineError ||
    err instanceof IntegrationError ||
    err instanceof IntegrationPersistenceError ||
    err instanceof PdfExportError ||
    err instanceof ChartAdapterError ||
    err instanceof AuthorizationError ||
    err instanceof AuthenticationError ||
    err instanceof DatabaseConflictError ||
    err instanceof WorkerIsolationError
  ) {
    res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
    return;
  }
  next(err);
}

const excelErrorSchema = z.enum([
  "#DIV/0!",
  "#REF!",
  "#VALUE!",
  "#NAME?",
  "#N/A",
  "#NUM!",
  "#SPILL!",
  "#CYCLE!",
]);

const cellRecordSchema: z.ZodType<SpreadsheetCellRecord> = z.object({
  value: z.union([z.number(), z.string().max(20_000), z.boolean(), z.null()]),
  formula: z.string().max(4_000).optional(),
  evaluatedValue: z
    .union([
      z.number(),
      z.string().max(20_000),
      z.boolean(),
      z.null(),
      z.object({ error: excelErrorSchema, detail: z.string().max(400).optional() }),
    ])
    .optional(),
  numberFormat: z.string().max(120).optional(),
  currency: z.enum(["USD", "KHR", "NONE"]).optional(),
  protected: z.boolean().optional(),
  unsupportedWarning: z.string().max(400).optional(),
});

const worksheetSchema: z.ZodType<SpreadsheetWorksheet> = z.object({
  sheetId: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(120),
  cells: z.record(z.string().regex(/^[A-Za-z]{1,3}\d{1,7}$/), cellRecordSchema),
});

const createSpreadsheetSchema = z.object({
  title: z.string().trim().min(1).max(200),
  dateSystem: z.enum(["1900", "1904"]).optional(),
  sheets: z.array(worksheetSchema).min(1).max(50).optional(),
});

const updateSpreadsheetSchema = z.object({
  expectedRevision: z.number().int().min(1).max(2_147_483_647),
  title: z.string().trim().min(1).max(200).optional(),
  dateSystem: z.enum(["1900", "1904"]).optional(),
  sheets: z.array(worksheetSchema).min(1).max(50),
});

const evaluateSpreadsheetSchema = z.object({
  sheets: z.array(worksheetSchema).min(1).max(50).optional(),
  persist: z.boolean().optional(),
  expectedRevision: z.number().int().min(1).max(2_147_483_647).optional(),
});

const exportCsvSchema = z.object({
  sheetName: z.string().trim().min(1).max(120).optional(),
  format: z.enum(["csv", "json"]).optional(),
});

const spreadsheetAiPlanSchema = z.object({
  sheetName: z.string().trim().min(1).max(120).optional(),
  targetRange: z.string().trim().min(2).max(40),
  command: z.string().trim().min(1).max(2_000),
  inputLanguage: z.enum(["en", "km"]).default("en"),
  source: z.enum(["typed_ai", "voice_command"]).default("typed_ai"),
});

const spreadsheetAiProposalSchema = z.object({
  operationId: z.string().trim().min(1).max(120),
  workbookId: z.string().trim().min(1).max(160),
  expectedRevision: z.number().int().min(1).max(2_147_483_647),
  sheetName: z.string().trim().min(1).max(120),
  targetRange: z.string().trim().min(2).max(40),
  action: z.enum([
    "set_range_formula",
    "set_cell_value",
    "format_currency",
    "create_sheet",
    "undo_last",
  ]),
  formula: z.string().max(4_000).optional(),
  fillMode: z.enum(["adjust_relative_references", "fixed"]).optional(),
  currencyDisplayOnly: z.enum(["USD", "KHR"]).optional(),
  requiresApproval: z.boolean(),
  blockedReason: z.string().max(1_000).optional(),
  inputLanguage: z.enum(["en", "km"]),
  source: z.enum(["manual", "typed_ai", "voice_command"]),
  originalCommand: z.string().max(2_000),
  explanation: z.string().max(2_000),
  createdAt: z.string().max(80).optional(),
  proposalSignature: z.string().max(256).optional(),
});

const spreadsheetAiApplySchema = z.object({
  proposal: spreadsheetAiProposalSchema,
  approved: z.boolean(),
});

export interface SpreadsheetRoutesDeps {
  store: StudioArtifactStore;
  getActor: (req: Request) => ActorContext;
}

export function registerSpreadsheetRoutes(app: Express, deps: SpreadsheetRoutesDeps): void {
  const { store, getActor } = deps;

  app.get("/api/spreadsheets", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const parsedQuery = collectionPaginationQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        res.status(400).json({ error: "Invalid pagination query", code: "VALIDATION_ERROR", issues: parsedQuery.error.issues });
        return;
      }
      const page = await store.listSpreadsheetsPage(actor, parsedQuery.data);
      res.json({ spreadsheets: page.items, total: page.total, limit: page.limit, offset: page.offset });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/spreadsheets", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const parsed = createSpreadsheetSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid spreadsheet payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const spreadsheet = await store.createSpreadsheet(actor, parsed.data);
      res.status(201).json({ spreadsheet });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.get("/api/spreadsheets/:id", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid spreadsheet id", code: "INVALID_SPREADSHEET_ID" });
        return;
      }
      const actor = getActor(req);
      const spreadsheet = await store.getSpreadsheet(actor, req.params.id);
      res.json({ spreadsheet });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.put("/api/spreadsheets/:id", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid spreadsheet id", code: "INVALID_SPREADSHEET_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = updateSpreadsheetSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid spreadsheet update payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const spreadsheet = await store.updateSpreadsheet(actor, req.params.id, parsed.data);
      res.json({ spreadsheet });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/spreadsheets/:id/evaluate", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid spreadsheet id", code: "INVALID_SPREADSHEET_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = evaluateSpreadsheetSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid evaluate payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const result = await store.evaluateSpreadsheet(actor, req.params.id, parsed.data);
      res.json(result);
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/spreadsheets/:id/export/csv", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid spreadsheet id", code: "INVALID_SPREADSHEET_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = exportCsvSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid CSV export payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const report = await store.exportSpreadsheetCsv(actor, req.params.id, parsed.data.sheetName);
      if (parsed.data.format === "json" || req.query.format === "json") {
        res.json(report);
        return;
      }
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${safeStudioDownloadFilename(report.filename, "spreadsheet.csv")}"`);
      res.setHeader("X-Neutralized-Formula-Cells", String(report.neutralizedFormulaCells));
      res.send(report.csv);
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/spreadsheets/:id/export/xlsx", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid spreadsheet id", code: "INVALID_SPREADSHEET_ID" });
        return;
      }
      const actor = getActor(req);
      const { buffer, filename } = await store.exportSpreadsheetXlsx(actor, req.params.id);
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${safeStudioDownloadFilename(filename, "spreadsheet.xlsx")}"`);
      res.send(buffer);
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/spreadsheets/:id/ai/plan", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid spreadsheet id", code: "INVALID_SPREADSHEET_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = spreadsheetAiPlanSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid spreadsheet AI plan payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const proposal = await store.planSpreadsheetAi(actor, req.params.id, parsed.data);
      res.json({ proposal });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });

  app.post("/api/spreadsheets/:id/ai/apply", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid spreadsheet id", code: "INVALID_SPREADSHEET_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = spreadsheetAiApplySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid spreadsheet AI apply payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const spreadsheet = await store.applySpreadsheetAi(
        actor,
        req.params.id,
        parsed.data.proposal as SignedSpreadsheetOperationProposal,
        parsed.data.approved,
      );
      res.json({ spreadsheet, appliedOperationId: parsed.data.proposal.operationId });
    } catch (err) {
      handleStudioRouteError(err, res, next);
    }
  });
}
