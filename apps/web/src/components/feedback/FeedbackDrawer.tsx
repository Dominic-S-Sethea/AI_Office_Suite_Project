import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  formatApiErrorMessage,
  safeReadJson,
  trapDialogTabKey,
} from "../../lib/apiClient.ts";
import { handleTabListKeyDown, isImeComposing } from "../../lib/tabListKeyboard.ts";
import type { UxTelemetryStudioId } from "@ai-office-suite/shared-contracts";
import { useUxTelemetry } from "../../hooks/useUxTelemetry.tsx";
import "./FeedbackDrawer.css";

export type FeedbackStudioModule =
  | "Document Studio"
  | "Spreadsheets"
  | "Presentations"
  | "Intelligence BI & Diagrams"
  | "Embedded MCP & AI"
  | "Appearance & Themes"
  | "Admin Governance";

export type FeedbackCategory =
  | "bug"
  | "ui_polish"
  | "feature_idea"
  | "qa_task"
  | "opinion";

export type FeedbackPriority = "low" | "normal" | "high" | "urgent";

export type FeedbackStatus = "pending" | "reviewed" | "resolved" | "dismissed";

export interface FeedbackItemRecord {
  feedback_id: string;
  tenant_id?: string;
  workspace_id?: string;
  user_id?: string;
  category: string;
  title: string;
  description: string;
  view_id: string | null;
  department: string | null;
  priority: FeedbackPriority;
  status: FeedbackStatus | string;
  triage_note: string | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface FeedbackDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  role?: string | null;
  apiHeaders?: Record<string, string>;
  defaultStudio?: FeedbackStudioModule;
  onUnauthorized?: () => void;
}

export const AI_OFFICE_FEEDBACK_STUDIOS: ReadonlyArray<FeedbackStudioModule> = [
  "Document Studio",
  "Spreadsheets",
  "Presentations",
  "Intelligence BI & Diagrams",
  "Embedded MCP & AI",
  "Appearance & Themes",
  "Admin Governance",
];

const CATEGORY_OPTIONS: ReadonlyArray<{ value: FeedbackCategory; label: string }> = [
  { value: "bug", label: "Bug" },
  { value: "ui_polish", label: "UI / UX Polish" },
  { value: "feature_idea", label: "Feature Idea" },
  { value: "qa_task", label: "QA Verification" },
  { value: "opinion", label: "Editorial Opinion" },
];

const PRIORITY_OPTIONS: ReadonlyArray<{ value: FeedbackPriority; label: string }> = [
  { value: "low", label: "Low" },
  { value: "normal", label: "Normal" },
  { value: "high", label: "High" },
  { value: "urgent", label: "Urgent" },
];

const TRIAGE_STATUS_OPTIONS: ReadonlyArray<{ value: FeedbackStatus; label: string }> = [
  { value: "pending", label: "Pending" },
  { value: "reviewed", label: "Reviewed" },
  { value: "resolved", label: "Resolved" },
  { value: "dismissed", label: "Dismissed" },
];

const DEPARTMENTS: ReadonlyArray<string> = [
  "General",
  "Finance",
  "Operations",
  "Sales",
  "Executive",
  "Legal & Compliance",
  "IT & Governance",
];

function CloseGlyph() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function normalizeStatus(raw: string | undefined): FeedbackStatus {
  if (raw === "reviewed") return "reviewed";
  if (raw === "resolved") return "resolved";
  if (raw === "dismissed" || raw === "archived") return "dismissed";
  return "pending";
}

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function mapFeedbackStudioToTelemetry(
  studio: FeedbackStudioModule,
): { studioId: UxTelemetryStudioId; featureArea: string } {
  switch (studio) {
    case "Spreadsheets":
      return { studioId: "spreadsheets", featureArea: "spreadsheet_studio" };
    case "Presentations":
      return { studioId: "presentations", featureArea: "presentation_studio" };
    case "Intelligence BI & Diagrams":
      return { studioId: "analytics", featureArea: "powerbi_studio" };
    case "Embedded MCP & AI":
      return { studioId: "documents", featureArea: "ai_voice_dock" };
    case "Appearance & Themes":
      return { studioId: "appearance", featureArea: "appearance_studio" };
    case "Admin Governance":
      return { studioId: "shell", featureArea: "admin_governance" };
    default:
      return { studioId: "documents", featureArea: "document_editor" };
  }
}

