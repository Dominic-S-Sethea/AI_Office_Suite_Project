import path from "node:path";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import type { ActorContext } from "@ai-office-suite/shared-contracts";
import { PLANNED_FUTURE_STUDIOS } from "@ai-office-suite/shared-contracts";
import { AuthorizationError, isWorkspaceRole } from "@ai-office-suite/authorization";
import {
  DatabaseConflictError,
  GovernanceError,
  PostgreSqlDocumentRepository,
  UiPlatformRepository,
  verifyDatabaseRlsReadiness,
  verifyPaRlsReadiness,
  type DatabaseReadinessReport,
  type PgDatabaseAdapter,
} from "@ai-office-suite/database";
import { AuthenticationError } from "@ai-office-suite/identity";
import type { AuthenticatedRequest } from "@ai-office-suite/identity/express";
import {
  InMemoryStorageAdapter,
  LocalFilesystemStorageAdapter,
  PrivateObjectStorageError,
  StorageAdapterError,
  type DocumentStorageAdapter,
} from "@ai-office-suite/storage";
import { InMemoryAuditStore, LocalJsonlAuditStore, redactAuditString, type AuditStore } from "@ai-office-suite/audit";
import { AnalyticsError, DataExplorerError } from "@ai-office-suite/analytics-engine";
import { SpreadsheetAiError, WorkbookInteroperabilityError } from "@ai-office-suite/calculation-engine";
import { DocumentEngineError } from "@ai-office-suite/document-engine";
import { DataPrepError } from "@ai-office-suite/data-processing";
import { DocxImportError, PdfExportError } from "@ai-office-suite/file-conversion";
import {
  IntegrationError,
  IntegrationPersistenceError,
  WorkflowPlannerError,
} from "@ai-office-suite/integration-engine";
import { ChartAdapterError, IntelligenceEngineError } from "@ai-office-suite/intelligence-engine";
import { PptxImportError, PresentationEngineError } from "@ai-office-suite/presentation-engine";
import { SpeechProviderError } from "@ai-office-suite/speech-engine";
import { DocumentService } from "@ai-office-suite/documents-module";
import {
  AiDocumentExecutor,
  AiPlanningError,
  EmbeddedMcpError,
  type EmbeddedMcpStudioBackend,
} from "@ai-office-suite/ai-module";
import { IsolatedParserWorkerClient, WorkerIsolationError } from "@ai-office-suite/workers";
import {
  createPostgresBackedRateLimiter,
  createSlidingWindowRateLimiter,
  type RateLimitOptions,
  type RateLimitStoreMode,
  type SlidingWindowRateLimiter,
} from "./rateLimit.ts";
import { createApiObservability } from "./observability.ts";
import { LocalDocumentGateway, PgDocumentGateway, type DocumentGateway } from "./documentGateway.ts";
import { createStudioArtifactStore, StudioStoreError, type StudioArtifactStore } from "./studioArtifactStore.ts";
import { registerAuthAndMetricsRoutes } from "./routes/authRoutes.ts";
import { registerDocumentRoutes, type ConcurrencyGate } from "./routes/documentRoutes.ts";
import { registerAiAndSpeechRoutes } from "./routes/aiAndSpeechRoutes.ts";
import { registerDataPrepRoutes } from "./routes/dataPrepRoutes.ts";
import { registerEmbeddedMcpRoutes } from "./routes/embeddedMcpRoutes.ts";
import { registerGovernanceRoutes } from "./routes/governanceRoutes.ts";
import {
  createAnalyticsIntegrationStore,
  registerAnalyticsAndIntegrationRoutes,
  type AnalyticsIntegrationStore,
} from "./routes/analyticsAndIntegrationRoutes.ts";
import { registerSpreadsheetRoutes } from "./routes/spreadsheetRoutes.ts";
import { registerDataExplorerRoutes } from "./routes/dataExplorerRoutes.ts";
import { registerPresentationBiPackageRoutes } from "./routes/presentationBiPackageRoutes.ts";
import {
  createDashboardStudioStore,
  DashboardStudioError,
  registerDashboardStudioRoutes,
  type DashboardStudioStore,
} from "./routes/dashboardStudioRoutes.ts";
import {
  createInMemoryUiPlatformStore,
  registerUiPlatformRoutes,
  UiPlatformError,
} from "./routes/uiPlatformRoutes.ts";
import {
  createInMemoryUxTelemetryStore,
  registerUxTelemetryRoutes,
  UxTelemetryError,
} from "./routes/uxTelemetryRoutes.ts";

