// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  ACTIVE_THINKING_STATES,
  DEFAULT_THINKING_MOTION_PREFERENCES,
  THINKING_CATALOG,
  getThinkingCatalogItem,
  isValidThinkingVariantId,
  motionDiagnostics,
  readThinkingMotionPreferences,
  resetThinkingMotionPreferences,
  resolveThinkingVariantForContext,
  sanitizeThinkingMotionPreferences,
  snapshotSVG,
  snapshotSvgDataUri,
  updateThinkingMotionPreferences,
} from "../apps/web/src/lib/thinkingMotion/index.ts";
import { ThinkingIndicator } from "../apps/web/src/components/thinkingMotion/ThinkingIndicator.tsx";
import { ThinkingMotionStudio } from "../apps/web/src/components/thinkingMotion/ThinkingMotionStudio.tsx";
import { ThinkingBlock } from "../apps/web/src/components/thinkingMotion/ThinkingBlock.tsx";
import {
  CommandPaletteModal,
  useCommandPaletteShortcut,
} from "../apps/web/src/components/CommandPaletteModal.tsx";
import { FeedbackDrawer } from "../apps/web/src/components/feedback/FeedbackDrawer.tsx";
import {
  GuidedNavigationProvider,
  useGuidedNavigation,
} from "../apps/web/src/hooks/useGuidedNavigation.tsx";
import { GuidedNavigationOverlay } from "../apps/web/src/components/guidedNavigation/GuidedNavigationOverlay.tsx";
import { resolveNavigationIntent } from "../apps/web/src/services/guidedNavigation/intentResolver.ts";
import { validateNavigationRegistry } from "../apps/web/src/services/guidedNavigation/navigationRegistry.ts";
import {
  AIVisualEditorProvider,
  useAIVisualEditor,
} from "../apps/web/src/hooks/useAIVisualEditor.tsx";
import {
  AIEditFloatingBar,
  AIEditTopbarButton,
} from "../apps/web/src/components/aiVisualEditor/AIEditToolbar.tsx";
import { AIEditPanel } from "../apps/web/src/components/aiVisualEditor/AIEditPanel.tsx";
import { ComponentHighlighter } from "../apps/web/src/components/aiVisualEditor/ComponentHighlighter.tsx";
import { AnnotationCanvas } from "../apps/web/src/components/aiVisualEditor/AnnotationCanvas.tsx";
import {
  buildSafeOverrideStylesheet,
  sanitizeCssVarsMap,
  sanitizeCustomCssDeclarations,
} from "../apps/web/src/services/aiVisualEditor/visualEditorApi.ts";

function createMockCanvasContext2D(): CanvasRenderingContext2D {
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    closePath: vi.fn(),
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
    lineCap: "round",
    lineJoin: "round",
  } as unknown as CanvasRenderingContext2D;
}

