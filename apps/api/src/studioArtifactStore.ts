import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type {
  ActorContext,
  ArtifactKind,
  ArtifactReference,
  ArtifactRevisionReference,
  ChartKind,
  ChartSpec,
  CsvExportSafetyReport,
  DataScopePolicy,
  LinkedMetricReference,
  PresentationSlide,
  PresentationTheme,
  PublicationApproval,
  PublicationValidationCheck,
  ReportingPackageManifest,
  SpreadsheetCellRecord,
  SpreadsheetOperationProposal,
  SpreadsheetWorkbook,
  SpreadsheetWorksheet,
  StudioPresentation,
  StudioReport,
} from "@ai-office-suite/shared-contracts";
import { redactAuditString, redactAuditValue, type AuditStore } from "@ai-office-suite/audit";
import { assertPolicyAllowed, assertTenantWorkspaceAccess } from "@ai-office-suite/authorization";
import {
  applySpreadsheetProposal,
  exportSheetToSafeCsv,
  exportWorkbookToXlsxBuffer,
  planSpreadsheetCommand,
  recalculateWorkbook,
} from "@ai-office-suite/calculation-engine";
import { withTenantTransaction, type PgDatabaseAdapter } from "@ai-office-suite/database";
import { PdfExportError } from "@ai-office-suite/file-conversion";
import {
  IntelligenceEngineError,
  IntelligenceStudioEngine,
  type EvaluatedReportResponse,
  type EvaluatedVisualResult,
} from "@ai-office-suite/intelligence-engine";
import {
  commitPackagePublicationTx,
  persistApprovalRow,
  persistArtifactRow,
  persistReportingPackageRow,
  persistRevisionRow,
} from "@ai-office-suite/integration-engine";
import {
  CORPORATE_THEME_SLATE_V2,
  CORPORATE_THEME_V1,
  buildPresentationHtml,
  createGoldenManagementDeck,
  exportPresentationPdf,
  exportPresentationToPptxBuffer,
  validatePresentationLayoutAndA11y,
  validateSlideGeometry,
  validateSlideImageDataUris,
  type ExportDisclosurePolicy,
  type ExportDisclosureReport,
} from "@ai-office-suite/presentation-engine";
import type { IsolatedParserWorkerClient } from "@ai-office-suite/workers";
import { validateReportingManifestSafety } from "@ai-office-suite/validation";

const EPHEMERAL_SPREADSHEET_HMAC_KEY = randomBytes(32).toString("hex");
const PLACEHOLDER_SECRET_RE = /(changeme|placeholder|super_secret|dev_key|example_secret|default_secret|replace-with)/i;
const DEFAULT_PROPOSAL_TTL_MS = 15 * 60 * 1000;
const MAX_PROPOSAL_CLOCK_SKEW_MS = 60_000;

const STANDARD_FINANCE_COLUMNS = [
  "rowId",
  "invoiceDate",
  "reportingMonth",
  "department",
  "customerId",
  "status",
  "currency",
  "grossSales",
  "returnsDiscounts",
  "cogs",
  "opex",
] as const;

export class StudioStoreError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "StudioStoreError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface SignedSpreadsheetOperationProposal extends SpreadsheetOperationProposal {
  createdAt?: string;
  proposalSignature?: string;
}

export interface CollectionPageOptions {
  limit?: number;
  offset?: number;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

function normalizeCollectionPageOptions(options?: CollectionPageOptions): { limit: number; offset: number } {
  const rawLimit =
    typeof options?.limit === "number" && Number.isFinite(options.limit) ? Math.trunc(options.limit) : 50;
  const limit = Math.max(1, Math.min(200, rawLimit));
  const rawOffset =
    typeof options?.offset === "number" && Number.isFinite(options.offset) ? Math.trunc(options.offset) : 0;
  const offset = Math.max(0, Math.min(100_000, rawOffset));
  return { limit, offset };
}

function paginateInMemoryItems<T>(items: readonly T[], options?: CollectionPageOptions): PaginatedResult<T> {
  const { limit, offset } = normalizeCollectionPageOptions(options);
  return {
    items: items.slice(offset, offset + limit),
    total: items.length,
    limit,
    offset,
  };
}

function parseJsonStringArray(raw: unknown): string[] {
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
}

export interface SpreadsheetSummary {
  workbookId: string;
  title: string;
  revision: number;
  dateSystem: "1900" | "1904";
  sheetCount: number;
  sheetNames: string[];
  updatedAt: string;
}

export interface PresentationSummary {
  presentationId: string;
  title: string;
  language: StudioPresentation["language"];
  revision: number;
  status: StudioPresentation["status"];
  slideCount: number;
  themeId: string;
  updatedAt: string;
}

export interface BiReportSummary {
  reportId: string;
  title: string;
  revision: number;
  status: StudioReport["status"];
  datasetManifestId: string;
  datasetVersion: number;
  visualCount: number;
  lastComputedAt: string;
}

export interface BiVisualOutput {
  visualId: string;
  kind: ChartKind;
  titleEn: string;
  titleKm: string;
  state: string;
  chartSpec?: ChartSpec;
  svg?: string;
  accessibleTableHtml?: string;
  columns: string[];
  rows: string[][];
  errorDetail?: string;
}

export interface BiQueryResponse {
  report: StudioReport;
  policyScope: string;
  effectiveDepartments: string[];
  periodStart: string;
  periodEndExclusive: string;
  appliedFilters: {
    departments: string[];
    region: string;
    currency: "USD" | "KHR";
    language: "en" | "km";
  };
  kpis: {
    netSales: string;
    revenueGrowth: string;
    operatingProfit: string;
    operatingMargin: string;
    totalCosts: string;
  };
  primarySvg: string | null;
  visuals: Record<string, BiVisualOutput>;
  table: {
    columns: string[];
    rows: string[][];
  };
  departmentSummaryRows: string[][];
}

export interface OutboxEventRecord {
  eventId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payloadJson: Record<string, unknown>;
  idempotencyKey: string;
  status: "pending" | "dispatched";
  createdAt: string;
}

interface StoredSpreadsheetRecord {
  tenantId: string;
  workspaceId: string;
  workbook: SpreadsheetWorkbook;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  publishedRevision?: number;
  lifecycleStatus: ArtifactReference["lifecycleStatus"];
}

interface StoredPresentationRecord {
  tenantId: string;
  workspaceId: string;
  presentation: StudioPresentation;
  publishedRevision?: number;
  lifecycleStatus: ArtifactReference["lifecycleStatus"];
}

interface StoredBiReportRecord {
  tenantId: string;
  workspaceId: string;
  report: StudioReport;
  engineReportId: string;
  createdBy: string;
  publishedRevision?: number;
  lifecycleStatus: ArtifactReference["lifecycleStatus"];
}

interface StoredReportingPackageRecord {
  tenantId: string;
  workspaceId: string;
  manifest: ReportingPackageManifest;
  publishedIdempotencyKey?: string;
}

function sha256Json(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function resolveSpreadsheetProposalHmacKey(): string {
  const configured =
    process.env.AI_PROPOSAL_SIGNING_SECRET?.trim() || process.env.PROPOSAL_SIGNING_KEY?.trim();
  const jwtSecret = process.env.JWT_SECRET?.trim();
  if (process.env.NODE_ENV === "production") {
    if (!configured || configured.length < 32 || PLACEHOLDER_SECRET_RE.test(configured)) {
      throw new Error(
        "AI_PROPOSAL_SIGNING_SECRET must be set to a strong non-placeholder secret (>= 32 chars) in production.",
      );
    }
    if (jwtSecret && configured === jwtSecret) {
      throw new Error("AI_PROPOSAL_SIGNING_SECRET must be distinct from JWT_SECRET in production.");
    }
    return configured;
  }
  if (configured && configured.length >= 32) return configured;
  if (jwtSecret && jwtSecret.length >= 32) return jwtSecret;
  return EPHEMERAL_SPREADSHEET_HMAC_KEY;
}

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalizeJson(item));
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const val = (value as Record<string, unknown>)[key];
      if (val !== undefined) sorted[key] = canonicalizeJson(val);
    }
    return sorted;
  }
  return value;
}

function canonicalSpreadsheetProposalPayload(
  actor: ActorContext,
  proposal: SignedSpreadsheetOperationProposal,
): string {
  return JSON.stringify(
    canonicalizeJson({
      tenantId: actor.tenantId,
      workspaceId: actor.workspaceId,
      userId: actor.userId,
      operationId: proposal.operationId,
      workbookId: proposal.workbookId,
      expectedRevision: proposal.expectedRevision,
      sheetName: proposal.sheetName,
      targetRange: proposal.targetRange,
      action: proposal.action,
      formula: proposal.formula ?? null,
      fillMode: proposal.fillMode ?? null,
      currencyDisplayOnly: proposal.currencyDisplayOnly ?? null,
      requiresApproval: proposal.requiresApproval,
      blockedReason: proposal.blockedReason ?? null,
      inputLanguage: proposal.inputLanguage,
      source: proposal.source,
      originalCommand: proposal.originalCommand,
      explanation: proposal.explanation ?? null,
      createdAt: proposal.createdAt ?? null,
    }),
  );
}

export function signSpreadsheetProposal(
  actor: ActorContext,
  proposal: SignedSpreadsheetOperationProposal,
): string {
  return createHmac("sha256", resolveSpreadsheetProposalHmacKey())
    .update(canonicalSpreadsheetProposalPayload(actor, proposal))
    .digest("hex");
}

