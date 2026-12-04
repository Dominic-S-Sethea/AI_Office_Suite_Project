import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorkspaceRole } from "@ai-office-suite/shared-contracts";
import { formatApiErrorMessage, safeReadJson } from "../lib/apiClient.ts";
import { svgToDataUri } from "../lib/svgDataUri.ts";
import { handleTabListKeyDown } from "../lib/tabListKeyboard.ts";
import { useOptionalTheme } from "../theme/ThemeProvider.tsx";
import { PowerBiStudio } from "./PowerBiStudio.tsx";

const LazyDataExplorerStudio = lazy(() =>
  import("./DataExplorerStudio.tsx").then((m) => ({ default: m.DataExplorerStudio })),
);

export type BiStudioMode = "report" | "powerbi" | "explorer";

export interface BiStudioProps {
  readOnly: boolean;
  effectiveRole: WorkspaceRole;
  apiHeaders: Record<string, string>;
  onUnauthorized?: () => void;
  onStatusMessage?: (message: string) => void;
  onPresentationUpdated?: (presentationId: string) => void;
  initialMode?: BiStudioMode;
  mode?: BiStudioMode;
  onModeChange?: (mode: BiStudioMode) => void;
  themeMode?: "dark" | "light";
}

interface BiReportSummaryItem {
  reportId: string;
  title: string;
  revision: number;
  status: string;
  datasetManifestId: string;
  datasetVersion: number;
  visualCount: number;
}

interface DeckOption {
  presentationId: string;
  title: string;
  revision: number;
}

interface BiVisualPayload {
  visualId: string;
  kind: string;
  titleEn: string;
  titleKm: string;
  state: string;
  svg?: string;
  columns: string[];
  rows: string[][];
  errorDetail?: string;
}

interface BiQueryResultPayload {
  report: { reportId: string; title: string; revision: number; lastComputedAt: string };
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
  visuals: Record<string, BiVisualPayload>;
  table: {
    columns: string[];
    rows: string[][];
  };
}

const ALL_DEPARTMENTS = ["Sales", "Services", "Retail"] as const;
const BI_MODES: readonly BiStudioMode[] = ["report", "powerbi", "explorer"];

export { svgToDataUri };