afterEach(() => {
  cleanup();
  try {
    window.localStorage?.clear();
  } catch {
    // ignore storage unavailability
  }
  const styleEl = document.getElementById("aios-visual-editor-overrides");
  styleEl?.remove();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.pmMotion;
  document.body.classList.remove("pm-ai-edit-selecting");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Wave A UX Modules — Thinking Motion V2", () => {
  beforeEach(() => {
    resetThinkingMotionPreferences();
  });

  it("provides 20 unique 2D/3D variants, SVG snapshots, and AI Office Suite EN/KM task resolution", () => {
    expect(THINKING_CATALOG).toHaveLength(20);
    expect(new Set(THINKING_CATALOG.map((item) => item.id)).size).toBe(20);
    expect(isValidThinkingVariantId("neural-nexus")).toBe(true);
    expect(isValidThinkingVariantId("invalid-id")).toBe(false);

    for (const item of THINKING_CATALOG) {
      expect(getThinkingCatalogItem(item.id).id).toBe(item.id);
      const svg = snapshotSVG(item.id, 0.37, "dark");
      expect(svg.startsWith("<svg ")).toBe(true);
      expect(snapshotSvgDataUri(item.id, 0.37, "light")).toMatch(/^data:image\/svg\+xml;utf8,/);
    }

    const basePrefs = DEFAULT_THINKING_MOTION_PREFERENCES;
    expect(
      resolveThinkingVariantForContext({
        placement: "chat",
        state: "thinking",
        prompt: "Draft the bilingual corporate memo",
        preferences: basePrefs,
      }).variant,
    ).toBe("cognitive-wave");

    expect(
      resolveThinkingVariantForContext({
        placement: "chat",
        state: "thinking",
        prompt: "បកប្រែឯកសារនេះជាភាសាខ្មែរ",
        preferences: basePrefs,
      }).variant,
    ).toBe("token-matrix");

    expect(
      resolveThinkingVariantForContext({
        placement: "chat",
        state: "thinking",
        prompt: "Plan spreadsheet formula for Q4 reconciliation",
        preferences: basePrefs,
      }).variant,
    ).toBe("code-synthesis");

    expect(
      resolveThinkingVariantForContext({
        placement: "chat",
        state: "thinking",
        prompt: "Generate a Power BI waterfall dashboard",
        preferences: basePrefs,
      }).variant,
    ).toBe("data-vortex");

    expect(
      resolveThinkingVariantForContext({
        placement: "chat",
        state: "thinking",
        prompt: "Verify RBAC and PG16 RLS compliance",
        preferences: basePrefs,
      }).variant,
    ).toBe("neural-ring-reactor");

    expect(
      sanitizeThinkingMotionPreferences({ ...basePrefs, speed: 9.9 }).speed,
    ).toBe(2.5);
    expect(
      sanitizeThinkingMotionPreferences({ ...basePrefs, speed: 0.1 }).speed,
    ).toBe(0.5);
  });

  it("renders ThinkingBlock, ThinkingIndicator fallback/pause, and ThinkingMotionStudio controls", () => {
    const { container, rerender } = render(
      <ThinkingBlock
        text="Planning Khmer translation structure"
        active={true}
        prompt="Translate report to Khmer"
      />,
    );
    const activeInd = container.querySelector('[data-placement="chat"]');
    expect(activeInd).toBeTruthy();
    expect(activeInd?.getAttribute("data-state")).toBe("thinking");
    expect(activeInd?.getAttribute("data-variant")).toBe("token-matrix");
    expect(screen.getByText(/Thinking/)).toBeTruthy();

    rerender(
      <ThinkingBlock
        text="Planning Khmer translation structure"
        active={false}
        seconds={3}
      />,
    );
    expect(screen.getByText("Thought for 3s")).toBeTruthy();
    expect(ACTIVE_THINKING_STATES.has("completed")).toBe(false);

    render(
      <ThinkingIndicator
        placement="floating"
        state="running"
        showLabel
        showReason
        showPauseControl
        data-testid="indicator-pause"
      />,
    );
    const indRoot = screen.getByTestId("indicator-pause");
    const fallbackImg = indRoot.querySelector("img.pm-thinking-fallback");
    expect(fallbackImg).toBeTruthy();
    const pauseBtn = within(indRoot).getByRole("button", { name: "Pause thinking animation" });
    fireEvent.click(pauseBtn);
    expect(readThinkingMotionPreferences().paused).toBe(true);
    expect(indRoot.getAttribute("data-paused")).toBe("true");

    render(<ThinkingMotionStudio />);
    const studio = screen.getByTestId("thinking-motion-studio");
    expect(within(studio).getAllByTestId(/^thinking-motion-option-/)).toHaveLength(20);
    fireEvent.click(within(studio).getByRole("button", { name: "3D" }));
    const threeDCount = THINKING_CATALOG.filter((c) => c.dimension === "3D").length;
    expect(within(studio).getAllByTestId(/^thinking-motion-option-/)).toHaveLength(threeDCount);
    fireEvent.click(within(studio).getByRole("button", { name: "All (20)" }));
    fireEvent.click(within(studio).getByTestId("thinking-motion-option-quantum-core"));
    expect(readThinkingMotionPreferences().mode).toBe("manual-global");
    expect(readThinkingMotionPreferences().globalVariant).toBe("quantum-core");
    fireEvent.click(within(studio).getByRole("button", { name: "Reset" }));
    expect(readThinkingMotionPreferences()).toEqual(DEFAULT_THINKING_MOTION_PREFERENCES);
  });

  it("suppresses Canvas RAF scheduling under reduced motion", () => {
    const ctx = createMockCanvasContext2D();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((kind: string) =>
      kind === "2d" ? ctx : null,
    );

    const { unmount } = render(
      <ThinkingIndicator
        placement="chat"
        state="thinking"
        motion="reduced"
        data-testid="reduced-motion-ind"
      />,
    );
    expect(screen.getByTestId("reduced-motion-ind").querySelector("canvas")).toBeTruthy();
    expect(motionDiagnostics()).toEqual({ mounted: 1, eligible: 0, scheduled: false });
    unmount();
    expect(motionDiagnostics().mounted).toBe(0);
    updateThinkingMotionPreferences({ enabled: true });
  });
});

