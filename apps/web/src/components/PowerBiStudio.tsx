import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ChartSpec,
  DashboardActiveFilters,
  DashboardAiProposal,
  DashboardCanvasTile,
  DashboardDiagramEdge,
  DashboardDiagramKind,
  DashboardDiagramNode,
  DashboardDiagramNodeKind,
  DashboardDiagramNodeStatus,
  DashboardDiagramSpec,
  DashboardNarrativeInsight,
  DashboardVisualType,
  InteractiveDashboardDocument,
  WorkspaceRole,
} from "@ai-office-suite/shared-contracts";
import { formatApiErrorMessage, safeReadJson } from "../lib/apiClient.ts";
import { svgToDataUri } from "../lib/svgDataUri.ts";

export { svgToDataUri };

export interface PowerBiStudioProps {
  readOnly: boolean;
  effectiveRole: WorkspaceRole;
  apiHeaders: Record<string, string>;
  onUnauthorized?: () => void;
  onStatusMessage?: (message: string) => void;
  onPresentationUpdated?: (presentationId: string) => void;
  themeMode?: "dark" | "light";
}

interface DashboardSummaryItem {
  dashboardId: string;
  title: string;
  titleKm?: string;
  description?: string;
  revision: number;
  themeMode: "auto" | "dark" | "light";
  tileCount: number;
  activeFilters: DashboardActiveFilters;
}

interface TemplateOption {
  templateId: string;
  title: string;
  titleKm: string;
  description: string;
  category: string;
}

interface DeckOption {
  presentationId: string;
  title: string;
  revision: number;
}

interface EvaluatedTilePayload {
  tileId: string;
  title: string;
  titleKm?: string;
  visualType: DashboardVisualType;
  colSpan: 4 | 6 | 8 | 12;
  rowHeight?: "sm" | "md" | "lg";
  svg?: string;
  kpi?: {
    value: string;
    delta?: string;
    deltaPositive?: boolean;
    sparkline?: number[];
    goalLabel?: string;
    metricRef?: string;
  };
  table?: {
    columns: string[];
    rows: string[][];
    categoryColumnIndex?: number;
  };
  categories: string[];
  goalValue?: number;
  paletteId?: string;
  diagramKind?: DashboardDiagramKind;
  nodeCount?: number;
  edgeCount?: number;
}

interface RenderedDashboardPayload {
  dashboard: InteractiveDashboardDocument;
  theme: "dark" | "light";
  appliedFilters: {
    departments: string[];
    region: string;
    currency: "USD" | "KHR";
    language: "en" | "km";
    selectedCategory?: string;
  };
  baseKpis: {
    netSales: string;
    operatingProfit: string;
    operatingMargin: string;
    revenueGrowth: string;
    totalCosts: string;
  };
  evaluatedTiles: EvaluatedTilePayload[];
  insights: DashboardNarrativeInsight[];
  compositeSvg: string;
}

export const POWERBI_VISUAL_TYPE_OPTIONS: ReadonlyArray<{ value: DashboardVisualType; label: string }> = [
  { value: "kpi_card", label: "KPI Card" },
  { value: "bar", label: "Bar Chart" },
  { value: "stacked_bar", label: "Stacked Bar" },
  { value: "line", label: "Line Chart" },
  { value: "area", label: "Area Trend" },
  { value: "donut", label: "Donut Mix" },
  { value: "combo", label: "Combo (Bar + Line)" },
  { value: "waterfall", label: "Waterfall Bridge" },
  { value: "funnel", label: "Conversion Funnel" },
  { value: "scatter", label: "Scatter Plot" },
  { value: "heatmap", label: "Matrix Heatmap" },
  { value: "table", label: "Data Table" },
  { value: "diagram", label: "Diagram Canvas" },
];

export const POWERBI_DIAGRAM_KIND_OPTIONS: ReadonlyArray<{ value: DashboardDiagramKind; label: string }> = [
  { value: "flowchart", label: "Flowchart" },
  { value: "org_chart", label: "Org Chart" },
  { value: "architecture", label: "System Architecture" },
  { value: "swimlane", label: "Cross-Functional Swimlane" },
  { value: "value_stream", label: "Value Stream" },
  { value: "decision_tree", label: "Decision Tree" },
];

const DIAGRAM_NODE_KINDS: readonly DashboardDiagramNodeKind[] = [
  "source",
  "process",
  "store",
  "decision",
  "kpi",
  "actor",
  "service",
  "output",
];

const DIAGRAM_NODE_STATUSES: readonly DashboardDiagramNodeStatus[] = [
  "healthy",
  "warning",
  "critical",
  "neutral",
];

const ALL_DEPARTMENTS = ["Sales", "Services", "Retail"] as const;

const AI_STARTER_PROMPTS = [
  { label: "+ P&L Waterfall", prompt: "Add a P&L waterfall profit bridge chart", language: "en" as const },
  { label: "+ Swimlane Diagram", prompt: "Add a cross-functional approval swimlane diagram", language: "en" as const },
  { label: "+ ស្ថាបត្យកម្ម (KM)", prompt: "បន្ថែមដ្យាក្រាមស្ថាបត្យកម្មប្រព័ន្ធវិភាគទិន្នន័យ", language: "km" as const },
];

