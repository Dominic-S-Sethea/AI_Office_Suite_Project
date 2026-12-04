import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  canRoleAccessDestination,
  formatRequiredPermissionLabel,
  getDestinationById,
  type GuidedStepDefinition,
  type GuidedTourMode,
  type GuidedUiContext,
  type NavigationDestination,
} from "../services/guidedNavigation/navigationRegistry.ts";
import {
  resolveNavigationIntent,
  type IntentResolutionResult,
} from "../services/guidedNavigation/intentResolver.ts";
import {
  buildEffectiveSteps,
  isReducedMotionPreferred,
  measureElementBox,
  resolveStepElement,
  verifySafeClickTarget,
  type TargetBox,
} from "../services/guidedNavigation/navigationController.ts";

export type GuidedTourStatus =
  | "IDLE"
  | "ACTIVE"
  | "PAUSED"
  | "COMPLETED"
  | "PERMISSION_DENIED"
  | "MUTATION_REFUSED"
  | "TARGET_NOT_FOUND"
  | "ABORTED_ELEMENT_REPLACED";

const GUIDED_NAV_PREFS_KEY = "pm-guided-nav-prefs-v1";

interface GuidedNavPrefs {
  preferredMode: GuidedTourMode;
}

function readGuidedNavPrefs(): GuidedNavPrefs {
  if (typeof window === "undefined") return { preferredMode: "show_me" };
  try {
    const raw = window.localStorage.getItem(GUIDED_NAV_PREFS_KEY);
    if (!raw) return { preferredMode: "show_me" };
    const parsed = JSON.parse(raw) as { preferredMode?: unknown };
    if (
      parsed.preferredMode === "show_me" ||
      parsed.preferredMode === "step_by_step" ||
      parsed.preferredMode === "go_directly"
    ) {
      return { preferredMode: parsed.preferredMode };
    }
  } catch {
    // ignore storage read error
  }
  return { preferredMode: "show_me" };
}

export interface GuidedNavigationContextValue {
  status: GuidedTourStatus;
  mode: GuidedTourMode;
  preferredMode: GuidedTourMode;
  destination: NavigationDestination | null;
  activeSteps: GuidedStepDefinition[];
  currentStepIndex: number;
  currentStep: GuidedStepDefinition | null;
  targetBox: TargetBox | null;
  cursorPos: { x: number; y: number };
  isClicking: boolean;
  reducedMotion: boolean;
  statusMessage: string;
  practiceHintVisible: boolean;
  pickerOpen: boolean;
  role: string;
  openPicker: () => void;
  closePicker: () => void;
  startTour: (destinationId: string, modeOverride?: GuidedTourMode) => boolean;
  startFromQuery: (query: string, modeOverride?: GuidedTourMode) => IntentResolutionResult;
  pause: () => void;
  resume: () => void;
  nextStep: () => void;
  prevStep: () => void;
  repeat: () => void;
  cancel: (reason?: string) => void;
  startPractice: () => void;
  revealPracticeHint: () => void;
  setPreferredMode: (mode: GuidedTourMode) => void;
}

const GuidedNavigationContext = createContext<GuidedNavigationContextValue | null>(null);

export interface GuidedNavigationProviderProps {
  children: ReactNode;
  role?: string | null;
  activeStudio?: string;
  activeSubPanel?: string | null;
  openGroups?: Record<string, boolean>;
  isMobileNavOpen?: boolean;
  onNavigateTarget?: (destination: NavigationDestination) => void;
  stepDelayMs?: number;
  targetPollTimeoutMs?: number;
  practiceHesitationMs?: number;
}

function readDomOpenGroups(fallback?: Record<string, boolean>): Record<string, boolean> {
  const result: Record<string, boolean> = { ...(fallback ?? {}) };
  if (typeof document === "undefined") return result;
  for (const label of [
    "Files & Docs",
    "Page & Style",
    "Data & Analytics",
    "Workflows",
    "Versions & Audit",
    "Admin & Governance",
  ] as const) {
    const slug = label.toLowerCase().replace(/[^a-z]+/g, "-");
    const el = document.querySelector<HTMLElement>(
      `[data-tour-id="nav-group-${slug}"], [aria-label="${label}"]`,
    );
    if (el) {
      result[label] = el.getAttribute("aria-expanded") === "true";
    }
  }
  return result;
}

