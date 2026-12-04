import type {
  UxTelemetryEventType,
  UxTelemetryIngestEventInput,
  UxTelemetryLocale,
  UxTelemetryMetadataMap,
  UxTelemetryOutcome,
  UxTelemetryStudioId,
  UxTelemetryViewportBucket,
} from "@ai-office-suite/shared-contracts";

export const TELEMETRY_OPT_OUT_STORAGE_KEY = "aios.telemetry.optOut";
export const TELEMETRY_SESSION_STORAGE_KEY = "aios.telemetry.sessionId";

const DEFAULT_ENDPOINT = "/api/v1/telemetry/events";
const DEFAULT_FLUSH_INTERVAL_MS = 10_000;
const DEFAULT_MAX_BATCH_SIZE = 20;
const MAX_QUEUE_SIZE = 250;
const RAGE_CLICK_WINDOW_MS = 900;
const RAGE_CLICK_RADIUS_PX = 36;
const RAGE_CLICK_THRESHOLD = 3;
const RAGE_CLICK_DEBOUNCE_MS = 2_000;
const DEAD_CLICK_WINDOW_MS = 600;
const QUICK_BOUNCE_MAX_MS = 4_000;
const MIN_DWELL_MS = 1_000;

const IDENT_RE = /^[a-z0-9_.:/-]{1,64}$/i;
const SENSITIVE_META_KEY_RE =
  /(email|password|secret|token|key|auth|cookie|credential|prompt|content|body|text|value|query|search|title|phone|address|ssn|document|cell|transcript)/i;
const EMAIL_SCRUB_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function isVitestEnvironment(): boolean {
  if (
    typeof globalThis !== "undefined" &&
    "__vitest_worker__" in globalThis &&
    Boolean((globalThis as { __vitest_worker__?: unknown }).__vitest_worker__)
  ) {
    return true;
  }
  if (typeof process !== "undefined" && Boolean(process.env?.VITEST)) {
    return true;
  }
  return false;
}

export function classifyViewportBucket(width: number): UxTelemetryViewportBucket {
  if (!Number.isFinite(width) || width <= 0) return "desktop";
  if (width < 640) return "mobile";
  if (width < 1024) return "tablet";
  if (width >= 1600) return "ultrawide";
  return "desktop";
}

function getCurrentViewportBucket(): UxTelemetryViewportBucket {
  if (typeof window === "undefined") return "desktop";
  return classifyViewportBucket(window.innerWidth);
}

export function isAuthoringSurface(el: Element | null): boolean {
  if (!el || typeof el.closest !== "function") return false;
  return Boolean(
    el.closest(
      '[data-authoring-clarity="true"], .ProseMirror, input, textarea, select, [contenteditable="true"]',
    ),
  );
}

function sanitizeTargetToken(raw: string, maxLen = 96): string | null {
  const cleaned = raw
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^A-Za-z0-9_.:/#-]/g, "")
    .slice(0, maxLen);
  return cleaned.length > 0 ? cleaned : null;
}

export function resolveSafeTargetId(el: Element | null): string | null {
  if (!el || typeof el.closest !== "function") return null;
  if (el.closest('[data-telemetry-ignore="true"]')) return null;

  let cur: Element | null = el;
  for (let depth = 0; cur && depth < 5; depth++) {
    const telemetryId = cur.getAttribute("data-telemetry-id");
    if (telemetryId) {
      const clean = sanitizeTargetToken(telemetryId, 96);
      if (clean) return clean;
    }
    const tourId = cur.getAttribute("data-tour-id");
    if (tourId) {
      const clean = sanitizeTargetToken(tourId, 96);
      if (clean) return clean;
    }
    const testId = cur.getAttribute("data-testid");
    if (testId) {
      const clean = sanitizeTargetToken(testId, 96);
      if (clean) return clean;
    }
    const componentId = cur.getAttribute("data-ai-component-id");
    if (componentId) {
      const clean = sanitizeTargetToken(componentId, 96);
      if (clean) return clean;
    }

    const tag = cur.tagName.toLowerCase();
    const role = cur.getAttribute("role");
    if (
      tag === "button" ||
      tag === "a" ||
      tag === "select" ||
      role === "button" ||
      role === "tab" ||
      role === "menuitem"
    ) {
      const aria = cur.getAttribute("aria-label");
      if (aria) {
        const slug = aria
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 48);
        if (slug) return slug;
      }
    }
    cur = cur.parentElement;
  }

  return null;
}

