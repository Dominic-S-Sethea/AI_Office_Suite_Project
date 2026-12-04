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
import type {
  UxTelemetryLocale,
  UxTelemetryOutcome,
  UxTelemetryStudioId,
} from "@ai-office-suite/shared-contracts";
import {
  UxTelemetryCollector,
  type TrackTelemetryInput,
  type UxTelemetryCollectorOptions,
} from "../services/telemetry/uxTelemetryClient.ts";

export interface UxTelemetryContextValue {
  optedOut: boolean;
  setOptedOut: (flag: boolean) => void;
  sessionId: string;
  track: (event: TrackTelemetryInput) => void;
  trackFeatureUse: (
    featureArea: string,
    action: string,
    options?: {
      studioId?: UxTelemetryStudioId;
      targetId?: string;
      outcome?: UxTelemetryOutcome;
      durationMs?: number;
      metadata?: Record<string, unknown>;
    },
  ) => void;
  trackViewEnter: (studioId: UxTelemetryStudioId, featureArea: string, panelId?: string) => void;
  startFlow: (
    flowName: string,
    featureArea: string,
    studioId?: UxTelemetryStudioId,
    metadata?: Record<string, unknown>,
  ) => void;
  completeFlow: (flowName: string, metadata?: Record<string, unknown>) => void;
  abandonFlow: (flowName: string, reason?: string) => void;
  failFlow: (flowName: string, errorCode?: string) => void;
  flush: () => Promise<boolean>;
}

const NOOP_TELEMETRY_CONTEXT: UxTelemetryContextValue = {
  optedOut: false,
  setOptedOut: () => {},
  sessionId: "ses_noop",
  track: () => {},
  trackFeatureUse: () => {},
  trackViewEnter: () => {},
  startFlow: () => {},
  completeFlow: () => {},
  abandonFlow: () => {},
  failFlow: () => {},
  flush: async () => false,
};

const UxTelemetryContext = createContext<UxTelemetryContextValue | null>(null);

export function useUxTelemetryController(
  options: UxTelemetryCollectorOptions = {},
): UxTelemetryContextValue {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const createCollector = (): UxTelemetryCollector =>
    new UxTelemetryCollector({
      getHeaders: () => optionsRef.current.getHeaders?.() ?? {},
      getStudio: () => optionsRef.current.getStudio?.() ?? "documents",
      getLocale: () => optionsRef.current.getLocale?.() ?? "en",
      isAuthenticated: () => optionsRef.current.isAuthenticated?.() ?? true,
      enableAutoFlushInTests: options.enableAutoFlushInTests,
      flushIntervalMs: options.flushIntervalMs,
      maxBatchSize: options.maxBatchSize,
      endpoint: options.endpoint,
    });

  const collectorRef = useRef<UxTelemetryCollector | null>(null);
  if (!collectorRef.current) {
    collectorRef.current = createCollector();
  }

  const [optedOut, setOptedOutState] = useState<boolean>(() =>
    collectorRef.current ? collectorRef.current.isOptedOut() : false,
  );

  useEffect(() => {
    const collector = collectorRef.current ?? createCollector();
    collectorRef.current = collector;
    collector.attachDomListeners();
    return () => {
      collector.destroy();
      if (collectorRef.current === collector) {
        collectorRef.current = null;
      }
    };
  }, []);

  const setOptedOut = useCallback((flag: boolean) => {
    collectorRef.current?.setOptedOut(flag);
    setOptedOutState(Boolean(flag));
  }, []);

  const track = useCallback((event: TrackTelemetryInput) => {
    collectorRef.current?.track(event);
  }, []);

  const trackFeatureUse = useCallback<UxTelemetryContextValue["trackFeatureUse"]>(
    (featureArea, action, opts) => {
      collectorRef.current?.trackFeatureUse(featureArea, action, opts);
    },
    [],
  );

  const trackViewEnter = useCallback<UxTelemetryContextValue["trackViewEnter"]>(
    (studioId, featureArea, panelId) => {
      collectorRef.current?.trackViewEnter(studioId, featureArea, panelId);
    },
    [],
  );

  const startFlow = useCallback<UxTelemetryContextValue["startFlow"]>(
    (flowName, featureArea, studioId, metadata) => {
      collectorRef.current?.startFlow(flowName, featureArea, studioId, metadata);
    },
    [],
  );

  const completeFlow = useCallback<UxTelemetryContextValue["completeFlow"]>(
    (flowName, metadata) => {
      collectorRef.current?.completeFlow(flowName, metadata);
    },
    [],
  );

  const abandonFlow = useCallback<UxTelemetryContextValue["abandonFlow"]>(
    (flowName, reason) => {
      collectorRef.current?.abandonFlow(flowName, reason);
    },
    [],
  );

  const failFlow = useCallback<UxTelemetryContextValue["failFlow"]>(
    (flowName, errorCode) => {
      collectorRef.current?.failFlow(flowName, errorCode);
    },
    [],
  );

  const flush = useCallback(async () => {
    return (await collectorRef.current?.flush()) ?? false;
  }, []);

  return useMemo<UxTelemetryContextValue>(
    () => ({
      optedOut,
      setOptedOut,
      sessionId: collectorRef.current?.getSessionId() ?? "ses_local",
      track,
      trackFeatureUse,
      trackViewEnter,
      startFlow,
      completeFlow,
      abandonFlow,
      failFlow,
      flush,
    }),
    [
      optedOut,
      setOptedOut,
      track,
      trackFeatureUse,
      trackViewEnter,
      startFlow,
      completeFlow,
      abandonFlow,
      failFlow,
      flush,
    ],
  );
}

export interface UxTelemetryProviderProps {
  children: ReactNode;
  value?: UxTelemetryContextValue;
  apiHeaders?: Record<string, string>;
  activeStudio?: UxTelemetryStudioId;
  locale?: UxTelemetryLocale;
  isAuthenticated?: boolean;
  enableAutoFlushInTests?: boolean;
}

const EMPTY_HEADERS: Record<string, string> = {};

function OwnedUxTelemetryProvider({
  children,
  apiHeaders = EMPTY_HEADERS,
  activeStudio = "documents",
  locale = "en",
  isAuthenticated = true,
  enableAutoFlushInTests = false,
}: Omit<UxTelemetryProviderProps, "value">) {
  const value = useUxTelemetryController({
    getHeaders: () => apiHeaders,
    getStudio: () => activeStudio,
    getLocale: () => locale,
    isAuthenticated: () => isAuthenticated,
    enableAutoFlushInTests,
  });
  return <UxTelemetryContext.Provider value={value}>{children}</UxTelemetryContext.Provider>;
}

export function UxTelemetryProvider({
  children,
  value,
  ...rest
}: UxTelemetryProviderProps) {
  if (value) {
    return <UxTelemetryContext.Provider value={value}>{children}</UxTelemetryContext.Provider>;
  }
  return <OwnedUxTelemetryProvider {...rest}>{children}</OwnedUxTelemetryProvider>;
}

export function useOptionalUxTelemetry(): UxTelemetryContextValue | null {
  return useContext(UxTelemetryContext);
}

export function useUxTelemetry(): UxTelemetryContextValue {
  return useContext(UxTelemetryContext) ?? NOOP_TELEMETRY_CONTEXT;
}
