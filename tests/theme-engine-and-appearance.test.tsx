// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppearanceStudio } from "../apps/web/src/components/AppearanceStudio.tsx";
import { ThemeColorEditor } from "../apps/web/src/components/theme/ThemeColorEditor.tsx";
import { CursorReactivityController } from "../apps/web/src/components/ui/CursorReactivityController.tsx";
import { DisplayResolutionSettings } from "../apps/web/src/components/ui/DisplayResolutionSettings.tsx";
import { ResolutionBanner } from "../apps/web/src/components/ui/ResolutionBanner.tsx";
import { SoundSettingsPanel } from "../apps/web/src/components/ui/SoundSettingsPanel.tsx";
import { UndoToastHUD } from "../apps/web/src/components/ui/UndoToastHUD.tsx";
import {
  CUSTOM_PRIMARY_CSS_VARS,
  CUSTOM_SECONDARY_CSS_VARS,
  FONT_PRESETS,
  PRIMARY_SWATCH_PRESETS,
  THEME_DEFINITIONS,
  THEME_PRESETS,
  ThemeProvider,
  contrastRatio,
  derivePrimaryTokens,
  deriveSecondaryTokens,
  isLightColor,
  useTheme,
  type ThemePreset,
} from "../apps/web/src/theme/ThemeProvider.tsx";

function clearThemeDomAndStorage(): void {
  window.localStorage.clear();
  const root = document.documentElement;
  root.classList.remove("dark");
  root.removeAttribute("data-theme");
  root.removeAttribute("lang");
  delete root.dataset.pmTheme;
  delete root.dataset.pmPolarity;
  delete root.dataset.pmCustomPrimary;
  delete root.dataset.pmCustomSecondary;
  delete root.dataset.pmFont;
  delete root.dataset.pmScale;
  delete root.dataset.pmGlass;
  delete root.dataset.pmContrast;
  delete root.dataset.highContrast;
  delete root.dataset.pmOrbs;
  delete root.dataset.pmMotion;
  delete root.dataset.reducedMotion;
  delete root.dataset.pmResolution;
  root.style.cssText = "";
  for (const name of [...CUSTOM_PRIMARY_CSS_VARS, ...CUSTOM_SECONDARY_CSS_VARS]) {
    root.style.removeProperty(name);
  }
}

function mockRect(
  el: HTMLElement,
  rect: { left: number; top: number; width: number; height: number },
): void {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      x: rect.left,
      y: rect.top,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      toJSON: () => ({}),
    }),
  });
}

function dispatchPointer(
  target: EventTarget,
  type: "pointermove" | "pointerdown",
  opts: { clientX?: number; clientY?: number; pointerType?: string; button?: number },
): void {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: opts.clientX ?? 0,
    clientY: opts.clientY ?? 0,
    button: opts.button ?? 0,
  });
  Object.defineProperty(ev, "pointerType", {
    configurable: true,
    value: opts.pointerType ?? "mouse",
  });
  target.dispatchEvent(ev);
}

