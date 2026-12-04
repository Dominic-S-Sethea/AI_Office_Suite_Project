// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UxTelemetryInsightsReport } from "@ai-office-suite/shared-contracts";
import { AppearanceStudio } from "../apps/web/src/components/AppearanceStudio.tsx";
import { UxTelemetryPanel } from "../apps/web/src/components/telemetry/UxTelemetryPanel.tsx";
import { UxTelemetryProvider } from "../apps/web/src/hooks/useUxTelemetry.tsx";
import {
  TELEMETRY_OPT_OUT_STORAGE_KEY,
  UxTelemetryCollector,
  classifyViewportBucket,
  resolveSafeTargetId,
  sanitizeClientMetadata,
} from "../apps/web/src/services/telemetry/uxTelemetryClient.ts";
import { ThemeProvider } from "../apps/web/src/theme/ThemeProvider.tsx";

function buildSampleInsights(overrides?: Partial<UxTelemetryInsightsReport>): UxTelemetryInsightsReport {
  return {
    generatedAt: "2026-12-04T15:00:00.000Z",
    windowDays: 30,
    filters: {
      studioId: null,
      viewportBucket: null,
      locale: null,
      featureArea: null,
    },
    summary: {
      totalEvents: 42,
      uniqueUsers: 6,
      uniqueSessions: 14,
      overallUsabilityScore: 68,
      totalFrictionSignals: 9,
      totalErrors: 3,
      avgFlowCompletionRatePct: 62.5,
      needsAttentionCount: 1,
      watchCount: 1,
      healthyCount: 1,
      correlatedOpenFeedbackCount: 2,
    },
    features: [
      {
        featureArea: "data_prep",
        label: "Data Preparation",
        studioId: "documents",
        views: 8,
        interactions: 4,
        uniqueUsers: 4,
        rageClicks: 4,
        deadClicks: 2,
        quickBounces: 3,
        errors: 2,
        slowInteractions: 1,
        helpTriggers: 2,
        feedbackReports: 2,
        openFeedbackCount: 2,
        medianDurationMs: 1850,
        p95DurationMs: 4100,
        errorRatePct: 16.7,
        frictionRatePct: 75,
        funnelAbandonmentRatePct: 50,
        usabilityScore: 34,
        status: "needs_attention",
        topIssues: ["4 rage clicks", "2 dead clicks", "3 quick bounces (<4s)"],
        recommendations: [
          "Add immediate visual busy/disabled state and optimistic progress feedback on rapid-click controls.",
        ],
      },
      {
        featureArea: "document_editor",
        label: "Document Studio",
        studioId: "documents",
        views: 18,
        interactions: 12,
        uniqueUsers: 6,
        rageClicks: 0,
        deadClicks: 0,
        quickBounces: 0,
        errors: 0,
        slowInteractions: 0,
        helpTriggers: 0,
        feedbackReports: 0,
        openFeedbackCount: 0,
        medianDurationMs: 420,
        p95DurationMs: 980,
        errorRatePct: 0,
        frictionRatePct: 0,
        funnelAbandonmentRatePct: 0,
        usabilityScore: 100,
        status: "healthy",
        topIssues: [],
        recommendations: [],
      },
    ],
    needsAttention: [],
    funnels: [
      {
        flowName: "stage_dataset",
        featureArea: "data_prep",
        studioId: "documents",
        started: 8,
        completed: 4,
        abandoned: 3,
        errored: 1,
        completionRatePct: 50,
        abandonmentRatePct: 50,
        medianCompletionMs: 2200,
      },
    ],
    frictionHotspots: [
      {
        targetId: "stage-csv-btn",
        featureArea: "data_prep",
        studioId: "documents",
        rageClicks: 4,
        deadClicks: 1,
        errors: 2,
        totalFriction: 7,
        affectedUsers: 4,
        dominantViewport: "mobile",
        suggestion: "Add immediate loading/busy feedback, debounce double-clicks, and verify handler latency.",
      },
    ],
    adoptionGaps: [
      {
        featureArea: "workflow_packages",
        label: "Workflows & Packages",
        studioId: "documents",
        description: "Linked certified metrics and reporting packages.",
        interactions: 0,
        uniqueUsers: 0,
        reason: "Zero recorded sessions — check navigation discoverability or Command Palette keywords.",
      },
    ],
    recommendations: [
      {
        id: "data_prep:rage",
        priority: "high",
        featureArea: "data_prep",
        studioId: "documents",
        usabilityScore: 34,
        title: "Eliminate rage clicks in Data Preparation",
        evidence: "4 rage-click bursts across 4 users (33.3% of activity).",
        actionableChange:
          "Add immediate visual busy/disabled state and optimistic progress feedback on rapid-click controls.",
      },
    ],
    studioBreakdown: [],
    viewportBreakdown: [
      {
        key: "mobile",
        label: "Mobile",
        totalEvents: 12,
        uniqueUsers: 3,
        frictionEvents: 6,
        errorEvents: 2,
        frictionRatePct: 50,
        errorRatePct: 16.7,
        usabilityScore: 42,
      },
    ],
    localeBreakdown: [
      {
        key: "km",
        label: "Khmer (KM)",
        totalEvents: 10,
        uniqueUsers: 2,
        frictionEvents: 4,
        errorEvents: 1,
        frictionRatePct: 40,
        errorRatePct: 10,
        usabilityScore: 54,
      },
    ],
    dailyTrend: [],
    ...overrides,
  };
}

