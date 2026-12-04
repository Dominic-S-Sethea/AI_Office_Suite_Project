import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type {
  ActorContext,
  ChartSpec,
  DashboardActiveFilters,
  DashboardAiProposal,
  DashboardCanvasTile,
  DashboardDiagramKind,
  DashboardDiagramSpec,
  DashboardKpiConfig,
  DashboardNarrativeInsight,
  DashboardTableConfig,
  DashboardVisualType,
  InteractiveDashboardDocument,
} from "@ai-office-suite/shared-contracts";
import { scanForUnsafeAnalyticalInput } from "@ai-office-suite/validation";
import { renderChartSpecToSvg, type ChartThemeMode } from "./chartAdapters.ts";
import { escapeXml, renderDiagramSpecToSvg } from "./diagramRenderer.ts";
import { IntelligenceEngineError } from "./intelligenceEngine.ts";

const EPHEMERAL_DASHBOARD_HMAC_KEY = randomBytes(32).toString("hex");
const PLACEHOLDER_SECRET_RE = /(changeme|placeholder|super_secret|dev_key|example_secret|default_secret|replace-with)/i;
const DEFAULT_PROPOSAL_TTL_MS = 15 * 60 * 1000;
const MAX_PROPOSAL_CLOCK_SKEW_MS = 60_000;
const KHR_EXCHANGE_RATE = 4_100;

export interface CuratedDashboardTemplate {
  templateId: string;
  title: string;
  titleKm: string;
  description: string;
  category: "executive" | "financial_bridge" | "architecture";
  buildTiles: () => DashboardCanvasTile[];
}

export interface EvaluatedDashboardTile {
  tileId: string;
  title: string;
  titleKm?: string;
  visualType: DashboardVisualType;
  colSpan: 4 | 6 | 8 | 12;
  rowHeight?: "sm" | "md" | "lg";
  svg?: string;
  accessibleTableHtml?: string;
  kpi?: DashboardKpiConfig;
  table?: DashboardTableConfig;
  categories: string[];
  goalValue?: number;
  paletteId?: string;
  diagramKind?: DashboardDiagramKind;
  nodeCount?: number;
  edgeCount?: number;
}

export interface EvaluatedInteractiveDashboard {
  dashboard: InteractiveDashboardDocument;
  theme: ChartThemeMode;
  appliedFilters: Required<Pick<DashboardActiveFilters, "departments" | "region" | "currency" | "language">> & {
    selectedCategory?: string;
  };
  baseKpis: {
    netSales: string;
    operatingProfit: string;
    operatingMargin: string;
    revenueGrowth: string;
    totalCosts: string;
  };
  evaluatedTiles: EvaluatedDashboardTile[];
  insights: DashboardNarrativeInsight[];
  compositeSvg: string;
}

const DEFAULT_DEPARTMENTS = ["Sales", "Services", "Retail"] as const;

const DEPT_BASELINE: Record<string, { revenue: number; prevRevenue: number; cogs: number; opex: number; budgetRev: number; customers: number }> = {
  Sales: { revenue: 80_000, prevRevenue: 70_000, cogs: 50_000, opex: 10_000, budgetRev: 75_000, customers: 2 },
  Services: { revenue: 45_000, prevRevenue: 35_000, cogs: 25_000, opex: 5_000, budgetRev: 40_000, customers: 2 },
  Retail: { revenue: 25_000, prevRevenue: 20_000, cogs: 15_000, opex: 5_000, budgetRev: 25_000, customers: 1 },
};