const EMPTY_HEADERS: Record<string, string> = {};

export function FeedbackDrawer({
  isOpen,
  onClose,
  role = "editor",
  apiHeaders = EMPTY_HEADERS,
  defaultStudio = "Document Studio",
  onUnauthorized,
}: FeedbackDrawerProps) {
  const apiHeadersRef = useRef(apiHeaders);
  apiHeadersRef.current = apiHeaders;
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;
  const titleId = useId();
  const studioSelectId = useId();
  const deptSelectId = useId();
  const shortTitleId = useId();
  const descId = useId();
  const triageFilterId = useId();

  const drawerRef = useRef<HTMLElement | null>(null);
  const descRef = useRef<HTMLTextAreaElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const telemetry = useUxTelemetry();

  const normalizedRole = (role ?? "viewer").toLowerCase();
  const canTriage = normalizedRole === "owner" || normalizedRole === "administrator";

  const [activeTab, setActiveTab] = useState<"submit" | "triage">("submit");
  const [studio, setStudio] = useState<FeedbackStudioModule>(defaultStudio);
  const [department, setDepartment] = useState<string>("General");
  const [category, setCategory] = useState<FeedbackCategory>("ui_polish");
  const [priority, setPriority] = useState<FeedbackPriority>("normal");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");

  const [myItems, setMyItems] = useState<FeedbackItemRecord[]>([]);
  const [teamItems, setTeamItems] = useState<FeedbackItemRecord[]>([]);
  const [triageNotes, setTriageNotes] = useState<Record<string, string>>({});
  const [triageFilter, setTriageFilter] = useState<"all" | FeedbackStatus>("all");

  const [isLoading, setIsLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  useEffect(() => {
    setStudio(defaultStudio);
  }, [defaultStudio]);

  useEffect(() => {
    if (!canTriage && activeTab === "triage") {
      setActiveTab("submit");
    }
  }, [activeTab, canTriage]);

  useEffect(() => {
    if (!isOpen) return;
    prevFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const rafId = window.requestAnimationFrame(() => {
      descRef.current?.focus();
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      trapDialogTabKey(drawerRef.current, event);
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown, true);
      if (prevFocusRef.current && prevFocusRef.current.isConnected) {
        prevFocusRef.current.focus();
      }
    };
  }, [isOpen, onClose]);

  const loadFeedback = useCallback(async () => {
    if (!isOpen) return;
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const mineRes = await fetch("/api/v1/feedback?scope=mine", {
        credentials: "include",
        headers: apiHeadersRef.current,
      });
      if (mineRes.status === 401) {
        onUnauthorizedRef.current?.();
        return;
      }
      const mineData = await safeReadJson(mineRes);
      if (!mineRes.ok) {
        setErrorMsg(formatApiErrorMessage(mineRes, mineData, "Failed to load feedback submissions."));
        return;
      }
      const loadedMine = Array.isArray(mineData.items)
        ? (mineData.items as FeedbackItemRecord[])
        : [];
      setMyItems(loadedMine);

      if (canTriage) {
        const allRes = await fetch("/api/v1/feedback?scope=all", {
          credentials: "include",
          headers: apiHeadersRef.current,
        });
        if (allRes.status === 401) {
          onUnauthorizedRef.current?.();
          return;
        }
        const allData = await safeReadJson(allRes);
        if (allRes.ok && Array.isArray(allData.items)) {
          const loadedTeam = allData.items as FeedbackItemRecord[];
          setTeamItems(loadedTeam);
          setTriageNotes((prev) => {
            const next = { ...prev };
            for (const item of loadedTeam) {
              if (next[item.feedback_id] === undefined) {
                next[item.feedback_id] = item.triage_note ?? "";
              }
            }
            return next;
          });
        }
      } else {
        setTeamItems([]);
      }
    } catch {
      setErrorMsg("Network error while loading feedback.");
    } finally {
      setIsLoading(false);
    }
  }, [canTriage, isOpen]);

  useEffect(() => {
    if (isOpen) {
      void loadFeedback();
    }
  }, [isOpen, loadFeedback]);

  const handleSubmit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (isSubmitting) return;
    const trimmedDesc = description.trim();
    if (!trimmedDesc) {
      setErrorMsg("Please describe your feedback, issue, or request before submitting.");
      return;
    }

    setErrorMsg(null);
    setNoticeMsg(null);
    setIsSubmitting(true);

    try {
      const res = await fetch("/api/v1/feedback", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...apiHeadersRef.current,
        },
        body: JSON.stringify({
          category,
          priority,
          view_id: studio,
          department,
          ...(title.trim() ? { title: title.trim() } : {}),
          description: trimmedDesc,
        }),
      });
      if (res.status === 401) {
        onUnauthorizedRef.current?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to submit feedback."));
        return;
      }

      const created = data.item as FeedbackItemRecord | undefined;
      if (created) {
        setMyItems((prev) => [created, ...prev]);
        if (canTriage) {
          setTeamItems((prev) => [created, ...prev]);
          setTriageNotes((prev) => ({
            ...prev,
            [created.feedback_id]: created.triage_note ?? "",
          }));
        }
      }
      setTitle("");
      setDescription("");
      setNoticeMsg(`Feedback submitted for ${studio}.`);
      const mapped = mapFeedbackStudioToTelemetry(studio);
      telemetry.track({
        eventType: "feedback_link",
        studioId: mapped.studioId,
        featureArea: mapped.featureArea,
        action: "feedback_submitted",
        targetId: "feedback-drawer",
        outcome: "success",
        metadata: { category, priority },
      });
    } catch {
      setErrorMsg("Network error while submitting feedback.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleTriageUpdate = async (
    item: FeedbackItemRecord,
    nextStatus: FeedbackStatus,
  ) => {
    if (!canTriage || updatingId) return;
    setUpdatingId(item.feedback_id);
    setErrorMsg(null);
    setNoticeMsg(null);

    try {
      const noteValue = (triageNotes[item.feedback_id] ?? item.triage_note ?? "").trim();
      const res = await fetch(
        `/api/v1/feedback/${encodeURIComponent(item.feedback_id)}`,
        {
          method: "PATCH",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...apiHeadersRef.current,
          },
          body: JSON.stringify({
            status: nextStatus,
            triage_note: noteValue || null,
          }),
        },
      );
      if (res.status === 401) {
        onUnauthorizedRef.current?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to update feedback status."));
        return;
      }

      const updated = (data.item as FeedbackItemRecord | undefined) ?? {
        ...item,
        status: nextStatus,
        triage_note: noteValue || null,
      };
      setTeamItems((prev) =>
        prev.map((row) => (row.feedback_id === updated.feedback_id ? updated : row)),
      );
      setMyItems((prev) =>
        prev.map((row) => (row.feedback_id === updated.feedback_id ? updated : row)),
      );
      setNoticeMsg(`Updated “${updated.title}” to ${nextStatus}.`);
    } catch {
      setErrorMsg("Network error while updating feedback status.");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleTextareaKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (isImeComposing(event) || event.repeat) return;
      void handleSubmit();
    }
  };

  const filteredTeamItems = useMemo(() => {
    if (triageFilter === "all") return teamItems;
    return teamItems.filter((item) => normalizeStatus(item.status) === triageFilter);
  }, [teamItems, triageFilter]);

  if (!isOpen) return null;

  return (
    <div
      className="pm-feedback-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <aside
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="feedback-drawer"
        className="pm-feedback-drawer"
      >
        <header className="pm-feedback-header">
          <div style={{ minWidth: 0 }}>
            <h2 id={titleId} className="pm-feedback-title">
              Workspace Feedback &amp; Triage
            </h2>
            <p className="pm-feedback-subtitle">
              Report issues or ideas across AI Office Suite studios (role: {normalizedRole})
            </p>
          </div>
          <button
            type="button"
            className="pm-feedback-btn"
            aria-label="Close Feedback drawer"
            onClick={onClose}
          >
            <CloseGlyph />
            <span>Esc</span>
          </button>
        </header>

        <div
          className="pm-feedback-tabs"
          role="tablist"
          aria-label="Feedback views"
          onKeyDown={(e) =>
            handleTabListKeyDown(
              e,
              canTriage ? (["submit", "triage"] as const) : (["submit"] as const),
              activeTab,
              setActiveTab,
            )
          }
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "submit"}
            tabIndex={activeTab === "submit" ? 0 : -1}
            className={`pm-feedback-tab${activeTab === "submit" ? " is-active" : ""}`}
            onClick={() => setActiveTab("submit")}
          >
            Submit &amp; My Submissions ({myItems.length})
          </button>
          {canTriage ? (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "triage"}
              tabIndex={activeTab === "triage" ? 0 : -1}
              data-testid="feedback-triage-tab"
              className={`pm-feedback-tab${activeTab === "triage" ? " is-active" : ""}`}
              onClick={() => setActiveTab("triage")}
            >
              Team Triage Queue ({teamItems.length})
            </button>
          ) : null}
        </div>

        <div className="pm-feedback-body">
          {errorMsg ? (
            <p className="pm-feedback-error" role="alert">
              {errorMsg}
            </p>
          ) : null}

          {noticeMsg ? (
            <p className="pm-feedback-notice" role="status">
              {noticeMsg}
            </p>
          ) : null}

          {activeTab === "submit" ? (
            <>
              <form className="pm-feedback-form" onSubmit={(e) => void handleSubmit(e)}>
                <div className="pm-feedback-grid-2">
                  <div className="pm-feedback-field">
                    <label className="pm-feedback-label" htmlFor={studioSelectId}>
                      Studio / Module
                    </label>
                    <select
                      id={studioSelectId}
                      className="pm-feedback-select"
                      value={studio}
                      onChange={(e) => setStudio(e.target.value as FeedbackStudioModule)}
                    >
                      {AI_OFFICE_FEEDBACK_STUDIOS.map((mod) => (
                        <option key={mod} value={mod}>
                          {mod}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="pm-feedback-field">
                    <label className="pm-feedback-label" htmlFor={deptSelectId}>
                      Department
                    </label>
                    <select
                      id={deptSelectId}
                      className="pm-feedback-select"
                      value={department}
                      onChange={(e) => setDepartment(e.target.value)}
                    >
                      {DEPARTMENTS.map((dept) => (
                        <option key={dept} value={dept}>
                          {dept}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="pm-feedback-field">
                  <span className="pm-feedback-label">Category</span>
                  <div
                    className="pm-feedback-pill-group"
                    role="group"
                    aria-label="Feedback category"
                  >
                    {CATEGORY_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={category === opt.value}
                        className={`pm-feedback-pill${category === opt.value ? " is-active" : ""}`}
                        onClick={() => setCategory(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="pm-feedback-field">
                  <span className="pm-feedback-label">Priority</span>
                  <div
                    className="pm-feedback-pill-group"
                    role="group"
                    aria-label="Feedback priority"
                  >
                    {PRIORITY_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={priority === opt.value}
                        className={`pm-feedback-pill${priority === opt.value ? " is-active" : ""}`}
                        onClick={() => setPriority(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="pm-feedback-field">
                  <label className="pm-feedback-label" htmlFor={shortTitleId}>
                    Title (optional)
                  </label>
                  <input
                    id={shortTitleId}
                    type="text"
                    maxLength={90}
                    className="pm-feedback-input"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Concise summary (auto-filled from first line if blank)"
                  />
                </div>

                <div className="pm-feedback-field">
                  <label className="pm-feedback-label" htmlFor={descId}>
                    Feedback Details (EN / ខ្មែរ)
                  </label>
                  <textarea
                    id={descId}
                    ref={descRef}
                    className="pm-feedback-textarea"
                    rows={5}
                    value={description}
                    onChange={(e) => {
                      setDescription(e.target.value);
                      setErrorMsg(null);
                    }}
                    onKeyDown={handleTextareaKeyDown}
                    placeholder="Describe the issue, Khmer rendering detail, BI visual adjustment, or feature suggestion..."
                  />
                </div>

                <div className="pm-feedback-submit-row">
                  <span className="pm-feedback-hint">Ctrl+Enter to submit</span>
                  <div style={{ display: "flex", gap: "8px" }}>
                    <button
                      type="button"
                      className="pm-feedback-btn"
                      onClick={onClose}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      data-testid="feedback-submit-btn"
                      className="pm-feedback-btn is-primary"
                      disabled={isSubmitting}
                    >
                      {isSubmitting ? "Submitting..." : "Submit Feedback"}
                    </button>
                  </div>
                </div>
              </form>

              <section
                aria-label="My feedback submissions"
                style={{ display: "grid", gap: "10px" }}
              >
                <h3 className="pm-feedback-section-title">
                  My Submissions ({myItems.length})
                </h3>
                {isLoading && myItems.length === 0 ? (
                  <p className="pm-feedback-hint" role="status">
                    Loading submissions...
                  </p>
                ) : myItems.length === 0 ? (
                  <p className="pm-feedback-hint">
                    No personal feedback submissions yet.
                  </p>
                ) : (
                  <div className="pm-feedback-list">
                    {myItems.map((item) => {
                      const normStatus = normalizeStatus(item.status);
                      return (
                        <article key={item.feedback_id} className="pm-feedback-card">
                          <div className="pm-feedback-card-top">
                            <span className={`pm-feedback-status-pill is-${normStatus}`}>
                              {normStatus}
                            </span>
                            <span className="pm-feedback-hint">
                              {formatShortTime(item.created_at)}
                            </span>
                          </div>
                          <strong className="pm-feedback-card-title">{item.title}</strong>
                          <p className="pm-feedback-card-desc">{item.description}</p>
                          <div className="pm-feedback-card-meta">
                            <span>{item.view_id ?? "Workspace"}</span>
                            <span>·</span>
                            <span>{item.category}</span>
                            <span>·</span>
                            <span>{item.priority}</span>
                          </div>
                          {item.triage_note ? (
                            <div
                              style={{
                                fontSize: "11.5px",
                                padding: "6px 8px",
                                borderRadius: "6px",
                                border: "1px solid var(--pm-border, var(--border, #cbd5e1))",
                              }}
                            >
                              <strong>Triage note:</strong> {item.triage_note}
                            </div>
                          ) : null}
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          ) : canTriage ? (
            <section
              aria-label="Team feedback triage queue"
              data-testid="feedback-triage-panel"
              style={{ display: "grid", gap: "12px" }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "10px",
                  flexWrap: "wrap",
                }}
              >
                <h3 className="pm-feedback-section-title">
                  Team Triage Queue ({filteredTeamItems.length})
                </h3>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <label className="pm-feedback-label" htmlFor={triageFilterId}>
                    Status
                  </label>
                  <select
                    id={triageFilterId}
                    className="pm-feedback-select"
                    style={{ width: "auto", minWidth: "130px" }}
                    value={triageFilter}
                    onChange={(e) =>
                      setTriageFilter(e.target.value as "all" | FeedbackStatus)
                    }
                  >
                    <option value="all">All</option>
                    {TRIAGE_STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {filteredTeamItems.length === 0 ? (
                <p className="pm-feedback-hint">
                  No team feedback entries match the current status filter.
                </p>
              ) : (
                <div className="pm-feedback-list">
                  {filteredTeamItems.map((item) => {
                    const normStatus = normalizeStatus(item.status);
                    const busy = updatingId === item.feedback_id;
                    return (
                      <article
                        key={item.feedback_id}
                        data-testid={`triage-item-${item.feedback_id}`}
                        className="pm-feedback-card"
                      >
                        <div className="pm-feedback-card-top">
                          <span className={`pm-feedback-status-pill is-${normStatus}`}>
                            {normStatus}
                          </span>
                          <span className="pm-feedback-hint">
                            {formatShortTime(item.created_at)}
                          </span>
                        </div>
                        <strong className="pm-feedback-card-title">{item.title}</strong>
                        <p className="pm-feedback-card-desc">{item.description}</p>
                        <div className="pm-feedback-card-meta">
                          <span>{item.view_id ?? "Workspace"}</span>
                          {item.department ? (
                            <>
                              <span>·</span>
                              <span>{item.department}</span>
                            </>
                          ) : null}
                          <span>·</span>
                          <span>{item.category}</span>
                          <span>·</span>
                          <span>{item.priority}</span>
                        </div>

                        <div className="pm-feedback-triage-controls">
                          <input
                            type="text"
                            className="pm-feedback-input"
                            aria-label={`Triage note for ${item.title}`}
                            placeholder="Add triage note..."
                            value={triageNotes[item.feedback_id] ?? item.triage_note ?? ""}
                            onChange={(e) =>
                              setTriageNotes((prev) => ({
                                ...prev,
                                [item.feedback_id]: e.target.value,
                              }))
                            }
                          />
                          <div className="pm-feedback-triage-actions">
                            {TRIAGE_STATUS_OPTIONS.map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                disabled={busy || normStatus === opt.value}
                                className={`pm-feedback-btn${normStatus === opt.value ? " is-primary" : ""}`}
                                onClick={() => void handleTriageUpdate(item, opt.value)}
                              >
                                Mark {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
