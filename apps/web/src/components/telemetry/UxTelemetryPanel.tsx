import { useCallback, useEffect, useRef, useState } from "react";
import type {
  UxTelemetryInsightsReport,
  UxTelemetryLocale,
  UxTelemetryRedactedEventItem,
  UxTelemetryStudioId,
  UxTelemetryViewportBucket,
  WorkspaceRole,
} from "@ai-office-suite/shared-contracts";
import { formatApiErrorMessage, safeReadJson } from "../../lib/apiClient.ts";
import "./UxTelemetryPanel.css";

export interface UxTelemetryPanelProps {
  role: WorkspaceRole;
  apiHeaders?: Record<string, string>;
  onUnauthorized?: () => void;
}

const EMPTY_HEADERS: Record<string, string> = {};

function formatScoreStatusLabel(status: "healthy" | "watch" | "needs_attention"): string {
  if (status === "needs_attention") return "Needs Attention";
  if (status === "watch") return "Watch";
  return "Healthy";
}

function formatScoreBadgeClass(status: "healthy" | "watch" | "needs_attention"): string {
  if (status === "needs_attention") return "is-needs-attention";
  if (status === "watch") return "is-watch";
  return "is-healthy";
}

function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatShortTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function UxTelemetryPanel({
  role,
  apiHeaders = EMPTY_HEADERS,
  onUnauthorized,
}: UxTelemetryPanelProps) {
  const apiHeadersRef = useRef(apiHeaders);
  apiHeadersRef.current = apiHeaders;
  const apiHeadersKey = JSON.stringify(
    Object.entries(apiHeaders).sort(([a], [b]) => a.localeCompare(b)),
  );
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;

  const [windowDays, setWindowDays] = useState<number>(30);
  const [studioFilter, setStudioFilter] = useState<"" | UxTelemetryStudioId>("");
  const [viewportFilter, setViewportFilter] = useState<"" | UxTelemetryViewportBucket>("");
  const [localeFilter, setLocaleFilter] = useState<"" | UxTelemetryLocale>("");

  const [report, setReport] = useState<UxTelemetryInsightsReport | null>(null);
  const [recentEvents, setRecentEvents] = useState<UxTelemetryRedactedEventItem[]>([]);
  const [showEventTrail, setShowEventTrail] = useState(false);
  const [loadingEvents, setLoadingEvents] = useState(false);

  const [isLoading, setIsLoading] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [rbacDeniedMsg, setRbacDeniedMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [retentionDays, setRetentionDays] = useState<number>(90);
  const [confirmPurgeOpen, setConfirmPurgeOpen] = useState(false);
  const [purging, setPurging] = useState(false);

  const isAdmin = role === "owner" || role === "administrator";

  const buildFilterQuery = useCallback(() => {
    const params = new URLSearchParams();
    params.set("windowDays", String(windowDays));
    if (studioFilter) params.set("studioId", studioFilter);
    if (viewportFilter) params.set("viewportBucket", viewportFilter);
    if (localeFilter) params.set("locale", localeFilter);
    return params.toString();
  }, [windowDays, studioFilter, viewportFilter, localeFilter]);

  const loadInsights = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    setRbacDeniedMsg(null);
    try {
      const qs = buildFilterQuery();
      const res = await fetch(`/api/v1/telemetry/insights?${qs}`, {
        credentials: "include",
        headers: apiHeadersRef.current,
      });
      if (res.status === 401) {
        onUnauthorizedRef.current?.();
        return;
      }
      const data = await safeReadJson(res);
      if (res.status === 403) {
        setReport(null);
        setRecentEvents([]);
        setShowEventTrail(false);
        setRbacDeniedMsg(
          String(
            data.error ??
              "Workspace UX Telemetry Insights require Owner, Administrator, Workspace Manager, or Auditor permission.",
          ),
        );
        return;
      }
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to load UX telemetry insights."));
        return;
      }
      setReport(data as unknown as UxTelemetryInsightsReport);
    } catch {
      setErrorMsg("Network error while loading UX telemetry insights.");
    } finally {
      setIsLoading(false);
    }
  }, [buildFilterQuery, role, apiHeadersKey]);

  const loadRecentEvents = useCallback(async () => {
    setLoadingEvents(true);
    setErrorMsg(null);
    try {
      const qs = buildFilterQuery();
      const res = await fetch(`/api/v1/telemetry/events?${qs}&limit=60`, {
        credentials: "include",
        headers: apiHeadersRef.current,
      });
      if (res.status === 401) {
        onUnauthorizedRef.current?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to load recent telemetry events."));
        return;
      }
      if (Array.isArray(data.items)) {
        setRecentEvents(data.items as UxTelemetryRedactedEventItem[]);
      }
    } catch {
      setErrorMsg("Network error while loading recent telemetry events.");
    } finally {
      setLoadingEvents(false);
    }
  }, [buildFilterQuery, role, apiHeadersKey]);

  useEffect(() => {
    void loadInsights();
  }, [loadInsights]);

  useEffect(() => {
    if (showEventTrail && !rbacDeniedMsg) {
      void loadRecentEvents();
    }
  }, [showEventTrail, rbacDeniedMsg, loadRecentEvents]);

  async function handleExport(format: "csv" | "json") {
    if (isExporting) return;
    setIsExporting(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const qs = buildFilterQuery();
      const res = await fetch(`/api/v1/telemetry/export?${qs}&format=${format}`, {
        credentials: "include",
        headers: apiHeadersRef.current,
      });
      if (res.status === 401) {
        onUnauthorizedRef.current?.();
        return;
      }
      if (!res.ok) {
        const data = await safeReadJson(res);
        setErrorMsg(formatApiErrorMessage(res, data, `Failed to export telemetry (${format.toUpperCase()}).`));
        return;
      }
      const content = await res.text();
      const mimeType = format === "csv" ? "text/csv;charset=utf-8" : "application/json;charset=utf-8";
      const fileName = `ux-telemetry-insights-${windowDays}d.${format}`;
      if (typeof URL.createObjectURL === "function") {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = fileName;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL?.(url);
      }
      setNoticeMsg(`Exported ${fileName} (${content.length} bytes).`);
    } catch {
      setErrorMsg(`Failed to export ${format.toUpperCase()} telemetry report.`);
    } finally {
      setIsExporting(false);
    }
  }

  async function handleRetentionPurge() {
    if (!isAdmin || purging) return;
    setPurging(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch(
        `/api/v1/telemetry/retention?olderThanDays=${encodeURIComponent(String(retentionDays))}`,
        {
          method: "DELETE",
          credentials: "include",
          headers: apiHeadersRef.current,
        },
      );
      if (res.status === 401) {
        onUnauthorizedRef.current?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to purge telemetry retention data."));
        return;
      }
      const deletedCount = Number(data.deletedCount ?? 0);
      setConfirmPurgeOpen(false);
      setNoticeMsg(`Purged ${deletedCount} telemetry events older than ${retentionDays} days.`);
      await loadInsights();
      if (showEventTrail) {
        await loadRecentEvents();
      }
    } catch {
      setErrorMsg("Network error while purging retention data.");
    } finally {
      setPurging(false);
    }
  }

  if (rbacDeniedMsg) {
    return (
      <div className="pm-ux-telemetry-panel">
        <div className="pm-ux-rbac-card" role="status" data-testid="telemetry-rbac-notice">
          <strong>Workspace Telemetry Access Restricted (Role: {role})</strong>
          <span>{rbacDeniedMsg}</span>
          <span className="meta-caption">
            To opt out of behavior telemetry or delete your own session events, open{" "}
            <strong>Appearance &amp; Design Studio → Privacy &amp; Product Usability Telemetry</strong>.
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="pm-ux-telemetry-panel" data-testid="ux-telemetry-panel">
      <div className="pm-ux-toolbar">
        <div className="pm-ux-filters">
          <label className="pm-ux-filter-field">
            Window
            <select
              className="select-control"
              aria-label="Telemetry time window"
              value={String(windowDays)}
              onChange={(e) => setWindowDays(Number(e.target.value))}
            >
              <option value="1">Last 24 hours</option>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
            </select>
          </label>

          <label className="pm-ux-filter-field">
            Studio
            <select
              className="select-control"
              aria-label="Filter telemetry by studio"
              value={studioFilter}
              onChange={(e) => setStudioFilter(e.target.value as "" | UxTelemetryStudioId)}
            >
              <option value="">All Studios</option>
              <option value="documents">Documents</option>
              <option value="spreadsheets">Spreadsheets</option>
              <option value="presentations">Presentations</option>
              <option value="analytics">BI &amp; Analytics</option>
              <option value="appearance">Appearance</option>
              <option value="shell">Shell &amp; Nav</option>
            </select>
          </label>

          <label className="pm-ux-filter-field">
            Viewport
            <select
              className="select-control"
              aria-label="Filter telemetry by viewport"
              value={viewportFilter}
              onChange={(e) => setViewportFilter(e.target.value as "" | UxTelemetryViewportBucket)}
            >
              <option value="">All Viewports</option>
              <option value="desktop">Desktop</option>
              <option value="ultrawide">Ultrawide</option>
              <option value="tablet">Tablet</option>
              <option value="mobile">Mobile</option>
            </select>
          </label>

          <label className="pm-ux-filter-field">
            Locale
            <select
              className="select-control"
              aria-label="Filter telemetry by locale"
              value={localeFilter}
              onChange={(e) => setLocaleFilter(e.target.value as "" | UxTelemetryLocale)}
            >
              <option value="">All Locales</option>
              <option value="en">English (EN)</option>
              <option value="km">Khmer (KM)</option>
              <option value="bilingual">Bilingual (EN/KM)</option>
            </select>
          </label>
        </div>

        <div className="pm-ux-actions">
          <button
            type="button"
            className="btn btn-compact primary"
            disabled={isLoading}
            onClick={() => void loadInsights()}
          >
            {isLoading ? "Refreshing..." : "Refresh"}
          </button>
          <button
            type="button"
            className="btn btn-compact"
            disabled={isExporting || !report}
            onClick={() => void handleExport("csv")}
          >
            Export CSV
          </button>
          <button
            type="button"
            className="btn btn-compact"
            disabled={isExporting || !report}
            onClick={() => void handleExport("json")}
          >
            Export JSON
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="banner-error" role="alert">
          {errorMsg}
        </div>
      )}
      {noticeMsg && (
        <div className="panel-note" role="status">
          {noticeMsg}
        </div>
      )}

      {!report && isLoading && (
        <div className="muted-text" role="status">
          Aggregating UX telemetry insights...
        </div>
      )}

      {report && (
        <>
          <div className="subpanel-kpi-row">
            <div className="kpi-mini-card">
              <span className="meta-caption">Overall Usability Score</span>
              <strong>{report.summary.overallUsabilityScore} / 100</strong>
              <span className="meta-caption">
                {report.summary.needsAttentionCount} needs attention · {report.summary.watchCount} watch
              </span>
            </div>
            <div className="kpi-mini-card">
              <span className="meta-caption">Active Sessions &amp; Users</span>
              <strong>
                {report.summary.uniqueSessions} sessions · {report.summary.uniqueUsers} users
              </strong>
              <span className="meta-caption">{report.summary.totalEvents} total events</span>
            </div>
            <div className="kpi-mini-card">
              <span className="meta-caption">Friction &amp; Errors</span>
              <strong>
                {report.summary.totalFrictionSignals} friction · {report.summary.totalErrors} errors
              </strong>
              <span className="meta-caption">
                {report.summary.correlatedOpenFeedbackCount} open feedback links
              </span>
            </div>
            <div className="kpi-mini-card">
              <span className="meta-caption">Avg Flow Completion</span>
              <strong>
                {report.summary.avgFlowCompletionRatePct !== null
                  ? `${report.summary.avgFlowCompletionRatePct}%`
                  : "—"}
              </strong>
              <span className="meta-caption">{report.funnels.length} tracked funnels</span>
            </div>
          </div>

          <section className="pm-ux-section" aria-label="Unfriendly and high-friction features">
            <div className="pm-ux-section-head">
              <h3 className="pm-ux-section-title">
                Feature Usability Health ({report.features.length})
              </h3>
              <span className="meta-caption">
                Lowest score first — features below 60 require UX intervention
              </span>
            </div>

            {report.features.length === 0 ? (
              <div className="pm-ux-card">
                <span className="muted-text">
                  No UX telemetry events recorded for the selected filters yet. Interact across studios to populate usability metrics.
                </span>
              </div>
            ) : (
              <div className="pm-ux-card-grid">
                {report.features.map((f) => (
                  <article
                    key={f.featureArea}
                    className={`pm-ux-card is-${f.status.replace("_", "-")}`}
                    data-testid={`telemetry-feature-card-${f.featureArea}`}
                  >
                    <div className="pm-ux-card-head">
                      <div>
                        <strong>{f.label}</strong>
                        <div className="meta-caption">
                          {f.studioId} · {f.uniqueUsers} users · {f.views + f.interactions} actions
                        </div>
                      </div>
                      <span className={`pm-ux-score-pill ${formatScoreBadgeClass(f.status)}`}>
                        {f.usabilityScore} · {formatScoreStatusLabel(f.status)}
                      </span>
                    </div>

                    <div className="pm-ux-score-track" aria-hidden="true">
                      <div
                        className={`pm-ux-score-fill ${formatScoreBadgeClass(f.status)}`}
                        style={{ width: `${Math.max(4, Math.min(100, f.usabilityScore))}%` }}
                      />
                    </div>

                    <div className="pm-ux-metric-chips">
                      <span>Rage: {f.rageClicks}</span>
                      <span>Dead: {f.deadClicks}</span>
                      <span>Bounces: {f.quickBounces}</span>
                      <span>Errors: {f.errors}</span>
                      <span>Feedback: {f.feedbackReports}</span>
                    </div>

                    {f.recommendations.length > 0 && (
                      <p className="pm-ux-rec-text">
                        <strong>Recommended:</strong> {f.recommendations[0]}
                      </p>
                    )}
                  </article>
                ))}
              </div>
            )}
          </section>

          {report.recommendations.length > 0 && (
            <section className="pm-ux-section" aria-label="Data-backed UX recommendations">
              <h3 className="pm-ux-section-title">
                Prioritized Improvement Recommendations ({report.recommendations.length})
              </h3>
              <div className="pm-ux-rec-list">
                {report.recommendations.slice(0, 8).map((rec) => (
                  <div key={rec.id} className={`pm-ux-rec-item is-${rec.priority}`}>
                    <div className="pm-ux-section-head">
                      <strong>{rec.title}</strong>
                      <span className="badge">{rec.priority.toUpperCase()}</span>
                    </div>
                    <span className="meta-caption">{rec.evidence}</span>
                    <p className="pm-ux-rec-text">{rec.actionableChange}</p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {report.funnels.length > 0 && (
            <section className="pm-ux-section" aria-label="Workflow completion funnels">
              <h3 className="pm-ux-section-title">Workflow Funnel Completion &amp; Drop-Off</h3>
              <div className="pm-ux-table-wrap">
                <table className="pm-ux-table">
                  <thead>
                    <tr>
                      <th>Workflow</th>
                      <th>Feature</th>
                      <th className="pm-ux-num">Started</th>
                      <th className="pm-ux-num">Completed</th>
                      <th className="pm-ux-num">Abandoned</th>
                      <th className="pm-ux-num">Completion</th>
                      <th className="pm-ux-num">Median Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.funnels.map((fn) => (
                      <tr key={fn.flowName}>
                        <td>
                          <strong>{fn.flowName}</strong>
                        </td>
                        <td>{fn.featureArea}</td>
                        <td className="pm-ux-num">{fn.started}</td>
                        <td className="pm-ux-num">{fn.completed}</td>
                        <td className="pm-ux-num">{fn.abandoned + fn.errored}</td>
                        <td className="pm-ux-num">{fn.completionRatePct}%</td>
                        <td className="pm-ux-num">{formatDurationMs(fn.medianCompletionMs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {report.frictionHotspots.length > 0 && (
            <section className="pm-ux-section" aria-label="UI control friction hotspots">
              <h3 className="pm-ux-section-title">Top UI Control Friction Hotspots</h3>
              <div className="pm-ux-table-wrap">
                <table className="pm-ux-table">
                  <thead>
                    <tr>
                      <th>Control Target</th>
                      <th>Feature</th>
                      <th>Viewport</th>
                      <th className="pm-ux-num">Rage</th>
                      <th className="pm-ux-num">Dead</th>
                      <th className="pm-ux-num">Errors</th>
                      <th>Suggested Fix</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.frictionHotspots.map((hs) => (
                      <tr key={`${hs.studioId}:${hs.featureArea}:${hs.targetId}`}>
                        <td>
                          <code>{hs.targetId}</code>
                        </td>
                        <td>{hs.featureArea}</td>
                        <td>{hs.dominantViewport}</td>
                        <td className="pm-ux-num">{hs.rageClicks}</td>
                        <td className="pm-ux-num">{hs.deadClicks}</td>
                        <td className="pm-ux-num">{hs.errors}</td>
                        <td>{hs.suggestion}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {(report.viewportBreakdown.length > 0 || report.localeBreakdown.length > 0) && (
            <section className="pm-ux-section" aria-label="Locale and viewport breakdown">
              <h3 className="pm-ux-section-title">Locale &amp; Viewport Usability Parity</h3>
              <div className="pm-ux-card-grid">
                {report.viewportBreakdown.map((vp) => (
                  <div key={`vp:${vp.key}`} className="pm-ux-card">
                    <div className="pm-ux-card-head">
                      <strong>Viewport: {vp.label}</strong>
                      <span className="badge">{vp.usabilityScore} / 100</span>
                    </div>
                    <div className="pm-ux-metric-chips">
                      <span>Events: {vp.totalEvents}</span>
                      <span>Friction: {vp.frictionRatePct}%</span>
                      <span>Errors: {vp.errorRatePct}%</span>
                    </div>
                  </div>
                ))}
                {report.localeBreakdown.map((loc) => (
                  <div key={`loc:${loc.key}`} className="pm-ux-card">
                    <div className="pm-ux-card-head">
                      <strong>Locale: {loc.label}</strong>
                      <span className="badge">{loc.usabilityScore} / 100</span>
                    </div>
                    <div className="pm-ux-metric-chips">
                      <span>Events: {loc.totalEvents}</span>
                      <span>Friction: {loc.frictionRatePct}%</span>
                      <span>Errors: {loc.errorRatePct}%</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {report.adoptionGaps.length > 0 && (
            <section className="pm-ux-section" aria-label="Low adoption and discovery gaps">
              <h3 className="pm-ux-section-title">
                Feature Adoption &amp; Discovery Gaps ({report.adoptionGaps.length})
              </h3>
              <div className="pm-ux-card-grid">
                {report.adoptionGaps.slice(0, 6).map((gap) => (
                  <div key={gap.featureArea} className="pm-ux-card">
                    <div className="pm-ux-card-head">
                      <strong>{gap.label}</strong>
                      <span className="badge badge-neutral">{gap.interactions} uses</span>
                    </div>
                    <p className="pm-ux-rec-text">{gap.reason}</p>
                  </div>
                ))}
              </div>
            </section>
          )}

          <div className="pm-ux-retention-bar">
            <div className="pm-ux-actions">
              <button
                type="button"
                className="btn btn-compact"
                onClick={() => setShowEventTrail((v) => !v)}
              >
                {showEventTrail ? "Hide Recent Event Trail" : "Inspect Recent Event Trail"}
              </button>
              <span className="meta-caption">
                Actor IDs pseudonymized; document content &amp; PII excluded.
              </span>
            </div>

            {isAdmin && (
              <div className="pm-ux-actions">
                <select
                  className="select-control"
                  aria-label="Retention purge age"
                  value={String(retentionDays)}
                  onChange={(e) => setRetentionDays(Number(e.target.value))}
                >
                  <option value="30">Older than 30 days</option>
                  <option value="60">Older than 60 days</option>
                  <option value="90">Older than 90 days</option>
                  <option value="180">Older than 180 days</option>
                </select>
                {!confirmPurgeOpen ? (
                  <button
                    type="button"
                    className="btn btn-compact"
                    onClick={() => setConfirmPurgeOpen(true)}
                  >
                    Purge Retention Data
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-compact btn-danger"
                      disabled={purging}
                      onClick={() => void handleRetentionPurge()}
                    >
                      {purging ? "Purging..." : "Confirm Purge"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-compact"
                      disabled={purging}
                      onClick={() => setConfirmPurgeOpen(false)}
                    >
                      Cancel
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {showEventTrail && (
            <section className="pm-ux-section" aria-label="Pseudonymized recent event trail">
              <h3 className="pm-ux-section-title">
                Recent Anonymized Telemetry Events ({recentEvents.length})
              </h3>
              {loadingEvents ? (
                <div className="muted-text" role="status">
                  Loading event trail...
                </div>
              ) : recentEvents.length === 0 ? (
                <div className="muted-text">No telemetry events match current filters.</div>
              ) : (
                <div className="pm-ux-table-wrap">
                  <table className="pm-ux-table">
                    <thead>
                      <tr>
                        <th>When</th>
                        <th>Actor</th>
                        <th>Type</th>
                        <th>Feature / Action</th>
                        <th>Target</th>
                        <th>Outcome</th>
                        <th>Viewport</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentEvents.map((ev) => (
                        <tr key={ev.eventId}>
                          <td>{formatShortTime(ev.occurredAt)}</td>
                          <td>
                            <code>{ev.actorHash}</code>
                          </td>
                          <td>{ev.eventType}</td>
                          <td>
                            {ev.featureArea} · {ev.action}
                          </td>
                          <td>{ev.targetId ? <code>{ev.targetId}</code> : "—"}</td>
                          <td>{ev.outcome}</td>
                          <td>{ev.viewportBucket}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
