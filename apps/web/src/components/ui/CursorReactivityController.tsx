import { useEffect, useState } from "react";
import type { MotionSpeedId } from "../../theme/ThemeProvider.tsx";

export interface CursorReactivityControllerProps {
  motionSpeed?: MotionSpeedId;
  reducedMotion?: boolean;
  highContrast?: boolean;
}

const IGNORE_SELECTOR = [
  "[data-cursor-ignore='true']",
  "[data-authoring-clarity='true']",
  ".page-sheet",
  ".spreadsheet-grid-table",
  ".bi-canvas-precision",
  ".presentation-slide-stage",
  ".ProseMirror",
  "[contenteditable='true']",
  "canvas",
  "input",
  "textarea",
  "select",
  "[role='dialog']",
  ".pm-switch",
].join(", ");

const PANEL_SELECTOR = [
  ".pm-glass-panel",
  ".workspace-subpanel",
  ".drawer-panel",
].join(", ");

const CONTROL_SELECTOR = [
  ".pm-theme-card",
  ".pm-font-card",
  ".pm-resolution-card",
  ".pm-sound-pack-card",
  ".pm-bento-kpi-card",
  ".pm-primary-button",
  ".pm-secondary-button",
  ".pm-color-swatch-card",
  ".kpi-mini-card",
  ".presentation-thumb-card",
  ".doc-item",
  ".btn",
  ".studio-tab",
  ".fixed-header-btn",
  ".vertical-subheader-btn",
  ".theme-switcher-btn",
].join(", ");

