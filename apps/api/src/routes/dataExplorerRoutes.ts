import { createHash, randomUUID } from "node:crypto";
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import type {
  ActorContext,
  DashboardCanvasTile,
  ExplorerAnalysisResponse,
  ExplorerDatasetSummary,
  ExplorerPivotRequest,
} from "@ai-office-suite/shared-contracts";
import {
  applyExplorerFilters,
  buildExplorerChartSpec,
  computeCorrelationMatrix,
  computeLinearTrendForecast,
  CURATED_EXPLORER_SAMPLES,
  DataExplorerError,
  detectExplorerAnomalies,
  escapeSafeExplorerCsvCell,
  extractColumnsFromRows,
  generateExplorerInsights,
  planExplorerQuestion,
  profileExplorerDataset,
  runExplorerPivot,
} from "@ai-office-suite/analytics-engine";
import {
  assertCanPerform,
  assertPolicyAllowed,
  assertTenantWorkspaceAccess,
} from "@ai-office-suite/authorization";
import { stageCsvSource, stageXlsxSource } from "@ai-office-suite/data-processing";
import { renderChartSpecToSvg } from "@ai-office-suite/intelligence-engine";
import { scanForUnsafeAnalyticalInput, validateChartSpecSafety } from "@ai-office-suite/validation";
import type { IsolatedParserWorkerClient } from "@ai-office-suite/workers";
import type { DocumentGateway } from "../documentGateway.ts";
import type { DashboardStudioStore } from "./dashboardStudioRoutes.ts";
import type { ConcurrencyGate } from "./documentRoutes.ts";
import {
  collectionPaginationQuerySchema,
  handleStudioRouteError,
  isValidStudioIdParam,
  paginateCollection,
  safeStudioDownloadFilename,
  setNoStoreHeaders,
} from "./spreadsheetRoutes.ts";

const MAX_DATASETS_PER_WORKSPACE = 40;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const UNSAFE_EXTENSION_RE = /\.(?:xlsm|xlsb|docm|dotm|exe|bat|cmd|ps1|sh)$/i;

