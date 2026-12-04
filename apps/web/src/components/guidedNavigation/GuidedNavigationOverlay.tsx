import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { trapDialogTabKey } from "../../lib/apiClient.ts";
import { useGuidedNavigation } from "../../hooks/useGuidedNavigation.tsx";
import { resolveNavigationIntent } from "../../services/guidedNavigation/intentResolver.ts";
import {
  NAVIGATION_REGISTRY,
  type GuidedTourMode,
} from "../../services/guidedNavigation/navigationRegistry.ts";
import { GuidedCursor } from "./GuidedCursor.tsx";
import { NavigationHighlight } from "./NavigationHighlight.tsx";
import { VoiceNavigationButton } from "./VoiceNavigationButton.tsx";
import "./GuidedNavigation.css";

const MODE_OPTIONS: ReadonlyArray<{ id: GuidedTourMode; label: string }> = [
  { id: "show_me", label: "Show Me" },
  { id: "step_by_step", label: "Step-by-Step" },
  { id: "go_directly", label: "Go Directly" },
];

export function GuidedNavigationOverlay() {
  const {
    status,
    mode,
    preferredMode,
    destination,
    activeSteps,
    currentStepIndex,
    currentStep,
    targetBox,
    cursorPos,
    isClicking,
    reducedMotion,
    statusMessage,
    practiceHintVisible,
    pickerOpen,
    role,
    closePicker,
    startTour,
    startFromQuery,
    pause,
    resume,
    nextStep,
    prevStep,
    repeat,
    cancel,
    startPractice,
    revealPracticeHint,
    setPreferredMode,
  } = useGuidedNavigation();

  const pickerTitleId = useId();
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const queryInputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const [voiceLang, setVoiceLang] = useState<"en-US" | "km-KH">("en-US");

  useEffect(() => {
    if (!pickerOpen) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const rafId = window.requestAnimationFrame(() => {
      queryInputRef.current?.focus();
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closePicker();
        return;
      }
      trapDialogTabKey(pickerRef.current, event);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown, true);
      if (previousFocusRef.current && previousFocusRef.current.isConnected) {
        previousFocusRef.current.focus();
      }
      previousFocusRef.current = null;
    };
  }, [closePicker, pickerOpen]);

  const intentResolution = useMemo(
    () => (query.trim() ? resolveNavigationIntent(query, role) : null),
    [query, role],
  );

  const visibleDestinations = useMemo(() => {
    if (!query.trim()) return NAVIGATION_REGISTRY;
    if (intentResolution && intentResolution.matches.length > 0) {
      return intentResolution.matches.map((m) => m.destination);
    }
    const lower = query.trim().toLowerCase();
    return NAVIGATION_REGISTRY.filter(
      (dest) =>
        dest.name.toLowerCase().includes(lower) ||
        (dest.nameKm ?? "").toLowerCase().includes(lower) ||
        dest.description.toLowerCase().includes(lower) ||
        dest.keywords.some((kw) => kw.toLowerCase().includes(lower)),
    );
  }, [intentResolution, query]);

  if (typeof document === "undefined") {
    return null;
  }

  const showTourOverlay = status !== "IDLE";
  if (!showTourOverlay && !pickerOpen) {
    return null;
  }

  const isErrorOrDenial =
    status === "PERMISSION_DENIED" ||
    status === "MUTATION_REFUSED" ||
    status === "TARGET_NOT_FOUND" ||
    status === "ABORTED_ELEMENT_REPLACED";

  const showAnimatedCursor =
    !isErrorOrDenial &&
    !reducedMotion &&
    mode !== "practice" &&
    (status === "ACTIVE" || status === "PAUSED" || status === "COMPLETED");

  const overlayContent = (
    <>
      {pickerOpen ? (
        <div
          className="pm-guided-picker-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) closePicker();
          }}
        >
          <div
            ref={pickerRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={pickerTitleId}
            data-testid="guided-navigation-picker"
            className="pm-guided-picker-dialog"
          >
            <div className="pm-guided-picker-header">
              <h2 id={pickerTitleId} className="pm-guided-picker-title">
                Guided Navigation (EN / ខ្មែរ)
              </h2>
              <button
                type="button"
                className="pm-guided-btn"
                aria-label="Close Guided Navigation"
                onClick={closePicker}
              >
                Esc
              </button>
            </div>

            <form
              className="pm-guided-picker-search-row"
              onSubmit={(event) => {
                event.preventDefault();
                if (query.trim()) {
                  startFromQuery(query);
                }
              }}
            >
              <input
                ref={queryInputRef}
                type="search"
                className="pm-guided-search-input"
                aria-label="Ask where a studio or setting lives"
                placeholder="Ask in English or ខ្មែរ (e.g. Power BI, ឯកសារថ្មី, Embedded MCP)..."
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <button type="submit" className="pm-guided-btn is-primary">
                Guide Me
              </button>
              <VoiceNavigationButton
                language={voiceLang}
                onTranscript={(text, isFinal) => {
                  setQuery(text);
                  if (isFinal) {
                    startFromQuery(text);
                  }
                }}
              />
            </form>

            <div className="pm-guided-mode-row">
              <div
                className="pm-guided-mode-pills"
                role="group"
                aria-label="Guided tour mode"
              >
                {MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={preferredMode === opt.id}
                    className={`pm-guided-btn${preferredMode === opt.id ? " is-active" : ""}`}
                    onClick={() => setPreferredMode(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div
                className="pm-guided-mode-pills"
                role="group"
                aria-label="Voice recognition language"
              >
                <button
                  type="button"
                  aria-pressed={voiceLang === "en-US"}
                  className={`pm-guided-btn${voiceLang === "en-US" ? " is-active" : ""}`}
                  onClick={() => setVoiceLang("en-US")}
                >
                  EN
                </button>
                <button
                  type="button"
                  aria-pressed={voiceLang === "km-KH"}
                  className={`pm-guided-btn${voiceLang === "km-KH" ? " is-active" : ""}`}
                  onClick={() => setVoiceLang("km-KH")}
                >
                  ខ្មែរ
                </button>
              </div>
            </div>

            {intentResolution &&
            (intentResolution.status === "MUTATION_REFUSED" ||
              intentResolution.status === "PERMISSION_DENIED" ||
              intentResolution.status === "NO_MATCH") ? (
              <div
                role="status"
                style={{
                  padding: "8px 10px",
                  borderRadius: "8px",
                  border: "1px solid var(--pm-border-strong, var(--border-strong, #64748b))",
                  fontSize: "12px",
                  lineHeight: 1.5,
                }}
              >
                {intentResolution.message}
              </div>
            ) : null}

            <div
              className="pm-guided-dest-list"
              role="list"
              aria-label="Guided destinations"
            >
              {visibleDestinations.map((dest) => (
                <div key={dest.id} role="listitem">
                  <button
                    type="button"
                    data-testid={`guided-dest-${dest.id}`}
                    className="pm-guided-dest-card"
                    onClick={() => startTour(dest.id)}
                  >
                    <span className="pm-guided-dest-meta">
                      <span>{dest.category}</span>
                      <span>{dest.steps.length} steps</span>
                    </span>
                    <strong className="pm-guided-dest-title">
                      {dest.name}
                      {dest.nameKm ? ` · ${dest.nameKm}` : ""}
                    </strong>
                    <span className="pm-guided-dest-desc">{dest.description}</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {showTourOverlay ? (
        <div
          data-testid="guided-navigation-overlay"
          data-tour-status={status}
          data-tour-mode={mode}
          className="pm-guided-overlay"
        >
          <GuidedCursor
            x={cursorPos.x}
            y={cursorPos.y}
            isClicking={isClicking}
            visible={showAnimatedCursor}
          />

          {!isErrorOrDenial && destination && currentStep ? (
            <NavigationHighlight
              targetBox={targetBox}
              stepNumber={currentStepIndex + 1}
              totalSteps={Math.max(1, activeSteps.length)}
              instruction={currentStep.instruction}
              destinationName={destination.name}
              fasterTip={destination.fasterTip}
              isCompleted={status === "COMPLETED"}
              isPracticeMode={mode === "practice"}
              practiceHintVisible={practiceHintVisible}
            />
          ) : null}

          <div
            role={isErrorOrDenial ? "alert" : "toolbar"}
            aria-label="Guided navigation controls"
            data-testid="guided-navigation-controls"
            className={`pm-guided-controls${isErrorOrDenial ? " is-error" : ""}`}
          >
            <span className="pm-guided-status-text">
              {isErrorOrDenial
                ? statusMessage
                : status === "COMPLETED"
                  ? `Here is ${destination?.name ?? "your destination"}`
                  : `${destination?.name ?? "Guided Tour"} (${currentStepIndex + 1}/${Math.max(1, activeSteps.length)})`}
            </span>

            {!isErrorOrDenial ? (
              <>
                {mode === "show_me" && status === "ACTIVE" ? (
                  <button
                    type="button"
                    className="pm-guided-btn"
                    onClick={pause}
                  >
                    Pause
                  </button>
                ) : null}

                {mode === "show_me" && status === "PAUSED" ? (
                  <button
                    type="button"
                    className="pm-guided-btn is-primary"
                    onClick={resume}
                  >
                    Resume
                  </button>
                ) : null}

                {(mode === "step_by_step" || status === "PAUSED") &&
                currentStepIndex > 0 ? (
                  <button
                    type="button"
                    className="pm-guided-btn"
                    onClick={prevStep}
                  >
                    Prev
                  </button>
                ) : null}

                {(mode === "step_by_step" || status === "PAUSED") &&
                status !== "COMPLETED" ? (
                  <button
                    type="button"
                    className="pm-guided-btn is-primary"
                    onClick={nextStep}
                  >
                    Next Step
                  </button>
                ) : null}

                {mode === "practice" &&
                status === "ACTIVE" &&
                !practiceHintVisible ? (
                  <button
                    type="button"
                    className="pm-guided-btn"
                    onClick={revealPracticeHint}
                  >
                    Show Hint
                  </button>
                ) : null}

                {status === "COMPLETED" ? (
                  <>
                    <button
                      type="button"
                      className="pm-guided-btn"
                      onClick={repeat}
                    >
                      Repeat
                    </button>
                    <button
                      type="button"
                      className="pm-guided-btn is-primary"
                      onClick={startPractice}
                    >
                      Practice It Yourself
                    </button>
                  </>
                ) : null}
              </>
            ) : null}

            <button
              type="button"
              className="pm-guided-btn"
              onClick={() => cancel("user")}
            >
              {isErrorOrDenial || status === "COMPLETED"
                ? "Dismiss (Esc)"
                : "Stop (Esc)"}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );

  return createPortal(overlayContent, document.body);
}