export interface CreateApiAppOptions {
  storageDir?: string;
  inMemory?: boolean;
  authMode?: "provisional-local" | "jwt-pg";
  db?: PgDatabaseAdapter;
  trustProxy?: number | string | boolean;
  requireNonSuperuserDb?: boolean;
  isShuttingDown?: () => boolean;
  enableStructuredLogs?: boolean;
  logSink?: (line: string) => void;
  readyCacheTtlMs?: number;
  maxConcurrentPdfExports?: number;
  maxConcurrentDataPrep?: number;
  rateLimit?: {
    enabled?: boolean;
    store?: RateLimitStoreMode;
    windowMs?: number;
    loginMaxPerWindow?: number;
    loginIpMaxPerWindow?: number;
    apiMaxPerWindow?: number;
  };
  workers?: {
    isolatedParsers?: boolean;
    workerUrl?: string;
    timeoutMs?: number;
    maxOldSpaceMb?: number;
  };
}

function createConcurrencyGate(maxConcurrent: number): ConcurrencyGate {
  let active = 0;
  const limit = Math.max(1, Math.trunc(maxConcurrent));
  return {
    tryAcquire(): (() => void) | null {
      if (active >= limit) return null;
      active++;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          active = Math.max(0, active - 1);
        }
      };
    },
    getActive: () => active,
  };
}

function resolvePrototypeActor(req: Request): ActorContext {
  const roleHeader = String(req.header("x-workspace-role") ?? "editor").toLowerCase();
  const role = isWorkspaceRole(roleHeader) ? roleHeader : "editor";
  const userId = String(req.header("x-user-id") ?? "user_demo_editor").trim() || "user_demo_editor";
  const tenantId = String(req.header("x-tenant-id") ?? "tenant_demo_sme").trim() || "tenant_demo_sme";
  const workspaceId =
    String(req.header("x-workspace-id") ?? "ws_corporate_hq").trim() || "ws_corporate_hq";
  return { tenantId, workspaceId, userId, role };
}