interface StoredExplorerDataset {
  datasetId: string;
  tenantId: string;
  workspaceId: string;
  name: string;
  nameKm?: string;
  sourceType: "sample" | "csv" | "xlsx";
  columns: string[];
  rows: Array<Record<string, unknown>>;
  isSample: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

const filterRuleSchema = z.object({
  column: z.string().trim().min(1).max(160),
  operator: z.enum(["eq", "neq", "contains", "gt", "gte", "lt", "lte", "in", "is_null", "not_null"]),
  value: z.union([z.string().max(400), z.number().finite(), z.boolean(), z.null()]).optional(),
  values: z.array(z.union([z.string().max(400), z.number().finite()])).max(50).optional(),
});

const analyzeBodySchema = z.object({
  groupBy: z.string().trim().min(1).max(160).optional(),
  pivotColumn: z.string().trim().min(1).max(160).optional(),
  valueColumn: z.string().trim().min(1).max(160).optional(),
  aggregation: z.enum(["sum", "avg", "count", "min", "max", "median"]).optional(),
  chartKind: z.enum(["bar", "stacked_bar", "line", "donut", "scatter"]).optional(),
  filters: z.array(filterRuleSchema).max(20).optional(),
  sortBy: z.enum(["value_desc", "value_asc", "label_asc", "label_desc"]).optional(),
  limit: z.number().int().min(1).max(500).optional(),
  whatIfMultiplier: z.number().finite().min(0.1).max(5).optional(),
  whatIfLabel: z.string().trim().max(120).optional(),
  trendXColumn: z.string().trim().min(1).max(160).optional(),
  trendYColumn: z.string().trim().min(1).max(160).optional(),
  forecastPeriods: z.number().int().min(1).max(12).optional(),
  theme: z.enum(["dark", "light"]).optional(),
  language: z.enum(["en", "km"]).optional(),
});

const uploadBodySchema = z
  .object({
    filename: z.string().trim().min(1).max(180),
    name: z.string().trim().min(1).max(200).optional(),
    csvText: z.string().max(5_000_000).optional(),
    xlsxBase64: z.string().max(7_000_000).optional(),
    delimiter: z.enum(["auto", ",", ";", "\t"]).optional(),
    sheetName: z.string().trim().min(1).max(120).optional(),
  })
  .refine((v) => Boolean(v.csvText || v.xlsxBase64), {
    message: "Either csvText or xlsxBase64 must be provided.",
  });

const askBodySchema = z.object({
  question: z.string().trim().min(1).max(1200),
  inputLanguage: z.enum(["en", "km"]).optional(),
  theme: z.enum(["dark", "light"]).optional(),
  filters: z.array(filterRuleSchema).max(20).optional(),
});

const exportCsvBodySchema = analyzeBodySchema.extend({
  mode: z.enum(["pivot", "filtered"]).default("pivot"),
});

const sendToDashboardBodySchema = analyzeBodySchema.extend({
  dashboardId: z.string().trim().min(1).max(160).optional(),
  dashboardTitle: z.string().trim().min(1).max(200).optional(),
  tileTitle: z.string().trim().min(1).max(200).optional(),
  paletteId: z.enum(["sovereign", "powerbi_vivid", "emerald_ledger", "executive_sunset"]).optional(),
});

function scopeKey(tenantId: string, workspaceId: string): string {
  return `${tenantId}::${workspaceId}`;
}

function itemKey(tenantId: string, workspaceId: string, datasetId: string): string {
  return `${tenantId}::${workspaceId}::${datasetId}`;
}

function scanAnalysisStrings(input: z.infer<typeof analyzeBodySchema>): void {
  const texts: string[] = [];
  if (input.whatIfLabel) texts.push(input.whatIfLabel);
  for (const f of input.filters ?? []) {
    if (typeof f.value === "string") texts.push(f.value);
    for (const v of f.values ?? []) {
      if (typeof v === "string") texts.push(v);
    }
  }
  for (const t of texts) {
    const check = scanForUnsafeAnalyticalInput(t);
    if (!check.safe) {
      throw new DataExplorerError(400, "PROMPT_INJECTION_BLOCKED", check.reasons.join(" "));
    }
  }
}

export interface DataExplorerRoutesDeps {
  gateway: DocumentGateway;
  getActor: (req: Request) => ActorContext;
  dashboardStore?: DashboardStudioStore;
  dataPrepGate?: ConcurrencyGate;
  parserWorker?: IsolatedParserWorkerClient;
}

export function registerDataExplorerRoutes(app: Express, deps: DataExplorerRoutesDeps): void {
  const { gateway, getActor, dashboardStore, dataPrepGate, parserWorker } = deps;
  const datasets = new Map<string, StoredExplorerDataset>();
  const seededScopes = new Set<string>();

  const handleErr = (err: unknown, res: Response, next: NextFunction): void => {
    if (err instanceof DataExplorerError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    handleStudioRouteError(err, res, next);
  };

  const ensureSeededForScope = (actor: ActorContext): void => {
    const sk = scopeKey(actor.tenantId, actor.workspaceId);
    if (seededScopes.has(sk)) return;
    seededScopes.add(sk);

    const now = new Date().toISOString();
    for (const sample of CURATED_EXPLORER_SAMPLES) {
      const cols = extractColumnsFromRows(sample.rows);
      datasets.set(itemKey(actor.tenantId, actor.workspaceId, sample.datasetId), {
        datasetId: sample.datasetId,
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        name: sample.name,
        nameKm: sample.nameKm,
        sourceType: "sample",
        columns: cols,
        rows: structuredClone(sample.rows),
        isSample: true,
        createdBy: "system_seed",
        createdAt: now,
        updatedAt: now,
      });
    }
  };

  const getScopedDataset = (actor: ActorContext, datasetId: string): StoredExplorerDataset => {
    ensureSeededForScope(actor);
    const exact = datasets.get(itemKey(actor.tenantId, actor.workspaceId, datasetId));
    if (exact) return exact;
    for (const cand of datasets.values()) {
      if (cand.datasetId === datasetId) {
        assertTenantWorkspaceAccess(actor, cand.tenantId, cand.workspaceId);
      }
    }
    throw new DataExplorerError(404, "EXPLORER_DATASET_NOT_FOUND", `Explorer dataset '${datasetId}' not found.`);
  };

  const toDatasetSummary = (rec: StoredExplorerDataset): ExplorerDatasetSummary => {
    const { schema } = profileExplorerDataset(rec.rows, rec.columns);
    return {
      datasetId: rec.datasetId,
      name: rec.name,
      ...(rec.nameKm ? { nameKm: rec.nameKm } : {}),
      sourceType: rec.sourceType,
      rowCount: rec.rows.length,
      columnCount: schema.length,
      columns: schema,
      isSample: rec.isSample,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    };
  };

  const evaluateFullAnalysis = (
    rec: StoredExplorerDataset,
    params: ExplorerPivotRequest & { theme?: "dark" | "light"; language?: "en" | "km" },
  ): ExplorerAnalysisResponse => {
    const { schema, profiles } = profileExplorerDataset(rec.rows, rec.columns);
    const pivot = runExplorerPivot(rec.rows, profiles, params);
    const lang = params.language ?? "en";
    const theme = params.theme ?? "dark";
    const chartSpec = buildExplorerChartSpec(rec.datasetId, rec.name, pivot, params.whatIfLabel, lang);

    const chartSafety = validateChartSpecSafety(chartSpec);
    if (!chartSafety.safe) {
      throw new DataExplorerError(400, "UNSAFE_CHART_SPEC", chartSafety.reasons.join(" "));
    }

    const { svg, accessibleTableHtml } = renderChartSpecToSvg(chartSpec, 740, 360, lang, { theme });
    const filteredRows =
      params.filters && params.filters.length > 0
        ? applyExplorerFilters(rec.rows, params.filters)
        : rec.rows;
    const { profiles: filteredProfiles } =
      params.filters && params.filters.length > 0
        ? profileExplorerDataset(filteredRows, rec.columns)
        : { profiles };
    const labelCol = filteredProfiles.find((p) => p.inferredType !== "numeric")?.name;
    const correlations = computeCorrelationMatrix(filteredRows, filteredProfiles);
    const anomalies = detectExplorerAnomalies(filteredRows, filteredProfiles, labelCol);
    const trend = computeLinearTrendForecast(
      filteredRows,
      filteredProfiles,
      params.trendXColumn,
      params.trendYColumn ?? pivot.valueColumn,
      params.forecastPeriods ?? 3,
    );
    const insights = generateExplorerInsights(pivot, filteredProfiles, correlations, anomalies, trend);

    return {
      dataset: {
        datasetId: rec.datasetId,
        name: rec.name,
        ...(rec.nameKm ? { nameKm: rec.nameKm } : {}),
        sourceType: rec.sourceType,
        rowCount: rec.rows.length,
        columnCount: schema.length,
        columns: schema,
        isSample: rec.isSample,
        createdAt: rec.createdAt,
        updatedAt: rec.updatedAt,
      },
      profiles,
      pivot,
      chartSpec,
      chartSvg: svg,
      accessibleTableHtml,
      correlations,
      anomalies,
      trend,
      insights,
      previewRows: rec.rows.slice(0, 60),
    };
  };

  app.get("/api/analytics/explorer/datasets", (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      const actor = getActor(req);
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "document",
        action: "read",
        source: "manual",
        isReadExistingAuthorizedWork: true,
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });
      const parsedQuery = collectionPaginationQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        res.status(400).json({ error: "Invalid pagination query", code: "VALIDATION_ERROR", issues: parsedQuery.error.issues });
        return;
      }
      ensureSeededForScope(actor);

      const list: ExplorerDatasetSummary[] = [];
      for (const rec of datasets.values()) {
        if (rec.tenantId === actor.tenantId && rec.workspaceId === actor.workspaceId) {
          list.push(toDatasetSummary(rec));
        }
      }
      const page = paginateCollection(list, parsedQuery.data);
      res.json({ datasets: page.items, total: page.total, limit: page.limit, offset: page.offset });
    } catch (err) {
      handleErr(err, res, next);
    }
  });

  app.post("/api/analytics/explorer/datasets/upload", async (req, res, next) => {
    setNoStoreHeaders(res);
    const release = dataPrepGate ? dataPrepGate.tryAcquire() : () => {};
    if (!release) {
      res.setHeader("Retry-After", "2");
      res.status(503).json({
        error: "Data preparation workers are currently at capacity. Please retry shortly.",
        code: "SERVICE_BUSY",
        retryAfterSeconds: 2,
      });
      return;
    }

    try {
      const actor = getActor(req);
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "document",
        action: "write",
        source: "manual",
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });
      ensureSeededForScope(actor);

      const parsed = uploadBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid explorer dataset upload payload",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }

      if (UNSAFE_EXTENSION_RE.test(parsed.data.filename)) {
        throw new DataExplorerError(
          400,
          "UNSAFE_FILE_TYPE",
          `File '${parsed.data.filename}' has an unsupported or macro-enabled extension.`,
        );
      }

      const nameCheck = scanForUnsafeAnalyticalInput(parsed.data.name ?? parsed.data.filename);
      if (!nameCheck.safe) {
        throw new DataExplorerError(400, "PROMPT_INJECTION_BLOCKED", nameCheck.reasons.join(" "));
      }

      let scopeCount = 0;
      for (const rec of datasets.values()) {
        if (rec.tenantId === actor.tenantId && rec.workspaceId === actor.workspaceId) {
          scopeCount += 1;
        }
      }
      if (scopeCount >= MAX_DATASETS_PER_WORKSPACE) {
        throw new DataExplorerError(
          400,
          "EXPLORER_DATASET_LIMIT",
          `Workspace limit of ${MAX_DATASETS_PER_WORKSPACE} explorer datasets reached. Delete an unused dataset first.`,
        );
      }

      let stagedCols: string[] = [];
      let stagedRows: Array<Record<string, unknown>> = [];
      let sourceType: "csv" | "xlsx" = "csv";

      if (parsed.data.xlsxBase64) {
        sourceType = "xlsx";
        const rawBuf = Buffer.from(parsed.data.xlsxBase64, "base64");
        if (rawBuf.byteLength === 0 || rawBuf.byteLength > MAX_UPLOAD_BYTES) {
          throw new DataExplorerError(413, "UPLOAD_TOO_LARGE", "XLSX payload must be between 1 byte and 5 MB.");
        }
        const stageOpts = {
          ...(parsed.data.sheetName ? { sheetName: parsed.data.sheetName } : {}),
          maxRows: 50_000,
        };
        const staged = parserWorker
          ? await parserWorker.stageXlsx(rawBuf, parsed.data.filename, stageOpts)
          : await stageXlsxSource(rawBuf, parsed.data.filename, stageOpts);
        stagedCols = staged.source.columnNames;
        stagedRows = staged.rows;
      } else if (parsed.data.csvText) {
        sourceType = "csv";
        if (Buffer.byteLength(parsed.data.csvText, "utf8") > MAX_UPLOAD_BYTES) {
          throw new DataExplorerError(413, "UPLOAD_TOO_LARGE", "CSV payload exceeds 5 MB limit.");
        }
        const staged = stageCsvSource(parsed.data.csvText, parsed.data.filename, {
          delimiter: parsed.data.delimiter ?? "auto",
          maxRows: 50_000,
        });
        stagedCols = staged.source.columnNames;
        stagedRows = staged.rows;
      }

      await new Promise<void>((resolve) => setImmediate(resolve));

      if (stagedRows.length === 0 || stagedCols.length === 0) {
        throw new DataExplorerError(400, "EMPTY_DATASET", "Uploaded file contains no tabular data rows.");
      }

      const idSuffix = createHash("sha256")
        .update(`${parsed.data.filename}:${randomUUID()}`)
        .digest("hex")
        .slice(0, 10);
      const datasetId = `ds_exp_${idSuffix}`;
      const now = new Date().toISOString();

      const cleanRows = stagedRows.map((row) => {
        const clean = Object.create(null) as Record<string, unknown>;
        for (const col of stagedCols) {
          clean[col] = row[col] ?? null;
        }
        return clean;
      });

      const stored: StoredExplorerDataset = {
        datasetId,
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        name: parsed.data.name ?? parsed.data.filename,
        sourceType,
        columns: stagedCols,
        rows: cleanRows,
        isSample: false,
        createdBy: actor.userId,
        createdAt: now,
        updatedAt: now,
      };
      const analysis = evaluateFullAnalysis(stored, {});
      datasets.set(itemKey(actor.tenantId, actor.workspaceId, datasetId), stored);

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "import",
        action: "analytics.explorer.upload",
        outcome: "success",
        targetType: "explorer_dataset",
        summary: `Uploaded explorer ${sourceType.toUpperCase()} '${stored.name}' (${stored.rows.length} rows, ${stored.columns.length} cols).`,
        metadata: { datasetId, rowCount: stored.rows.length, columnCount: stored.columns.length },
      });

      res.status(201).json({
        dataset: analysis.dataset,
        analysis,
      });
    } catch (err) {
      handleErr(err, res, next);
    } finally {
      release();
    }
  });

  app.delete("/api/analytics/explorer/datasets/:id", async (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid dataset id", code: "INVALID_DATASET_ID" });
        return;
      }
      const actor = getActor(req);
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "document",
        action: "write",
        source: "manual",
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });
      const rec = getScopedDataset(actor, req.params.id);
      if (rec.isSample) {
        throw new DataExplorerError(400, "CANNOT_DELETE_SAMPLE", "Built-in sample datasets cannot be deleted.");
      }
      datasets.delete(itemKey(actor.tenantId, actor.workspaceId, rec.datasetId));

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "analytics.explorer.deleted",
        outcome: "success",
        targetType: "explorer_dataset",
        summary: `Deleted explorer dataset '${rec.name}'.`,
        metadata: { datasetId: rec.datasetId },
      });

      res.json({ deleted: true, datasetId: rec.datasetId });
    } catch (err) {
      handleErr(err, res, next);
    }
  });

  app.post("/api/analytics/explorer/datasets/:id/analyze", (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid dataset id", code: "INVALID_DATASET_ID" });
        return;
      }
      const actor = getActor(req);
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "document",
        action: "read",
        source: "manual",
        isReadExistingAuthorizedWork: true,
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });

      const parsed = analyzeBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid explorer analysis request", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      scanAnalysisStrings(parsed.data);

      const rec = getScopedDataset(actor, req.params.id);
      const analysis = evaluateFullAnalysis(rec, parsed.data);
      res.json(analysis);
    } catch (err) {
      handleErr(err, res, next);
    }
  });

  app.post("/api/analytics/explorer/datasets/:id/ask", (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid dataset id", code: "INVALID_DATASET_ID" });
        return;
      }
      const actor = getActor(req);
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "document",
        action: "read",
        source: "manual",
        isReadExistingAuthorizedWork: true,
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });

      const parsed = askBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid explorer question payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }

      const qSafety = scanForUnsafeAnalyticalInput(parsed.data.question);
      if (!qSafety.safe) {
        throw new DataExplorerError(400, "PROMPT_INJECTION_BLOCKED", qSafety.reasons.join(" "));
      }

      const rec = getScopedDataset(actor, req.params.id);
      const { profiles } = profileExplorerDataset(rec.rows, rec.columns);
      const lang = parsed.data.inputLanguage ?? (/[\u1780-\u17FF]/.test(parsed.data.question) ? "km" : "en");
      const plan = planExplorerQuestion(parsed.data.question, profiles, lang);
      const analysis = evaluateFullAnalysis(rec, {
        ...plan.interpretedRequest,
        ...(parsed.data.filters ? { filters: parsed.data.filters } : {}),
        theme: parsed.data.theme ?? "dark",
        language: lang,
      });

      res.json({
        question: parsed.data.question,
        inputLanguage: lang,
        interpretedRequest: plan.interpretedRequest,
        explanationEn: plan.explanationEn,
        explanationKm: plan.explanationKm,
        analysis,
      });
    } catch (err) {
      handleErr(err, res, next);
    }
  });

  app.post("/api/analytics/explorer/datasets/:id/export/csv", (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid dataset id", code: "INVALID_DATASET_ID" });
        return;
      }
      const actor = getActor(req);
      assertCanPerform(actor, "export", "export");

      const parsed = exportCsvBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid CSV export payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      scanAnalysisStrings(parsed.data);

      const rec = getScopedDataset(actor, req.params.id);
      let csv = "";
      if (parsed.data.mode === "filtered") {
        const exportRows = parsed.data.filters && parsed.data.filters.length > 0
          ? applyExplorerFilters(rec.rows, parsed.data.filters)
          : rec.rows;
        const lines: string[] = [rec.columns.map((c) => escapeSafeExplorerCsvCell(c)).join(",")];
        for (const r of exportRows) {
          lines.push(rec.columns.map((c) => escapeSafeExplorerCsvCell(r[c])).join(","));
        }
        csv = `${lines.join("\r\n")}\r\n`;
      } else {
        const analysis = evaluateFullAnalysis(rec, parsed.data);
        const pivot = analysis.pivot;
        const headers = [
          pivot.groupBy,
          "RowCount",
          ...(pivot.pivotColumn
            ? pivot.seriesKeys
            : [
                `${pivot.aggregation.toUpperCase()}(${pivot.valueColumn})`,
                ...(pivot.whatIfMultiplier !== 1 ? [`WhatIf(x${pivot.whatIfMultiplier})`] : []),
              ]),
        ];
        const lines: string[] = [headers.map((h) => escapeSafeExplorerCsvCell(h)).join(",")];
        for (const row of pivot.rows) {
          const cells: unknown[] = [
            row.groupKey,
            row.rowCount,
            ...(pivot.pivotColumn
              ? pivot.seriesKeys.map((s) => row.seriesValues[s] ?? 0)
              : [row.value ?? "", ...(pivot.whatIfMultiplier !== 1 ? [row.whatIfValue ?? ""] : [])]),
          ];
          lines.push(cells.map((c) => escapeSafeExplorerCsvCell(c)).join(","));
        }
        csv = `${lines.join("\r\n")}\r\n`;
      }

      const filename = safeStudioDownloadFilename(`${rec.name}-${parsed.data.mode}.csv`, "explorer-export.csv");
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.send(csv);
    } catch (err) {
      handleErr(err, res, next);
    }
  });

  app.post("/api/analytics/explorer/datasets/:id/send-to-dashboard", async (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid dataset id", code: "INVALID_DATASET_ID" });
        return;
      }
      if (!dashboardStore) {
        throw new DataExplorerError(503, "DASHBOARD_STORE_UNAVAILABLE", "Interactive dashboard store is not configured.");
      }

      const actor = getActor(req);
      assertCanPerform(actor, "dashboard", "write");

      const parsed = sendToDashboardBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid send-to-dashboard payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      scanAnalysisStrings(parsed.data);

      const rec = getScopedDataset(actor, req.params.id);
      const analysis = evaluateFullAnalysis(rec, parsed.data);
      const pivot = analysis.pivot;
      const suffix = randomUUID().slice(0, 6);

      const chartTile: DashboardCanvasTile = {
        tileId: `tile_dx_chart_${suffix}`,
        title: parsed.data.tileTitle ?? analysis.chartSpec.titleEn,
        titleKm: analysis.chartSpec.titleKm,
        visualType: pivot.chartKind,
        colSpan: 8,
        rowHeight: "lg",
        datasetSource: rec.datasetId,
        chartSpec: analysis.chartSpec,
        crossFilterField: pivot.groupBy,
        paletteId: parsed.data.paletteId ?? "powerbi_vivid",
      };

      const tableColumns = [
        pivot.groupBy,
        "Rows",
        ...(pivot.pivotColumn
          ? pivot.seriesKeys.slice(0, 4)
          : [
              `${pivot.aggregation.toUpperCase()}(${pivot.valueColumn})`,
              ...(pivot.whatIfMultiplier !== 1 ? [`What-If ×${pivot.whatIfMultiplier}`] : []),
            ]),
      ];
      const tableRows = pivot.rows.slice(0, 15).map((r) => [
        r.groupKey,
        String(r.rowCount),
        ...(pivot.pivotColumn
          ? pivot.seriesKeys.slice(0, 4).map((s) => String(r.seriesValues[s] ?? 0))
          : [
              r.value === null ? "N/A" : String(r.value),
              ...(pivot.whatIfMultiplier !== 1 ? [r.whatIfValue === null ? "N/A" : String(r.whatIfValue)] : []),
            ]),
      ]);

      const tableTile: DashboardCanvasTile = {
        tileId: `tile_dx_tbl_${suffix}`,
        title: `${pivot.groupBy} Summary Table`,
        titleKm: `តារាងសង្ខេប ${pivot.groupBy}`,
        visualType: "table",
        colSpan: 4,
        rowHeight: "lg",
        datasetSource: rec.datasetId,
        tableConfig: {
          columns: tableColumns,
          rows: tableRows,
          categoryColumnIndex: 0,
        },
        crossFilterField: pivot.groupBy,
      };

      let savedDashboard;
      let mode: "created" | "appended" = "created";

      if (parsed.data.dashboardId) {
        const existing = await dashboardStore.getDashboard(actor, parsed.data.dashboardId);
        if (existing.tiles.length + 2 > 40) {
          throw new DataExplorerError(400, "DASHBOARD_TILE_LIMIT", "Target dashboard has reached the 40-tile limit.");
        }
        savedDashboard = await dashboardStore.updateDashboard(actor, existing.dashboardId, {
          expectedRevision: existing.revision,
          tiles: [...existing.tiles, chartTile, tableTile],
        });
        mode = "appended";
      } else {
        savedDashboard = await dashboardStore.createDashboard(actor, {
          title: parsed.data.dashboardTitle ?? `${rec.name} — Explorer BI`,
          titleKm: rec.nameKm ? `${rec.nameKm} — ផ្ទាំងវិភាគ` : undefined,
          description: `Generated from Data Analysis & Pivot Explorer (${rec.datasetId}).`,
          themeMode: parsed.data.theme ?? "dark",
          tiles: [chartTile, tableTile],
        });
        mode = "created";
      }

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "analytics.explorer.sent_to_dashboard",
        outcome: "success",
        targetType: "bi_dashboard",
        summary: `Sent explorer chart '${chartTile.title}' (${mode}) to dashboard '${savedDashboard.dashboardId}'.`,
        metadata: { datasetId: rec.datasetId, dashboardId: savedDashboard.dashboardId, mode },
      });

      res.status(mode === "created" ? 201 : 200).json({
        mode,
        dashboard: savedDashboard,
        addedTileIds: [chartTile.tileId, tableTile.tileId],
      });
    } catch (err) {
      handleErr(err, res, next);
    }
  });
}
