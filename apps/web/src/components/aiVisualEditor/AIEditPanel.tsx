import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useAIVisualEditor } from "../../hooks/useAIVisualEditor.tsx";
import { isImeComposing } from "../../lib/tabListKeyboard.ts";

const PANEL_POS_STORAGE_KEY = "pm-ai-edit-panel-pos";

interface PanelPosition {
  x: number;
  y: number;
}

const QUICK_PROMPTS = [
  "Make padding compact with 12px rounded corners",
  "Subtle glass backdrop blur & border",
  "Sovereign Cobalt accent highlight",
  "Elevated soft shadow & 16px gap",
];

function clampPanelPosition(x: number, y: number, width = 390): PanelPosition {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const safeW = Math.min(Math.max(width || 390, 260), Math.max(260, vw - 16));
  const maxX = Math.max(8, vw - safeW - 8);
  const maxY = Math.max(8, vh - 88);
  return {
    x: Math.round(Math.max(8, Math.min(x, maxX))),
    y: Math.round(Math.max(8, Math.min(y, maxY))),
  };
}

function readStoredPanelPosition(): PanelPosition | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PANEL_POS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
    if (
      typeof parsed?.x === "number" &&
      Number.isFinite(parsed.x) &&
      typeof parsed?.y === "number" &&
      Number.isFinite(parsed.y)
    ) {
      return clampPanelPosition(parsed.x, parsed.y);
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

function writeStoredPanelPosition(pos: PanelPosition | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!pos) {
      window.localStorage.removeItem(PANEL_POS_STORAGE_KEY);
    } else {
      window.localStorage.setItem(PANEL_POS_STORAGE_KEY, JSON.stringify(pos));
    }
  } catch {
    // Ignore storage errors
  }
}

function ArrowGlyph({ rotated = false }: { rotated?: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ transform: rotated ? "rotate(180deg)" : undefined }}
    >
      <line x1="5" y1="12" x2="19" y2="12" />
      <polyline points="12 5 19 12 12 19" />
    </svg>
  );
}

