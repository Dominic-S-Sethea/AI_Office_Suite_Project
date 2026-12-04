import { createHash } from "node:crypto";
import type {
  ChartKind,
  ChartSpec,
  ExplorerAggregation,
  ExplorerAiQuestionResult,
  ExplorerAnomalyItem,
  ExplorerChartKind,
  ExplorerColumnProfile,
  ExplorerColumnSchema,
  ExplorerColumnType,
  ExplorerCorrelationEntry,
  ExplorerFilterRule,
  ExplorerNarrativeInsight,
  ExplorerPivotRequest,
  ExplorerPivotResult,
  ExplorerPivotRow,
  ExplorerTrendForecastResult,
} from "@ai-office-suite/shared-contracts";
import { escapeSafeCsvCell, scanForUnsafeAnalyticalInput } from "@ai-office-suite/validation";
import { computeDescriptiveStatistics } from "./precision.ts";

const RESERVED_EXPLORER_KEYS = new Set(["__proto__", "constructor", "prototype", "tostring", "valueof"]);

export class DataExplorerError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "DataExplorerError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface CuratedExplorerSampleDataset {
  datasetId: string;
  name: string;
  nameKm: string;
  rows: Array<Record<string, unknown>>;
}

export const CURATED_EXPLORER_SAMPLES: readonly CuratedExplorerSampleDataset[] = [
  {
    datasetId: "sample_cambodia_retail_2026",
    name: "Cambodia Regional Retail & Finance (2026)",
    nameKm: "ទិន្នន័យលក់ និងហិរញ្ញវត្ថុតាមតំបន់កម្ពុជា (២០២៦)",
    rows: [
      { Period: "2026-01", Region: "Phnom Penh", Department: "Sales", Revenue_USD: 94200, COGS_USD: 50800, OpEx_USD: 14100, Profit_USD: 29300, Units_Sold: 412 },
      { Period: "2026-01", Region: "Siem Reap", Department: "Services", Revenue_USD: 41800, COGS_USD: 21900, OpEx_USD: 8200, Profit_USD: 11700, Units_Sold: 186 },
      { Period: "2026-01", Region: "Sihanoukville", Department: "Retail", Revenue_USD: 28900, COGS_USD: 17100, OpEx_USD: 6100, Profit_USD: 5700, Units_Sold: 148 },
      { Period: "2026-02", Region: "Phnom Penh", Department: "Sales", Revenue_USD: 102500, COGS_USD: 54200, OpEx_USD: 14800, Profit_USD: 33500, Units_Sold: 451 },
      { Period: "2026-02", Region: "Siem Reap", Department: "Services", Revenue_USD: 46200, COGS_USD: 23400, OpEx_USD: 8500, Profit_USD: 14300, Units_Sold: 204 },
      { Period: "2026-02", Region: "Sihanoukville", Department: "Retail", Revenue_USD: 31400, COGS_USD: 18200, OpEx_USD: 6400, Profit_USD: 6800, Units_Sold: 162 },
      { Period: "2026-03", Region: "Phnom Penh", Department: "Services", Revenue_USD: 110800, COGS_USD: 57600, OpEx_USD: 15200, Profit_USD: 38000, Units_Sold: 488 },
      { Period: "2026-03", Region: "Siem Reap", Department: "Sales", Revenue_USD: 52100, COGS_USD: 26800, OpEx_USD: 8900, Profit_USD: 16400, Units_Sold: 229 },
      { Period: "2026-03", Region: "Sihanoukville", Department: "Retail", Revenue_USD: 35600, COGS_USD: 20100, OpEx_USD: 6800, Profit_USD: 8700, Units_Sold: 184 },
      { Period: "2026-04", Region: "Phnom Penh", Department: "Sales", Revenue_USD: 118400, COGS_USD: 61200, OpEx_USD: 15900, Profit_USD: 41300, Units_Sold: 520 },
      { Period: "2026-04", Region: "Siem Reap", Department: "Retail", Revenue_USD: 49300, COGS_USD: 25600, OpEx_USD: 8700, Profit_USD: 15000, Units_Sold: 215 },
      { Period: "2026-04", Region: "Sihanoukville", Department: "Services", Revenue_USD: 37800, COGS_USD: 21100, OpEx_USD: 7100, Profit_USD: 9600, Units_Sold: 192 },
      { Period: "2026-05", Region: "Phnom Penh", Department: "Sales", Revenue_USD: 189500, COGS_USD: 92400, OpEx_USD: 18400, Profit_USD: 78700, Units_Sold: 810 },
      { Period: "2026-05", Region: "Siem Reap", Department: "Services", Revenue_USD: 54900, COGS_USD: 27900, OpEx_USD: 9100, Profit_USD: 17900, Units_Sold: 242 },
      { Period: "2026-05", Region: "Sihanoukville", Department: "Retail", Revenue_USD: 39200, COGS_USD: 21800, OpEx_USD: 7400, Profit_USD: 10000, Units_Sold: 201 },
      { Period: "2026-06", Region: "Phnom Penh", Department: "Services", Revenue_USD: 132600, COGS_USD: 66900, OpEx_USD: 16800, Profit_USD: 48900, Units_Sold: 576 },
      { Period: "2026-06", Region: "Siem Reap", Department: "Sales", Revenue_USD: 58400, COGS_USD: 29400, OpEx_USD: 9400, Profit_USD: 19600, Units_Sold: 258 },
      { Period: "2026-06", Region: "Sihanoukville", Department: "Services", Revenue_USD: 42100, COGS_USD: 22900, OpEx_USD: 7600, Profit_USD: 11600, Units_Sold: 216 },
    ],
  },
  {
    datasetId: "sample_saas_operations_2026",
    name: "Enterprise SaaS & Support KPIs (2026)",
    nameKm: "សូចនាករអាជីវកម្ម SaaS និងសេវាគាំទ្រ (២០២៦)",
    rows: [
      { Quarter: "2026-Q1", Tier: "Starter", Region: "APAC", MRR_USD: 18400, CAC_USD: 320, Churn_Pct: 3.8, NPS_Score: 44, Active_Seats: 620 },
      { Quarter: "2026-Q1", Tier: "Growth", Region: "APAC", MRR_USD: 46800, CAC_USD: 790, Churn_Pct: 2.1, NPS_Score: 56, Active_Seats: 1180 },
      { Quarter: "2026-Q1", Tier: "Enterprise", Region: "APAC", MRR_USD: 84200, CAC_USD: 2450, Churn_Pct: 0.9, NPS_Score: 68, Active_Seats: 1840 },
      { Quarter: "2026-Q2", Tier: "Starter", Region: "APAC", MRR_USD: 21200, CAC_USD: 305, Churn_Pct: 3.4, NPS_Score: 47, Active_Seats: 710 },
      { Quarter: "2026-Q2", Tier: "Growth", Region: "APAC", MRR_USD: 52900, CAC_USD: 760, Churn_Pct: 1.9, NPS_Score: 59, Active_Seats: 1340 },
      { Quarter: "2026-Q2", Tier: "Enterprise", Region: "APAC", MRR_USD: 96500, CAC_USD: 2380, Churn_Pct: 0.8, NPS_Score: 71, Active_Seats: 2150 },
      { Quarter: "2026-Q3", Tier: "Starter", Region: "ASEAN", MRR_USD: 23900, CAC_USD: 295, Churn_Pct: 3.1, NPS_Score: 49, Active_Seats: 790 },
      { Quarter: "2026-Q3", Tier: "Growth", Region: "ASEAN", MRR_USD: 59600, CAC_USD: 740, Churn_Pct: 1.7, NPS_Score: 61, Active_Seats: 1490 },
      { Quarter: "2026-Q3", Tier: "Enterprise", Region: "ASEAN", MRR_USD: 112400, CAC_USD: 2290, Churn_Pct: 0.7, NPS_Score: 74, Active_Seats: 2460 },
      { Quarter: "2026-Q4", Tier: "Starter", Region: "ASEAN", MRR_USD: 27400, CAC_USD: 285, Churn_Pct: 2.9, NPS_Score: 52, Active_Seats: 895 },
      { Quarter: "2026-Q4", Tier: "Growth", Region: "ASEAN", MRR_USD: 68400, CAC_USD: 715, Churn_Pct: 1.5, NPS_Score: 64, Active_Seats: 1710 },
      { Quarter: "2026-Q4", Tier: "Enterprise", Region: "ASEAN", MRR_USD: 134800, CAC_USD: 2180, Churn_Pct: 0.6, NPS_Score: 77, Active_Seats: 2940 },
    ],
  },
];