function buildSparklineSvg(values: number[], positive: boolean): string {
  if (values.length < 2) return "";
  const w = 140;
  const h = 36;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(1, max - min);
  const stroke = positive ? "#10B981" : "#D97706";
  const points = values
    .map((v, i) => {
      const x = 4 + (i / (values.length - 1)) * (w - 8);
      const y = h - 5 - ((v - min) / span) * (h - 10);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><polyline fill="none" stroke="${stroke}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="${points}"/></svg>`;
}

function triggerBrowserSvgDownload(svgText: string, filename: string): void {
  const blob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function createStarterChartSpec(kind: ChartSpec["kind"], title: string): ChartSpec {
  const chartId = `ch_manual_${Date.now().toString(36)}`;
  const categories =
    kind === "waterfall"
      ? ["Gross Sales", "COGS", "OpEx", "Operating Profit"]
      : kind === "funnel"
        ? ["Leads", "Proposals", "Negotiation", "Won"]
        : ["Sales", "Services", "Retail"];
  const values =
    kind === "waterfall"
      ? [150_000, -90_000, -20_000, 40_000]
      : kind === "funnel"
        ? [420, 260, 145, 88]
        : [80_000, 45_000, 25_000];
  const nowIso = new Date().toISOString();

  const series: ChartSpec["series"] = [
    {
      seriesId: "s_primary",
      labelEn: kind === "waterfall" ? "Cash Impact" : "Primary Metric",
      labelKm: "សូចនាករចម្បង",
      classification: "actual",
      unit: kind === "funnel" ? "count" : "currency",
      currency: kind === "funnel" ? undefined : "USD",
      values: categories.map((cat, idx) => ({
        category: cat,
        value: values[idx] ?? 0,
        formatted: String(values[idx] ?? 0),
        state: "available",
      })),
    },
  ];

  if (kind === "combo" || kind === "stacked_bar" || kind === "heatmap" || kind === "scatter") {
    series.push({
      seriesId: "s_secondary",
      labelEn: kind === "combo" ? "Margin (%)" : "Comparison",
      labelKm: "ប្រៀបធៀប",
      classification: "variance",
      unit: kind === "combo" ? "percent" : "currency",
      values: categories.map((cat, idx) => {
        const val = kind === "combo" ? [25, 33.3, 20][idx] ?? 20 : [75_000, 40_000, 25_000][idx] ?? 20_000;
        return { category: cat, value: val, formatted: String(val), state: "available" };
      }),
    });
  }

  return {
    chartId,
    kind,
    titleEn: title,
    titleKm: title,
    altSummaryEn: `${title} visual`,
    altSummaryKm: title,
    unit: kind === "funnel" ? "count" : "currency",
    currency: kind === "funnel" ? undefined : "USD",
    yAxisStartsAtZero: true,
    categories,
    series,
    binding: {
      datasetId: "ds_manual",
      datasetVersion: 1,
      metricRefs: [],
      reportingPeriod: "2026-11-01..2026-12-01",
      filterContext: { scope: "manual" },
      policyScope: "workspace_default",
      provenanceId: `prov_${chartId}`,
      freshnessTimestamp: nowIso,
      sourceAsOfTimestamp: nowIso,
    },
    themeVersion: 1,
    linkedMetricRefs: [],
  };
}

function createStarterDiagramSpec(kind: DashboardDiagramKind, title: string): DashboardDiagramSpec {
  return {
    diagramId: `diag_${Date.now().toString(36)}`,
    kind,
    titleEn: title,
    titleKm: title,
    direction: kind === "org_chart" || kind === "decision_tree" ? "TB" : "LR",
    nodes: [
      { id: "n1", label: "Data Source", subtitle: "ERP / Spreadsheet", kind: "source", lane: "Inputs", status: "healthy", metricText: "Live" },
      { id: "n2", label: "Validation Gate", subtitle: "Schema & Rules", kind: "decision", lane: "Control", status: "warning", metricText: "Checked" },
      { id: "n3", label: "Executive Output", subtitle: "Dashboard + Deck", kind: "output", lane: "Delivery", status: "healthy", metricText: "Published" },
    ],
    edges: [
      { id: "e1", fromId: "n1", toId: "n2", label: "Feed", style: "solid" },
      { id: "e2", fromId: "n2", toId: "n3", label: "Approve", style: "solid" },
    ],
  };
}

function createStarterTile(visualType: DashboardVisualType): DashboardCanvasTile {
  const tileId = `tile_${visualType}_${Date.now().toString(36)}`;
  const label = POWERBI_VISUAL_TYPE_OPTIONS.find((o) => o.value === visualType)?.label ?? visualType;

  if (visualType === "kpi_card") {
    return {
      tileId,
      title: "Custom KPI Card",
      titleKm: "សូចនាករ KPI",
      visualType,
      colSpan: 4,
      rowHeight: "sm",
      kpiConfig: {
        value: "$150,000.00",
        delta: "+20.00% MoM",
        deltaPositive: true,
        sparkline: [98000, 110000, 121000, 134000, 150000],
        goalLabel: "Goal: $140,000",
      },
      goalValue: 140_000,
    };
  }
  if (visualType === "table") {
    return {
      tileId,
      title: "Custom Ledger Table",
      titleKm: "តារាងទិន្នន័យ",
      visualType,
      colSpan: 12,
      rowHeight: "sm",
      crossFilterField: "department",
      tableConfig: {
        columns: ["Department", "Actual", "Budget", "Variance"],
        rows: [
          ["Sales", "$80,000.00", "$75,000.00", "+$5,000.00"],
          ["Services", "$45,000.00", "$40,000.00", "+$5,000.00"],
          ["Retail", "$25,000.00", "$25,000.00", "$0.00"],
        ],
        categoryColumnIndex: 0,
      },
    };
  }
  if (visualType === "diagram") {
    return {
      tileId,
      title: "Custom Process Diagram",
      titleKm: "ដ្យាក្រាមដំណើរការ",
      visualType,
      colSpan: 12,
      rowHeight: "lg",
      diagramSpec: createStarterDiagramSpec("flowchart", "Custom Process Diagram"),
    };
  }
  return {
    tileId,
    title: `New ${label}`,
    titleKm: label,
    visualType,
    colSpan: visualType === "combo" ? 8 : 6,
    rowHeight: "md",
    crossFilterField: "department",
    chartSpec: createStarterChartSpec(visualType as ChartSpec["kind"], `New ${label}`),
  };
}

export function PowerBiStudio({
  readOnly,
  effectiveRole,
  apiHeaders,
  onUnauthorized,
  onStatusMessage,
  onPresentationUpdated,
  themeMode = "light",
}: PowerBiStudioProps) {
  const [summaries, setSummaries] = useState<DashboardSummaryItem[]>([]);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [decks, setDecks] = useState<DeckOption[]>([]);
  const [targetDeckId, setTargetDeckId] = useState("");
  const [dashboard, setDashboard] = useState<InteractiveDashboardDocument | null>(null);
  const [rendered, setRendered] = useState<RenderedDashboardPayload | null>(null);

  const [selectedTileId, setSelectedTileId] = useState<string>("");
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  // Filters & Cross-filter state
  const [departments, setDepartments] = useState<string[]>([...ALL_DEPARTMENTS]);
  const [region, setRegion] = useState("All Regions");
  const [currency, setCurrency] = useState<"USD" | "KHR">("USD");
  const [language, setLanguage] = useState<"en" | "km">("en");
  const [selectedCategory, setSelectedCategory] = useState<string | undefined>(undefined);
  const [canvasTheme, setCanvasTheme] = useState<"dark" | "light">(themeMode);
  const [showTableOnly, setShowTableOnly] = useState(false);
  const [showAuthoringDrawer, setShowAuthoringDrawer] = useState(false);

  // AI Copilot state
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiLanguage, setAiLanguage] = useState<"en" | "km">("en");
  const [pendingProposal, setPendingProposal] = useState<DashboardAiProposal | null>(null);
  const [isPlanningAi, setIsPlanningAi] = useState(false);
  const [isApplyingAi, setIsApplyingAi] = useState(false);

  // New dashboard / Manual add / Diagram builder state
  const [showNewForm, setShowNewForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newTemplateId, setNewTemplateId] = useState("executive_revenue_command");
  const [addVisualType, setAddVisualType] = useState<DashboardVisualType>("waterfall");
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Diagram builder inputs
  const [newNodeLabel, setNewNodeLabel] = useState("");
  const [newNodeSubtitle, setNewNodeSubtitle] = useState("");
  const [newNodeKind, setNewNodeKind] = useState<DashboardDiagramNodeKind>("process");
  const [newNodeLane, setNewNodeLane] = useState("Operations");
  const [newNodeStatus, setNewNodeStatus] = useState<DashboardDiagramNodeStatus>("healthy");
  const [newNodeMetric, setNewNodeMetric] = useState("");
  const [edgeFromId, setEdgeFromId] = useState("");
  const [edgeToId, setEdgeToId] = useState("");
  const [edgeLabel, setEdgeLabel] = useState("");
  const [edgeStyle, setEdgeStyle] = useState<"solid" | "dashed">("solid");
  const [csvImportDraft, setCsvImportDraft] = useState("");

  const [isLoading, setIsLoading] = useState(true);
  const [isRendering, setIsRendering] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isPushing, setIsPushing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const renderSeqRef = useRef(0);
  const userOverrodeThemeRef = useRef(false);

  const runRender = useCallback(
    async (
      dashboardId: string,
      opts?: {
        departments?: string[];
        region?: string;
        currency?: "USD" | "KHR";
        language?: "en" | "km";
        selectedCategory?: string;
        theme?: "dark" | "light";
      },
      signal?: AbortSignal,
    ) => {
      const seq = ++renderSeqRef.current;
      setIsRendering(true);
      setErrorMsg(null);
      try {
        const res = await fetch(`/api/bi/dashboards/${encodeURIComponent(dashboardId)}/render`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json", ...apiHeaders },
          signal,
          body: JSON.stringify({
            departments: opts?.departments ?? departments,
            region: opts?.region ?? region,
            currency: opts?.currency ?? currency,
            language: opts?.language ?? language,
            selectedCategory: opts && "selectedCategory" in opts ? opts.selectedCategory : selectedCategory,
            theme: opts?.theme ?? canvasTheme,
          }),
        });
        if (seq !== renderSeqRef.current) return;
        if (res.status === 401) {
          onUnauthorized?.();
          return;
        }
        const data = await safeReadJson(res);
        if (!res.ok) {
          setErrorMsg(formatApiErrorMessage(res, data, "Failed to render dashboard"));
          return;
        }
        setRendered(data as unknown as RenderedDashboardPayload);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (seq === renderSeqRef.current) {
          setErrorMsg("Unable to render interactive dashboard.");
        }
      } finally {
        if (seq === renderSeqRef.current) {
          setIsRendering(false);
        }
      }
    },
    [apiHeaders, canvasTheme, currency, departments, language, onUnauthorized, region, selectedCategory],
  );

  const loadDashboardById = useCallback(
    async (dashboardId: string, signal?: AbortSignal) => {
      const res = await fetch(`/api/bi/dashboards/${encodeURIComponent(dashboardId)}`, {
        credentials: "include",
        headers: { ...apiHeaders },
        signal,
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        throw new Error(formatApiErrorMessage(res, data, "Failed to load dashboard"));
      }
      const loaded = data.dashboard as InteractiveDashboardDocument;
      setDashboard(loaded);
      setHasUnsavedChanges(false);
      setConflictMsg(null);
      setPendingProposal(null);
      setConfirmDelete(false);
      setSelectedTileId((prev) =>
        loaded.tiles.some((t) => t.tileId === prev) ? prev : loaded.tiles[0]?.tileId ?? "",
      );
      await runRender(loaded.dashboardId, {
        departments,
        region,
        currency,
        language,
        selectedCategory: undefined,
        theme: canvasTheme,
      }, signal);
    },
    [apiHeaders, canvasTheme, currency, departments, language, onUnauthorized, region, runRender],
  );

  useEffect(() => {
    const controller = new AbortController();
    setIsLoading(true);
    setErrorMsg(null);

    void (async () => {
      try {
        const [dashRes, deckRes] = await Promise.all([
          fetch("/api/bi/dashboards", {
            credentials: "include",
            headers: { ...apiHeaders },
            signal: controller.signal,
          }),
          fetch("/api/presentations", {
            credentials: "include",
            headers: { ...apiHeaders },
            signal: controller.signal,
          }),
        ]);
        if (dashRes.status === 401 || deckRes.status === 401) {
          onUnauthorized?.();
          return;
        }
        const dashData = await safeReadJson(dashRes);
        if (!dashRes.ok) {
          throw new Error(formatApiErrorMessage(dashRes, dashData, "Failed to load dashboards"));
        }
        const list = (dashData.dashboards ?? []) as DashboardSummaryItem[];
        setSummaries(list);
        setTemplates((dashData.templates ?? []) as TemplateOption[]);

        if (deckRes.ok) {
          const deckData = await safeReadJson(deckRes);
          const deckList = (deckData.presentations ?? []) as DeckOption[];
          setDecks(deckList);
          if (deckList[0]) {
            setTargetDeckId(deckList[0].presentationId);
          }
        }

        if (list[0]) {
          await loadDashboardById(list[0].dashboardId, controller.signal);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setErrorMsg(err instanceof Error ? err.message : "Failed to initialize PowerBI Studio.");
      } finally {
        setIsLoading(false);
      }
    })();

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiHeaders, onUnauthorized]);

  const dashboardIdRef = useRef<string | undefined>(undefined);
  dashboardIdRef.current = dashboard?.dashboardId;
  const runRenderRef = useRef(runRender);
  runRenderRef.current = runRender;

  useEffect(() => {
    if (userOverrodeThemeRef.current) return;
    setCanvasTheme((prev) => {
      if (prev === themeMode) return prev;
      if (dashboardIdRef.current) {
        void runRenderRef.current(dashboardIdRef.current, { theme: themeMode });
      }
      return themeMode;
    });
  }, [themeMode]);

  useEffect(() => {
    if (!confirmDelete) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setConfirmDelete(false);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [confirmDelete]);

  const selectedTile = useMemo(
    () => dashboard?.tiles.find((t) => t.tileId === selectedTileId) ?? null,
    [dashboard, selectedTileId],
  );

  const updateSelectedTile = useCallback(
    (updater: (tile: DashboardCanvasTile) => DashboardCanvasTile) => {
      if (!dashboard || !selectedTileId) return;
      setDashboard({
        ...dashboard,
        tiles: dashboard.tiles.map((t) => (t.tileId === selectedTileId ? updater(t) : t)),
      });
      setHasUnsavedChanges(true);
    },
    [dashboard, selectedTileId],
  );

  const handleSaveDashboard = async () => {
    if (!dashboard || readOnly || isSaving) return;
    setIsSaving(true);
    setErrorMsg(null);
    setConflictMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch(`/api/bi/dashboards/${encodeURIComponent(dashboard.dashboardId)}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          expectedRevision: dashboard.revision,
          title: dashboard.title,
          titleKm: dashboard.titleKm,
          description: dashboard.description,
          themeMode: dashboard.themeMode,
          activeFilters: {
            departments,
            region,
            currency,
            language,
            selectedCategory,
          },
          tiles: dashboard.tiles,
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (res.status === 409) {
        setConflictMsg(formatApiErrorMessage(res, data, "Dashboard revision conflict detected."));
        return;
      }
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to save dashboard"));
        return;
      }
      const saved = data.dashboard as InteractiveDashboardDocument;
      setDashboard(saved);
      setHasUnsavedChanges(false);
      setSummaries((prev) =>
        prev.map((s) =>
          s.dashboardId === saved.dashboardId
            ? { ...s, title: saved.title, revision: saved.revision, tileCount: saved.tiles.length }
            : s,
        ),
      );
      await runRender(saved.dashboardId);
      const msg = `Saved '${saved.title}' (Rev ${saved.revision}).`;
      setNoticeMsg(msg);
      onStatusMessage?.(msg);
    } catch {
      setErrorMsg("Unable to save dashboard changes.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleCreateDashboard = async () => {
    if (readOnly) return;
    setErrorMsg(null);
    try {
      const res = await fetch("/api/bi/dashboards", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          title: newTitle.trim() || undefined,
          templateId: newTemplateId,
          themeMode: canvasTheme,
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to create dashboard"));
        return;
      }
      const created = data.dashboard as InteractiveDashboardDocument;
      setSummaries((prev) => [
        {
          dashboardId: created.dashboardId,
          title: created.title,
          titleKm: created.titleKm,
          description: created.description,
          revision: created.revision,
          themeMode: created.themeMode ?? "auto",
          tileCount: created.tiles.length,
          activeFilters: created.activeFilters,
        },
        ...prev,
      ]);
      setDashboard(created);
      setSelectedTileId(created.tiles[0]?.tileId ?? "");
      setShowNewForm(false);
      setNewTitle("");
      await runRender(created.dashboardId);
      setNoticeMsg(`Created dashboard '${created.title}'.`);
    } catch {
      setErrorMsg("Unable to create dashboard.");
    }
  };

  const handleDeleteDashboard = async () => {
    if (!dashboard || readOnly) return;
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/bi/dashboards/${encodeURIComponent(dashboard.dashboardId)}`, {
        method: "DELETE",
        credentials: "include",
        headers: { ...apiHeaders },
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to delete dashboard"));
        return;
      }
      const deletedId = dashboard.dashboardId;
      const remaining = summaries.filter((s) => s.dashboardId !== deletedId);
      setSummaries(remaining);
      setConfirmDelete(false);
      setNoticeMsg(`Deleted dashboard '${dashboard.title}'.`);
      if (remaining[0]) {
        await loadDashboardById(remaining[0].dashboardId);
      } else {
        setDashboard(null);
        setRendered(null);
      }
    } catch {
      setErrorMsg("Unable to delete dashboard.");
    }
  };

  const handlePlanAi = async (promptOverride?: string, langOverride?: "en" | "km") => {
    if (!dashboard || readOnly || isPlanningAi) return;
    const promptText = (promptOverride ?? aiPrompt).trim();
    if (!promptText) return;
    setIsPlanningAi(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch(`/api/bi/dashboards/${encodeURIComponent(dashboard.dashboardId)}/ai/plan`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          prompt: promptText,
          inputLanguage: langOverride ?? aiLanguage,
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "AI dashboard planning failed"));
        return;
      }
      setPendingProposal(data.proposal as DashboardAiProposal);
    } catch {
      setErrorMsg("Unable to generate AI dashboard proposal.");
    } finally {
      setIsPlanningAi(false);
    }
  };

  const handleApplyAi = async () => {
    if (!dashboard || !pendingProposal || readOnly || isApplyingAi) return;
    setIsApplyingAi(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/bi/dashboards/${encodeURIComponent(dashboard.dashboardId)}/ai/apply`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          proposal: pendingProposal,
          approved: true,
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to apply AI proposal"));
        return;
      }
      const updated = data.dashboard as InteractiveDashboardDocument;
      const evalData = data.evaluated as RenderedDashboardPayload | undefined;
      setDashboard(updated);
      setHasUnsavedChanges(false);
      setPendingProposal(null);
      setAiPrompt("");
      if (evalData) {
        setRendered(evalData);
      } else {
        await runRender(updated.dashboardId);
      }
      const lastAdded = updated.tiles[updated.tiles.length - 1];
      if (lastAdded) setSelectedTileId(lastAdded.tileId);
      const msg = `Applied AI visual proposal (Rev ${updated.revision}).`;
      setNoticeMsg(msg);
      onStatusMessage?.(msg);
    } catch {
      setErrorMsg("Unable to apply AI dashboard proposal.");
    } finally {
      setIsApplyingAi(false);
    }
  };

  const handleCrossFilterClick = (category: string) => {
    if (!dashboard) return;
    const nextCat = selectedCategory === category ? undefined : category;
    setSelectedCategory(nextCat);
    void runRender(dashboard.dashboardId, { selectedCategory: nextCat });
  };

  const handleClearCrossFilter = () => {
    if (!dashboard) return;
    setSelectedCategory(undefined);
    void runRender(dashboard.dashboardId, { selectedCategory: undefined });
  };

  const handleExportSvg = async (tileId?: string) => {
    if (!dashboard) return;
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/bi/dashboards/${encodeURIComponent(dashboard.dashboardId)}/export/svg`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          tileId,
          departments,
          region,
          currency,
          language,
          selectedCategory,
          theme: canvasTheme,
          format: "json",
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "SVG export failed"));
        return;
      }
      triggerBrowserSvgDownload(String(data.svg ?? ""), String(data.filename ?? "dashboard.svg"));
      setNoticeMsg(`Downloaded ${String(data.filename ?? "dashboard.svg")}.`);
    } catch {
      setErrorMsg("Unable to export SVG snapshot.");
    }
  };

  const handlePushToDeck = async (tileId?: string) => {
    if (!dashboard || readOnly || isPushing) return;
    setIsPushing(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/bi/dashboards/${encodeURIComponent(dashboard.dashboardId)}/push-to-deck`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          presentationId: targetDeckId || undefined,
          tileId,
          departments,
          region,
          currency,
          language,
          selectedCategory,
          theme: canvasTheme,
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Push to deck failed"));
        return;
      }
      const pres = data.presentation as DeckOption | undefined;
      if (pres) {
        setDecks((prev) =>
          prev.map((d) => (d.presentationId === pres.presentationId ? { ...d, revision: pres.revision } : d)),
        );
        onPresentationUpdated?.(pres.presentationId);
        const msg = `Pushed tile to '${pres.title}' (Rev ${pres.revision}).`;
        setNoticeMsg(msg);
        onStatusMessage?.(msg);
      }
    } catch {
      setErrorMsg("Unable to push dashboard visual to deck.");
    } finally {
      setIsPushing(false);
    }
  };

  const handleAddVisual = () => {
    if (!dashboard || readOnly) return;
    const starter = createStarterTile(addVisualType);
    setDashboard({
      ...dashboard,
      tiles: [...dashboard.tiles, starter],
    });
    setSelectedTileId(starter.tileId);
    setShowAuthoringDrawer(true);
    setHasUnsavedChanges(true);
    setNoticeMsg(`Added '${starter.title}' to draft canvas — customize or Save Dashboard.`);
  };

  const handleRemoveTile = (tileId: string) => {
    if (!dashboard || readOnly) return;
    const remaining = dashboard.tiles.filter((t) => t.tileId !== tileId);
    setDashboard({ ...dashboard, tiles: remaining });
    if (selectedTileId === tileId) {
      setSelectedTileId(remaining[0]?.tileId ?? "");
    }
    setHasUnsavedChanges(true);
  };

  const handleAddDiagramNode = () => {
    if (!selectedTile?.diagramSpec || !newNodeLabel.trim() || readOnly) return;
    const nodeId = `node_${Date.now().toString(36)}`;
    const nextNode: DashboardDiagramNode = {
      id: nodeId,
      label: newNodeLabel.trim(),
      subtitle: newNodeSubtitle.trim() || undefined,
      kind: newNodeKind,
      lane: newNodeLane.trim() || "Operations",
      status: newNodeStatus,
      metricText: newNodeMetric.trim() || undefined,
    };
    updateSelectedTile((tile) => ({
      ...tile,
      diagramSpec: {
        ...tile.diagramSpec!,
        nodes: [...tile.diagramSpec!.nodes, nextNode],
      },
    }));
    setNewNodeLabel("");
    setNewNodeSubtitle("");
    setNewNodeMetric("");
  };

  const handleRemoveDiagramNode = (nodeId: string) => {
    if (!selectedTile?.diagramSpec || readOnly) return;
    updateSelectedTile((tile) => ({
      ...tile,
      diagramSpec: {
        ...tile.diagramSpec!,
        nodes: tile.diagramSpec!.nodes.filter((n) => n.id !== nodeId),
        edges: tile.diagramSpec!.edges.filter((e) => e.fromId !== nodeId && e.toId !== nodeId),
      },
    }));
  };

  const handleAddDiagramEdge = () => {
    if (!selectedTile?.diagramSpec || !edgeFromId || !edgeToId || edgeFromId === edgeToId || readOnly) return;
    const nextEdge: DashboardDiagramEdge = {
      id: `edge_${Date.now().toString(36)}`,
      fromId: edgeFromId,
      toId: edgeToId,
      label: edgeLabel.trim() || undefined,
      style: edgeStyle,
    };
    updateSelectedTile((tile) => ({
      ...tile,
      diagramSpec: {
        ...tile.diagramSpec!,
        edges: [...tile.diagramSpec!.edges, nextEdge],
      },
    }));
    setEdgeLabel("");
  };

  const handleApplyCsvRows = () => {
    if (!selectedTile || !csvImportDraft.trim() || readOnly) return;
    const lines = csvImportDraft
      .trim()
      .split(/\r?\n/)
      .map((l) => l.split(",").map((c) => c.trim()))
      .filter((r) => r.length >= 2);
    if (lines.length === 0) return;

    if (selectedTile.visualType === "table" && selectedTile.tableConfig) {
      const [header, ...body] = lines;
      updateSelectedTile((tile) => ({
        ...tile,
        tableConfig: {
          ...tile.tableConfig!,
          columns: header!,
          rows: body.length > 0 ? body : [header!],
        },
      }));
      return;
    }

    if (selectedTile.chartSpec) {
      const categories = lines.map((r) => r[0]!).filter(Boolean);
      const numericVals = lines.map((r) => {
        const parsed = Number(r[1]);
        return Number.isFinite(parsed) ? parsed : 0;
      });
      updateSelectedTile((tile) => ({
        ...tile,
        chartSpec: {
          ...tile.chartSpec!,
          categories,
          series: tile.chartSpec!.series.map((ser, sIdx) => ({
            ...ser,
            values: categories.map((cat, idx) => {
              const rawVal = sIdx === 0 ? numericVals[idx]! : Number(lines[idx]?.[sIdx + 1] ?? numericVals[idx]!);
              const val = Number.isFinite(rawVal) ? rawVal : 0;
              return { category: cat, value: val, formatted: String(val), state: "available" };
            }),
          })),
        },
      }));
    }
  };

  if (isLoading) {
    return (
      <div className="preview-card studio-panel-shell pbi-studio-loading" role="status">
        <strong>Loading PowerBI Dashboard & Diagram Studio...</strong>
        <span className="muted-text">Initializing ECharts SVG engine, bilingual templates, and diagram topology renderer.</span>
      </div>
    );
  }

  return (
    <section className="studio-workspace-card pbi-studio-shell" aria-label="PowerBI Dashboard & Diagram Studio">
      <header className="studio-header-bar pbi-header-bar">
        <div className="row-actions wrap">
          <h2 className="section-heading pbi-studio-title">
            {language === "km" && dashboard?.titleKm ? dashboard.titleKm : "PowerBI Dashboard & Diagram Studio"}
          </h2>
          <span className="badge badge-ok">Live API · ECharts + Diagram SVG</span>
          {dashboard && <span className="badge badge-neutral">Rev {dashboard.revision}</span>}
          {hasUnsavedChanges && <span className="badge badge-warn">Unsaved Draft</span>}
          {readOnly && <span className="badge badge-readonly">Read-Only ({effectiveRole})</span>}
        </div>

        <div className="row-actions wrap">
          <select
            className="select-control"
            aria-label="Select dashboard"
            value={dashboard?.dashboardId ?? ""}
            onChange={(e) => {
              if (e.target.value) void loadDashboardById(e.target.value);
            }}
          >
            {summaries.map((s) => (
              <option key={s.dashboardId} value={s.dashboardId}>
                {language === "km" && s.titleKm ? s.titleKm : s.title} (Rev {s.revision})
              </option>
            ))}
          </select>

          <button
            type="button"
            className="btn btn-compact"
            aria-pressed={showTableOnly}
            onClick={() => setShowTableOnly((v) => !v)}
          >
            {showTableOnly ? "Show Visuals" : "Accessible Table View"}
          </button>

          <button
            type="button"
            className="btn btn-compact"
            aria-pressed={showAuthoringDrawer}
            onClick={() => setShowAuthoringDrawer((v) => !v)}
          >
            {showAuthoringDrawer ? "Hide Inspector" : "Manual Authoring"}
          </button>

          {!readOnly && (
            <>
              <button
                type="button"
                className="btn btn-compact"
                onClick={() => setShowNewForm((v) => !v)}
              >
                + New Dashboard
              </button>
              <button
                type="button"
                className="btn primary btn-compact"
                disabled={!dashboard || isSaving}
                onClick={() => void handleSaveDashboard()}
              >
                {isSaving ? "Saving..." : "Save Dashboard"}
              </button>
            </>
          )}

          <button
            type="button"
            className="btn btn-compact"
            disabled={!dashboard}
            onClick={() => void handleExportSvg()}
          >
            Download Composite SVG
          </button>
        </div>
      </header>

      {readOnly && (
        <div className="notice-readonly" role="status">
          <strong>Read-Only Role ({effectiveRole}):</strong> Interactive cross-filtering, slicers, and SVG downloads are enabled; AI generation and manual editing are restricted.
        </div>
      )}

      {errorMsg && (
        <div className="banner-error" role="alert">
          {errorMsg}
        </div>
      )}

      {conflictMsg && (
        <div className="notice-readonly pbi-conflict-banner" role="alert">
          <span>{conflictMsg}</span>
          {dashboard && (
            <button
              type="button"
              className="btn btn-compact"
              onClick={() => void loadDashboardById(dashboard.dashboardId)}
            >
              Reload Latest Revision
            </button>
          )}
        </div>
      )}

      {noticeMsg && (
        <div className="preview-card pbi-notice-bar" role="status">
          <span>{noticeMsg}</span>
        </div>
      )}

      {showNewForm && !readOnly && (
        <div className="preview-card pbi-new-dashboard-form">
          <div className="row-actions wrap">
            <label className="field-label">
              Dashboard Title
              <input
                type="text"
                className="input-field"
                placeholder="Q4 Executive BI & Architecture"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
            </label>
            <label className="field-label">
              Starter Template
              <select
                className="select-control"
                aria-label="Starter template"
                value={newTemplateId}
                onChange={(e) => setNewTemplateId(e.target.value)}
              >
                {templates.map((tpl) => (
                  <option key={tpl.templateId} value={tpl.templateId}>
                    {tpl.title}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn primary btn-compact" onClick={() => void handleCreateDashboard()}>
              Create Dashboard
            </button>
            <button type="button" className="btn btn-compact" onClick={() => setShowNewForm(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* AI Copilot Generator Bar */}
      <div className="studio-ai-strip pbi-ai-copilot-bar" aria-label="AI Copilot Dashboard Generator">
        <div className="row-actions wrap">
          <input
            type="text"
            className="input-field pbi-ai-prompt-input"
            aria-label="AI dashboard prompt"
            disabled={readOnly || !dashboard}
            placeholder="Describe a chart or diagram (EN/ខ្មែរ), e.g., 'Add a P&L waterfall bridge' or 'បន្ថែមដ្យាក្រាមស្ថាបត្យកម្ម'..."
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
          />
          <select
            className="select-control"
            aria-label="AI prompt language"
            disabled={readOnly}
            value={aiLanguage}
            onChange={(e) => setAiLanguage(e.target.value as "en" | "km")}
          >
            <option value="en">EN</option>
            <option value="km">ខ្មែរ</option>
          </select>
          <button
            type="button"
            className="btn primary btn-compact"
            disabled={readOnly || isPlanningAi || !dashboard || !aiPrompt.trim()}
            onClick={() => void handlePlanAi()}
          >
            {isPlanningAi ? "Generating Plan..." : "Generate Visual / Diagram"}
          </button>
        </div>

        <div className="row-actions-tight wrap pbi-starter-chips">
          {AI_STARTER_PROMPTS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              className="btn btn-compact pbi-starter-chip"
              disabled={readOnly || isPlanningAi || !dashboard}
              onClick={() => {
                setAiPrompt(chip.prompt);
                setAiLanguage(chip.language);
                void handlePlanAi(chip.prompt, chip.language);
              }}
            >
              {chip.label}
            </button>
          ))}
        </div>

        {pendingProposal && (
          <div className="preview-card pbi-ai-proposal-preview" role="region" aria-label="AI Dashboard Proposal Preview">
            <div className="panel-header-row">
              <strong>AI Proposal Preview: {pendingProposal.actionSummary}</strong>
              <span className="badge badge-warn">Approval Required</span>
            </div>
            <p className="panel-note pbi-khmer-prose">{pendingProposal.narrativeSummary}</p>
            <div className="row-actions wrap">
              <button
                type="button"
                className="btn primary btn-compact"
                disabled={readOnly || isApplyingAi}
                onClick={() => void handleApplyAi()}
              >
                {isApplyingAi ? "Applying..." : "Approve & Apply"}
              </button>
              <button
                type="button"
                className="btn btn-compact"
                disabled={isApplyingAi}
                onClick={() => setPendingProposal(null)}
              >
                Reject
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Interactive Power BI Slicer & Cross-Filter Bar */}
      <div className="preview-card bi-filter-bar pbi-slicer-bar" aria-label="Interactive Dashboard Slicers">
        <div className="row-actions wrap">
          <label className="field-label">
            Region
            <select
              className="select-control"
              aria-label="Region slicer"
              value={region}
              onChange={(e) => {
                const next = e.target.value;
                setRegion(next);
                if (dashboard) void runRender(dashboard.dashboardId, { region: next });
              }}
            >
              <option value="All Regions">All Regions</option>
              <option value="Phnom Penh HQ">Phnom Penh HQ</option>
              <option value="Provincial Branches">Provincial Branches</option>
            </select>
          </label>

          <label className="field-label">
            Currency
            <select
              className="select-control"
              aria-label="Currency slicer"
              value={currency}
              onChange={(e) => {
                const next = e.target.value as "USD" | "KHR";
                setCurrency(next);
                if (dashboard) void runRender(dashboard.dashboardId, { currency: next });
              }}
            >
              <option value="USD">USD ($)</option>
              <option value="KHR">KHR (៛)</option>
            </select>
          </label>

          <label className="field-label">
            Language
            <select
              className="select-control"
              aria-label="Dashboard language"
              value={language}
              onChange={(e) => {
                const next = e.target.value as "en" | "km";
                setLanguage(next);
                if (dashboard) void runRender(dashboard.dashboardId, { language: next });
              }}
            >
              <option value="en">English</option>
              <option value="km">ខ្មែរ (Khmer)</option>
            </select>
          </label>

          <label className="field-label">
            Chart Theme
            <select
              className="select-control"
              aria-label="Chart theme"
              value={canvasTheme}
              onChange={(e) => {
                const next = e.target.value as "dark" | "light";
                userOverrodeThemeRef.current = true;
                setCanvasTheme(next);
                if (dashboard) void runRender(dashboard.dashboardId, { theme: next });
              }}
            >
              <option value="light">Light Crisp</option>
              <option value="dark">Dark Executive</option>
            </select>
          </label>

          <div className="field-label">
            <span>Departments</span>
            <div className="row-actions-tight wrap" role="group" aria-label="Department slicers">
              {ALL_DEPARTMENTS.map((dept) => {
                const checked = departments.includes(dept);
                return (
                  <button
                    key={dept}
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    className={`bi-dept-checkbox ${checked ? "is-checked" : ""}`}
                    onClick={() => {
                      const nextDepts = checked
                        ? departments.filter((d) => d !== dept)
                        : [...departments, dept];
                      setDepartments(nextDepts);
                      if (dashboard) void runRender(dashboard.dashboardId, { departments: nextDepts });
                    }}
                  >
                    <span className="bi-dept-checkbox-box" aria-hidden="true">
                      {checked && (
                        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="3.5 8.5 6.5 11.5 12.5 4.5" />
                        </svg>
                      )}
                    </span>
                    <span>{dept}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {selectedCategory && (
            <div className="row-actions-tight pbi-cross-filter-pill" role="status">
              <span className="badge badge-ok">Cross-Filter: {selectedCategory}</span>
              <button type="button" className="btn btn-compact" onClick={handleClearCrossFilter}>
                Clear Cross-Filter
              </button>
            </div>
          )}
        </div>

        <div className="row-actions wrap">
          <select
            className="select-control"
            aria-label="Target presentation for Push to Deck"
            disabled={readOnly || decks.length === 0}
            value={targetDeckId}
            onChange={(e) => setTargetDeckId(e.target.value)}
          >
            {decks.map((d) => (
              <option key={d.presentationId} value={d.presentationId}>
                {d.title} (Rev {d.revision})
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-compact"
            disabled={readOnly || isPushing || !dashboard || decks.length === 0}
            onClick={() => void handlePushToDeck(selectedTile?.tileId)}
          >
            {isPushing ? "Pushing..." : "Push Visual to Deck"}
          </button>

          {!readOnly && dashboard && (
            <>
              <select
                className="select-control"
                aria-label="Select visual type to add"
                value={addVisualType}
                onChange={(e) => setAddVisualType(e.target.value as DashboardVisualType)}
              >
                {POWERBI_VISUAL_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <button type="button" className="btn btn-compact" onClick={handleAddVisual}>
                + Add Visual
              </button>
              {!confirmDelete ? (
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={() => setConfirmDelete(true)}
                >
                  Delete Dashboard
                </button>
              ) : (
                <div className="row-actions-tight" role="group" aria-label="Confirm dashboard deletion">
                  <button
                    type="button"
                    className="btn btn-compact pbi-danger-btn"
                    onClick={() => void handleDeleteDashboard()}
                  >
                    Confirm Delete
                  </button>
                  <button
                    type="button"
                    className="btn btn-compact"
                    onClick={() => setConfirmDelete(false)}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Explanative Narrative Insights Cards */}
      {rendered && rendered.insights.length > 0 && (
        <div className="pbi-insights-grid" aria-label="Explanative Narrative Insights">
          {rendered.insights.map((ins) => (
            <article key={ins.insightId} className={`preview-card pbi-insight-card pbi-insight-${ins.severity}`}>
              <div className="panel-header-row">
                <strong className="pbi-khmer-heading">{ins.title}</strong>
                <span
                  className={
                    ins.severity === "positive"
                      ? "badge badge-ok"
                      : ins.severity === "warning"
                        ? "badge badge-warn"
                        : "badge badge-neutral"
                  }
                >
                  {ins.metricRef ?? ins.severity.toUpperCase()}
                </span>
              </div>
              <p className="panel-note pbi-khmer-prose">{ins.summary}</p>
            </article>
          ))}
        </div>
      )}

      {/* Main Split: Bento Visual Canvas + Manual Authoring / Diagram Builder */}
      <div className={showAuthoringDrawer ? "pbi-workspace-split is-inspector-open" : "pbi-workspace-split"}>
        <div
          className="pbi-bento-canvas"
          data-authoring-clarity="true"
          data-cursor-ignore="true"
          aria-busy={isRendering}
        >
          {rendered?.evaluatedTiles.map((tile) => {
            const rawTile = dashboard?.tiles.find((t) => t.tileId === tile.tileId);
            const isSelected = tile.tileId === selectedTileId;
            return (
              <article
                key={tile.tileId}
                className={`preview-card pbi-tile pbi-span-${tile.colSpan}${isSelected ? " is-selected" : ""}`}
              >
                <div className="panel-header-row pbi-tile-header">
                  <button
                    type="button"
                    className="btn btn-compact pbi-tile-select-btn"
                    aria-pressed={isSelected}
                    onClick={() => setSelectedTileId(tile.tileId)}
                  >
                    <strong className="pbi-khmer-heading">{tile.title}</strong>
                  </button>
                  <div className="row-actions-tight">
                    <span className="badge badge-neutral">{tile.visualType}</span>
                    {tile.svg && (
                      <button
                        type="button"
                        className="btn btn-compact"
                        aria-label={`Export ${tile.title} SVG`}
                        onClick={() => void handleExportSvg(tile.tileId)}
                      >
                        SVG
                      </button>
                    )}
                    {!readOnly && (
                      <button
                        type="button"
                        className="btn btn-compact"
                        aria-label={`Edit ${tile.title}`}
                        onClick={() => {
                          setSelectedTileId(tile.tileId);
                          setShowAuthoringDrawer(true);
                        }}
                      >
                        Edit
                      </button>
                    )}
                    {!readOnly && (
                      <button
                        type="button"
                        className="btn btn-compact"
                        aria-label={`Remove ${tile.title}`}
                        onClick={() => handleRemoveTile(tile.tileId)}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                {tile.visualType === "kpi_card" && tile.kpi && (
                  <div className="pbi-kpi-body">
                    <div className="pbi-kpi-value">{tile.kpi.value}</div>
                    <div className="row-actions-tight wrap">
                      {tile.kpi.delta && (
                        <span className={tile.kpi.deltaPositive ? "badge badge-ok" : "badge badge-warn"}>
                          {tile.kpi.delta}
                        </span>
                      )}
                      {tile.kpi.goalLabel && <span className="meta-caption">{tile.kpi.goalLabel}</span>}
                    </div>
                    {tile.kpi.sparkline && tile.kpi.sparkline.length >= 2 && (
                      <img
                        src={svgToDataUri(buildSparklineSvg(tile.kpi.sparkline, Boolean(tile.kpi.deltaPositive)))}
                        alt={`${tile.title} trend sparkline`}
                        className="pbi-kpi-sparkline-img"
                      />
                    )}
                  </div>
                )}

                {tile.visualType === "table" && tile.table && (
                  <div className="bi-table-wrap">
                    <table className="bi-data-table">
                      <thead>
                        <tr>
                          {tile.table.columns.map((col) => (
                            <th key={col} scope="col">
                              {col}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {tile.table.rows.length === 0 ? (
                          <tr>
                            <td colSpan={Math.max(1, tile.table.columns.length)}>
                              No rows match the active slicer or cross-filter.
                            </td>
                          </tr>
                        ) : (
                          tile.table.rows.map((row, rIdx) => {
                            const rowCategory = row[tile.table?.categoryColumnIndex ?? 0] ?? "";
                            const isRowFiltered =
                              Boolean(selectedCategory) &&
                              rowCategory.toLowerCase() === selectedCategory?.toLowerCase();
                            return (
                              <tr
                                key={rIdx}
                                className={isRowFiltered ? "pbi-row-active" : undefined}
                              >
                                {row.map((cell, cIdx) => (
                                  <td key={cIdx}>
                                    {cIdx === (tile.table?.categoryColumnIndex ?? 0) && rowCategory ? (
                                      <button
                                        type="button"
                                        className="btn btn-compact pbi-table-filter-btn"
                                        aria-pressed={isRowFiltered}
                                        onClick={() => handleCrossFilterClick(rowCategory)}
                                      >
                                        {cell}
                                      </button>
                                    ) : (
                                      cell
                                    )}
                                  </td>
                                ))}
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                )}

                {tile.visualType !== "kpi_card" && tile.visualType !== "table" && (
                  <>
                    {!showTableOnly && tile.svg ? (
                      <img
                        src={svgToDataUri(tile.svg)}
                        alt={`${tile.title} ${tile.visualType} visual`}
                        className="bi-chart-img pbi-visual-img"
                      />
                    ) : rawTile?.chartSpec ? (
                      <div className="bi-table-wrap">
                        <table className="bi-data-table">
                          <thead>
                            <tr>
                              <th scope="col">Category</th>
                              {rawTile.chartSpec.series.map((s) => (
                                <th key={s.seriesId} scope="col">
                                  {language === "km" ? s.labelKm : s.labelEn}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {rawTile.chartSpec.categories.map((cat, ci) => (
                              <tr key={cat}>
                                <th scope="row">{cat}</th>
                                {rawTile.chartSpec!.series.map((s) => (
                                  <td key={s.seriesId}>
                                    {s.values[ci]?.formatted ?? String(s.values[ci]?.value ?? "—")}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : rawTile?.diagramSpec ? (
                      <div className="bi-table-wrap">
                        <table className="bi-data-table">
                          <thead>
                            <tr>
                              <th scope="col">Node</th>
                              <th scope="col">Kind</th>
                              <th scope="col">Lane</th>
                              <th scope="col">Status</th>
                            </tr>
                          </thead>
                          <tbody>
                            {rawTile.diagramSpec.nodes.map((n) => (
                              <tr key={n.id}>
                                <td>{n.label}</td>
                                <td>{n.kind ?? "process"}</td>
                                <td>{n.lane ?? "—"}</td>
                                <td>{n.status ?? "neutral"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : null}

                    {tile.visualType !== "diagram" && tile.categories.length > 0 && (
                      <div className="row-actions-tight wrap pbi-category-pills" role="group" aria-label={`Cross-filter by ${tile.title}`}>
                        {tile.categories.map((cat) => {
                          const active = selectedCategory?.toLowerCase() === cat.toLowerCase();
                          return (
                            <button
                              key={cat}
                              type="button"
                              className={active ? "btn primary btn-compact pbi-cat-pill" : "btn btn-compact pbi-cat-pill"}
                              aria-pressed={active}
                              onClick={() => handleCrossFilterClick(cat)}
                            >
                              {cat}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </article>
            );
          })}
        </div>

        {/* Manual Authoring Visual Inspector & Diagram Builder */}
        {showAuthoringDrawer && selectedTile && (
          <aside
            className="presentation-inspector pbi-inspector-panel"
            aria-label="Visual Inspector"
            data-authoring-clarity="true"
            data-cursor-ignore="true"
          >
            <div className="panel-header-row">
              <strong>Visual Inspector</strong>
              <span className="badge badge-neutral">{selectedTile.tileId}</span>
            </div>

            <label className="field-label">
              Tile Title
              <input
                type="text"
                className="input-field"
                disabled={readOnly}
                value={selectedTile.title}
                onChange={(e) =>
                  updateSelectedTile((tile) => ({
                    ...tile,
                    title: e.target.value,
                    chartSpec: tile.chartSpec ? { ...tile.chartSpec, titleEn: e.target.value } : undefined,
                    diagramSpec: tile.diagramSpec ? { ...tile.diagramSpec, titleEn: e.target.value } : undefined,
                  }))
                }
              />
            </label>

            <label className="field-label">
              Khmer Title (ខ្មែរ)
              <input
                type="text"
                className="input-field pbi-khmer-prose"
                disabled={readOnly}
                value={selectedTile.titleKm ?? ""}
                onChange={(e) =>
                  updateSelectedTile((tile) => ({
                    ...tile,
                    titleKm: e.target.value,
                    chartSpec: tile.chartSpec ? { ...tile.chartSpec, titleKm: e.target.value } : undefined,
                    diagramSpec: tile.diagramSpec ? { ...tile.diagramSpec, titleKm: e.target.value } : undefined,
                  }))
                }
              />
            </label>

            <div className="row-actions wrap">
              <label className="field-label">
                Column Span
                <select
                  className="select-control"
                  aria-label="Tile column span"
                  disabled={readOnly}
                  value={selectedTile.colSpan}
                  onChange={(e) =>
                    updateSelectedTile((tile) => ({
                      ...tile,
                      colSpan: Number(e.target.value) as 4 | 6 | 8 | 12,
                    }))
                  }
                >
                  <option value={4}>4 / 12</option>
                  <option value={6}>6 / 12</option>
                  <option value={8}>8 / 12</option>
                  <option value={12}>12 / 12</option>
                </select>
              </label>

              <label className="field-label">
                Row Height
                <select
                  className="select-control"
                  aria-label="Tile row height"
                  disabled={readOnly}
                  value={selectedTile.rowHeight ?? "md"}
                  onChange={(e) =>
                    updateSelectedTile((tile) => ({
                      ...tile,
                      rowHeight: e.target.value as "sm" | "md" | "lg",
                    }))
                  }
                >
                  <option value="sm">Compact</option>
                  <option value="md">Standard</option>
                  <option value="lg">Tall</option>
                </select>
              </label>
            </div>

            {selectedTile.visualType === "kpi_card" && selectedTile.kpiConfig && (
              <div className="pbi-inspector-section" aria-label="KPI Configuration">
                <label className="field-label">
                  KPI Display Value
                  <input
                    type="text"
                    className="input-field"
                    disabled={readOnly}
                    value={selectedTile.kpiConfig.value}
                    onChange={(e) =>
                      updateSelectedTile((tile) => ({
                        ...tile,
                        kpiConfig: { ...tile.kpiConfig!, value: e.target.value },
                      }))
                    }
                  />
                </label>
                <label className="field-label">
                  Delta / Trend Badge
                  <input
                    type="text"
                    className="input-field"
                    disabled={readOnly}
                    value={selectedTile.kpiConfig.delta ?? ""}
                    onChange={(e) =>
                      updateSelectedTile((tile) => ({
                        ...tile,
                        kpiConfig: { ...tile.kpiConfig!, delta: e.target.value },
                      }))
                    }
                  />
                </label>
                <label className="field-label">
                  Goal Label
                  <input
                    type="text"
                    className="input-field"
                    disabled={readOnly}
                    value={selectedTile.kpiConfig.goalLabel ?? ""}
                    onChange={(e) =>
                      updateSelectedTile((tile) => ({
                        ...tile,
                        kpiConfig: { ...tile.kpiConfig!, goalLabel: e.target.value },
                      }))
                    }
                  />
                </label>
              </div>
            )}

            {selectedTile.visualType === "table" && selectedTile.tableConfig && (
              <div className="pbi-inspector-section" aria-label="Table Data Editor">
                <label className="field-label">
                  Import Table CSV (Header + Rows)
                  <textarea
                    className="input-field"
                    rows={4}
                    disabled={readOnly}
                    placeholder={"Department,Actual,Budget\nSales,80000,75000\nServices,45000,40000"}
                    value={csvImportDraft}
                    onChange={(e) => setCsvImportDraft(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="btn btn-compact"
                  disabled={readOnly || !csvImportDraft.trim()}
                  onClick={handleApplyCsvRows}
                >
                  Apply CSV Table Rows
                </button>
              </div>
            )}

            {selectedTile.visualType !== "kpi_card" &&
              selectedTile.visualType !== "table" &&
              selectedTile.visualType !== "diagram" &&
              selectedTile.chartSpec && (
                <div className="pbi-inspector-section">
                  <label className="field-label">
                    Chart Visual Type
                    <select
                      className="select-control"
                      aria-label="Inspector chart type"
                      disabled={readOnly}
                      value={selectedTile.visualType}
                      onChange={(e) => {
                        const nextType = e.target.value as DashboardVisualType;
                        if (nextType === "diagram" || nextType === "kpi_card" || nextType === "table") return;
                        updateSelectedTile((tile) => ({
                          ...tile,
                          visualType: nextType,
                          chartSpec: tile.chartSpec
                            ? { ...tile.chartSpec, kind: nextType as ChartSpec["kind"] }
                            : undefined,
                        }));
                      }}
                    >
                      {POWERBI_VISUAL_TYPE_OPTIONS.filter(
                        (o) => o.value !== "kpi_card" && o.value !== "table" && o.value !== "diagram",
                      ).map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="field-label">
                    Goal / Reference Line
                    <input
                      type="number"
                      className="input-field"
                      disabled={readOnly}
                      value={selectedTile.goalValue ?? ""}
                      placeholder="e.g. 50000"
                      onChange={(e) =>
                        updateSelectedTile((tile) => ({
                          ...tile,
                          goalValue: e.target.value === "" ? undefined : Number(e.target.value),
                        }))
                      }
                    />
                  </label>

                  <label className="field-label">
                    Color Palette
                    <select
                      className="select-control"
                      disabled={readOnly}
                      value={selectedTile.paletteId ?? "sovereign"}
                      onChange={(e) =>
                        updateSelectedTile((tile) => ({ ...tile, paletteId: e.target.value }))
                      }
                    >
                      <option value="sovereign">Sovereign Cobalt</option>
                      <option value="powerbi_vivid">PowerBI Vivid</option>
                      <option value="emerald_ledger">Emerald Ledger</option>
                      <option value="executive_sunset">Executive Sunset</option>
                    </select>
                  </label>

                  <label className="field-label">
                    Import CSV Rows (Category,Value)
                    <textarea
                      className="input-field"
                      rows={3}
                      disabled={readOnly}
                      placeholder={"Sales,90000\nServices,52000\nRetail,31000"}
                      value={csvImportDraft}
                      onChange={(e) => setCsvImportDraft(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn btn-compact"
                    disabled={readOnly || !csvImportDraft.trim()}
                    onClick={handleApplyCsvRows}
                  >
                    Apply CSV Data
                  </button>
                </div>
              )}

            {selectedTile.visualType === "diagram" && selectedTile.diagramSpec && (
              <div className="pbi-diagram-builder" aria-label="Manual Diagram Builder">
                <div className="row-actions wrap">
                  <label className="field-label">
                    Diagram Kind
                    <select
                      className="select-control"
                      aria-label="Diagram kind"
                      disabled={readOnly}
                      value={selectedTile.diagramSpec.kind}
                      onChange={(e) =>
                        updateSelectedTile((tile) => ({
                          ...tile,
                          diagramSpec: {
                            ...tile.diagramSpec!,
                            kind: e.target.value as DashboardDiagramKind,
                          },
                        }))
                      }
                    >
                      {POWERBI_DIAGRAM_KIND_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="field-label">
                    Layout Direction
                    <select
                      className="select-control"
                      aria-label="Diagram direction"
                      disabled={readOnly}
                      value={selectedTile.diagramSpec.direction ?? "LR"}
                      onChange={(e) =>
                        updateSelectedTile((tile) => ({
                          ...tile,
                          diagramSpec: {
                            ...tile.diagramSpec!,
                            direction: e.target.value as "LR" | "TB",
                          },
                        }))
                      }
                    >
                      <option value="LR">Left to Right (LR)</option>
                      <option value="TB">Top to Bottom (TB)</option>
                    </select>
                  </label>
                </div>

                <strong>Nodes ({selectedTile.diagramSpec.nodes.length})</strong>
                <div className="pbi-diagram-node-list">
                  {selectedTile.diagramSpec.nodes.map((n) => (
                    <div key={n.id} className="preview-card pbi-diagram-node-item">
                      <div className="panel-header-row">
                        <span>{n.label}</span>
                        <button
                          type="button"
                          className="btn btn-compact"
                          disabled={readOnly}
                          onClick={() => handleRemoveDiagramNode(n.id)}
                        >
                          Remove
                        </button>
                      </div>
                      <span className="meta-caption">
                        {n.kind ?? "process"} · {n.lane ?? "General"} · {n.status ?? "healthy"}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="pbi-diagram-add-node">
                  <input
                    type="text"
                    className="input-field"
                    aria-label="New node label"
                    placeholder="Node label..."
                    disabled={readOnly}
                    value={newNodeLabel}
                    onChange={(e) => setNewNodeLabel(e.target.value)}
                  />
                  <input
                    type="text"
                    className="input-field"
                    aria-label="New node subtitle"
                    placeholder="Subtitle / role..."
                    disabled={readOnly}
                    value={newNodeSubtitle}
                    onChange={(e) => setNewNodeSubtitle(e.target.value)}
                  />
                  <div className="row-actions-tight wrap">
                    <select
                      className="select-control"
                      aria-label="New node kind"
                      disabled={readOnly}
                      value={newNodeKind}
                      onChange={(e) => setNewNodeKind(e.target.value as DashboardDiagramNodeKind)}
                    >
                      {DIAGRAM_NODE_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                    <select
                      className="select-control"
                      aria-label="New node status"
                      disabled={readOnly}
                      value={newNodeStatus}
                      onChange={(e) => setNewNodeStatus(e.target.value as DashboardDiagramNodeStatus)}
                    >
                      {DIAGRAM_NODE_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="row-actions-tight wrap">
                    <input
                      type="text"
                      className="input-field"
                      aria-label="New node lane"
                      placeholder="Swimlane..."
                      disabled={readOnly}
                      value={newNodeLane}
                      onChange={(e) => setNewNodeLane(e.target.value)}
                    />
                    <input
                      type="text"
                      className="input-field"
                      aria-label="New node metric"
                      placeholder="Metric pill..."
                      disabled={readOnly}
                      value={newNodeMetric}
                      onChange={(e) => setNewNodeMetric(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn-compact"
                    disabled={readOnly || !newNodeLabel.trim()}
                    onClick={handleAddDiagramNode}
                  >
                    + Add Node
                  </button>
                </div>

                <strong>Edges ({selectedTile.diagramSpec.edges.length})</strong>
                <div className="pbi-diagram-edge-list">
                  {selectedTile.diagramSpec.edges.map((ed) => (
                    <div key={ed.id} className="panel-header-row">
                      <span className="meta-caption">
                        {ed.fromId} → {ed.toId} {ed.label ? `(${ed.label})` : ""}
                      </span>
                      <button
                        type="button"
                        className="btn btn-compact"
                        disabled={readOnly}
                        onClick={() =>
                          updateSelectedTile((tile) => ({
                            ...tile,
                            diagramSpec: {
                              ...tile.diagramSpec!,
                              edges: tile.diagramSpec!.edges.filter((x) => x.id !== ed.id),
                            },
                          }))
                        }
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>

                <div className="pbi-diagram-add-edge">
                  <div className="row-actions-tight wrap">
                    <select
                      className="select-control"
                      aria-label="Edge source node"
                      disabled={readOnly}
                      value={edgeFromId}
                      onChange={(e) => setEdgeFromId(e.target.value)}
                    >
                      <option value="">From node...</option>
                      {selectedTile.diagramSpec.nodes.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.label}
                        </option>
                      ))}
                    </select>
                    <select
                      className="select-control"
                      aria-label="Edge target node"
                      disabled={readOnly}
                      value={edgeToId}
                      onChange={(e) => setEdgeToId(e.target.value)}
                    >
                      <option value="">To node...</option>
                      {selectedTile.diagramSpec.nodes.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="row-actions-tight wrap">
                    <input
                      type="text"
                      className="input-field"
                      aria-label="Edge label"
                      placeholder="Edge label..."
                      disabled={readOnly}
                      value={edgeLabel}
                      onChange={(e) => setEdgeLabel(e.target.value)}
                    />
                    <select
                      className="select-control"
                      aria-label="Edge line style"
                      disabled={readOnly}
                      value={edgeStyle}
                      onChange={(e) => setEdgeStyle(e.target.value as "solid" | "dashed")}
                    >
                      <option value="solid">Solid</option>
                      <option value="dashed">Dashed</option>
                    </select>
                    <button
                      type="button"
                      className="btn btn-compact"
                      disabled={readOnly || !edgeFromId || !edgeToId || edgeFromId === edgeToId}
                      onClick={handleAddDiagramEdge}
                    >
                      + Connect Edge
                    </button>
                  </div>
                </div>
              </div>
            )}
          </aside>
        )}
      </div>
    </section>
  );
}