function resolveDashboardProposalHmacKey(): string {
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
  return EPHEMERAL_DASHBOARD_HMAC_KEY;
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

function canonicalDashboardProposalPayload(
  actor: ActorContext,
  proposal: DashboardAiProposal,
): string {
  return JSON.stringify(
    canonicalizeJson({
      tenantId: actor.tenantId,
      workspaceId: actor.workspaceId,
      userId: actor.userId,
      proposalId: proposal.proposalId,
      dashboardId: proposal.dashboardId,
      expectedRevision: proposal.expectedRevision,
      prompt: proposal.prompt,
      inputLanguage: proposal.inputLanguage,
      actionSummary: proposal.actionSummary,
      addedTiles: proposal.addedTiles,
      updatedTiles: proposal.updatedTiles,
      narrativeSummary: proposal.narrativeSummary,
      requiresApproval: proposal.requiresApproval,
      source: proposal.source,
      createdAt: proposal.createdAt,
    }),
  );
}

export function signDashboardProposal(
  actor: ActorContext,
  proposal: DashboardAiProposal,
): string {
  return createHmac("sha256", resolveDashboardProposalHmacKey())
    .update(canonicalDashboardProposalPayload(actor, proposal))
    .digest("hex");
}

export function verifyDashboardProposalSignature(
  actor: ActorContext,
  proposal: DashboardAiProposal,
  nowMs = Date.now(),
): boolean {
  if (!proposal.createdAt || !proposal.proposalSignature) return false;
  const createdMs = Date.parse(proposal.createdAt);
  if (!Number.isFinite(createdMs) || !Number.isFinite(nowMs)) return false;
  if (nowMs - createdMs > DEFAULT_PROPOSAL_TTL_MS || createdMs > nowMs + MAX_PROPOSAL_CLOCK_SKEW_MS) {
    return false;
  }
  if (!/^[0-9a-f]{64}$/i.test(proposal.proposalSignature)) return false;
  const expected = signDashboardProposal(actor, proposal);
  const a = Buffer.from(proposal.proposalSignature, "hex");
  const b = Buffer.from(expected, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

function formatMoney(amountUsd: number, currency: "USD" | "KHR"): string {
  if (currency === "KHR") {
    const khr = Math.round(amountUsd * KHR_EXCHANGE_RATE);
    return `៛${khr.toLocaleString("en-US")}`;
  }
  return `$${amountUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function buildChartSpec(params: {
  chartId: string;
  kind: ChartSpec["kind"];
  titleEn: string;
  titleKm: string;
  unit?: string;
  currency?: string;
  categories: string[];
  series: Array<{
    seriesId: string;
    labelEn: string;
    labelKm: string;
    unit?: string;
    classification?: ChartSpec["series"][number]["classification"];
    values: number[];
    formattedPrefix?: string;
    formattedSuffix?: string;
  }>;
}): ChartSpec {
  const currency = params.currency ?? "USD";
  const unit = params.unit ?? "currency";
  const nowIso = "2026-11-30T00:00:00.000Z";
  return {
    chartId: params.chartId,
    kind: params.kind,
    titleEn: params.titleEn,
    titleKm: params.titleKm,
    altSummaryEn: `${params.titleEn} across ${params.categories.join(", ")}`,
    altSummaryKm: `${params.titleKm} សម្រាប់ ${params.categories.join(", ")}`,
    unit,
    currency,
    yAxisStartsAtZero: true,
    categories: params.categories,
    series: params.series.map((s) => ({
      seriesId: s.seriesId,
      labelEn: s.labelEn,
      labelKm: s.labelKm,
      classification: s.classification ?? "actual",
      unit: s.unit ?? unit,
      currency,
      values: params.categories.map((cat, idx) => {
        const val = s.values[idx] ?? 0;
        const prefix = s.formattedPrefix ?? (s.unit === "percent" ? "" : "$");
        const suffix = s.formattedSuffix ?? (s.unit === "percent" ? "%" : "");
        return {
          category: cat,
          value: val,
          formatted: `${prefix}${val.toLocaleString("en-US")}${suffix}`,
          state: "available",
        };
      }),
    })),
    binding: {
      datasetId: "ds_powerbi_curated",
      datasetVersion: 1,
      metricRefs: [{ metricId: "FIN-NET-SALES", version: 1 }],
      reportingPeriod: "2026-11-01..2026-12-01",
      filterContext: { scope: "curated_workspace" },
      policyScope: "workspace_default",
      provenanceId: `prov_${params.chartId}`,
      freshnessTimestamp: nowIso,
      sourceAsOfTimestamp: nowIso,
    },
    themeVersion: 1,
    linkedMetricRefs: [],
  };
}

export const CURATED_DASHBOARD_TEMPLATES: readonly CuratedDashboardTemplate[] = [
  {
    templateId: "executive_revenue_command",
    title: "Executive Revenue & Margin Command",
    titleKm: "ផ្ទាំងគ្រប់គ្រងចំណូល និងប្រាក់ចំណេញប្រតិបត្តិ",
    description:
      "Bilingual Power BI command center combining KPI sparklines, combo margin trends, revenue mix donut, pipeline funnel, and waterfall profit bridge.",
    category: "executive",
    buildTiles: () => [
      {
        tileId: "tile_kpi_sales",
        title: "Net Sales Revenue",
        titleKm: "ចំណូលលក់សុទ្ធ",
        visualType: "kpi_card",
        colSpan: 4,
        rowHeight: "sm",
        datasetSource: "FIN-NET-SALES",
        kpiConfig: {
          value: "$150,000.00",
          delta: "+20.00% MoM",
          deltaPositive: true,
          sparkline: [98000, 108000, 114000, 121000, 125000, 150000],
          goalLabel: "Goal: $140,000",
          metricRef: "FIN-NET-SALES",
        },
        goalValue: 140_000,
      },
      {
        tileId: "tile_kpi_profit",
        title: "Operating Profit",
        titleKm: "ប្រាក់ចំណេញប្រតិបត្តិការ",
        visualType: "kpi_card",
        colSpan: 4,
        rowHeight: "sm",
        datasetSource: "FIN-OPERATING-PROFIT",
        kpiConfig: {
          value: "$40,000.00",
          delta: "26.67% Margin",
          deltaPositive: true,
          sparkline: [22000, 26000, 29000, 31000, 32000, 40000],
          goalLabel: "Goal: $38,000",
          metricRef: "FIN-OPERATING-PROFIT",
        },
        goalValue: 38_000,
      },
      {
        tileId: "tile_kpi_costs",
        title: "Total Operating Costs",
        titleKm: "ចំណាយប្រតិបត្តិការសរុប",
        visualType: "kpi_card",
        colSpan: 4,
        rowHeight: "sm",
        datasetSource: "FIN-TOTAL-COSTS",
        kpiConfig: {
          value: "$110,000.00",
          delta: "+10.00% vs Budget",
          deltaPositive: false,
          sparkline: [76000, 82000, 85000, 90000, 93000, 110000],
          goalLabel: "Budget: $100,000",
          metricRef: "FIN-TOTAL-COSTS",
        },
        goalValue: 100_000,
      },
      {
        tileId: "tile_combo_dept",
        title: "Department Revenue vs Operating Margin",
        titleKm: "ចំណូលតាមផ្នែក និងអត្រាប្រាក់ចំណេញ",
        visualType: "combo",
        colSpan: 8,
        rowHeight: "md",
        crossFilterField: "department",
        goalValue: 50_000,
        paletteId: "sovereign",
        chartSpec: buildChartSpec({
          chartId: "ch_combo_dept",
          kind: "combo",
          titleEn: "Department Revenue & Operating Margin %",
          titleKm: "ចំណូលតាមផ្នែក និងអត្រាប្រាក់ចំណេញ %",
          categories: ["Sales", "Services", "Retail"],
          series: [
            {
              seriesId: "rev",
              labelEn: "Net Sales ($)",
              labelKm: "ចំណូលលក់ ($)",
              values: [80_000, 45_000, 25_000],
            },
            {
              seriesId: "margin",
              labelEn: "Operating Margin (%)",
              labelKm: "អត្រាចំណេញ (%)",
              unit: "percent",
              classification: "variance",
              values: [25.0, 33.3, 20.0],
            },
          ],
        }),
      },
      {
        tileId: "tile_donut_mix",
        title: "Revenue Share by Department",
        titleKm: "សមាមាត្រចំណូលតាមផ្នែក",
        visualType: "donut",
        colSpan: 4,
        rowHeight: "md",
        crossFilterField: "department",
        paletteId: "powerbi_vivid",
        chartSpec: buildChartSpec({
          chartId: "ch_donut_mix",
          kind: "donut",
          titleEn: "Revenue Share Mix",
          titleKm: "សមាមាត្រចំណូល",
          categories: ["Sales", "Services", "Retail"],
          series: [
            {
              seriesId: "share",
              labelEn: "Revenue ($)",
              labelKm: "ចំណូល ($)",
              values: [80_000, 45_000, 25_000],
            },
          ],
        }),
      },
      {
        tileId: "tile_waterfall_pnl",
        title: "P&L Margin Bridge (Revenue to Operating Profit)",
        titleKm: "ស្ពានវិភាគចំណេញ-ខាត",
        visualType: "waterfall",
        colSpan: 6,
        rowHeight: "md",
        paletteId: "emerald_ledger",
        chartSpec: buildChartSpec({
          chartId: "ch_waterfall_pnl",
          kind: "waterfall",
          titleEn: "P&L Operating Profit Bridge",
          titleKm: "ស្ពានវិភាគប្រាក់ចំណេញប្រតិបត្តិការ",
          categories: ["Gross Sales", "COGS", "OpEx", "Operating Profit"],
          series: [
            {
              seriesId: "bridge",
              labelEn: "Bridge Impact",
              labelKm: "ផលប៉ះពាល់",
              values: [150_000, -90_000, -20_000, 40_000],
            },
          ],
        }),
      },
      {
        tileId: "tile_funnel_pipeline",
        title: "Commercial Conversion Funnel",
        titleKm: "តម្រងបំប្លែងការលក់",
        visualType: "funnel",
        colSpan: 6,
        rowHeight: "md",
        paletteId: "sovereign",
        chartSpec: buildChartSpec({
          chartId: "ch_funnel_pipeline",
          kind: "funnel",
          titleEn: "Enterprise Pipeline Conversion",
          titleKm: "ដំណាក់កាលបំប្លែងអតិថិជន",
          unit: "count",
          currency: undefined,
          categories: ["Qualified Leads", "Proposals", "Negotiation", "Closed Won"],
          series: [
            {
              seriesId: "deals",
              labelEn: "Opportunities",
              labelKm: "ឱកាសលក់",
              unit: "count",
              formattedPrefix: "",
              values: [420, 260, 145, 88],
            },
          ],
        }),
      },
      {
        tileId: "tile_table_dept",
        title: "Departmental Ledger Breakdown",
        titleKm: "តារាងសង្ខេបហិរញ្ញវត្ថុតាមផ្នែក",
        visualType: "table",
        colSpan: 12,
        rowHeight: "sm",
        crossFilterField: "department",
        tableConfig: {
          columns: ["Department", "Net Sales", "COGS", "OpEx", "Operating Profit", "Budget Variance"],
          rows: [
            ["Sales", "$80,000.00", "$50,000.00", "$10,000.00", "$20,000.00", "+$5,000.00"],
            ["Services", "$45,000.00", "$25,000.00", "$5,000.00", "$15,000.00", "+$5,000.00"],
            ["Retail", "$25,000.00", "$15,000.00", "$5,000.00", "$5,000.00", "$0.00"],
          ],
          categoryColumnIndex: 0,
        },
      },
    ],
  },
  {
    templateId: "waterfall_variance_bridge",
    title: "P&L Waterfall & Treasury Trend Studio",
    titleKm: "ស្ទូឌីយោវិភាគលំហូរចំណេញ និងនិន្នាការសាច់ប្រាក់",
    description:
      "Financial variance suite featuring P&L waterfall bridges, 6-month area trends, stacked departmental cost structure, and quarterly risk heatmap.",
    category: "financial_bridge",
    buildTiles: () => [
      {
        tileId: "tile_kpi_ebitda",
        title: "Operating Margin",
        titleKm: "អត្រាប្រាក់ចំណេញ",
        visualType: "kpi_card",
        colSpan: 4,
        rowHeight: "sm",
        kpiConfig: {
          value: "26.67%",
          delta: "+1.40 pts vs Oct",
          deltaPositive: true,
          sparkline: [22.4, 23.1, 24.5, 25.0, 25.3, 26.67],
          goalLabel: "Target: 25.00%",
          metricRef: "FIN-OPERATING-MARGIN",
        },
        goalValue: 25,
      },
      {
        tileId: "tile_kpi_growth",
        title: "MoM Revenue Growth",
        titleKm: "កំណើនចំណូលប្រចាំខែ",
        visualType: "kpi_card",
        colSpan: 4,
        rowHeight: "sm",
        kpiConfig: {
          value: "20.00%",
          delta: "+$25,000 vs Oct",
          deltaPositive: true,
          sparkline: [8.2, 11.5, 13.0, 15.4, 17.8, 20.0],
          goalLabel: "Target: 15.00%",
          metricRef: "FIN-REVENUE-GROWTH",
        },
        goalValue: 15,
      },
      {
        tileId: "tile_kpi_variance",
        title: "Revenue vs Budget",
        titleKm: "ប្រៀបធៀបចំណូល និងថវិកា",
        visualType: "kpi_card",
        colSpan: 4,
        rowHeight: "sm",
        kpiConfig: {
          value: "+$10,000.00",
          delta: "107.1% Attainment",
          deltaPositive: true,
          sparkline: [-2000, 1500, 3200, 4800, 7200, 10000],
          goalLabel: "Plan: $140,000",
          metricRef: "FIN-BUDGET-VARIANCE",
        },
      },
      {
        tileId: "tile_wf_variance",
        title: "Budget-to-Actual Profit Waterfall",
        titleKm: "វិភាគលំហូរប្រៀបធៀបថវិកា និងលទ្ធផលពិត",
        visualType: "waterfall",
        colSpan: 6,
        rowHeight: "md",
        chartSpec: buildChartSpec({
          chartId: "ch_wf_budget",
          kind: "waterfall",
          titleEn: "Budget to Actual Revenue Bridge",
          titleKm: "ស្ពានវិភាគថវិកា និងចំណូលពិត",
          categories: ["Budget Plan", "Sales Uplift", "Services Uplift", "Retail Delta", "Actual Total"],
          series: [
            {
              seriesId: "wf",
              labelEn: "Variance ($)",
              labelKm: "គម្លាត ($)",
              values: [140_000, 5_000, 5_000, 0, 150_000],
            },
          ],
        }),
      },
      {
        tileId: "tile_area_cashflow",
        title: "6-Month Net Cash & Revenue Trend",
        titleKm: "និន្នាការចំណូល និងសាច់ប្រាក់ ៦ ខែ",
        visualType: "area",
        colSpan: 6,
        rowHeight: "md",
        goalValue: 135_000,
        chartSpec: buildChartSpec({
          chartId: "ch_area_cash",
          kind: "area",
          titleEn: "Monthly Revenue vs Cost Envelope",
          titleKm: "និន្នាការចំណូល និងចំណាយប្រចាំខែ",
          categories: ["Jun", "Jul", "Aug", "Sep", "Oct", "Nov"],
          series: [
            {
              seriesId: "rev_trend",
              labelEn: "Net Sales",
              labelKm: "ចំណូលលក់",
              values: [98_000, 108_000, 114_000, 121_000, 125_000, 150_000],
            },
            {
              seriesId: "cost_trend",
              labelEn: "Total Costs",
              labelKm: "ចំណាយសរុប",
              classification: "budget",
              values: [76_000, 82_000, 85_000, 90_000, 93_000, 110_000],
            },
          ],
        }),
      },
      {
        tileId: "tile_stacked_cost",
        title: "Cost Composition by Department",
        titleKm: "រចនាសម្ព័ន្ធចំណាយតាមផ្នែក",
        visualType: "stacked_bar",
        colSpan: 6,
        rowHeight: "md",
        crossFilterField: "department",
        chartSpec: buildChartSpec({
          chartId: "ch_stacked_cost",
          kind: "stacked_bar",
          titleEn: "COGS + OpEx Structure",
          titleKm: "រចនាសម្ព័ន្ធ COGS និង OpEx",
          categories: ["Sales", "Services", "Retail"],
          series: [
            { seriesId: "cogs", labelEn: "COGS", labelKm: "ថ្លៃដើមទំនិញ", values: [50_000, 25_000, 15_000] },
            { seriesId: "opex", labelEn: "OpEx", labelKm: "ចំណាយប្រតិបត្តិ", values: [10_000, 5_000, 5_000] },
          ],
        }),
      },
      {
        tileId: "tile_heatmap_efficiency",
        title: "Quarterly Department Efficiency Heatmap",
        titleKm: "តារាងពណ៌ប្រសិទ្ធភាពប្រចាំត្រីមាស",
        visualType: "heatmap",
        colSpan: 6,
        rowHeight: "md",
        crossFilterField: "department",
        chartSpec: buildChartSpec({
          chartId: "ch_heatmap_eff",
          kind: "heatmap",
          titleEn: "Efficiency Index by Quarter",
          titleKm: "សន្ទស្សន៍ប្រសិទ្ធភាពតាមត្រីមាស",
          unit: "score",
          currency: undefined,
          categories: ["Sales", "Services", "Retail"],
          series: [
            { seriesId: "q1", labelEn: "Q1", labelKm: "ត្រីមាសទី១", unit: "score", formattedPrefix: "", values: [78, 84, 71] },
            { seriesId: "q2", labelEn: "Q2", labelKm: "ត្រីមាសទី២", unit: "score", formattedPrefix: "", values: [82, 87, 74] },
            { seriesId: "q3", labelEn: "Q3", labelKm: "ត្រីមាសទី៣", unit: "score", formattedPrefix: "", values: [86, 91, 79] },
            { seriesId: "q4", labelEn: "Q4", labelKm: "ត្រីមាសទី៤", unit: "score", formattedPrefix: "", values: [92, 95, 83] },
          ],
        }),
      },
    ],
  },
  {
    templateId: "architecture_value_stream",
    title: "Enterprise Architecture & Approval Value Stream",
    titleKm: "ស្ថាបត្យកម្មទិន្នន័យ និងលំហូរការអនុម័តសហគ្រាស",
    description:
      "System topology, cross-functional swimlane workflow, decision tree governance, and live SLA throughput telemetry.",
    category: "architecture",
    buildTiles: () => [
      {
        tileId: "tile_kpi_sla",
        title: "Pipeline SLA Health",
        titleKm: "សុខភាពប្រព័ន្ធទិន្នន័យ",
        visualType: "kpi_card",
        colSpan: 4,
        rowHeight: "sm",
        kpiConfig: {
          value: "99.94%",
          delta: "0 Drift Incidents",
          deltaPositive: true,
          sparkline: [99.8, 99.85, 99.9, 99.92, 99.94, 99.94],
          goalLabel: "SLA: 99.90%",
        },
      },
      {
        tileId: "tile_kpi_latency",
        title: "Median Query Latency",
        titleKm: "ល្បឿនដំណើរការមធ្យម",
        visualType: "kpi_card",
        colSpan: 4,
        rowHeight: "sm",
        kpiConfig: {
          value: "18 ms",
          delta: "-6 ms vs last week",
          deltaPositive: true,
          sparkline: [29, 25, 24, 21, 19, 18],
          goalLabel: "Budget: < 40 ms",
        },
      },
      {
        tileId: "tile_kpi_gates",
        title: "Signed AI Approvals",
        titleKm: "សំណើ AI ដែលបានអនុម័ត",
        visualType: "kpi_card",
        colSpan: 4,
        rowHeight: "sm",
        kpiConfig: {
          value: "100%",
          delta: "HMAC-SHA256 Enforced",
          deltaPositive: true,
          sparkline: [100, 100, 100, 100, 100, 100],
          goalLabel: "Zero Unverified Writes",
        },
      },
      {
        tileId: "tile_diag_arch",
        title: "Governed BI & Analytics Architecture",
        titleKm: "ស្ថាបត្យកម្មប្រព័ន្ធវិភាគទិន្នន័យ",
        visualType: "diagram",
        colSpan: 12,
        rowHeight: "lg",
        diagramSpec: {
          diagramId: "diag_arch_main",
          kind: "architecture",
          titleEn: "Governed Data & BI Pipeline Architecture",
          titleKm: "ស្ថាបត្យកម្មលំហូរទិន្នន័យ និងផ្ទាំងវិភាគ",
          direction: "LR",
          nodes: [
            { id: "n_erp", label: "ERP & POS Ledger", subtitle: "Invoice + Budget Lines", kind: "source", status: "healthy", metricText: "100k rows/s", column: 0, row: 0 },
            { id: "n_prep", label: "Data Prep & Quarantine", subtitle: "Khmer Numerals + PII Mask", kind: "process", status: "healthy", metricText: "0 errors", column: 1, row: 0 },
            { id: "n_duck", label: "DuckDB Semantic Engine", subtitle: "DataScopePolicy RLS", kind: "store", status: "healthy", metricText: "18 ms p50", column: 2, row: 0 },
            { id: "n_ai", label: "AI Copilot Planner", subtitle: "HMAC-Signed Proposals", kind: "service", status: "warning", metricText: "2-Tier Gate", column: 2, row: 1 },
            { id: "n_bi", label: "PowerBI Studio Canvas", subtitle: "ECharts SVG + Diagrams", kind: "output", status: "healthy", metricText: "Live Sync", column: 3, row: 0 },
          ],
          edges: [
            { id: "e1", fromId: "n_erp", toId: "n_prep", label: "Ingest", style: "solid" },
            { id: "e2", fromId: "n_prep", toId: "n_duck", label: "Certified", style: "solid" },
            { id: "e3", fromId: "n_duck", toId: "n_bi", label: "Policy Scoped", style: "solid" },
            { id: "e4", fromId: "n_ai", toId: "n_bi", label: "Approved Plan", style: "dashed" },
          ],
        },
      },
      {
        tileId: "tile_diag_swimlane",
        title: "Cross-Functional Reporting Swimlane",
        titleKm: "ដំណើរការអនុម័តរបាយការណ៍តាមផ្នែក",
        visualType: "diagram",
        colSpan: 6,
        rowHeight: "md",
        diagramSpec: {
          diagramId: "diag_swim_approval",
          kind: "swimlane",
          titleEn: "Month-End Close & Deck Approval Swimlane",
          titleKm: "លំហូរការងារបិទបញ្ជី និងអនុម័តប្រចាំខែ",
          direction: "LR",
          nodes: [
            { id: "s1", label: "Reconcile Ledger", subtitle: "Verify invoice totals", kind: "process", lane: "Finance Ops", status: "healthy", column: 0 },
            { id: "s2", label: "Check Variance Gate", subtitle: "> 5% triggers review", kind: "decision", lane: "Finance Ops", status: "warning", column: 1 },
            { id: "s3", label: "Reviewer Sign-Off", subtitle: "Dual-control audit", kind: "actor", lane: "Governance", status: "healthy", column: 2 },
            { id: "s4", label: "Publish Executive Deck", subtitle: "Push BI to Slides", kind: "output", lane: "Executive", status: "healthy", column: 3 },
          ],
          edges: [
            { id: "se1", fromId: "s1", toId: "s2", label: "Totals OK", style: "solid" },
            { id: "se2", fromId: "s2", toId: "s3", label: "Submit", style: "solid" },
            { id: "se3", fromId: "s3", toId: "s4", label: "Approved", style: "solid" },
          ],
        },
      },
      {
        tileId: "tile_scatter_perf",
        title: "Department Revenue Scatter Profile",
        titleKm: "ការចែកចាយចំណូលតាមផ្នែក",
        visualType: "scatter",
        colSpan: 6,
        rowHeight: "md",
        crossFilterField: "department",
        chartSpec: buildChartSpec({
          chartId: "ch_scatter_perf",
          kind: "scatter",
          titleEn: "Department Performance Distribution",
          titleKm: "ការចែកចាយលទ្ធផលផ្នែក",
          categories: ["Sales", "Services", "Retail"],
          series: [
            { seriesId: "rev_pts", labelEn: "Net Sales", labelKm: "ចំណូលលក់", values: [80_000, 45_000, 25_000] },
            { seriesId: "prof_pts", labelEn: "Operating Profit", labelKm: "ប្រាក់ចំណេញ", values: [20_000, 15_000, 5_000] },
          ],
        }),
      },
    ],
  },
];

export function createCuratedDashboardDocument(params: {
  templateId?: string;
  tenantId: string;
  workspaceId: string;
  createdBy: string;
  dashboardId?: string;
  title?: string;
  titleKm?: string;
  description?: string;
}): InteractiveDashboardDocument {
  const template =
    CURATED_DASHBOARD_TEMPLATES.find((t) => t.templateId === params.templateId) ??
    CURATED_DASHBOARD_TEMPLATES[0]!;
  const nowIso = new Date().toISOString();
  const doc: InteractiveDashboardDocument = {
    dashboardId: params.dashboardId ?? `dash_${randomUUID().slice(0, 10)}`,
    tenantId: params.tenantId,
    workspaceId: params.workspaceId,
    title: params.title?.trim() || template.title,
    titleKm: params.titleKm?.trim() || template.titleKm,
    description: params.description?.trim() || template.description,
    revision: 1,
    themeMode: "auto",
    activeFilters: {
      departments: [...DEFAULT_DEPARTMENTS],
      region: "All Regions",
      currency: "USD",
      language: "en",
    },
    tiles: template.buildTiles(),
    insights: [],
    createdBy: params.createdBy,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  doc.insights = generateDashboardNarrativeInsights(doc, doc.activeFilters);
  return doc;
}

function computeScopedMetrics(filters: DashboardActiveFilters) {
  const requestedDepts =
    filters.departments && filters.departments.length > 0
      ? filters.departments
      : [...DEFAULT_DEPARTMENTS];
  const deptSet = new Set(requestedDepts);

  const regionFactor =
    filters.region === "Phnom Penh HQ"
      ? 0.65
      : filters.region === "Provincial Branches"
        ? 0.35
        : 1;

  const currency: "USD" | "KHR" = filters.currency === "KHR" ? "KHR" : "USD";
  const selectedCategory = filters.selectedCategory?.trim() || undefined;

  let netSales = 0;
  let prevSales = 0;
  let cogs = 0;
  let opex = 0;
  let budgetRev = 0;

  const deptRows: Array<{
    department: string;
    revenue: number;
    prevRevenue: number;
    cogs: number;
    opex: number;
    profit: number;
    marginPct: number;
    variance: number;
  }> = [];

  for (const dept of DEFAULT_DEPARTMENTS) {
    if (!deptSet.has(dept)) continue;
    if (
      selectedCategory &&
      DEFAULT_DEPARTMENTS.some((d) => d.toLowerCase() === selectedCategory.toLowerCase()) &&
      dept.toLowerCase() !== selectedCategory.toLowerCase()
    ) {
      continue;
    }
    const base = DEPT_BASELINE[dept]!;
    const rev = Math.round(base.revenue * regionFactor);
    const prev = Math.round(base.prevRevenue * regionFactor);
    const c = Math.round(base.cogs * regionFactor);
    const o = Math.round(base.opex * regionFactor);
    const bRev = Math.round(base.budgetRev * regionFactor);
    const profit = rev - c - o;
    const marginPct = rev > 0 ? Math.round((profit / rev) * 10000) / 100 : 0;
    netSales += rev;
    prevSales += prev;
    cogs += c;
    opex += o;
    budgetRev += bRev;
    deptRows.push({
      department: dept,
      revenue: rev,
      prevRevenue: prev,
      cogs: c,
      opex: o,
      profit,
      marginPct,
      variance: rev - bRev,
    });
  }

  const totalCosts = cogs + opex;
  const operatingProfit = netSales - totalCosts;
  const operatingMarginPct = netSales > 0 ? (operatingProfit / netSales) * 100 : 0;
  const growthPct = prevSales > 0 ? ((netSales - prevSales) / prevSales) * 100 : 0;
  const budgetVariance = netSales - budgetRev;

  return {
    currency,
    regionFactor,
    requestedDepts,
    selectedCategory,
    deptRows,
    netSales,
    totalCosts,
    cogs,
    opex,
    operatingProfit,
    operatingMarginPct,
    growthPct,
    budgetVariance,
  };
}

export function generateDashboardNarrativeInsights(
  dashboard: InteractiveDashboardDocument,
  filters?: DashboardActiveFilters,
): DashboardNarrativeInsight[] {
  const effectiveFilters = filters ?? dashboard.activeFilters;
  const scoped = computeScopedMetrics(effectiveFilters);
  const lang = effectiveFilters.language ?? "en";
  const insights: DashboardNarrativeInsight[] = [];

  const sortedByRev = [...scoped.deptRows].sort((a, b) => b.revenue - a.revenue);
  const leader = sortedByRev[0];
  const highestMargin = [...scoped.deptRows].sort((a, b) => b.marginPct - a.marginPct)[0];

  if (leader) {
    insights.push({
      insightId: "ins_revenue_leader",
      severity: scoped.growthPct >= 0 ? "positive" : "warning",
      title: lang === "km" ? "ផ្នែកនាំមុខផ្នែកចំណូល" : "Top Revenue Driver",
      summary:
        lang === "km"
          ? `${leader.department} នាំមុខគេដោយមានចំណូល ${formatMoney(leader.revenue, scoped.currency)} (ប្រាក់ចំណេញ ${leader.marginPct.toFixed(1)}%) និងកំណើនរួម ${scoped.growthPct.toFixed(2)}%។`
          : `${leader.department} leads active scope at ${formatMoney(leader.revenue, scoped.currency)} (${leader.marginPct.toFixed(1)}% margin), driving ${scoped.growthPct.toFixed(2)}% period growth.`,
      metricRef: "FIN-NET-SALES",
    });
  }

  if (highestMargin) {
    insights.push({
      insightId: "ins_margin_efficiency",
      severity: scoped.operatingMarginPct >= 25 ? "positive" : "neutral",
      title: lang === "km" ? "ប្រសិទ្ធភាពប្រាក់ចំណេញប្រតិបត្តិ" : "Operating Margin Efficiency",
      summary:
        lang === "km"
          ? `អត្រាប្រាក់ចំណេញរួមស្មើ ${scoped.operatingMarginPct.toFixed(2)}% (${formatMoney(scoped.operatingProfit, scoped.currency)}) ដោយ ${highestMargin.department} មានប្រសិទ្ធភាពខ្ពស់បំផុត (${highestMargin.marginPct.toFixed(1)}%)។`
          : `Blended operating margin stands at ${scoped.operatingMarginPct.toFixed(2)}% (${formatMoney(scoped.operatingProfit, scoped.currency)}); ${highestMargin.department} delivers the strongest unit margin at ${highestMargin.marginPct.toFixed(1)}%.`,
      metricRef: "FIN-OPERATING-MARGIN",
    });
  }

  insights.push({
    insightId: "ins_budget_variance",
    severity: scoped.budgetVariance >= 0 ? "positive" : "warning",
    title: lang === "km" ? "ប្រៀបធៀបថវិកា និងគម្លាត" : "Budget Variance Posture",
    summary:
      lang === "km"
        ? `ចំណូលពិតខុសពីថវិកា ${scoped.budgetVariance >= 0 ? "+" : ""}${formatMoney(scoped.budgetVariance, scoped.currency)} ក្រោមវិសាលភាព ${effectiveFilters.region ?? "All Regions"}។`
        : `Actual revenue is ${scoped.budgetVariance >= 0 ? "+" : ""}${formatMoney(scoped.budgetVariance, scoped.currency)} vs budget plan under ${effectiveFilters.region ?? "All Regions"}.`,
    metricRef: "FIN-BUDGET-VARIANCE",
  });

  const diagramNodes = dashboard.tiles
    .filter((t) => t.visualType === "diagram" && t.diagramSpec)
    .flatMap((t) => t.diagramSpec!.nodes);
  if (diagramNodes.length > 0) {
    const warnCount = diagramNodes.filter((n) => n.status === "warning" || n.status === "critical").length;
    insights.push({
      insightId: "ins_diagram_topology",
      severity: warnCount > 0 ? "warning" : "positive",
      title: lang === "km" ? "សុខភាពដ្យាក្រាមប្រព័ន្ធ" : "Architecture & Flow Health",
      summary:
        lang === "km"
          ? `បានត្រួតពិនិត្យចំណុច ${diagramNodes.length} ក្នុងដ្យាក្រាម (${warnCount} ចំណុចត្រូវការតាមដាន)។`
          : `Monitored ${diagramNodes.length} diagram nodes across active flows (${warnCount} flagged for review/attention).`,
    });
  }

  if (scoped.selectedCategory) {
    insights.push({
      insightId: "ins_cross_filter",
      severity: "neutral",
      title: lang === "km" ? "តម្រងឆ្លងកាត់សកម្ម" : "Active Cross-Filter",
      summary:
        lang === "km"
          ? `កំពុងបង្ហាញទិន្នន័យឆ្លងកាត់សម្រាប់ '${scoped.selectedCategory}' លើក្រាហ្វ និងតារាងទាំងអស់។`
          : `Cross-filtering all sibling charts and tables to category '${scoped.selectedCategory}'.`,
    });
  }

  return insights;
}

function adaptChartSpecToFilters(
  spec: ChartSpec,
  scoped: ReturnType<typeof computeScopedMetrics>,
): ChartSpec {
  const cloned = structuredClone(spec);
  const scale = scoped.currency === "KHR" ? KHR_EXCHANGE_RATE : 1;

  // If categories match departments, scale & filter cleanly for active departments/region
  const allDeptCats = cloned.categories.every((c) => c in DEPT_BASELINE);
  if (allDeptCats) {
    const allowedSet = new Set(
      (scoped.requestedDepts.length > 0 ? scoped.requestedDepts : [...DEFAULT_DEPARTMENTS]).filter(
        (d) => !scoped.selectedCategory || d.toLowerCase() === scoped.selectedCategory.toLowerCase() || !DEFAULT_DEPARTMENTS.some((x) => x.toLowerCase() === scoped.selectedCategory!.toLowerCase()),
      ),
    );
    const keepIndices = cloned.categories
      .map((c, idx) => (allowedSet.has(c) ? idx : -1))
      .filter((i) => i >= 0);
    if (keepIndices.length > 0) {
      cloned.categories = keepIndices.map((i) => cloned.categories[i]!);
      cloned.series = cloned.series.map((ser) => {
        const isCurrency = ser.unit === "currency" || (spec.unit === "currency" && ser.unit !== "percent" && ser.unit !== "score" && ser.unit !== "count");
        const factor = isCurrency ? scoped.regionFactor * scale : 1;
        return {
          ...ser,
          currency: isCurrency ? scoped.currency : ser.currency,
          values: keepIndices.map((i) => {
            const pt = ser.values[i]!;
            const nextVal = typeof pt.value === "number" ? Math.round(pt.value * factor * 100) / 100 : pt.value;
            return {
              ...pt,
              value: nextVal,
              formatted:
                typeof nextVal === "number"
                  ? isCurrency
                    ? formatMoney(nextVal / scale, scoped.currency)
                    : ser.unit === "percent"
                      ? `${nextVal}%`
                      : String(nextVal)
                  : pt.formatted,
            };
          }),
        };
      });
      return cloned;
    }
  }

  // Otherwise scale currency series by regionFactor & currency
  cloned.series = cloned.series.map((ser) => {
    const isCurrency = ser.unit === "currency" || (spec.unit === "currency" && ser.unit !== "percent" && ser.unit !== "score" && ser.unit !== "count");
    if (!isCurrency) return ser;
    const factor = scoped.regionFactor * scale;
    return {
      ...ser,
      currency: scoped.currency,
      values: ser.values.map((pt) => {
        const nextVal = typeof pt.value === "number" ? Math.round(pt.value * factor * 100) / 100 : pt.value;
        return {
          ...pt,
          value: nextVal,
          formatted: typeof nextVal === "number" ? formatMoney(nextVal / scale, scoped.currency) : pt.formatted,
        };
      }),
    };
  });
  return cloned;
}

function buildCompositeDashboardSvg(
  title: string,
  tiles: EvaluatedDashboardTile[],
  theme: ChartThemeMode,
): string {
  const bg = theme === "dark" ? "#0B1120" : "#F8FAFC";
  const cardBg = theme === "dark" ? "#111C33" : "#FFFFFF";
  const border = theme === "dark" ? "#29384F" : "#CBD5E1";
  const text = theme === "dark" ? "#F8FAFC" : "#0F172A";
  const muted = theme === "dark" ? "#94A3B8" : "#475569";

  const width = 1120;
  const headerH = 68;
  const cardH = 128;
  const cols = 2;
  const rows = Math.max(1, Math.ceil(tiles.length / cols));
  const height = headerH + rows * (cardH + 16) + 24;

  const cards = tiles.map((tile, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = 24 + col * 544;
    const y = headerH + row * (cardH + 16);
    const summaryText = tile.kpi
      ? `${tile.kpi.value} (${tile.kpi.delta ?? ""})`
      : tile.table
        ? `${tile.table.rows.length} rows × ${tile.table.columns.length} cols`
        : tile.diagramKind
          ? `${tile.diagramKind.replace(/_/g, " ")} · ${tile.nodeCount ?? 0} nodes`
          : tile.categories.slice(0, 4).join(" · ") || tile.visualType;
    return `<g>
      <rect x="${x}" y="${y}" width="528" height="${cardH}" rx="10" fill="${cardBg}" stroke="${border}" stroke-width="1"/>
      <text x="${x + 16}" y="${y + 30}" font-family="'Noto Sans Khmer', 'Kantumruy Pro', Inter, sans-serif" font-size="14" font-weight="700" fill="${text}">${escapeXml(tile.title)}</text>
      <text x="${x + 16}" y="${y + 56}" font-family="'Noto Sans Khmer', 'Kantumruy Pro', Inter, sans-serif" font-size="11" font-weight="600" fill="${muted}">${escapeXml(tile.visualType.toUpperCase())}</text>
      <text x="${x + 16}" y="${y + 88}" font-family="'Noto Sans Khmer', 'Kantumruy Pro', Inter, sans-serif" font-size="16" font-weight="700" fill="#2563EB">${escapeXml(summaryText)}</text>
    </g>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect x="0" y="0" width="${width}" height="${height}" fill="${bg}"/>
  <text x="24" y="40" font-family="'Noto Sans Khmer', 'Kantumruy Pro', Inter, sans-serif" font-size="20" font-weight="700" fill="${text}">${escapeXml(title)}</text>
  ${cards.join("\n  ")}
</svg>`;
}

export function evaluateInteractiveDashboard(
  dashboard: InteractiveDashboardDocument,
  filters?: DashboardActiveFilters,
  options?: { theme?: "dark" | "light" },
): EvaluatedInteractiveDashboard {
  const mergedFilters = {
    departments:
      filters?.departments && filters.departments.length > 0
        ? filters.departments
        : dashboard.activeFilters.departments && dashboard.activeFilters.departments.length > 0
          ? dashboard.activeFilters.departments
          : [...DEFAULT_DEPARTMENTS],
    region: filters?.region ?? dashboard.activeFilters.region ?? "All Regions",
    currency: (filters?.currency ?? dashboard.activeFilters.currency ?? "USD") as "USD" | "KHR",
    language: (filters?.language ?? dashboard.activeFilters.language ?? "en") as "en" | "km",
    selectedCategory: filters?.selectedCategory !== undefined ? filters.selectedCategory : dashboard.activeFilters.selectedCategory,
  };

  const theme: ChartThemeMode =
    options?.theme ??
    (dashboard.themeMode === "dark" ? "dark" : dashboard.themeMode === "light" ? "light" : "light");

  const scoped = computeScopedMetrics(mergedFilters);

  const baseKpis = {
    netSales: formatMoney(scoped.netSales, scoped.currency),
    operatingProfit: formatMoney(scoped.operatingProfit, scoped.currency),
    operatingMargin: `${scoped.operatingMarginPct.toFixed(2)}%`,
    revenueGrowth: `${scoped.growthPct.toFixed(2)}%`,
    totalCosts: formatMoney(scoped.totalCosts, scoped.currency),
  };

  const evaluatedTiles: EvaluatedDashboardTile[] = dashboard.tiles.map((tile) => {
    const tileTitle = mergedFilters.language === "km" && tile.titleKm ? tile.titleKm : tile.title;

    if (tile.visualType === "kpi_card") {
      let computedKpi = tile.kpiConfig ? { ...tile.kpiConfig } : { value: baseKpis.netSales };
      if (tile.kpiConfig?.metricRef === "FIN-NET-SALES") {
        computedKpi = {
          ...computedKpi,
          value: baseKpis.netSales,
          delta: `${scoped.growthPct >= 0 ? "+" : ""}${scoped.growthPct.toFixed(2)}% MoM`,
          deltaPositive: scoped.growthPct >= 0,
        };
      } else if (tile.kpiConfig?.metricRef === "FIN-OPERATING-PROFIT") {
        computedKpi = {
          ...computedKpi,
          value: baseKpis.operatingProfit,
          delta: `${scoped.operatingMarginPct.toFixed(2)}% Margin`,
          deltaPositive: scoped.operatingProfit >= 0,
        };
      } else if (tile.kpiConfig?.metricRef === "FIN-TOTAL-COSTS") {
        computedKpi = {
          ...computedKpi,
          value: baseKpis.totalCosts,
        };
      } else if (tile.kpiConfig?.metricRef === "FIN-OPERATING-MARGIN") {
        computedKpi = {
          ...computedKpi,
          value: baseKpis.operatingMargin,
        };
      } else if (tile.kpiConfig?.metricRef === "FIN-REVENUE-GROWTH") {
        computedKpi = {
          ...computedKpi,
          value: baseKpis.revenueGrowth,
        };
      } else if (tile.kpiConfig?.metricRef === "FIN-BUDGET-VARIANCE") {
        computedKpi = {
          ...computedKpi,
          value: `${scoped.budgetVariance >= 0 ? "+" : ""}${formatMoney(scoped.budgetVariance, scoped.currency)}`,
          deltaPositive: scoped.budgetVariance >= 0,
        };
      }
      return {
        tileId: tile.tileId,
        title: tileTitle,
        titleKm: tile.titleKm,
        visualType: tile.visualType,
        colSpan: tile.colSpan,
        rowHeight: tile.rowHeight,
        kpi: computedKpi,
        categories: tile.kpiConfig?.category ? [tile.kpiConfig.category] : [],
        goalValue: tile.goalValue,
        paletteId: tile.paletteId,
      };
    }

    if (tile.visualType === "table") {
      const baseTable = tile.tableConfig ?? {
        columns: ["Department", "Net Sales", "COGS", "OpEx", "Operating Profit", "Budget Variance"],
        rows: [],
        categoryColumnIndex: 0,
      };
      const isDeptTable =
        baseTable.columns[0]?.toLowerCase() === "department" &&
        baseTable.rows.some((r) => (r[0] ?? "") in DEPT_BASELINE);

      const rows = isDeptTable
        ? scoped.deptRows.map((d) => [
            d.department,
            formatMoney(d.revenue, scoped.currency),
            formatMoney(d.cogs, scoped.currency),
            formatMoney(d.opex, scoped.currency),
            formatMoney(d.profit, scoped.currency),
            `${d.variance >= 0 ? "+" : ""}${formatMoney(d.variance, scoped.currency)}`,
          ])
        : scoped.selectedCategory
          ? baseTable.rows.filter((r) =>
              r.some((cell) => cell.toLowerCase().includes(scoped.selectedCategory!.toLowerCase())),
            )
          : baseTable.rows;

      const catIdx = baseTable.categoryColumnIndex ?? 0;
      const categories = Array.from(new Set(rows.map((r) => r[catIdx] ?? "").filter(Boolean)));
      return {
        tileId: tile.tileId,
        title: tileTitle,
        titleKm: tile.titleKm,
        visualType: tile.visualType,
        colSpan: tile.colSpan,
        rowHeight: tile.rowHeight,
        table: { ...baseTable, rows },
        categories,
      };
    }

    if (tile.visualType === "diagram" && tile.diagramSpec) {
      const widthPx = tile.colSpan >= 12 ? 960 : tile.colSpan >= 8 ? 780 : 620;
      const heightPx = tile.rowHeight === "lg" ? 420 : tile.rowHeight === "sm" ? 280 : 340;
      const svg = renderDiagramSpecToSvg(tile.diagramSpec, {
        theme,
        language: mergedFilters.language,
        widthPx,
        heightPx,
      });
      return {
        tileId: tile.tileId,
        title: tileTitle,
        titleKm: tile.titleKm,
        visualType: tile.visualType,
        colSpan: tile.colSpan,
        rowHeight: tile.rowHeight,
        svg,
        categories: tile.diagramSpec.nodes.map((n) => n.label),
        diagramKind: tile.diagramSpec.kind,
        nodeCount: tile.diagramSpec.nodes.length,
        edgeCount: tile.diagramSpec.edges.length,
      };
    }

    if (tile.chartSpec) {
      const adaptedSpec = adaptChartSpecToFilters(tile.chartSpec, scoped);
      const scale = scoped.currency === "KHR" && adaptedSpec.unit === "currency" ? KHR_EXCHANGE_RATE : 1;
      const effectiveGoal =
        typeof tile.goalValue === "number"
          ? Math.round(tile.goalValue * scoped.regionFactor * scale)
          : undefined;
      const widthPx = tile.colSpan >= 12 ? 980 : tile.colSpan >= 8 ? 760 : tile.colSpan >= 6 ? 620 : 480;
      const heightPx = tile.rowHeight === "lg" ? 400 : tile.rowHeight === "sm" ? 270 : 330;
      const { svg, accessibleTableHtml } = renderChartSpecToSvg(
        adaptedSpec,
        widthPx,
        heightPx,
        mergedFilters.language,
        {
          theme,
          goalValue: effectiveGoal,
          paletteId: tile.paletteId,
          selectedCategory: mergedFilters.selectedCategory,
        },
      );
      return {
        tileId: tile.tileId,
        title: tileTitle,
        titleKm: tile.titleKm,
        visualType: tile.visualType,
        colSpan: tile.colSpan,
        rowHeight: tile.rowHeight,
        svg,
        accessibleTableHtml,
        categories: adaptedSpec.categories,
        goalValue: tile.goalValue,
        paletteId: tile.paletteId,
      };
    }

    return {
      tileId: tile.tileId,
      title: tileTitle,
      titleKm: tile.titleKm,
      visualType: tile.visualType,
      colSpan: tile.colSpan,
      rowHeight: tile.rowHeight,
      categories: [],
    };
  });

  const insights = generateDashboardNarrativeInsights(dashboard, mergedFilters);
  const compositeSvg = buildCompositeDashboardSvg(
    mergedFilters.language === "km" && dashboard.titleKm ? dashboard.titleKm : dashboard.title,
    evaluatedTiles,
    theme,
  );

  return {
    dashboard,
    theme,
    appliedFilters: mergedFilters,
    baseKpis,
    evaluatedTiles,
    insights,
    compositeSvg,
  };
}

function detectPromptLanguage(prompt: string, explicit?: "en" | "km"): "en" | "km" {
  if (/[\u1780-\u17FF]/.test(prompt)) return "km";
  return explicit ?? "en";
}

function detectDiagramKind(norm: string): DashboardDiagramKind | null {
  if (/swimlane|swim\s*lane|ស្វីមឡែន|ផ្លូវការងារ/i.test(norm)) return "swimlane";
  if (/org\s*chart|organization\s*chart|hierarchy|រចនាសម្ព័ន្ធ|អង្គភាព/i.test(norm)) return "org_chart";
  if (/value\s*stream|lead\s*time|ចរន្តតម្លៃ/i.test(norm)) return "value_stream";
  if (/decision\s*tree|risk\s*gate|ដើមឈើសម្រេចចិត្ត/i.test(norm)) return "decision_tree";
  if (/architecture|topology|system\s*design|pipeline|ស្ថាបត្យកម្ម|ប្រព័ន្ធ/i.test(norm)) return "architecture";
  if (/flowchart|flow\s*chart|workflow|process\s*map|diagram|ដ្យាក្រាម|លំហូរការងារ/i.test(norm)) return "flowchart";
  return null;
}

function detectChartKind(norm: string): ChartSpec["kind"] | "kpi_card" | "table" | null {
  if (/waterfall|bridge|ទឹកធ្លាក់|ស្ពានប្រាក់ចំណេញ/i.test(norm)) return "waterfall";
  if (/donut|doughnut|mix|share|ដូណាត់|សមាមាត្រ/i.test(norm)) return "donut";
  if (/combo|bar\s+and\s+line|dual\s*axis|រួម/i.test(norm)) return "combo";
  if (/funnel|conversion|តម្រង|បំប្លែង/i.test(norm)) return "funnel";
  if (/heatmap|heat\s*map|matrix|កំដៅ/i.test(norm)) return "heatmap";
  if (/scatter|bubble|correlation|ចំណុច/i.test(norm)) return "scatter";
  if (/area|cashflow|និន្នាការ|ផ្ទៃ/i.test(norm)) return "area";
  if (/stacked|ជង់/i.test(norm)) return "stacked_bar";
  if (/line|trend|បន្ទាត់/i.test(norm)) return "line";
  if (/\bbar\b|របារ/i.test(norm)) return "bar";
  if (/\bkpi\b|metric\s*card|សូចនាករ/i.test(norm)) return "kpi_card";
  if (/\btable\b|ledger|តារាង/i.test(norm)) return "table";
  return null;
}

function buildGeneratedDiagramSpec(kind: DashboardDiagramKind, prompt: string): DashboardDiagramSpec {
  const shortTitle = prompt.trim().slice(0, 64) || "Generated Diagram";
  const diagramId = `diag_${randomUUID().slice(0, 8)}`;

  switch (kind) {
    case "org_chart":
      return {
        diagramId,
        kind: "org_chart",
        titleEn: shortTitle,
        titleKm: `រចនាសម្ព័ន្ធ៖ ${shortTitle}`,
        direction: "TB",
        nodes: [
          { id: "ceo", label: "Chief Executive Officer", subtitle: "Executive Board", kind: "actor", status: "healthy", metricText: "HQ" },
          { id: "cfo", label: "VP Finance & BI", subtitle: "FP&A + Treasury", kind: "actor", status: "healthy", metricText: "$150k Rev" },
          { id: "cto", label: "VP Engineering", subtitle: "Data & Platform", kind: "actor", status: "healthy", metricText: "99.94% SLA" },
          { id: "sales", label: "Head of Sales", subtitle: "Enterprise + Retail", kind: "actor", status: "healthy", metricText: "$105k" },
        ],
        edges: [
          { id: "e1", fromId: "ceo", toId: "cfo", label: "Finance" },
          { id: "e2", fromId: "ceo", toId: "cto", label: "Platform" },
          { id: "e3", fromId: "ceo", toId: "sales", label: "Growth" },
        ],
      };
    case "swimlane":
      return {
        diagramId,
        kind: "swimlane",
        titleEn: shortTitle,
        titleKm: `លំហូរតាមផ្នែក៖ ${shortTitle}`,
        direction: "LR",
        nodes: [
          { id: "sw1", label: "Collect Invoices", subtitle: "ERP + POS Sync", kind: "source", lane: "Sales Ops", status: "healthy" },
          { id: "sw2", label: "Validate Ledger", subtitle: "Exact decimal check", kind: "process", lane: "Finance", status: "healthy" },
          { id: "sw3", label: "Variance Review", subtitle: "Flag > 5% delta", kind: "decision", lane: "Finance", status: "warning" },
          { id: "sw4", label: "Executive Publish", subtitle: "Board BI Deck", kind: "output", lane: "Leadership", status: "healthy" },
        ],
        edges: [
          { id: "se1", fromId: "sw1", toId: "sw2", label: "Posted" },
          { id: "se2", fromId: "sw2", toId: "sw3", label: "Checked" },
          { id: "se3", fromId: "sw3", toId: "sw4", label: "Approved" },
        ],
      };
    case "value_stream":
      return {
        diagramId,
        kind: "value_stream",
        titleEn: shortTitle,
        titleKm: `ចរន្តតម្លៃ៖ ${shortTitle}`,
        direction: "LR",
        nodes: [
          { id: "vs1", label: "Lead Capture", subtitle: "Inbound + Direct", kind: "source", status: "healthy", metricText: "1.2d" },
          { id: "vs2", label: "Solution Scoping", subtitle: "Pricing & SLA", kind: "process", status: "healthy", metricText: "2.4d" },
          { id: "vs3", label: "Contract Approval", subtitle: "Legal & Finance", kind: "decision", status: "warning", metricText: "3.1d" },
          { id: "vs4", label: "Revenue Realized", subtitle: "Invoice Recognized", kind: "kpi", status: "healthy", metricText: "$150k" },
        ],
        edges: [
          { id: "ve1", fromId: "vs1", toId: "vs2", label: "62% conv" },
          { id: "ve2", fromId: "vs2", toId: "vs3", label: "55% conv" },
          { id: "ve3", fromId: "vs3", toId: "vs4", label: "88% won" },
        ],
      };
    case "decision_tree":
      return {
        diagramId,
        kind: "decision_tree",
        titleEn: shortTitle,
        titleKm: `ដើមឈើសម្រេចចិត្ត៖ ${shortTitle}`,
        direction: "TB",
        nodes: [
          { id: "dt1", label: "Margin >= 25%?", subtitle: "Operating Margin Gate", kind: "decision", status: "healthy", metricText: "26.67%" },
          { id: "dt2", label: "Scale Capacity", subtitle: "Approve expansion budget", kind: "output", status: "healthy", metricText: "+15% Cap" },
          { id: "dt3", label: "Cost Optimization", subtitle: "Audit COGS & OpEx", kind: "process", status: "warning", metricText: "-8% Cost" },
        ],
        edges: [
          { id: "de1", fromId: "dt1", toId: "dt2", label: "Yes (>= 25%)" },
          { id: "de2", fromId: "dt1", toId: "dt3", label: "No (< 25%)", style: "dashed" },
        ],
      };
    case "architecture":
      return {
        diagramId,
        kind: "architecture",
        titleEn: shortTitle,
        titleKm: `ស្ថាបត្យកម្ម៖ ${shortTitle}`,
        direction: "LR",
        nodes: [
          { id: "ar1", label: "Source Systems", subtitle: "Sheets + Invoices", kind: "source", status: "healthy", metricText: "TLS 1.3" },
          { id: "ar2", label: "Analytical Engine", subtitle: "DuckDB + RLS", kind: "service", status: "healthy", metricText: "18ms" },
          { id: "ar3", label: "Audit & Policy Store", subtitle: "PostgreSQL + HMAC", kind: "store", status: "healthy", metricText: "Verified" },
          { id: "ar4", label: "Executive BI View", subtitle: "SVG + Deck Export", kind: "output", status: "healthy", metricText: "CSP Safe" },
        ],
        edges: [
          { id: "ae1", fromId: "ar1", toId: "ar2", label: "Validated" },
          { id: "ae2", fromId: "ar2", toId: "ar3", label: "Audit Log", style: "dashed" },
          { id: "ae3", fromId: "ar2", toId: "ar4", label: "Render" },
        ],
      };
    case "flowchart":
    default:
      return {
        diagramId,
        kind: "flowchart",
        titleEn: shortTitle,
        titleKm: `លំហូរការងារ៖ ${shortTitle}`,
        direction: "LR",
        nodes: [
          { id: "fl1", label: "Data Ingestion", subtitle: "Upload CSV / ERP", kind: "source", status: "healthy" },
          { id: "fl2", label: "Schema Validation", subtitle: "Check Khmer + Types", kind: "process", status: "healthy" },
          { id: "fl3", label: "Anomaly Gate", subtitle: "Variance > 10%?", kind: "decision", status: "warning" },
          { id: "fl4", label: "Dashboard Live", subtitle: "Updated KPIs", kind: "output", status: "healthy" },
        ],
        edges: [
          { id: "fe1", fromId: "fl1", toId: "fl2", label: "Clean" },
          { id: "fe2", fromId: "fl2", toId: "fl3", label: "Pass" },
          { id: "fe3", fromId: "fl3", toId: "fl4", label: "Clear" },
        ],
      };
  }
}

function buildGeneratedChartTile(
  kind: ChartSpec["kind"],
  prompt: string,
  goalValue?: number,
): DashboardCanvasTile {
  const tileId = `tile_ai_${randomUUID().slice(0, 8)}`;
  const titleEn = prompt.trim().slice(0, 64) || `AI ${kind.replace(/_/g, " ")} Visual`;
  const titleKm = `ក្រាហ្វ AI៖ ${titleEn}`;

  if (kind === "waterfall") {
    return {
      tileId,
      title: titleEn,
      titleKm,
      visualType: "waterfall",
      colSpan: 6,
      rowHeight: "md",
      goalValue,
      chartSpec: buildChartSpec({
        chartId: `ch_${tileId}`,
        kind: "waterfall",
        titleEn,
        titleKm,
        categories: ["Gross Revenue", "Returns", "COGS", "OpEx", "Operating Profit"],
        series: [
          {
            seriesId: "wf",
            labelEn: "Cash Bridge",
            labelKm: "លំហូរសាច់ប្រាក់",
            values: [158_000, -8_000, -90_000, -20_000, 40_000],
          },
        ],
      }),
    };
  }

  if (kind === "donut") {
    return {
      tileId,
      title: titleEn,
      titleKm,
      visualType: "donut",
      colSpan: 6,
      rowHeight: "md",
      crossFilterField: "department",
      chartSpec: buildChartSpec({
        chartId: `ch_${tileId}`,
        kind: "donut",
        titleEn,
        titleKm,
        categories: ["Sales", "Services", "Retail"],
        series: [{ seriesId: "mix", labelEn: "Revenue", labelKm: "ចំណូល", values: [80_000, 45_000, 25_000] }],
      }),
    };
  }

  if (kind === "funnel") {
    return {
      tileId,
      title: titleEn,
      titleKm,
      visualType: "funnel",
      colSpan: 6,
      rowHeight: "md",
      chartSpec: buildChartSpec({
        chartId: `ch_${tileId}`,
        kind: "funnel",
        titleEn,
        titleKm,
        unit: "count",
        currency: undefined,
        categories: ["Prospects", "Qualified", "Proposal", "Closed Won"],
        series: [
          { seriesId: "stage", labelEn: "Deals", labelKm: "កិច្ចព្រមព្រៀង", unit: "count", formattedPrefix: "", values: [500, 310, 175, 92] },
        ],
      }),
    };
  }

  if (kind === "heatmap") {
    return {
      tileId,
      title: titleEn,
      titleKm,
      visualType: "heatmap",
      colSpan: 6,
      rowHeight: "md",
      crossFilterField: "department",
      chartSpec: buildChartSpec({
        chartId: `ch_${tileId}`,
        kind: "heatmap",
        titleEn,
        titleKm,
        unit: "score",
        currency: undefined,
        categories: ["Sales", "Services", "Retail"],
        series: [
          { seriesId: "m1", labelEn: "Sep", labelKm: "កញ្ញា", unit: "score", formattedPrefix: "", values: [82, 88, 75] },
          { seriesId: "m2", labelEn: "Oct", labelKm: "តុលា", unit: "score", formattedPrefix: "", values: [86, 91, 79] },
          { seriesId: "m3", labelEn: "Nov", labelKm: "វិច្ឆិកា", unit: "score", formattedPrefix: "", values: [94, 96, 85] },
        ],
      }),
    };
  }

  if (kind === "scatter") {
    return {
      tileId,
      title: titleEn,
      titleKm,
      visualType: "scatter",
      colSpan: 6,
      rowHeight: "md",
      crossFilterField: "department",
      goalValue,
      chartSpec: buildChartSpec({
        chartId: `ch_${tileId}`,
        kind: "scatter",
        titleEn,
        titleKm,
        categories: ["Sales", "Services", "Retail"],
        series: [
          { seriesId: "rev", labelEn: "Net Sales", labelKm: "ចំណូល", values: [80_000, 45_000, 25_000] },
          { seriesId: "profit", labelEn: "Profit", labelKm: "ប្រាក់ចំណេញ", values: [20_000, 15_000, 5_000] },
        ],
      }),
    };
  }

  if (kind === "area" || kind === "line") {
    return {
      tileId,
      title: titleEn,
      titleKm,
      visualType: kind,
      colSpan: 6,
      rowHeight: "md",
      goalValue,
      chartSpec: buildChartSpec({
        chartId: `ch_${tileId}`,
        kind,
        titleEn,
        titleKm,
        categories: ["Jul", "Aug", "Sep", "Oct", "Nov"],
        series: [
          { seriesId: "rev", labelEn: "Net Sales", labelKm: "ចំណូល", values: [108_000, 114_000, 121_000, 125_000, 150_000] },
          { seriesId: "budget", labelEn: "Plan", labelKm: "ផែនការ", classification: "budget", values: [105_000, 110_000, 118_000, 122_000, 140_000] },
        ],
      }),
    };
  }

  if (kind === "combo") {
    return {
      tileId,
      title: titleEn,
      titleKm,
      visualType: "combo",
      colSpan: 8,
      rowHeight: "md",
      crossFilterField: "department",
      goalValue,
      chartSpec: buildChartSpec({
        chartId: `ch_${tileId}`,
        kind: "combo",
        titleEn,
        titleKm,
        categories: ["Sales", "Services", "Retail"],
        series: [
          { seriesId: "rev", labelEn: "Net Sales", labelKm: "ចំណូល", values: [80_000, 45_000, 25_000] },
          { seriesId: "margin", labelEn: "Operating Margin %", labelKm: "អត្រាចំណេញ %", unit: "percent", values: [25.0, 33.3, 20.0] },
        ],
      }),
    };
  }

  const normalizedVisualType: DashboardVisualType = kind === "stacked_bar" ? "stacked_bar" : "bar";
  return {
    tileId,
    title: titleEn,
    titleKm,
    visualType: normalizedVisualType,
    colSpan: 6,
    rowHeight: "md",
    crossFilterField: "department",
    goalValue,
    chartSpec: buildChartSpec({
      chartId: `ch_${tileId}`,
      kind: kind === "stacked_bar" ? "stacked_bar" : "bar",
      titleEn,
      titleKm,
      categories: ["Sales", "Services", "Retail"],
      series: [
        { seriesId: "actual", labelEn: "Actual", labelKm: "លទ្ធផលពិត", values: [80_000, 45_000, 25_000] },
        { seriesId: "budget", labelEn: "Budget", labelKm: "ថវិកា", classification: "budget", values: [75_000, 40_000, 25_000] },
      ],
    }),
  };
}

export function planDashboardGeneration(params: {
  actor: ActorContext;
  dashboard: InteractiveDashboardDocument;
  prompt: string;
  inputLanguage?: "en" | "km";
}): DashboardAiProposal {
  const prompt = params.prompt.trim();
  if (!prompt) {
    throw new IntelligenceEngineError(400, "EMPTY_PROMPT", "AI dashboard prompt cannot be empty.");
  }

  const safety = scanForUnsafeAnalyticalInput(prompt);
  if (!safety.safe) {
    throw new IntelligenceEngineError(400, "PROMPT_INJECTION_BLOCKED", safety.reasons.join(" "));
  }

  const inputLanguage = detectPromptLanguage(prompt, params.inputLanguage);
  const norm = prompt.normalize("NFC").toLowerCase();
  const goalMatch = norm.match(/(?:goal|target|គោលដៅ)\s*[:=]?\s*(\d+(?:\.\d+)?)/i);
  const goalValue = goalMatch ? Number(goalMatch[1]) : undefined;

  const diagramKind = detectDiagramKind(norm);
  const chartKind = detectChartKind(norm);

  const addedTiles: DashboardCanvasTile[] = [];
  const updatedTiles: DashboardCanvasTile[] = [];
  let actionSummary = "";
  let narrativeSummary = "";

  if (diagramKind) {
    const diagramSpec = buildGeneratedDiagramSpec(diagramKind, prompt);
    const tileId = `tile_diag_${randomUUID().slice(0, 8)}`;
    addedTiles.push({
      tileId,
      title: inputLanguage === "km" ? diagramSpec.titleKm : diagramSpec.titleEn,
      titleKm: diagramSpec.titleKm,
      visualType: "diagram",
      colSpan: 12,
      rowHeight: "lg",
      diagramSpec,
    });
    actionSummary =
      inputLanguage === "km"
        ? `បន្ថែមដ្យាក្រាម ${diagramKind} ដែលមាន ${diagramSpec.nodes.length} ចំណុច`
        : `Add ${diagramKind.replace(/_/g, " ")} diagram with ${diagramSpec.nodes.length} nodes and ${diagramSpec.edges.length} edges`;
    narrativeSummary =
      inputLanguage === "km"
        ? `សំណើ AI បានរៀបចំដ្យាក្រាម ${diagramKind} ដោយស្វ័យប្រវត្តិ រង់ចាំការអនុម័ត។`
        : `Generated a structured ${diagramKind.replace(/_/g, " ")} diagram ready for review and one-click approval.`;
  } else if (chartKind === "kpi_card") {
    const tileId = `tile_kpi_${randomUUID().slice(0, 8)}`;
    addedTiles.push({
      tileId,
      title: prompt.slice(0, 48),
      titleKm: `សូចនាករ៖ ${prompt.slice(0, 40)}`,
      visualType: "kpi_card",
      colSpan: 4,
      rowHeight: "sm",
      goalValue,
      kpiConfig: {
        value: "$40,000.00",
        delta: "+20.00% MoM",
        deltaPositive: true,
        sparkline: [24000, 27000, 31000, 34000, 36000, 40000],
        goalLabel: goalValue ? `Goal: $${goalValue.toLocaleString("en-US")}` : "Goal: $38,000",
        metricRef: "FIN-OPERATING-PROFIT",
      },
    });
    actionSummary = inputLanguage === "km" ? "បន្ថែមផ្ទាំងសូចនាករ KPI ថ្មី" : "Add governed KPI summary card";
    narrativeSummary = "Prepared a KPI card bound to verified operating metrics.";
  } else if (chartKind === "table") {
    const tileId = `tile_tbl_${randomUUID().slice(0, 8)}`;
    addedTiles.push({
      tileId,
      title: prompt.slice(0, 48),
      titleKm: `តារាង៖ ${prompt.slice(0, 40)}`,
      visualType: "table",
      colSpan: 12,
      rowHeight: "sm",
      crossFilterField: "department",
      tableConfig: {
        columns: ["Department", "Net Sales", "COGS", "OpEx", "Operating Profit", "Budget Variance"],
        rows: [
          ["Sales", "$80,000.00", "$50,000.00", "$10,000.00", "$20,000.00", "+$5,000.00"],
          ["Services", "$45,000.00", "$25,000.00", "$5,000.00", "$15,000.00", "+$5,000.00"],
          ["Retail", "$25,000.00", "$15,000.00", "$5,000.00", "$5,000.00", "$0.00"],
        ],
        categoryColumnIndex: 0,
      },
    });
    actionSummary = inputLanguage === "km" ? "បន្ថែមតារាងវិភាគហិរញ្ញវត្ថុ" : "Add cross-filterable financial ledger table";
    narrativeSummary = "Generated a bilingual cross-filterable departmental table.";
  } else {
    const chosenChart: ChartSpec["kind"] = chartKind ?? "combo";
    const tile = buildGeneratedChartTile(chosenChart, prompt, goalValue);
    addedTiles.push(tile);
    actionSummary =
      inputLanguage === "km"
        ? `បង្កើតក្រាហ្វ ${chosenChart} (${tile.title})`
        : `Add ${chosenChart.replace(/_/g, " ")} chart tile '${tile.title}'`;
    narrativeSummary =
      inputLanguage === "km"
        ? `បានរៀបចំក្រាហ្វ ${chosenChart} ដែលភ្ជាប់ជាមួយតម្រងឆ្លងកាត់ និងទិន្នន័យហិរញ្ញវត្ថុ។`
        : `Prepared a ${chosenChart.replace(/_/g, " ")} visualization with cross-filtering support${goalValue !== undefined ? ` and goal reference ${goalValue}` : ""}.`;
  }

  const proposal: DashboardAiProposal = {
    proposalId: `dprop_${randomUUID().slice(0, 10)}`,
    dashboardId: params.dashboard.dashboardId,
    expectedRevision: params.dashboard.revision,
    prompt,
    inputLanguage,
    actionSummary,
    addedTiles,
    updatedTiles,
    narrativeSummary,
    requiresApproval: true,
    source: "typed_ai",
    createdAt: new Date().toISOString(),
  };
  proposal.proposalSignature = signDashboardProposal(params.actor, proposal);
  return proposal;
}

export function applyDashboardProposal(params: {
  actor: ActorContext;
  dashboard: InteractiveDashboardDocument;
  proposal: DashboardAiProposal;
  approved: boolean;
}): InteractiveDashboardDocument {
  if (!params.approved) {
    throw new IntelligenceEngineError(
      400,
      "APPROVAL_REQUIRED",
      "Dashboard AI proposals require explicit user approval before applying.",
    );
  }
  if (!verifyDashboardProposalSignature(params.actor, params.proposal)) {
    throw new IntelligenceEngineError(
      403,
      "INVALID_PROPOSAL_SIGNATURE",
      "Dashboard AI proposal signature is missing, expired, or does not match the signed plan.",
    );
  }
  if (params.proposal.dashboardId !== params.dashboard.dashboardId) {
    throw new IntelligenceEngineError(
      400,
      "PROPOSAL_DASHBOARD_MISMATCH",
      "Proposal does not match the target dashboard.",
    );
  }
  if (params.proposal.expectedRevision !== params.dashboard.revision) {
    throw new IntelligenceEngineError(
      409,
      "REVISION_CONFLICT",
      `Dashboard modified concurrently (expected rev ${params.proposal.expectedRevision}, current rev ${params.dashboard.revision}).`,
    );
  }

  const updatedById = new Map(params.proposal.updatedTiles.map((t) => [t.tileId, structuredClone(t)]));
  const nextTiles = params.dashboard.tiles.map((t) => updatedById.get(t.tileId) ?? structuredClone(t));
  const existingIds = new Set(nextTiles.map((t) => t.tileId));

  for (const added of params.proposal.addedTiles) {
    const clone = structuredClone(added);
    if (existingIds.has(clone.tileId)) {
      clone.tileId = `${clone.tileId}_${randomUUID().slice(0, 4)}`;
    }
    existingIds.add(clone.tileId);
    nextTiles.push(clone);
  }

  const nextDoc: InteractiveDashboardDocument = {
    ...structuredClone(params.dashboard),
    revision: params.dashboard.revision + 1,
    tiles: nextTiles,
    updatedAt: new Date().toISOString(),
  };
  nextDoc.insights = generateDashboardNarrativeInsights(nextDoc, nextDoc.activeFilters);
  return nextDoc;
}