function ThemeHarness() {
  const {
    theme,
    presetName,
    themeMode,
    resolvedThemeMode,
    glassIntensity,
    ambientOrbs,
    fontPreset,
    primaryColor,
    secondaryColor,
    hasCustomPrimary,
    hasCustomSecondary,
    effectiveIsLight,
    serverSynced,
    setTheme,
    setThemeMode,
    setFontPreset,
    setCustomPrimary,
    setCustomSecondary,
    resetPrimary,
    resetSecondary,
    resetThemeColors,
    resetAllPreferences,
  } = useTheme();

  return (
    <div>
      <span data-testid="theme">{theme}</span>
      <span data-testid="preset-name">{presetName}</span>
      <span data-testid="theme-mode">{themeMode}</span>
      <span data-testid="resolved-mode">{resolvedThemeMode}</span>
      <span data-testid="glass-intensity">{glassIntensity}</span>
      <span data-testid="ambient-orbs">{String(ambientOrbs)}</span>
      <span data-testid="font-preset">{fontPreset}</span>
      <span data-testid="primary">{primaryColor}</span>
      <span data-testid="secondary">{secondaryColor}</span>
      <span data-testid="custom-primary">{String(hasCustomPrimary)}</span>
      <span data-testid="custom-secondary">{String(hasCustomSecondary)}</span>
      <span data-testid="is-light">{String(effectiveIsLight)}</span>
      <span data-testid="server-synced">{String(serverSynced)}</span>

      <button type="button" onClick={() => setThemeMode("light")}>
        mode-light
      </button>
      <button type="button" onClick={() => setThemeMode("dark")}>
        mode-dark
      </button>
      <button type="button" onClick={() => setThemeMode("system")}>
        mode-system
      </button>
      <button type="button" onClick={() => setTheme("voice-gesture")}>
        theme-spatial
      </button>
      <button type="button" onClick={() => setTheme("generative-ui")}>
        theme-generative
      </button>
      <button type="button" onClick={() => setTheme("porcelain")}>
        theme-porcelain
      </button>
      <button type="button" onClick={() => setTheme("agentic-ux")}>
        theme-terminal
      </button>
      <button type="button" onClick={() => setCustomPrimary("#F1F5F9")}>
        primary-light
      </button>
      <button type="button" onClick={() => setCustomPrimary("#062019")}>
        primary-emerald
      </button>
      <button type="button" onClick={() => setCustomSecondary("#2563EB")}>
        secondary-royal
      </button>
      <button type="button" onClick={() => setCustomSecondary("#F59E0B")}>
        secondary-amber
      </button>
      <button type="button" onClick={() => setFontPreset("inter-mono")}>
        font-inter-mono
      </button>
      <button type="button" onClick={() => resetPrimary()}>
        reset-primary
      </button>
      <button type="button" onClick={() => resetSecondary()}>
        reset-secondary
      </button>
      <button type="button" onClick={() => resetThemeColors()}>
        reset-colors
      </button>
      <button type="button" onClick={() => resetAllPreferences()}>
        reset-all
      </button>
    </div>
  );
}