export function BiStudio({
  readOnly,
  effectiveRole,
  apiHeaders,
  onUnauthorized,
  onStatusMessage,
  onPresentationUpdated,
  initialMode = "report",
  mode: controlledMode,
  onModeChange,
  themeMode,
}: BiStudioProps) {
  const themeCtx = useOptionalTheme();
  const effectiveThemeMode: "dark" | "light" =
    themeMode ?? themeCtx?.resolvedThemeMode ?? "dark";
  const [internalMode, setInternalMode] = useState<BiStudioMode>(initialMode);
  const biMode = controlledMode ?? internalMode;
  const handleSelectMode = useCallback(
    (next: BiStudioMode) => {
      if (controlledMode === undefined) {
        setInternalMode(next);
      }
      onModeChange?.(next);
    },
    [controlledMode, onModeChange],
  );
  const [reports, setReports] = useState<BiReportSummaryItem[]>([]);
  const [selectedReportId, setSelectedReportId] = useState<string>("");
  const [decks, setDecks] = useState<DeckOption[]>([]);
  const [targetDeckId, setTargetDeckId] = useState<string>("");

  const [region, setRegion] = useState<string>("All Regions");
  const [selectedDepartments, setSelectedDepartments] = useState<string[]>([...ALL_DEPARTMENTS]);
  const [currency, setCurrency] = useState<"USD" | "KHR">("USD");
  const [language, setLanguage] = useState<"en" | "km">("en");
  const [showTableOnly, setShowTableOnly] = useState(false);

  const [queryResult, setQueryResult] = useState<BiQueryResultPayload | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isQuerying, setIsQuerying] = useState(false);
  const [isPushing, setIsPushing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const queryAbortRef = useRef<AbortController | null>(null);
  const querySeqRef = useRef(0);
  const effectiveThemeRef = useRef(effectiveThemeMode);
  effectiveThemeRef.current = effectiveThemeMode;
  const prevThemeRef = useRef(effectiveThemeMode);

  const runBiQuery = useCallback(
    async (
      reportId: string,
      filters: {
        departments: string[];
        region: string;
        currency: "USD" | "KHR";
        language: "en" | "km";
      },
      externalSignal?: AbortSignal,
    ) => {
      if (!reportId) return;
      if (!externalSignal) {
        queryAbortRef.current?.abort();
      }
      const localController = externalSignal ? null : new AbortController();
      if (localController) {
        queryAbortRef.current = localController;
      }
      const signal = externalSignal ?? localController?.signal;
      const seq = ++querySeqRef.current;
      setIsQuerying(true);
      setErrorMsg(null);
      try {
        const res = await fetch(`/api/bi/reports/${encodeURIComponent(reportId)}/query`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json", ...apiHeaders },
          signal,
          body: JSON.stringify({
            departments: filters.departments,
            region: filters.region,
            currency: filters.currency,
            language: filters.language,
            theme: effectiveThemeRef.current,
            interactionSeq: seq,
          }),
        });
        if (seq !== querySeqRef.current) return;
        if (res.status === 401) {
          onUnauthorized?.();
          return;
        }
        const data = await safeReadJson(res);
        if (!res.ok) {
          setErrorMsg(formatApiErrorMessage(res, data, "BI report query failed"));
          return;
        }
        setQueryResult(data as unknown as BiQueryResultPayload);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (seq === querySeqRef.current) {
          setErrorMsg("Unable to execute BI query.");
        }
      } finally {
        if (seq === querySeqRef.current) {
          setIsQuerying(false);
        }
      }
    },
    [apiHeaders, onUnauthorized],
  );

  useEffect(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setIsLoading(true);
    setErrorMsg(null);

    void (async () => {
      try {
        const [repRes, deckRes] = await Promise.all([
          fetch("/api/bi/reports", {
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
        if (repRes.status === 401 || deckRes.status === 401) {
          onUnauthorized?.();
          return;
        }
        const repData = await safeReadJson(repRes);
        if (!repRes.ok) {
          throw new Error(formatApiErrorMessage(repRes, repData, "Failed to load BI reports"));
        }
        const repList = (repData.reports ?? []) as BiReportSummaryItem[];
        setReports(repList);

        if (deckRes.ok) {
          const deckData = await safeReadJson(deckRes);
          const deckList = (deckData.presentations ?? []) as DeckOption[];
          setDecks(deckList);
          if (deckList[0]) {
            setTargetDeckId(deckList[0].presentationId);
          }
        }

        if (repList[0]) {
          setSelectedReportId(repList[0].reportId);
          await runBiQuery(
            repList[0].reportId,
            {
              departments: [...ALL_DEPARTMENTS],
              region: "All Regions",
              currency: "USD",
              language: "en",
            },
            controller.signal,
          );
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setErrorMsg(err instanceof Error ? err.message : "Failed to initialize Intelligence BI Studio.");
      } finally {
        setIsLoading(false);
      }
    })();

    return () => {
      controller.abort();
      queryAbortRef.current?.abort();
    };
  }, [apiHeaders, onUnauthorized, runBiQuery]);

  useEffect(() => {
    if (prevThemeRef.current === effectiveThemeMode) return;
    prevThemeRef.current = effectiveThemeMode;
    if (selectedReportId && biMode === "report") {
      void runBiQuery(selectedReportId, {
        departments: selectedDepartments,
        region,
        currency,
        language,
      });
    }
  }, [biMode, currency, effectiveThemeMode, language, region, runBiQuery, selectedDepartments, selectedReportId]);

  const toggleDepartment = (dept: string) => {
    setSelectedDepartments((prev) =>
      prev.includes(dept) ? prev.filter((d) => d !== dept) : [...prev, dept],
    );
  };

  const handlePushToDeck = async () => {
    if (readOnly || !selectedReportId || isPushing) return;
    setIsPushing(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch(`/api/bi/reports/${encodeURIComponent(selectedReportId)}/push-to-deck`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          presentationId: targetDeckId || undefined,
          departments: selectedDepartments,
          region,
          language,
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
      const mode = String(data.mode ?? "appended");
      const message = pres
        ? `Chart ${mode} to '${pres.title}' (Rev ${pres.revision}).`
        : `Chart ${mode} to target presentation.`;
      setNoticeMsg(message);
      onStatusMessage?.(message);
      if (pres) {
        setDecks((prev) =>
          prev.map((d) => (d.presentationId === pres.presentationId ? { ...d, revision: pres.revision } : d)),
        );
        onPresentationUpdated?.(pres.presentationId);
      }
    } catch {
      setErrorMsg("Unable to push BI chart to presentation.");
    } finally {
      setIsPushing(false);
    }
  };

  const chartVisuals = useMemo(() => {
    if (!queryResult?.visuals) return [];
    const list = Array.isArray(queryResult.visuals)
      ? (queryResult.visuals as BiVisualPayload[])
      : Object.values(queryResult.visuals);
    return list.filter((v) => Boolean(v?.svg));
  }, [queryResult]);

  const modeSwitchBar = (
    <div
      className="bi-mode-switch"
      role="tablist"
      aria-label="BI Studio Mode"
      onKeyDown={(e) => handleTabListKeyDown(e, BI_MODES, biMode, handleSelectMode)}
    >
      <button
        type="button"
        role="tab"
        tabIndex={biMode === "report" ? 0 : -1}
        aria-selected={biMode === "report"}
        className={`bi-mode-tab ${biMode === "report" ? "is-active" : ""}`}
        onClick={() => handleSelectMode("report")}
      >
        Executive BI Report
      </button>
      <button
        type="button"
        role="tab"
        tabIndex={biMode === "powerbi" ? 0 : -1}
        aria-selected={biMode === "powerbi"}
        className={`bi-mode-tab ${biMode === "powerbi" ? "is-active" : ""}`}
        onClick={() => handleSelectMode("powerbi")}
      >
        Power BI Dashboard &amp; Diagrams
      </button>
      <button
        type="button"
        role="tab"
        tabIndex={biMode === "explorer" ? 0 : -1}
        aria-selected={biMode === "explorer"}
        data-testid="bi-mode-explorer"
        className={`bi-mode-tab ${biMode === "explorer" ? "is-active" : ""}`}
        onClick={() => handleSelectMode("explorer")}
      >
        Data Analysis &amp; Pivot Explorer
      </button>
    </div>
  );

  if (biMode === "explorer") {
    return (
      <section
        className="studio-workspace-card"
        aria-label="Data Analysis and Pivot Explorer"
        data-ai-component-id="data-explorer-canvas"
        data-tour-id="data-explorer-canvas"
        data-authoring-clarity="true"
        data-cursor-ignore="true"
      >
        <div className="studio-header-bar">
          <div className="row-actions wrap">
            <h2 className="section-heading">Data Analysis &amp; Pivot Explorer</h2>
            <span className="badge badge-ok">CSV / XLSX · Stats · Correlations · Forecast</span>
          </div>
          {modeSwitchBar}
        </div>
        <Suspense
          fallback={
            <div className="preview-card studio-panel-shell" role="status">
              Loading studio...
            </div>
          }
        >
          <LazyDataExplorerStudio
            readOnly={readOnly}
            effectiveRole={effectiveRole}
            apiHeaders={apiHeaders}
            onUnauthorized={onUnauthorized}
            onStatusMessage={onStatusMessage}
            onOpenPowerBiDashboard={() => handleSelectMode("powerbi")}
            themeMode={effectiveThemeMode}
          />
        </Suspense>
      </section>
    );
  }

  if (biMode === "powerbi") {
    return (
      <section
        className="studio-workspace-card"
        aria-label="Power BI Dashboard and Diagram Studio"
        data-ai-component-id="powerbi-canvas"
        data-tour-id="powerbi-canvas"
        data-authoring-clarity="true"
        data-cursor-ignore="true"
      >
        <div className="studio-header-bar">
          <div className="row-actions wrap">
            <h2 className="section-heading">Power BI Dashboard &amp; Diagrams</h2>
            <span className="badge badge-ok">Interactive Visuals · 6 Diagram Kinds</span>
          </div>
          {modeSwitchBar}
        </div>
        <PowerBiStudio
          readOnly={readOnly}
          effectiveRole={effectiveRole}
          apiHeaders={apiHeaders}
          onUnauthorized={onUnauthorized}
          onStatusMessage={onStatusMessage}
          onPresentationUpdated={onPresentationUpdated}
          themeMode={effectiveThemeMode}
        />
      </section>
    );
  }

  if (isLoading) {
    return (
      <div className="preview-card studio-panel-shell" role="status">
        <div className="studio-header-bar">
          <strong>Loading Intelligence BI Studio...</strong>
          {modeSwitchBar}
        </div>
        <span className="muted-text">Initializing DataScopePolicy filters and ECharts SSR renderer.</span>
      </div>
    );
  }

  return (
    <section
      className="studio-workspace-card"
      aria-label="Intelligence BI Studio"
      data-ai-component-id="bi-studio"
    >
      <div className="studio-header-bar">
        <div className="row-actions wrap">
          <h2 className="section-heading">Intelligence BI Studio</h2>
          <span className="badge badge-ok">Live API · ECharts SSR SVG</span>
          {queryResult && (
            <span className="badge badge-neutral">Scope: {queryResult.policyScope}</span>
          )}
          {readOnly && <span className="badge badge-readonly">Read-Only ({effectiveRole})</span>}
        </div>
        <div className="row-actions wrap">
          {modeSwitchBar}
          <select
            className="select-control"
            aria-label="Select BI report"
            value={selectedReportId}
            onChange={(e) => {
              const nextId = e.target.value;
              setSelectedReportId(nextId);
              void runBiQuery(nextId, {
                departments: selectedDepartments,
                region,
                currency,
                language,
              });
            }}
          >
            {reports.map((r) => (
              <option key={r.reportId} value={r.reportId}>
                {r.title} (v{r.datasetVersion})
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-compact"
            aria-pressed={showTableOnly}
            onClick={() => setShowTableOnly((v) => !v)}
          >
            {showTableOnly ? "Show Charts + Table" : "Accessible Table View"}
          </button>
        </div>
      </div>

      {readOnly && (
        <div className="notice-readonly" role="status">
          <strong>Read-Only Role ({effectiveRole}):</strong> DataScopePolicy query inspection is enabled; Push-to-Deck mutations are disabled.
        </div>
      )}

      {errorMsg && (
        <div className="banner-error" role="alert">
          {errorMsg}
        </div>
      )}

      {noticeMsg && (
        <div className="preview-card" role="status">
          <span>{noticeMsg}</span>
        </div>
      )}

      <div className="preview-card bi-filter-bar" aria-label="DataScopePolicy Filter Controls">
        <div className="row-actions wrap">
          <label className="field-label">
            Region Scope
            <select
              className="select-control"
              aria-label="Region scope"
              value={region}
              onChange={(e) => setRegion(e.target.value)}
            >
              <option value="All Regions">All Regions</option>
              <option value="Phnom Penh HQ">Phnom Penh HQ</option>
              <option value="Provincial Branches">Provincial Branches</option>
            </select>
          </label>

          <label className="field-label">
            Display Currency
            <select
              className="select-control"
              aria-label="Currency"
              value={currency}
              onChange={(e) => setCurrency(e.target.value as "USD" | "KHR")}
            >
              <option value="USD">USD ($ · FIN-POL-V1)</option>
              <option value="KHR">KHR (៛ Reference)</option>
            </select>
          </label>

          <label className="field-label">
            Chart Language
            <select
              className="select-control"
              aria-label="BI language"
              value={language}
              onChange={(e) => setLanguage(e.target.value as "en" | "km")}
            >
              <option value="en">English</option>
              <option value="km">ខ្មែរ (Khmer)</option>
            </select>
          </label>

          <div className="field-label">
            <span>Departments</span>
            <div className="row-actions-tight wrap" role="group" aria-label="Department filters">
              {ALL_DEPARTMENTS.map((dept) => {
                const checked = selectedDepartments.includes(dept);
                return (
                  <label key={dept} className="bi-dept-checkbox">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleDepartment(dept)}
                    />
                    <span>{dept}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            className="btn primary btn-compact"
            disabled={isQuerying || !selectedReportId}
            onClick={() =>
              void runBiQuery(selectedReportId, {
                departments: selectedDepartments,
                region,
                currency,
                language,
              })
            }
          >
            {isQuerying ? "Querying..." : "Run Query"}
          </button>
        </div>

        <div className="row-actions wrap">
          <label className="field-label">
            Push-to-Deck Target
            <select
              className="select-control"
              aria-label="Target presentation for Push-to-Deck"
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
          </label>
          <button
            type="button"
            className="btn btn-compact"
            disabled={readOnly || isPushing || !selectedReportId || decks.length === 0}
            title={readOnly ? "Read-only role cannot mutate presentations." : "Append or update BI visual slide in deck"}
            onClick={() => void handlePushToDeck()}
          >
            {isPushing ? "Pushing..." : "Push Chart to Deck"}
          </button>
        </div>
      </div>

      {queryResult && (
        <>
          <div className="subpanel-kpi-row">
            <div className="kpi-mini-card">
              <span className="meta-caption">Net Sales Revenue</span>
              <strong>{queryResult.kpis?.netSales ?? "—"}</strong>
              <span className="meta-caption">Growth: {queryResult.kpis?.revenueGrowth ?? "—"}</span>
            </div>
            <div className="kpi-mini-card">
              <span className="meta-caption">Operating Profit</span>
              <strong>{queryResult.kpis?.operatingProfit ?? "—"}</strong>
              <span className="meta-caption">Margin: {queryResult.kpis?.operatingMargin ?? "—"}</span>
            </div>
            <div className="kpi-mini-card">
              <span className="meta-caption">Total Costs</span>
              <strong>{queryResult.kpis?.totalCosts ?? "—"}</strong>
              <span className="meta-caption">
                Scope: {(queryResult.effectiveDepartments ?? []).join(", ") || "Empty"}
              </span>
            </div>
          </div>

          {!showTableOnly && chartVisuals.length > 0 && (
            <div
              className="bi-charts-grid"
              data-authoring-clarity="true"
              data-cursor-ignore="true"
            >
              {chartVisuals.map((vis) => {
                const title = language === "km" ? vis.titleKm : vis.titleEn;
                return (
                  <figure key={vis.visualId} className="preview-card bi-chart-card">
                    <figcaption className="panel-header-row">
                      <strong>{title}</strong>
                      <span className="badge badge-neutral">{vis.kind}</span>
                    </figcaption>
                    {vis.svg && (
                      <img
                        src={svgToDataUri(vis.svg)}
                        alt={`${title} chart`}
                        className="bi-chart-img"
                      />
                    )}
                  </figure>
                );
              })}
            </div>
          )}

          <div className="preview-card" aria-label="Accessible BI Summary Table">
            <div className="panel-header-row">
              <strong>Departmental Financial Summary (Accessible Data Table)</strong>
              <span className="meta-caption">
                {queryResult.periodStart ?? "—"} .. {queryResult.periodEndExclusive ?? "—"} · {currency}
              </span>
            </div>
            <div className="bi-table-wrap">
              <table className="bi-data-table">
                <thead>
                  <tr>
                    {(queryResult.table?.columns ?? []).map((col) => (
                      <th key={col} scope="col">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {!queryResult.table?.rows || queryResult.table.rows.length === 0 ? (
                    <tr>
                      <td colSpan={Math.max(1, (queryResult.table?.columns ?? []).length)}>
                        No rows matched the current DataScopePolicy filter.
                      </td>
                    </tr>
                  ) : (
                    queryResult.table.rows.map((row, idx) => (
                      <tr key={idx}>
                        {row.map((cell, cIdx) => (
                          <td key={cIdx}>{cell}</td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