export function verifySpreadsheetProposalSignature(
  actor: ActorContext,
  proposal: SignedSpreadsheetOperationProposal,
  nowMs = Date.now(),
): boolean {
  if (!proposal.createdAt || !proposal.proposalSignature) return false;
  const createdMs = Date.parse(proposal.createdAt);
  if (!Number.isFinite(createdMs) || !Number.isFinite(nowMs)) return false;
  if (nowMs - createdMs > DEFAULT_PROPOSAL_TTL_MS || createdMs > nowMs + MAX_PROPOSAL_CLOCK_SKEW_MS) {
    return false;
  }
  if (!/^[0-9a-f]{64}$/i.test(proposal.proposalSignature)) return false;
  const expected = signSpreadsheetProposal(actor, proposal);
  const a = Buffer.from(proposal.proposalSignature, "hex");
  const b = Buffer.from(expected, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

function computePackageManifestDigest(manifest: Omit<ReportingPackageManifest, "manifestDigestSha256" | "approval" | "publishedAt">): string {
  return sha256Json({
    packageId: manifest.packageId,
    packageVersion: manifest.packageVersion,
    tenantId: manifest.tenantId,
    workspaceId: manifest.workspaceId,
    title: manifest.title,
    reportingPeriod: manifest.reportingPeriod,
    sourceVersions: manifest.sourceVersions,
    metricVersions: manifest.metricVersions,
    resultReferences: manifest.resultReferences,
    artifactRevisions: manifest.artifactRevisions,
    fileChecksums: manifest.fileChecksums,
    validationChecks: manifest.validationChecks,
    classification: manifest.classification,
    audiencePolicy: manifest.audiencePolicy,
    themeVersion: manifest.themeVersion,
  });
}

function tenantSeedSuffix(tenantId: string, workspaceId: string): string {
  return createHash("sha256").update(`${tenantId}::${workspaceId}`).digest("hex").slice(0, 8);
}

function scopeKey(tenantId: string, workspaceId: string): string {
  return `${tenantId}::${workspaceId}`;
}

function itemKey(tenantId: string, workspaceId: string, id: string): string {
  return `${tenantId}::${workspaceId}::${id}`;
}

function pkgKey(tenantId: string, workspaceId: string, packageId: string, packageVersion: number): string {
  return `${tenantId}::${workspaceId}::${packageId}::v${packageVersion}`;
}

function buildSeedSpreadsheet(tenantId: string, workspaceId: string): SpreadsheetWorkbook {
  const suffix = tenantSeedSuffix(tenantId, workspaceId);
  const initial: SpreadsheetWorkbook = {
    workbookId: `wb_ledger_${suffix}`,
    title: "បញ្ជីចំណូល-ចំណាយប្រចាំខែ · Monthly Financial Ledger (Nov 2026)",
    revision: 1,
    dateSystem: "1900",
    unsupportedFeatures: [],
    sheets: [
      {
        sheetId: "sh_pnl_summary",
        name: "P&L Summary",
        cells: {
          A1: { value: "Department / ផ្នែក" },
          B1: { value: "Net Sales (USD)" },
          C1: { value: "COGS (USD)" },
          D1: { value: "OpEx (USD)" },
          E1: { value: "Operating Profit (USD)" },
          A2: { value: "Sales · ផ្នែកលក់" },
          B2: { value: 80000, currency: "USD", numberFormat: "$#,##0.00" },
          C2: { value: 50000, currency: "USD", numberFormat: "$#,##0.00" },
          D2: { value: 10000, currency: "USD", numberFormat: "$#,##0.00" },
          E2: { value: null, formula: "=B2-C2-D2", currency: "USD", numberFormat: "$#,##0.00" },
          A3: { value: "Services · សេវាកម្ម" },
          B3: { value: 45000, currency: "USD", numberFormat: "$#,##0.00" },
          C3: { value: 25000, currency: "USD", numberFormat: "$#,##0.00" },
          D3: { value: 5000, currency: "USD", numberFormat: "$#,##0.00" },
          E3: { value: null, formula: "=B3-C3-D3", currency: "USD", numberFormat: "$#,##0.00" },
          A4: { value: "Retail · លក់រាយ" },
          B4: { value: 25000, currency: "USD", numberFormat: "$#,##0.00" },
          C4: { value: 15000, currency: "USD", numberFormat: "$#,##0.00" },
          D4: { value: 5000, currency: "USD", numberFormat: "$#,##0.00" },
          E4: { value: null, formula: "=B4-C4-D4", currency: "USD", numberFormat: "$#,##0.00" },
          A5: { value: "Total / សរុប" },
          B5: { value: null, formula: "=SUM(B2:B4)", currency: "USD", numberFormat: "$#,##0.00", protected: true },
          C5: { value: null, formula: "=SUM(C2:C4)", currency: "USD", numberFormat: "$#,##0.00" },
          D5: { value: null, formula: "=SUM(D2:D4)", currency: "USD", numberFormat: "$#,##0.00" },
          E5: { value: null, formula: "=SUM(E2:E4)", currency: "USD", numberFormat: "$#,##0.00", protected: true },
          A6: { value: "Operating Margin / អត្រាចំណេញ" },
          E6: { value: null, formula: "=ROUND(E5/B5,4)", numberFormat: "0.00%" },
        },
      },
      {
        sheetId: "sh_account_codes",
        name: "Account Codes",
        cells: {
          A1: { value: "Account Code" },
          B1: { value: "Description / បរិយាយ" },
          C1: { value: "Balance (USD)" },
          A2: { value: "001245", numberFormat: "@" },
          B2: { value: "Operating Cash · សាច់ប្រាក់ប្រតិបត្តិការ" },
          C2: { value: 150000, currency: "USD", numberFormat: "$#,##0.00" },
          A3: { value: "001246", numberFormat: "@" },
          B3: { value: "Operating Reserve · មូលនិធិបម្រុង" },
          C3: { value: 40000, currency: "USD", numberFormat: "$#,##0.00" },
        },
      },
    ],
  };
  return recalculateWorkbook(initial).workbook;
}

function buildMetricRef(params: {
  metricId: string;
  label: string;
  formatted: string;
  datasetId: string;
  unit: string;
  currency?: string;
}): LinkedMetricReference {
  return {
    datasetId: params.datasetId,
    datasetVersion: "v1",
    metricId: params.metricId,
    metricVersion: "v1",
    reportingPeriod: "2026-11-01..2026-12-01",
    filterContext: { departments: "Sales,Services,Retail" },
    unit: params.unit,
    currency: params.currency,
    approvalStatus: "certified",
    freshnessTimestamp: "2026-11-30T23:59:59.000Z",
    mode: "live_draft",
    displayLabel: params.label,
    cachedFormattedValue: params.formatted,
    precisionPolicyId: "FIN-POL-V1",
  };
}

function buildSeedPresentation(
  actor: ActorContext,
  evaluated: EvaluatedReportResponse,
): StudioPresentation {
  const suffix = tenantSeedSuffix(actor.tenantId, actor.workspaceId);
  const datasetId = `ds_s12_finance_${actor.tenantId}`;
  const netSalesRef =
    evaluated.visualResults.vis_kpi_net_sales?.metricResults["FIN-NET-SALES"]?.linkedMetricReference ??
    buildMetricRef({
      metricId: "FIN-NET-SALES",
      label: "Net sales revenue",
      formatted: "$150,000.00",
      datasetId,
      unit: "currency",
      currency: "USD",
    });
  const opProfitRef =
    evaluated.visualResults.vis_kpi_op_profit?.metricResults["FIN-OPERATING-PROFIT"]?.linkedMetricReference ??
    buildMetricRef({
      metricId: "FIN-OPERATING-PROFIT",
      label: "Operating profit",
      formatted: "$40,000.00",
      datasetId,
      unit: "currency",
      currency: "USD",
    });
  const opMarginRef =
    evaluated.visualResults.vis_kpi_op_profit?.metricResults["FIN-OPERATING-MARGIN"]?.linkedMetricReference ??
    buildMetricRef({
      metricId: "FIN-OPERATING-MARGIN",
      label: "Operating margin",
      formatted: "26.67%",
      datasetId,
      unit: "percent",
    });

  const revChartSpec = evaluated.visualResults.vis_chart_dept_revenue?.chartSpec!;
  const budgetChartSpec = evaluated.visualResults.vis_chart_budget_vs_actual?.chartSpec!;

  const deck = createGoldenManagementDeck({
    tenantId: actor.tenantId,
    workspaceId: actor.workspaceId,
    actorId: actor.userId,
    language: "bilingual",
    scopeLabel: "All Departments · គ្រប់ផ្នែក (Nov 2026)",
    netSalesRef,
    opProfitRef,
    opMarginRef,
    revenueChartSpec: revChartSpec,
    budgetChartSpec,
    departmentTableRows: evaluated.departmentSummaryRows,
  });

  return {
    ...deck,
    presentationId: `pres_exec_${suffix}`,
    title: "របាយការណ៍គ្រប់គ្រងប្រចាំខែ · Monthly Management Review (Nov 2026)",
  };
}

function resolveThemeById(themeId?: string, current?: PresentationTheme): PresentationTheme {
  if (themeId === CORPORATE_THEME_SLATE_V2.themeId) {
    return structuredClone(CORPORATE_THEME_SLATE_V2);
  }
  if (themeId === CORPORATE_THEME_V1.themeId) {
    return structuredClone(CORPORATE_THEME_V1);
  }
  return current ? structuredClone(current) : structuredClone(CORPORATE_THEME_V1);
}

export class StudioArtifactStore {
  private readonly db?: PgDatabaseAdapter;
  private readonly audit?: AuditStore;
  private readonly enforceTwoPersonApproval: boolean;
  private readonly parserWorker?: IsolatedParserWorkerClient;
  private readonly intelligence: IntelligenceStudioEngine;

  private readonly seededScopes = new Set<string>();
  private readonly spreadsheets = new Map<string, StoredSpreadsheetRecord>();
  private readonly presentations = new Map<string, StoredPresentationRecord>();
  private readonly biReports = new Map<string, StoredBiReportRecord>();
  private readonly reportingPackages = new Map<string, StoredReportingPackageRecord>();
  private readonly outboxByScope = new Map<string, OutboxEventRecord[]>();
  private readonly engineReportIdByReportKey = new Map<string, string>();
  private readonly seededDatasets = new Set<string>();

  constructor(
    options: {
      db?: PgDatabaseAdapter;
      audit?: AuditStore;
      enforceTwoPersonApproval?: boolean;
      parserWorker?: IsolatedParserWorkerClient;
    } = {},
  ) {
    this.db = options.db;
    this.audit = options.audit;
    this.enforceTwoPersonApproval = Boolean(options.enforceTwoPersonApproval);
    this.parserWorker = options.parserWorker;
    this.intelligence = new IntelligenceStudioEngine(undefined, options.audit);
  }

  private assertPolicy(
    actor: ActorContext,
    resource: "spreadsheet" | "presentation" | "dashboard" | "reporting_package" | "export" | "ai_assistant",
    action: "read" | "create" | "write" | "approve" | "publish" | "export" | "apply_ai",
    source: "manual" | "typed_ai" | "voice_command" | "system" = "manual",
  ): void {
    assertPolicyAllowed({
      actor,
      resourceTenantId: actor.tenantId,
      resourceWorkspaceId: actor.workspaceId,
      resource,
      action,
      source,
      ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
    });
  }

  private async recordAuditEvent(
    actor: ActorContext,
    entry: {
      source: "manual" | "typed_ai" | "voice_command" | "export" | "system";
      action: string;
      outcome: "success" | "denied" | "failed";
      targetType: string;
      targetId: string;
      revisionBefore?: number;
      revisionAfter?: number;
      summary: string;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void> {
    const safeSummary = redactAuditString(entry.summary);
    const safeMetadata = entry.metadata ? (redactAuditValue(entry.metadata) as Record<string, unknown>) : undefined;
    if (this.audit) {
      this.audit.append({
        auditId: `aud_${randomUUID()}`,
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: entry.source,
        action: entry.action,
        outcome: entry.outcome,
        revisionBefore: entry.revisionBefore,
        revisionAfter: entry.revisionAfter,
        summary: safeSummary,
        metadata: safeMetadata,
        createdAt: new Date().toISOString(),
      });
    }
    if (this.db) {
      await withTenantTransaction(
        this.db,
        actor.tenantId,
        async (tx) => {
          await tx.query(
            `INSERT INTO audit_logs (
               audit_id, tenant_id, workspace_id, actor_id, actor_role, source, action, outcome,
               target_type, target_id, revision_before, revision_after, summary, metadata
             ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)`,
            [
              randomUUID(),
              actor.tenantId,
              actor.workspaceId,
              actor.userId,
              actor.role,
              entry.source,
              entry.action,
              entry.outcome,
              entry.targetType,
              entry.targetId,
              entry.revisionBefore ?? null,
              entry.revisionAfter ?? null,
              safeSummary,
              safeMetadata ? JSON.stringify(safeMetadata) : null,
            ],
          );
        },
        actor.workspaceId,
      );
    }
  }

  private ensureDatasetsSeeded(tenantId: string, workspaceId: string): void {
    const key = scopeKey(tenantId, workspaceId);
    if (!this.seededDatasets.has(key)) {
      this.intelligence.seedSection12TenantData(tenantId, workspaceId);
      this.seededDatasets.add(key);
    }
  }

  private buildInitialBiReport(actor: ActorContext): { report: StudioReport; engineReportId: string } {
    this.ensureDatasetsSeeded(actor.tenantId, actor.workspaceId);
    const suffix = tenantSeedSuffix(actor.tenantId, actor.workspaceId);
    const syntheticEditor: ActorContext = { ...actor, role: "editor" };
    const created = this.intelligence.createManagementReport(syntheticEditor, {
      title: "ផ្ទាំងវិភាគហិរញ្ញវត្ថុ · Monthly Management Intelligence Report (Nov 2026)",
    });
    const engineReportId = created.reportId;
    const report: StudioReport = {
      ...created,
      reportId: `rep_bi_${suffix}`,
    };
    this.engineReportIdByReportKey.set(
      itemKey(actor.tenantId, actor.workspaceId, report.reportId),
      engineReportId,
    );
    return { report, engineReportId };
  }

  private async ensureSeededForScope(actor: ActorContext): Promise<void> {
    const sKey = scopeKey(actor.tenantId, actor.workspaceId);
    if (this.seededScopes.has(sKey)) return;

    this.ensureDatasetsSeeded(actor.tenantId, actor.workspaceId);

    if (this.db) {
      const existing = await withTenantTransaction(
        this.db,
        actor.tenantId,
        async (tx) => {
          const res = await tx.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM xi_artifacts
             WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
               AND kind IN ('spreadsheet', 'presentation', 'dashboard')`,
            [actor.tenantId, actor.workspaceId],
          );
          return Number(res.rows[0]?.cnt ?? 0);
        },
        actor.workspaceId,
      );
      if (existing > 0) {
        this.seededScopes.add(sKey);
        return;
      }
    }

    const now = new Date().toISOString();
    const suffix = tenantSeedSuffix(actor.tenantId, actor.workspaceId);

    const workbook = buildSeedSpreadsheet(actor.tenantId, actor.workspaceId);
    const { report: biReport, engineReportId } = this.buildInitialBiReport(actor);
    const syntheticViewer: ActorContext = { ...actor, role: "owner" };
    const evalPolicy: DataScopePolicy = {
      policyId: "pol_seed_bi",
      policyVersion: 1,
      tenantId: actor.tenantId,
      principalRole: "owner",
      allowedDepartments: "ALL",
      allowedColumns: [...STANDARD_FINANCE_COLUMNS],
      canExportUnderlyingDetail: true,
      canPublish: true,
    };
    const evaluated = await this.intelligence.evaluateReport(syntheticViewer, evalPolicy, engineReportId, {
      interactionSeq: 1,
      language: "en",
    });
    const presentation = buildSeedPresentation(actor, evaluated);

    const wbRef: ArtifactRevisionReference = {
      artifactId: workbook.workbookId,
      kind: "spreadsheet",
      revision: workbook.revision,
      contentSha256: sha256Json(workbook),
      createdBy: actor.userId,
      createdAt: now,
    };
    const presRef: ArtifactRevisionReference = {
      artifactId: presentation.presentationId,
      kind: "presentation",
      revision: presentation.revision,
      contentSha256: sha256Json(presentation),
      createdBy: actor.userId,
      createdAt: now,
    };
    const biRef: ArtifactRevisionReference = {
      artifactId: biReport.reportId,
      kind: "dashboard",
      revision: biReport.revision,
      contentSha256: sha256Json(biReport),
      createdBy: actor.userId,
      createdAt: now,
    };

    const validationChecks: PublicationValidationCheck[] = [
      { checkId: "CHK-FIN-POL-V1", passed: true, detail: "Section 12 FIN-POL-V1 totals reconciled ($150,000.00 Net Sales / $40,000.00 Operating Profit)." },
      { checkId: "CHK-TENANT-SCOPE", passed: true, detail: "Artifacts belong exclusively to tenant/workspace scope." },
    ];
    const baseManifest = {
      packageId: `pkg_mgmt_${suffix}`,
      packageVersion: 1,
      tenantId: actor.tenantId,
      workspaceId: actor.workspaceId,
      title: "កញ្ចប់របាយការណ៍គ្រប់គ្រង · November 2026 Management Reporting Package",
      reportingPeriod: { start: "2026-11-01", endExclusive: "2026-12-01" },
      sourceVersions: [
        {
          datasetId: biReport.datasetManifestId,
          version: biReport.datasetVersion,
          datasetSha256: sha256Json(biReport.datasetManifestId),
          granularity: "invoice_line",
          requiredColumns: [...STANDARD_FINANCE_COLUMNS],
          status: "certified" as const,
        },
      ],
      metricVersions: [
        { metricId: "FIN-NET-SALES", version: 1 },
        { metricId: "FIN-OPERATING-PROFIT", version: 1 },
        { metricId: "FIN-OPERATING-MARGIN", version: 1 },
      ],
      resultReferences: [],
      artifactRevisions: [wbRef, presRef, biRef],
      fileChecksums: {
        [`${workbook.workbookId}.json`]: wbRef.contentSha256,
        [`${presentation.presentationId}.json`]: presRef.contentSha256,
        [`${biReport.reportId}.json`]: biRef.contentSha256,
      },
      validationChecks,
      allValidationsPassed: true,
      classification: "internal" as const,
      audiencePolicy: "internal-board-review",
      themeVersion: 1,
      lifecycleStatus: "staged" as const,
    };
    const manifest: ReportingPackageManifest = {
      ...baseManifest,
      manifestDigestSha256: computePackageManifestDigest(baseManifest),
    };

    if (this.db) {
      const seeds: Array<{ id: string; kind: ArtifactKind; title: string; rev: number; ref: ArtifactRevisionReference; payload: unknown }> = [
        { id: workbook.workbookId, kind: "spreadsheet", title: workbook.title, rev: workbook.revision, ref: wbRef, payload: workbook },
        { id: presentation.presentationId, kind: "presentation", title: presentation.title, rev: presentation.revision, ref: presRef, payload: presentation },
        { id: biReport.reportId, kind: "dashboard", title: biReport.title, rev: biReport.revision, ref: biRef, payload: biReport },
      ];
      for (const s of seeds) {
        await persistArtifactRow(this.db, {
          artifactId: s.id,
          tenantId: actor.tenantId,
          workspaceId: actor.workspaceId,
          kind: s.kind,
          title: s.title,
          currentRevision: s.rev,
          ownerId: actor.userId,
          classification: "internal",
          lifecycleStatus: "draft",
          updatedAt: now,
        });
        await persistRevisionRow(this.db, actor.tenantId, s.ref, actor.workspaceId, s.payload);
      }
      await persistReportingPackageRow(this.db, manifest);
    } else {
      this.spreadsheets.set(itemKey(actor.tenantId, actor.workspaceId, workbook.workbookId), {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        workbook,
        createdBy: actor.userId,
        createdAt: now,
        updatedAt: now,
        lifecycleStatus: "draft",
      });
      this.presentations.set(itemKey(actor.tenantId, actor.workspaceId, presentation.presentationId), {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        presentation,
        lifecycleStatus: "draft",
      });
      this.biReports.set(itemKey(actor.tenantId, actor.workspaceId, biReport.reportId), {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        report: biReport,
        engineReportId,
        createdBy: actor.userId,
        lifecycleStatus: "draft",
      });
      this.reportingPackages.set(
        pkgKey(actor.tenantId, actor.workspaceId, manifest.packageId, manifest.packageVersion),
        { tenantId: actor.tenantId, workspaceId: actor.workspaceId, manifest },
      );
    }

    this.seededScopes.add(sKey);
  }

  private async countArtifactsByKindPg(actor: ActorContext, kind: ArtifactKind): Promise<number> {
    return withTenantTransaction(
      this.db!,
      actor.tenantId,
      async (tx) => {
        const res = await tx.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
           FROM xi_artifacts a
           JOIN xi_artifact_revisions r
             ON r.tenant_id = a.tenant_id AND r.artifact_id = a.artifact_id AND r.revision = a.current_revision
           WHERE a.tenant_id = $1::uuid AND a.workspace_id = $2::uuid AND a.kind = $3 AND r.payload_json IS NOT NULL`,
          [actor.tenantId, actor.workspaceId, kind],
        );
        return Number(res.rows[0]?.cnt ?? 0);
      },
      actor.workspaceId,
    );
  }

  private async loadSingleArtifactPg<T>(
    actor: ActorContext,
    kind: ArtifactKind,
    artifactId: string,
  ): Promise<{ artifactId: string; currentRevision: number; updatedAt: string; payload: T } | null> {
    return withTenantTransaction(
      this.db!,
      actor.tenantId,
      async (tx) => {
        const res = await tx.query<{
          artifact_id: string;
          current_revision: number;
          updated_at: string;
          payload_json: T | string | null;
        }>(
          `SELECT a.artifact_id, a.current_revision, a.updated_at::text, r.payload_json
           FROM xi_artifacts a
           JOIN xi_artifact_revisions r
             ON r.tenant_id = a.tenant_id AND r.artifact_id = a.artifact_id AND r.revision = a.current_revision
           WHERE a.tenant_id = $1::uuid AND a.workspace_id = $2::uuid AND a.artifact_id = $3 AND a.kind = $4`,
          [actor.tenantId, actor.workspaceId, artifactId, kind],
        );
        const row = res.rows[0];
        if (!row || row.payload_json === null) return null;
        return {
          artifactId: row.artifact_id,
          currentRevision: Number(row.current_revision),
          updatedAt: row.updated_at,
          payload: typeof row.payload_json === "string" ? (JSON.parse(row.payload_json) as T) : row.payload_json,
        };
      },
      actor.workspaceId,
    );
  }

  private async updateArtifactWithLockPg<T>(
    actor: ActorContext,
    kind: ArtifactKind,
    artifactId: string,
    expectedRevision: number,
    title: string,
    nextRevision: number,
    payload: T,
    lifecycleStatus: ArtifactReference["lifecycleStatus"] = "draft",
  ): Promise<void> {
    const now = new Date().toISOString();
    const contentSha256 = sha256Json(payload);
    await withTenantTransaction(
      this.db!,
      actor.tenantId,
      async (tx) => {
        const cur = await tx.query<{ current_revision: number }>(
          `SELECT current_revision FROM xi_artifacts
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND artifact_id = $3 AND kind = $4
           FOR UPDATE`,
          [actor.tenantId, actor.workspaceId, artifactId, kind],
        );
        const row = cur.rows[0];
        if (!row) {
          throw new StudioStoreError(404, `${kind.toUpperCase()}_NOT_FOUND`, `${kind} '${artifactId}' not found.`);
        }
        if (Number(row.current_revision) !== expectedRevision) {
          throw new StudioStoreError(
            409,
            "REVISION_CONFLICT",
            `Expected revision ${expectedRevision}, current revision is ${row.current_revision}.`,
          );
        }
        await tx.query(
          `UPDATE xi_artifacts
           SET title = $1, current_revision = $2, lifecycle_status = $3, updated_at = $4::timestamptz
           WHERE tenant_id = $5::uuid AND workspace_id = $6::uuid AND artifact_id = $7`,
          [title, nextRevision, lifecycleStatus, now, actor.tenantId, actor.workspaceId, artifactId],
        );
        await tx.query(
          `INSERT INTO xi_artifact_revisions
            (tenant_id, workspace_id, artifact_id, revision, kind, content_sha256, restored_from_revision, created_by, created_at, payload_json)
           VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, NULL, $7::uuid, $8::timestamptz, $9::jsonb)`,
          [
            actor.tenantId,
            actor.workspaceId,
            artifactId,
            nextRevision,
            kind,
            contentSha256,
            actor.userId,
            now,
            JSON.stringify(payload),
          ],
        );
      },
      actor.workspaceId,
    );
  }

  // =========================================================================
  // SPREADSHEET STUDIO
  // =========================================================================

  async listSpreadsheetsPage(
    actor: ActorContext,
    options?: CollectionPageOptions,
  ): Promise<PaginatedResult<SpreadsheetSummary>> {
    this.assertPolicy(actor, "spreadsheet", "read");
    await this.ensureSeededForScope(actor);
    const { limit, offset } = normalizeCollectionPageOptions(options);

    if (this.db) {
      const page = await withTenantTransaction(
        this.db,
        actor.tenantId,
        async (tx) => {
          const res = await tx.query<{
            workbook_id: string;
            title: string;
            revision: number;
            date_system: string;
            sheet_count: number;
            sheet_names_json: unknown;
            updated_at: string;
            total_count: number;
          }>(
            `SELECT
               COALESCE(r.payload_json->>'workbookId', a.artifact_id) AS workbook_id,
               COALESCE(r.payload_json->>'title', a.title) AS title,
               COALESCE((r.payload_json->>'revision')::int, a.current_revision) AS revision,
               COALESCE(r.payload_json->>'dateSystem', '1900') AS date_system,
               COALESCE(jsonb_array_length(r.payload_json->'sheets'), 0)::int AS sheet_count,
               COALESCE(
                 (SELECT jsonb_agg(s->>'name') FROM jsonb_array_elements(COALESCE(r.payload_json->'sheets', '[]'::jsonb)) AS s),
                 '[]'::jsonb
               ) AS sheet_names_json,
               a.updated_at::text AS updated_at,
               COUNT(*) OVER()::int AS total_count
             FROM xi_artifacts a
             JOIN xi_artifact_revisions r
               ON r.tenant_id = a.tenant_id AND r.artifact_id = a.artifact_id AND r.revision = a.current_revision
             WHERE a.tenant_id = $1::uuid AND a.workspace_id = $2::uuid AND a.kind = 'spreadsheet' AND r.payload_json IS NOT NULL
             ORDER BY a.updated_at DESC
             LIMIT $3 OFFSET $4`,
            [actor.tenantId, actor.workspaceId, limit, offset],
          );
          const items: SpreadsheetSummary[] = res.rows.map((r) => ({
            workbookId: r.workbook_id,
            title: r.title,
            revision: Number(r.revision),
            dateSystem: r.date_system === "1904" ? "1904" : "1900",
            sheetCount: Number(r.sheet_count),
            sheetNames: parseJsonStringArray(r.sheet_names_json),
            updatedAt: r.updated_at,
          }));
          const total = res.rows.length > 0 ? Number(res.rows[0]!.total_count) : null;
          return { items, total };
        },
        actor.workspaceId,
      );
      const total =
        page.total !== null ? page.total : offset === 0 ? 0 : await this.countArtifactsByKindPg(actor, "spreadsheet");
      return { items: page.items, total, limit, offset };
    }

    const out: SpreadsheetSummary[] = [];
    for (const rec of this.spreadsheets.values()) {
      if (rec.tenantId === actor.tenantId && rec.workspaceId === actor.workspaceId) {
        out.push({
          workbookId: rec.workbook.workbookId,
          title: rec.workbook.title,
          revision: rec.workbook.revision,
          dateSystem: rec.workbook.dateSystem,
          sheetCount: rec.workbook.sheets.length,
          sheetNames: rec.workbook.sheets.map((s) => s.name),
          updatedAt: rec.updatedAt,
        });
      }
    }
    out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return paginateInMemoryItems(out, { limit, offset });
  }

  async listSpreadsheets(actor: ActorContext): Promise<SpreadsheetSummary[]> {
    const page = await this.listSpreadsheetsPage(actor, { limit: 200, offset: 0 });
    return page.items;
  }

  async getSpreadsheet(actor: ActorContext, workbookId: string): Promise<SpreadsheetWorkbook> {
    this.assertPolicy(actor, "spreadsheet", "read");
    await this.ensureSeededForScope(actor);

    if (this.db) {
      const row = await this.loadSingleArtifactPg<SpreadsheetWorkbook>(actor, "spreadsheet", workbookId);
      if (!row) {
        throw new StudioStoreError(404, "SPREADSHEET_NOT_FOUND", `Spreadsheet '${workbookId}' not found.`);
      }
      return structuredClone(row.payload);
    }

    const exact = this.spreadsheets.get(itemKey(actor.tenantId, actor.workspaceId, workbookId));
    if (exact) return structuredClone(exact.workbook);
    for (const cand of this.spreadsheets.values()) {
      if (cand.workbook.workbookId === workbookId) {
        assertTenantWorkspaceAccess(actor, cand.tenantId, cand.workspaceId);
      }
    }
    throw new StudioStoreError(404, "SPREADSHEET_NOT_FOUND", `Spreadsheet '${workbookId}' not found.`);
  }

  async createSpreadsheet(
    actor: ActorContext,
    input: { title: string; dateSystem?: "1900" | "1904"; sheets?: SpreadsheetWorksheet[] },
  ): Promise<SpreadsheetWorkbook> {
    this.assertPolicy(actor, "spreadsheet", "create");
    await this.ensureSeededForScope(actor);
    const now = new Date().toISOString();
    const workbookId = `wb_${randomUUID().slice(0, 12)}`;
    const initialSheets: SpreadsheetWorksheet[] =
      input.sheets && input.sheets.length > 0
        ? structuredClone(input.sheets)
        : [{ sheetId: `sh_${randomUUID().slice(0, 8)}`, name: "Sheet1", cells: {} }];
    const evaluated = recalculateWorkbook({
      workbookId,
      title: input.title.trim(),
      revision: 1,
      dateSystem: input.dateSystem ?? "1900",
      sheets: initialSheets,
      unsupportedFeatures: [],
    }).workbook;

    if (this.db) {
      await persistArtifactRow(this.db, {
        artifactId: evaluated.workbookId,
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        kind: "spreadsheet",
        title: evaluated.title,
        currentRevision: 1,
        ownerId: actor.userId,
        classification: "internal",
        lifecycleStatus: "draft",
        updatedAt: now,
      });
      await persistRevisionRow(
        this.db,
        actor.tenantId,
        {
          artifactId: evaluated.workbookId,
          kind: "spreadsheet",
          revision: 1,
          contentSha256: sha256Json(evaluated),
          createdBy: actor.userId,
          createdAt: now,
        },
        actor.workspaceId,
        evaluated,
      );
    } else {
      this.spreadsheets.set(itemKey(actor.tenantId, actor.workspaceId, evaluated.workbookId), {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        workbook: structuredClone(evaluated),
        createdBy: actor.userId,
        createdAt: now,
        updatedAt: now,
        lifecycleStatus: "draft",
      });
    }

    await this.recordAuditEvent(actor, {
      source: "manual",
      action: "spreadsheet.created",
      outcome: "success",
      targetType: "spreadsheet",
      targetId: evaluated.workbookId,
      revisionAfter: 1,
      summary: `Created spreadsheet '${evaluated.title}'.`,
    });
    return evaluated;
  }

  async updateSpreadsheet(
    actor: ActorContext,
    workbookId: string,
    input: {
      expectedRevision: number;
      title?: string;
      dateSystem?: "1900" | "1904";
      sheets: SpreadsheetWorksheet[];
    },
  ): Promise<SpreadsheetWorkbook> {
    this.assertPolicy(actor, "spreadsheet", "write");
    const current = await this.getSpreadsheet(actor, workbookId);
    if (current.revision !== input.expectedRevision) {
      throw new StudioStoreError(
        409,
        "REVISION_CONFLICT",
        `Expected revision ${input.expectedRevision}, current revision is ${current.revision}.`,
      );
    }
    const nextRevision = current.revision + 1;
    const nextRaw: SpreadsheetWorkbook = {
      workbookId: current.workbookId,
      title: input.title?.trim() || current.title,
      revision: nextRevision,
      dateSystem: input.dateSystem ?? current.dateSystem,
      sheets: structuredClone(input.sheets),
      unsupportedFeatures: [],
    };
    const next = recalculateWorkbook(nextRaw).workbook;
    const now = new Date().toISOString();

    if (this.db) {
      await this.updateArtifactWithLockPg(
        actor,
        "spreadsheet",
        workbookId,
        input.expectedRevision,
        next.title,
        nextRevision,
        next,
      );
    } else {
      const rec = this.spreadsheets.get(itemKey(actor.tenantId, actor.workspaceId, workbookId))!;
      rec.workbook = structuredClone(next);
      rec.updatedAt = now;
    }

    await this.recordAuditEvent(actor, {
      source: "manual",
      action: "spreadsheet.updated",
      outcome: "success",
      targetType: "spreadsheet",
      targetId: workbookId,
      revisionBefore: input.expectedRevision,
      revisionAfter: nextRevision,
      summary: `Updated spreadsheet '${next.title}' to revision ${nextRevision}.`,
    });
    return next;
  }

  async evaluateSpreadsheet(
    actor: ActorContext,
    workbookId: string,
    opts?: { sheets?: SpreadsheetWorksheet[]; persist?: boolean; expectedRevision?: number },
  ): Promise<{
    spreadsheet: SpreadsheetWorkbook;
    cyclesDetected: string[][];
    unsupportedCells: Array<{ sheet: string; cell: string; functionName: string }>;
  }> {
    if (opts?.persist) {
      this.assertPolicy(actor, "spreadsheet", "write");
    } else {
      this.assertPolicy(actor, "spreadsheet", "read");
    }
    const current = await this.getSpreadsheet(actor, workbookId);
    const candidate: SpreadsheetWorkbook = {
      ...current,
      sheets: opts?.sheets ? structuredClone(opts.sheets) : current.sheets,
    };
    const evaluated = recalculateWorkbook(candidate);

    if (opts?.persist) {
      const expected = opts.expectedRevision ?? current.revision;
      const saved = await this.updateSpreadsheet(actor, workbookId, {
        expectedRevision: expected,
        sheets: evaluated.workbook.sheets,
      });
      return {
        spreadsheet: saved,
        cyclesDetected: evaluated.cyclesDetected,
        unsupportedCells: evaluated.unsupportedCells,
      };
    }

    return {
      spreadsheet: evaluated.workbook,
      cyclesDetected: evaluated.cyclesDetected,
      unsupportedCells: evaluated.unsupportedCells,
    };
  }

  async exportSpreadsheetCsv(
    actor: ActorContext,
    workbookId: string,
    sheetName?: string,
  ): Promise<CsvExportSafetyReport & { filename: string }> {
    this.assertPolicy(actor, "export", "export");
    const workbook = recalculateWorkbook(await this.getSpreadsheet(actor, workbookId)).workbook;
    const sheet = sheetName
      ? workbook.sheets.find((s) => s.name === sheetName || s.sheetId === sheetName)
      : workbook.sheets[0];
    if (!sheet) {
      throw new StudioStoreError(404, "SHEET_NOT_FOUND", `Worksheet '${sheetName ?? ""}' not found.`);
    }
    const report = exportSheetToSafeCsv(sheet);
    await this.recordAuditEvent(actor, {
      source: "export",
      action: "spreadsheet.exported_csv",
      outcome: "success",
      targetType: "spreadsheet",
      targetId: workbookId,
      summary: `Exported CSV for '${workbook.title}' (${sheet.name}); neutralized ${report.neutralizedFormulaCells} formula-like cell(s).`,
    });
    const base = workbook.title.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 60) || "spreadsheet";
    return { ...report, filename: `${base}.csv` };
  }

  async exportSpreadsheetXlsx(
    actor: ActorContext,
    workbookId: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    this.assertPolicy(actor, "export", "export");
    const workbook = await this.getSpreadsheet(actor, workbookId);
    const buffer = await exportWorkbookToXlsxBuffer(workbook);
    await this.recordAuditEvent(actor, {
      source: "export",
      action: "spreadsheet.exported_xlsx",
      outcome: "success",
      targetType: "spreadsheet",
      targetId: workbookId,
      summary: `Exported XLSX for '${workbook.title}' (${buffer.byteLength} bytes).`,
    });
    const base = workbook.title.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 60) || "spreadsheet";
    return { buffer, filename: `${base}.xlsx` };
  }

  async planSpreadsheetAi(
    actor: ActorContext,
    workbookId: string,
    input: {
      sheetName?: string;
      targetRange: string;
      command: string;
      inputLanguage: "en" | "km";
      source: "typed_ai" | "voice_command";
    },
  ): Promise<SignedSpreadsheetOperationProposal> {
    this.assertPolicy(actor, "ai_assistant", "read", input.source);
    this.assertPolicy(actor, "spreadsheet", "write", input.source);
    const workbook = await this.getSpreadsheet(actor, workbookId);
    const sheetName = input.sheetName || workbook.sheets[0]?.name || "Sheet1";
    const proposal = planSpreadsheetCommand({
      workbook,
      sheetName,
      targetRange: input.targetRange,
      command: input.command,
      inputLanguage: input.inputLanguage,
      source: input.source,
    });
    const createdAt = new Date().toISOString();
    const signed: SignedSpreadsheetOperationProposal = {
      ...proposal,
      createdAt,
    };
    signed.proposalSignature = signSpreadsheetProposal(actor, signed);
    return signed;
  }

  async applySpreadsheetAi(
    actor: ActorContext,
    workbookId: string,
    proposal: SignedSpreadsheetOperationProposal,
    approved: boolean,
  ): Promise<SpreadsheetWorkbook> {
    this.assertPolicy(actor, "ai_assistant", "apply_ai", proposal.source);
    this.assertPolicy(actor, "spreadsheet", "write", proposal.source);
    if (proposal.workbookId !== workbookId) {
      throw new StudioStoreError(400, "WORKBOOK_MISMATCH", "Proposal workbookId does not match target spreadsheet.");
    }
    if (!verifySpreadsheetProposalSignature(actor, proposal)) {
      throw new StudioStoreError(
        403,
        "INVALID_PROPOSAL_SIGNATURE",
        "AI spreadsheet proposal signature is missing, tampered, expired, or bound to a different actor.",
      );
    }
    if (!approved) {
      throw new StudioStoreError(400, "APPROVAL_REQUIRED", "Explicit approval is required before mutating workbook.");
    }

    const current = await this.getSpreadsheet(actor, workbookId);
    const updated = applySpreadsheetProposal(current, { ...proposal, requiresApproval: true }, approved);
    const now = new Date().toISOString();

    if (this.db) {
      await this.updateArtifactWithLockPg(
        actor,
        "spreadsheet",
        workbookId,
        proposal.expectedRevision,
        updated.title,
        updated.revision,
        updated,
      );
    } else {
      const rec = this.spreadsheets.get(itemKey(actor.tenantId, actor.workspaceId, workbookId))!;
      rec.workbook = structuredClone(updated);
      rec.updatedAt = now;
    }

    await this.recordAuditEvent(actor, {
      source: proposal.source,
      action: `spreadsheet.ai_${proposal.action}`,
      outcome: "success",
      targetType: "spreadsheet",
      targetId: workbookId,
      revisionBefore: proposal.expectedRevision,
      revisionAfter: updated.revision,
      summary: proposal.explanation,
      metadata: { operationId: proposal.operationId, targetRange: proposal.targetRange },
    });
    return updated;
  }

  // =========================================================================
  // PRESENTATION STUDIO
  // =========================================================================

  async listPresentationsPage(
    actor: ActorContext,
    options?: CollectionPageOptions,
  ): Promise<PaginatedResult<PresentationSummary>> {
    this.assertPolicy(actor, "presentation", "read");
    await this.ensureSeededForScope(actor);
    const { limit, offset } = normalizeCollectionPageOptions(options);

    if (this.db) {
      const page = await withTenantTransaction(
        this.db,
        actor.tenantId,
        async (tx) => {
          const res = await tx.query<{
            presentation_id: string;
            title: string;
            language: string;
            revision: number;
            status: string;
            slide_count: number;
            theme_id: string;
            updated_at: string;
            total_count: number;
          }>(
            `SELECT
               COALESCE(r.payload_json->>'presentationId', a.artifact_id) AS presentation_id,
               COALESCE(r.payload_json->>'title', a.title) AS title,
               COALESCE(r.payload_json->>'language', 'en') AS language,
               COALESCE((r.payload_json->>'revision')::int, a.current_revision) AS revision,
               COALESCE(r.payload_json->>'status', a.lifecycle_status, 'draft') AS status,
               COALESCE(jsonb_array_length(r.payload_json->'slides'), 0)::int AS slide_count,
               COALESCE(r.payload_json->'theme'->>'themeId', 'theme_corporate_navy') AS theme_id,
               COALESCE(r.payload_json->>'updatedAt', a.updated_at::text) AS updated_at,
               COUNT(*) OVER()::int AS total_count
             FROM xi_artifacts a
             JOIN xi_artifact_revisions r
               ON r.tenant_id = a.tenant_id AND r.artifact_id = a.artifact_id AND r.revision = a.current_revision
             WHERE a.tenant_id = $1::uuid AND a.workspace_id = $2::uuid AND a.kind = 'presentation' AND r.payload_json IS NOT NULL
             ORDER BY COALESCE(r.payload_json->>'updatedAt', a.updated_at::text) DESC
             LIMIT $3 OFFSET $4`,
            [actor.tenantId, actor.workspaceId, limit, offset],
          );
          const items: PresentationSummary[] = res.rows.map((r) => ({
            presentationId: r.presentation_id,
            title: r.title,
            language: (r.language === "km" || r.language === "bilingual" ? r.language : "en") as StudioPresentation["language"],
            revision: Number(r.revision),
            status: r.status as StudioPresentation["status"],
            slideCount: Number(r.slide_count),
            themeId: r.theme_id,
            updatedAt: r.updated_at,
          }));
          const total = res.rows.length > 0 ? Number(res.rows[0]!.total_count) : null;
          return { items, total };
        },
        actor.workspaceId,
      );
      const total =
        page.total !== null ? page.total : offset === 0 ? 0 : await this.countArtifactsByKindPg(actor, "presentation");
      return { items: page.items, total, limit, offset };
    }

    const out: PresentationSummary[] = [];
    for (const rec of this.presentations.values()) {
      if (rec.tenantId === actor.tenantId && rec.workspaceId === actor.workspaceId) {
        out.push({
          presentationId: rec.presentation.presentationId,
          title: rec.presentation.title,
          language: rec.presentation.language,
          revision: rec.presentation.revision,
          status: rec.presentation.status,
          slideCount: rec.presentation.slides.length,
          themeId: rec.presentation.theme.themeId,
          updatedAt: rec.presentation.updatedAt,
        });
      }
    }
    out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return paginateInMemoryItems(out, { limit, offset });
  }

  async listPresentations(actor: ActorContext): Promise<PresentationSummary[]> {
    const page = await this.listPresentationsPage(actor, { limit: 200, offset: 0 });
    return page.items;
  }

  async getPresentation(actor: ActorContext, presentationId: string): Promise<StudioPresentation> {
    this.assertPolicy(actor, "presentation", "read");
    await this.ensureSeededForScope(actor);

    if (this.db) {
      const row = await this.loadSingleArtifactPg<StudioPresentation>(actor, "presentation", presentationId);
      if (!row) {
        throw new StudioStoreError(404, "PRESENTATION_NOT_FOUND", `Presentation '${presentationId}' not found.`);
      }
      return structuredClone(row.payload);
    }

    const exact = this.presentations.get(itemKey(actor.tenantId, actor.workspaceId, presentationId));
    if (exact) return structuredClone(exact.presentation);
    for (const cand of this.presentations.values()) {
      if (cand.presentation.presentationId === presentationId) {
        assertTenantWorkspaceAccess(actor, cand.tenantId, cand.workspaceId);
      }
    }
    throw new StudioStoreError(404, "PRESENTATION_NOT_FOUND", `Presentation '${presentationId}' not found.`);
  }

  async createPresentation(
    actor: ActorContext,
    input: {
      title: string;
      language?: StudioPresentation["language"];
      scopeLabel?: string;
      themeId?: string;
      slides?: PresentationSlide[];
    },
  ): Promise<StudioPresentation> {
    this.assertPolicy(actor, "presentation", "create");
    await this.ensureSeededForScope(actor);
    const now = new Date().toISOString();
    const theme = resolveThemeById(input.themeId);
    const presentationId = `pres_${randomUUID().slice(0, 10)}`;
    const slides: PresentationSlide[] =
      input.slides && input.slides.length > 0
        ? structuredClone(input.slides)
        : [
            {
              slideId: `slide_${randomUUID().slice(0, 8)}`,
              order: 1,
              layoutId: "title",
              title: input.title.trim(),
              speakerNotes: "Executive presentation draft.",
              readingOrder: ["el_title_main", "el_title_sub"],
              sourceRefs: [],
              elements: [
                {
                  elementId: "el_title_main",
                  type: "text",
                  text: input.title.trim(),
                  fontSizePt: 26,
                  bold: true,
                  color: theme.primaryColor,
                  bounds: { xIn: 0.8, yIn: 1.8, wIn: 11.7, hIn: 1.4 },
                  zIndex: 1,
                  locked: false,
                  altText: "Presentation Title",
                },
                {
                  elementId: "el_title_sub",
                  type: "text",
                  text: input.scopeLabel ?? "Corporate Workspace · ស្ទូឌីយោបទបង្ហាញ",
                  fontSizePt: 15,
                  color: "#334155",
                  bounds: { xIn: 0.8, yIn: 3.4, wIn: 11.7, hIn: 1.0 },
                  zIndex: 2,
                  locked: false,
                  altText: "Presentation Subtitle",
                },
              ],
            },
          ];

    for (const s of slides) {
      for (const el of s.elements) {
        validateSlideGeometry(el.bounds, theme);
      }
    }
    validateSlideImageDataUris(slides);

    const deck: StudioPresentation = {
      presentationId,
      tenantId: actor.tenantId,
      workspaceId: actor.workspaceId,
      title: input.title.trim(),
      language: input.language ?? "bilingual",
      revision: 1,
      status: "draft",
      theme,
      slides,
      scopeLabel: input.scopeLabel ?? "Workspace Scope",
      createdBy: actor.userId,
      createdAt: now,
      updatedAt: now,
    };

    if (this.db) {
      await persistArtifactRow(this.db, {
        artifactId: deck.presentationId,
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        kind: "presentation",
        title: deck.title,
        currentRevision: 1,
        ownerId: actor.userId,
        classification: "internal",
        lifecycleStatus: "draft",
        updatedAt: now,
      });
      await persistRevisionRow(
        this.db,
        actor.tenantId,
        {
          artifactId: deck.presentationId,
          kind: "presentation",
          revision: 1,
          contentSha256: sha256Json(deck),
          createdBy: actor.userId,
          createdAt: now,
        },
        actor.workspaceId,
        deck,
      );
    } else {
      this.presentations.set(itemKey(actor.tenantId, actor.workspaceId, deck.presentationId), {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        presentation: structuredClone(deck),
        lifecycleStatus: "draft",
      });
    }

    await this.recordAuditEvent(actor, {
      source: "manual",
      action: "presentation.created",
      outcome: "success",
      targetType: "presentation",
      targetId: deck.presentationId,
      revisionAfter: 1,
      summary: `Created presentation '${deck.title}'.`,
    });
    return deck;
  }

  async updatePresentation(
    actor: ActorContext,
    presentationId: string,
    input: {
      expectedRevision: number;
      title?: string;
      language?: StudioPresentation["language"];
      scopeLabel?: string;
      themeId?: string;
      theme?: PresentationTheme;
      slides: PresentationSlide[];
    },
  ): Promise<StudioPresentation> {
    this.assertPolicy(actor, "presentation", "write");
    const current = await this.getPresentation(actor, presentationId);
    if (current.revision !== input.expectedRevision) {
      throw new StudioStoreError(
        409,
        "REVISION_CONFLICT",
        `Expected revision ${input.expectedRevision}, current revision is ${current.revision}.`,
      );
    }
    const nextTheme = input.theme
      ? structuredClone(input.theme)
      : resolveThemeById(input.themeId, current.theme);
    const normalizedSlides = structuredClone(input.slides).map((s, idx) => ({
      ...s,
      order: idx + 1,
    }));
    for (const s of normalizedSlides) {
      for (const el of s.elements) {
        validateSlideGeometry(el.bounds, nextTheme);
      }
    }
    validateSlideImageDataUris(normalizedSlides);

    const nextRevision = current.revision + 1;
    const now = new Date().toISOString();
    const updated: StudioPresentation = {
      ...current,
      title: input.title?.trim() || current.title,
      language: input.language ?? current.language,
      scopeLabel: input.scopeLabel ?? current.scopeLabel,
      theme: nextTheme,
      slides: normalizedSlides,
      revision: nextRevision,
      updatedAt: now,
    };
    validatePresentationLayoutAndA11y(updated);

    if (this.db) {
      await this.updateArtifactWithLockPg(
        actor,
        "presentation",
        presentationId,
        input.expectedRevision,
        updated.title,
        nextRevision,
        updated,
      );
    } else {
      const rec = this.presentations.get(itemKey(actor.tenantId, actor.workspaceId, presentationId))!;
      rec.presentation = structuredClone(updated);
    }

    await this.recordAuditEvent(actor, {
      source: "manual",
      action: "presentation.updated",
      outcome: "success",
      targetType: "presentation",
      targetId: presentationId,
      revisionBefore: input.expectedRevision,
      revisionAfter: nextRevision,
      summary: `Updated presentation '${updated.title}' to revision ${nextRevision}.`,
    });
    return updated;
  }

  async exportPresentationPptx(
    actor: ActorContext,
    presentationId: string,
    policy: ExportDisclosurePolicy = { includeSpeakerNotes: true, includeHiddenSlides: false },
  ): Promise<{ buffer: Buffer; filename: string; disclosure: ExportDisclosureReport }> {
    this.assertPolicy(actor, "export", "export");
    const deck = await this.getPresentation(actor, presentationId);
    const exported = await exportPresentationToPptxBuffer(deck, policy);
    await this.recordAuditEvent(actor, {
      source: "export",
      action: "presentation.exported_pptx",
      outcome: "success",
      targetType: "presentation",
      targetId: presentationId,
      summary: `Exported PPTX for '${deck.title}' (${exported.buffer.byteLength} bytes).`,
    });
    return exported;
  }

  async exportPresentationPdf(
    actor: ActorContext,
    presentationId: string,
  ): Promise<{ pdfBuffer: Buffer; filename: string; engine: string; htmlPreviewLength: number }> {
    this.assertPolicy(actor, "export", "export");
    const deck = await this.getPresentation(actor, presentationId);
    const html = buildPresentationHtml(deck);
    if (
      process.env.CHROMIUM_PDF_ENABLED === "false" ||
      process.env.PDF_RENDERER_ENABLED === "false" ||
      process.env.DISABLE_CHROMIUM_PDF === "true"
    ) {
      throw new PdfExportError(
        503,
        "PDF_RENDERER_DISABLED",
        "Chromium PDF rendering is disabled by configuration.",
      );
    }
    const rendered = this.parserWorker
      ? await this.parserWorker.renderPresentationPdf(deck)
      : await exportPresentationPdf(deck);
    const base = deck.title.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 60) || "presentation";
    await this.recordAuditEvent(actor, {
      source: "export",
      action: "presentation.exported_pdf",
      outcome: "success",
      targetType: "presentation",
      targetId: presentationId,
      summary: `Exported PDF for '${deck.title}' (${rendered.pageCount} page(s)).`,
    });
    return {
      pdfBuffer: rendered.pdfBuffer,
      filename: `${base}.pdf`,
      engine: rendered.engine,
      htmlPreviewLength: html.length,
    };
  }

  // =========================================================================
  // INTELLIGENCE BI STUDIO
  // =========================================================================

  private ensureEngineReportSynced(actor: ActorContext, report: StudioReport): string {
    this.ensureDatasetsSeeded(actor.tenantId, actor.workspaceId);
    const key = itemKey(actor.tenantId, actor.workspaceId, report.reportId);
    let engineId = this.engineReportIdByReportKey.get(key);
    if (!engineId) {
      const syntheticEditor: ActorContext = { ...actor, role: "editor" };
      const created = this.intelligence.createManagementReport(syntheticEditor, {
        title: report.title,
        datasetManifestId: report.datasetManifestId,
        datasetVersion: report.datasetVersion,
      });
      engineId = created.reportId;
      this.engineReportIdByReportKey.set(key, engineId);
    }
    return engineId;
  }

  async listBiReportsPage(
    actor: ActorContext,
    options?: CollectionPageOptions,
  ): Promise<PaginatedResult<BiReportSummary>> {
    this.assertPolicy(actor, "dashboard", "read");
    await this.ensureSeededForScope(actor);
    const { limit, offset } = normalizeCollectionPageOptions(options);

    if (this.db) {
      const page = await withTenantTransaction(
        this.db,
        actor.tenantId,
        async (tx) => {
          const res = await tx.query<{
            report_id: string;
            title: string;
            revision: number;
            status: string;
            dataset_manifest_id: string;
            dataset_version: number;
            visual_count: number;
            last_computed_at: string;
            total_count: number;
          }>(
            `SELECT
               COALESCE(r.payload_json->>'reportId', a.artifact_id) AS report_id,
               COALESCE(r.payload_json->>'title', a.title) AS title,
               COALESCE((r.payload_json->>'revision')::int, a.current_revision) AS revision,
               COALESCE(r.payload_json->>'status', a.lifecycle_status, 'draft') AS status,
               COALESCE(r.payload_json->>'datasetManifestId', '') AS dataset_manifest_id,
               COALESCE((r.payload_json->>'datasetVersion')::int, 1) AS dataset_version,
               COALESCE(
                 (SELECT SUM(jsonb_array_length(COALESCE(p->'visuals', '[]'::jsonb))) FROM jsonb_array_elements(COALESCE(r.payload_json->'pages', '[]'::jsonb)) AS p),
                 0
               )::int AS visual_count,
               COALESCE(r.payload_json->>'lastComputedAt', a.updated_at::text) AS last_computed_at,
               COUNT(*) OVER()::int AS total_count
             FROM xi_artifacts a
             JOIN xi_artifact_revisions r
               ON r.tenant_id = a.tenant_id AND r.artifact_id = a.artifact_id AND r.revision = a.current_revision
             WHERE a.tenant_id = $1::uuid AND a.workspace_id = $2::uuid AND a.kind = 'dashboard' AND r.payload_json IS NOT NULL
             ORDER BY COALESCE(r.payload_json->>'lastComputedAt', a.updated_at::text) DESC
             LIMIT $3 OFFSET $4`,
            [actor.tenantId, actor.workspaceId, limit, offset],
          );
          const items: BiReportSummary[] = res.rows.map((r) => ({
            reportId: r.report_id,
            title: r.title,
            revision: Number(r.revision),
            status: r.status as StudioReport["status"],
            datasetManifestId: r.dataset_manifest_id,
            datasetVersion: Number(r.dataset_version),
            visualCount: Number(r.visual_count),
            lastComputedAt: r.last_computed_at,
          }));
          const total = res.rows.length > 0 ? Number(res.rows[0]!.total_count) : null;
          return { items, total };
        },
        actor.workspaceId,
      );
      const total =
        page.total !== null ? page.total : offset === 0 ? 0 : await this.countArtifactsByKindPg(actor, "dashboard");
      return { items: page.items, total, limit, offset };
    }

    const out: BiReportSummary[] = [];
    for (const rec of this.biReports.values()) {
      if (rec.tenantId === actor.tenantId && rec.workspaceId === actor.workspaceId) {
        out.push({
          reportId: rec.report.reportId,
          title: rec.report.title,
          revision: rec.report.revision,
          status: rec.report.status,
          datasetManifestId: rec.report.datasetManifestId,
          datasetVersion: rec.report.datasetVersion,
          visualCount: rec.report.pages.reduce((acc, p) => acc + p.visuals.length, 0),
          lastComputedAt: rec.report.lastComputedAt,
        });
      }
    }
    out.sort((a, b) => b.lastComputedAt.localeCompare(a.lastComputedAt));
    return paginateInMemoryItems(out, { limit, offset });
  }

  async listBiReports(actor: ActorContext): Promise<BiReportSummary[]> {
    const page = await this.listBiReportsPage(actor, { limit: 200, offset: 0 });
    return page.items;
  }

  async getBiReport(actor: ActorContext, reportId: string): Promise<StudioReport> {
    this.assertPolicy(actor, "dashboard", "read");
    await this.ensureSeededForScope(actor);

    if (this.db) {
      const row = await this.loadSingleArtifactPg<StudioReport>(actor, "dashboard", reportId);
      if (!row) {
        throw new StudioStoreError(404, "REPORT_NOT_FOUND", `BI report '${reportId}' not found.`);
      }
      return structuredClone(row.payload);
    }

    const exact = this.biReports.get(itemKey(actor.tenantId, actor.workspaceId, reportId));
    if (exact) return structuredClone(exact.report);
    for (const cand of this.biReports.values()) {
      if (cand.report.reportId === reportId) {
        assertTenantWorkspaceAccess(actor, cand.tenantId, cand.workspaceId);
      }
    }
    throw new StudioStoreError(404, "REPORT_NOT_FOUND", `BI report '${reportId}' not found.`);
  }

  async createBiReport(
    actor: ActorContext,
    input: { title: string; datasetManifestId?: string; datasetVersion?: number },
  ): Promise<StudioReport> {
    this.assertPolicy(actor, "dashboard", "create");
    await this.ensureSeededForScope(actor);
    this.ensureDatasetsSeeded(actor.tenantId, actor.workspaceId);

    const syntheticEditor: ActorContext = { ...actor, role: "editor" };
    const created = this.intelligence.createManagementReport(syntheticEditor, {
      title: input.title.trim(),
      ...(input.datasetManifestId ? { datasetManifestId: input.datasetManifestId } : {}),
      ...(typeof input.datasetVersion === "number" ? { datasetVersion: input.datasetVersion } : {}),
    });
    const now = new Date().toISOString();

    if (this.db) {
      await persistArtifactRow(this.db, {
        artifactId: created.reportId,
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        kind: "dashboard",
        title: created.title,
        currentRevision: created.revision,
        ownerId: actor.userId,
        classification: "internal",
        lifecycleStatus: "draft",
        updatedAt: now,
      });
      await persistRevisionRow(
        this.db,
        actor.tenantId,
        {
          artifactId: created.reportId,
          kind: "dashboard",
          revision: created.revision,
          contentSha256: sha256Json(created),
          createdBy: actor.userId,
          createdAt: now,
        },
        actor.workspaceId,
        created,
      );
    } else {
      this.biReports.set(itemKey(actor.tenantId, actor.workspaceId, created.reportId), {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        report: structuredClone(created),
        engineReportId: created.reportId,
        createdBy: actor.userId,
        lifecycleStatus: "draft",
      });
    }
    this.engineReportIdByReportKey.set(
      itemKey(actor.tenantId, actor.workspaceId, created.reportId),
      created.reportId,
    );

    await this.recordAuditEvent(actor, {
      source: "manual",
      action: "bi.report_created",
      outcome: "success",
      targetType: "dashboard",
      targetId: created.reportId,
      revisionAfter: created.revision,
      summary: `Created BI report '${created.title}'.`,
    });
    return created;
  }

  private buildEffectiveDataScopePolicy(
    actor: ActorContext,
    override?: {
      policyId?: string;
      policyVersion?: number;
      principalRole?: ActorContext["role"];
      allowedDepartments?: string[] | "ALL";
      allowedColumns?: string[];
      canExportUnderlyingDetail?: boolean;
      canPublish?: boolean;
    },
  ): DataScopePolicy {
    const standardColsSet = new Set<string>(STANDARD_FINANCE_COLUMNS);
    const allowedColumns = override?.allowedColumns
      ? override.allowedColumns.filter((c) => standardColsSet.has(c))
      : [...STANDARD_FINANCE_COLUMNS];

    let allowedDepartments: string[] | "ALL" =
      Array.isArray(actor.departmentScopes) ? [...actor.departmentScopes] : "ALL";
    if (Array.isArray(override?.allowedDepartments)) {
      if (allowedDepartments === "ALL") {
        allowedDepartments = [...override.allowedDepartments];
      } else {
        const actorSet = new Set(allowedDepartments);
        allowedDepartments = override.allowedDepartments.filter((d) => actorSet.has(d));
      }
    }

    const roleRank: Record<ActorContext["role"], number> = {
      viewer: 1,
      reviewer: 2,
      billing_admin: 1,
      auditor: 2,
      editor: 3,
      workspace_manager: 4,
      administrator: 5,
      owner: 6,
    };
    if (override?.principalRole && (roleRank[override.principalRole] ?? 0) > (roleRank[actor.role] ?? 0)) {
      throw new IntelligenceEngineError(
        403,
        "POLICY_ROLE_MISMATCH",
        `Principal role '${actor.role}' cannot assume policy for '${override.principalRole}'.`,
      );
    }

    const roleCanDetail =
      actor.role === "owner" ||
      actor.role === "administrator" ||
      actor.role === "workspace_manager" ||
      actor.role === "editor";
    const roleCanPublish =
      actor.role === "owner" || actor.role === "administrator" || actor.role === "reviewer";

    return {
      policyId: `pol_bi_${actor.role}`,
      policyVersion: 1,
      tenantId: actor.tenantId,
      principalRole: actor.role,
      allowedDepartments,
      allowedColumns,
      canExportUnderlyingDetail: roleCanDetail && (override?.canExportUnderlyingDetail ?? true),
      canPublish: roleCanPublish && (override?.canPublish ?? true),
    };
  }

  private async evaluateReportRaw(
    actor: ActorContext,
    report: StudioReport,
    input: {
      departments?: string[];
      region?: string;
      currency?: "USD" | "KHR";
      periodStart?: string;
      periodEndExclusive?: string;
      language?: "en" | "km";
      interactionSeq?: number;
      chartKindOverride?: Record<string, ChartKind>;
      theme?: "light" | "dark";
      dataScopePolicy?: {
        policyId?: string;
        policyVersion?: number;
        principalRole?: ActorContext["role"];
        allowedDepartments?: string[] | "ALL";
        allowedColumns?: string[];
        canExportUnderlyingDetail?: boolean;
        canPublish?: boolean;
      };
    },
  ): Promise<{ evaluated: EvaluatedReportResponse; policy: DataScopePolicy }> {
    const engineId = this.ensureEngineReportSynced(actor, report);
    const policy = this.buildEffectiveDataScopePolicy(actor, input.dataScopePolicy);
    const requestedDepts =
      input.departments && input.departments.length > 0
        ? input.departments
        : input.region === "Provincial Branches"
          ? ["Retail"]
          : input.region === "Phnom Penh HQ"
            ? ["Sales", "Services"]
            : undefined;

    const evaluated = await this.intelligence.evaluateReport(actor, policy, engineId, {
      requestedDepartments: requestedDepts,
      periodStart: input.periodStart ?? "2026-11-01",
      periodEndExclusive: input.periodEndExclusive ?? "2026-12-01",
      language: input.language ?? "en",
      interactionSeq: input.interactionSeq ?? Date.now(),
      chartKindOverride: input.chartKindOverride,
      theme: input.theme,
    });
    return { evaluated, policy };
  }

  async queryBiReport(
    actor: ActorContext,
    reportId: string,
    input: {
      departments?: string[];
      region?: string;
      currency?: "USD" | "KHR";
      periodStart?: string;
      periodEndExclusive?: string;
      language?: "en" | "km";
      interactionSeq?: number;
      chartKindOverride?: Record<string, ChartKind>;
      theme?: "light" | "dark";
      dataScopePolicy?: {
        policyId?: string;
        policyVersion?: number;
        principalRole?: ActorContext["role"];
        allowedDepartments?: string[] | "ALL";
        allowedColumns?: string[];
        canExportUnderlyingDetail?: boolean;
        canPublish?: boolean;
      };
    } = {},
  ): Promise<BiQueryResponse> {
    this.assertPolicy(actor, "dashboard", "read");
    const report = await this.getBiReport(actor, reportId);
    const { evaluated } = await this.evaluateReportRaw(actor, report, input);

    const lang = input.language ?? "en";
    const currency = input.currency ?? "USD";
    const region = input.region ?? "All Regions";
    const tableColumns =
      lang === "km"
        ? ["ផ្នែក", "ចំណូលសុទ្ធ (USD)", "ថ្លៃដើម និងចំណាយ", "ប្រាក់ចំណេញប្រតិបត្តិការ"]
        : ["Department", "Net Sales (USD)", "Total Costs (COGS + OpEx)", "Operating Profit"];

    const visualsOut: Record<string, BiVisualOutput> = {};
    let primarySvg: string | null = null;

    for (const page of report.pages) {
      for (const spec of page.visuals) {
        const res: EvaluatedVisualResult | undefined = evaluated.visualResults[spec.visualId];
        const chartSpec = res?.chartSpec;
        const rows = chartSpec
          ? chartSpec.categories.map((cat, ci) => [
              cat,
              ...chartSpec.series.map((ser) => ser.values[ci]?.formatted ?? String(ser.values[ci]?.value ?? "N/A")),
            ])
          : spec.kind === "table"
            ? evaluated.departmentSummaryRows
            : [];
        const cols = chartSpec
          ? [lang === "km" ? "ប្រភេទ" : "Category", ...chartSpec.series.map((s) => (lang === "km" ? s.labelKm : s.labelEn))]
          : spec.kind === "table"
            ? tableColumns
            : ["Metric", "Value"];

        if (!primarySvg && res?.svg) {
          primarySvg = res.svg;
        }

        visualsOut[spec.visualId] = {
          visualId: spec.visualId,
          kind: chartSpec?.kind ?? spec.kind,
          titleEn: spec.titleEn,
          titleKm: spec.titleKm,
          state: res?.state ?? spec.state,
          chartSpec,
          svg: res?.svg,
          accessibleTableHtml: res?.accessibleTableHtml,
          columns: cols,
          rows,
          errorDetail: res?.errorDetail,
        };
      }
    }

    const kpiNetSales = evaluated.visualResults.vis_kpi_net_sales?.metricResults["FIN-NET-SALES"];
    const kpiGrowth = evaluated.visualResults.vis_kpi_net_sales?.metricResults["FIN-REVENUE-GROWTH"];
    const kpiProfit = evaluated.visualResults.vis_kpi_op_profit?.metricResults["FIN-OPERATING-PROFIT"];
    const kpiMargin = evaluated.visualResults.vis_kpi_op_profit?.metricResults["FIN-OPERATING-MARGIN"];
    const kpiCosts = evaluated.departmentSummaryRows[evaluated.departmentSummaryRows.length - 1]?.[2] ?? "N/A";

    return {
      report: {
        ...report,
        lastComputedAt: evaluated.report.lastComputedAt,
      },
      policyScope: evaluated.policyScope,
      effectiveDepartments: evaluated.effectiveDepartments,
      periodStart: evaluated.periodStart,
      periodEndExclusive: evaluated.periodEndExclusive,
      appliedFilters: {
        departments: evaluated.effectiveDepartments,
        region,
        currency,
        language: lang,
      },
      kpis: {
        netSales: kpiNetSales?.value.displayValue ?? "REDACTED",
        revenueGrowth: kpiGrowth?.value.displayValue ?? "N/A",
        operatingProfit: kpiProfit?.value.displayValue ?? "REDACTED",
        operatingMargin: kpiMargin?.value.displayValue ?? "N/A",
        totalCosts: kpiCosts,
      },
      primarySvg,
      visuals: visualsOut,
      table: {
        columns: tableColumns,
        rows: evaluated.departmentSummaryRows,
      },
      departmentSummaryRows: evaluated.departmentSummaryRows,
    };
  }

  async pushBiReportToDeck(
    actor: ActorContext,
    reportId: string,
    input: {
      presentationId?: string;
      slideId?: string;
      visualId?: string;
      title?: string;
      departments?: string[];
      region?: string;
      periodStart?: string;
      periodEndExclusive?: string;
      language?: "en" | "km";
    } = {},
  ): Promise<{ presentation: StudioPresentation; slideId: string; mode: "updated" | "appended" }> {
    this.assertPolicy(actor, "dashboard", "read");
    this.assertPolicy(actor, "presentation", "write");

    const report = await this.getBiReport(actor, reportId);
    const { evaluated } = await this.evaluateReportRaw(actor, report, input);

    const targetVisualId = input.visualId ?? "vis_chart_dept_revenue";
    const chartVisual =
      evaluated.visualResults[targetVisualId]?.chartSpec ??
      evaluated.visualResults.vis_chart_dept_revenue?.chartSpec;
    if (!chartVisual) {
      throw new StudioStoreError(
        403,
        "COLUMN_ACCESS_DENIED",
        "Requested BI visual is suppressed or unavailable under the active DataScopePolicy.",
      );
    }

    let targetPresentationId = input.presentationId;
    if (!targetPresentationId) {
      const decks = await this.listPresentations(actor);
      targetPresentationId = decks[0]?.presentationId;
    }
    if (!targetPresentationId) {
      throw new StudioStoreError(404, "PRESENTATION_NOT_FOUND", "No target presentation found.");
    }
    const deck = await this.getPresentation(actor, targetPresentationId);

    const slideTitle =
      input.title?.trim() ||
      `${chartVisual.titleEn} · ${evaluated.effectiveDepartments.join(", ")}`;
    const existingIdx = input.slideId
      ? deck.slides.findIndex((s) => s.slideId === input.slideId)
      : deck.slides.findIndex((s) => s.slideId === `bi_${report.reportId}_${targetVisualId}`);

    const targetSlideId =
      existingIdx >= 0
        ? deck.slides[existingIdx]!.slideId
        : `bi_${report.reportId}_${targetVisualId}`;

    const newSlide: PresentationSlide = {
      slideId: targetSlideId,
      order: existingIdx >= 0 ? deck.slides[existingIdx]!.order : deck.slides.length + 1,
      layoutId: "chart_story",
      title: slideTitle,
      speakerNotes: `Synced from BI report '${report.title}' (${evaluated.policyScope}) for scope: ${evaluated.effectiveDepartments.join(", ")}.`,
      readingOrder: ["el_bi_heading", "el_bi_chart"],
      sourceRefs: [...chartVisual.linkedMetricRefs],
      elements: [
        {
          elementId: "el_bi_heading",
          type: "text",
          text: slideTitle,
          fontSizePt: 22,
          bold: true,
          color: deck.theme.primaryColor,
          bounds: { xIn: 0.7, yIn: 0.5, wIn: 11.8, hIn: 0.7 },
          zIndex: 1,
          locked: false,
          altText: slideTitle,
        },
        {
          elementId: "el_bi_chart",
          type: "chart",
          chartSpec: structuredClone(chartVisual),
          bounds: { xIn: 0.8, yIn: 1.5, wIn: 11.7, hIn: 5.1 },
          zIndex: 2,
          locked: false,
          altText: chartVisual.altSummaryEn,
          sourceRef: chartVisual.linkedMetricRefs[0],
        },
      ],
    };

    const nextSlides = structuredClone(deck.slides);
    const mode: "updated" | "appended" = existingIdx >= 0 ? "updated" : "appended";
    if (existingIdx >= 0) {
      nextSlides[existingIdx] = newSlide;
    } else {
      nextSlides.push(newSlide);
    }

    const updatedPresentation = await this.updatePresentation(actor, deck.presentationId, {
      expectedRevision: deck.revision,
      slides: nextSlides,
    });

    await this.recordAuditEvent(actor, {
      source: "manual",
      action: "bi.pushed_to_deck",
      outcome: "success",
      targetType: "presentation",
      targetId: updatedPresentation.presentationId,
      revisionBefore: deck.revision,
      revisionAfter: updatedPresentation.revision,
      summary: `Pushed BI chart '${chartVisual.chartId}' from report '${report.reportId}' to presentation '${updatedPresentation.presentationId}'.`,
    });

    return {
      presentation: updatedPresentation,
      slideId: targetSlideId,
      mode,
    };
  }

  // =========================================================================
  // WORKFLOW REPORTING PACKAGES & OUTBOX
  // =========================================================================

  private async loadReportingPackagesPagePg(
    actor: ActorContext,
    limit: number,
    offset: number,
  ): Promise<PaginatedResult<ReportingPackageManifest>> {
    return withTenantTransaction(
      this.db!,
      actor.tenantId,
      async (tx) => {
        const res = await tx.query<{
          manifest_json: ReportingPackageManifest | string;
          total_count: number;
        }>(
          `SELECT manifest_json, COUNT(*) OVER()::int AS total_count
           FROM xi_reporting_packages
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
           ORDER BY package_id ASC, package_version DESC
           LIMIT $3 OFFSET $4`,
          [actor.tenantId, actor.workspaceId, limit, offset],
        );
        const items = res.rows.map((r) =>
          typeof r.manifest_json === "string"
            ? (JSON.parse(r.manifest_json) as ReportingPackageManifest)
            : r.manifest_json,
        );
        let total = res.rows.length > 0 ? Number(res.rows[0]!.total_count) : 0;
        if (res.rows.length === 0 && offset > 0) {
          const cntRes = await tx.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM xi_reporting_packages WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid`,
            [actor.tenantId, actor.workspaceId],
          );
          total = Number(cntRes.rows[0]?.cnt ?? 0);
        }
        return { items, total, limit, offset };
      },
      actor.workspaceId,
    );
  }

  async listReportingPackagesPage(
    actor: ActorContext,
    options?: CollectionPageOptions,
  ): Promise<PaginatedResult<ReportingPackageManifest>> {
    this.assertPolicy(actor, "reporting_package", "read");
    await this.ensureSeededForScope(actor);
    const { limit, offset } = normalizeCollectionPageOptions(options);

    if (this.db) {
      return this.loadReportingPackagesPagePg(actor, limit, offset);
    }

    const out: ReportingPackageManifest[] = [];
    for (const rec of this.reportingPackages.values()) {
      if (rec.tenantId === actor.tenantId && rec.workspaceId === actor.workspaceId) {
        out.push(structuredClone(rec.manifest));
      }
    }
    return paginateInMemoryItems(out, { limit, offset });
  }

  async listReportingPackages(actor: ActorContext): Promise<ReportingPackageManifest[]> {
    const page = await this.listReportingPackagesPage(actor, { limit: 200, offset: 0 });
    return page.items;
  }

  private async loadSingleReportingPackagePg(
    actor: ActorContext,
    packageId: string,
    packageVersion?: number,
  ): Promise<ReportingPackageManifest | null> {
    return withTenantTransaction(
      this.db!,
      actor.tenantId,
      async (tx) => {
        const res =
          typeof packageVersion === "number"
            ? await tx.query<{ manifest_json: ReportingPackageManifest | string }>(
                `SELECT manifest_json FROM xi_reporting_packages
                 WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND package_id = $3 AND package_version = $4`,
                [actor.tenantId, actor.workspaceId, packageId, packageVersion],
              )
            : await tx.query<{ manifest_json: ReportingPackageManifest | string }>(
                `SELECT manifest_json FROM xi_reporting_packages
                 WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND package_id = $3
                 ORDER BY package_version DESC LIMIT 1`,
                [actor.tenantId, actor.workspaceId, packageId],
              );
        const row = res.rows[0];
        if (!row) return null;
        return typeof row.manifest_json === "string"
          ? (JSON.parse(row.manifest_json) as ReportingPackageManifest)
          : row.manifest_json;
      },
      actor.workspaceId,
    );
  }

  async getReportingPackage(
    actor: ActorContext,
    packageId: string,
    packageVersion?: number,
  ): Promise<ReportingPackageManifest> {
    this.assertPolicy(actor, "reporting_package", "read");
    await this.ensureSeededForScope(actor);

    if (this.db) {
      const found = await this.loadSingleReportingPackagePg(actor, packageId, packageVersion);
      if (!found) {
        throw new StudioStoreError(404, "PACKAGE_NOT_FOUND", `Reporting package '${packageId}' not found.`);
      }
      return found;
    }

    let latest: StoredReportingPackageRecord | undefined;
    for (const rec of this.reportingPackages.values()) {
      if (rec.manifest.packageId === packageId) {
        if (rec.tenantId !== actor.tenantId || rec.workspaceId !== actor.workspaceId) {
          assertTenantWorkspaceAccess(actor, rec.tenantId, rec.workspaceId);
        }
        if (typeof packageVersion === "number" && rec.manifest.packageVersion === packageVersion) {
          return structuredClone(rec.manifest);
        }
        if (!latest || rec.manifest.packageVersion > latest.manifest.packageVersion) {
          latest = rec;
        }
      }
    }
    if (!latest || (typeof packageVersion === "number" && latest.manifest.packageVersion !== packageVersion)) {
      throw new StudioStoreError(404, "PACKAGE_NOT_FOUND", `Reporting package '${packageId}' not found.`);
    }
    return structuredClone(latest.manifest);
  }

  async createReportingPackage(
    actor: ActorContext,
    input: {
      title: string;
      reportingPeriod?: { start: string; endExclusive: string };
      classification?: ReportingPackageManifest["classification"];
      audiencePolicy?: string;
      artifactIds?: string[];
      artifactRevisions?: ArtifactRevisionReference[];
    },
  ): Promise<ReportingPackageManifest> {
    this.assertPolicy(actor, "reporting_package", "create");
    await this.ensureSeededForScope(actor);

    const now = new Date().toISOString();
    const packageId = `pkg_${randomUUID().slice(0, 10)}`;

    let refs: ArtifactRevisionReference[] = [];
    if (input.artifactRevisions && input.artifactRevisions.length > 0) {
      refs = structuredClone(input.artifactRevisions);
    } else if (input.artifactIds && input.artifactIds.length > 0) {
      for (const id of input.artifactIds) {
        if (this.db) {
          const found = await withTenantTransaction(
            this.db,
            actor.tenantId,
            async (tx) => {
              const r = await tx.query<{
                artifact_id: string;
                kind: ArtifactKind;
                current_revision: number;
                content_sha256: string;
              }>(
                `SELECT a.artifact_id, a.kind, a.current_revision, rev.content_sha256
                 FROM xi_artifacts a
                 JOIN xi_artifact_revisions rev
                   ON rev.tenant_id = a.tenant_id AND rev.artifact_id = a.artifact_id AND rev.revision = a.current_revision
                 WHERE a.tenant_id = $1::uuid AND a.workspace_id = $2::uuid AND a.artifact_id = $3`,
                [actor.tenantId, actor.workspaceId, id],
              );
              return r.rows[0] ?? null;
            },
            actor.workspaceId,
          );
          if (!found) {
            throw new StudioStoreError(404, "ARTIFACT_NOT_FOUND", `Artifact '${id}' not found in workspace.`);
          }
          refs.push({
            artifactId: found.artifact_id,
            kind: found.kind,
            revision: Number(found.current_revision),
            contentSha256: found.content_sha256,
            createdBy: actor.userId,
            createdAt: now,
          });
        } else {
          const sp = this.spreadsheets.get(itemKey(actor.tenantId, actor.workspaceId, id));
          const pr = this.presentations.get(itemKey(actor.tenantId, actor.workspaceId, id));
          const bi = this.biReports.get(itemKey(actor.tenantId, actor.workspaceId, id));
          if (sp) {
            refs.push({
              artifactId: sp.workbook.workbookId,
              kind: "spreadsheet",
              revision: sp.workbook.revision,
              contentSha256: sha256Json(sp.workbook),
              createdBy: actor.userId,
              createdAt: now,
            });
          } else if (pr) {
            refs.push({
              artifactId: pr.presentation.presentationId,
              kind: "presentation",
              revision: pr.presentation.revision,
              contentSha256: sha256Json(pr.presentation),
              createdBy: actor.userId,
              createdAt: now,
            });
          } else if (bi) {
            refs.push({
              artifactId: bi.report.reportId,
              kind: "dashboard",
              revision: bi.report.revision,
              contentSha256: sha256Json(bi.report),
              createdBy: actor.userId,
              createdAt: now,
            });
          } else {
            throw new StudioStoreError(404, "ARTIFACT_NOT_FOUND", `Artifact '${id}' not found in workspace.`);
          }
        }
      }
    } else {
      const sheets = await this.listSpreadsheets(actor);
      const decks = await this.listPresentations(actor);
      const reps = await this.listBiReports(actor);
      if (sheets[0]) {
        const wb = await this.getSpreadsheet(actor, sheets[0].workbookId);
        refs.push({
          artifactId: wb.workbookId,
          kind: "spreadsheet",
          revision: wb.revision,
          contentSha256: sha256Json(wb),
          createdBy: actor.userId,
          createdAt: now,
        });
      }
      if (decks[0]) {
        const deck = await this.getPresentation(actor, decks[0].presentationId);
        refs.push({
          artifactId: deck.presentationId,
          kind: "presentation",
          revision: deck.revision,
          contentSha256: sha256Json(deck),
          createdBy: actor.userId,
          createdAt: now,
        });
      }
      if (reps[0]) {
        const rep = await this.getBiReport(actor, reps[0].reportId);
        refs.push({
          artifactId: rep.reportId,
          kind: "dashboard",
          revision: rep.revision,
          contentSha256: sha256Json(rep),
          createdBy: actor.userId,
          createdAt: now,
        });
      }
    }

    const fileChecksums: Record<string, string> = {};
    for (const ref of refs) {
      fileChecksums[`${ref.artifactId}_r${ref.revision}.json`] = ref.contentSha256;
    }

    const baseManifest = {
      packageId,
      packageVersion: 1,
      tenantId: actor.tenantId,
      workspaceId: actor.workspaceId,
      title: input.title.trim(),
      reportingPeriod: input.reportingPeriod ?? { start: "2026-11-01", endExclusive: "2026-12-01" },
      sourceVersions: [
        {
          datasetId: `ds_s12_finance_${actor.tenantId}`,
          version: 1,
          datasetSha256: sha256Json(`ds_s12_finance_${actor.tenantId}`),
          granularity: "invoice_line",
          requiredColumns: [...STANDARD_FINANCE_COLUMNS],
          status: "certified" as const,
        },
      ],
      metricVersions: [
        { metricId: "FIN-NET-SALES", version: 1 },
        { metricId: "FIN-OPERATING-PROFIT", version: 1 },
      ],
      resultReferences: [],
      artifactRevisions: refs,
      fileChecksums,
      validationChecks: [
        {
          checkId: "CHK-ARTIFACTS-LINKED",
          passed: refs.length > 0,
          detail: refs.length > 0 ? `Linked ${refs.length} artifact revision(s).` : "No artifacts linked.",
        },
      ],
      allValidationsPassed: refs.length > 0,
      classification: input.classification ?? "internal",
      audiencePolicy: input.audiencePolicy?.trim() || "internal-board-review",
      themeVersion: 1,
      lifecycleStatus: "staged" as const,
    };

    const manifest: ReportingPackageManifest = {
      ...baseManifest,
      manifestDigestSha256: computePackageManifestDigest(baseManifest),
    };
    const safety = validateReportingManifestSafety(manifest);
    if (!safety.valid) {
      throw new StudioStoreError(400, "INVALID_MANIFEST", safety.errors.join(" "));
    }

    if (this.db) {
      await persistReportingPackageRow(this.db, manifest);
    } else {
      this.reportingPackages.set(
        pkgKey(actor.tenantId, actor.workspaceId, manifest.packageId, manifest.packageVersion),
        { tenantId: actor.tenantId, workspaceId: actor.workspaceId, manifest: structuredClone(manifest) },
      );
    }

    await this.recordAuditEvent(actor, {
      source: "manual",
      action: "reporting_package.created",
      outcome: "success",
      targetType: "reporting_package",
      targetId: manifest.packageId,
      revisionAfter: manifest.packageVersion,
      summary: `Staged reporting package '${manifest.title}' v${manifest.packageVersion}.`,
    });
    return manifest;
  }

  async approveReportingPackage(
    actor: ActorContext,
    packageId: string,
    packageVersion?: number,
  ): Promise<ReportingPackageManifest> {
    this.assertPolicy(actor, "reporting_package", "approve");
    const pkg = await this.getReportingPackage(actor, packageId, packageVersion);
    if (pkg.lifecycleStatus === "published") {
      throw new StudioStoreError(409, "ALREADY_PUBLISHED", `Reporting package '${packageId}' v${pkg.packageVersion} is already published.`);
    }
    if (!pkg.allValidationsPassed) {
      throw new StudioStoreError(422, "VALIDATION_BLOCKERS_PRESENT", "Cannot approve package with failing validation checks.");
    }

    const approval: PublicationApproval = {
      approvalId: `app_${randomUUID().slice(0, 8)}`,
      packageId: pkg.packageId,
      packageVersion: pkg.packageVersion,
      manifestDigestSha256: pkg.manifestDigestSha256,
      approverId: actor.userId,
      status: "approved",
      approvedAt: new Date().toISOString(),
    };

    const nextPkg: ReportingPackageManifest = {
      ...structuredClone(pkg),
      approval,
      lifecycleStatus: "approved",
    };

    if (this.db) {
      await persistReportingPackageRow(this.db, nextPkg);
      await persistApprovalRow(this.db, actor.tenantId, approval, nextPkg.workspaceId);
    } else {
      this.reportingPackages.set(
        pkgKey(actor.tenantId, actor.workspaceId, nextPkg.packageId, nextPkg.packageVersion),
        { tenantId: actor.tenantId, workspaceId: actor.workspaceId, manifest: structuredClone(nextPkg) },
      );
    }

    await this.recordAuditEvent(actor, {
      source: "manual",
      action: "reporting_package.approved",
      outcome: "success",
      targetType: "reporting_package",
      targetId: nextPkg.packageId,
      revisionAfter: nextPkg.packageVersion,
      summary: `Approved reporting package '${nextPkg.title}' v${nextPkg.packageVersion} (digest ${nextPkg.manifestDigestSha256.slice(0, 12)}...).`,
    });
    return nextPkg;
  }

  async publishReportingPackage(
    actor: ActorContext,
    packageId: string,
    input: {
      packageVersion?: number;
      idempotencyKey?: string;
      deliveryTarget?: string;
      externalTarget?: string;
      externalDeliveryTargets?: string[];
      destinationUrl?: string;
      webhookUrl?: string;
      emailRecipients?: string[];
    } = {},
  ): Promise<{ package: ReportingPackageManifest; outboxEvent: OutboxEventRecord }> {
    this.assertPolicy(actor, "reporting_package", "publish");

    const requestedExternal =
      (input.deliveryTarget && input.deliveryTarget !== "internal_outbox") ||
      Boolean(input.externalTarget?.trim()) ||
      Boolean(input.externalDeliveryTargets && input.externalDeliveryTargets.length > 0) ||
      Boolean(input.destinationUrl?.trim()) ||
      Boolean(input.webhookUrl?.trim()) ||
      Boolean(input.emailRecipients && input.emailRecipients.length > 0);

    if (requestedExternal) {
      await this.recordAuditEvent(actor, {
        source: "manual",
        action: "reporting_package.external_delivery_blocked",
        outcome: "denied",
        targetType: "reporting_package",
        targetId: packageId,
        summary: `Blocked external P1 delivery target for reporting package '${packageId}' (fail-closed HTTP 423).`,
      });
      throw new StudioStoreError(
        423,
        "EXTERNAL_DELIVERY_POLICY_DISABLED",
        "External P1 reporting package delivery targets (webhook/email/external connector) are disabled by policy (fail-closed HTTP 423). Only 'internal_outbox' publication is permitted.",
      );
    }

    const pkg = await this.getReportingPackage(actor, packageId, input.packageVersion);
    const idempotencyKey = input.idempotencyKey?.trim() || `pub_${pkg.packageId}_v${pkg.packageVersion}`;

    if (pkg.lifecycleStatus === "published") {
      if (this.db) {
        const existingOutbox = await withTenantTransaction(
          this.db,
          actor.tenantId,
          async (tx) => {
            const res = await tx.query<{
              event_id: string;
              event_type: string;
              aggregate_type: string;
              aggregate_id: string;
              payload_json: Record<string, unknown> | string;
              idempotency_key: string;
              status: "pending" | "dispatched";
              created_at: string;
            }>(
              `SELECT event_id::text, event_type, aggregate_type, aggregate_id, payload_json, idempotency_key, status, created_at::text
               FROM xi_outbox_events
               WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND idempotency_key = $3`,
              [actor.tenantId, actor.workspaceId, idempotencyKey],
            );
            return res.rows[0] ?? null;
          },
          actor.workspaceId,
        );
        if (existingOutbox) {
          return {
            package: pkg,
            outboxEvent: {
              eventId: existingOutbox.event_id,
              eventType: existingOutbox.event_type,
              aggregateType: existingOutbox.aggregate_type,
              aggregateId: existingOutbox.aggregate_id,
              payloadJson:
                typeof existingOutbox.payload_json === "string"
                  ? (JSON.parse(existingOutbox.payload_json) as Record<string, unknown>)
                  : existingOutbox.payload_json,
              idempotencyKey: existingOutbox.idempotency_key,
              status: existingOutbox.status,
              createdAt: existingOutbox.created_at,
            },
          };
        }
      } else {
        const rec = this.reportingPackages.get(pkgKey(actor.tenantId, actor.workspaceId, pkg.packageId, pkg.packageVersion));
        if (rec?.publishedIdempotencyKey === idempotencyKey) {
          const existingOutbox = (this.outboxByScope.get(scopeKey(actor.tenantId, actor.workspaceId)) ?? []).find(
            (e) => e.idempotencyKey === idempotencyKey,
          );
          if (existingOutbox) {
            return { package: pkg, outboxEvent: structuredClone(existingOutbox) };
          }
        }
      }
      throw new StudioStoreError(
        409,
        "ALREADY_PUBLISHED",
        `Reporting package '${pkg.packageId}' v${pkg.packageVersion} is already published.`,
      );
    }

    if (
      !pkg.approval ||
      pkg.approval.status !== "approved" ||
      pkg.approval.manifestDigestSha256 !== pkg.manifestDigestSha256
    ) {
      throw new StudioStoreError(
        409,
        "APPROVAL_REQUIRED",
        "Publication blocked: reporting package requires valid approval bound to current manifest digest.",
      );
    }
    if (!pkg.allValidationsPassed) {
      throw new StudioStoreError(422, "VALIDATION_BLOCKERS_PRESENT", "Publication blocked by validation checks.");
    }

    const publishedAt = new Date().toISOString();
    const publishedPkg: ReportingPackageManifest = {
      ...structuredClone(pkg),
      lifecycleStatus: "published",
      publishedAt,
    };

    if (this.db) {
      const { outboxEventId } = await commitPackagePublicationTx(this.db, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        manifest: publishedPkg,
        idempotencyKey,
      });
      return {
        package: publishedPkg,
        outboxEvent: {
          eventId: outboxEventId,
          eventType: "reporting_package.published",
          aggregateType: "reporting_package",
          aggregateId: publishedPkg.packageId,
          payloadJson: {
            packageId: publishedPkg.packageId,
            packageVersion: publishedPkg.packageVersion,
            manifestDigestSha256: publishedPkg.manifestDigestSha256,
          },
          idempotencyKey,
          status: "pending",
          createdAt: publishedAt,
        },
      };
    }

    const outboxEvent: OutboxEventRecord = {
      eventId: randomUUID(),
      eventType: "reporting_package.published",
      aggregateType: "reporting_package",
      aggregateId: publishedPkg.packageId,
      payloadJson: {
        packageId: publishedPkg.packageId,
        packageVersion: publishedPkg.packageVersion,
        manifestDigestSha256: publishedPkg.manifestDigestSha256,
      },
      idempotencyKey,
      status: "pending",
      createdAt: publishedAt,
    };

    for (const ref of publishedPkg.artifactRevisions) {
      const sp = this.spreadsheets.get(itemKey(actor.tenantId, actor.workspaceId, ref.artifactId));
      if (sp) {
        sp.publishedRevision = ref.revision;
        sp.lifecycleStatus = "published";
      }
      const pr = this.presentations.get(itemKey(actor.tenantId, actor.workspaceId, ref.artifactId));
      if (pr) {
        pr.publishedRevision = ref.revision;
        pr.lifecycleStatus = "published";
        pr.presentation.status = "published";
      }
      const bi = this.biReports.get(itemKey(actor.tenantId, actor.workspaceId, ref.artifactId));
      if (bi) {
        bi.publishedRevision = ref.revision;
        bi.lifecycleStatus = "published";
        bi.report.status = "published";
      }
    }

    this.reportingPackages.set(
      pkgKey(actor.tenantId, actor.workspaceId, publishedPkg.packageId, publishedPkg.packageVersion),
      {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        manifest: structuredClone(publishedPkg),
        publishedIdempotencyKey: idempotencyKey,
      },
    );
    const sKey = scopeKey(actor.tenantId, actor.workspaceId);
    const events = this.outboxByScope.get(sKey) ?? [];
    events.push(outboxEvent);
    this.outboxByScope.set(sKey, events);

    await this.recordAuditEvent(actor, {
      source: "system",
      action: "reporting_package.published",
      outcome: "success",
      targetType: "reporting_package",
      targetId: publishedPkg.packageId,
      revisionAfter: publishedPkg.packageVersion,
      summary: `Atomically published reporting package '${publishedPkg.title}' v${publishedPkg.packageVersion}.`,
    });
    return { package: publishedPkg, outboxEvent: structuredClone(outboxEvent) };
  }

  async listOutboxEventsPage(
    actor: ActorContext,
    options?: CollectionPageOptions,
  ): Promise<PaginatedResult<OutboxEventRecord>> {
    this.assertPolicy(actor, "reporting_package", "read");
    await this.ensureSeededForScope(actor);
    const { limit, offset } = normalizeCollectionPageOptions(options);

    if (this.db) {
      return withTenantTransaction(
        this.db,
        actor.tenantId,
        async (tx) => {
          const res = await tx.query<{
            event_id: string;
            event_type: string;
            aggregate_type: string;
            aggregate_id: string;
            payload_json: Record<string, unknown> | string;
            idempotency_key: string;
            status: "pending" | "dispatched";
            created_at: string;
            total_count: number;
          }>(
            `SELECT event_id::text, event_type, aggregate_type, aggregate_id, payload_json, idempotency_key, status, created_at::text, COUNT(*) OVER()::int AS total_count
             FROM xi_outbox_events
             WHERE tenant_id = $1::uuid AND (workspace_id IS NULL OR workspace_id = $2::uuid)
             ORDER BY created_at ASC
             LIMIT $3 OFFSET $4`,
            [actor.tenantId, actor.workspaceId, limit, offset],
          );
          const items: OutboxEventRecord[] = res.rows.map((r) => ({
            eventId: r.event_id,
            eventType: r.event_type,
            aggregateType: r.aggregate_type,
            aggregateId: r.aggregate_id,
            payloadJson:
              typeof r.payload_json === "string"
                ? (JSON.parse(r.payload_json) as Record<string, unknown>)
                : r.payload_json,
            idempotencyKey: r.idempotency_key,
            status: r.status,
            createdAt: r.created_at,
          }));
          let total = res.rows.length > 0 ? Number(res.rows[0]!.total_count) : 0;
          if (res.rows.length === 0 && offset > 0) {
            const cntRes = await tx.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt FROM xi_outbox_events WHERE tenant_id = $1::uuid AND (workspace_id IS NULL OR workspace_id = $2::uuid)`,
              [actor.tenantId, actor.workspaceId],
            );
            total = Number(cntRes.rows[0]?.cnt ?? 0);
          }
          return { items, total, limit, offset };
        },
        actor.workspaceId,
      );
    }

    const items = structuredClone(this.outboxByScope.get(scopeKey(actor.tenantId, actor.workspaceId)) ?? []);
    return paginateInMemoryItems(items, { limit, offset });
  }

  async listOutboxEvents(actor: ActorContext): Promise<OutboxEventRecord[]> {
    const page = await this.listOutboxEventsPage(actor, { limit: 200, offset: 0 });
    return page.items;
  }
}

export function createStudioArtifactStore(
  options: {
    db?: PgDatabaseAdapter;
    audit?: AuditStore;
    enforceTwoPersonApproval?: boolean;
    parserWorker?: IsolatedParserWorkerClient;
  } = {},
): StudioArtifactStore {
  return new StudioArtifactStore(options);
}