function ChevronGlyph({ expanded }: { expanded: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ transform: expanded ? "rotate(180deg)" : undefined }}
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function CloseGlyph() {
  return (
    <svg
      width="14"
      height="14"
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

export function AIEditPanel({ role }: { role?: string | null }) {
  const {
    canEdit,
    isOpen,
    interactionMode,
    setInteractionMode,
    components,
    selectedComponentId,
    selectedDefinition,
    selectedParentId,
    selectComponent,
    selectParentComponent,
    overrides,
    annotations,
    clearAnnotations,
    activeProposal,
    previewMode,
    setPreviewMode,
    revisions,
    promptDraft,
    setPromptDraft,
    loading,
    applying,
    error,
    statusBanner,
    submitPrompt,
    refineWithPrompt,
    applyCurrentProposal,
    discardCurrentProposal,
    rollbackToRevision,
    resetSelectedComponent,
    closeEditor,
  } = useAIVisualEditor();

  const componentSelectId = useId();
  const promptInputId = useId();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [panelPosition, setPanelPosition] = useState<PanelPosition | null>(() =>
    readStoredPanelPosition(),
  );
  const latestPosRef = useRef<PanelPosition | null>(panelPosition);
  latestPosRef.current = panelPosition;
  const dragStateRef = useRef<{
    pointerStartX: number;
    pointerStartY: number;
    originX: number;
    originY: number;
    width: number;
  } | null>(null);

  const effectiveOwner = role ? role.toLowerCase() === "owner" : canEdit;

  useEffect(() => {
    if (!isDragging) return;
    const onMove = (event: PointerEvent | MouseEvent) => {
      const ds = dragStateRef.current;
      if (!ds) return;
      const dx = event.clientX - ds.pointerStartX;
      const dy = event.clientY - ds.pointerStartY;
      const next = clampPanelPosition(ds.originX + dx, ds.originY + dy, ds.width);
      latestPosRef.current = next;
      setPanelPosition(next);
    };
    const onEnd = () => {
      if (!dragStateRef.current) return;
      dragStateRef.current = null;
      setIsDragging(false);
      writeStoredPanelPosition(latestPosRef.current);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    window.addEventListener("mouseup", onEnd);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      window.removeEventListener("mouseup", onEnd);
    };
  }, [isDragging]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => {
      if (!latestPosRef.current) return;
      const measuredW = panelRef.current?.getBoundingClientRect().width || 390;
      const clamped = clampPanelPosition(latestPosRef.current.x, latestPosRef.current.y, measuredW);
      latestPosRef.current = clamped;
      setPanelPosition(clamped);
      writeStoredPanelPosition(clamped);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  if (!effectiveOwner || !isOpen) return null;

  const hasSavedOverride = selectedComponentId ? Boolean(overrides[selectedComponentId]) : false;

  const measurePanelOrigin = (): { originX: number; originY: number; width: number } => {
    const rect = panelRef.current?.getBoundingClientRect();
    if (rect && rect.width > 0) {
      return { originX: rect.left, originY: rect.top, width: rect.width };
    }
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const width = Math.min(390, Math.max(260, vw - 24));
    return {
      originX: panelPosition?.x ?? Math.max(16, vw - width - 16),
      originY: panelPosition?.y ?? 66,
      width,
    };
  };

  const beginPanelDrag = (clientX: number, clientY: number, target: EventTarget | null) => {
    if (dragStateRef.current) return;
    if (target instanceof HTMLElement && target.closest("button, a, input, select, textarea")) {
      return;
    }
    const { originX, originY, width } = measurePanelOrigin();
    const initialClamped = clampPanelPosition(originX, originY, width);
    dragStateRef.current = {
      pointerStartX: clientX,
      pointerStartY: clientY,
      originX: initialClamped.x,
      originY: initialClamped.y,
      width,
    };
    latestPosRef.current = initialClamped;
    setPanelPosition(initialClamped);
    setIsDragging(true);
  };

  const handleHeaderPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== undefined && event.button !== 0) return;
    beginPanelDrag(event.clientX, event.clientY, event.target);
  };

  const handleHeaderMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== undefined && event.button !== 0) return;
    beginPanelDrag(event.clientX, event.clientY, event.target);
  };

  const handleDragHandleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight" &&
      event.key !== "ArrowUp" &&
      event.key !== "ArrowDown"
    ) {
      return;
    }
    event.preventDefault();
    const step = event.shiftKey ? 48 : 24;
    const { originX, originY, width } = measurePanelOrigin();
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    const next = clampPanelPosition(originX + dx, originY + dy, width);
    latestPosRef.current = next;
    setPanelPosition(next);
    writeStoredPanelPosition(next);
  };

  const isDockedLeft =
    panelPosition !== null &&
    panelPosition.x <
      Math.max(80, ((typeof window !== "undefined" ? window.innerWidth : 1280) - 390) / 2);

  const handleToggleDockSide = () => {
    if (isDockedLeft) {
      latestPosRef.current = null;
      setPanelPosition(null);
      writeStoredPanelPosition(null);
    } else {
      const { originY, width } = measurePanelOrigin();
      const leftPos = clampPanelPosition(16, originY || 66, width);
      latestPosRef.current = leftPos;
      setPanelPosition(leftPos);
      writeStoredPanelPosition(leftPos);
    }
  };

  const resetPanelDock = () => {
    latestPosRef.current = null;
    setPanelPosition(null);
    writeStoredPanelPosition(null);
  };

  const proposedVarEntries = activeProposal
    ? Object.entries(activeProposal.proposedVars ?? {})
    : [];

  return (
    <aside
      ref={panelRef}
      data-ai-editor-ui="true"
      data-testid="ai-visual-editor-panel"
      className={`pm-ai-edit-panel${panelPosition ? " is-floating" : ""}${panelCollapsed ? " is-collapsed" : ""}${isDragging ? " is-dragging" : ""}`}
      style={
        panelPosition
          ? { left: `${panelPosition.x}px`, top: `${panelPosition.y}px` }
          : undefined
      }
      aria-label="Edit with AI inspector"
    >
      <div
        className="pm-ai-panel-drag-handle"
        data-testid="ai-edit-panel-drag-handle"
        role="group"
        tabIndex={0}
        aria-label="Move Edit with AI panel (drag or use arrow keys; double-click to reset dock)"
        title="Drag to move panel (double-click to reset right dock)"
        onPointerDown={handleHeaderPointerDown}
        onMouseDown={handleHeaderMouseDown}
        onKeyDown={handleDragHandleKeyDown}
        onDoubleClick={resetPanelDock}
      >
        <div className="pm-ai-panel-title-row">
          <span className="pm-ai-panel-grip" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
            <span />
            <span />
          </span>
          <div style={{ minWidth: 0 }}>
            <strong className="pm-ai-panel-heading">AI Visual Editor</strong>
            <small className="pm-ai-panel-subheading">
              {selectedDefinition
                ? `${selectedDefinition.label} (${selectedDefinition.componentId})`
                : "Owner-only live CSS token inspector"}
            </small>
          </div>
        </div>
        <div className="pm-ai-panel-header-actions">
          <button
            type="button"
            className="pm-ai-icon-btn"
            data-testid="ai-edit-panel-dock-toggle"
            aria-label={isDockedLeft ? "Move panel to right side" : "Move panel to left side"}
            onClick={handleToggleDockSide}
          >
            <ArrowGlyph rotated={!isDockedLeft} />
          </button>
          <button
            type="button"
            className="pm-ai-icon-btn"
            data-testid="ai-edit-panel-collapse-toggle"
            aria-expanded={!panelCollapsed}
            aria-label={panelCollapsed ? "Expand panel" : "Collapse panel"}
            onClick={() => setPanelCollapsed((prev) => !prev)}
          >
            <ChevronGlyph expanded={!panelCollapsed} />
          </button>
          <button
            type="button"
            className="pm-ai-icon-btn"
            aria-label="Close Edit with AI panel"
            onClick={closeEditor}
          >
            <CloseGlyph />
          </button>
        </div>
      </div>

      {!panelCollapsed ? (
        <>
          <div className="pm-ai-panel-section">
            <label className="pm-ai-field-label" htmlFor={componentSelectId}>
              Target UI Component
            </label>
            <select
              id={componentSelectId}
              className="pm-ai-select"
              value={selectedComponentId ?? ""}
              onChange={(e) => {
                if (e.target.value) selectComponent(e.target.value);
              }}
            >
              <option value="">Choose or click a component on screen...</option>
              {components.map((comp) => (
                <option key={comp.componentId} value={comp.componentId}>
                  {comp.label} ({comp.componentId})
                </option>
              ))}
            </select>

            {selectedComponentId ? (
              <div className="pm-ai-chip-row">
                {selectedParentId ? (
                  <button
                    type="button"
                    className="pm-ai-chip"
                    onClick={selectParentComponent}
                  >
                    Select Parent
                  </button>
                ) : null}
                <button
                  type="button"
                  className="pm-ai-chip"
                  onClick={() =>
                    setInteractionMode(interactionMode === "annotate" ? "select" : "annotate")
                  }
                >
                  {interactionMode === "annotate"
                    ? "Stop Annotating"
                    : annotations.length > 0
                      ? `Annotate (${annotations.length})`
                      : "Annotate Region"}
                </button>
                {hasSavedOverride ? (
                  <button
                    type="button"
                    className="pm-ai-chip"
                    disabled={applying}
                    onClick={() => void resetSelectedComponent()}
                  >
                    Reset Default
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="pm-ai-panel-section">
            <label className="pm-ai-field-label" htmlFor={promptInputId}>
              Describe your visual change
            </label>
            <textarea
              id={promptInputId}
              ref={textareaRef}
              className="pm-ai-textarea"
              rows={3}
              disabled={!selectedComponentId || loading || applying}
              value={promptDraft}
              onChange={(e) => setPromptDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  if (isImeComposing(e) || e.repeat) return;
                  if (activeProposal && activeProposal.status === "proposed") {
                    void refineWithPrompt(promptDraft);
                  } else {
                    void submitPrompt();
                  }
                }
              }}
              placeholder={
                selectedDefinition
                  ? `e.g. "Compact padding & 12px radius on ${selectedDefinition.label}"`
                  : "Select a component above first..."
              }
            />

            {annotations.length > 0 ? (
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  fontSize: "11px",
                }}
              >
                <span>{annotations.length} annotation(s) attached</span>
                <button type="button" className="pm-ai-chip" onClick={clearAnnotations}>
                  Clear
                </button>
              </div>
            ) : null}

            <div className="pm-ai-chip-row">
              {QUICK_PROMPTS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  className="pm-ai-chip"
                  disabled={!selectedComponentId || loading}
                  onClick={() => {
                    setPromptDraft(chip);
                    void submitPrompt(chip);
                  }}
                >
                  {chip}
                </button>
              ))}
            </div>

            <button
              type="button"
              data-testid="ai-visual-editor-submit"
              className="pm-ai-btn is-primary"
              disabled={!selectedComponentId || !promptDraft.trim() || loading || applying}
              onClick={() => {
                if (activeProposal && activeProposal.status === "proposed") {
                  void refineWithPrompt(promptDraft);
                } else {
                  void submitPrompt();
                }
              }}
            >
              {loading
                ? "Generating Preview..."
                : activeProposal && activeProposal.status === "proposed"
                  ? "Refine Preview"
                  : "Generate Preview"}
            </button>
          </div>

          {error ? (
            <div role="alert" className="pm-ai-error-box">
              {error}
            </div>
          ) : null}

          {statusBanner ? (
            <div role="status" className="pm-ai-status-box">
              {statusBanner}
            </div>
          ) : null}

          {activeProposal && activeProposal.status === "proposed" ? (
            <div className="pm-ai-panel-section" data-testid="ai-visual-editor-proposal">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "8px",
                }}
              >
                <strong style={{ fontSize: "12px" }}>Live Preview</strong>
                <div className="pm-ai-preview-tabs" role="group" aria-label="Preview state">
                  <button
                    type="button"
                    className={`pm-ai-chip${previewMode === "before" ? " is-active" : ""}`}
                    onClick={() => setPreviewMode("before")}
                  >
                    Before
                  </button>
                  <button
                    type="button"
                    className={`pm-ai-chip${previewMode === "after" ? " is-active" : ""}`}
                    onClick={() => setPreviewMode("after")}
                  >
                    After
                  </button>
                </div>
              </div>

              <p style={{ margin: 0, fontSize: "12px", lineHeight: 1.5 }}>
                {activeProposal.summary}
              </p>

              {activeProposal.warnings.length > 0 ? (
                <div style={{ fontSize: "11px" }}>
                  {activeProposal.warnings.map((w, idx) => (
                    <div key={idx}>{w}</div>
                  ))}
                </div>
              ) : null}

              {proposedVarEntries.length > 0 || activeProposal.proposedCss ? (
                <table className="pm-ai-diff-table">
                  <thead>
                    <tr>
                      <th>Token / Rule</th>
                      <th>Proposed Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {proposedVarEntries.map(([key, val]) => (
                      <tr key={key}>
                        <td>
                          <code>{key}</code>
                        </td>
                        <td>
                          <strong>{val}</strong>
                        </td>
                      </tr>
                    ))}
                    {activeProposal.proposedCss ? (
                      <tr>
                        <td>
                          <code>customCss</code>
                        </td>
                        <td>
                          <strong>{activeProposal.proposedCss}</strong>
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              ) : null}

              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  data-testid="ai-visual-editor-apply"
                  className="pm-ai-btn is-primary"
                  disabled={applying}
                  onClick={() => void applyCurrentProposal()}
                >
                  {applying ? "Applying..." : "Apply Changes"}
                </button>
                <button
                  type="button"
                  className="pm-ai-btn"
                  onClick={() => textareaRef.current?.focus()}
                >
                  Refine
                </button>
                <button
                  type="button"
                  className="pm-ai-btn"
                  onClick={() => void discardCurrentProposal()}
                >
                  Discard
                </button>
              </div>
            </div>
          ) : null}

          {selectedComponentId ? (
            <div className="pm-ai-panel-section">
              <button
                type="button"
                className="pm-ai-chip"
                style={{ justifySelf: "start" }}
                onClick={() => setHistoryOpen((v) => !v)}
              >
                {historyOpen
                  ? "Hide Revision History"
                  : `Revision History (${revisions.length})`}
              </button>

              {historyOpen ? (
                revisions.length === 0 ? (
                  <small style={{ fontSize: "11.5px" }}>
                    No saved revisions for this component yet.
                  </small>
                ) : (
                  <div className="pm-ai-revision-list">
                    {revisions.map((rev, idx) => (
                      <div key={rev.revisionId} className="pm-ai-revision-row">
                        <div style={{ minWidth: 0 }}>
                          <strong>rev #{rev.revisionNumber}</strong>
                          {idx === 0 ? " · latest" : ""}
                          <div style={{ fontSize: "11px" }}>{rev.summary}</div>
                        </div>
                        <button
                          type="button"
                          className="pm-ai-chip"
                          disabled={applying}
                          onClick={() => void rollbackToRevision(rev.revisionId)}
                        >
                          Rollback
                        </button>
                      </div>
                    ))}
                  </div>
                )
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </aside>
  );
}
