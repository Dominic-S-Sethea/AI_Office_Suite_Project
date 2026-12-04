import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import type {
  ExplorerAggregation,
  ExplorerAiQuestionResult,
  ExplorerAnalysisResponse,
  ExplorerChartKind,
  ExplorerDatasetSummary,
  ExplorerFilterOperator,
  ExplorerFilterRule,
  WorkspaceRole,
} from "@ai-office-suite/shared-contracts";
import {
  arrayBufferToBase64,
  formatApiErrorMessage,
  safeReadJson,
} from "../lib/apiClient.ts";
import { svgToDataUri } from "../lib/svgDataUri.ts";
import { handleTabListKeyDown } from "../lib/tabListKeyboard.ts";

interface LocalExplorerFilterRule extends ExplorerFilterRule {
  id: string;
}

const EXPLORER_TAB_IDS = ["pivot", "profile", "correlations", "forecast"] as const;

export interface DataExplorerStudioProps {
  readOnly: boolean;
  effectiveRole: WorkspaceRole;
  apiHeaders: Record<string, string>;
  onUnauthorized?: () => void;
  onStatusMessage?: (message: string) => void;
  onOpenPowerBiDashboard?: () => void;
  themeMode?: "dark" | "light";
}

interface DashboardOption {
  dashboardId: string;
  title: string;
  revision: number;
}

type ExplorerTabId = "pivot" | "profile" | "correlations" | "forecast";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

const AGGREGATION_OPTIONS: ReadonlyArray<{ value: ExplorerAggregation; label: string }> = [
  { value: "sum", label: "Sum" },
  { value: "avg", label: "Average" },
  { value: "count", label: "Count Rows" },
  { value: "median", label: "Median" },
  { value: "min", label: "Minimum" },
  { value: "max", label: "Maximum" },
];

const CHART_KIND_OPTIONS: ReadonlyArray<{ value: ExplorerChartKind; label: string }> = [
  { value: "bar", label: "Bar Chart" },
  { value: "stacked_bar", label: "Stacked Bar (2D Pivot)" },
  { value: "line", label: "Line Trend" },
  { value: "donut", label: "Donut Share" },
  { value: "scatter", label: "Scatter Plot" },
];

const FILTER_OPERATOR_OPTIONS: ReadonlyArray<{ value: ExplorerFilterOperator; label: string }> = [
  { value: "eq", label: "Equals (=)" },
  { value: "neq", label: "Not Equal (≠)" },
  { value: "contains", label: "Contains" },
  { value: "gt", label: "Greater Than (>)" },
  { value: "gte", label: "At Least (≥)" },
  { value: "lt", label: "Less Than (<)" },
  { value: "lte", label: "At Most (≤)" },
  { value: "is_null", label: "Is Empty (Null)" },
  { value: "not_null", label: "Is Not Empty" },
];

const ASK_CHIPS = [
  { label: "Revenue by Region", q: "Show total Revenue_USD by Region", lang: "en" as const },
  { label: "What-If +15% Scenario", q: "What if Revenue_USD +15% by Region?", lang: "en" as const },
  { label: "Pivot Region × Dept", q: "Pivot Profit_USD by Region breakdown Department", lang: "en" as const },
  { label: "និន្នាការប្រាក់ចំណូល (KM)", q: "បង្ហាញនិន្នាការប្រាក់ចំណូលតាមខែ", lang: "km" as const },
];

function stripFilterIds(rules: readonly ExplorerFilterRule[]): ExplorerFilterRule[] {
  return rules.map(({ column, operator, value }) => ({ column, operator, value }));
}

