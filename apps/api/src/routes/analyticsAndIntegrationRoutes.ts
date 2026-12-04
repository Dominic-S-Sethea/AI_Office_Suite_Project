import { createHash, randomUUID } from "node:crypto";
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import type {
  ActorContext,
  DocumentBlock,
  ExchangeRateSpecification,
  LinkedMetricReference,
  LinkedObjectBindingMode,
  LinkedResourceState,
  MetricDefinition,
  StudioDocument,
} from "@ai-office-suite/shared-contracts";
import {
  addMinorUnits,
  AnalyticsError,
  BusinessMetricRegistry,
  convertCurrencyMinorUnits,
  currencyScaleFor,
  DEFAULT_FINANCIAL_PRECISION_POLICY,
  divideExactScaled,
  formatCurrencyOrRatioDisplay,
  formatScaledBigInt,
  parseDecimalToMinorUnits,
  subMinorUnits,
  type AnalyticalFinanceRow,
} from "@ai-office-suite/analytics-engine";
import { AuthorizationError, assertPolicyAllowed, assertTenantWorkspaceAccess } from "@ai-office-suite/authorization";
import { DataPrepError, stageCsvSource } from "@ai-office-suite/data-processing";
import { DatabaseConflictError, GovernanceError } from "@ai-office-suite/database";
import { DocumentEngineError, getBlockPlainText } from "@ai-office-suite/document-engine";
import { AuthenticationError } from "@ai-office-suite/identity";
import { CrossModuleIntegrationEngine, IntegrationError } from "@ai-office-suite/integration-engine";
import type { DocumentGateway } from "../documentGateway.ts";
import { collectionPaginationQuerySchema, paginateCollection } from "./spreadsheetRoutes.ts";

const SAFE_ID_PARAM = /^[^\s/\\]{1,160}$/;

const CORE_FINANCE_METRIC_IDS = [
  "FIN-GROSS-SALES",
  "FIN-NET-SALES",
  "FIN-COGS",
  "FIN-OPEX",
  "FIN-TOTAL-COSTS",
  "FIN-GROSS-PROFIT",
  "FIN-GROSS-MARGIN",
  "FIN-OPERATING-PROFIT",
  "FIN-OPERATING-MARGIN",
  "FIN-DISTINCT-CUSTOMERS",
] as const;

const exchangeRateSchema = z.object({
  fromCurrency: z.string().trim().min(3).max(8),
  toCurrency: z.string().trim().min(3).max(8),
  rateDecimalString: z.string().trim().min(1).max(64),
  source: z.string().trim().min(1).max(120),
  effectiveDate: z.string().trim().min(1).max(40),
});

const certifyDatasetBodySchema = z
  .object({
    tenantId: z.string().trim().min(1).max(160).optional(),
    datasetId: z.string().trim().min(1).max(160).default("finance_sales_lines"),
    datasetVersion: z.number().int().min(1).max(1_000_000).optional(),
    version: z.number().int().min(1).max(1_000_000).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    reportingPeriod: z.string().trim().min(1).max(80).optional(),
    currency: z.string().trim().min(3).max(8).default("USD"),
    outputLanguage: z.enum(["en", "km"]).default("en"),
    metrics: z.array(z.string().trim().min(1).max(80)).min(1).max(20).optional(),
    exchangeRate: exchangeRateSchema.optional(),
    rows: z.array(z.record(z.string(), z.unknown())).min(1).max(50_000).optional(),
    csvText: z.string().min(1).max(5_000_000).optional(),
    delimiter: z.enum([",", ";", "\t", "auto"]).optional(),
  })
  .refine((d) => (Array.isArray(d.rows) && d.rows.length > 0) || typeof d.csvText === "string", {
    message: "Either a non-empty 'rows' array or 'csvText' must be provided.",
    path: ["rows"],
  });

const listMetricsQuerySchema = z.object({
  tenantId: z.string().trim().min(1).max(160).optional(),
  datasetId: z.string().trim().min(1).max(160).optional(),
  metricId: z.string().trim().min(1).max(80).optional(),
  datasetVersion: z.coerce.number().int().min(1).max(1_000_000).optional(),
  allVersions: z.enum(["true", "false"]).optional(),
  ...collectionPaginationQuerySchema.shape,
});

const createLinkBodySchema = z
  .object({
    tenantId: z.string().trim().min(1).max(160).optional(),
    mode: z.enum(["auto_sync", "refreshable_link", "pinned_snapshot"]).optional(),
    bindingMode: z.enum(["auto_sync", "refreshable_link", "pinned_snapshot"]).optional(),
    datasetId: z.string().trim().min(1).max(160).optional(),
    sourceDatasetId: z.string().trim().min(1).max(160).optional(),
    datasetVersion: z.number().int().min(1).max(1_000_000).optional(),
    sourceDatasetVersion: z.number().int().min(1).max(1_000_000).optional(),
    metricId: z.string().trim().min(1).max(80).optional(),
    sourceMetricId: z.string().trim().min(1).max(80).optional(),
    documentId: z.string().trim().min(1).max(160).optional(),
    targetDocumentId: z.string().trim().min(1).max(160).optional(),
    targetArtifactId: z.string().trim().min(1).max(160).optional(),
    blockId: z.string().trim().min(1).max(120).optional(),
    targetBlockId: z.string().trim().min(1).max(120).optional(),
    targetElementId: z.string().trim().min(1).max(120).optional(),
    insertBlockIfMissing: z.boolean().optional(),
  })
  .refine((d) => Boolean(d.metricId ?? d.sourceMetricId), {
    message: "metricId (or sourceMetricId) is required.",
    path: ["metricId"],
  })
  .refine((d) => Boolean(d.documentId ?? d.targetDocumentId ?? d.targetArtifactId), {
    message: "documentId (or targetDocumentId) is required.",
    path: ["documentId"],
  });

const listLinksQuerySchema = z.object({
  tenantId: z.string().trim().min(1).max(160).optional(),
  documentId: z.string().trim().min(1).max(160).optional(),
  ...collectionPaginationQuerySchema.shape,
});

const refreshApplyBodySchema = z.object({
  expectedRevision: z.number().int().min(1).max(2_147_483_647),
  unpin: z.boolean().optional(),
});

export type ApiLinkMode = "auto_sync" | "pinned_snapshot";

export interface CertifiedMetricRecord {
  metricId: string;
  metricVersion: number;
  displayNameEn: string;
  displayNameKm: string;
  category: MetricDefinition["category"];
  datasetId: string;
  datasetVersion: number;
  datasetSha256: string;
  tenantId: string;
  workspaceId: string;
  reportingPeriod: string;
  currency: string;
  unit: string;
  policyId: "FIN-POL-V1";
  approvalStatus: "certified";
  status: "available" | "unavailable";
  unavailableReason?: string;
  minorUnits: string;
  decimalString: string;
  displayValue: string;
  inputRowCount: number;
  excludedRowCount: number;
  certifiedAt: string;
  certifiedBy: string;
  linkedMetricReference: LinkedMetricReference;
}