function buildEmbeddedStudioBackend(deps: {
  gateway: DocumentGateway;
  studioStore: StudioArtifactStore;
  analyticsStore: AnalyticsIntegrationStore;
  dashboardStore: DashboardStudioStore;
}): Omit<EmbeddedMcpStudioBackend, "documents"> {
  const { gateway, studioStore, analyticsStore, dashboardStore } = deps;
  return {
    async listSpreadsheets(actor, query) {
      const all = await studioStore.listSpreadsheets(actor);
      const qLower = query.q?.trim().toLowerCase();
      const filtered = qLower
        ? all.filter(
            (s) =>
              s.title.toLowerCase().includes(qLower) ||
              s.workbookId.toLowerCase().includes(qLower),
          )
        : all;
      const offset = query.offset ?? 0;
      const limit = query.limit ?? 20;
      return {
        spreadsheets: filtered.slice(offset, offset + limit).map((s) => ({
          workbookId: s.workbookId,
          title: s.title,
          revision: s.revision,
          sheetCount: s.sheetCount,
          updatedAt: s.updatedAt,
        })),
        total: filtered.length,
      };
    },
    async getSpreadsheetSummary(actor, workbookId) {
      try {
        const wb = await studioStore.getSpreadsheet(actor, workbookId);
        return {
          workbookId: wb.workbookId,
          title: wb.title,
          revision: wb.revision,
          sheetCount: wb.sheets.length,
          sheets: wb.sheets.map((s) => {
            const cells = Object.values(s.cells);
            const currencies = Array.from(
              new Set(
                cells
                  .map((c) => c.currency)
                  .filter((c): c is "USD" | "KHR" => Boolean(c && c !== "NONE")),
              ),
            );
            const formulaCount = cells.filter(
              (c) => typeof c.formula === "string" && c.formula.startsWith("="),
            ).length;
            const errorCount = cells.filter(
              (c) =>
                Boolean(
                  c.evaluatedValue &&
                    typeof c.evaluatedValue === "object" &&
                    "error" in c.evaluatedValue,
                ),
            ).length;
            return {
              sheetId: s.sheetId,
              name: s.name,
              cellCount: cells.length,
              formulaCount,
              errorCount,
              currencies,
            };
          }),
          unsupportedFeatures: wb.unsupportedFeatures,
        };
      } catch (err) {
        if (err instanceof StudioStoreError && err.statusCode === 404) {
          return null;
        }
        throw err;
      }
    },
    async planSpreadsheetEdit(actor, input) {
      const proposal = await studioStore.planSpreadsheetAi(actor, input.workbookId, {
        sheetName: input.sheetName,
        targetRange: input.targetRange,
        command: input.command,
        inputLanguage: input.inputLanguage ?? "en",
        source: "typed_ai",
      });
      return { ...proposal };
    },
    async listCertifiedMetrics(actor, query) {
      const certified = analyticsStore.listCertifiedMetrics(actor, { includeAllVersions: false });
      const merged = new Map<
        string,
        {
          metricId: string;
          metricVersion: string | number;
          displayLabel: string;
          approvalStatus: "draft" | "reviewed" | "certified" | "published_snapshot";
          unit: string;
          currency?: string;
          reportingPeriod?: string;
          cachedFormattedValue?: string;
          sourceArtifactId?: string;
          source?: string;
        }
      >();
      for (const m of certified) {
        const key = `${m.metricId}@${m.metricVersion}:${m.reportingPeriod}`;
        merged.set(key, {
          metricId: m.metricId,
          metricVersion: m.metricVersion,
          displayLabel: m.displayNameEn,
          approvalStatus: m.approvalStatus,
          unit: m.unit,
          currency: m.currency,
          reportingPeriod: m.reportingPeriod,
          cachedFormattedValue: m.displayValue,
          source: "analytics_store",
        });
      }
      const docPage = await gateway.listDocuments(actor, { limit: 50, offset: 0 });
      for (const doc of docPage.documents) {
        for (const blk of doc.blocks) {
          if (blk.type !== "linked_metric_placeholder") continue;
          const m = blk.metric;
          const key = `${m.metricId}@${m.metricVersion}:${m.reportingPeriod}`;
          if (!merged.has(key)) {
            merged.set(key, {
              metricId: m.metricId,
              metricVersion: m.metricVersion,
              displayLabel: m.displayLabel,
              approvalStatus: m.approvalStatus,
              unit: m.unit,
              ...(m.currency ? { currency: m.currency } : {}),
              reportingPeriod: m.reportingPeriod,
              cachedFormattedValue: m.cachedFormattedValue,
              sourceArtifactId: m.sourceArtifactId ?? doc.documentId,
              source: "document_linked_metrics",
            });
          }
        }
      }
      const qLower = query.q?.trim().toLowerCase();
      const filtered = Array.from(merged.values()).filter((item) => {
        if (query.approvalStatus && item.approvalStatus !== query.approvalStatus) return false;
        if (
          qLower &&
          !item.metricId.toLowerCase().includes(qLower) &&
          !item.displayLabel.toLowerCase().includes(qLower)
        ) {
          return false;
        }
        return true;
      });
      const limit = query.limit ?? 20;
      return {
        metrics: filtered.slice(0, limit),
        total: filtered.length,
      };
    },
    async listPresentations(actor, query) {
      const all = await studioStore.listPresentations(actor);
      const qLower = query.q?.trim().toLowerCase();
      const filtered = qLower
        ? all.filter(
            (p) =>
              p.title.toLowerCase().includes(qLower) ||
              p.presentationId.toLowerCase().includes(qLower),
          )
        : all;
      const limit = query.limit ?? 20;
      return {
        presentations: filtered.slice(0, limit).map((p) => ({
          presentationId: p.presentationId,
          title: p.title,
          slideCount: p.slideCount,
          revision: p.revision,
          updatedAt: p.updatedAt,
        })),
        total: filtered.length,
      };
    },
    async listBiReports(actor, query) {
      const all = await studioStore.listBiReports(actor);
      const qLower = query.q?.trim().toLowerCase();
      const filtered = qLower
        ? all.filter(
            (r) =>
              r.title.toLowerCase().includes(qLower) ||
              r.reportId.toLowerCase().includes(qLower),
          )
        : all;
      const limit = query.limit ?? 20;
      return {
        reports: filtered.slice(0, limit).map((r) => ({
          reportId: r.reportId,
          title: r.title,
          datasetId: r.datasetManifestId,
          chartCount: r.visualCount,
          updatedAt: r.lastComputedAt,
        })),
        total: filtered.length,
      };
    },
    async listReportingPackages(actor, query) {
      const all = await studioStore.listReportingPackages(actor);
      const qLower = query.q?.trim().toLowerCase();
      const filtered = all.filter((pkg) => {
        if (query.lifecycleStatus && pkg.lifecycleStatus !== query.lifecycleStatus) return false;
        if (
          qLower &&
          !pkg.title.toLowerCase().includes(qLower) &&
          !pkg.packageId.toLowerCase().includes(qLower)
        ) {
          return false;
        }
        return true;
      });
      const limit = query.limit ?? 20;
      return {
        packages: filtered.slice(0, limit).map((pkg) => ({
          packageId: pkg.packageId,
          packageVersion: pkg.packageVersion,
          title: pkg.title,
          lifecycleStatus: pkg.lifecycleStatus,
          allValidationsPassed: pkg.allValidationsPassed,
          ...(pkg.publishedAt ? { publishedAt: pkg.publishedAt } : {}),
        })),
        total: filtered.length,
      };
    },
    async listDashboards(actor, query) {
      const all = await dashboardStore.listDashboards(actor);
      const qLower = query.q?.trim().toLowerCase();
      const filtered = qLower
        ? all.filter(
            (d) =>
              d.title.toLowerCase().includes(qLower) ||
              (d.titleKm && d.titleKm.toLowerCase().includes(qLower)) ||
              d.dashboardId.toLowerCase().includes(qLower),
          )
        : all;
      const limit = query.limit ?? 20;
      return {
        dashboards: filtered.slice(0, limit).map((d) => ({
          dashboardId: d.dashboardId,
          title: d.title,
          ...(d.titleKm ? { titleKm: d.titleKm } : {}),
          revision: d.revision,
          tileCount: d.tileCount,
          updatedAt: d.updatedAt,
        })),
        total: filtered.length,
      };
    },
    async planDashboardGeneration(actor, input) {
      let targetId = input.dashboardId?.trim();
      if (!targetId) {
        const existing = await dashboardStore.listDashboards(actor);
        targetId = existing[0]?.dashboardId;
      }
      if (!targetId) {
        throw new DashboardStudioError(
          404,
          "DASHBOARD_NOT_FOUND",
          "No interactive dashboard exists in this workspace yet.",
        );
      }
      const proposal = await dashboardStore.planAiDashboard(actor, targetId, {
        prompt: input.prompt,
        inputLanguage: input.inputLanguage,
      });
      return { ...proposal };
    },
  };
}