const KHMER_DIGITS: Record<string, string> = {
  "០": "0",
  "១": "1",
  "២": "2",
  "៣": "3",
  "៤": "4",
  "៥": "5",
  "៦": "6",
  "៧": "7",
  "៨": "8",
  "៩": "9",
};

export function normalizeExplorerKhmerDigits(raw: string): string {
  return raw.replace(/[០-៩]/g, (ch) => KHMER_DIGITS[ch] ?? ch);
}

/**
 * Parses numbers cleanly with Khmer digit normalization while NEVER coercing
 * null, undefined, or empty strings to 0.
 */
export function parseExplorerNumericValue(raw: unknown): number | null {
  if (raw === null || raw === undefined || typeof raw === "boolean") return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const normalized = normalizeExplorerKhmerDigits(raw).trim();
  if (!normalized) return null;
  const cleaned = normalized
    .replace(/\b(?:USD|KHR|THB)\b/gi, "")
    .replace(/[$៛,%]/g, "")
    .replace(/\s+/g, "");
  if (!cleaned || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(cleaned)) {
    return null;
  }
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function isMissingValue(raw: unknown): boolean {
  return raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "");
}

function isBooleanLike(raw: unknown): boolean {
  if (typeof raw === "boolean") return true;
  if (typeof raw !== "string") return false;
  const norm = raw.trim().toLowerCase();
  return norm === "true" || norm === "false" || norm === "yes" || norm === "no";
}

const ISO_OR_PERIOD_DATE_RE = /^(?:\d{4}[-/](?:0?[1-9]|1[0-2])(?:[-/](?:0?[1-9]|[12]\d|3[01]))?|\d{4}-Q[1-4]|\d{1,2}\/\d{1,2}\/\d{2,4})$/i;

function isDateLike(raw: unknown): boolean {
  if (raw instanceof Date) return Number.isFinite(raw.getTime());
  if (typeof raw !== "string") return false;
  const norm = normalizeExplorerKhmerDigits(raw).trim();
  return ISO_OR_PERIOD_DATE_RE.test(norm);
}

export function extractColumnsFromRows(rows: readonly Record<string, unknown>[]): string[] {
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!key.startsWith("__") && !RESERVED_EXPLORER_KEYS.has(key.toLowerCase()) && !seen.has(key)) {
        seen.add(key);
      }
    }
  }
  return Array.from(seen);
}

function inferColumnType(values: readonly unknown[]): ExplorerColumnType {
  const nonNull = values.filter((v) => !isMissingValue(v));
  if (nonNull.length === 0) return "categorical";

  let numCount = 0;
  let boolCount = 0;
  let dateCount = 0;

  for (const val of nonNull) {
    if (isBooleanLike(val)) {
      boolCount += 1;
      continue;
    }
    if (isDateLike(val)) {
      dateCount += 1;
    }
    if (parseExplorerNumericValue(val) !== null) {
      numCount += 1;
    }
  }

  const ratio = (c: number) => c / nonNull.length;
  if (ratio(boolCount) === 1) return "boolean";
  if (ratio(dateCount) >= 0.8 && ratio(numCount) < 0.8) return "date";
  if (ratio(numCount) >= 0.8) return "numeric";
  if (numCount > 0 && ratio(numCount) >= 0.3) return "mixed";
  return "categorical";
}