export interface StoredMetricLink {
  bindingId: string;
  tenantId: string;
  workspaceId: string;
  mode: ApiLinkMode;
  engineBindingMode: LinkedObjectBindingMode;
  pinnedImmutable: boolean;
  sourceDatasetId: string;
  sourceDatasetVersion: number;
  sourceMetricId: string;
  sourceMetricVersion: number;
  targetDocumentId: string;
  targetBlockId: string;
  targetDocumentRevision: number;
  boundValue: {
    displayValue: string;
    minorUnits: string;
    decimalString: string;
    currency: string;
    unit: string;
    datasetVersion: number;
    metricVersion: number;
    freshnessTimestamp: string;
    policyId: "FIN-POL-V1";
    approvalStatus: "certified" | "published_snapshot";
  };
  linkedMetricReference: LinkedMetricReference;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface GovernedLinkView extends StoredMetricLink {
  documentId: string;
  blockId: string;
  state: LinkedResourceState;
  updateAvailable: boolean;
  latestAvailableDatasetVersion?: number;
  latestDisplayValue?: string;
}

export interface LinkRefreshPreview {
  bindingId: string;
  documentId: string;
  blockId: string;
  currentDocumentRevision: number;
  mode: ApiLinkMode;
  pinnedImmutable: boolean;
  canAutoApply: boolean;
  blockedReason?: string;
  hasChanges: boolean;
  before: {
    datasetVersion: number;
    metricVersion: number;
    displayValue: string;
    minorUnits: string;
    freshnessTimestamp: string;
    blockText?: string;
  };
  after: {
    datasetVersion: number;
    metricVersion: number;
    displayValue: string;
    minorUnits: string;
    freshnessTimestamp: string;
    policyId: "FIN-POL-V1";
    approvalStatus: "certified";
  };
  diff: {
    label: string;
    beforeValue: string;
    afterValue: string;
    changed: boolean;
  };
}

export interface CertifyDatasetInput {
  datasetId: string;
  datasetVersion?: number;
  title?: string;
  reportingPeriod?: string;
  currency?: string;
  outputLanguage?: "en" | "km";
  metrics?: string[];
  exchangeRate?: ExchangeRateSpecification;
  rows?: Array<Record<string, unknown>>;
  csvText?: string;
  delimiter?: "," | ";" | "\t" | "auto";
}

export interface CertifyDatasetResult {
  datasetId: string;
  datasetVersion: number;
  datasetSha256: string;
  reportingPeriod: string;
  currency: string;
  policyId: "FIN-POL-V1";
  approvalStatus: "certified";
  inputRowCount: number;
  excludedRowCount: number;
  metrics: CertifiedMetricRecord[];
}

export interface CreateMetricLinkInput {
  mode?: "auto_sync" | "refreshable_link" | "pinned_snapshot";
  datasetId?: string;
  datasetVersion?: number;
  metricId: string;
  documentId: string;
  blockId?: string;
  insertBlockIfMissing?: boolean;
}

export interface LinkRefreshApplyResult {
  binding: GovernedLinkView;
  document: StudioDocument;
  applied: {
    bindingId: string;
    beforeValue: string;
    afterValue: string;
    revisionBefore: number;
    revisionAfter: number;
    unpinned: boolean;
  };
}

export interface AnalyticsIntegrationStore {
  readonly metricRegistry: BusinessMetricRegistry;
  readonly integrationEngine: CrossModuleIntegrationEngine;
  listMetricDefinitions(): MetricDefinition[];
  certifyDataset(
    actor: ActorContext,
    input: CertifyDatasetInput,
    gateway?: DocumentGateway,
  ): Promise<CertifyDatasetResult>;
  listCertifiedMetrics(
    actor: ActorContext,
    options?: {
      datasetId?: string;
      metricId?: string;
      datasetVersion?: number;
      includeAllVersions?: boolean;
    },
  ): CertifiedMetricRecord[];
  createLink(
    actor: ActorContext,
    input: CreateMetricLinkInput,
    gateway: DocumentGateway,
  ): Promise<{
    binding: GovernedLinkView;
    linkedMetricReference: LinkedMetricReference;
    documentRevision: number;
  }>;
  listLinks(actor: ActorContext, options?: { documentId?: string }): GovernedLinkView[];
  getLink(actor: ActorContext, bindingId: string): GovernedLinkView;
  previewLinkRefresh(
    actor: ActorContext,
    bindingId: string,
    gateway: DocumentGateway,
  ): Promise<LinkRefreshPreview>;
  applyLinkRefresh(
    actor: ActorContext,
    bindingId: string,
    input: { expectedRevision: number; unpin?: boolean },
    gateway: DocumentGateway,
  ): Promise<LinkRefreshApplyResult>;
}

function setNoStoreHeaders(res: Response): void {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
}

function sendKnownAnalyticsError(err: unknown, res: Response, next: NextFunction): void {
  if (
    err instanceof AuthenticationError ||
    err instanceof AuthorizationError ||
    err instanceof DatabaseConflictError ||
    err instanceof GovernanceError ||
    err instanceof DocumentEngineError ||
    err instanceof AnalyticsError ||
    err instanceof IntegrationError ||
    err instanceof DataPrepError
  ) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  next(err);
}

function assertSameTenant(actor: ActorContext, requestedTenantId?: string): void {
  if (requestedTenantId && requestedTenantId !== actor.tenantId) {
    throw new AuthorizationError(403, "TENANT_ISOLATION_DENIED", "Cross-tenant analytics access is denied.");
  }
}

function pickField(row: Record<string, unknown>, keys: readonly string[]): { present: boolean; value: unknown } {
  for (const key of keys) {
    if (Object.hasOwn(row, key)) {
      return { present: true, value: row[key] };
    }
  }
  return { present: false, value: undefined };
}

function isPresentScalar(val: unknown): val is string | number {
  if (val === null || val === undefined) return false;
  if (typeof val === "number") return Number.isFinite(val);
  if (typeof val === "string") return val.trim().length > 0;
  return false;
}

function sha256Json(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

function normalizeRowsForCertification(
  rawRows: Array<Record<string, unknown>>,
  defaultCurrency: string,
  defaultPeriod?: string,
): {
  rows: AnalyticalFinanceRow[];
  hasExplicitReturns: boolean;
  hasExplicitCogs: boolean;
  hasExplicitOpex: boolean;
  derivedPeriod: string;
} {
  let hasExplicitReturns = false;
  let hasExplicitCogs = false;
  let hasExplicitOpex = false;

  const returnKeys = ["returnsDiscounts", "returns_discounts", "return_discount_amount", "discounts"];
  const cogsKeys = ["cogs", "cogs_amount", "cost_of_goods_sold"];
  const opexKeys = ["opex", "opex_amount", "operating_expenses"];
  const grossKeys = ["grossSales", "gross_sales", "gross_sales_amount", "sales", "revenue", "amount"];

  for (const r of rawRows) {
    if (pickField(r, returnKeys).present) hasExplicitReturns = true;
    if (pickField(r, cogsKeys).present) hasExplicitCogs = true;
    if (pickField(r, opexKeys).present) hasExplicitOpex = true;
  }

  const normalizedPeriodDefault = defaultPeriod ?? new Date().toISOString().slice(0, 7);
  const periods = new Set<string>();

  const rows: AnalyticalFinanceRow[] = rawRows.map((raw, idx) => {
    const rowIdField = pickField(raw, ["rowId", "row_id", "id"]);
    const rowId = isPresentScalar(rowIdField.value) ? String(rowIdField.value).trim() : `row_${idx + 1}`;

    const invoiceDateField = pickField(raw, ["invoiceDate", "invoice_date", "date"]);
    const rawDate = isPresentScalar(invoiceDateField.value)
      ? String(invoiceDateField.value).trim()
      : `${normalizedPeriodDefault}-01`;

    const monthField = pickField(raw, ["reportingMonth", "reporting_month", "period"]);
    const reportingMonth = isPresentScalar(monthField.value)
      ? String(monthField.value).trim()
      : rawDate.length >= 7
        ? rawDate.slice(0, 7)
        : normalizedPeriodDefault;
    periods.add(reportingMonth);

    const deptField = pickField(raw, ["department", "dept"]);
    const department = isPresentScalar(deptField.value) ? String(deptField.value).trim() : "General";

    const custField = pickField(raw, ["customerId", "customer_id"]);
    const customerId = isPresentScalar(custField.value) ? String(custField.value).trim() : "";

    const statusField = pickField(raw, ["status"]);
    const statusRaw = isPresentScalar(statusField.value) ? String(statusField.value).trim().toLowerCase() : "posted";
    if (statusRaw !== "posted" && statusRaw !== "voided") {
      throw new AnalyticsError(
        422,
        "INVALID_ROW_STATUS",
        `Row '${rowId}' has unsupported status '${statusRaw}' (expected 'posted' or 'voided').`,
      );
    }

    const currencyField = pickField(raw, ["currency"]);
    const currency = isPresentScalar(currencyField.value)
      ? String(currencyField.value).trim().toUpperCase()
      : defaultCurrency.trim().toUpperCase();

    const grossField = pickField(raw, grossKeys);
    const returnsField = pickField(raw, returnKeys);
    const cogsField = pickField(raw, cogsKeys);
    const opexField = pickField(raw, opexKeys);

    const normalizeScalarOrNull = (val: unknown, fallback: string | null): string | number | null => {
      if (val === null || val === undefined) return fallback;
      if (typeof val === "number") {
        if (!Number.isFinite(val)) {
          throw new AnalyticsError(422, "INVALID_NUMERIC_VALUE", `Row '${rowId}' contains a non-finite numeric value.`);
        }
        return val;
      }
      if (typeof val === "string") {
        return val.trim() === "" ? fallback : val.trim();
      }
      throw new AnalyticsError(422, "INVALID_NUMERIC_VALUE", `Row '${rowId}' contains an invalid numeric field type.`);
    };

    return {
      rowId,
      invoiceDate: rawDate,
      reportingMonth,
      department,
      customerId,
      status: statusRaw,
      currency,
      grossSales: normalizeScalarOrNull(grossField.value, null),
      returnsDiscounts: normalizeScalarOrNull(returnsField.value, hasExplicitReturns ? null : "0"),
      cogs: normalizeScalarOrNull(cogsField.value, hasExplicitCogs ? null : "0"),
      opex: normalizeScalarOrNull(opexField.value, hasExplicitOpex ? null : "0"),
    };
  });

  const derivedPeriod =
    defaultPeriod ?? (periods.size === 1 ? Array.from(periods)[0]! : Array.from(periods).sort().join(","));

  return { rows, hasExplicitReturns, hasExplicitCogs, hasExplicitOpex, derivedPeriod };
}

function buildUpdatedDocumentBlock(
  block: DocumentBlock,
  previousValue: string,
  latestMetric: CertifiedMetricRecord,
  mode: ApiLinkMode,
): DocumentBlock {
  if (block.type === "linked_metric_placeholder") {
    return {
      ...block,
      metric: {
        ...block.metric,
        datasetId: latestMetric.datasetId,
        datasetVersion: `v${latestMetric.datasetVersion}`,
        metricId: latestMetric.metricId,
        metricVersion: `v${latestMetric.metricVersion}`,
        reportingPeriod: latestMetric.reportingPeriod,
        unit: latestMetric.unit,
        currency: latestMetric.currency,
        approvalStatus: mode === "pinned_snapshot" ? "published_snapshot" : "certified",
        freshnessTimestamp: latestMetric.certifiedAt,
        mode: mode === "pinned_snapshot" ? "published_snapshot" : "live_draft",
        displayLabel: latestMetric.displayNameEn,
        cachedFormattedValue: latestMetric.displayValue,
        precisionPolicyId: "FIN-POL-V1",
        status: latestMetric.status,
        bindingMode: mode === "pinned_snapshot" ? "pinned_snapshot" : "refreshable_link",
        linkState: mode === "pinned_snapshot" ? "pinned" : "current",
      },
    };
  }

  if (block.type === "paragraph" || block.type === "heading") {
    const plain = getBlockPlainText(block);
    const firstMarks = block.runs[0]?.marks;

    if (previousValue && plain.includes(previousValue)) {
      const idxInSingleRun = block.runs.findIndex((r) => r.text.includes(previousValue));
      if (idxInSingleRun !== -1) {
        return {
          ...block,
          runs: block.runs.map((r, idx) =>
            idx === idxInSingleRun ? { ...r, text: r.text.replace(previousValue, latestMetric.displayValue) } : r,
          ),
        };
      }
      return {
        ...block,
        runs: [
          {
            text: plain.replace(previousValue, latestMetric.displayValue),
            ...(firstMarks ? { marks: { ...firstMarks } } : {}),
          },
        ],
      };
    }

    return {
      ...block,
      runs: [
        {
          text: `${latestMetric.displayNameEn}: ${latestMetric.displayValue}`,
          ...(firstMarks ? { marks: { ...firstMarks } } : {}),
        },
      ],
    };
  }

  throw new DocumentEngineError(
    400,
    "UNSUPPORTED_LINK_TARGET_BLOCK",
    `Block '${block.id}' of type '${block.type}' cannot be bound as a metric link target.`,
  );
}

/**
 * Creates a reusable tenant/workspace-isolated store for certified analytics datasets,
 * FIN-POL-V1 BigInt KPI metrics, and governed document metric link bindings.
 */
export function createAnalyticsIntegrationStore(): AnalyticsIntegrationStore {
  const metricRegistry = new BusinessMetricRegistry();
  const integrationEngine = new CrossModuleIntegrationEngine();

  // Key: `${tenantId}::${workspaceId}::${datasetId}` -> highest certified version number
  const latestVersionByDataset = new Map<string, number>();
  // Key: `${tenantId}::${workspaceId}::${datasetId}::v${version}::${metricId}` -> CertifiedMetricRecord
  const certifiedMetricsByVersion = new Map<string, CertifiedMetricRecord>();
  // Key: `${tenantId}::${workspaceId}::${datasetId}::${metricId}` -> latest CertifiedMetricRecord
  const latestCertifiedMetrics = new Map<string, CertifiedMetricRecord>();
  // Key: bindingId -> StoredMetricLink
  const linksById = new Map<string, StoredMetricLink>();
  const registeredArtifacts = new Set<string>();

  const dsPrefixKey = (tenantId: string, workspaceId: string, datasetId: string) =>
    `${tenantId}::${workspaceId}::${datasetId}`;
  const versionMetricKey = (
    tenantId: string,
    workspaceId: string,
    datasetId: string,
    version: number,
    metricId: string,
  ) => `${tenantId}::${workspaceId}::${datasetId}::v${version}::${metricId}`;
  const latestMetricKey = (tenantId: string, workspaceId: string, datasetId: string, metricId: string) =>
    `${tenantId}::${workspaceId}::${datasetId}::${metricId}`;

  const enrichLinkView = (link: StoredMetricLink): GovernedLinkView => {
    const latest = latestCertifiedMetrics.get(
      latestMetricKey(link.tenantId, link.workspaceId, link.sourceDatasetId, link.sourceMetricId),
    );
    const valueDiffers = Boolean(
      latest &&
        (latest.datasetVersion > link.sourceDatasetVersion ||
          latest.displayValue !== link.boundValue.displayValue ||
          latest.minorUnits !== link.boundValue.minorUnits),
    );
    const state: LinkedResourceState =
      link.mode === "pinned_snapshot" ? "pinned" : valueDiffers ? "update_available" : "current";

    return {
      ...structuredClone(link),
      documentId: link.targetDocumentId,
      blockId: link.targetBlockId,
      state,
      updateAvailable: valueDiffers,
      ...(latest ? { latestAvailableDatasetVersion: latest.datasetVersion, latestDisplayValue: latest.displayValue } : {}),
    };
  };

  const resolveLatestMetric = (
    actor: ActorContext,
    metricId: string,
    datasetId?: string,
    datasetVersion?: number,
  ): CertifiedMetricRecord => {
    if (datasetId && typeof datasetVersion === "number") {
      const exact = certifiedMetricsByVersion.get(
        versionMetricKey(actor.tenantId, actor.workspaceId, datasetId, datasetVersion, metricId),
      );
      if (exact) return exact;
    } else if (datasetId) {
      const latest = latestCertifiedMetrics.get(
        latestMetricKey(actor.tenantId, actor.workspaceId, datasetId, metricId),
      );
      if (latest) return latest;
    } else {
      const candidates = Array.from(latestCertifiedMetrics.values())
        .filter(
          (m) =>
            m.tenantId === actor.tenantId &&
            m.workspaceId === actor.workspaceId &&
            m.metricId === metricId,
        )
        .sort((a, b) => b.certifiedAt.localeCompare(a.certifiedAt));
      if (candidates[0]) return candidates[0];
    }

    // Distinguish cross-tenant/cross-workspace dataset isolation (403) vs not found (404)
    for (const candidate of latestCertifiedMetrics.values()) {
      if (
        candidate.metricId === metricId &&
        (!datasetId || candidate.datasetId === datasetId)
      ) {
        assertTenantWorkspaceAccess(actor, candidate.tenantId, candidate.workspaceId);
      }
    }

    throw new AnalyticsError(
      404,
      "CERTIFIED_METRIC_NOT_FOUND",
      `Certified metric '${metricId}'${datasetId ? ` for dataset '${datasetId}'` : ""} was not found in this workspace. Run /api/analytics/certify-dataset first.`,
    );
  };

  return {
    metricRegistry,
    integrationEngine,

    listMetricDefinitions() {
      return metricRegistry.listMetrics();
    },

    async certifyDataset(actor, input, gateway) {
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "dashboard",
        action: "write",
        source: "manual",
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });

      let rawRows = input.rows ?? [];
      if (rawRows.length === 0 && input.csvText) {
        const staged = stageCsvSource(input.csvText, `${input.datasetId}.csv`, {
          delimiter: input.delimiter ?? "auto",
          maxRows: 50_000,
        });
        if (staged.rejects.length > 0 && staged.rows.length === 0) {
          throw new AnalyticsError(422, "CERTIFICATION_BLOCKED", "No valid rows accepted from CSV source.");
        }
        rawRows = staged.rows;
      }

      if (rawRows.length === 0) {
        throw new AnalyticsError(400, "EMPTY_DATASET", "Dataset certification requires at least one row.");
      }

      const targetCurrency = (input.currency ?? "USD").trim().toUpperCase();
      const targetScale = currencyScaleFor(targetCurrency);
      const roundingMode = DEFAULT_FINANCIAL_PRECISION_POLICY.roundingMode;
      const outputLanguage = input.outputLanguage ?? "en";

      const { rows, derivedPeriod } = normalizeRowsForCertification(
        rawRows,
        targetCurrency,
        input.reportingPeriod,
      );

      const requestedMetricIds =
        input.metrics && input.metrics.length > 0 ? input.metrics : [...CORE_FINANCE_METRIC_IDS];

      // Validate all requested metrics exist in BusinessMetricRegistry
      const metricSpecs = requestedMetricIds.map((mId) => metricRegistry.getMetricVersion(mId));

      let grossSalesMinor = 0n;
      let returnsMinor = 0n;
      let netSalesMinor = 0n;
      let cogsMinor = 0n;
      let opexMinor = 0n;
      const customers = new Set<string>();
      let inputRowCount = 0;
      let excludedRowCount = 0;

      const parseRequiredAmount = (
        val: string | number | null,
        rowCurrency: string,
        rowId: string,
        fieldName: string,
      ): bigint => {
        if (val === null || val === undefined || (typeof val === "string" && val.trim() === "")) {
          throw new AnalyticsError(
            422,
            "CERTIFICATION_BLOCKED",
            `Row '${rowId}' is missing required field '${fieldName}' (FIN-POL-V1 missingDataPolicy=block_certification).`,
          );
        }
        const sourceScale = currencyScaleFor(rowCurrency);
        const minor = parseDecimalToMinorUnits(val, sourceScale, undefined, roundingMode);
        return convertCurrencyMinorUnits(
          minor,
          targetScale,
          rowCurrency,
          targetCurrency,
          input.exchangeRate,
          roundingMode,
          sourceScale,
        );
      };

      for (const r of rows) {
        if (r.status === "voided") {
          excludedRowCount += 1;
          continue;
        }
        inputRowCount += 1;
        const gs = parseRequiredAmount(r.grossSales, r.currency, r.rowId, "grossSales");
        const rd = parseRequiredAmount(r.returnsDiscounts, r.currency, r.rowId, "returnsDiscounts");
        const ns = subMinorUnits(gs, rd);
        const cg = parseRequiredAmount(r.cogs, r.currency, r.rowId, "cogs");
        const ox = parseRequiredAmount(r.opex, r.currency, r.rowId, "opex");

        grossSalesMinor = addMinorUnits(grossSalesMinor, gs);
        returnsMinor = addMinorUnits(returnsMinor, rd);
        netSalesMinor = addMinorUnits(netSalesMinor, ns);
        cogsMinor = addMinorUnits(cogsMinor, cg);
        opexMinor = addMinorUnits(opexMinor, ox);
        if (r.customerId.trim()) {
          customers.add(r.customerId.trim());
        }
      }

      if (inputRowCount === 0) {
        throw new AnalyticsError(
          422,
          "CERTIFICATION_BLOCKED",
          "Dataset contains zero posted rows eligible for FIN-POL-V1 certification.",
        );
      }

      const dsKey = dsPrefixKey(actor.tenantId, actor.workspaceId, input.datasetId);
      const prevVersion = latestVersionByDataset.get(dsKey) ?? 0;
      const datasetVersion = input.datasetVersion ?? prevVersion + 1;
      latestVersionByDataset.set(dsKey, Math.max(prevVersion, datasetVersion));

      const datasetSha256 = sha256Json(rows);
      const certifiedAt = new Date().toISOString();

      await integrationEngine.registerDatasetVersion(actor, {
        datasetId: input.datasetId,
        version: datasetVersion,
        rows,
        requiredColumns: ["grossSales", "returnsDiscounts", "cogs", "opex"],
        status: "certified",
      });

      const totalCostsMinor = addMinorUnits(cogsMinor, opexMinor);
      const grossProfitMinor = subMinorUnits(netSalesMinor, cogsMinor);
      const operatingProfitMinor = subMinorUnits(grossProfitMinor, opexMinor);

      const certifiedMetrics: CertifiedMetricRecord[] = metricSpecs.map(({ definition, versionSpec }) => {
        let status: "available" | "unavailable" = "available";
        let unavailableReason: string | undefined;
        let minorUnitsStr = "0";
        let decimalString = "0.00";
        let displayValue = "$0.00";
        let unit = versionSpec.unit;
        let currencyOut: string | undefined = targetCurrency;

        const setCurrencyValue = (valMinor: bigint): void => {
          minorUnitsStr = valMinor.toString();
          decimalString = formatScaledBigInt(valMinor, targetScale);
          displayValue = formatCurrencyOrRatioDisplay(valMinor, targetScale, { currency: targetCurrency });
          unit = "currency";
          currencyOut = targetCurrency;
        };

        const setRatioValue = (numerator: bigint, denominator: bigint): void => {
          unit = "percent";
          currencyOut = undefined;
          const res = divideExactScaled(numerator, denominator, 2, roundingMode, 100n);
          if (res.status === "unavailable") {
            status = "unavailable";
            unavailableReason = res.reason;
            minorUnitsStr = "0";
            decimalString = "0.00";
            displayValue = "Unavailable (zero denominator)";
            return;
          }
          minorUnitsStr = res.scaledValue.toString();
          decimalString = res.decimalString;
          displayValue = `${res.decimalString}%`;
        };

        switch (definition.metricId) {
          case "FIN-GROSS-SALES":
            setCurrencyValue(grossSalesMinor);
            break;
          case "FIN-NET-SALES":
            setCurrencyValue(netSalesMinor);
            break;
          case "FIN-COGS":
            setCurrencyValue(cogsMinor);
            break;
          case "FIN-OPEX":
            setCurrencyValue(opexMinor);
            break;
          case "FIN-TOTAL-COSTS":
            setCurrencyValue(totalCostsMinor);
            break;
          case "FIN-GROSS-PROFIT":
            setCurrencyValue(grossProfitMinor);
            break;
          case "FIN-OPERATING-PROFIT":
            setCurrencyValue(operatingProfitMinor);
            break;
          case "FIN-GROSS-MARGIN":
            setRatioValue(grossProfitMinor, netSalesMinor);
            break;
          case "FIN-OPERATING-MARGIN":
            setRatioValue(operatingProfitMinor, netSalesMinor);
            break;
          case "FIN-DISTINCT-CUSTOMERS":
            unit = "count";
            currencyOut = undefined;
            minorUnitsStr = String(customers.size);
            decimalString = String(customers.size);
            displayValue = String(customers.size);
            break;
          default:
            throw new AnalyticsError(
              400,
              "UNSUPPORTED_METRIC",
              `Metric '${definition.metricId}' cannot be certified directly from invoice-line dataset rows.`,
            );
        }

        const linkedMetricReference: LinkedMetricReference = {
          datasetId: input.datasetId,
          datasetVersion: `v${datasetVersion}`,
          metricId: definition.metricId,
          metricVersion: `v${versionSpec.version}`,
          reportingPeriod: derivedPeriod,
          filterContext: {},
          unit,
          ...(currencyOut ? { currency: currencyOut } : {}),
          approvalStatus: "certified",
          freshnessTimestamp: certifiedAt,
          mode: "live_draft",
          displayLabel: outputLanguage === "km" ? definition.displayNameKm : definition.displayNameEn,
          cachedFormattedValue: displayValue,
          calculationEngineVersion: "fin-pol-v1-bigint",
          precisionPolicyId: "FIN-POL-V1",
          status,
          ...(unavailableReason ? { unavailableReason } : {}),
        };

        const record: CertifiedMetricRecord = {
          metricId: definition.metricId,
          metricVersion: versionSpec.version,
          displayNameEn: definition.displayNameEn,
          displayNameKm: definition.displayNameKm,
          category: definition.category,
          datasetId: input.datasetId,
          datasetVersion,
          datasetSha256,
          tenantId: actor.tenantId,
          workspaceId: actor.workspaceId,
          reportingPeriod: derivedPeriod,
          currency: currencyOut ?? "NONE",
          unit,
          policyId: "FIN-POL-V1",
          approvalStatus: "certified",
          status,
          ...(unavailableReason ? { unavailableReason } : {}),
          minorUnits: minorUnitsStr,
          decimalString,
          displayValue,
          inputRowCount,
          excludedRowCount,
          certifiedAt,
          certifiedBy: actor.userId,
          linkedMetricReference,
        };

        certifiedMetricsByVersion.set(
          versionMetricKey(actor.tenantId, actor.workspaceId, input.datasetId, datasetVersion, definition.metricId),
          structuredClone(record),
        );
        latestCertifiedMetrics.set(
          latestMetricKey(actor.tenantId, actor.workspaceId, input.datasetId, definition.metricId),
          structuredClone(record),
        );
        return record;
      });

      if (gateway) {
        await gateway.recordAudit(actor, {
          tenantId: actor.tenantId,
          workspaceId: actor.workspaceId,
          actorId: actor.userId,
          actorRole: actor.role,
          source: "manual",
          action: "analytics.dataset_certified",
          outcome: "success",
          targetType: "dataset",
          summary: `Certified dataset '${input.datasetId}' v${datasetVersion} (${inputRowCount} posted, ${excludedRowCount} voided) under FIN-POL-V1.`,
          metadata: {
            datasetId: input.datasetId,
            datasetVersion,
            datasetSha256,
            metricCount: certifiedMetrics.length,
            policyId: "FIN-POL-V1",
          },
        });
      }

      return {
        datasetId: input.datasetId,
        datasetVersion,
        datasetSha256,
        reportingPeriod: derivedPeriod,
        currency: targetCurrency,
        policyId: "FIN-POL-V1",
        approvalStatus: "certified",
        inputRowCount,
        excludedRowCount,
        metrics: certifiedMetrics,
      };
    },

    listCertifiedMetrics(actor, options) {
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "dashboard",
        action: "read",
        source: "manual",
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });

      const sourceMap = options?.includeAllVersions || typeof options?.datasetVersion === "number"
        ? certifiedMetricsByVersion
        : latestCertifiedMetrics;

      const items = Array.from(sourceMap.values())
        .filter((m) => {
          if (m.tenantId !== actor.tenantId || m.workspaceId !== actor.workspaceId) return false;
          if (options?.datasetId && m.datasetId !== options.datasetId) return false;
          if (options?.metricId && m.metricId !== options.metricId) return false;
          if (typeof options?.datasetVersion === "number" && m.datasetVersion !== options.datasetVersion) return false;
          return true;
        })
        .sort((a, b) => a.datasetId.localeCompare(b.datasetId) || b.datasetVersion - a.datasetVersion || a.metricId.localeCompare(b.metricId));

      return structuredClone(items);
    },

    async createLink(actor, input, gateway) {
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "document",
        action: "write",
        source: "manual",
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });

      const apiMode: ApiLinkMode = input.mode === "pinned_snapshot" ? "pinned_snapshot" : "auto_sync";
      const engineBindingMode: LinkedObjectBindingMode =
        apiMode === "pinned_snapshot" ? "pinned_snapshot" : "refreshable_link";

      const certifiedMetric = resolveLatestMetric(
        actor,
        input.metricId,
        input.datasetId,
        input.datasetVersion,
      );

      let doc = await gateway.getDocument(actor, input.documentId);
      let targetBlockId = input.blockId;
      let initialDisplayValue = certifiedMetric.displayValue;

      if (targetBlockId) {
        const existingBlock = doc.blocks.find((b) => b.id === targetBlockId);
        if (!existingBlock) {
          if (input.insertBlockIfMissing) {
            const newBlock: DocumentBlock = {
              id: targetBlockId,
              type: "linked_metric_placeholder",
              metric: {
                ...certifiedMetric.linkedMetricReference,
                approvalStatus: apiMode === "pinned_snapshot" ? "published_snapshot" : "certified",
                mode: apiMode === "pinned_snapshot" ? "published_snapshot" : "live_draft",
                bindingMode: engineBindingMode,
                linkState: apiMode === "pinned_snapshot" ? "pinned" : "current",
              },
            };
            doc = await gateway.updateDocument(actor, doc.documentId, {
              expectedRevision: doc.revision,
              blocks: [...doc.blocks, newBlock],
              summary: `Inserted linked metric block '${targetBlockId}' (${certifiedMetric.metricId}).`,
            });
          } else {
            throw new DocumentEngineError(
              404,
              "BLOCK_NOT_FOUND",
              `Target block '${targetBlockId}' not found in document '${doc.documentId}'.`,
            );
          }
        } else {
          if (existingBlock.type === "linked_metric_placeholder") {
            initialDisplayValue = existingBlock.metric.cachedFormattedValue || certifiedMetric.displayValue;
          } else if (existingBlock.type === "paragraph" || existingBlock.type === "heading") {
            initialDisplayValue = certifiedMetric.displayValue;
          } else {
            throw new DocumentEngineError(
              400,
              "UNSUPPORTED_LINK_TARGET_BLOCK",
              `Block '${existingBlock.id}' of type '${existingBlock.type}' cannot be bound as a metric link target.`,
            );
          }
        }
      } else {
        targetBlockId = `blk_metric_${randomUUID().slice(0, 8)}`;
        const newBlock: DocumentBlock = {
          id: targetBlockId,
          type: "linked_metric_placeholder",
          metric: {
            ...certifiedMetric.linkedMetricReference,
            approvalStatus: apiMode === "pinned_snapshot" ? "published_snapshot" : "certified",
            mode: apiMode === "pinned_snapshot" ? "published_snapshot" : "live_draft",
            bindingMode: engineBindingMode,
            linkState: apiMode === "pinned_snapshot" ? "pinned" : "current",
          },
        };
        doc = await gateway.updateDocument(actor, doc.documentId, {
          expectedRevision: doc.revision,
          blocks: [...doc.blocks, newBlock],
          summary: `Inserted linked metric block '${targetBlockId}' (${certifiedMetric.metricId}).`,
        });
      }

      const artCacheKey = `${actor.tenantId}::${actor.workspaceId}::${doc.documentId}`;
      if (!registeredArtifacts.has(artCacheKey)) {
        await integrationEngine.registerArtifact(actor, {
          artifactId: doc.documentId,
          kind: "document",
          title: doc.title,
          classification: "internal",
          contentSnapshot: doc,
          revision: doc.revision,
        });
        registeredArtifacts.add(artCacheKey);
      }

      await integrationEngine.addDependencyEdge({
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        sourceKind: "metric",
        sourceId: certifiedMetric.metricId,
        sourceVersionOrRevision: certifiedMetric.metricVersion,
        targetKind: "document",
        targetId: doc.documentId,
        targetRevision: doc.revision,
        relationship: "references_metric",
        requiredClassification: "internal",
        allowedDepartments: "ALL",
        requiredColumns: ["grossSales", "returnsDiscounts", "cogs", "opex"],
      });

      const nowIso = new Date().toISOString();
      const bindingId = `lnk_${randomUUID().slice(0, 8)}`;
      const linkedMetricReference: LinkedMetricReference = {
        ...certifiedMetric.linkedMetricReference,
        cachedFormattedValue: initialDisplayValue,
        approvalStatus: apiMode === "pinned_snapshot" ? "published_snapshot" : "certified",
        mode: apiMode === "pinned_snapshot" ? "published_snapshot" : "live_draft",
        bindingMode: engineBindingMode,
        linkState: apiMode === "pinned_snapshot" ? "pinned" : "current",
      };

      const stored: StoredMetricLink = {
        bindingId,
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        mode: apiMode,
        engineBindingMode,
        pinnedImmutable: apiMode === "pinned_snapshot",
        sourceDatasetId: certifiedMetric.datasetId,
        sourceDatasetVersion: certifiedMetric.datasetVersion,
        sourceMetricId: certifiedMetric.metricId,
        sourceMetricVersion: certifiedMetric.metricVersion,
        targetDocumentId: doc.documentId,
        targetBlockId,
        targetDocumentRevision: doc.revision,
        boundValue: {
          displayValue: initialDisplayValue,
          minorUnits: certifiedMetric.minorUnits,
          decimalString: certifiedMetric.decimalString,
          currency: certifiedMetric.currency,
          unit: certifiedMetric.unit,
          datasetVersion: certifiedMetric.datasetVersion,
          metricVersion: certifiedMetric.metricVersion,
          freshnessTimestamp: certifiedMetric.certifiedAt,
          policyId: "FIN-POL-V1",
          approvalStatus: apiMode === "pinned_snapshot" ? "published_snapshot" : "certified",
        },
        linkedMetricReference,
        createdBy: actor.userId,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      linksById.set(bindingId, stored);

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        documentId: doc.documentId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "integration.link_created",
        outcome: "success",
        targetType: "metric_link",
        revisionBefore: doc.revision,
        revisionAfter: doc.revision,
        summary: `Created '${apiMode}' metric link '${bindingId}' (${certifiedMetric.metricId} -> ${doc.documentId}#${targetBlockId}).`,
        metadata: {
          bindingId,
          mode: apiMode,
          datasetId: certifiedMetric.datasetId,
          datasetVersion: certifiedMetric.datasetVersion,
          metricId: certifiedMetric.metricId,
          blockId: targetBlockId,
        },
      });

      const view = enrichLinkView(stored);
      return {
        binding: view,
        linkedMetricReference: view.linkedMetricReference,
        documentRevision: doc.revision,
      };
    },

    listLinks(actor, options) {
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "document",
        action: "read",
        source: "manual",
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });

      return Array.from(linksById.values())
        .filter((l) => {
          if (l.tenantId !== actor.tenantId || l.workspaceId !== actor.workspaceId) return false;
          if (options?.documentId && l.targetDocumentId !== options.documentId) return false;
          return true;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(enrichLinkView);
    },

    getLink(actor, bindingId) {
      const link = linksById.get(bindingId);
      if (!link) {
        throw new IntegrationError(404, "BINDING_NOT_FOUND", `Metric link binding '${bindingId}' was not found.`);
      }
      assertTenantWorkspaceAccess(actor, link.tenantId, link.workspaceId);
      return enrichLinkView(link);
    },

    async previewLinkRefresh(actor, bindingId, gateway) {
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "document",
        action: "write",
        source: "manual",
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });

      const link = linksById.get(bindingId);
      if (!link) {
        throw new IntegrationError(404, "BINDING_NOT_FOUND", `Metric link binding '${bindingId}' was not found.`);
      }
      assertTenantWorkspaceAccess(actor, link.tenantId, link.workspaceId);

      const doc = await gateway.getDocument(actor, link.targetDocumentId);
      const targetBlock = doc.blocks.find((b) => b.id === link.targetBlockId);
      const currentBlockText = targetBlock ? getBlockPlainText(targetBlock) : undefined;
      const beforeDisplayValue =
        targetBlock?.type === "linked_metric_placeholder"
          ? targetBlock.metric.cachedFormattedValue
          : link.boundValue.displayValue;

      const latest = resolveLatestMetric(actor, link.sourceMetricId, link.sourceDatasetId);
      const pinnedImmutable = link.mode === "pinned_snapshot";
      const hasChanges =
        beforeDisplayValue !== latest.displayValue ||
        link.sourceDatasetVersion !== latest.datasetVersion ||
        link.boundValue.minorUnits !== latest.minorUnits;

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        documentId: doc.documentId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "integration.link_refresh_previewed",
        outcome: "success",
        targetType: "metric_link",
        summary: `Previewed refresh for link '${bindingId}' (${beforeDisplayValue} -> ${latest.displayValue}, pinnedImmutable=${String(pinnedImmutable)}).`,
        metadata: {
          bindingId,
          pinnedImmutable,
          fromDatasetVersion: link.sourceDatasetVersion,
          toDatasetVersion: latest.datasetVersion,
        },
      });

      return {
        bindingId: link.bindingId,
        documentId: doc.documentId,
        blockId: link.targetBlockId,
        currentDocumentRevision: doc.revision,
        mode: link.mode,
        pinnedImmutable,
        canAutoApply: !pinnedImmutable,
        ...(pinnedImmutable
          ? {
              blockedReason:
                "Pinned snapshot binding is immutable and blocks automatic overwrite. Pass unpin: true on refresh-apply to convert to auto_sync.",
            }
          : {}),
        hasChanges,
        before: {
          datasetVersion: link.sourceDatasetVersion,
          metricVersion: link.sourceMetricVersion,
          displayValue: beforeDisplayValue,
          minorUnits: link.boundValue.minorUnits,
          freshnessTimestamp: link.boundValue.freshnessTimestamp,
          ...(currentBlockText !== undefined ? { blockText: currentBlockText } : {}),
        },
        after: {
          datasetVersion: latest.datasetVersion,
          metricVersion: latest.metricVersion,
          displayValue: latest.displayValue,
          minorUnits: latest.minorUnits,
          freshnessTimestamp: latest.certifiedAt,
          policyId: "FIN-POL-V1",
          approvalStatus: "certified",
        },
        diff: {
          label: latest.displayNameEn,
          beforeValue: beforeDisplayValue,
          afterValue: latest.displayValue,
          changed: beforeDisplayValue !== latest.displayValue,
        },
      };
    },

    async applyLinkRefresh(actor, bindingId, input, gateway) {
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "document",
        action: "write",
        source: "manual",
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });

      const link = linksById.get(bindingId);
      if (!link) {
        throw new IntegrationError(404, "BINDING_NOT_FOUND", `Metric link binding '${bindingId}' was not found.`);
      }
      assertTenantWorkspaceAccess(actor, link.tenantId, link.workspaceId);

      const wasPinned = link.mode === "pinned_snapshot";
      if (wasPinned && input.unpin !== true) {
        await gateway.recordAudit(actor, {
          tenantId: actor.tenantId,
          workspaceId: actor.workspaceId,
          documentId: link.targetDocumentId,
          actorId: actor.userId,
          actorRole: actor.role,
          source: "manual",
          action: "integration.link_refresh_blocked_pinned",
          outcome: "denied",
          targetType: "metric_link",
          summary: `Blocked automatic refresh on pinned_snapshot link '${bindingId}' without unpin=true.`,
          metadata: { bindingId, metricId: link.sourceMetricId },
        });
        throw new IntegrationError(
          409,
          "PINNED_SNAPSHOT_IMMUTABLE",
          `Binding '${bindingId}' is a pinned_snapshot and cannot be automatically overwritten unless unpin: true is explicitly passed.`,
        );
      }

      const doc = await gateway.getDocument(actor, link.targetDocumentId);
      if (doc.revision !== input.expectedRevision) {
        await gateway.recordAudit(actor, {
          tenantId: actor.tenantId,
          workspaceId: actor.workspaceId,
          documentId: doc.documentId,
          actorId: actor.userId,
          actorRole: actor.role,
          source: "manual",
          action: "integration.link_refresh_revision_conflict",
          outcome: "denied",
          targetType: "metric_link",
          revisionBefore: doc.revision,
          summary: `Rejected stale expectedRevision=${input.expectedRevision} (actual=${doc.revision}) on link '${bindingId}'.`,
          metadata: { bindingId, expectedRevision: input.expectedRevision, actualRevision: doc.revision },
        });
        throw new DatabaseConflictError(
          409,
          "REVISION_CONFLICT",
          `Expected document revision ${input.expectedRevision}, but current revision is ${doc.revision}.`,
        );
      }

      const blockIdx = doc.blocks.findIndex((b) => b.id === link.targetBlockId);
      if (blockIdx === -1) {
        throw new DocumentEngineError(
          404,
          "BLOCK_NOT_FOUND",
          `Bound block '${link.targetBlockId}' no longer exists in document '${doc.documentId}'.`,
        );
      }

      const targetBlock = doc.blocks[blockIdx]!;
      const beforeValue =
        targetBlock.type === "linked_metric_placeholder"
          ? targetBlock.metric.cachedFormattedValue
          : link.boundValue.displayValue;

      const latest = resolveLatestMetric(actor, link.sourceMetricId, link.sourceDatasetId);
      const nextMode: ApiLinkMode = "auto_sync";
      const updatedBlock = buildUpdatedDocumentBlock(targetBlock, beforeValue, latest, nextMode);
      const nextBlocks = doc.blocks.map((b, idx) => (idx === blockIdx ? updatedBlock : b));

      const updatedDoc = await gateway.updateDocument(actor, doc.documentId, {
        expectedRevision: input.expectedRevision,
        blocks: nextBlocks,
        summary: `Refreshed linked metric '${latest.metricId}' (${beforeValue} -> ${latest.displayValue})${wasPinned && input.unpin ? " [unpinned]" : ""}.`,
      });

      const nowIso = new Date().toISOString();
      const updatedRef: LinkedMetricReference = {
        ...latest.linkedMetricReference,
        approvalStatus: "certified",
        mode: "live_draft",
        bindingMode: "refreshable_link",
        linkState: "current",
      };

      link.mode = nextMode;
      link.engineBindingMode = "refreshable_link";
      link.pinnedImmutable = false;
      link.sourceDatasetVersion = latest.datasetVersion;
      link.sourceMetricVersion = latest.metricVersion;
      link.targetDocumentRevision = updatedDoc.revision;
      link.boundValue = {
        displayValue: latest.displayValue,
        minorUnits: latest.minorUnits,
        decimalString: latest.decimalString,
        currency: latest.currency,
        unit: latest.unit,
        datasetVersion: latest.datasetVersion,
        metricVersion: latest.metricVersion,
        freshnessTimestamp: latest.certifiedAt,
        policyId: "FIN-POL-V1",
        approvalStatus: "certified",
      };
      link.linkedMetricReference = updatedRef;
      link.updatedAt = nowIso;

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        documentId: updatedDoc.documentId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "integration.link_refresh_applied",
        outcome: "success",
        targetType: "metric_link",
        revisionBefore: doc.revision,
        revisionAfter: updatedDoc.revision,
        summary: `Applied refresh to link '${bindingId}' (${beforeValue} -> ${latest.displayValue}).`,
        metadata: {
          bindingId,
          metricId: latest.metricId,
          datasetId: latest.datasetId,
          datasetVersion: latest.datasetVersion,
          beforeValue,
          afterValue: latest.displayValue,
          unpinned: wasPinned && Boolean(input.unpin),
        },
      });

      return {
        binding: enrichLinkView(link),
        document: updatedDoc,
        applied: {
          bindingId: link.bindingId,
          beforeValue,
          afterValue: latest.displayValue,
          revisionBefore: doc.revision,
          revisionAfter: updatedDoc.revision,
          unpinned: wasPinned && Boolean(input.unpin),
        },
      };
    },
  };
}

