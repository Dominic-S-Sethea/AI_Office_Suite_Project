import { useEffect, useRef, useState } from "react";
import { useAIVisualEditor } from "../../hooks/useAIVisualEditor.tsx";
import type {
  AnnotationItem,
  AnnotationKind,
  AnnotationPoint,
} from "../../services/aiVisualEditor/visualEditorApi.ts";

interface OverlayRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export function AnnotationCanvas() {
  const {
    canEdit,
    isOpen,
    interactionMode,
    setInteractionMode,
    selectedComponentId,
    annotations,
    addAnnotation,
    undoAnnotation,
    clearAnnotations,
  } = useAIVisualEditor();

  const [tool, setTool] = useState<AnnotationKind>("box");
  const [rect, setRect] = useState<OverlayRect | null>(null);
  const [drawingBox, setDrawingBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [drawingArrow, setDrawingArrow] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [drawingPath, setDrawingPath] = useState<AnnotationPoint[]>([]);
  const [pinDraft, setPinDraft] = useState<{ x: number; y: number } | null>(null);
  const [pinText, setPinText] = useState("");
  const startRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!canEdit || !isOpen || interactionMode !== "annotate" || !selectedComponentId) {
      setRect(null);
      return;
    }

    const updateRect = () => {
      const escaped =
        typeof CSS !== "undefined" && CSS.escape
          ? CSS.escape(selectedComponentId)
          : selectedComponentId;
      const el = document.querySelector<HTMLElement>(`[data-ai-component-id="${escaped}"]`);
      if (!el) {
        setRect(null);
        return;
      }
      const r = el.getBoundingClientRect();
      setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
    };