function roundMetric(val: number | null, digits = 2): number | null {
  if (val === null || !Number.isFinite(val)) return null;
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

export function profileExplorerDataset(
  rows: readonly Record<string, unknown>[],
  explicitColumns?: readonly string[],
): { schema: ExplorerColumnSchema[]; profiles: ExplorerColumnProfile[] } {
  const colNames =
    explicitColumns && explicitColumns.length > 0
      ? [...explicitColumns]
      : extractColumnsFromRows(rows);

  const schema: ExplorerColumnSchema[] = [];
  const profiles: ExplorerColumnProfile[] = [];

  for (const name of colNames) {
    const rawValues = rows.map((r) => r[name]);
    const inferredType = inferColumnType(rawValues);
    schema.push({ name, type: inferredType });

    const nonNull = rawValues.filter((v) => !isMissingValue(v));
    const nullCount = rawValues.length - nonNull.length;
    const nullPct = rawValues.length > 0 ? Math.round((nullCount / rawValues.length) * 1000) / 10 : 0;

    const distinctSet = new Set<string>();
    const samples: string[] = [];
    for (const v of nonNull) {
      const s = String(v).trim();
      distinctSet.add(s);
      if (samples.length < 4 && !samples.includes(s)) {
        samples.push(s);
      }
    }

    if (inferredType === "numeric") {
      const parsedNums = rawValues.map((v) => parseExplorerNumericValue(v));
      const stats = computeDescriptiveStatistics(parsedNums, {
        missingPolicy: "exclude_nulls",
        percentileMethod: "linear_r7",
      });
      profiles.push({
        name,
        inferredType,
        nonNullCount: stats.count,
        nullCount,
        nullPct,
        distinctCount: distinctSet.size,
        sampleValues: samples,
        sum: roundMetric(stats.sum),
        mean: roundMetric(stats.mean),
        median: roundMetric(stats.median),
        min: roundMetric(stats.min),
        max: roundMetric(stats.max),
        sampleStdDev: roundMetric(stats.sampleStdDev),
        p25: roundMetric(stats.p25),
        p75: roundMetric(stats.p75),
        iqr: roundMetric(stats.iqr),
        outlierCount: stats.outliers.length,
      });
    } else {
      profiles.push({
        name,
        inferredType,
        nonNullCount: nonNull.length,
        nullCount,
        nullPct,
        distinctCount: distinctSet.size,
        sampleValues: samples,
        sum: null,
        mean: null,
        median: null,
        min: null,
        max: null,
        sampleStdDev: null,
        p25: null,
        p75: null,
        iqr: null,
        outlierCount: 0,
      });
    }
  }

  return { schema, profiles };
}

function matchesFilterRule(row: Record<string, unknown>, rule: ExplorerFilterRule): boolean {
  const raw = row[rule.column];
  const missing = isMissingValue(raw);

  if (rule.operator === "is_null") return missing;
  if (rule.operator === "not_null") return !missing;
  if (missing) return false;

  if (rule.operator === "in") {
    const allowed = new Set((rule.values ?? []).map((v) => String(v).trim().toLowerCase()));
    return allowed.has(String(raw).trim().toLowerCase());
  }

  const numCell = parseExplorerNumericValue(raw);
  const numRule = parseExplorerNumericValue(rule.value);

  switch (rule.operator) {
    case "eq":
      if (numCell !== null && numRule !== null) return numCell === numRule;
      return String(raw).trim().toLowerCase() === String(rule.value ?? "").trim().toLowerCase();
    case "neq":
      if (numCell !== null && numRule !== null) return numCell !== numRule;
      return String(raw).trim().toLowerCase() !== String(rule.value ?? "").trim().toLowerCase();
    case "contains":
      return String(raw).toLowerCase().includes(String(rule.value ?? "").trim().toLowerCase());
    case "gt":
      return numCell !== null && numRule !== null ? numCell > numRule : String(raw) > String(rule.value ?? "");
    case "gte":
      return numCell !== null && numRule !== null ? numCell >= numRule : String(raw) >= String(rule.value ?? "");
    case "lt":
      return numCell !== null && numRule !== null ? numCell < numRule : String(raw) < String(rule.value ?? "");
    case "lte":
      return numCell !== null && numRule !== null ? numCell <= numRule : String(raw) <= String(rule.value ?? "");
    default:
      return true;
  }
}

export function applyExplorerFilters(
  rows: readonly Record<string, unknown>[],
  filters: readonly ExplorerFilterRule[] = [],
): Record<string, unknown>[] {
  if (filters.length === 0) return [...rows];
  return rows.filter((row) => filters.every((rule) => matchesFilterRule(row, rule)));
}

function aggregateNumbers(values: readonly number[], rowCount: number, agg: ExplorerAggregation): number | null {
  if (agg === "count") return rowCount;
  if (values.length === 0) return null;
  if (agg === "sum") return Math.round(values.reduce((acc, v) => acc + v, 0) * 100) / 100;
  if (agg === "avg") return Math.round((values.reduce((acc, v) => acc + v, 0) / values.length) * 100) / 100;
  if (agg === "min") return Math.min(...values);
  if (agg === "max") return Math.max(...values);
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2) * 100) / 100;
}

const VALID_CHART_KINDS = new Set<ExplorerChartKind>(["bar", "stacked_bar", "line", "donut", "scatter"]);
const VALID_AGGS = new Set<ExplorerAggregation>(["sum", "avg", "count", "min", "max", "median"]);