export function createApiApp(options: CreateApiAppOptions = {}): Express {
  const authMode = options.authMode ?? "provisional-local";
  if (authMode === "provisional-local" && process.env.NODE_ENV === "production") {
    throw new Error(
      "Refusing to create API app in 'provisional-local' auth mode when NODE_ENV=production. Set AUTH_MODE=jwt-pg.",
    );
  }
  if (authMode === "jwt-pg" && !options.db) {
    throw new Error("CreateApiAppOptions.db is required when authMode is 'jwt-pg'.");
  }
  const useJwtPg = authMode === "jwt-pg";

  const useInMemoryLocalFallback = options.inMemory || (useJwtPg && !options.storageDir);
  const storageDir = options.storageDir ?? path.resolve(process.cwd(), process.env.LOCAL_STORAGE_DIR ?? ".local-data");
  const storage: DocumentStorageAdapter = useInMemoryLocalFallback
    ? new InMemoryStorageAdapter()
    : new LocalFilesystemStorageAdapter(storageDir);
  const audit: AuditStore = useInMemoryLocalFallback
    ? new InMemoryAuditStore()
    : new LocalJsonlAuditStore(storageDir);

  const documents = new DocumentService(storage, audit);
  const aiExecutor = new AiDocumentExecutor(documents, audit);

  const parserWorker =
    options.workers?.isolatedParsers || options.workers?.workerUrl
      ? new IsolatedParserWorkerClient({
          ...(options.workers?.workerUrl ? { workerUrl: options.workers.workerUrl } : {}),
          ...(typeof options.workers?.timeoutMs === "number" ? { timeoutMs: options.workers.timeoutMs } : {}),
          ...(typeof options.workers?.maxOldSpaceMb === "number"
            ? { maxOldSpaceMb: options.workers.maxOldSpaceMb }
            : {}),
        })
      : undefined;

  // Unified DocumentGateway removes all dual `if (pgRepo)` orchestration branching in routes (H21)
  const gateway: DocumentGateway = options.db
    ? new PgDocumentGateway(new PostgreSqlDocumentRepository(options.db), { parserWorker })
    : new LocalDocumentGateway(documents, aiExecutor, audit, { storage, parserWorker });

  const analyticsStore = createAnalyticsIntegrationStore();
  const studioStore = createStudioArtifactStore({
    db: useJwtPg ? options.db : undefined,
    audit,
    parserWorker,
  });
  const dashboardStore = createDashboardStudioStore({ audit, studioStore });
  const uiPlatformStore = useJwtPg ? undefined : createInMemoryUiPlatformStore();
  const uxTelemetryStore = useJwtPg ? undefined : createInMemoryUxTelemetryStore();
  const studioBackend = buildEmbeddedStudioBackend({
    gateway,
    studioStore,
    analyticsStore,
    dashboardStore,
  });

  const rawCorsOrigin = process.env.CORS_ORIGIN?.trim();
  const defaultOrigins =
    process.env.NODE_ENV === "production" ? "" : "http://localhost:5174,http://127.0.0.1:5174";
  const allowedOrigins = (rawCorsOrigin || defaultOrigins)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const observability = createApiObservability({
    enableStructuredLogs: options.enableStructuredLogs,
    sink: options.logSink,
  });

  const logRateLimitExceeded = (req: Request, key: string): void => {
    observability.logEvent("warn", "security.rate_limit_exceeded", {
      requestId: (req as Request & { requestId?: string }).requestId,
      method: req.method,
      path: req.path,
      bucket: key.split(":")[0],
    });
  };

  const rateLimitEnabled = options.rateLimit?.enabled ?? process.env.NODE_ENV !== "test";
  const rateLimitStore: RateLimitStoreMode = options.rateLimit?.store ?? "memory";
  if (rateLimitStore === "postgres" && !options.db) {
    throw new Error("RATE_LIMIT_POSTGRES_REQUIRES_DB: PostgreSQL rate limit store requires options.db.");
  }
  const makeLimiter = (limiterOpts: RateLimitOptions): SlidingWindowRateLimiter => {
    if (rateLimitStore === "postgres" && options.db) {
      return createPostgresBackedRateLimiter({
        ...limiterOpts,
        db: options.db,
        onBackendError: (err, key) => {
          observability.logEvent("warn", "security.rate_limit_pg_fallback", {
            bucket: key.split(":")[0],
            error: redactAuditString(err instanceof Error ? err.message : String(err)),
          });
        },
      });
    }
    return createSlidingWindowRateLimiter(limiterOpts);
  };

  const windowMs = options.rateLimit?.windowMs ?? 60_000;
  const loginMax = options.rateLimit?.loginMaxPerWindow ?? 15;
  const apiMax = options.rateLimit?.apiMaxPerWindow ?? 300;

  // Pre-parse IP flood shield (H14 — executes BEFORE express.json body parsing)
  const preParseIpLimiter = makeLimiter({
    windowMs,
    maxRequests: Math.max(apiMax * 5, 1_000),
    keyGenerator: (req) => {
      const ip = req.ip || req.socket?.remoteAddress || "unknown";
      return `preip:${String(ip).trim().slice(0, 128)}`;
    },
    onLimitExceeded: logRateLimitExceeded,
  });

  // Per-IP aggregate login limiter prevents cross-account credential stuffing (H15)
  const loginIpLimiter = makeLimiter({
    windowMs,
    maxRequests: options.rateLimit?.loginIpMaxPerWindow ?? Math.max(loginMax * 4, 20),
    keyGenerator: (req) => {
      const ip = req.ip || req.socket?.remoteAddress || "unknown";
      return `login_ip:${String(ip).trim().slice(0, 128)}`;
    },
    onLimitExceeded: logRateLimitExceeded,
  });

  // Per-(IP, email) login limiter isolates brute-force attempts on a single account
  const loginLimiter = makeLimiter({
    windowMs,
    maxRequests: loginMax,
    keyGenerator: (req) => {
      const ip = req.ip || req.socket?.remoteAddress || "unknown";
      const email =
        typeof req.body === "object" && req.body !== null && typeof (req.body as { email?: unknown }).email === "string"
          ? (req.body as { email: string }).email.trim().toLowerCase().slice(0, 120)
          : "";
      return `login:${ip}:${email}`;
    },
    onLimitExceeded: logRateLimitExceeded,
  });

  const apiLimiter = makeLimiter({
    windowMs,
    maxRequests: apiMax,
    keyGenerator: (req) => {
      const authReq = req as AuthenticatedRequest;
      if (authReq.actor) {
        return `actor:${authReq.actor.tenantId}:${authReq.actor.userId}`;
      }
      const ip = req.ip || req.socket?.remoteAddress || "unknown";
      return `ip:${String(ip).trim().slice(0, 128)}`;
    },
    onLimitExceeded: logRateLimitExceeded,
  });

  // Dedicated readiness probe rate limiter & 2s TTL cache prevents unauthenticated DB-probe floods (H15)
  const readyLimiter = makeLimiter({
    windowMs: 10_000,
    maxRequests: 60,
    keyGenerator: (req) => {
      const ip = req.ip || req.socket?.remoteAddress || "unknown";
      return `ready:${String(ip).trim().slice(0, 128)}`;
    },
    onLimitExceeded: logRateLimitExceeded,
  });
  const readyCacheTtlMs = Math.max(0, options.readyCacheTtlMs ?? 2_000);
  let readyCache: { expiresAt: number; report: DatabaseReadinessReport } | null = null;

  // Bounded concurrency gates for CPU/Chromium-heavy endpoints (H17)
  const pdfExportGate = createConcurrencyGate(options.maxConcurrentPdfExports ?? 2);
  const dataPrepGate = createConcurrencyGate(options.maxConcurrentDataPrep ?? 2);

  const app = express();
  app.disable("x-powered-by");
  if (options.trustProxy !== undefined && options.trustProxy !== false) {
    app.set("trust proxy", options.trustProxy);
  }
  app.use(observability.middleware);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
        },
      },
      referrerPolicy: { policy: "no-referrer" },
    }),
  );
  app.use(
    cors({
      origin: allowedOrigins,
      credentials: useJwtPg,
    }),
  );

  // Outer IP flood shield + login IP shield run BEFORE JSON body allocation (H14, H15)
  if (rateLimitEnabled) {
    app.use("/api", preParseIpLimiter.middleware);
    app.use("/api/auth/login", loginIpLimiter.middleware);
    app.use("/api/auth/token", loginIpLimiter.middleware);
    app.use("/api/ready", readyLimiter.middleware);
  }

  // Route-specific JSON body size limits (H14 — no blanket 25mb parser on auth/read endpoints)
  const authJsonParser = express.json({ limit: "16kb" });
  const telemetryJsonParser = express.json({ limit: "64kb" });
  const largeUploadJsonParser = express.json({ limit: "16mb" });
  const dataPrepJsonParser = express.json({ limit: "6mb" });
  const explorerUploadJsonParser = express.json({ limit: "8mb" });
  const defaultJsonParser = express.json({ limit: "2mb" });

  app.use("/api/auth", authJsonParser);
  app.use("/api/v1/telemetry", telemetryJsonParser);
  app.use("/api/documents/import/docx", largeUploadJsonParser);
  app.use("/api/speech/transcribe", largeUploadJsonParser);
  app.use("/api/analytics/explorer/datasets/upload", explorerUploadJsonParser);
  app.use("/api/data-prep", dataPrepJsonParser);
  app.use("/api/analytics", dataPrepJsonParser);
  app.use(defaultJsonParser);

  const noStorePrefixes = [
    "/api/health",
    "/api/ready",
    "/api/auth",
    "/api/documents",
    "/api/speech",
    "/api/data-prep",
    "/api/metrics",
    "/api/ai",
    "/api/admin",
    "/api/analytics",
    "/api/integration",
    "/api/spreadsheets",
    "/api/presentations",
    "/api/bi",
    "/api/workflow",
    "/api/ui-layout",
    "/api/v1",
  ];
  app.use((req, res, next) => {
    res.setHeader("X-Auth-Mode", useJwtPg ? "jwt-postgresql-rls" : "provisional-local-prototype");
    if (noStorePrefixes.some((prefix) => req.path.startsWith(prefix))) {
      res.setHeader("Cache-Control", "no-store, max-age=0");
      res.setHeader("Pragma", "no-cache");
    }
    next();
  });

  app.get("/api/health", (_req, res) => {
    res.json({
      status: "ok",
      service: "ai-office-suite-api",
      phase: useJwtPg ? "D2-platform-foundation" : "D0/D1-feasibility-prototype",
      authMode,
      plannedStudios: PLANNED_FUTURE_STUDIOS,
    });
  });

  app.get("/api/ready", async (req, res) => {
    const requestId = (req as Request & { requestId?: string }).requestId;
    const isProduction = process.env.NODE_ENV === "production";
    if (options.isShuttingDown?.()) {
      res.status(503).json(
        isProduction
          ? { status: "draining", ...(requestId ? { requestId } : {}) }
          : { status: "draining", authMode, requestId },
      );
      return;
    }
    if (!useJwtPg || !options.db) {
      res.json(
        isProduction
          ? { status: "ready", ...(requestId ? { requestId } : {}) }
          : {
              status: "ready",
              authMode,
              checks: { storage: options.inMemory ? "in-memory" : "local-fs" },
            },
      );
      return;
    }
    try {
      const now = Date.now();
      let report: DatabaseReadinessReport;
      if (readyCache && readyCache.expiresAt > now && readyCache.report.ready) {
        report = readyCache.report;
      } else {
        report = await verifyDatabaseRlsReadiness(options.db, {
          requireNonSuperuserConnection: Boolean(options.requireNonSuperuserDb),
        });
        const paReg = await options.db.query<{ present: boolean }>(
          `SELECT (to_regclass('public.pa_jobs') IS NOT NULL) AS present`,
        );
        if (paReg.rows[0]?.present) {
          const paReady = await verifyPaRlsReadiness(options.db);
          if (!paReady.paForceRlsEnabled) {
            report = {
              ...report,
              ready: false,
              checks: {
                ...report.checks,
                coreForceRlsEnabled: false,
                missingForceRlsTables: Array.from(
                  new Set([...report.checks.missingForceRlsTables, ...paReady.missingTables]),
                ),
              },
            };
          }
        }
        const xiReg = await options.db.query<{ present: boolean }>(
          `SELECT (to_regclass('public.xi_artifacts') IS NOT NULL) AS present`,
        );
        if (xiReg.rows[0]?.present) {
          const expectedXiTables = [
            "xi_artifacts",
            "xi_artifact_revisions",
            "xi_dependency_edges",
            "xi_workflow_runs",
            "xi_reporting_packages",
            "xi_package_approvals",
            "xi_outbox_events",
          ] as const;
          const xiRlsRes = await options.db.query<{
            relname: string;
            relrowsecurity: boolean;
            relforcerowsecurity: boolean;
          }>(
            `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
            [Array.from(expectedXiTables)],
          );
          const xiOk = new Set(
            xiRlsRes.rows
              .filter((r) => r.relrowsecurity === true && r.relforcerowsecurity === true)
              .map((r) => r.relname),
          );
          const missingXiTables = expectedXiTables.filter((t) => !xiOk.has(t));
          if (missingXiTables.length > 0) {
            report = {
              ...report,
              ready: false,
              checks: {
                ...report.checks,
                coreForceRlsEnabled: false,
                missingForceRlsTables: Array.from(
                  new Set([...report.checks.missingForceRlsTables, ...missingXiTables]),
                ),
              },
            };
          }
        }
        if (readyCacheTtlMs > 0 && report.ready) {
          readyCache = { expiresAt: now + readyCacheTtlMs, report };
        }
      }
      if (isProduction) {
        res.status(report.ready ? 200 : 503).json({
          status: report.ready ? "ready" : "degraded",
          ...(requestId ? { requestId } : {}),
        });
        return;
      }
      res.status(report.ready ? 200 : 503).json({
        status: report.ready ? "ready" : "degraded",
        authMode,
        engine: report.engine,
        checks: report.checks,
      });
    } catch (err) {
      readyCache = null;
      observability.logEvent("error", "readiness.probe_failed", {
        requestId,
        error: redactAuditString(err instanceof Error ? err.message : "UnknownError"),
      });
      res.status(503).json(
        isProduction
          ? { status: "degraded", code: "READINESS_ERROR", ...(requestId ? { requestId } : {}) }
          : {
              status: "degraded",
              authMode,
              error: "Readiness probe failed",
              code: "READINESS_ERROR",
              requestId,
            },
      );
    }
  });

  registerAuthAndMetricsRoutes(app, {
    useJwtPg,
    authMode,
    db: options.db,
    allowedOrigins,
    rateLimitEnabled,
    rateLimitStore,
    loginLimiter,
    loginIpLimiter,
    apiLimiter,
    observability,
    resolvePrototypeActor,
  });

  const getActor = (req: Request): ActorContext => {
    if (useJwtPg) {
      const authReq = req as AuthenticatedRequest;
      if (!authReq.actor) {
        throw new AuthenticationError(401, "MISSING_TOKEN", "Authentication required.");
      }
      return authReq.actor;
    }
    return resolvePrototypeActor(req);
  };

  registerDocumentRoutes(app, { gateway, getActor, pdfExportGate });
  registerAiAndSpeechRoutes(app, { gateway, getActor });
  registerDataPrepRoutes(app, { gateway, getActor, dataPrepGate });
  registerEmbeddedMcpRoutes(app, {
    gateway,
    getActor,
    db: useJwtPg ? options.db : undefined,
    studioBackend,
  });
  registerGovernanceRoutes(app, {
    gateway,
    getActor,
    db: useJwtPg ? options.db : undefined,
    authMode,
  });
  registerAnalyticsAndIntegrationRoutes(app, {
    gateway,
    getActor,
    store: analyticsStore,
  });
  registerSpreadsheetRoutes(app, { store: studioStore, getActor });
  registerPresentationBiPackageRoutes(app, {
    store: studioStore,
    getActor,
    pdfExportGate,
  });
  registerDashboardStudioRoutes(app, {
    store: dashboardStore,
    studioStore,
    getActor,
  });
  registerDataExplorerRoutes(app, {
    gateway,
    getActor,
    dashboardStore,
    dataPrepGate,
    parserWorker,
  });
  registerUiPlatformRoutes(app, {
    gateway,
    getActor,
    db: useJwtPg ? options.db : undefined,
    ...(uiPlatformStore ? { store: uiPlatformStore } : {}),
  });
  registerUxTelemetryRoutes(app, {
    gateway,
    getActor,
    db: useJwtPg ? options.db : undefined,
    ...(uxTelemetryStore ? { store: uxTelemetryStore } : {}),
    uiPlatformStore:
      uiPlatformStore ?? (useJwtPg && options.db ? new UiPlatformRepository(options.db) : undefined),
  });

  app.use((req: Request, res: Response) => {
    const requestId = (req as Request & { requestId?: string }).requestId;
    res.status(404).json({
      error: "Endpoint not found",
      code: "NOT_FOUND",
      ...(requestId ? { requestId } : {}),
    });
  });

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const requestId = (req as Request & { requestId?: string }).requestId;
    if (
      err instanceof AuthenticationError ||
      err instanceof AuthorizationError ||
      err instanceof DatabaseConflictError ||
      err instanceof GovernanceError ||
      err instanceof StorageAdapterError ||
      err instanceof PrivateObjectStorageError ||
      err instanceof DocumentEngineError ||
      err instanceof DataPrepError ||
      err instanceof DocxImportError ||
      err instanceof PdfExportError ||
      err instanceof SpeechProviderError ||
      err instanceof AiPlanningError ||
      err instanceof EmbeddedMcpError ||
      err instanceof AnalyticsError ||
      err instanceof DataExplorerError ||
      err instanceof SpreadsheetAiError ||
      err instanceof WorkbookInteroperabilityError ||
      err instanceof PresentationEngineError ||
      err instanceof PptxImportError ||
      err instanceof IntelligenceEngineError ||
      err instanceof ChartAdapterError ||
      err instanceof IntegrationError ||
      err instanceof IntegrationPersistenceError ||
      err instanceof WorkflowPlannerError ||
      err instanceof StudioStoreError ||
      err instanceof DashboardStudioError ||
      err instanceof UiPlatformError ||
      err instanceof UxTelemetryError ||
      err instanceof WorkerIsolationError
    ) {
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
        ...(requestId ? { requestId } : {}),
      });
      return;
    }

    const httpErr = err as { status?: number; statusCode?: number; type?: string };
    const status = httpErr?.status ?? httpErr?.statusCode;
    if (httpErr?.type === "entity.parse.failed" || (err instanceof SyntaxError && status === 400)) {
      res.status(400).json({
        error: "Malformed JSON request body.",
        code: "INVALID_JSON",
        ...(requestId ? { requestId } : {}),
      });
      return;
    }
    if (httpErr?.type === "entity.too.large" || status === 413) {
      res.status(413).json({
        error: "Request body exceeds maximum allowed size.",
        code: "PAYLOAD_TOO_LARGE",
        ...(requestId ? { requestId } : {}),
      });
      return;
    }

    const authReq = req as AuthenticatedRequest;
    observability.logEvent("error", "http.unhandled_error", {
      requestId,
      method: req.method,
      path: req.path,
      tenantId: authReq.actor?.tenantId,
      errName: err instanceof Error ? err.name : "UnknownError",
      errMessage: redactAuditString(err instanceof Error ? err.message : String(err)),
      stack: err instanceof Error && err.stack ? redactAuditString(err.stack.slice(0, 1500)) : undefined,
    });
    res.status(500).json({
      error: "Internal server error",
      code: "INTERNAL_ERROR",
      ...(requestId ? { requestId } : {}),
    });
  });

  return app;
}