    updateRect();
    window.addEventListener("scroll", updateRect, true);
    window.addEventListener("resize", updateRect);
    return () => {
      window.removeEventListener("scroll", updateRect, true);
      window.removeEventListener("resize", updateRect);
    };
  }, [canEdit, interactionMode, isOpen, selectedComponentId]);

  if (!canEdit || !isOpen || interactionMode !== "annotate" || !selectedComponentId || !rect) {
    return null;
  }

  const toNormalized = (clientX: number, clientY: number): AnnotationPoint => {
    const x = rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
    const y = rect.height > 0 ? Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)) : 0;
    return { x, y };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("form")) return;
    const pt = toNormalized(e.clientX, e.clientY);
    if (tool === "pin") {
      setPinDraft(pt);
      setPinText("");
      return;
    }
    e.currentTarget.setPointerCapture?.(e.pointerId);
    startRef.current = pt;
    if (tool === "box") {
      setDrawingBox({ x: pt.x, y: pt.y, w: 0, h: 0 });
    } else if (tool === "arrow") {
      setDrawingArrow({ x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
    } else if (tool === "freehand") {
      setDrawingPath([pt]);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!startRef.current) return;
    const pt = toNormalized(e.clientX, e.clientY);
    const start = startRef.current;
    if (tool === "box") {
      setDrawingBox({
        x: Math.min(start.x, pt.x),
        y: Math.min(start.y, pt.y),
        w: Math.abs(pt.x - start.x),
        h: Math.abs(pt.y - start.y),
      });
    } else if (tool === "arrow") {
      setDrawingArrow({ x1: start.x, y1: start.y, x2: pt.x, y2: pt.y });
    } else if (tool === "freehand") {
      setDrawingPath((prev) => [...prev.slice(-118), pt]);
    }
  };

  const handlePointerUp = () => {
    if (!startRef.current) return;
    startRef.current = null;

    if (tool === "box" && drawingBox && (drawingBox.w > 0.02 || drawingBox.h > 0.02)) {
      const item: AnnotationItem = {
        id: `ann-${Date.now()}`,
        type: "box",
        color: "#6366f1",
        x: drawingBox.x,
        y: drawingBox.y,
        width: drawingBox.w,
        height: drawingBox.h,
      };
      addAnnotation(item);
    } else if (
      tool === "arrow" &&
      drawingArrow &&
      Math.hypot(drawingArrow.x2 - drawingArrow.x1, drawingArrow.y2 - drawingArrow.y1) > 0.02
    ) {
      addAnnotation({
        id: `ann-${Date.now()}`,
        type: "arrow",
        color: "#f59e0b",
        x: drawingArrow.x1,
        y: drawingArrow.y1,
        x2: drawingArrow.x2,
        y2: drawingArrow.y2,
      });
    } else if (tool === "freehand" && drawingPath.length > 2) {
      addAnnotation({
        id: `ann-${Date.now()}`,
        type: "freehand",
        color: "#10b981",
        points: drawingPath,
      });
    }

    setDrawingBox(null);
    setDrawingArrow(null);
    setDrawingPath([]);
  };

  const handlePointerCancel = () => {
    startRef.current = null;
    setDrawingBox(null);
    setDrawingArrow(null);
    setDrawingPath([]);
  };

  const handleOverlayKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("form")) {
      if (e.key === "Escape") {
        e.preventDefault();
        setPinDraft(null);
        setPinText("");
      }
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setTool("pin");
      setPinDraft({ x: 0.5, y: 0.5 });
      setPinText("");
    } else if (e.key === "Escape") {
      e.preventDefault();
      handlePointerCancel();
      setPinDraft(null);
      setPinText("");
    }
  };

  return (
    <>
      <div
        data-ai-editor-ui="true"
        data-testid="ai-annotation-overlay"
        className="pm-ai-annotation-overlay"
        role="application"
        tabIndex={0}
        aria-label="Annotation overlay canvas. Drag to draw or press Enter to add a keyboard pin."
        style={{
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onKeyDown={handleOverlayKeyDown}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pm-ai-annotation-svg">
          {annotations.map((ann) => {
            if (ann.type === "box") {
              return (
                <rect
                  key={ann.id}
                  x={(ann.x ?? 0) * 100}
                  y={(ann.y ?? 0) * 100}
                  width={(ann.width ?? 0.1) * 100}
                  height={(ann.height ?? 0.1) * 100}
                  fill="rgba(99, 102, 241, 0.14)"
                  stroke={ann.color ?? "#6366f1"}
                  strokeWidth="0.9"
                />
              );
            }
            if (ann.type === "arrow") {
              return (
                <line
                  key={ann.id}
                  x1={(ann.x ?? 0) * 100}
                  y1={(ann.y ?? 0) * 100}
                  x2={(ann.x2 ?? 0.5) * 100}
                  y2={(ann.y2 ?? 0.5) * 100}
                  stroke={ann.color ?? "#f59e0b"}
                  strokeWidth="1.1"
                  strokeLinecap="round"
                />
              );
            }
            if (ann.type === "freehand" && ann.points && ann.points.length > 1) {
              const d = ann.points
                .map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.x * 100} ${p.y * 100}`)
                .join(" ");
              return (
                <path
                  key={ann.id}
                  d={d}
                  fill="none"
                  stroke={ann.color ?? "#10b981"}
                  strokeWidth="1.0"
                  strokeLinecap="round"
                />
              );
            }
            if (ann.type === "pin") {
              return (
                <circle
                  key={ann.id}
                  cx={(ann.x ?? 0.5) * 100}
                  cy={(ann.y ?? 0.5) * 100}
                  r="1.8"
                  fill="#ec4899"
                  stroke="#ffffff"
                  strokeWidth="0.6"
                />
              );
            }
            return null;
          })}

          {drawingBox ? (
            <rect
              x={drawingBox.x * 100}
              y={drawingBox.y * 100}
              width={drawingBox.w * 100}
              height={drawingBox.h * 100}
              fill="rgba(99, 102, 241, 0.18)"
              stroke="#6366f1"
              strokeWidth="0.9"
              strokeDasharray="2 1"
            />
          ) : null}

          {drawingArrow ? (
            <line
              x1={drawingArrow.x1 * 100}
              y1={drawingArrow.y1 * 100}
              x2={drawingArrow.x2 * 100}
              y2={drawingArrow.y2 * 100}
              stroke="#f59e0b"
              strokeWidth="1.1"
            />
          ) : null}

          {drawingPath.length > 1 ? (
            <path
              d={drawingPath.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x * 100} ${p.y * 100}`).join(" ")}
              fill="none"
              stroke="#10b981"
              strokeWidth="1.0"
            />
          ) : null}
        </svg>

        {annotations
          .filter((a) => a.type === "pin" && a.text)
          .map((pin) => (
            <div
              key={`${pin.id}-label`}
              className="pm-ai-annotation-pin-label"
              style={{
                left: `${(pin.x ?? 0.5) * 100}%`,
                top: `${(pin.y ?? 0.5) * 100}%`,
              }}
            >
              {pin.text}
            </div>
          ))}

        {pinDraft ? (
          <form
            className="pm-ai-annotation-pin-form"
            onSubmit={(e) => {
              e.preventDefault();
              addAnnotation({
                id: `ann-${Date.now()}`,
                type: "pin",
                color: "#ec4899",
                x: pinDraft.x,
                y: pinDraft.y,
                text: pinText.trim() || "Focus here",
              });
              setPinDraft(null);
              setPinText("");
            }}
            style={{
              left: `${pinDraft.x * 100}%`,
              top: `${pinDraft.y * 100}%`,
            }}
          >
            <input
              type="text"
              className="pm-ai-input"
              aria-label="Annotation note"
              autoFocus
              value={pinText}
              onChange={(e) => setPinText(e.target.value)}
              placeholder="Annotation note..."
            />
            <button type="submit" className="pm-ai-btn is-primary">
              Add
            </button>
          </form>
        ) : null}
      </div>

      <div
        data-ai-editor-ui="true"
        className="pm-ai-annotation-tools"
        role="toolbar"
        aria-label="Annotation drawing tools"
      >
        {(["box", "arrow", "freehand", "pin"] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            aria-pressed={tool === kind}
            className={`pm-ai-mode-btn${tool === kind ? " is-active" : ""}`}
            onClick={() => setTool(kind)}
          >
            {kind === "box" ? "Box" : kind === "arrow" ? "Arrow" : kind === "freehand" ? "Draw" : "Pin"}
          </button>
        ))}
        <span className="pm-ai-bar-sep" aria-hidden="true">|</span>
        <button
          type="button"
          className="pm-ai-mode-btn"
          disabled={annotations.length === 0}
          onClick={undoAnnotation}
        >
          Undo
        </button>
        <button
          type="button"
          className="pm-ai-mode-btn"
          disabled={annotations.length === 0}
          onClick={clearAnnotations}
        >
          Clear
        </button>
        <button
          type="button"
          className="pm-ai-mode-btn is-active"
          onClick={() => setInteractionMode("select")}
        >
          Done
        </button>
      </div>
    </>
  );
}