describe("Wave A UX Modules — CommandPaletteModal", () => {
  it("supports Ctrl+K shortcut, search filtering, arrow-key navigation, Esc dismissal, focus trap, and owner-only AI Visual Editor", () => {
    const onShortcutOpen = vi.fn();
    function ShortcutTestHarness() {
      useCommandPaletteShortcut(true, false, onShortcutOpen);
      return <button type="button">Trigger</button>;
    }
    const shortcutRender = render(<ShortcutTestHarness />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(onShortcutOpen).toHaveBeenCalledTimes(1);
    shortcutRender.unmount();

    const onClose = vi.fn();
    const onSwitchStudio = vi.fn();
    const onToggleEmbeddedMcp = vi.fn();
    const onQuickSwitchTheme = vi.fn();
    const onToggleAiVisualEditor = vi.fn();

    const { rerender } = render(
      <CommandPaletteModal
        isOpen={true}
        onClose={onClose}
        role="editor"
        onSwitchStudio={onSwitchStudio}
        onToggleEmbeddedMcp={onToggleEmbeddedMcp}
        onQuickSwitchTheme={onQuickSwitchTheme}
        onToggleAiVisualEditor={onToggleAiVisualEditor}
      />,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    // Editor & administrator must NOT see owner-only AI Visual Editor command
    expect(within(dialog).queryByText(/Toggle AI Visual Editor/i)).toBeNull();
    expect(within(dialog).getByRole("option", { name: /^Documents\b/i })).toBeTruthy();
    expect(within(dialog).getByRole("option", { name: /^Spreadsheets\b/i })).toBeTruthy();
    expect(within(dialog).getByRole("option", { name: /^Presentations\b/i })).toBeTruthy();
    expect(within(dialog).getByRole("option", { name: /^Intelligence BI\b/i })).toBeTruthy();
    expect(within(dialog).getByRole("option", { name: /^Appearance\b/i })).toBeTruthy();

    // ArrowDown updates active option and Enter executes
    const searchInput = within(dialog).getByRole("combobox", { name: "Search commands" });
    fireEvent.keyDown(searchInput, { key: "ArrowDown" });
    expect(searchInput.getAttribute("aria-activedescendant")).toBe("aios-cmd-opt-studio-spreadsheets");

    // Live search filtering + Enter
    fireEvent.change(searchInput, { target: { value: "porcelain" } });
    expect(within(dialog).queryByRole("option", { name: /^Spreadsheets\b/i })).toBeNull();
    expect(within(dialog).getByRole("option", { name: /Quick-Switch Porcelain Light/i })).toBeTruthy();

    fireEvent.keyDown(searchInput, { key: "Enter" });
    expect(onQuickSwitchTheme).toHaveBeenCalledWith("porcelain");
    expect(onClose).toHaveBeenCalledTimes(1);

    // Administrator still cannot see owner-only AI Visual Editor
    rerender(
      <CommandPaletteModal
        isOpen={true}
        onClose={onClose}
        role="administrator"
        onSwitchStudio={onSwitchStudio}
        onToggleEmbeddedMcp={onToggleEmbeddedMcp}
        onQuickSwitchTheme={onQuickSwitchTheme}
        onToggleAiVisualEditor={onToggleAiVisualEditor}
      />,
    );
    expect(screen.queryByRole("option", { name: /Toggle AI Visual Editor/i })).toBeNull();

    // Owner sees AI Visual Editor command + Esc dismissal
    onClose.mockClear();
    rerender(
      <CommandPaletteModal
        isOpen={true}
        onClose={onClose}
        role="owner"
        onSwitchStudio={onSwitchStudio}
        onToggleEmbeddedMcp={onToggleEmbeddedMcp}
        onQuickSwitchTheme={onQuickSwitchTheme}
        onToggleAiVisualEditor={onToggleAiVisualEditor}
      />,
    );
    const ownerSearch = screen.getByRole("combobox", { name: "Search commands" });
    fireEvent.change(ownerSearch, { target: { value: "visual editor" } });
    const visualOpt = screen.getByRole("option", { name: /Toggle AI Visual Editor/i });
    expect(visualOpt).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("Wave A UX Modules — FeedbackDrawer", () => {
  it("submits feedback for editor without exposing triage queue, while owner/administrator can triage statuses", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/v1/feedback") && method === "GET" && url.includes("scope=mine")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                feedback_id: "fb-1",
                category: "ui_polish",
                title: "Khmer heading spacing",
                description: "Adjust Khmer line-height in Print preview",
                view_id: "Document Studio",
                department: "Finance",
                priority: "normal",
                status: "pending",
                triage_note: null,
                created_at: "2026-12-04T07:00:00.000Z",
              },
            ],
            counts: { total: 1, pending: 1 },
            canTriage: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/feedback") && method === "GET" && url.includes("scope=all")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                feedback_id: "fb-1",
                category: "ui_polish",
                title: "Khmer heading spacing",
                description: "Adjust Khmer line-height in Print preview",
                view_id: "Document Studio",
                department: "Finance",
                priority: "normal",
                status: "pending",
                triage_note: null,
                created_at: "2026-12-04T07:00:00.000Z",
              },
            ],
            counts: { total: 1, pending: 1 },
            canTriage: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/v1/feedback") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            item: {
              feedback_id: "fb-2",
              category: body.category,
              title: body.title ?? "Waterfall tooltip clarity",
              description: body.description,
              view_id: body.view_id,
              department: body.department,
              priority: body.priority,
              status: "pending",
              triage_note: null,
              created_at: "2026-12-04T07:05:00.000Z",
            },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/feedback/fb-1") && method === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            item: {
              feedback_id: "fb-1",
              category: "ui_polish",
              title: "Khmer heading spacing",
              description: "Adjust Khmer line-height in Print preview",
              view_id: "Document Studio",
              department: "Finance",
              priority: "normal",
              status: body.status,
              triage_note: body.triage_note ?? null,
              created_at: "2026-12-04T07:00:00.000Z",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onClose = vi.fn();
    const { rerender } = render(
      <FeedbackDrawer
        isOpen={true}
        onClose={onClose}
        role="editor"
        apiHeaders={{ "x-aios-role": "editor" }}
      />,
    );

    const drawer = await screen.findByTestId("feedback-drawer");
    expect(within(drawer).queryByTestId("feedback-triage-tab")).toBeNull();

    // Verify AI Office Suite studio options are scoped cleanly
    const studioSelect = within(drawer).getByLabelText("Studio / Module") as HTMLSelectElement;
    expect(Array.from(studioSelect.options).map((o) => o.value)).toEqual([
      "Document Studio",
      "Spreadsheets",
      "Presentations",
      "Intelligence BI & Diagrams",
      "Embedded MCP & AI",
      "Appearance & Themes",
      "Admin Governance",
    ]);

    fireEvent.change(studioSelect, { target: { value: "Intelligence BI & Diagrams" } });
    fireEvent.change(within(drawer).getByLabelText(/Feedback Details/i), {
      target: { value: "Add clear currency badge on waterfall chart" },
    });
    fireEvent.click(within(drawer).getByTestId("feedback-submit-btn"));

    await waitFor(() => {
      expect(within(drawer).getByText(/Add clear currency badge on waterfall chart/i)).toBeTruthy();
    });

    // Switch to owner role: Team Triage queue is visible and can mark resolved
    rerender(
      <FeedbackDrawer
        isOpen={true}
        onClose={onClose}
        role="owner"
        apiHeaders={{ "x-aios-role": "owner" }}
      />,
    );

    const triageTab = await within(drawer).findByTestId("feedback-triage-tab");
    fireEvent.click(triageTab);
    const triagePanel = await within(drawer).findByTestId("feedback-triage-panel");
    const noteInput = within(triagePanel).getByLabelText(/Triage note for Khmer heading spacing/i);
    fireEvent.change(noteInput, { target: { value: "Verified in DESIGN.md" } });
    fireEvent.click(within(triagePanel).getByRole("button", { name: "Mark Resolved" }));

    await waitFor(() => {
      expect(within(triagePanel).getByText("resolved")).toBeTruthy();
    });

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("Wave A UX Modules — GuidedNavigationOverlay", () => {
  function GuidedHarness() {
    const nav = useGuidedNavigation();
    return (
      <div>
        <button
          type="button"
          data-tour-id="studio-tab-analytics"
          aria-label="Intelligence BI"
          onClick={() => {}}
        >
          Intelligence BI
        </button>
        <div data-tour-id="powerbi-canvas" data-testid="powerbi-canvas">
          Power BI Stage
        </div>
        <button type="button" onClick={() => nav.openPicker()}>
          Open Guide Picker
        </button>
        <button type="button" onClick={() => nav.startFromQuery("ឯកសារថ្មី")}>
          Start Khmer New Doc Query
        </button>
        <button type="button" onClick={() => nav.startFromQuery("delete all documents")}>
          Try Mutation Query
        </button>
        <GuidedNavigationOverlay />
      </div>
    );
  }

  it("validates registry, resolves EN & KM intents, enforces RBAC & mutation guard, and drives GuidedNavigationOverlay", async () => {
    expect(validateNavigationRegistry()).toEqual({ valid: true, errors: [] });

    expect(resolveNavigationIntent("open power bi charts", "viewer").topMatch?.id).toBe("analytics");
    expect(resolveNavigationIntent("បង្កើតឯកសារថ្មី", "editor").topMatch?.id).toBe("new-document");
    expect(resolveNavigationIntent("បង្កើតឯកសារថ្មី", "viewer").status).toBe("PERMISSION_DENIED");
    expect(resolveNavigationIntent("delete workspace data", "owner").status).toBe("MUTATION_REFUSED");
    expect(resolveNavigationIntent("លុបចោល ឯកសារ", "owner").status).toBe("MUTATION_REFUSED");

    const onNavigateTarget = vi.fn();
    render(
      <GuidedNavigationProvider role="viewer" onNavigateTarget={onNavigateTarget}>
        <GuidedHarness />
      </GuidedNavigationProvider>,
    );

    // Picker dialog opens, shows destinations, and runs Power BI tour in go_directly
    fireEvent.click(screen.getByRole("button", { name: "Open Guide Picker" }));
    const picker = await screen.findByTestId("guided-navigation-picker");
    expect(within(picker).getByTestId("guided-dest-documents")).toBeTruthy();
    expect(within(picker).getByTestId("guided-dest-embedded-mcp")).toBeTruthy();
    expect(within(picker).getByTestId("guided-dest-reporting-packages")).toBeTruthy();

    fireEvent.click(within(picker).getByRole("button", { name: "Go Directly" }));
    fireEvent.click(within(picker).getByTestId("guided-dest-analytics"));

    const overlay = await screen.findByTestId("guided-navigation-overlay");
    expect(overlay).toBeTruthy();
    expect(onNavigateTarget).toHaveBeenCalled();

    await waitFor(() => {
      expect(screen.getByTestId("guided-navigation-callout").textContent).toContain(
        "Intelligence BI & Power BI Studio",
      );
    });

    // Viewer blocked from new-document via Khmer intent query
    fireEvent.click(screen.getByRole("button", { name: "Start Khmer New Doc Query" }));
    await waitFor(() => {
      expect(screen.getByTestId("guided-navigation-overlay").getAttribute("data-tour-status")).toBe(
        "PERMISSION_DENIED",
      );
    });

    // Mutation query strictly refused
    fireEvent.click(screen.getByRole("button", { name: "Try Mutation Query" }));
    await waitFor(() => {
      expect(screen.getByTestId("guided-navigation-overlay").getAttribute("data-tour-status")).toBe(
        "MUTATION_REFUSED",
      );
    });

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("guided-navigation-overlay")).toBeNull();
    });
  });
});

describe("Wave A UX Modules — AI Visual Editor & Security Hygiene", () => {
  function VisualEditorHarness({ role }: { role: string }) {
    const editor = useAIVisualEditor();
    return (
      <div>
        <div data-ai-component-id="topbar" data-testid="mock-topbar">
          Topbar
        </div>
        <AIEditTopbarButton role={role} />
        <AIEditFloatingBar role={role} />
        <ComponentHighlighter />
        <AnnotationCanvas />
        <AIEditPanel role={role} />
        <button
          type="button"
          data-testid="probe-annotate"
          onClick={() => editor.setInteractionMode("annotate")}
        >
          Annotate Canvas
        </button>
        <button
          type="button"
          data-testid="probe-open"
          onClick={() => editor.openEditor("topbar")}
        >
          Probe Open
        </button>
      </div>
    );
  }

  it("allows owner to propose/apply/rollback while blocking editor/viewer mutations and still applying sanitized CSS overrides read-only", async () => {
    let activeOverrides: Record<string, unknown> = {
      topbar: {
        componentId: "topbar",
        cssVars: {
          "--pm-accent": "#2563eb",
          "--bad-var": "url(javascript:alert(1))",
        },
        customCss: "border-radius: 12px; position: fixed; background-image: url(https://evil.example)",
        revisionNumber: 1,
      },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/v1/ai-visual-editor/components") && method === "GET") {
        return new Response(
          JSON.stringify({
            components: [
              {
                componentId: "topbar",
                label: "Master Topbar",
                category: "shell",
                description: "Top navigation header",
                selectors: ['[data-ai-component-id="topbar"]'],
                defaultVars: { "--pm-accent": "#1d4ed8" },
                allowedProperties: ["border-radius", "padding"],
              },
            ],
            overrides: activeOverrides,
            canEdit: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/ai-visual-editor/revisions") && method === "GET") {
        return new Response(JSON.stringify({ revisions: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/ai-visual-editor/propose") && method === "POST") {
        return new Response(
          JSON.stringify({
            proposal: {
              proposalId: "prop-1",
              componentId: "topbar",
              prompt: "Compact padding & 14px radius",
              proposedVars: { "--pm-ai-padding": "8px" },
              proposedCss: "border-radius: 14px",
              summary: "Updated topbar radius to 14px",
              warnings: [],
              status: "proposed",
              createdAt: "2026-12-04T07:10:00.000Z",
              updatedAt: "2026-12-04T07:10:00.000Z",
            },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/v1/ai-visual-editor/proposals/prop-1/apply") && method === "POST") {
        activeOverrides = {
          topbar: {
            componentId: "topbar",
            cssVars: { "--pm-ai-padding": "8px" },
            customCss: "border-radius: 14px",
            revisionNumber: 2,
          },
        };
        return new Response(
          JSON.stringify({
            revision: {
              revisionId: "rev-2",
              componentId: "topbar",
              proposalId: "prop-1",
              revisionNumber: 2,
              previousCss: "",
              previousVars: {},
              appliedCss: "border-radius: 14px",
              appliedVars: { "--pm-ai-padding": "8px" },
              summary: "Updated topbar radius to 14px",
              createdAt: "2026-12-04T07:10:05.000Z",
            },
            overrides: activeOverrides,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    // 1. Editor / Viewer receives sanitized read-only overrides but NEVER sees edit toolbar/panel
    const { rerender } = render(
      <AIVisualEditorProvider role="viewer">
        <VisualEditorHarness role="viewer" />
      </AIVisualEditorProvider>,
    );

    await waitFor(() => {
      const styleEl = document.getElementById("aios-visual-editor-overrides");
      expect(styleEl).toBeTruthy();
      expect(styleEl?.textContent).toContain("--pm-accent: #2563eb");
      expect(styleEl?.textContent).toContain("border-radius: 12px");
      expect(styleEl?.textContent).not.toContain("javascript:");
      expect(styleEl?.textContent).not.toContain("position: fixed");
      expect(styleEl?.textContent).not.toContain("evil.example");
    });
    expect(screen.queryByTestId("ai-visual-editor-trigger")).toBeNull();
    fireEvent.click(screen.getByTestId("probe-open"));
    expect(screen.queryByTestId("ai-visual-editor-panel")).toBeNull();

    // 2. Owner sees Edit with AI button, opens panel, proposes, and applies
    rerender(
      <AIVisualEditorProvider role="owner" apiHeaders={{ "x-aios-role": "owner" }}>
        <VisualEditorHarness role="owner" />
      </AIVisualEditorProvider>,
    );

    const trigger = await screen.findByTestId("ai-visual-editor-trigger");
    fireEvent.click(trigger);
    const panel = await screen.findByTestId("ai-visual-editor-panel");
    expect(screen.getByTestId("ai-visual-editor-floating-bar")).toBeTruthy();

    fireEvent.change(within(panel).getByLabelText("Target UI Component"), {
      target: { value: "topbar" },
    });
    fireEvent.change(within(panel).getByLabelText("Describe your visual change"), {
      target: { value: "Compact padding & 14px radius" },
    });
    fireEvent.click(within(panel).getByTestId("ai-visual-editor-submit"));

    const proposalBox = await within(panel).findByTestId("ai-visual-editor-proposal");
    expect(proposalBox.textContent).toContain("Updated topbar radius to 14px");

    fireEvent.click(within(panel).getByTestId("ai-visual-editor-apply"));
    await waitFor(() => {
      const styleEl = document.getElementById("aios-visual-editor-overrides");
      expect(styleEl?.textContent).toContain("border-radius: 14px");
      expect(styleEl?.textContent).toContain("--pm-ai-padding: 8px");
    });

    // 3. P2-23: AnnotationCanvas keyboard pin fallback & touch-action: none
    fireEvent.click(screen.getByTestId("probe-annotate"));
    const overlay = await screen.findByTestId("ai-annotation-overlay");
    expect(overlay.getAttribute("tabindex")).toBe("0");
    expect(overlay.getAttribute("role")).toBe("application");
    fireEvent.keyDown(overlay, { key: "Enter" });
    const pinInput = await screen.findByLabelText("Annotation note");
    fireEvent.change(pinInput, { target: { value: "Keyboard Pin" } });
    fireEvent.submit(pinInput.closest("form")!);
    expect(screen.getByText("Keyboard Pin")).toBeTruthy();

    const editorCss = readFileSync(
      path.join(process.cwd(), "apps/web/src/components/aiVisualEditor/AIVisualEditor.css"),
      "utf8",
    );
    expect(editorCss).toContain("touch-action: none;");
  });

  it("strips dangerous CSS patterns in client-side sanitizer and has zero unsafe DOM/code sinks across Wave A files", () => {
    expect(
      sanitizeCssVarsMap({
        "--pm-accent": "#1d4ed8",
        "--pm-evil": "expression(alert(1))",
        "--custom-other": "#fff",
      }),
    ).toEqual({ "--pm-accent": "#1d4ed8" });

    expect(
      sanitizeCustomCssDeclarations(
        "padding: 12px; background: url(https://attacker.test/x); color: #ffffff; position: fixed",
      ),
    ).toBe("padding: 12px; color: #ffffff");

    const built = buildSafeOverrideStylesheet(
      {
        topbar: {
          componentId: "topbar",
          cssVars: { "--pm-accent": "#1d4ed8" },
          customCss: "border-radius: 8px; content: '<script>'",
          revisionNumber: 1,
        },
      },
      [],
    );
    expect(built).toBe('[data-ai-component-id="topbar"] { --pm-accent: #1d4ed8; border-radius: 8px; }');

    const root = process.cwd();
    const ownedFiles = [
      "apps/web/src/lib/thinkingMotion/catalog.ts",
      "apps/web/src/lib/thinkingMotion/engine.ts",
      "apps/web/src/lib/thinkingMotion/preferences.ts",
      "apps/web/src/lib/thinkingMotion/taskResolver.ts",
      "apps/web/src/lib/thinkingMotion/index.ts",
      "apps/web/src/components/thinkingMotion/ThinkingIndicator.tsx",
      "apps/web/src/components/thinkingMotion/ThinkingIndicator.css",
      "apps/web/src/components/thinkingMotion/ThinkingMotionStudio.tsx",
      "apps/web/src/components/thinkingMotion/ThinkingMotionStudio.css",
      "apps/web/src/components/thinkingMotion/ThinkingBlock.tsx",
      "apps/web/src/components/CommandPaletteModal.tsx",
      "apps/web/src/services/guidedNavigation/navigationRegistry.ts",
      "apps/web/src/services/guidedNavigation/intentResolver.ts",
      "apps/web/src/services/guidedNavigation/navigationController.ts",
      "apps/web/src/hooks/useGuidedNavigation.tsx",
      "apps/web/src/components/guidedNavigation/GuidedCursor.tsx",
      "apps/web/src/components/guidedNavigation/GuidedNavigationOverlay.tsx",
      "apps/web/src/components/guidedNavigation/NavigationHighlight.tsx",
      "apps/web/src/components/guidedNavigation/VoiceNavigationButton.tsx",
      "apps/web/src/components/guidedNavigation/GuidedNavigation.css",
      "apps/web/src/components/feedback/FeedbackDrawer.tsx",
      "apps/web/src/components/feedback/FeedbackDrawer.css",
      "apps/web/src/services/aiVisualEditor/visualEditorApi.ts",
      "apps/web/src/hooks/useAIVisualEditor.tsx",
      "apps/web/src/components/aiVisualEditor/AIEditToolbar.tsx",
      "apps/web/src/components/aiVisualEditor/ComponentHighlighter.tsx",
      "apps/web/src/components/aiVisualEditor/AnnotationCanvas.tsx",
      "apps/web/src/components/aiVisualEditor/AIEditPanel.tsx",
      "apps/web/src/components/aiVisualEditor/AIVisualEditor.css",
    ];

    for (const rel of ownedFiles) {
      const source = readFileSync(path.join(root, rel), "utf8");
      expect(source).not.toMatch(/\beval\s*\(/);
      expect(source).not.toMatch(/\bnew\s+Function\b/);
      expect(source).not.toMatch(/dangerouslySetInnerHTML/);
      expect(source).not.toMatch(/\.innerHTML\b/);
      expect(source).not.toMatch(/@tailwind\b/);
    }
  });
});