export function runExplorerPivot(
  rows: readonly Record<string, unknown>[],
  profiles: readonly ExplorerColumnProfile[],
  req: ExplorerPivotRequest = {},
): ExplorerPivotResult {
  const validColSet = new Set(profiles.map((p) => p.name));
  const categoricalCols = profiles.filter((p) => p.inferredType !== "numeric");
  const numericCols = profiles.filter((p) => p.inferredType === "numeric");

  const groupBy =
    req.groupBy && validColSet.has(req.groupBy)
      ? req.groupBy
      : categoricalCols[0]?.name ?? profiles[0]?.name ?? "__all__";

  const aggregation: ExplorerAggregation =
    req.aggregation && VALID_AGGS.has(req.aggregation) ? req.aggregation : "sum";

  const valueColumn =
    req.valueColumn && validColSet.has(req.valueColumn)
      ? req.valueColumn
      : numericCols[0]?.name ?? profiles[0]?.name ?? "__row_count";

  const pivotColumn =
    req.pivotColumn && validColSet.has(req.pivotColumn) && req.pivotColumn !== groupBy
      ? req.pivotColumn
      : undefined;

  const chartKind: ExplorerChartKind =
    req.chartKind && VALID_CHART_KINDS.has(req.chartKind)
      ? req.chartKind
      : pivotColumn
        ? "stacked_bar"
        : profiles.find((p) => p.name === groupBy)?.inferredType === "date"
          ? "line"
          : "bar";

  const whatIfMultiplier =
    typeof req.whatIfMultiplier === "number" && Number.isFinite(req.whatIfMultiplier)
      ? Math.max(0.1, Math.min(5, Math.round(req.whatIfMultiplier * 1000) / 1000))
      : 1;

  const limit = Math.max(1, Math.min(500, Math.trunc(req.limit ?? 50)));
  const filtered = applyExplorerFilters(rows, req.filters ?? []);

  // Collect pivot column keys (capped at top 20 by occurrence to avoid wide-table blowups)
  let seriesKeys: string[] = [valueColumn];
  const pivotBucketsMap = new Map<string, number>();
  if (pivotColumn) {
    for (const r of filtered) {
      const pKey = isMissingValue(r[pivotColumn]) ? "(Blank)" : String(r[pivotColumn]).trim();
      pivotBucketsMap.set(pKey, (pivotBucketsMap.get(pKey) ?? 0) + 1);
    }
    const sortedKeys = Array.from(pivotBucketsMap.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map((e) => e[0]);
    seriesKeys =
      sortedKeys.length > 20 ? [...sortedKeys.slice(0, 19), "Other"] : sortedKeys;
  }

  const groupMap = new Map<
    string,
    {
      rowCount: number;
      values: number[];
      bySeries: Map<string, { rowCount: number; values: number[] }>;
    }
  >();

  for (const r of filtered) {
    const gKey =
      groupBy === "__all__"
        ? "All Rows"
        : isMissingValue(r[groupBy])
          ? "(Blank)"
          : String(r[groupBy]).trim();

    let bucket = groupMap.get(gKey);
    if (!bucket) {
      bucket = { rowCount: 0, values: [], bySeries: new Map() };
      groupMap.set(gKey, bucket);
    }
    bucket.rowCount += 1;
    const numVal = parseExplorerNumericValue(r[valueColumn]);
    if (numVal !== null) {
      bucket.values.push(numVal);
    }

    if (pivotColumn) {
      const rawP = isMissingValue(r[pivotColumn]) ? "(Blank)" : String(r[pivotColumn]).trim();
      const sKey = seriesKeys.includes(rawP) ? rawP : "Other";
      let sub = bucket.bySeries.get(sKey);
      if (!sub) {
        sub = { rowCount: 0, values: [] };
        bucket.bySeries.set(sKey, sub);
      }
      sub.rowCount += 1;
      if (numVal !== null) {
        sub.values.push(numVal);
      }
    }
  }

  const pivotRows: ExplorerPivotRow[] = [];
  for (const [groupKey, bucket] of groupMap.entries()) {
    const val = aggregateNumbers(bucket.values, bucket.rowCount, aggregation);
    const whatIfVal =
      val !== null && whatIfMultiplier !== 1
        ? Math.round(val * whatIfMultiplier * 100) / 100
        : null;

    const seriesValues: Record<string, number | null> = Object.create(null) as Record<string, number | null>;
    if (pivotColumn) {
      for (const sKey of seriesKeys) {
        if (RESERVED_EXPLORER_KEYS.has(sKey.toLowerCase())) continue;
        const sub = bucket.bySeries.get(sKey);
        seriesValues[sKey] = sub ? aggregateNumbers(sub.values, sub.rowCount, aggregation) : 0;
      }
    } else if (!RESERVED_EXPLORER_KEYS.has(valueColumn.toLowerCase())) {
      seriesValues[valueColumn] = val;
    }

    pivotRows.push({
      groupKey,
      rowCount: bucket.rowCount,
      value: val,
      whatIfValue: whatIfVal,
      seriesValues,
    });
  }

  const groupType = profiles.find((p) => p.name === groupBy)?.inferredType;
  const sortBy = req.sortBy ?? (groupType === "date" ? "label_asc" : "value_desc");

  pivotRows.sort((a, b) => {
    if (sortBy === "label_asc") return a.groupKey.localeCompare(b.groupKey);
    if (sortBy === "label_desc") return b.groupKey.localeCompare(a.groupKey);
    const av = a.value ?? Number.NEGATIVE_INFINITY;
    const bv = b.value ?? Number.NEGATIVE_INFINITY;
    if (sortBy === "value_asc") return av - bv || a.groupKey.localeCompare(b.groupKey);
    return bv - av || a.groupKey.localeCompare(b.groupKey);
  });

  const limitedRows = pivotRows.slice(0, limit);
  const allValidNums = filtered
    .map((r) => parseExplorerNumericValue(r[valueColumn]))
    .filter((v): v is number => v !== null);
  const grandTotal = aggregateNumbers(allValidNums, filtered.length, aggregation) ?? 0;
  const whatIfGrandTotal =
    whatIfMultiplier !== 1 ? Math.round(grandTotal * whatIfMultiplier * 100) / 100 : null;

  return {
    groupBy,
    ...(pivotColumn ? { pivotColumn } : {}),
    valueColumn,
    aggregation,
    chartKind,
    totalInputRows: rows.length,
    filteredRowCount: filtered.length,
    seriesKeys: seriesKeys.length > 0 ? seriesKeys : [valueColumn],
    rows: limitedRows,
    grandTotal,
    whatIfGrandTotal,
    whatIfMultiplier,
  };
}

function formatMetricNumber(val: number | null, unitHint: string): string {
  if (val === null || !Number.isFinite(val)) return "N/A";
  const rounded = Math.round(val * 100) / 100;
  if (unitHint === "USD") {
    return `$${rounded.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  }
  if (unitHint === "KHR") {
    return `${Math.round(rounded).toLocaleString("en-US")} ៛`;
  }
  if (unitHint === "%") return `${rounded}%`;
  return rounded.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export function inferColumnUnit(colName: string): string {
  const lower = colName.toLowerCase();
  if (lower.includes("khr") || lower.includes("riel")) return "KHR";
  if (lower.includes("usd") || lower.includes("revenue") || lower.includes("profit") || lower.includes("cost") || lower.includes("mrr") || lower.includes("cac")) {
    return "USD";
  }
  if (lower.includes("pct") || lower.includes("percent") || lower.includes("churn") || lower.includes("rate")) return "%";
  return "count";
}

export function buildExplorerChartSpec(
  datasetId: string,
  datasetName: string,
  pivot: ExplorerPivotResult,
  whatIfLabel?: string,
  language: "en" | "km" = "en",
): ChartSpec {
  const unit = pivot.aggregation === "count" ? "count" : inferColumnUnit(pivot.valueColumn);
  const categories = pivot.rows.map((r) => r.groupKey);
  const titleEn = `${pivot.aggregation.toUpperCase()} of ${pivot.valueColumn} by ${pivot.groupBy}${pivot.pivotColumn ? ` × ${pivot.pivotColumn}` : ""}`;
  const titleKm = `វិភាគ ${pivot.valueColumn} តាម ${pivot.groupBy}`;

  const chartKindMap: Record<ExplorerChartKind, ChartKind> = {
    bar: "bar",
    stacked_bar: "stacked_bar",
    line: "line",
    donut: "donut",
    scatter: "scatter",
  };
  const mappedKind = chartKindMap[pivot.chartKind];

  const series = pivot.pivotColumn
    ? pivot.seriesKeys.map((sKey, idx) => ({
        seriesId: `dx_s_${idx}`,
        labelEn: sKey,
        labelKm: sKey,
        classification: "actual" as const,
        unit: unit === "USD" || unit === "KHR" ? "currency" : unit === "%" ? "percent" : "count",
        ...(unit === "USD" || unit === "KHR" ? { currency: unit } : {}),
        values: pivot.rows.map((r) => {
          const val = r.seriesValues[sKey] ?? 0;
          return {
            category: r.groupKey,
            value: val,
            formatted: formatMetricNumber(val, unit),
            state: "available" as const,
          };
        }),
      }))
    : [
        {
          seriesId: "dx_primary",
          labelEn: pivot.valueColumn,
          labelKm: pivot.valueColumn,
          classification: "actual" as const,
          unit: unit === "USD" || unit === "KHR" ? "currency" : unit === "%" ? "percent" : "count",
          ...(unit === "USD" || unit === "KHR" ? { currency: unit } : {}),
          values: pivot.rows.map((r) => ({
            category: r.groupKey,
            value: r.value,
            formatted: formatMetricNumber(r.value, unit),
            state: r.value === null ? ("missing" as const) : ("available" as const),
          })),
        },
        ...(pivot.whatIfMultiplier !== 1
          ? [
              {
                seriesId: "dx_whatif",
                labelEn: whatIfLabel ?? `What-If (×${pivot.whatIfMultiplier})`,
                labelKm: whatIfLabel ?? `សេណារីយ៉ូ (×${pivot.whatIfMultiplier})`,
                classification: "scenario" as const,
                unit: unit === "USD" || unit === "KHR" ? "currency" : unit === "%" ? "percent" : "count",
                ...(unit === "USD" || unit === "KHR" ? { currency: unit } : {}),
                values: pivot.rows.map((r) => ({
                  category: r.groupKey,
                  value: r.whatIfValue,
                  formatted: formatMetricNumber(r.whatIfValue, unit),
                  state: r.whatIfValue === null ? ("missing" as const) : ("available" as const),
                })),
              },
            ]
          : []),
      ];

  const hashSuffix = createHash("sha256")
    .update(`${datasetId}:${pivot.groupBy}:${pivot.valueColumn}:${pivot.aggregation}`)
    .digest("hex")
    .slice(0, 8);

  return {
    chartId: `dx_chart_${hashSuffix}`,
    kind: mappedKind,
    titleEn: `${titleEn} (${datasetName})`.slice(0, 180),
    titleKm: `${titleKm} (${datasetName})`.slice(0, 180),
    altSummaryEn: `Explorer ${pivot.chartKind} chart summarizing ${pivot.filteredRowCount} rows for ${pivot.valueColumn}.`,
    altSummaryKm: `ក្រាហ្វិកវិភាគទិន្នន័យសង្ខេប ${pivot.filteredRowCount} ជួរ។`,
    unit: unit === "USD" || unit === "KHR" ? "currency" : unit === "%" ? "percent" : "count",
    ...(unit === "USD" || unit === "KHR" ? { currency: unit } : {}),
    yAxisStartsAtZero: true,
    categories,
    series,
    binding: {
      datasetId,
      datasetVersion: 1,
      metricRefs: [],
      reportingPeriod: "current",
      filterContext: { language },
      policyScope: "workspace_explorer",
      provenanceId: `dx_prov_${hashSuffix}`,
      freshnessTimestamp: new Date().toISOString(),
      sourceAsOfTimestamp: new Date().toISOString(),
    },
    themeVersion: 1,
    linkedMetricRefs: [],
  };
}

export function computeCorrelationMatrix(
  rows: readonly Record<string, unknown>[],
  profiles: readonly ExplorerColumnProfile[],
): ExplorerCorrelationEntry[] {
  const numCols = profiles
    .filter((p) => p.inferredType === "numeric" && p.nonNullCount >= 3)
    .slice(0, 12)
    .map((p) => p.name);

  const entries: ExplorerCorrelationEntry[] = [];
  for (let i = 0; i < numCols.length; i += 1) {
    for (let j = i + 1; j < numCols.length; j += 1) {
      const colA = numCols[i]!;
      const colB = numCols[j]!;
      const pairs: Array<[number, number]> = [];
      for (const r of rows) {
        const a = parseExplorerNumericValue(r[colA]);
        const b = parseExplorerNumericValue(r[colB]);
        if (a !== null && b !== null) pairs.push([a, b]);
      }
      if (pairs.length < 3) continue;

      const meanA = pairs.reduce((s, p) => s + p[0], 0) / pairs.length;
      const meanB = pairs.reduce((s, p) => s + p[1], 0) / pairs.length;
      let cov = 0;
      let varA = 0;
      let varB = 0;
      for (const [a, b] of pairs) {
        const da = a - meanA;
        const db = b - meanB;
        cov += da * db;
        varA += da * da;
        varB += db * db;
      }
      const denom = Math.sqrt(varA * varB);
      const r = denom > 0 ? Math.max(-1, Math.min(1, cov / denom)) : 0;
      const roundedR = Math.round(r * 1000) / 1000;
      const absR = Math.abs(roundedR);
      const strength =
        absR >= 0.7 ? "strong" : absR >= 0.4 ? "moderate" : absR >= 0.15 ? "weak" : "none";
      const direction = roundedR > 0.05 ? "positive" : roundedR < -0.05 ? "negative" : "neutral";
      entries.push({ colA, colB, pairCount: pairs.length, pearsonR: roundedR, strength, direction });
    }
  }

  return entries.sort((a, b) => Math.abs(b.pearsonR) - Math.abs(a.pearsonR));
}

export function detectExplorerAnomalies(
  rows: readonly Record<string, unknown>[],
  profiles: readonly ExplorerColumnProfile[],
  labelCol?: string,
): ExplorerAnomalyItem[] {
  const numProfiles = profiles.filter(
    (p) => p.inferredType === "numeric" && p.nonNullCount >= 4 && p.p25 !== null && p.p75 !== null && p.iqr !== null,
  );
  const anomalies: ExplorerAnomalyItem[] = [];

  for (const prof of numProfiles) {
    const iqr = prof.iqr!;
    const lowerFence = Math.round((prof.p25! - 1.5 * iqr) * 100) / 100;
    const upperFence = Math.round((prof.p75! + 1.5 * iqr) * 100) / 100;
    const std = prof.sampleStdDev && prof.sampleStdDev > 0 ? prof.sampleStdDev : null;
    const mean = prof.mean;

    rows.forEach((row, idx) => {
      const val = parseExplorerNumericValue(row[prof.name]);
      if (val === null) return;
      const z = std && mean !== null ? Math.round(((val - mean) / std) * 100) / 100 : null;
      const outsideIqr = val < lowerFence || val > upperFence;
      const extremeZ = z !== null && Math.abs(z) >= 2.2;
      if (!outsideIqr && !extremeZ) return;

      const bound: "high" | "low" =
        val > upperFence || (mean !== null && val >= mean) ? "high" : "low";
      const ctxVal = labelCol && !isMissingValue(row[labelCol]) ? String(row[labelCol]).trim() : `Row ${idx + 1}`;
      anomalies.push({
        rowIndex: idx + 1,
        column: prof.name,
        value: Math.round(val * 100) / 100,
        zScore: z,
        bound,
        lowerFence,
        upperFence,
        contextLabel: ctxVal,
      });
    });
  }

  return anomalies
    .sort((a, b) => Math.abs(b.zScore ?? 0) - Math.abs(a.zScore ?? 0))
    .slice(0, 25);
}

export function computeLinearTrendForecast(
  rows: readonly Record<string, unknown>[],
  profiles: readonly ExplorerColumnProfile[],
  xColInput?: string,
  yColInput?: string,
  periods = 3,
): ExplorerTrendForecastResult | null {
  const numericCols = profiles.filter((p) => p.inferredType === "numeric" && p.nonNullCount >= 3);
  if (numericCols.length === 0) return null;

  const yCol =
    yColInput && numericCols.some((c) => c.name === yColInput)
      ? yColInput
      : numericCols[0]!.name;
  const dateCol =
    xColInput && profiles.some((p) => p.name === xColInput)
      ? xColInput
      : profiles.find((p) => p.inferredType === "date")?.name ?? profiles[0]?.name ?? "Index";

  // Group by date/label preserving chronological/lexicographical order when x is repeated
  const grouped = new Map<string, number[]>();
  rows.forEach((r, idx) => {
    const label =
      dateCol === "Index" || isMissingValue(r[dateCol])
        ? `P${idx + 1}`
        : String(r[dateCol]).trim();
    const y = parseExplorerNumericValue(r[yCol]);
    if (y === null) return;
    const arr = grouped.get(label) ?? [];
    arr.push(y);
    grouped.set(label, arr);
  });

  const seriesPts = Array.from(grouped.entries()).map(([label, vals], i) => ({
    x: i,
    label,
    actual: Math.round(vals.reduce((s, v) => s + v, 0) * 100) / 100,
  }));
  if (seriesPts.length < 3) return null;

  const n = seriesPts.length;
  const meanX = seriesPts.reduce((s, p) => s + p.x, 0) / n;
  const meanY = seriesPts.reduce((s, p) => s + p.actual, 0) / n;
  let num = 0;
  let den = 0;
  for (const pt of seriesPts) {
    num += (pt.x - meanX) * (pt.actual - meanY);
    den += (pt.x - meanX) ** 2;
  }
  const slope = den > 0 ? num / den : 0;
  const intercept = meanY - slope * meanX;

  let ssTot = 0;
  let ssRes = 0;
  const historical = seriesPts.map((pt) => {
    const fitted = Math.round((intercept + slope * pt.x) * 100) / 100;
    ssTot += (pt.actual - meanY) ** 2;
    ssRes += (pt.actual - fitted) ** 2;
    return { label: pt.label, actual: pt.actual, fitted };
  });

  const rSquared = ssTot > 0 ? Math.max(0, Math.min(1, 1 - ssRes / ssTot)) : 0;
  const standardError = n > 2 ? Math.sqrt(ssRes / (n - 2)) : 0;
  const safePeriods = Math.max(1, Math.min(12, Math.trunc(periods)));
  const relSlope = Math.abs(meanY) > 0 ? Math.abs(slope) / Math.abs(meanY) : Math.abs(slope);
  const direction = relSlope < 0.01 ? "flat" : slope > 0 ? "upward" : "downward";

  const forecast = Array.from({ length: safePeriods }, (_, idx) => {
    const xFuture = n + idx;
    const predicted = Math.round((intercept + slope * xFuture) * 100) / 100;
    const margin = Math.round(1.5 * standardError * 100) / 100;
    return {
      periodIndex: idx + 1,
      label: `Forecast +${idx + 1}`,
      predicted,
      lowerBound: Math.round((predicted - margin) * 100) / 100,
      upperBound: Math.round((predicted + margin) * 100) / 100,
    };
  });

  return {
    xColumn: dateCol,
    yColumn: yCol,
    pointCount: n,
    slope: Math.round(slope * 100) / 100,
    intercept: Math.round(intercept * 100) / 100,
    rSquared: Math.round(rSquared * 1000) / 1000,
    standardError: Math.round(standardError * 100) / 100,
    direction,
    historical,
    forecast,
  };
}

export function generateExplorerInsights(
  pivot: ExplorerPivotResult,
  profiles: readonly ExplorerColumnProfile[],
  correlations: readonly ExplorerCorrelationEntry[],
  anomalies: readonly ExplorerAnomalyItem[],
  trend: ExplorerTrendForecastResult | null,
): ExplorerNarrativeInsight[] {
  const insights: ExplorerNarrativeInsight[] = [];
  const unit = pivot.aggregation === "count" ? "count" : inferColumnUnit(pivot.valueColumn);

  if (pivot.rows.length > 0) {
    const sorted = [...pivot.rows].sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
    const top = sorted[0]!;
    const share =
      pivot.grandTotal > 0 && top.value !== null
        ? Math.round((top.value / pivot.grandTotal) * 1000) / 10
        : null;
    insights.push({
      insightId: "dx_insight_top_group",
      severity: "positive",
      title: `Top ${pivot.groupBy}: ${top.groupKey}`,
      titleKm: `${pivot.groupBy} នាំមុខគេ៖ ${top.groupKey}`,
      summary: `${top.groupKey} leads ${pivot.valueColumn} (${pivot.aggregation}) at ${formatMetricNumber(top.value, unit)}${share !== null && pivot.aggregation === "sum" ? ` (${share}% of total)` : ""}.`,
      summaryKm: `${top.groupKey} នាំមុខគេលើ ${pivot.valueColumn} ដោយទទួលបាន ${formatMetricNumber(top.value, unit)}។`,
    });
  }

  const topCorr = correlations.find((c) => c.strength === "strong" || c.strength === "moderate");
  if (topCorr) {
    insights.push({
      insightId: "dx_insight_correlation",
      severity: "neutral",
      title: `${topCorr.strength === "strong" ? "Strong" : "Moderate"} ${topCorr.direction} correlation`,
      titleKm: `ទំនាក់ទំនងស្ថិតិ${topCorr.direction === "positive" ? "វិជ្ជមាន" : "អវិជ្ជមាន"}`,
      summary: `${topCorr.colA} and ${topCorr.colB} show r = ${topCorr.pearsonR} across ${topCorr.pairCount} observations.`,
      summaryKm: `${topCorr.colA} និង ${topCorr.colB} មានមេគុណទំនាក់ទំនង r = ${topCorr.pearsonR}។`,
    });
  }

  if (anomalies.length > 0) {
    const first = anomalies[0]!;
    insights.push({
      insightId: "dx_insight_anomaly",
      severity: "warning",
      title: `${anomalies.length} statistical outlier${anomalies.length === 1 ? "" : "s"} flagged`,
      titleKm: `រកឃើញតម្លៃខុសប្រក្រតីចំនួន ${anomalies.length}`,
      summary: `Row ${first.rowIndex} (${first.contextLabel}) has ${first.column} = ${first.value}${first.zScore !== null ? ` (z = ${first.zScore})` : ""}, outside IQR fences [${first.lowerFence}, ${first.upperFence}].`,
      summaryKm: `ជួរទី ${first.rowIndex} (${first.contextLabel}) មាន ${first.column} = ${first.value} ខុសពីជួរធម្មតា [${first.lowerFence}, ${first.upperFence}]។`,
    });
  }

  if (trend) {
    const nextPt = trend.forecast[0];
    insights.push({
      insightId: "dx_insight_trend",
      severity: trend.direction === "upward" ? "positive" : trend.direction === "downward" ? "warning" : "neutral",
      title: `${trend.yColumn} linear trend is ${trend.direction}`,
      titleKm: `និន្នាការ ${trend.yColumn} កំពុង${trend.direction === "upward" ? "កើនឡើង" : trend.direction === "downward" ? "ថយចុះ" : "ថេរ"}`,
      summary: `OLS slope ${trend.slope >= 0 ? "+" : ""}${trend.slope} per period (R² = ${trend.rSquared})${nextPt ? `; next period forecast: ${nextPt.predicted}` : ""}.`,
      summaryKm: `ជម្រាលនិន្នាការ ${trend.slope >= 0 ? "+" : ""}${trend.slope} ក្នុងមួយកំឡុងពេល (R² = ${trend.rSquared})។`,
    });
  }

  const missingCols = profiles.filter((p) => p.nullCount > 0);
  if (missingCols.length > 0) {
    const worst = [...missingCols].sort((a, b) => b.nullPct - a.nullPct)[0]!;
    insights.push({
      insightId: "dx_insight_nulls",
      severity: "neutral",
      title: `Data quality: missing values preserved (${worst.name})`,
      titleKm: `គុណភាពទិន្នន័យ៖ រក្សាតម្លៃទទេ (${worst.name})`,
      summary: `${worst.name} has ${worst.nullCount} null cells (${worst.nullPct}%), excluded from averages/medians without zero coercion.`,
      summaryKm: `${worst.name} មានកោសិកាទទេ ${worst.nullCount} (${worst.nullPct}%) ដោយមិនបំប្លែងជាសូន្យឡើយ។`,
    });
  }

  return insights;
}

export function planExplorerQuestion(
  question: string,
  profiles: readonly ExplorerColumnProfile[],
  language: "en" | "km" = "en",
): Pick<ExplorerAiQuestionResult, "interpretedRequest" | "explanationEn" | "explanationKm"> {
  const safety = scanForUnsafeAnalyticalInput(question);
  if (!safety.safe) {
    throw new DataExplorerError(400, "UNSAFE_EXPLORER_INPUT", safety.reasons.join(" "));
  }
  const qLower = question.toLowerCase();
  const catCols = profiles.filter((p) => p.inferredType !== "numeric");
  const numCols = profiles.filter((p) => p.inferredType === "numeric");
  const dateCol = profiles.find((p) => p.inferredType === "date");

  // Match group-by column name mentioned in question or bilingual aliases
  let groupBy =
    profiles.find((p) => p.inferredType !== "numeric" && qLower.includes(p.name.toLowerCase()))?.name;
  if (!groupBy) {
    if (qLower.includes("department") || qLower.includes("ផ្នែក")) {
      groupBy = profiles.find((p) => /department|dept/i.test(p.name))?.name;
    } else if (qLower.includes("region") || qLower.includes("តំបន់")) {
      groupBy = profiles.find((p) => /region|province|location/i.test(p.name))?.name;
    } else if (qLower.includes("trend") || qLower.includes("forecast") || qLower.includes("month") || qLower.includes("quarter") || qLower.includes("និន្នាការ") || qLower.includes("ខែ")) {
      groupBy = dateCol?.name;
    } else if (qLower.includes("tier") || qLower.includes("plan") || qLower.includes("product")) {
      groupBy = profiles.find((p) => /tier|plan|product|category/i.test(p.name))?.name;
    }
  }
  if (!groupBy) {
    groupBy = catCols[0]?.name ?? profiles[0]?.name;
  }

  // Match value column
  let valueColumn = numCols.find((p) => qLower.includes(p.name.toLowerCase()))?.name;
  if (!valueColumn) {
    if (qLower.includes("profit") || qLower.includes("margin") || qLower.includes("ប្រាក់ចំណេញ")) {
      valueColumn = numCols.find((p) => /profit|margin/i.test(p.name))?.name;
    } else if (qLower.includes("unit") || qLower.includes("seat") || qLower.includes("volume") || qLower.includes("ចំនួន")) {
      valueColumn = numCols.find((p) => /unit|seat|qty|volume/i.test(p.name))?.name;
    } else if (qLower.includes("cost") || qLower.includes("cogs") || qLower.includes("opex") || qLower.includes("ចំណាយ")) {
      valueColumn = numCols.find((p) => /cost|cogs|opex|cac/i.test(p.name))?.name;
    }
  }
  if (!valueColumn) {
    valueColumn = numCols[0]?.name;
  }

  // Optional 2D pivot dimension
  const pivotColumn =
    qLower.includes("pivot") || qLower.includes("breakdown") || qLower.includes("stack") || qLower.includes("by department")
      ? catCols.find((c) => c.name !== groupBy && c.inferredType !== "date")?.name
      : undefined;

  let aggregation: ExplorerAggregation = "sum";
  if (qLower.includes("average") || qLower.includes("avg") || qLower.includes("mean") || qLower.includes("មធ្យម")) {
    aggregation = "avg";
  } else if (qLower.includes("median")) {
    aggregation = "median";
  } else if (qLower.includes("count") || qLower.includes("how many")) {
    aggregation = "count";
  } else if (qLower.includes("max") || qLower.includes("highest") || qLower.includes("peak")) {
    aggregation = "max";
  } else if (qLower.includes("min") || qLower.includes("lowest")) {
    aggregation = "min";
  }

  // Detect What-If % multiplier e.g. "+15%", "-10%", "20%"
  let whatIfMultiplier = 1;
  let whatIfLabel: string | undefined;
  const pctMatch = qLower.match(/([+-]?\s*\d{1,3}(?:\.\d+)?)\s*%/);
  if (pctMatch && (qLower.includes("what") || qLower.includes("scenario") || qLower.includes("if") || qLower.includes("+") || qLower.includes("-"))) {
    const pct = Number(pctMatch[1]!.replace(/\s+/g, ""));
    if (Number.isFinite(pct) && pct >= -80 && pct <= 200) {
      whatIfMultiplier = Math.round((1 + pct / 100) * 1000) / 1000;
      whatIfLabel = `What-If (${pct >= 0 ? "+" : ""}${pct}%)`;
    }
  }

  const chartKind: ExplorerChartKind =
    pivotColumn
      ? "stacked_bar"
      : qLower.includes("trend") || qLower.includes("forecast") || qLower.includes("line") || qLower.includes("និន្នាការ")
        ? "line"
        : qLower.includes("share") || qLower.includes("mix") || qLower.includes("donut") || qLower.includes("pie")
          ? "donut"
          : qLower.includes("scatter") || qLower.includes("correlation")
            ? "scatter"
            : "bar";

  const interpretedRequest: ExplorerPivotRequest = {
    ...(groupBy ? { groupBy } : {}),
    ...(pivotColumn ? { pivotColumn } : {}),
    ...(valueColumn ? { valueColumn } : {}),
    aggregation,
    chartKind,
    ...(whatIfMultiplier !== 1 ? { whatIfMultiplier, whatIfLabel } : {}),
    ...(dateCol && valueColumn ? { trendXColumn: dateCol.name, trendYColumn: valueColumn, forecastPeriods: 3 } : {}),
  };

  const explanationEn = `Interpreted "${question}" -> ${aggregation.toUpperCase()}(${valueColumn ?? "rows"}) grouped by ${groupBy ?? "All"}${pivotColumn ? ` × ${pivotColumn}` : ""} rendered as ${chartKind}${whatIfMultiplier !== 1 ? ` with ${whatIfLabel}` : ""} (${language.toUpperCase()}).`;
  const explanationKm = `បានបកស្រាយសំណួរ "${question}" -> គណនា ${aggregation.toUpperCase()}(${valueColumn ?? "ជួរ"}) តាម ${groupBy ?? "ទាំងអស់"} ជាក្រាហ្វ ${chartKind}។`;

  return { interpretedRequest, explanationEn, explanationKm };
}

export function escapeSafeExplorerCsvCell(raw: unknown): string {
  return escapeSafeCsvCell(raw).cell;
}