export function GuidedNavigationProvider({
  children,
  role = "editor",
  activeStudio = "documents",
  activeSubPanel = null,
  openGroups,
  isMobileNavOpen = false,
  onNavigateTarget,
  stepDelayMs = 340,
  targetPollTimeoutMs = 1000,
  practiceHesitationMs = 6000,
}: GuidedNavigationProviderProps) {
  const effectiveRole = (role ?? "viewer").toLowerCase();

  const [pickerOpen, setPickerOpen] = useState(false);
  const [preferredMode, setPreferredModeState] = useState<GuidedTourMode>(
    () => readGuidedNavPrefs().preferredMode,
  );
  const [status, setStatus] = useState<GuidedTourStatus>("IDLE");
  const [mode, setMode] = useState<GuidedTourMode>("show_me");
  const [destination, setDestination] = useState<NavigationDestination | null>(null);
  const [activeSteps, setActiveSteps] = useState<GuidedStepDefinition[]>([]);
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const [targetBox, setTargetBox] = useState<TargetBox | null>(null);
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number }>({ x: 48, y: 48 });
  const [isClicking, setIsClicking] = useState(false);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => isReducedMotionPreferred());
  const [statusMessage, setStatusMessage] = useState("");
  const [practiceHintVisible, setPracticeHintVisible] = useState(false);

  const runTokenRef = useRef(0);
  const capturedElementRef = useRef<HTMLElement | null>(null);
  const stepTimerRef = useRef<number | null>(null);
  const practiceTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (stepTimerRef.current !== null) {
      window.clearTimeout(stepTimerRef.current);
      stepTimerRef.current = null;
    }
    if (practiceTimerRef.current !== null) {
      window.clearTimeout(practiceTimerRef.current);
      practiceTimerRef.current = null;
    }
  }, []);

  const setPreferredMode = useCallback((nextMode: GuidedTourMode) => {
    setPreferredModeState(nextMode);
    if (nextMode !== "practice") {
      try {
        window.localStorage.setItem(
          GUIDED_NAV_PREFS_KEY,
          JSON.stringify({ preferredMode: nextMode }),
        );
      } catch {
        // ignore storage error
      }
    }
  }, []);

  const openPicker = useCallback(() => {
    setPickerOpen(true);
  }, []);

  const closePicker = useCallback(() => {
    setPickerOpen(false);
  }, []);

  const cancel = useCallback(
    (_reason?: string) => {
      runTokenRef.current += 1;
      clearTimers();
      capturedElementRef.current = null;
      setIsClicking(false);
      setPracticeHintVisible(false);
      setTargetBox(null);
      setDestination(null);
      setActiveSteps([]);
      setCurrentStepIndex(0);
      setStatusMessage("");
      setStatus("IDLE");
    },
    [clearTimers],
  );

  // Global Escape handler cancels any active or completed tour immediately.
  useEffect(() => {
    if (status === "IDLE") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        cancel("escape");
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [cancel, status]);

  const currentStep = useMemo(
    () => activeSteps[currentStepIndex] ?? null,
    [activeSteps, currentStepIndex],
  );

  const refreshTargetLayout = useCallback(() => {
    if (!currentStep) return;
    const el = resolveStepElement(currentStep.locator);
    if (!el || !el.isConnected) return;
    const box = measureElementBox(el);
    setTargetBox(box);
    setCursorPos({ x: box.centerX, y: box.centerY });
  }, [currentStep]);

  useEffect(() => {
    if (status !== "ACTIVE" && status !== "PAUSED" && status !== "COMPLETED") {
      return;
    }
    if (!currentStep) return;

    const el = resolveStepElement(currentStep.locator);
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        refreshTargetLayout();
      });
      observer.observe(el);
    }

    const onScrollOrResize = () => refreshTargetLayout();
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [currentStep, refreshTargetLayout, status]);

  const executeStepAction = useCallback(
    (step: GuidedStepDefinition, capturedEl: HTMLElement | null): boolean => {
      if (step.action === "highlight_only") {
        return true;
      }

      const check = verifySafeClickTarget(capturedEl, step.locator);
      if (!check.ok) {
        clearTimers();
        if (check.reason === "ABORTED_ELEMENT_REPLACED") {
          setStatus("ABORTED_ELEMENT_REPLACED");
          setStatusMessage(
            "Guided tour stopped for safety because the target control changed while the cursor was moving.",
          );
        } else if (check.reason === "MUTATION_BLOCKED") {
          setStatus("MUTATION_REFUSED");
          setStatusMessage(
            "Guided tour stopped because it never clicks form submissions, switches, or destructive actions.",
          );
        } else {
          setStatus("TARGET_NOT_FOUND");
          setStatusMessage(`Could not locate target for step: ${step.instruction}`);
        }
        return false;
      }

      const targetEl = check.element;
      if (step.action === "scroll_into_view") {
        targetEl.scrollIntoView?.({
          behavior: isReducedMotionPreferred() ? "auto" : "smooth",
          block: "center",
        });
        return true;
      }

      if (step.action === "expand_section") {
        if (targetEl.getAttribute("aria-expanded") !== "true") {
          targetEl.click();
        }
        return true;
      }

      if (step.action === "click_nav_link" || step.action === "open_mobile_menu") {
        targetEl.click();
        return true;
      }

      return true;
    },
    [clearTimers],
  );

  // Step runner effect when status === "ACTIVE"
  useEffect(() => {
    if (status !== "ACTIVE" || !destination || !currentStep) {
      return;
    }

    const token = runTokenRef.current;
    clearTimers();
    setPracticeHintVisible(false);
    setReducedMotion(isReducedMotionPreferred());

    const startTime = Date.now();
    const pollForTarget = () => {
      if (runTokenRef.current !== token) return;
      const el = resolveStepElement(currentStep.locator);
      if (!el || !el.isConnected) {
        if (Date.now() - startTime < targetPollTimeoutMs) {
          stepTimerRef.current = window.setTimeout(pollForTarget, 25);
          return;
        }
        setStatus("TARGET_NOT_FOUND");
        setStatusMessage(`Could not find UI control for: ${currentStep.instruction}`);
        return;
      }

      capturedElementRef.current = el;
      el.scrollIntoView?.({
        behavior: isReducedMotionPreferred() ? "auto" : "smooth",
        block: "nearest",
      });
      const box = measureElementBox(el);
      setTargetBox(box);
      setCursorPos({ x: box.centerX, y: box.centerY });
      setStatusMessage(
        `Step ${currentStepIndex + 1} of ${activeSteps.length}: ${currentStep.instruction}`,
      );

      if (currentStep.action === "highlight_only") {
        setStatus("COMPLETED");
        return;
      }

      if (mode === "step_by_step") {
        return;
      }

      if (mode === "practice") {
        practiceTimerRef.current = window.setTimeout(() => {
          if (runTokenRef.current === token) {
            setPracticeHintVisible(true);
          }
        }, practiceHesitationMs);
        return;
      }

      const delay = isReducedMotionPreferred() ? 0 : stepDelayMs;
      stepTimerRef.current = window.setTimeout(() => {
        if (runTokenRef.current !== token) return;
        setIsClicking(true);
        const ok = executeStepAction(currentStep, capturedElementRef.current);
        stepTimerRef.current = window.setTimeout(() => {
          if (runTokenRef.current !== token) return;
          setIsClicking(false);
          if (!ok) return;
          if (currentStepIndex + 1 < activeSteps.length) {
            setCurrentStepIndex((idx) => idx + 1);
          } else {
            setStatus("COMPLETED");
          }
        }, isReducedMotionPreferred() ? 0 : Math.min(120, Math.floor(stepDelayMs / 2)));
      }, delay);
    };

    pollForTarget();
    return () => {
      clearTimers();
    };
  }, [
    activeSteps.length,
    clearTimers,
    currentStep,
    currentStepIndex,
    destination,
    executeStepAction,
    mode,
    practiceHesitationMs,
    status,
    stepDelayMs,
    targetPollTimeoutMs,
  ]);

  // Practice mode listener: advances when the user clicks the current step's target element
  useEffect(() => {
    if (status !== "ACTIVE" || mode !== "practice" || !currentStep) return;

    const onDocumentClick = (event: MouseEvent) => {
      const targetEl = resolveStepElement(currentStep.locator);
      if (!targetEl) return;
      if (event.target instanceof Node && targetEl.contains(event.target)) {
        setPracticeHintVisible(false);
        if (currentStepIndex + 1 < activeSteps.length) {
          setCurrentStepIndex((idx) => idx + 1);
        } else {
          setStatus("COMPLETED");
        }
      }
    };

    document.addEventListener("click", onDocumentClick, true);
    return () => document.removeEventListener("click", onDocumentClick, true);
  }, [activeSteps.length, currentStep, currentStepIndex, mode, status]);

  const buildCurrentUiContext = useCallback((): GuidedUiContext => {
    const isMobileViewport =
      typeof window !== "undefined" ? window.innerWidth <= 960 : false;
    return {
      activeStudio,
      activeSubPanel,
      isMobileViewport,
      isMobileNavOpen,
      openGroups: readDomOpenGroups(openGroups),
    };
  }, [activeStudio, activeSubPanel, isMobileNavOpen, openGroups]);

  const startTour = useCallback(
    (destinationId: string, modeOverride?: GuidedTourMode): boolean => {
      runTokenRef.current += 1;
      clearTimers();
      setIsClicking(false);
      setPracticeHintVisible(false);
      setPickerOpen(false);

      const dest = getDestinationById(destinationId);
      if (!dest) {
        setDestination(null);
        setActiveSteps([]);
        setCurrentStepIndex(0);
        setTargetBox(null);
        setStatus("TARGET_NOT_FOUND");
        setStatusMessage(`Unknown guided destination: ${destinationId}`);
        return false;
      }

      const activeMode = modeOverride ?? preferredMode;
      setMode(activeMode);
      setDestination(dest);
      setReducedMotion(isReducedMotionPreferred());

      if (!canRoleAccessDestination(effectiveRole, dest.permission)) {
        const label = formatRequiredPermissionLabel(dest.permission);
        setActiveSteps([]);
        setCurrentStepIndex(0);
        setTargetBox(null);
        setStatus("PERMISSION_DENIED");
        setStatusMessage(
          `${dest.name} requires ${label}. Your current role (${effectiveRole}) cannot access this section.`,
        );
        return false;
      }

      if (activeMode === "go_directly") {
        const finalStep = dest.steps[dest.steps.length - 1]!;
        setActiveSteps([finalStep]);
        setCurrentStepIndex(0);
        onNavigateTarget?.(dest);
        setStatus("ACTIVE");
        return true;
      }

      const ctx = buildCurrentUiContext();
      const effectiveSteps = buildEffectiveSteps(dest, ctx);
      setActiveSteps(effectiveSteps);
      setCurrentStepIndex(0);
      setStatus("ACTIVE");
      return true;
    },
    [buildCurrentUiContext, clearTimers, effectiveRole, onNavigateTarget, preferredMode],
  );

  const startFromQuery = useCallback(
    (query: string, modeOverride?: GuidedTourMode): IntentResolutionResult => {
      const resolution = resolveNavigationIntent(query, effectiveRole);
      if (resolution.status === "MUTATION_REFUSED") {
        runTokenRef.current += 1;
        clearTimers();
        setPickerOpen(false);
        setDestination(null);
        setActiveSteps([]);
        setCurrentStepIndex(0);
        setTargetBox(null);
        setStatus("MUTATION_REFUSED");
        setStatusMessage(resolution.message);
        return resolution;
      }

      if (resolution.status === "PERMISSION_DENIED") {
        runTokenRef.current += 1;
        clearTimers();
        setPickerOpen(false);
        setDestination(resolution.topMatch);
        setActiveSteps([]);
        setCurrentStepIndex(0);
        setTargetBox(null);
        setStatus("PERMISSION_DENIED");
        setStatusMessage(resolution.message);
        return resolution;
      }

      if (resolution.status === "MATCHED" && resolution.topMatch) {
        startTour(resolution.topMatch.id, modeOverride);
      }

      return resolution;
    },
    [clearTimers, effectiveRole, startTour],
  );

  const pause = useCallback(() => {
    if (status === "ACTIVE") {
      runTokenRef.current += 1;
      clearTimers();
      setIsClicking(false);
      setStatus("PAUSED");
    }
  }, [clearTimers, status]);

  const resume = useCallback(() => {
    if (status === "PAUSED") {
      runTokenRef.current += 1;
      setStatus("ACTIVE");
    }
  }, [status]);

  const nextStep = useCallback(() => {
    if (!currentStep) return;
    runTokenRef.current += 1;
    clearTimers();

    if (currentStep.action !== "highlight_only") {
      const ok = executeStepAction(currentStep, capturedElementRef.current);
      if (!ok) return;
    }

    if (currentStepIndex + 1 < activeSteps.length) {
      setCurrentStepIndex((idx) => idx + 1);
      setStatus("ACTIVE");
    } else {
      setStatus("COMPLETED");
    }
  }, [activeSteps.length, clearTimers, currentStep, currentStepIndex, executeStepAction]);

  const prevStep = useCallback(() => {
    if (currentStepIndex > 0) {
      runTokenRef.current += 1;
      clearTimers();
      setCurrentStepIndex((idx) => idx - 1);
      setStatus("ACTIVE");
    }
  }, [clearTimers, currentStepIndex]);

  const repeat = useCallback(() => {
    if (!destination) return;
    startTour(destination.id, mode);
  }, [destination, mode, startTour]);

  const startPractice = useCallback(() => {
    if (!destination) return;
    runTokenRef.current += 1;
    clearTimers();
    setMode("practice");
    setPracticeHintVisible(false);
    const ctx = buildCurrentUiContext();
    const steps = buildEffectiveSteps(destination, ctx);
    setActiveSteps(steps);
    setCurrentStepIndex(0);
    setStatus("ACTIVE");
  }, [buildCurrentUiContext, clearTimers, destination]);

  const revealPracticeHint = useCallback(() => {
    setPracticeHintVisible(true);
  }, []);

  const value = useMemo<GuidedNavigationContextValue>(
    () => ({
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
      role: effectiveRole,
      openPicker,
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
    }),
    [
      activeSteps,
      cancel,
      closePicker,
      currentStep,
      currentStepIndex,
      cursorPos,
      destination,
      effectiveRole,
      isClicking,
      mode,
      nextStep,
      openPicker,
      pause,
      pickerOpen,
      preferredMode,
      practiceHintVisible,
      prevStep,
      reducedMotion,
      repeat,
      resume,
      revealPracticeHint,
      setPreferredMode,
      startFromQuery,
      startPractice,
      startTour,
      status,
      statusMessage,
      targetBox,
    ],
  );

  return (
    <GuidedNavigationContext.Provider value={value}>
      {children}
    </GuidedNavigationContext.Provider>
  );
}

export function useGuidedNavigation(): GuidedNavigationContextValue {
  const ctx = useContext(GuidedNavigationContext);
  if (!ctx) {
    throw new Error("useGuidedNavigation must be used within GuidedNavigationProvider");
  }
  return ctx;
}

export function useOptionalGuidedNavigation(): GuidedNavigationContextValue | null {
  return useContext(GuidedNavigationContext);
}