export interface AnalyticsAndIntegrationRoutesDeps {
  gateway: DocumentGateway;
  getActor: (req: Request) => ActorContext;
  store?: AnalyticsIntegrationStore;
}

export function registerAnalyticsAndIntegrationRoutes(
  app: Express,
  deps: AnalyticsAndIntegrationRoutesDeps,
): void {
  const { gateway, getActor } = deps;
  const store = deps.store ?? createAnalyticsIntegrationStore();

  const validateSafeId = (raw: string, code: string, label: string, res: Response): string | null => {
    if (!SAFE_ID_PARAM.test(raw) || raw.includes("..")) {
      res.status(400).json({ error: `Invalid ${label} parameter`, code });
      return null;
    }
    return raw;
  };

  app.post("/api/analytics/certify-dataset", async (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      const actor = getActor(req);
      const parsed = certifyDatasetBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid dataset certification payload",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }
      assertSameTenant(actor, parsed.data.tenantId);

      const result = await store.certifyDataset(
        actor,
        {
          datasetId: parsed.data.datasetId,
          ...(typeof (parsed.data.datasetVersion ?? parsed.data.version) === "number"
            ? { datasetVersion: parsed.data.datasetVersion ?? parsed.data.version }
            : {}),
          ...(parsed.data.title ? { title: parsed.data.title } : {}),
          ...(parsed.data.reportingPeriod ? { reportingPeriod: parsed.data.reportingPeriod } : {}),
          currency: parsed.data.currency,
          outputLanguage: parsed.data.outputLanguage,
          ...(parsed.data.metrics ? { metrics: parsed.data.metrics } : {}),
          ...(parsed.data.exchangeRate ? { exchangeRate: parsed.data.exchangeRate } : {}),
          ...(parsed.data.rows ? { rows: parsed.data.rows } : {}),
          ...(parsed.data.csvText ? { csvText: parsed.data.csvText } : {}),
          ...(parsed.data.delimiter ? { delimiter: parsed.data.delimiter } : {}),
        },
        gateway,
      );

      res.json(result);
    } catch (err) {
      sendKnownAnalyticsError(err, res, next);
    }
  });

  app.get("/api/analytics/metrics", (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      const actor = getActor(req);
      const parsed = listMetricsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid metrics query",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }
      assertSameTenant(actor, parsed.data.tenantId);

      const metrics = store.listCertifiedMetrics(actor, {
        ...(parsed.data.datasetId ? { datasetId: parsed.data.datasetId } : {}),
        ...(parsed.data.metricId ? { metricId: parsed.data.metricId } : {}),
        ...(typeof parsed.data.datasetVersion === "number" ? { datasetVersion: parsed.data.datasetVersion } : {}),
        includeAllVersions: parsed.data.allVersions === "true",
      });

      const page = paginateCollection(metrics, {
        limit: parsed.data.limit,
        offset: parsed.data.offset,
      });

      res.json({
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        policyId: "FIN-POL-V1",
        approvalStatus: "certified",
        total: page.total,
        limit: page.limit,
        offset: page.offset,
        metrics: page.items,
        catalog: store.listMetricDefinitions(),
      });
    } catch (err) {
      sendKnownAnalyticsError(err, res, next);
    }
  });

  app.post("/api/integration/links", async (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      const actor = getActor(req);
      const parsed = createLinkBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid metric link payload",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }
      assertSameTenant(actor, parsed.data.tenantId);

      const metricId = (parsed.data.metricId ?? parsed.data.sourceMetricId)!;
      const documentId = (parsed.data.documentId ?? parsed.data.targetDocumentId ?? parsed.data.targetArtifactId)!;
      const datasetId = parsed.data.datasetId ?? parsed.data.sourceDatasetId;
      const datasetVersion = parsed.data.datasetVersion ?? parsed.data.sourceDatasetVersion;
      const blockId = parsed.data.blockId ?? parsed.data.targetBlockId ?? parsed.data.targetElementId;
      const mode = parsed.data.mode ?? parsed.data.bindingMode ?? "auto_sync";

      const created = await store.createLink(
        actor,
        {
          mode,
          ...(datasetId ? { datasetId } : {}),
          ...(typeof datasetVersion === "number" ? { datasetVersion } : {}),
          metricId,
          documentId,
          ...(blockId ? { blockId } : {}),
          ...(typeof parsed.data.insertBlockIfMissing === "boolean"
            ? { insertBlockIfMissing: parsed.data.insertBlockIfMissing }
            : {}),
        },
        gateway,
      );

      res.status(201).json(created);
    } catch (err) {
      sendKnownAnalyticsError(err, res, next);
    }
  });

  app.get("/api/integration/links", (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      const actor = getActor(req);
      const parsed = listLinksQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid links query",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }
      assertSameTenant(actor, parsed.data.tenantId);

      const links = store.listLinks(actor, {
        ...(parsed.data.documentId ? { documentId: parsed.data.documentId } : {}),
      });
      const page = paginateCollection(links, {
        limit: parsed.data.limit,
        offset: parsed.data.offset,
      });
      res.json({
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        total: page.total,
        limit: page.limit,
        offset: page.offset,
        links: page.items,
      });
    } catch (err) {
      sendKnownAnalyticsError(err, res, next);
    }
  });

  app.post("/api/integration/links/:bindingId/refresh-preview", async (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      const actor = getActor(req);
      const bindingId = validateSafeId(req.params.bindingId, "INVALID_BINDING_ID", "binding id", res);
      if (!bindingId) return;

      const preview = await store.previewLinkRefresh(actor, bindingId, gateway);
      res.json(preview);
    } catch (err) {
      sendKnownAnalyticsError(err, res, next);
    }
  });

  app.post("/api/integration/links/:bindingId/refresh-apply", async (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      const actor = getActor(req);
      const bindingId = validateSafeId(req.params.bindingId, "INVALID_BINDING_ID", "binding id", res);
      if (!bindingId) return;

      const parsed = refreshApplyBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid refresh-apply payload",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }

      const applied = await store.applyLinkRefresh(
        actor,
        bindingId,
        {
          expectedRevision: parsed.data.expectedRevision,
          ...(typeof parsed.data.unpin === "boolean" ? { unpin: parsed.data.unpin } : {}),
        },
        gateway,
      );
      res.json(applied);
    } catch (err) {
      sendKnownAnalyticsError(err, res, next);
    }
  });
}