function defaultFeatureAreaForStudio(studioId: UxTelemetryStudioId): string {
  switch (studioId) {
    case "documents":
      return "document_editor";
    case "spreadsheets":
      return "spreadsheet_studio";
    case "presentations":
      return "presentation_studio";
    case "analytics":
      return "powerbi_studio";
    case "appearance":
      return "appearance_studio";
    case "shell":
      return "admin_governance";
  }
}

function resolveFeatureAreaFromElement(
  el: Element | null,
  studioId: UxTelemetryStudioId,
): string {
  if (el && typeof el.closest === "function") {
    const explicit = el.closest("[data-telemetry-feature]")?.getAttribute("data-telemetry-feature");
    if (explicit && IDENT_RE.test(explicit)) return explicit;

    const compId = el.closest("[data-ai-component-id]")?.getAttribute("data-ai-component-id");
    switch (compId) {
      case "left-nav-rail":
        return "left_nav_rail";
      case "document-canvas":
        return "document_editor";
      case "spreadsheet-studio":
        return "spreadsheet_studio";
      case "presentation-studio":
        return "presentation_studio";
      case "bi-studio":
      case "powerbi-canvas":
        return "powerbi_studio";
      case "ai-voice-dock":
        return "ai_voice_dock";
      case "workspace-subpanel":
        return "admin_governance";
      case "appearance-studio":
        return "appearance_studio";
      case "topbar":
      case "studio-tabs":
        return "left_nav_rail";
    }
  }
  return defaultFeatureAreaForStudio(studioId);
}

export function sanitizeClientMetadata(
  raw?: Record<string, unknown>,
): UxTelemetryMetadataMap | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const clean: UxTelemetryMetadataMap = {};
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    if (rawKey === "__proto__" || rawKey === "constructor" || rawKey === "prototype") continue;
    const key = rawKey.trim();
    if (!IDENT_RE.test(key) || SENSITIVE_META_KEY_RE.test(key)) continue;
    if (typeof rawVal === "string") {
      clean[key] = rawVal
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(EMAIL_SCRUB_RE, "[REDACTED_EMAIL]")
        .trim()
        .slice(0, 120);
      count++;
    } else if (typeof rawVal === "number" && Number.isFinite(rawVal)) {
      clean[key] = rawVal;
      count++;
    } else if (typeof rawVal === "boolean") {
      clean[key] = rawVal;
      count++;
    }
    if (count >= 12) break;
  }
  return count > 0 ? clean : undefined;
}

