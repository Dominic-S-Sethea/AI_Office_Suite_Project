import type { ChartSpec } from "./presentationAndBi.ts";

export type ExplorerColumnType = "numeric" | "categorical" | "date" | "boolean" | "mixed";

export type ExplorerAggregation = "sum" | "avg" | "count" | "min" | "max" | "median";

export type ExplorerFilterOperator =
  | "eq"
  | "neq"
  | "contains"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "in"
  | "is_null"
  | "not_null";

export type ExplorerChartKind = "bar" | "stacked_bar" | "line" | "donut" | "scatter";

export interface ExplorerFilterRule {
  column: string;
  operator: ExplorerFilterOperator;
  value?: string | number | boolean | null;
  values?: Array<string | number>;
}

export interface ExplorerColumnSchema {
  name: string;
  type: ExplorerColumnType;
}

export interface ExplorerDatasetSummary {
  datasetId: string;
  name: string;
  nameKm?: string;
  sourceType: "sample" | "csv" | "xlsx";
  rowCount: number;
  columnCount: number;
  columns: ExplorerColumnSchema[];
  isSample: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ExplorerColumnProfile {
  name: string;
  inferredType: ExplorerColumnType;
  nonNullCount: number;
  nullCount: number;
  nullPct: number;
  distinctCount: number;
  sampleValues: string[];
  sum: number | null;
  mean: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
  sampleStdDev: number | null;
  p25: number | null;
  p75: number | null;
  iqr: number | null;
  outlierCount: number;
}

export interface ExplorerPivotRequest {
  groupBy?: string;
  pivotColumn?: string;
  valueColumn?: string;
  aggregation?: ExplorerAggregation;
  chartKind?: ExplorerChartKind;
  filters?: ExplorerFilterRule[];
  sortBy?: "value_desc" | "value_asc" | "label_asc" | "label_desc";
  limit?: number;
  whatIfMultiplier?: number;
  whatIfLabel?: string;
  trendXColumn?: string;
  trendYColumn?: string;
  forecastPeriods?: number;
}

export interface ExplorerPivotRow {
  groupKey: string;
  rowCount: number;
  value: number | null;
  whatIfValue: number | null;
  seriesValues: Record<string, number | null>;
}

export interface ExplorerPivotResult {
  groupBy: string;
  pivotColumn?: string;
  valueColumn: string;
  aggregation: ExplorerAggregation;
  chartKind: ExplorerChartKind;
  totalInputRows: number;
  filteredRowCount: number;
  seriesKeys: string[];
  rows: ExplorerPivotRow[];
  grandTotal: number;
  whatIfGrandTotal: number | null;
  whatIfMultiplier: number;
}

export interface ExplorerCorrelationEntry {
  colA: string;
  colB: string;
  pairCount: number;
  pearsonR: number;
  strength: "strong" | "moderate" | "weak" | "none";
  direction: "positive" | "negative" | "neutral";
}

export interface ExplorerAnomalyItem {
  rowIndex: number;
  column: string;
  value: number;
  zScore: number | null;
  bound: "high" | "low";
  lowerFence: number;
  upperFence: number;
  contextLabel: string;
}

export interface ExplorerForecastPoint {
  periodIndex: number;
  label: string;
  predicted: number;
  lowerBound: number;
  upperBound: number;
}

export interface ExplorerTrendForecastResult {
  xColumn: string;
  yColumn: string;
  pointCount: number;
  slope: number;
  intercept: number;
  rSquared: number;
  standardError: number;
  direction: "upward" | "downward" | "flat";
  historical: Array<{ label: string; actual: number; fitted: number }>;
  forecast: ExplorerForecastPoint[];
}

export interface ExplorerNarrativeInsight {
  insightId: string;
  severity: "positive" | "neutral" | "warning";
  title: string;
  titleKm: string;
  summary: string;
  summaryKm: string;
}

export interface ExplorerAnalysisResponse {
  dataset: ExplorerDatasetSummary;
  profiles: ExplorerColumnProfile[];
  pivot: ExplorerPivotResult;
  chartSpec: ChartSpec;
  chartSvg: string;
  accessibleTableHtml: string;
  correlations: ExplorerCorrelationEntry[];
  anomalies: ExplorerAnomalyItem[];
  trend: ExplorerTrendForecastResult | null;
  insights: ExplorerNarrativeInsight[];
  previewRows: Array<Record<string, unknown>>;
}

export interface ExplorerAiQuestionResult {
  question: string;
  inputLanguage: "en" | "km";
  interpretedRequest: ExplorerPivotRequest;
  explanationEn: string;
  explanationKm: string;
  analysis: ExplorerAnalysisResponse;
}