function formatStat(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return val.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export function DataExplorerStudio({
  readOnly,
  effectiveRole,
  apiHeaders,
  onUnauthorized,
  onStatusMessage,
  onOpenPowerBiDashboard,
  themeMode = "dark",
}: DataExplorerStudioProps) {
  const [datasets, setDatasets] = useState<ExplorerDatasetSummary[]>([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState<string>("");
  const [dashboards, setDashboards] = useState<DashboardOption[]>([]);
  const [targetDashboardId, setTargetDashboardId] = useState<string>("");
  const [analysis, setAnalysis] = useState<ExplorerAnalysisResponse | null>(null);

  const [groupBy, setGroupBy] = useState<string>("");
  const [pivotColumn, setPivotColumn] = useState<string>("");
  const [valueColumn, setValueColumn] = useState<string>("");
  const [aggregation, setAggregation] = useState<ExplorerAggregation>("sum");
  const [chartKind, setChartKind] = useState<ExplorerChartKind>("bar");
  const [whatIfPct, setWhatIfPct] = useState<number>(0);
  const [language, setLanguage] = useState<"en" | "km">("en");
  const [filters, setFilters] = useState<LocalExplorerFilterRule[]>([]);

  const [askInput, setAskInput] = useState<string>("");
  const [askExplanation, setAskExplanation] = useState<string | null>(null);
  const [activeSubTab, setActiveSubTab] = useState<ExplorerTabId>("pivot");

  const [isLoading, setIsLoading] = useState(true);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isAsking, setIsAsking] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isSendingDashboard, setIsSendingDashboard] = useState(false);
  const [lastSentDashboardTitle, setLastSentDashboardTitle] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const analyzeSeqRef = useRef(0);
  const filterIdSeqRef = useRef(0);
  const prevThemeModeRef = useRef(themeMode);

  const activeDataset = useMemo(
    () => datasets.find((d) => d.datasetId === selectedDatasetId) ?? analysis?.dataset ?? null,
    [datasets, selectedDatasetId, analysis],
  );

  const runAnalysis = useCallback(
    async (
      datasetId: string,
      opts?: {
        groupBy?: string;
        pivotColumn?: string;
        valueColumn?: string;
        aggregation?: ExplorerAggregation;
        chartKind?: ExplorerChartKind;
        whatIfPct?: number;
        filters?: ExplorerFilterRule[];
        language?: "en" | "km";
        signal?: AbortSignal;
      },
    ) => {
      if (!datasetId) return;
      const seq = ++analyzeSeqRef.current;
      setIsAnalyzing(true);
      setErrorMsg(null);
      try {
        const pct = opts?.whatIfPct ?? whatIfPct;
        const multiplier = Math.round((1 + pct / 100) * 1000) / 1000;
        const bodyPayload = {
          ...(opts?.groupBy !== undefined ? { groupBy: opts.groupBy || undefined } : groupBy ? { groupBy } : {}),
          ...(opts?.pivotColumn !== undefined
            ? { pivotColumn: opts.pivotColumn || undefined }
            : pivotColumn
              ? { pivotColumn }
              : {}),
          ...(opts?.valueColumn !== undefined
            ? { valueColumn: opts.valueColumn || undefined }
            : valueColumn
              ? { valueColumn }
              : {}),
          aggregation: opts?.aggregation ?? aggregation,
          chartKind: opts?.chartKind ?? chartKind,
          filters: stripFilterIds(opts?.filters ?? filters),
          ...(pct !== 0 ? { whatIfMultiplier: multiplier, whatIfLabel: `What-If (${pct > 0 ? "+" : ""}${pct}%)` } : {}),
          language: opts?.language ?? language,
          theme: themeMode,
        };

        const res = await fetch(`/api/analytics/explorer/datasets/${encodeURIComponent(datasetId)}/analyze`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json", ...apiHeaders },
          signal: opts?.signal,
          body: JSON.stringify(bodyPayload),
        });
        if (seq !== analyzeSeqRef.current) return;
        if (res.status === 401) {
          onUnauthorized?.();
          return;
        }
        const data = await safeReadJson(res);
        if (!res.ok) {
          setErrorMsg(formatApiErrorMessage(res, data, "Failed to analyze explorer dataset"));
          return;
        }
        const nextAnalysis = data as unknown as ExplorerAnalysisResponse;
        setAnalysis(nextAnalysis);
        setGroupBy(nextAnalysis.pivot.groupBy);
        setPivotColumn(nextAnalysis.pivot.pivotColumn ?? "");
        setValueColumn(nextAnalysis.pivot.valueColumn);
        setAggregation(nextAnalysis.pivot.aggregation);
        setChartKind(nextAnalysis.pivot.chartKind);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (seq === analyzeSeqRef.current) {
          setErrorMsg("Unable to execute explorer analysis.");
        }
      } finally {
        if (seq === analyzeSeqRef.current) {
          setIsAnalyzing(false);
        }
      }
    },
    [
      aggregation,
      apiHeaders,
      chartKind,
      filters,
      groupBy,
      language,
      onUnauthorized,
      pivotColumn,
      themeMode,
      valueColumn,
      whatIfPct,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    setIsLoading(true);
    setErrorMsg(null);

    void (async () => {
      try {
        const [dsRes, dashRes] = await Promise.all([
          fetch("/api/analytics/explorer/datasets", {
            credentials: "include",
            headers: { ...apiHeaders },
            signal: controller.signal,
          }),
          fetch("/api/bi/dashboards", {
            credentials: "include",
            headers: { ...apiHeaders },
            signal: controller.signal,
          }),
        ]);
        if (dsRes.status === 401 || dashRes.status === 401) {
          onUnauthorized?.();
          return;
        }
        const dsData = await safeReadJson(dsRes);
        if (!dsRes.ok) {
          throw new Error(formatApiErrorMessage(dsRes, dsData, "Failed to load explorer datasets"));
        }
        const dsList = (dsData.datasets ?? []) as ExplorerDatasetSummary[];
        setDatasets(dsList);

        if (dashRes.ok) {
          const dashData = await safeReadJson(dashRes);
          const dashList = (dashData.dashboards ?? []) as DashboardOption[];
          setDashboards(dashList);
        }

        if (dsList[0]) {
          setSelectedDatasetId(dsList[0].datasetId);
          await runAnalysis(dsList[0].datasetId, {
            groupBy: dsList[0].columns.find((c) => c.type !== "numeric")?.name ?? dsList[0].columns[0]?.name,
            pivotColumn: "",
            valueColumn: dsList[0].columns.find((c) => c.type === "numeric")?.name ?? dsList[0].columns[0]?.name,
            aggregation: "sum",
            chartKind: "bar",
            whatIfPct: 0,
            filters: [],
            signal: controller.signal,
          });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setErrorMsg(err instanceof Error ? err.message : "Failed to initialize Data Analysis Explorer.");
      } finally {
        setIsLoading(false);
      }
    })();

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiHeaders]);

  const selectedDatasetIdRef = useRef(selectedDatasetId);
  selectedDatasetIdRef.current = selectedDatasetId;
  const runAnalysisRef = useRef(runAnalysis);
  runAnalysisRef.current = runAnalysis;

  useEffect(() => {
    if (prevThemeModeRef.current === themeMode) return;
    prevThemeModeRef.current = themeMode;
    if (selectedDatasetIdRef.current && !isLoading) {
      void runAnalysisRef.current(selectedDatasetIdRef.current);
    }
  }, [themeMode, isLoading]);

  const handleSelectDataset = async (nextId: string) => {
    setSelectedDatasetId(nextId);
    setAskExplanation(null);
    setNoticeMsg(null);
    setLastSentDashboardTitle(null);
    setFilters([]);
    setWhatIfPct(0);
    const meta = datasets.find((d) => d.datasetId === nextId);
    const firstCat = meta?.columns.find((c) => c.type !== "numeric")?.name ?? meta?.columns[0]?.name;
    const firstNum = meta?.columns.find((c) => c.type === "numeric")?.name ?? meta?.columns[0]?.name;
    await runAnalysis(nextId, {
      groupBy: firstCat,
      pivotColumn: "",
      valueColumn: firstNum,
      aggregation: "sum",
      chartKind: "bar",
      whatIfPct: 0,
      filters: [],
    });
  };

  const handleUploadFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || readOnly) return;

    if (file.size > MAX_UPLOAD_BYTES) {
      setErrorMsg("File exceeds 5 MB upload limit.");
      return;
    }

    setIsUploading(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const lower = file.name.toLowerCase();
      const payload: Record<string, unknown> = { filename: file.name, name: file.name };
      if (lower.endsWith(".xlsx")) {
        const buf = await file.arrayBuffer();
        payload.xlsxBase64 = arrayBufferToBase64(buf);
      } else {
        payload.csvText = await file.text();
      }

      const res = await fetch("/api/analytics/explorer/datasets/upload", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Dataset upload failed"));
        return;
      }
      const uploadedDs = data.dataset as unknown as ExplorerDatasetSummary;
      const uploadedAnalysis = data.analysis as unknown as ExplorerAnalysisResponse;
      setDatasets((prev) => [uploadedDs, ...prev.filter((d) => d.datasetId !== uploadedDs.datasetId)]);
      setSelectedDatasetId(uploadedDs.datasetId);
      setAnalysis(uploadedAnalysis);
      setGroupBy(uploadedAnalysis.pivot.groupBy);
      setPivotColumn(uploadedAnalysis.pivot.pivotColumn ?? "");
      setValueColumn(uploadedAnalysis.pivot.valueColumn);
      setAggregation(uploadedAnalysis.pivot.aggregation);
      setChartKind(uploadedAnalysis.pivot.chartKind);
      setFilters([]);
      setWhatIfPct(0);
      setAskExplanation(null);
      setNoticeMsg(`Loaded '${uploadedDs.name}' (${uploadedDs.rowCount} rows, ${uploadedDs.columnCount} columns).`);
      onStatusMessage?.(`Uploaded explorer dataset '${uploadedDs.name}'.`);
    } catch {
      setErrorMsg("Failed to upload dataset file.");
    } finally {
      setIsUploading(false);
    }
  };

  const handleDeleteDataset = async () => {
    if (!activeDataset || activeDataset.isSample || readOnly) return;
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/analytics/explorer/datasets/${encodeURIComponent(activeDataset.datasetId)}`, {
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
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to delete dataset"));
        return;
      }
      const remaining = datasets.filter((d) => d.datasetId !== activeDataset.datasetId);
      setDatasets(remaining);
      setNoticeMsg(`Deleted '${activeDataset.name}'.`);
      if (remaining[0]) {
        await handleSelectDataset(remaining[0].datasetId);
      } else {
        setAnalysis(null);
        setSelectedDatasetId("");
      }
    } catch {
      setErrorMsg("Unable to delete dataset.");
    }
  };

  const handleAskQuestion = async (promptOverride?: string, langOverride?: "en" | "km", ev?: FormEvent) => {
    ev?.preventDefault();
    const q = (promptOverride ?? askInput).trim();
    if (!q || !selectedDatasetId) return;

    setIsAsking(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/analytics/explorer/datasets/${encodeURIComponent(selectedDatasetId)}/ask`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          question: q,
          inputLanguage: langOverride ?? language,
          theme: themeMode,
          filters: stripFilterIds(filters),
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to interpret analytical question"));
        return;
      }
      const resPayload = data as unknown as ExplorerAiQuestionResult;
      setAnalysis(resPayload.analysis);
      setGroupBy(resPayload.analysis.pivot.groupBy);
      setPivotColumn(resPayload.analysis.pivot.pivotColumn ?? "");
      setValueColumn(resPayload.analysis.pivot.valueColumn);
      setAggregation(resPayload.analysis.pivot.aggregation);
      setChartKind(resPayload.analysis.pivot.chartKind);
      if (resPayload.interpretedRequest.whatIfMultiplier) {
        setWhatIfPct(Math.round((resPayload.interpretedRequest.whatIfMultiplier - 1) * 100));
      } else {
        setWhatIfPct(0);
      }
      setAskExplanation(language === "km" ? resPayload.explanationKm : resPayload.explanationEn);
      if (!promptOverride) setAskInput(q);
    } catch {
      setErrorMsg("Failed to run Ask Data query.");
    } finally {
      setIsAsking(false);
    }
  };

  const handleExportCsv = async () => {
    if (!selectedDatasetId) return;
    setErrorMsg(null);
    try {
      const multiplier = Math.round((1 + whatIfPct / 100) * 1000) / 1000;
      const res = await fetch(`/api/analytics/explorer/datasets/${encodeURIComponent(selectedDatasetId)}/export/csv`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          groupBy: groupBy || undefined,
          pivotColumn: pivotColumn || undefined,
          valueColumn: valueColumn || undefined,
          aggregation,
          chartKind,
          filters: stripFilterIds(filters),
          ...(whatIfPct !== 0 ? { whatIfMultiplier: multiplier } : {}),
          mode: "pivot",
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      if (!res.ok) {
        const data = await safeReadJson(res);
        setErrorMsg(formatApiErrorMessage(res, data, "CSV export failed"));
        return;
      }
      const csvText = await res.text();
      if (typeof URL.createObjectURL === "function") {
        const blob = new Blob([csvText], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${selectedDatasetId}-pivot.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      }
      setNoticeMsg("Exported formula-safe CSV pivot summary.");
      onStatusMessage?.("Exported explorer pivot CSV.");
    } catch {
      setErrorMsg("Unable to export CSV.");
    }
  };

  const handleSendToDashboard = async () => {
    if (!selectedDatasetId || readOnly) return;
    setIsSendingDashboard(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const multiplier = Math.round((1 + whatIfPct / 100) * 1000) / 1000;
      const res = await fetch(
        `/api/analytics/explorer/datasets/${encodeURIComponent(selectedDatasetId)}/send-to-dashboard`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json", ...apiHeaders },
          body: JSON.stringify({
            ...(targetDashboardId ? { dashboardId: targetDashboardId } : {}),
            groupBy: groupBy || undefined,
            pivotColumn: pivotColumn || undefined,
            valueColumn: valueColumn || undefined,
            aggregation,
            chartKind,
            filters: stripFilterIds(filters),
            ...(whatIfPct !== 0
              ? { whatIfMultiplier: multiplier, whatIfLabel: `What-If (${whatIfPct > 0 ? "+" : ""}${whatIfPct}%)` }
              : {}),
            language,
            theme: themeMode,
          }),
        },
      );
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to send visual to Power BI dashboard"));
        return;
      }
      const saved = data.dashboard as { dashboardId: string; title: string; revision: number };
      const modeLabel = data.mode === "appended" ? "Appended tiles to" : "Created dashboard";
      setLastSentDashboardTitle(saved.title);
      setDashboards((prev) => {
        const exists = prev.some((d) => d.dashboardId === saved.dashboardId);
        return exists
          ? prev.map((d) => (d.dashboardId === saved.dashboardId ? { ...d, revision: saved.revision } : d))
          : [{ dashboardId: saved.dashboardId, title: saved.title, revision: saved.revision }, ...prev];
      });
      setNoticeMsg(`${modeLabel} '${saved.title}' (Rev ${saved.revision}).`);
      onStatusMessage?.(`${modeLabel} '${saved.title}' from Data Analysis Explorer.`);
    } catch {
      setErrorMsg("Failed to publish analysis to Power BI Dashboard.");
    } finally {
      setIsSendingDashboard(false);
    }
  };

  if (isLoading && !analysis) {
    return (
      <div
        className="preview-card studio-panel-shell"
        role="status"
        data-authoring-clarity="true"
        data-cursor-ignore="true"
        data-ai-component-id="data-explorer-studio"
      >
        <strong>Loading Data Analysis &amp; Pivot Explorer...</strong>
        <span className="muted-text">Initializing column profiler, descriptive stats, correlations, anomalies, and OLS forecast engine.</span>
      </div>
    );
  }

  const columns = activeDataset?.columns ?? [];
  const numericCols = columns.filter((c) => c.type === "numeric");
  const allColNames = columns.map((c) => c.name);
  const canExport = effectiveRole !== "viewer";

  return (
    <div
      className="dx-studio-shell"
      data-authoring-clarity="true"
      data-cursor-ignore="true"
      data-ai-component-id="data-explorer-studio"
    >
      {/* Top Dataset & Upload Toolbar */}
      <div className="dx-toolbar">
        <div className="dx-toolbar-group">
          <label className="field-label">
            <span>Dataset Source</span>
            <select
              className="select-control"
              aria-label="Select explorer dataset"
              value={selectedDatasetId}
              onChange={(e) => void handleSelectDataset(e.target.value)}
            >
              {datasets.map((ds) => (
                <option key={ds.datasetId} value={ds.datasetId}>
                  {language === "km" && ds.nameKm ? ds.nameKm : ds.name} ({ds.rowCount} rows · {ds.sourceType.toUpperCase()})
                </option>
              ))}
            </select>
          </label>

          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.xlsx"
            hidden
            tabIndex={-1}
            aria-label="Upload CSV or XLSX file"
            onChange={(e) => void handleUploadFile(e)}
          />
          <button
            type="button"
            className="btn dx-action-btn"
            disabled={readOnly || isUploading}
            title={readOnly ? `Read-only role (${effectiveRole}): file upload disabled.` : "Upload CSV or Excel (.xlsx) up to 5 MB"}
            onClick={() => fileInputRef.current?.click()}
          >
            {isUploading ? "Uploading..." : "+ Upload CSV / XLSX"}
          </button>

          {activeDataset && !activeDataset.isSample && (
            <button
              type="button"
              className="btn btn-compact dx-action-btn"
              disabled={readOnly}
              onClick={() => void handleDeleteDataset()}
            >
              Delete Dataset
            </button>
          )}
        </div>

        <div className="dx-toolbar-group">
          <label className="field-label">
            <span>Language</span>
            <select
              className="select-control"
              aria-label="Explorer language"
              value={language}
              onChange={(e) => {
                const nextLang = e.target.value as "en" | "km";
                setLanguage(nextLang);
                if (selectedDatasetId) {
                  void runAnalysis(selectedDatasetId, { language: nextLang });
                }
              }}
            >
              <option value="en">English</option>
              <option value="km">ខ្មែរ (Khmer)</option>
            </select>
          </label>
        </div>
      </div>

      {errorMsg && (
        <div className="banner-error banner-bar" role="alert">
          <span>{errorMsg}</span>
          <button type="button" className="btn btn-compact dx-action-btn" onClick={() => setErrorMsg(null)}>
            Dismiss
          </button>
        </div>
      )}

      {noticeMsg && (
        <div className="dx-notice-bar" role="status">
          <span>{noticeMsg}</span>
          {lastSentDashboardTitle && onOpenPowerBiDashboard && (
            <button
              type="button"
              className="btn primary btn-compact dx-action-btn"
              onClick={onOpenPowerBiDashboard}
            >
              Open in Power BI Studio
            </button>
          )}
        </div>
      )}

      {/* Ask Data Natural Language Query Bar */}
      <form className="dx-ask-bar" onSubmit={(e) => void handleAskQuestion(undefined, undefined, e)}>
        <div className="dx-ask-input-row">
          <input
            type="text"
            className="input-field dx-ask-input"
            aria-label="Ask data in English or Khmer"
            placeholder="Ask your data: e.g. 'What if Revenue_USD +15% by Region?' or 'បង្ហាញនិន្នាការប្រាក់ចំណូលតាមខែ'"
            value={askInput}
            onChange={(e) => setAskInput(e.target.value)}
          />
          <button
            type="submit"
            className="btn primary dx-action-btn"
            disabled={isAsking || !askInput.trim() || !selectedDatasetId}
          >
            {isAsking ? "Analyzing..." : "Ask Data"}
          </button>
        </div>
        <div className="dx-starter-chips">
          {ASK_CHIPS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              className="btn btn-compact dx-chip-btn"
              disabled={isAsking || !selectedDatasetId}
              onClick={() => {
                setAskInput(chip.q);
                void handleAskQuestion(chip.q, chip.lang);
              }}
            >
              {chip.label}
            </button>
          ))}
        </div>
        {askExplanation && <div className="dx-ask-explanation">{askExplanation}</div>}
      </form>

      {/* Interactive Pivot, Filter & What-If Builder */}
      <section className="dx-controls-card" aria-label="Pivot and Scenario Builder">
        <div className="dx-controls-grid">
          <label className="field-label">
            <span>Group By</span>
            <select
              className="select-control"
              aria-label="Group by column"
              value={groupBy}
              onChange={(e) => setGroupBy(e.target.value)}
            >
              {allColNames.map((col) => (
                <option key={col} value={col}>
                  {col}
                </option>
              ))}
            </select>
          </label>

          <label className="field-label">
            <span>Pivot By (2D Split)</span>
            <select
              className="select-control"
              aria-label="Pivot split column"
              value={pivotColumn}
              onChange={(e) => setPivotColumn(e.target.value)}
            >
              <option value="">None (1D Group)</option>
              {allColNames
                .filter((c) => c !== groupBy)
                .map((col) => (
                  <option key={col} value={col}>
                    {col}
                  </option>
                ))}
            </select>
          </label>

          <label className="field-label">
            <span>Value Column</span>
            <select
              className="select-control"
              aria-label="Measure value column"
              value={valueColumn}
              onChange={(e) => setValueColumn(e.target.value)}
            >
              {(numericCols.length > 0 ? numericCols.map((c) => c.name) : allColNames).map((col) => (
                <option key={col} value={col}>
                  {col}
                </option>
              ))}
            </select>
          </label>

          <label className="field-label">
            <span>Aggregation</span>
            <select
              className="select-control"
              aria-label="Aggregation method"
              value={aggregation}
              onChange={(e) => setAggregation(e.target.value as ExplorerAggregation)}
            >
              {AGGREGATION_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="field-label">
            <span>Chart Visual</span>
            <select
              className="select-control"
              aria-label="Chart visual type"
              value={chartKind}
              onChange={(e) => setChartKind(e.target.value as ExplorerChartKind)}
            >
              {CHART_KIND_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="field-label">
            <span>What-If Scenario (%)</span>
            <input
              type="number"
              className="input-field"
              aria-label="What-If adjustment percentage"
              min={-80}
              max={200}
              step={5}
              value={whatIfPct}
              onChange={(e) => setWhatIfPct(Number(e.target.value) || 0)}
            />
          </label>
        </div>

        {/* Dynamic Filters Row */}
        <div className="dx-filters-bar">
          <div className="dx-filters-head">
            <strong>Filters ({filters.length})</strong>
            <button
              type="button"
              className="btn btn-compact dx-action-btn"
              disabled={allColNames.length === 0}
              onClick={() =>
                setFilters((prev) => [
                  ...prev,
                  { id: `flt_${++filterIdSeqRef.current}`, column: allColNames[0]!, operator: "eq", value: "" },
                ])
              }
            >
              + Add Filter
            </button>
          </div>
          {filters.map((rule, idx) => (
            <div key={rule.id} className="dx-filter-row">
              <select
                className="select-control"
                aria-label={`Filter column ${idx + 1}`}
                value={rule.column}
                onChange={(e) =>
                  setFilters((prev) =>
                    prev.map((item, i) => (i === idx ? { ...item, column: e.target.value } : item)),
                  )
                }
              >
                {allColNames.map((col) => (
                  <option key={col} value={col}>
                    {col}
                  </option>
                ))}
              </select>
              <select
                className="select-control"
                aria-label={`Filter operator ${idx + 1}`}
                value={rule.operator}
                onChange={(e) =>
                  setFilters((prev) =>
                    prev.map((item, i) =>
                      i === idx ? { ...item, operator: e.target.value as ExplorerFilterOperator } : item,
                    ),
                  )
                }
              >
                {FILTER_OPERATOR_OPTIONS.map((op) => (
                  <option key={op.value} value={op.value}>
                    {op.label}
                  </option>
                ))}
              </select>
              {rule.operator !== "is_null" && rule.operator !== "not_null" && (
                <input
                  type="text"
                  className="input-field"
                  aria-label={`Filter value ${idx + 1}`}
                  placeholder="Filter value..."
                  value={String(rule.value ?? "")}
                  onChange={(e) =>
                    setFilters((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item)),
                    )
                  }
                />
              )}
              <button
                type="button"
                className="btn btn-compact dx-filter-remove-btn"
                onClick={() => setFilters((prev) => prev.filter((_, i) => i !== idx))}
              >
                Remove
              </button>
            </div>
          ))}

          <div className="dx-run-row">
            <button
              type="button"
              className="btn primary dx-action-btn"
              disabled={isAnalyzing || !selectedDatasetId}
              onClick={() => void runAnalysis(selectedDatasetId)}
            >
              {isAnalyzing ? "Computing..." : "Run Analysis"}
            </button>
            {analysis && (
              <span className="muted-text">
                {analysis.pivot.filteredRowCount} of {analysis.pivot.totalInputRows} rows · Grand Total:{" "}
                <strong>{formatStat(analysis.pivot.grandTotal)}</strong>
                {analysis.pivot.whatIfGrandTotal !== null && (
                  <> · What-If: <strong>{formatStat(analysis.pivot.whatIfGrandTotal)}</strong></>
                )}
              </span>
            )}
          </div>
        </div>
      </section>

      {/* Analysis Views Sub-Tabs */}
      {analysis && (
        <>
          <div
            className="dx-subtabs"
            role="tablist"
            aria-label="Data Explorer Analysis Views"
            onKeyDown={(e) => handleTabListKeyDown(e, EXPLORER_TAB_IDS, activeSubTab, setActiveSubTab)}
          >
            {(
              [
                { id: "pivot", label: "Pivot & Chart" },
                { id: "profile", label: `Column Profile (${analysis.profiles.length})` },
                {
                  id: "correlations",
                  label: `Correlations (${analysis.correlations.length}) & Anomalies (${analysis.anomalies.length})`,
                },
                { id: "forecast", label: "Trend & Forecast" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                id={`dx-tab-${tab.id}`}
                type="button"
                role="tab"
                tabIndex={activeSubTab === tab.id ? 0 : -1}
                aria-selected={activeSubTab === tab.id}
                aria-controls={`dx-tabpanel-${tab.id}`}
                className={`btn btn-compact dx-tab-btn ${activeSubTab === tab.id ? "is-active" : ""}`}
                onClick={() => setActiveSubTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeSubTab === "pivot" && (
            <div
              id="dx-tabpanel-pivot"
              className="dx-panel-stack"
              role="tabpanel"
              aria-labelledby="dx-tab-pivot"
              aria-label="Pivot and Chart View"
            >
              <div className="dx-chart-card">
                <img
                  className="dx-chart-img"
                  src={svgToDataUri(analysis.chartSvg)}
                  alt={language === "km" ? analysis.chartSpec.altSummaryKm : analysis.chartSpec.altSummaryEn}
                />
              </div>

              <div className="dx-insights-grid">
                {analysis.insights.map((ins) => (
                  <article key={ins.insightId} className={`dx-insight-card dx-insight-${ins.severity}`}>
                    <strong className={language === "km" ? "pbi-khmer-heading" : ""}>
                      {language === "km" ? ins.titleKm : ins.title}
                    </strong>
                    <p className={language === "km" ? "pbi-khmer-prose" : ""}>
                      {language === "km" ? ins.summaryKm : ins.summary}
                    </p>
                  </article>
                ))}
              </div>

              <div className="dx-table-scroll">
                <table className="dx-data-table" aria-label="Pivot Summary Table">
                  <thead>
                    <tr>
                      <th scope="col">{analysis.pivot.groupBy}</th>
                      <th scope="col">Rows</th>
                      {analysis.pivot.pivotColumn ? (
                        analysis.pivot.seriesKeys.map((sk) => (
                          <th key={sk} scope="col">
                            {sk}
                          </th>
                        ))
                      ) : (
                        <>
                          <th scope="col">
                            {analysis.pivot.aggregation.toUpperCase()}({analysis.pivot.valueColumn})
                          </th>
                          {analysis.pivot.whatIfMultiplier !== 1 && (
                            <th scope="col">What-If (×{analysis.pivot.whatIfMultiplier})</th>
                          )}
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {analysis.pivot.rows.map((row) => (
                      <tr key={row.groupKey}>
                        <td>{row.groupKey}</td>
                        <td className="dx-num-cell">{row.rowCount}</td>
                        {analysis.pivot.pivotColumn ? (
                          analysis.pivot.seriesKeys.map((sk) => (
                            <td key={sk} className="dx-num-cell">
                              {formatStat(row.seriesValues[sk])}
                            </td>
                          ))
                        ) : (
                          <>
                            <td className="dx-num-cell">{formatStat(row.value)}</td>
                            {analysis.pivot.whatIfMultiplier !== 1 && (
                              <td className="dx-num-cell">{formatStat(row.whatIfValue)}</td>
                            )}
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>
                        <strong>Total / Overall</strong>
                      </td>
                      <td className="dx-num-cell">
                        <strong>{analysis.pivot.filteredRowCount}</strong>
                      </td>
                      {analysis.pivot.pivotColumn ? (
                        <td colSpan={analysis.pivot.seriesKeys.length} className="dx-num-cell">
                          <strong>Overall: {formatStat(analysis.pivot.grandTotal)}</strong>
                        </td>
                      ) : (
                        <>
                          <td className="dx-num-cell">
                            <strong>{formatStat(analysis.pivot.grandTotal)}</strong>
                          </td>
                          {analysis.pivot.whatIfMultiplier !== 1 && (
                            <td className="dx-num-cell">
                              <strong>{formatStat(analysis.pivot.whatIfGrandTotal)}</strong>
                            </td>
                          )}
                        </>
                      )}
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}

          {activeSubTab === "profile" && (
            <div
              id="dx-tabpanel-profile"
              className="dx-table-scroll"
              role="tabpanel"
              aria-labelledby="dx-tab-profile"
              aria-label="Column Profile and Statistics"
            >
              <table className="dx-data-table" aria-label="Column Descriptive Statistics">
                <thead>
                  <tr>
                    <th scope="col">Column</th>
                    <th scope="col">Type</th>
                    <th scope="col">Valid</th>
                    <th scope="col">Null %</th>
                    <th scope="col">Distinct</th>
                    <th scope="col">Mean</th>
                    <th scope="col">Median</th>
                    <th scope="col">Std Dev</th>
                    <th scope="col">P25 / P75</th>
                    <th scope="col">IQR</th>
                    <th scope="col">Outliers</th>
                  </tr>
                </thead>
                <tbody>
                  {analysis.profiles.map((p) => (
                    <tr key={p.name}>
                      <td>
                        <strong>{p.name}</strong>
                      </td>
                      <td>
                        <span className="badge badge-neutral">{p.inferredType}</span>
                      </td>
                      <td className="dx-num-cell">{p.nonNullCount}</td>
                      <td className="dx-num-cell">{p.nullPct}%</td>
                      <td className="dx-num-cell">{p.distinctCount}</td>
                      <td className="dx-num-cell">{formatStat(p.mean)}</td>
                      <td className="dx-num-cell">{formatStat(p.median)}</td>
                      <td className="dx-num-cell">{formatStat(p.sampleStdDev)}</td>
                      <td className="dx-num-cell">
                        {p.p25 !== null && p.p75 !== null ? `${formatStat(p.p25)} / ${formatStat(p.p75)}` : "—"}
                      </td>
                      <td className="dx-num-cell">{formatStat(p.iqr)}</td>
                      <td className="dx-num-cell">{p.outlierCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {activeSubTab === "correlations" && (
            <div
              id="dx-tabpanel-correlations"
              className="dx-panel-stack"
              role="tabpanel"
              aria-labelledby="dx-tab-correlations"
              aria-label="Correlations and Anomalies"
            >
              <h3 className="dx-section-subheading">Pairwise Pearson Correlations</h3>
              {analysis.correlations.length === 0 ? (
                <div className="preview-card">Need at least two numeric columns with 3+ observations to compute correlations.</div>
              ) : (
                <div className="dx-corr-grid">
                  {analysis.correlations.slice(0, 12).map((c) => (
                    <div key={`${c.colA}_${c.colB}`} className="dx-corr-card">
                      <div className="dx-corr-pair">
                        <strong>
                          {c.colA} × {c.colB}
                        </strong>
                        <span className={`badge ${c.strength === "strong" ? "badge-ok" : "badge-neutral"}`}>
                          {c.strength} ({c.direction})
                        </span>
                      </div>
                      <div className="dx-corr-r">r = {c.pearsonR}</div>
                      <div className="muted-text">{c.pairCount} paired observations</div>
                    </div>
                  ))}
                </div>
              )}

              <h3 className="dx-section-subheading">Tukey IQR &amp; Z-Score Anomalies</h3>
              {analysis.anomalies.length === 0 ? (
                <div className="preview-card">No extreme statistical anomalies flagged outside 1.5×IQR fences.</div>
              ) : (
                <div className="dx-table-scroll">
                  <table className="dx-data-table" aria-label="Detected Statistical Anomalies">
                    <thead>
                      <tr>
                        <th scope="col">Row #</th>
                        <th scope="col">Context</th>
                        <th scope="col">Column</th>
                        <th scope="col">Value</th>
                        <th scope="col">Z-Score</th>
                        <th scope="col">Bound</th>
                        <th scope="col">IQR Fence</th>
                      </tr>
                    </thead>
                    <tbody>
                      {analysis.anomalies.map((a, idx) => (
                        <tr key={`${a.rowIndex}_${a.column}_${idx}`}>
                          <td className="dx-num-cell">{a.rowIndex}</td>
                          <td>{a.contextLabel}</td>
                          <td>
                            <strong>{a.column}</strong>
                          </td>
                          <td className="dx-num-cell">{formatStat(a.value)}</td>
                          <td className="dx-num-cell">{a.zScore !== null ? a.zScore : "—"}</td>
                          <td>
                            <span className="badge badge-warn">{a.bound}</span>
                          </td>
                          <td className="dx-num-cell">
                            [{formatStat(a.lowerFence)}, {formatStat(a.upperFence)}]
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeSubTab === "forecast" && (
            <div
              id="dx-tabpanel-forecast"
              className="dx-panel-stack"
              role="tabpanel"
              aria-labelledby="dx-tab-forecast"
              aria-label="Linear Trend and Forecast"
            >
              {!analysis.trend ? (
                <div className="preview-card">
                  Requires at least 3 distinct periods with finite numeric values to compute an OLS trend forecast.
                </div>
              ) : (
                <>
                  <div className="dx-insights-grid">
                    <div className="dx-insight-card">
                      <strong>Trend Direction</strong>
                      <div>{analysis.trend.direction.toUpperCase()} ({analysis.trend.yColumn} over {analysis.trend.xColumn})</div>
                    </div>
                    <div className="dx-insight-card">
                      <strong>OLS Slope &amp; Fit</strong>
                      <div>
                        Slope: {analysis.trend.slope >= 0 ? "+" : ""}
                        {formatStat(analysis.trend.slope)} · R² = {analysis.trend.rSquared}
                      </div>
                    </div>
                    <div className="dx-insight-card">
                      <strong>Residual Std Error</strong>
                      <div>± {formatStat(analysis.trend.standardError)} ({analysis.trend.pointCount} periods)</div>
                    </div>
                  </div>

                  <div className="dx-table-scroll">
                    <table className="dx-data-table" aria-label="OLS Trend and 3-Period Forecast">
                      <thead>
                        <tr>
                          <th scope="col">Period</th>
                          <th scope="col">Type</th>
                          <th scope="col">Actual</th>
                          <th scope="col">Fitted / Predicted</th>
                          <th scope="col">Confidence Band (±1.5×SE)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {analysis.trend.historical.map((h) => (
                          <tr key={h.label}>
                            <td>{h.label}</td>
                            <td>
                              <span className="badge badge-neutral">Actual</span>
                            </td>
                            <td className="dx-num-cell">{formatStat(h.actual)}</td>
                            <td className="dx-num-cell">{formatStat(h.fitted)}</td>
                            <td className="dx-num-cell">—</td>
                          </tr>
                        ))}
                        {analysis.trend.forecast.map((f) => (
                          <tr key={f.label}>
                            <td>
                              <strong>{f.label}</strong>
                            </td>
                            <td>
                              <span className="badge badge-ok">Forecast</span>
                            </td>
                            <td className="dx-num-cell">—</td>
                            <td className="dx-num-cell">
                              <strong>{formatStat(f.predicted)}</strong>
                            </td>
                            <td className="dx-num-cell">
                              [{formatStat(f.lowerBound)}, {formatStat(f.upperBound)}]
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Export & Power BI Handoff Bar */}
          <div className="dx-handoff-bar">
            <button
              type="button"
              className="btn dx-action-btn"
              disabled={!canExport}
              title={canExport ? "Download formula-safe CSV pivot table" : "Viewer role cannot export"}
              onClick={() => void handleExportCsv()}
            >
              Export Safe CSV
            </button>

            <div className="dx-handoff-controls">
              <label className="field-label">
                <span>Target Power BI Dashboard</span>
                <select
                  className="select-control"
                  aria-label="Target Power BI dashboard"
                  value={targetDashboardId}
                  onChange={(e) => setTargetDashboardId(e.target.value)}
                >
                  <option value="">+ Create New Power BI Dashboard</option>
                  {dashboards.map((d) => (
                    <option key={d.dashboardId} value={d.dashboardId}>
                      {d.title} (Rev {d.revision})
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                className="btn primary dx-action-btn"
                disabled={readOnly || isSendingDashboard}
                title={
                  readOnly
                    ? `Read-only role (${effectiveRole}): cannot mutate dashboards.`
                    : "Publish this chart & summary table directly to Power BI Studio"
                }
                onClick={() => void handleSendToDashboard()}
              >
                {isSendingDashboard ? "Sending..." : "Send to Power BI Dashboard"}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