function readStoredOptOut(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(TELEMETRY_OPT_OUT_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function getOrCreateSessionId(): string {
  const fallback = `ses_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
  if (typeof window === "undefined") return fallback;
  try {
    const existing = window.sessionStorage.getItem(TELEMETRY_SESSION_STORAGE_KEY);
    if (existing && /^[A-Za-z0-9_-]{4,96}$/.test(existing)) {
      return existing;
    }
    const generated =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `ses_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`
        : fallback;
    window.sessionStorage.setItem(TELEMETRY_SESSION_STORAGE_KEY, generated);
    return generated;
  } catch {
    return fallback;
  }
}

export interface TrackTelemetryInput {
  eventType: UxTelemetryEventType;
  studioId?: UxTelemetryStudioId;
  featureArea: string;
  action: string;
  targetId?: string;
  flowName?: string;
  flowStep?: string;
  outcome?: UxTelemetryOutcome;
  durationMs?: number;
  viewportBucket?: UxTelemetryViewportBucket;
  locale?: UxTelemetryLocale;
  metadata?: Record<string, unknown>;
}

export interface UxTelemetryCollectorOptions {
  getHeaders?: () => Record<string, string>;
  getStudio?: () => UxTelemetryStudioId;
  getLocale?: () => UxTelemetryLocale;
  isAuthenticated?: () => boolean;
  enableAutoFlushInTests?: boolean;
  flushIntervalMs?: number;
  maxBatchSize?: number;
  endpoint?: string;
}

interface ClickSample {
  x: number;
  y: number;
  time: number;
  targetId: string;
}

interface ActiveFlowState {
  flowName: string;
  featureArea: string;
  studioId: UxTelemetryStudioId;
  startedAt: number;
}

interface ActiveViewState {
  studioId: UxTelemetryStudioId;
  featureArea: string;
  enteredAt: number;
  hadInteraction: boolean;
}

export class UxTelemetryCollector {
  private readonly getHeaders: () => Record<string, string>;
  private readonly getStudio: () => UxTelemetryStudioId;
  private readonly getLocale: () => UxTelemetryLocale;
  private readonly isAuthenticated: () => boolean;
  private readonly enableAutoFlushInTests: boolean;
  private readonly flushIntervalMs: number;
  private readonly maxBatchSize: number;
  private readonly endpoint: string;
  private readonly sessionId: string;

  private optedOut: boolean;
  private destroyed = false;
  private listenersAttached = false;
  private flushInFlight = false;
  private lastResponseTrackedAt = 0;

  private queue: UxTelemetryIngestEventInput[] = [];
  private recentClicks: ClickSample[] = [];
  private rageDebouncedUntil = new Map<string, number>();
  private activeFlows = new Map<string, ActiveFlowState>();
  private currentView: ActiveViewState | null = null;

  private flushIntervalId: ReturnType<typeof setInterval> | null = null;
  private pendingDeadTimers = new Set<ReturnType<typeof setTimeout>>();
  private activeObservers = new Set<MutationObserver>();

  private clickHandler: ((event: MouseEvent) => void) | null = null;
  private errorHandler: ((event: ErrorEvent) => void) | null = null;
  private rejectionHandler: ((event: PromiseRejectionEvent) => void) | null = null;
  private visibilityHandler: (() => void) | null = null;
  private pagehideHandler: (() => void) | null = null;

  constructor(options: UxTelemetryCollectorOptions = {}) {
    this.getHeaders = options.getHeaders ?? (() => ({}));
    this.getStudio = options.getStudio ?? (() => "documents");
    this.getLocale = options.getLocale ?? (() => "en");
    this.isAuthenticated = options.isAuthenticated ?? (() => true);
    this.enableAutoFlushInTests = options.enableAutoFlushInTests ?? false;
    this.flushIntervalMs = Math.max(1_000, options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS);
    this.maxBatchSize = Math.max(1, Math.min(50, options.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE));
    this.endpoint = options.endpoint ?? DEFAULT_ENDPOINT;
    this.sessionId = getOrCreateSessionId();
    this.optedOut = readStoredOptOut();
  }

  getSessionId(): string {
    return this.sessionId;
  }

  getQueueSize(): number {
    return this.queue.length;
  }

  isOptedOut(): boolean {
    return this.optedOut;
  }

  setOptedOut(flag: boolean): void {
    this.optedOut = Boolean(flag);
    if (typeof window !== "undefined") {
      try {
        if (this.optedOut) {
          window.localStorage.setItem(TELEMETRY_OPT_OUT_STORAGE_KEY, "true");
        } else {
          window.localStorage.removeItem(TELEMETRY_OPT_OUT_STORAGE_KEY);
        }
      } catch {
        // Ignore storage write restriction
      }
    }
    if (this.optedOut) {
      this.queue = [];
      this.recentClicks = [];
      this.activeFlows.clear();
      this.currentView = null;
      this.stopFlushTimer();
      this.clearAsyncDetectors();
    } else {
      this.startFlushTimer();
    }
  }

  private startFlushTimer(): void {
    const allowBackgroundFlushing = !isVitestEnvironment() || this.enableAutoFlushInTests;
    if (!allowBackgroundFlushing || this.optedOut || this.destroyed || !this.listenersAttached) {
      return;
    }
    if (this.flushIntervalId === null) {
      this.flushIntervalId = setInterval(() => {
        void this.flush();
      }, this.flushIntervalMs);
    }
  }

  private stopFlushTimer(): void {
    if (this.flushIntervalId !== null) {
      clearInterval(this.flushIntervalId);
      this.flushIntervalId = null;
    }
  }

  private clearAsyncDetectors(): void {
    for (const timer of this.pendingDeadTimers) {
      clearTimeout(timer);
    }
    this.pendingDeadTimers.clear();
    for (const observer of this.activeObservers) {
      observer.disconnect();
    }
    this.activeObservers.clear();
  }

  track(input: TrackTelemetryInput): void {
    if (this.destroyed || this.optedOut || !this.isAuthenticated()) return;

    const featureArea = sanitizeTargetToken(input.featureArea, 64) ?? "shell";
    const action = sanitizeTargetToken(input.action, 64) ?? "interact";
    const targetId = input.targetId ? sanitizeTargetToken(input.targetId, 96) ?? undefined : undefined;
    const flowName = input.flowName ? sanitizeTargetToken(input.flowName, 64) ?? undefined : undefined;
    const flowStep = input.flowStep ? sanitizeTargetToken(input.flowStep, 64) ?? undefined : undefined;
    const metadata = sanitizeClientMetadata(input.metadata);
    const durationMs =
      typeof input.durationMs === "number" && Number.isFinite(input.durationMs)
        ? Math.max(0, Math.min(86_400_000, Math.round(input.durationMs)))
        : undefined;

    if (input.eventType !== "friction_signal") {
      this.lastResponseTrackedAt = Date.now();
    }
    if (
      this.currentView &&
      input.eventType !== "page_view" &&
      input.eventType !== "friction_signal" &&
      input.eventType !== "performance"
    ) {
      this.currentView.hadInteraction = true;
    }

    const event: UxTelemetryIngestEventInput = {
      sessionId: this.sessionId,
      eventType: input.eventType,
      studioId: input.studioId ?? this.getStudio(),
      featureArea,
      action,
      ...(targetId ? { targetId } : {}),
      ...(flowName ? { flowName } : {}),
      ...(flowStep ? { flowStep } : {}),
      outcome: input.outcome ?? "success",
      ...(durationMs !== undefined ? { durationMs } : {}),
      viewportBucket: input.viewportBucket ?? getCurrentViewportBucket(),
      locale: input.locale ?? this.getLocale(),
      ...(metadata ? { metadata } : {}),
      occurredAt: new Date().toISOString(),
    };

    this.queue.push(event);
    if (this.queue.length > MAX_QUEUE_SIZE) {
      this.queue.splice(0, this.queue.length - MAX_QUEUE_SIZE);
    }

    const allowAutoFlush = !isVitestEnvironment() || this.enableAutoFlushInTests;
    if (allowAutoFlush && this.queue.length >= this.maxBatchSize) {
      void this.flush();
    }
  }

  trackFeatureUse(
    featureArea: string,
    action: string,
    options?: {
      studioId?: UxTelemetryStudioId;
      targetId?: string;
      outcome?: UxTelemetryOutcome;
      durationMs?: number;
      metadata?: Record<string, unknown>;
    },
  ): void {
    this.track({
      eventType: "feature_use",
      featureArea,
      action,
      ...(options ?? {}),
    });
  }

  trackViewEnter(
    studioId: UxTelemetryStudioId,
    featureArea: string,
    panelId?: string,
  ): void {
    if (this.destroyed || this.optedOut || !this.isAuthenticated()) return;
    this.finalizeCurrentView();
    this.currentView = {
      studioId,
      featureArea,
      enteredAt: Date.now(),
      hadInteraction: false,
    };
    this.track({
      eventType: "page_view",
      studioId,
      featureArea,
      action: panelId ? "panel_view" : "studio_view",
      ...(panelId ? { targetId: panelId } : {}),
      outcome: "success",
    });
  }

  private finalizeCurrentView(): void {
    if (!this.currentView) return;
    const prev = this.currentView;
    this.currentView = null;
    const dwellMs = Math.max(0, Date.now() - prev.enteredAt);
    if (dwellMs < QUICK_BOUNCE_MAX_MS && !prev.hadInteraction) {
      this.track({
        eventType: "friction_signal",
        studioId: prev.studioId,
        featureArea: prev.featureArea,
        action: "quick_bounce",
        outcome: "friction",
        durationMs: dwellMs,
      });
    } else if (dwellMs >= MIN_DWELL_MS) {
      this.track({
        eventType: "performance",
        studioId: prev.studioId,
        featureArea: prev.featureArea,
        action: "view_dwell",
        outcome: "success",
        durationMs: dwellMs,
      });
    }
  }

  startFlow(
    flowName: string,
    featureArea: string,
    studioId?: UxTelemetryStudioId,
    metadata?: Record<string, unknown>,
  ): void {
    if (this.destroyed || this.optedOut || !this.isAuthenticated()) return;
    const resolvedStudio = studioId ?? this.getStudio();
    this.activeFlows.set(flowName, {
      flowName,
      featureArea,
      studioId: resolvedStudio,
      startedAt: Date.now(),
    });
    this.track({
      eventType: "funnel_step",
      studioId: resolvedStudio,
      featureArea,
      action: "flow_start",
      flowName,
      flowStep: "start",
      outcome: "success",
      metadata,
    });
  }

  completeFlow(flowName: string, metadata?: Record<string, unknown>): void {
    const active = this.activeFlows.get(flowName);
    if (!active) return;
    this.activeFlows.delete(flowName);
    const durationMs = Math.max(0, Date.now() - active.startedAt);
    this.track({
      eventType: "funnel_step",
      studioId: active.studioId,
      featureArea: active.featureArea,
      action: "flow_complete",
      flowName,
      flowStep: "complete",
      outcome: "success",
      durationMs,
      metadata,
    });
  }

  abandonFlow(flowName: string, reason?: string): void {
    const active = this.activeFlows.get(flowName);
    if (!active) return;
    this.activeFlows.delete(flowName);
    const durationMs = Math.max(0, Date.now() - active.startedAt);
    this.track({
      eventType: "funnel_step",
      studioId: active.studioId,
      featureArea: active.featureArea,
      action: "flow_abandon",
      flowName,
      flowStep: "abandon",
      outcome: "abandoned",
      durationMs,
      metadata: reason ? { reason } : undefined,
    });
  }

  failFlow(flowName: string, errorCode?: string): void {
    const active = this.activeFlows.get(flowName);
    if (!active) return;
    this.activeFlows.delete(flowName);
    const durationMs = Math.max(0, Date.now() - active.startedAt);
    this.track({
      eventType: "funnel_step",
      studioId: active.studioId,
      featureArea: active.featureArea,
      action: "flow_error",
      flowName,
      flowStep: "error",
      outcome: "error",
      durationMs,
      metadata: errorCode ? { errorCode } : undefined,
    });
  }

  async flush(options: { keepalive?: boolean } = {}): Promise<boolean> {
    if (this.destroyed || this.optedOut || !this.isAuthenticated()) return false;
    if (this.queue.length === 0 || this.flushInFlight) return false;

    this.flushInFlight = true;
    let flushedAny = false;
    try {
      while (this.queue.length > 0 && !this.optedOut && !this.destroyed) {
        const batch = this.queue.slice(0, this.maxBatchSize);
        const res = await fetch(this.endpoint, {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...this.getHeaders(),
          },
          body: JSON.stringify({ events: batch }),
          ...(options.keepalive ? { keepalive: true } : {}),
        });
        if (!res.ok) {
          return flushedAny;
        }
        this.queue.splice(0, batch.length);
        flushedAny = true;
        if (options.keepalive) break;
      }
      return flushedAny;
    } catch {
      // Telemetry failures must always fail silently without disrupting UX or auth flows
      return flushedAny;
    } finally {
      this.flushInFlight = false;
    }
  }

  attachDomListeners(): void {
    if (this.destroyed || this.listenersAttached) return;
    if (typeof window === "undefined" || typeof document === "undefined") return;
    this.listenersAttached = true;

    this.clickHandler = (event: MouseEvent) => {
      if (this.destroyed || this.optedOut || !this.isAuthenticated()) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target.closest('[data-telemetry-ignore="true"]')) return;
      if (isAuthoringSurface(target)) return;

      const targetId = resolveSafeTargetId(target);
      const studioId = this.getStudio();
      const featureArea = resolveFeatureAreaFromElement(target, studioId);
      const now = Date.now();

      if (this.currentView) {
        this.currentView.hadInteraction = true;
      }

      // 1. Rage click detection
      const rageKey = targetId ?? `${featureArea}:${target.tagName.toLowerCase()}`;
      this.recentClicks = this.recentClicks.filter((c) => now - c.time <= RAGE_CLICK_WINDOW_MS);
      this.recentClicks.push({ x: event.clientX, y: event.clientY, time: now, targetId: rageKey });

      const nearby = this.recentClicks.filter((c) => {
        if (c.targetId !== rageKey) return false;
        const dx = c.x - event.clientX;
        const dy = c.y - event.clientY;
        return Math.hypot(dx, dy) <= RAGE_CLICK_RADIUS_PX;
      });

      let triggeredRage = false;
      if (nearby.length >= RAGE_CLICK_THRESHOLD) {
        const debounceUntil = this.rageDebouncedUntil.get(rageKey) ?? 0;
        if (now >= debounceUntil) {
          triggeredRage = true;
          this.rageDebouncedUntil.set(rageKey, now + RAGE_CLICK_DEBOUNCE_MS);
          this.track({
            eventType: "friction_signal",
            studioId,
            featureArea,
            action: "rage_click",
            targetId: rageKey,
            outcome: "friction",
            metadata: { clickCount: nearby.length },
          });
        }
      }

      // 2. Dead click detection on interactive-looking controls (skip when click already fired rage_click)
      const interactiveEl = triggeredRage
        ? null
        : target.closest(
            'button, a[href], [role="button"], [role="tab"], [role="menuitem"], [data-telemetry-id], [data-tour-id], [data-ai-component-id], [tabindex]',
          );
      if (interactiveEl && !interactiveEl.closest('[data-telemetry-ignore="true"]')) {
        const initialActive = document.activeElement;
        const initialHref = window.location.href;
        const initialTrackedAt = this.lastResponseTrackedAt;
        let domMutated = false;

        let observer: MutationObserver | null = null;
        if (typeof MutationObserver !== "undefined" && document.body) {
          observer = new MutationObserver(() => {
            domMutated = true;
            observer?.disconnect();
            if (observer) this.activeObservers.delete(observer);
          });
          observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            characterData: true,
          });
          this.activeObservers.add(observer);
        }

        const timer = setTimeout(() => {
          this.pendingDeadTimers.delete(timer);
          if (observer) {
            observer.disconnect();
            this.activeObservers.delete(observer);
          }
          if (this.destroyed || this.optedOut || !this.isAuthenticated()) return;
          const focusUnchanged =
            document.activeElement === initialActive || document.activeElement === interactiveEl;
          const urlUnchanged = window.location.href === initialHref;
          const appEventUnchanged = this.lastResponseTrackedAt === initialTrackedAt;
          if (!domMutated && focusUnchanged && urlUnchanged && appEventUnchanged) {
            this.track({
              eventType: "friction_signal",
              studioId,
              featureArea,
              action: "dead_click",
              targetId: targetId ?? rageKey,
              outcome: "friction",
            });
          }
        }, DEAD_CLICK_WINDOW_MS);
        this.pendingDeadTimers.add(timer);
      }
    };

    this.errorHandler = (event: ErrorEvent) => {
      if (this.destroyed || this.optedOut || !this.isAuthenticated()) return;
      const errName =
        event.error && typeof event.error === "object" && "name" in event.error
          ? String((event.error as { name?: unknown }).name ?? "RuntimeError")
          : "RuntimeError";
      this.track({
        eventType: "error",
        studioId: this.getStudio(),
        featureArea: defaultFeatureAreaForStudio(this.getStudio()),
        action: "runtime_error",
        outcome: "error",
        metadata: { errorName: errName.slice(0, 64) },
      });
    };

    this.rejectionHandler = (event: PromiseRejectionEvent) => {
      if (this.destroyed || this.optedOut || !this.isAuthenticated()) return;
      const reason = event.reason;
      const errName =
        reason && typeof reason === "object" && "name" in reason
          ? String((reason as { name?: unknown }).name ?? "UnhandledRejection")
          : "UnhandledRejection";
      this.track({
        eventType: "error",
        studioId: this.getStudio(),
        featureArea: defaultFeatureAreaForStudio(this.getStudio()),
        action: "unhandled_rejection",
        outcome: "error",
        metadata: { errorName: errName.slice(0, 64) },
      });
    };

    document.addEventListener("click", this.clickHandler, { capture: true, passive: true });
    window.addEventListener("error", this.errorHandler);
    window.addEventListener("unhandledrejection", this.rejectionHandler);

    const allowBackgroundFlushing = !isVitestEnvironment() || this.enableAutoFlushInTests;
    if (allowBackgroundFlushing) {
      this.visibilityHandler = () => {
        if (document.visibilityState === "hidden") {
          void this.flush({ keepalive: true });
        }
      };
      this.pagehideHandler = () => {
        this.finalizeCurrentView();
        void this.flush({ keepalive: true });
      };
      document.addEventListener("visibilitychange", this.visibilityHandler);
      window.addEventListener("pagehide", this.pagehideHandler);
      this.startFlushTimer();
    }
  }

  detachDomListeners(): void {
    if (!this.listenersAttached) return;
    this.listenersAttached = false;
    if (typeof document !== "undefined") {
      if (this.clickHandler) {
        document.removeEventListener("click", this.clickHandler, { capture: true });
      }
      if (this.visibilityHandler) {
        document.removeEventListener("visibilitychange", this.visibilityHandler);
      }
    }
    if (typeof window !== "undefined") {
      if (this.errorHandler) {
        window.removeEventListener("error", this.errorHandler);
      }
      if (this.rejectionHandler) {
        window.removeEventListener("unhandledrejection", this.rejectionHandler);
      }
      if (this.pagehideHandler) {
        window.removeEventListener("pagehide", this.pagehideHandler);
      }
    }
    this.stopFlushTimer();
    this.clearAsyncDetectors();
    this.clickHandler = null;
    this.errorHandler = null;
    this.rejectionHandler = null;
    this.visibilityHandler = null;
    this.pagehideHandler = null;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.finalizeCurrentView();
    this.destroyed = true;
    this.detachDomListeners();
    this.activeFlows.clear();
  }
}