interface RippleItem {
  id: number;
  x: number;
  y: number;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function clearElementVars(el: HTMLElement): void {
  delete el.dataset.pmCursor;
  el.style.removeProperty("--pm-tilt-x");
  el.style.removeProperty("--pm-tilt-y");
  el.style.removeProperty("--pm-mag-x");
  el.style.removeProperty("--pm-mag-y");
}

function clearPanelVars(panel: HTMLElement): void {
  delete panel.dataset.pmPanelHover;
}

export function CursorReactivityController({
  motionSpeed = "cinematic",
  reducedMotion = false,
  highContrast = false,
}: CursorReactivityControllerProps) {
  const [ripples, setRipples] = useState<RippleItem[]>([]);
  const [systemReduced, setSystemReduced] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    setSystemReduced(Boolean(mql.matches));
    const onChange = (e: MediaQueryListEvent) => setSystemReduced(Boolean(e.matches));
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    return undefined;
  }, []);

  const isDisabled = reducedMotion || motionSpeed === "reduced" || systemReduced;

  useEffect(() => {
    if (
      isDisabled ||
      typeof window === "undefined" ||
      typeof document === "undefined"
    ) {
      return;
    }

    let rafId: number | null = null;
    let pendingEvent: { x: number; y: number; target: Element | null } | null = null;
    let activeControl: HTMLElement | null = null;
    let activePanel: HTMLElement | null = null;
    let nearControls: HTMLElement[] = [];
    const rippleTimers: number[] = [];

    const motionScale = motionSpeed === "balanced" ? 0.55 : 1;

    const resetTracked = () => {
      if (activeControl) {
        clearElementVars(activeControl);
        activeControl = null;
      }
      if (activePanel) {
        clearPanelVars(activePanel);
        activePanel = null;
      }
      for (const el of nearControls) {
        if (el.dataset.pmCursor === "near") {
          delete el.dataset.pmCursor;
        }
      }
      nearControls = [];
    };

    const flushFrame = () => {
      rafId = null;
      const frame = pendingEvent;
      pendingEvent = null;
      if (!frame) return;

      const root = document.documentElement;
      root.style.setProperty("--pm-global-cursor-x", `${Math.round(frame.x)}px`);
      root.style.setProperty("--pm-global-cursor-y", `${Math.round(frame.y)}px`);

      const targetEl = frame.target instanceof Element ? frame.target : null;
      if (!targetEl || targetEl.closest(IGNORE_SELECTOR)) {
        resetTracked();
        return;
      }

      const nextControl = targetEl.closest(CONTROL_SELECTOR) as HTMLElement | null;
      const nextPanel = targetEl.closest(PANEL_SELECTOR) as HTMLElement | null;

      // Batch all DOM layout reads BEFORE mutating styles/datasets
      const controlRect =
        nextControl && !nextControl.closest(IGNORE_SELECTOR)
          ? nextControl.getBoundingClientRect()
          : null;

      const siblingNearReads: Array<{ el: HTMLElement; rect: DOMRect }> = [];
      if (nextPanel && !nextPanel.closest(IGNORE_SELECTOR)) {
        const candidates = nextPanel.querySelectorAll(CONTROL_SELECTOR);
        for (let i = 0; i < candidates.length && i < 24; i += 1) {
          const cand = candidates[i] as HTMLElement;
          if (cand === nextControl || cand.closest(IGNORE_SELECTOR)) continue;
          siblingNearReads.push({ el: cand, rect: cand.getBoundingClientRect() });
        }
      }

      // Now perform DOM writes
      if (activePanel && activePanel !== nextPanel) {
        clearPanelVars(activePanel);
      }
      activePanel = nextPanel && !nextPanel.closest(IGNORE_SELECTOR) ? nextPanel : null;
      if (activePanel) {
        activePanel.dataset.pmPanelHover = "true";
      }

      if (activeControl && activeControl !== nextControl) {
        clearElementVars(activeControl);
      }

      for (const prevNear of nearControls) {
        if (prevNear !== nextControl && prevNear.dataset.pmCursor === "near") {
          delete prevNear.dataset.pmCursor;
        }
      }
      nearControls = [];

      if (nextControl && controlRect && controlRect.width > 0 && controlRect.height > 0) {
        activeControl = nextControl;
        const relX = clamp((frame.x - controlRect.left) / controlRect.width - 0.5, -0.5, 0.5);
        const relY = clamp((frame.y - controlRect.top) / controlRect.height - 0.5, -0.5, 0.5);
        const tiltY = Number((relX * 5.2 * motionScale).toFixed(2));
        const tiltX = Number((-relY * 5.2 * motionScale).toFixed(2));
        const magX = Number((relX * 4 * motionScale).toFixed(2));
        const magY = Number((relY * 4 * motionScale).toFixed(2));
        nextControl.dataset.pmCursor = "active";
        nextControl.style.setProperty("--pm-tilt-x", `${tiltX}deg`);
        nextControl.style.setProperty("--pm-tilt-y", `${tiltY}deg`);
        nextControl.style.setProperty("--pm-mag-x", `${magX}px`);
        nextControl.style.setProperty("--pm-mag-y", `${magY}px`);
      } else {
        activeControl = null;
      }

      for (const { el, rect } of siblingNearReads) {
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const dist = Math.hypot(frame.x - cx, frame.y - cy);
        if (dist <= 220) {
          el.dataset.pmCursor = "near";
          nearControls.push(el);
        }
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (e.pointerType && e.pointerType !== "mouse" && e.pointerType !== "pen") {
        return;
      }
      pendingEvent = {
        x: e.clientX,
        y: e.clientY,
        target: e.target instanceof Element ? e.target : null,
      };
      if (rafId === null) {
        rafId = window.requestAnimationFrame(flushFrame);
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const targetEl = e.target instanceof Element ? e.target : null;
      if (!targetEl || targetEl.closest(IGNORE_SELECTOR)) return;

      const id = Date.now() + Math.floor(Math.random() * 1000);
      setRipples((prev) => [...prev.slice(-4), { id, x: e.clientX, y: e.clientY }]);
      const tid = window.setTimeout(() => {
        setRipples((prev) => prev.filter((item) => item.id !== id));
      }, 540);
      rippleTimers.push(tid);
    };

    const handlePointerLeave = () => {
      resetTracked();
    };

    document.addEventListener("pointermove", handlePointerMove, { passive: true });
    document.addEventListener("pointerdown", handlePointerDown, { passive: true });
    document.addEventListener("mouseleave", handlePointerLeave, { passive: true });

    return () => {
      document.removeEventListener("pointermove", handlePointerMove);
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("mouseleave", handlePointerLeave);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      for (const tid of rippleTimers) {
        window.clearTimeout(tid);
      }
      resetTracked();
    };
  }, [isDisabled, motionSpeed]);

  if (isDisabled) return null;

  return (
    <div className="pm-cursor-fx-layer" aria-hidden="true">
      {!highContrast && <div className="pm-cursor-ambient-aura" />}
      <div className="pm-click-ripple-host">
        {ripples.map((r) => (
          <span
            key={r.id}
            className="pm-click-ripple"
            style={
              {
                "--pm-ripple-x": `${r.x}px`,
                "--pm-ripple-y": `${r.y}px`,
              } as React.CSSProperties
            }
          />
        ))}
      </div>
    </div>
  );
}