describe("UX Telemetry Collector SDK, Dashboard UI & Privacy Controls", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  describe("1. UxTelemetryCollector Client SDK", () => {
    it("detects rage clicks, dead clicks, quick bounces, dwells, and funnels while excluding authoring surfaces & PII", async () => {
      vi.useFakeTimers();
      const postedBatches: Array<Array<Record<string, unknown>>> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          if (typeof init?.body === "string") {
            const parsed = JSON.parse(init.body) as { events: Array<Record<string, unknown>> };
            postedBatches.push(parsed.events);
          }
          return new Response(JSON.stringify({ accepted: 1 }), { status: 202 });
        }),
      );

      expect(classifyViewportBucket(390)).toBe("mobile");
      expect(classifyViewportBucket(768)).toBe("tablet");
      expect(classifyViewportBucket(1280)).toBe("desktop");
      expect(classifyViewportBucket(1920)).toBe("ultrawide");

      expect(
        sanitizeClientMetadata({
          email: "user@secret.test",
          prompt: "do not store",
          query: "user search",
          reason: "Timeout with admin@company.test",
          stepCount: 3,
        }),
      ).toEqual({
        reason: "Timeout with [REDACTED_EMAIL]",
        stepCount: 3,
      });

      const host = document.createElement("div");
      const rageBtn = document.createElement("button");
      rageBtn.setAttribute("data-telemetry-id", "save-report-btn");
      rageBtn.textContent = "Confidential Document Title Should Not Leak";
      const deadBtn = document.createElement("button");
      deadBtn.setAttribute("data-testid", "dead-action-btn");
      const editorBox = document.createElement("div");
      editorBox.setAttribute("data-authoring-clarity", "true");
      const editorPara = document.createElement("p");
      editorBox.appendChild(editorPara);
      const ignoredBtn = document.createElement("button");
      ignoredBtn.setAttribute("data-telemetry-ignore", "true");

      host.append(rageBtn, deadBtn, editorBox, ignoredBtn);
      document.body.appendChild(host);

      expect(resolveSafeTargetId(rageBtn)).toBe("save-report-btn");
      expect(resolveSafeTargetId(ignoredBtn)).toBeNull();

      const collector = new UxTelemetryCollector({
        getStudio: () => "documents",
        getLocale: () => "bilingual",
      });
      collector.attachDomListeners();

      // View quick bounce (< 4s with 0 interactions)
      collector.trackViewEnter("documents", "data_prep");
      vi.advanceTimersByTime(1_500);
      collector.trackViewEnter("analytics", "powerbi_studio");

      // Normal view dwell (>= 4s), then switch to another studio to finalize dwell
      vi.advanceTimersByTime(4_500);
      collector.trackViewEnter("appearance", "appearance_studio");

      // Authoring surface triple-click should NOT trigger rage or dead click
      for (let i = 0; i < 4; i++) {
        editorPara.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 20, clientY: 20 }));
      }

      // Rage click on rageBtn (3 clicks inside 900ms & 36px)
      for (let i = 0; i < 3; i++) {
        rageBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 100 + i, clientY: 100 }));
        vi.advanceTimersByTime(100);
      }

      // Dead click on deadBtn (0 DOM mutation after 650ms)
      deadBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 200, clientY: 200 }));
      await act(async () => {
        vi.advanceTimersByTime(650);
      });

      // Funnels: complete & abandon
      collector.startFlow("create_document", "document_editor", "documents");
      vi.advanceTimersByTime(500);
      collector.completeFlow("create_document", { language: "bilingual" });

      collector.startFlow("export_pdf", "document_editor", "documents");
      vi.advanceTimersByTime(300);
      collector.abandonFlow("export_pdf", "user_cancelled");

      // Flush queued events
      const flushed = await collector.flush();
      expect(flushed).toBe(true);
      collector.destroy();

      const allEvents = postedBatches.flat();
      expect(allEvents.some((e) => e.action === "quick_bounce" && e.featureArea === "data_prep")).toBe(true);
      expect(allEvents.some((e) => e.action === "view_dwell" && e.featureArea === "powerbi_studio")).toBe(true);
      expect(allEvents.some((e) => e.action === "rage_click" && e.targetId === "save-report-btn")).toBe(true);
      expect(allEvents.some((e) => e.action === "dead_click" && e.targetId === "dead-action-btn")).toBe(true);
      expect(allEvents.some((e) => e.flowName === "create_document" && e.flowStep === "complete")).toBe(true);
      expect(allEvents.some((e) => e.flowName === "export_pdf" && e.outcome === "abandoned")).toBe(true);
      // Confirm no text content leaked
      expect(JSON.stringify(allEvents)).not.toContain("Confidential Document Title");
    });

    it("respects opt-out flag and fails silently when network rejects", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error("Offline");
        }),
      );

      const collector = new UxTelemetryCollector();
      collector.trackFeatureUse("document_editor", "save");
      expect(collector.getQueueSize()).toBe(1);

      // Network failure must NOT throw
      await expect(collector.flush()).resolves.toBe(false);

      // Opt-out clears queue & ignores subsequent tracking
      collector.setOptedOut(true);
      expect(window.localStorage.getItem(TELEMETRY_OPT_OUT_STORAGE_KEY)).toBe("true");
      expect(collector.getQueueSize()).toBe(0);

      collector.trackFeatureUse("document_editor", "save");
      expect(collector.getQueueSize()).toBe(0);
      collector.destroy();
    });

    it("stops background flush interval ticks when opted out and restarts on opt-in", async () => {
      vi.useFakeTimers();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ accepted: 1 }), { status: 202 })),
      );
      const collector = new UxTelemetryCollector({
        flushIntervalMs: 5_000,
        enableAutoFlushInTests: true,
      });
      const flushSpy = vi.spyOn(collector, "flush");
      collector.attachDomListeners();
      collector.setOptedOut(true);

      await vi.advanceTimersByTimeAsync(12_000);
      expect(flushSpy).not.toHaveBeenCalled();

      collector.setOptedOut(false);
      await vi.advanceTimersByTimeAsync(5_500);
      expect(flushSpy).toHaveBeenCalledTimes(1);
      collector.destroy();
    });
  });

  describe("2. UxTelemetryPanel & Appearance Privacy Controls", () => {
    it("renders insights, applies filters, exports CSV/JSON, shows trail, purges retention, and enforces 403 view", async () => {
      const fetchCalls: Array<{ url: string; method: string }> = [];
      const sampleReport = buildSampleInsights();

      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = (init?.method ?? "GET").toUpperCase();
          fetchCalls.push({ url, method });

          if (url.includes("/api/v1/telemetry/insights")) {
            return new Response(JSON.stringify(sampleReport), { status: 200 });
          }
          if (url.includes("/api/v1/telemetry/export") && url.includes("format=csv")) {
            return new Response("section,feature_or_flow\nfeature_health,data_prep\n", {
              status: 200,
              headers: { "Content-Type": "text/csv" },
            });
          }
          if (url.includes("/api/v1/telemetry/export") && url.includes("format=json")) {
            return new Response(JSON.stringify(sampleReport), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.includes("/api/v1/telemetry/events") && method === "GET") {
            return new Response(
              JSON.stringify({
                items: [
                  {
                    eventId: "ev_1",
                    actorHash: "usr_a1b2c3d4e5",
                    actorRole: "editor",
                    sessionId: "ses_1",
                    eventType: "friction_signal",
                    studioId: "documents",
                    featureArea: "data_prep",
                    action: "rage_click",
                    targetId: "stage-csv-btn",
                    flowName: null,
                    flowStep: null,
                    outcome: "friction",
                    durationMs: null,
                    viewportBucket: "mobile",
                    locale: "km",
                    metadata: { clickCount: 4 },
                    occurredAt: "2026-12-04T12:00:00.000Z",
                  },
                ],
                total: 1,
                windowDays: 30,
              }),
              { status: 200 },
            );
          }
          if (url.includes("/api/v1/telemetry/retention") && method === "DELETE") {
            return new Response(JSON.stringify({ ok: true, deletedCount: 5 }), { status: 200 });
          }
          return new Response(JSON.stringify({}), { status: 200 });
        }),
      );

      render(<UxTelemetryPanel role="owner" />);

      await waitFor(() => {
        expect(screen.getByTestId("telemetry-feature-card-data_prep")).toBeTruthy();
      });

      expect(screen.getByText("68 / 100")).toBeTruthy();
      expect(screen.getByText(/34 · Needs Attention/)).toBeTruthy();
      expect(screen.getByText("Eliminate rage clicks in Data Preparation")).toBeTruthy();
      expect(screen.getByText("stage_dataset")).toBeTruthy();
      expect(screen.getAllByText("stage-csv-btn").length).toBeGreaterThan(0);

      // Filter change triggers updated query
      fireEvent.change(screen.getByLabelText("Filter telemetry by locale"), {
        target: { value: "km" },
      });
      await waitFor(() => {
        expect(fetchCalls.some((c) => c.url.includes("locale=km"))).toBe(true);
      });

      // CSV & JSON exports
      fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
      await waitFor(() => {
        expect(fetchCalls.some((c) => c.url.includes("/api/v1/telemetry/export") && c.url.includes("format=csv"))).toBe(true);
      });
      fireEvent.click(screen.getByRole("button", { name: "Export JSON" }));
      await waitFor(() => {
        expect(fetchCalls.some((c) => c.url.includes("/api/v1/telemetry/export") && c.url.includes("format=json"))).toBe(true);
      });

      // Inspect recent anonymized event trail
      fireEvent.click(screen.getByRole("button", { name: "Inspect Recent Event Trail" }));
      await waitFor(() => {
        expect(screen.getByText("usr_a1b2c3d4e5")).toBeTruthy();
      });

      // 2-step Retention Purge
      fireEvent.click(screen.getByRole("button", { name: "Purge Retention Data" }));
      fireEvent.click(screen.getByRole("button", { name: "Confirm Purge" }));
      await waitFor(() => {
        expect(fetchCalls.some((c) => c.method === "DELETE" && c.url.includes("/api/v1/telemetry/retention"))).toBe(true);
      });

      // Verify 403 RBAC state renders friendly privacy notice
      cleanup();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          new Response(
            JSON.stringify({ error: "Role 'editor' is not authorized to view UX telemetry insights." }),
            { status: 403 },
          ),
        ),
      );
      render(<UxTelemetryPanel role="editor" />);
      await waitFor(() => {
        expect(screen.getByTestId("telemetry-rbac-notice")).toBeTruthy();
      });
      expect(screen.getByTestId("telemetry-rbac-notice").textContent).toContain("Appearance & Design Studio");

      // Switching role from editor -> owner while mounted reloads telemetry insights automatically
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          new Response(JSON.stringify(sampleReport), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        ),
      );
      cleanup();
      const { rerender } = render(<UxTelemetryPanel role="editor" />);
      rerender(<UxTelemetryPanel role="owner" />);
      await waitFor(() => {
        expect(screen.getByTestId("telemetry-feature-card-data_prep")).toBeTruthy();
      });
    });

    it("supports opt-out toggle and two-step self-service telemetry deletion inside AppearanceStudio", async () => {
      const fetchCalls: Array<{ url: string; method: string }> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = (init?.method ?? "GET").toUpperCase();
          fetchCalls.push({ url, method });
          if (url.includes("/api/v1/telemetry/my-data") && method === "DELETE") {
            return new Response(JSON.stringify({ ok: true, deletedCount: 7 }), { status: 200 });
          }
          return new Response(JSON.stringify({}), { status: 200 });
        }),
      );

      render(
        <ThemeProvider disableServerSync>
          <UxTelemetryProvider>
            <AppearanceStudio />
          </UxTelemetryProvider>
        </ThemeProvider>,
      );

      const optOutSwitch = screen.getByTestId("telemetry-opt-out-switch");
      expect(optOutSwitch.getAttribute("aria-checked")).toBe("false");
      fireEvent.click(optOutSwitch);
      expect(optOutSwitch.getAttribute("aria-checked")).toBe("true");
      expect(window.localStorage.getItem(TELEMETRY_OPT_OUT_STORAGE_KEY)).toBe("true");

      // Two-step confirmation: initial click opens Cancel / Confirm without deleting
      fireEvent.click(screen.getByTestId("telemetry-delete-my-data"));
      fireEvent.click(screen.getByTestId("telemetry-cancel-delete-my-data"));
      expect(fetchCalls.some((c) => c.method === "DELETE" && c.url.includes("/api/v1/telemetry/my-data"))).toBe(false);

      fireEvent.click(screen.getByTestId("telemetry-delete-my-data"));
      fireEvent.click(screen.getByTestId("telemetry-confirm-delete-my-data"));
      await waitFor(() => {
        expect(screen.getByTestId("telemetry-privacy-status").textContent).toContain(
          "Deleted 7 of your recorded UX telemetry events.",
        );
      });
      expect(fetchCalls.some((c) => c.method === "DELETE" && c.url.includes("/api/v1/telemetry/my-data"))).toBe(true);
    });

    it("passes zero-sink security scan and 44px mobile CSS cascade checks on new telemetry frontend files", () => {
      const root = process.cwd();
      const files = [
        "apps/web/src/services/telemetry/uxTelemetryClient.ts",
        "apps/web/src/hooks/useUxTelemetry.tsx",
        "apps/web/src/components/telemetry/UxTelemetryPanel.tsx",
        "apps/web/src/components/telemetry/UxTelemetryPanel.css",
      ];

      for (const rel of files) {
        const src = readFileSync(path.join(root, rel), "utf8");
        expect(src).not.toMatch(/\beval\s*\(/);
        expect(src).not.toMatch(/\bnew\s+Function\b/);
        expect(src).not.toMatch(/dangerouslySetInnerHTML/);
        expect(src).not.toMatch(/\.innerHTML\b/);
        expect(src).not.toMatch(/@tailwind\b/);
      }

      const css = readFileSync(
        path.join(root, "apps/web/src/components/telemetry/UxTelemetryPanel.css"),
        "utf8",
      );
      expect(css).toContain("@media (max-width: 640px), (pointer: coarse)");
      expect(css).toContain("min-height: 44px");
    });
  });
});