describe("Wave A — 24-Theme Engine, Pure CSS Design System & Appearance Studio", () => {
  beforeEach(() => {
    clearThemeDomAndStorage();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ layout: null }), { status: 200 })),
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearThemeDomAndStorage();
  });

  it("defaults to generative-ui dark glass (liquid + orbs on) and syncs Light/Dark/System modes onto data-theme + colorScheme", () => {
    let mediaDark = false;
    let mediaListener: ((ev: MediaQueryListEvent) => void) | null = null;
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-color-scheme: dark") ? mediaDark : false,
      media: query,
      onchange: null,
      addEventListener: (_event: string, cb: (ev: MediaQueryListEvent) => void) => {
        mediaListener = cb;
      },
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    render(
      <ThemeProvider disableServerSync>
        <ThemeHarness />
      </ThemeProvider>,
    );

    const root = document.documentElement;
    expect(screen.getByTestId("theme").textContent).toBe("generative-ui");
    expect(screen.getByTestId("glass-intensity").textContent).toBe("liquid");
    expect(screen.getByTestId("ambient-orbs").textContent).toBe("true");
    expect(screen.getByTestId("resolved-mode").textContent).toBe("dark");
    expect(root.getAttribute("data-theme")).toBe("dark");
    expect(root.style.colorScheme).toBe("dark");
    expect(root.dataset.pmTheme).toBe("generative-ui");
    expect(root.dataset.pmGlass).toBe("liquid");
    expect(root.dataset.pmOrbs).toBe("on");

    // Light mode selects Porcelain default light theme and updates DOM data-theme + colorScheme
    fireEvent.click(screen.getByText("mode-light"));
    expect(screen.getByTestId("theme").textContent).toBe("porcelain");
    expect(screen.getByTestId("resolved-mode").textContent).toBe("light");
    expect(root.getAttribute("data-theme")).toBe("light");
    expect(root.style.colorScheme).toBe("light");
    expect(root.dataset.pmPolarity).toBe("light");

    // Dark mode restores Generative Canvas dark glass
    fireEvent.click(screen.getByText("mode-dark"));
    expect(screen.getByTestId("theme").textContent).toBe("generative-ui");
    expect(root.getAttribute("data-theme")).toBe("dark");
    expect(root.style.colorScheme).toBe("dark");

    // System mode follows matchMedia changes live
    mediaDark = false;
    fireEvent.click(screen.getByText("mode-system"));
    expect(screen.getByTestId("theme").textContent).toBe("porcelain");
    expect(root.getAttribute("data-theme")).toBe("light");

    act(() => {
      mediaDark = true;
      mediaListener?.({ matches: true } as MediaQueryListEvent);
    });
    expect(screen.getByTestId("theme").textContent).toBe("generative-ui");
    expect(root.getAttribute("data-theme")).toBe("dark");
  });

  it("ships all 24 consistent presets, pure CSS without Tailwind/CDN URLs, and self-hosted fonts including Khmer scripts", () => {
    expect(THEME_DEFINITIONS).toHaveLength(24);
    expect(THEME_PRESETS).toHaveLength(24);
    expect(PRIMARY_SWATCH_PRESETS).toHaveLength(12);
    expect(FONT_PRESETS).toHaveLength(10);

    const ids = new Set(THEME_DEFINITIONS.map((d) => d.id));
    expect(ids.size).toBe(24);
    for (const preset of THEME_DEFINITIONS) {
      expect(preset.primaryColor).toMatch(/^#[0-9A-F]{6}$/);
      expect(isLightColor(preset.primaryColor)).toBe(preset.isLight);
    }

    const cssPath = path.resolve(process.cwd(), "apps/web/src/styles/pmDesignSystem.css");
    const css = readFileSync(cssPath, "utf8");
    expect(css).not.toMatch(/@tailwind/i);
    expect(css).not.toMatch(/tailwindcss/i);
    expect(css).not.toMatch(/fonts\.googleapis\.com/i);
    expect(css).toContain('[data-authoring-clarity="true"]');
    expect(css).toContain('[data-cursor-ignore="true"]');

    for (const preset of THEME_DEFINITIONS) {
      expect(css).toContain(`data-pm-theme="${preset.id}"`);
    }

    const fontsTsPath = path.resolve(process.cwd(), "apps/web/src/styles/fonts.ts");
    const fontsTs = readFileSync(fontsTsPath, "utf8");
    expect(fontsTs).not.toMatch(/fonts\.googleapis\.com/i);
    expect(fontsTs).toContain('@fontsource/kantumruy-pro/400.css');
    expect(fontsTs).toContain('@fontsource/noto-sans-khmer/400.css');
  });

  it("enforces WCAG AA >= 4.5:1 contrast across dual-color derivation & per-theme isolation", () => {
    const testPrimaries = ["#000000", "#1E1136", "#062019", "#FFFFFF", "#FACC15", "#E8D4B4"];
    const testSecondaries = ["#FFFFFF", "#000000", "#6366F1", "#2563EB", "#F59E0B"];
    const targetThemes: ThemePreset[] = [
      "generative-ui",
      "voice-gesture",
      "liquid-glass",
      "agentic-ux",
      "porcelain",
      "brutalism",
      "neumorphism",
    ];

    for (const pHex of testPrimaries) {
      for (const themeId of targetThemes) {
        const primaryDerived = derivePrimaryTokens(pHex, themeId, "ultra", false);
        for (const surface of [
          primaryDerived.effectiveSurfaceHex,
          primaryDerived.cssVars["--pm-canvas"]!,
        ]) {
          expect(contrastRatio(primaryDerived.cssVars["--pm-text"]!, surface)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(primaryDerived.cssVars["--pm-text-secondary"]!, surface)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(primaryDerived.cssVars["--pm-text-muted"]!, surface)).toBeGreaterThanOrEqual(4.5);
        }

        const bgStr = primaryDerived.cssVars["--pm-surface-bg"]!;
        if (bgStr.startsWith("rgba(")) {
          const alphaMatch = bgStr.match(/,\s*([\d.]+)\)$/);
          expect(Number(alphaMatch![1])).toBeGreaterThanOrEqual(0.74);
        }

        for (const sHex of testSecondaries) {
          const secDerived = deriveSecondaryTokens(
            sHex,
            primaryDerived.effectiveSurfaceHex,
            primaryDerived.isLight,
            themeId,
          );
          expect(contrastRatio(secDerived["--pm-btn-primary-color"]!, sHex)).toBeGreaterThanOrEqual(4.5);
          expect(
            contrastRatio(secDerived["--pm-focus-color"]!, primaryDerived.effectiveSurfaceHex),
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // Per-theme override isolation in ThemeProvider
    render(
      <ThemeProvider disableServerSync>
        <ThemeHarness />
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByText("theme-spatial"));
    fireEvent.click(screen.getByText("primary-light"));
    fireEvent.click(screen.getByText("secondary-royal"));
    expect(screen.getByTestId("primary").textContent).toBe("#F1F5F9");
    expect(screen.getByTestId("secondary").textContent).toBe("#2563EB");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");

    fireEvent.click(screen.getByText("theme-generative"));
    expect(screen.getByTestId("primary").textContent).toBe("#1E1136");
    expect(screen.getByTestId("secondary").textContent).toBe("#6366F1");
    expect(screen.getByTestId("custom-primary").textContent).toBe("false");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    fireEvent.click(screen.getByText("theme-spatial"));
    expect(screen.getByTestId("primary").textContent).toBe("#F1F5F9");
    expect(screen.getByTestId("secondary").textContent).toBe("#2563EB");

    fireEvent.click(screen.getByText("reset-colors"));
    expect(screen.getByTestId("primary").textContent).toBe("#000000");
    expect(screen.getByTestId("secondary").textContent).toBe("#FFFFFF");
    expect(screen.getByTestId("custom-primary").textContent).toBe("false");
  });

  it("preserves Noto Sans Khmer + Kantumruy Pro and Khmer line-height/tracking metrics on every FontPresetId", () => {
    for (const preset of FONT_PRESETS) {
      expect(preset.fontStack).toContain("Noto Sans Khmer");
      expect(preset.fontStack).toContain("Kantumruy Pro");
      expect(preset.headingStack).toContain("Noto Sans Khmer");
      expect(preset.headingStack).toContain("Kantumruy Pro");
      expect(preset.previewFont).toContain("Noto Sans Khmer");
      expect(preset.previewFont).toContain("Kantumruy Pro");
    }

    function FontCycleHarness() {
      const { setFontPreset, fontPreset } = useTheme();
      return (
        <div>
          <span data-testid="active-font">{fontPreset}</span>
          {FONT_PRESETS.map((f) => (
            <button key={f.id} type="button" onClick={() => setFontPreset(f.id)}>
              use-{f.id}
            </button>
          ))}
        </div>
      );
    }

    render(
      <ThemeProvider disableServerSync>
        <FontCycleHarness />
      </ThemeProvider>,
    );

    const root = document.documentElement;
    for (const f of FONT_PRESETS) {
      fireEvent.click(screen.getByText(`use-${f.id}`));
      expect(root.dataset.pmFont).toBe(f.id);
      expect(root.style.getPropertyValue("--pm-font-body")).toContain("Noto Sans Khmer");
      expect(root.style.getPropertyValue("--pm-font-body")).toContain("Kantumruy Pro");
      expect(root.style.getPropertyValue("--pm-font-heading")).toContain("Noto Sans Khmer");
      expect(root.style.getPropertyValue("--pm-khmer-line-height")).toBe("1.8");
      expect(root.style.getPropertyValue("--pm-khmer-heading-line-height")).toBe("1.65");
      expect(root.style.getPropertyValue("--pm-khmer-letter-spacing")).toBe("0");
    }
  });

  it("CursorReactivityController activates studio cards while skipping [data-authoring-clarity='true'] and [data-cursor-ignore='true']", () => {
    vi.useFakeTimers();
    const { container } = render(
      <>
        <CursorReactivityController motionSpeed="cinematic" />
        <section className="pm-glass-panel" data-testid="panel">
          <button type="button" className="pm-theme-card" data-testid="reactive-card">
            Reactive Card
          </button>
        </section>
        <div data-authoring-clarity="true" data-testid="clarity-zone">
          <div className="page-sheet">
            <button type="button" className="btn" data-testid="clarity-btn">
              Document Action
            </button>
          </div>
        </div>
        <div data-cursor-ignore="true" data-testid="ignored-zone">
          <button type="button" className="bi-chart-card studio-workspace-card" data-testid="ignored-card">
            BI Precision Canvas
          </button>
        </div>
      </>,
    );

    const reactiveCard = container.querySelector('[data-testid="reactive-card"]') as HTMLElement;
    const clarityBtn = container.querySelector('[data-testid="clarity-btn"]') as HTMLElement;
    const ignoredCard = container.querySelector('[data-testid="ignored-card"]') as HTMLElement;

    mockRect(reactiveCard, { left: 100, top: 100, width: 200, height: 100 });
    mockRect(clarityBtn, { left: 400, top: 100, width: 160, height: 40 });
    mockRect(ignoredCard, { left: 400, top: 200, width: 200, height: 120 });

    act(() => {
      dispatchPointer(reactiveCard, "pointermove", { clientX: 250, clientY: 120 });
      vi.advanceTimersByTime(32);
    });

    expect(reactiveCard.dataset.pmCursor).toBe("active");
    expect(reactiveCard.style.getPropertyValue("--pm-tilt-x")).not.toBe("");
    expect(reactiveCard.style.getPropertyValue("--pm-tilt-y")).not.toBe("");

    // Clicking reactive card creates ripple; clicking ignored/clarity zone does NOT
    act(() => {
      dispatchPointer(reactiveCard, "pointerdown", { clientX: 200, clientY: 150, button: 0 });
    });
    expect(container.querySelectorAll(".pm-click-ripple")).toHaveLength(1);

    act(() => {
      dispatchPointer(clarityBtn, "pointermove", { clientX: 460, clientY: 120 });
      dispatchPointer(clarityBtn, "pointerdown", { clientX: 460, clientY: 120, button: 0 });
      vi.advanceTimersByTime(32);
    });
    expect(clarityBtn.dataset.pmCursor).toBeUndefined();
    expect(clarityBtn.style.getPropertyValue("--pm-tilt-x")).toBe("");

    act(() => {
      dispatchPointer(ignoredCard, "pointermove", { clientX: 460, clientY: 240 });
      dispatchPointer(ignoredCard, "pointerdown", { clientX: 460, clientY: 240, button: 0 });
      vi.advanceTimersByTime(32);
    });
    expect(ignoredCard.dataset.pmCursor).toBeUndefined();
    expect(ignoredCard.style.getPropertyValue("--pm-tilt-y")).toBe("");
    expect(container.querySelectorAll(".pm-click-ripple")).toHaveLength(1);

    vi.useRealTimers();
  });

  it("renders AppearanceStudio, ThemeColorEditor, Resolution, Sound, and UndoToastHUD cleanly", () => {
    const { container } = render(
      <ThemeProvider disableServerSync>
        <ResolutionBanner onOpenAppearance={() => {}} />
        <AppearanceStudio
          thinkingMotionSlot={<div data-testid="custom-thinking-slot">Neural Flow Active</div>}
          onBackToWorkspace={() => {}}
        />
        <UndoToastHUD />
      </ThemeProvider>,
    );

    expect(screen.getByTestId("custom-thinking-slot").textContent).toBe("Neural Flow Active");
    const themeCards = container.querySelectorAll('[data-tour-id="appearance-theme-grid"] button.pm-theme-card');
    expect(themeCards).toHaveLength(24);

    // Click porcelain card
    const porcelainCard = container.querySelector('[data-theme-preset="porcelain"]') as HTMLElement;
    fireEvent.click(porcelainCard);
    expect(document.documentElement.dataset.pmTheme).toBe("porcelain");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");

    // Toggle High Contrast & Ambient Orbs switches
    const highContrastSwitch = screen.getByRole("switch", { name: "Toggle high contrast mode" });
    fireEvent.click(highContrastSwitch);
    expect(document.documentElement.dataset.highContrast).toBe("true");
    expect(document.documentElement.dataset.pmContrast).toBe("high");

    // Trigger Sound mute & Resolution preset cleanly inside AppearanceStudio without throwing in happy-dom
    fireEvent.click(screen.getByRole("button", { name: "Quick Mute" }));
    expect(screen.getByRole("button", { name: "Unmute Audio" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /2560 × 1440/i }));
    expect(document.documentElement.dataset.pmResolution).toBe("2560x1440");

    // Validation alert on invalid hex in full ThemeColorEditor
    const hexInput = screen.getByLabelText("Primary color hex code");
    fireEvent.change(hexInput, { target: { value: "not-a-color" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply primary" }));
    expect(screen.getByRole("alert").textContent).toContain("valid 6-digit hexadecimal");

    // UndoToastHUD CustomEvent listener
    act(() => {
      window.dispatchEvent(
        new CustomEvent("aios:undo-feedback", {
          detail: { type: "undo", message: "Restored document heading" },
        }),
      );
    });
    const toast = container.querySelector(".pm-undo-toast") as HTMLElement;
    expect(toast).toBeTruthy();
    expect(toast.getAttribute("role")).toBe("status");
    expect(toast.getAttribute("aria-live")).toBe("polite");
    expect(toast.textContent).toContain("Restored document heading");

    // Reset to Defaults restores generative-ui dark glass
    fireEvent.click(within(container).getByRole("button", { name: "Reset to Defaults" }));
    expect(document.documentElement.dataset.pmTheme).toBe("generative-ui");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    // Standalone compact ThemeColorEditor & DisplayResolutionSettings / SoundSettingsPanel smoke test
    cleanup();
    render(
      <ThemeProvider disableServerSync>
        <ThemeColorEditor variant="compact" />
        <DisplayResolutionSettings />
        <SoundSettingsPanel />
      </ThemeProvider>,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Secondary" }));
    expect(screen.getByRole("button", { name: "Apply secondary color" })).toBeTruthy();
  });

  it("persists workspace appearance settings to /api/ui-layout/__user_settings__ (GET, PUT, DELETE) with apiHeaders", async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const rawHeaders = init?.headers as Record<string, string> | undefined;
        const headers: Record<string, string> = {};
        if (rawHeaders) {
          for (const [k, v] of Object.entries(rawHeaders)) {
            headers[k.toLowerCase()] = v;
          }
        }
        calls.push({
          url,
          method,
          headers,
          body: typeof init?.body === "string" ? init.body : undefined,
        });

        if (method === "GET") {
          return new Response(
            JSON.stringify({
              layout: {
                elements: [
                  {
                    id: "workspace-preferences-v1",
                    type: "settings",
                    style: {
                      themeState: {
                        theme: "aurora",
                        accent: "#22D3EE",
                        hasCustomAccent: false,
                      },
                      preferences: {
                        fontPreset: "poppins",
                        glassIntensity: "liquid",
                      },
                    },
                  },
                ],
              },
            }),
            { status: 200 },
          );
        }

        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    render(
      <ThemeProvider
        isAuthenticated
        apiHeaders={{
          Authorization: "Bearer wave-a-token",
          "x-tenant-id": "tenant-khmer-1",
        }}
      >
        <ThemeHarness />
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("server-synced").textContent).toBe("true");
      expect(screen.getByTestId("theme").textContent).toBe("aurora");
      expect(screen.getByTestId("font-preset").textContent).toBe("poppins");
    });

    // Hydration must NOT emit spurious PUT requests
    await act(async () => {
      await new Promise((r) => setTimeout(r, 450));
    });
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(1);
    expect(calls[0]?.headers.authorization).toBe("Bearer wave-a-token");
    expect(calls[0]?.headers["x-tenant-id"]).toBe("tenant-khmer-1");
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);

    // Explicit user mutation triggers debounced PUT with apiHeaders
    fireEvent.click(screen.getByText("font-inter-mono"));
    await waitFor(
      () => {
        expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
      },
      { timeout: 1500 },
    );

    const putCall = calls.find((c) => c.method === "PUT")!;
    expect(putCall.url).toBe("/api/ui-layout/__user_settings__");
    expect(putCall.headers.authorization).toBe("Bearer wave-a-token");
    expect(putCall.headers["x-tenant-id"]).toBe("tenant-khmer-1");
    expect(JSON.parse(putCall.body!).elements[0].style.preferences.fontPreset).toBe("inter-mono");

    // Reset triggers DELETE with apiHeaders
    fireEvent.click(screen.getByText("reset-all"));
    await waitFor(() => {
      expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
    });
    const delCall = calls.find((c) => c.method === "DELETE")!;
    expect(delCall.headers.authorization).toBe("Bearer wave-a-token");
    expect(screen.getByTestId("theme").textContent).toBe("generative-ui");
  });

  it("provides light/dark --pm-glass & --pm-danger tokens, 44px mobile rules, and avoids 0.01ms motion kills", () => {
    const lightDerived = derivePrimaryTokens("#FFFFFF", "porcelain", "liquid", false);
    expect(lightDerived.cssVars["--pm-glass"]).toBeTruthy();
    expect(lightDerived.cssVars["--pm-glass-strong"]).toBeTruthy();
    expect(lightDerived.cssVars["--pm-danger"]).toBe("#b91c1c");

    const darkDerived = derivePrimaryTokens("#1E1136", "generative-ui", "liquid", false);
    expect(darkDerived.cssVars["--pm-glass"]).toBeTruthy();
    expect(darkDerived.cssVars["--pm-danger"]).toBe("#ef4444");

    const pmCss = readFileSync(
      path.resolve(process.cwd(), "apps/web/src/styles/pmDesignSystem.css"),
      "utf8",
    );
    expect(pmCss).toContain("--pm-glass: rgba(255, 255, 255, 0.92);");
    expect(pmCss).toContain("min-height: 44px;");
    expect(pmCss).toContain(".pm-button-small");
    expect(pmCss).not.toContain("0.01ms !important");
  });
});
