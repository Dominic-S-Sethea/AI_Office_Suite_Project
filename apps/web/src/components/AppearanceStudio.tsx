import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import {
  FONT_PRESETS,
  THEME_DEFINITIONS,
  type FontScaleId,
  type GlassIntensityId,
  type MotionSpeedId,
  useTheme,
} from "../theme/ThemeProvider.tsx";
import { useOptionalUxTelemetry } from "../hooks/useUxTelemetry.tsx";
import { formatApiErrorMessage, safeReadJson } from "../lib/apiClient.ts";
import { TELEMETRY_OPT_OUT_STORAGE_KEY } from "../services/telemetry/uxTelemetryClient.ts";
import { ensureFontPresetLoaded } from "../styles/fonts.ts";
import { ThemeColorEditor } from "./theme/ThemeColorEditor.tsx";
import { DisplayResolutionSettings } from "./ui/DisplayResolutionSettings.tsx";
import { SoundSettingsPanel } from "./ui/SoundSettingsPanel.tsx";

export interface AppearanceStudioProps {
  thinkingMotionSlot?: ReactNode;
  onBackToWorkspace?: () => void;
  onOpenPreferences?: () => void;
  apiHeaders?: Record<string, string>;
  onUnauthorized?: () => void;
  className?: string;
}

const EMPTY_HEADERS: Record<string, string> = {};

function readInitialTelemetryOptOut(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(TELEMETRY_OPT_OUT_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function ChevronDownSvg({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function SparkleSvg({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z" />
    </svg>
  );
}

const GLASS_OPTIONS: Array<{ id: GlassIntensityId; label: string }> = [
  { id: "subtle", label: "Subtle" },
  { id: "liquid", label: "Liquid Glass" },
  { id: "ultra", label: "Ultra Depth" },
];

const SCALE_OPTIONS: Array<{ id: FontScaleId; label: string }> = [
  { id: "compact", label: "Compact" },
  { id: "comfortable", label: "Comfortable" },
  { id: "large", label: "Large" },
];

const MOTION_OPTIONS: Array<{ id: MotionSpeedId; label: string }> = [
  { id: "cinematic", label: "Cinematic" },
  { id: "balanced", label: "Balanced" },
  { id: "reduced", label: "Reduced" },
];

export function AppearanceStudio({
  thinkingMotionSlot,
  onBackToWorkspace,
  onOpenPreferences,
  apiHeaders = EMPTY_HEADERS,
  onUnauthorized,
  className = "",
}: AppearanceStudioProps) {
  const {
    theme,
    presetName,
    presetMeta,
    resolvedThemeMode,
    primaryColor,
    secondaryColor,
    themeColors,
    fontPreset,
    fontScale,
    glassIntensity,
    highContrast,
    ambientOrbs,
    motionSpeed,
    reducedMotion,
    setTheme,
    setThemeMode,
    setFontPreset,
    setFontScale,
    setGlassIntensity,
    setHighContrast,
    setAmbientOrbs,
    setMotionSpeed,
    setReducedMotion,
    resetAllPreferences,
  } = useTheme();

  const [themesOpen, setThemesOpen] = useState(true);
  const [colorsOpen, setColorsOpen] = useState(true);
  const [fontsOpen, setFontsOpen] = useState(true);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);

  const optionalTelemetry = useOptionalUxTelemetry();
  const [localOptOut, setLocalOptOut] = useState<boolean>(() => readInitialTelemetryOptOut());
  const telemetryOptedOut = optionalTelemetry ? optionalTelemetry.optedOut : localOptOut;
  const [deletingTelemetry, setDeletingTelemetry] = useState(false);
  const [confirmDeleteTelemetry, setConfirmDeleteTelemetry] = useState(false);
  const [telemetryStatus, setTelemetryStatus] = useState<string | null>(null);

  useEffect(() => {
    if (!confirmDeleteTelemetry) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setConfirmDeleteTelemetry(false);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [confirmDeleteTelemetry]);

  const handleToggleTelemetryOptOut = () => {
    const next = !telemetryOptedOut;
    if (optionalTelemetry) {
      optionalTelemetry.setOptedOut(next);
    } else {
      setLocalOptOut(next);
      if (typeof window !== "undefined") {
        try {
          if (next) {
            window.localStorage.setItem(TELEMETRY_OPT_OUT_STORAGE_KEY, "true");
          } else {
            window.localStorage.removeItem(TELEMETRY_OPT_OUT_STORAGE_KEY);
          }
        } catch {
          // ignore localStorage failure
        }
      }
    }
    setTelemetryStatus(
      next
        ? "UX behavior telemetry paused for this browser session."
        : "UX behavior telemetry enabled (structural interactions only).",
    );
  };

  const handleDeleteMyTelemetryData = async () => {
    if (deletingTelemetry) return;
    setDeletingTelemetry(true);
    setTelemetryStatus(null);
    try {
      const res = await fetch("/api/v1/telemetry/my-data", {
        method: "DELETE",
        credentials: "include",
        headers: apiHeaders,
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setTelemetryStatus(formatApiErrorMessage(res, data, "Failed to delete your telemetry data."));
        return;
      }
      const deletedCount = Number(data.deletedCount ?? 0);
      setTelemetryStatus(`Deleted ${deletedCount} of your recorded UX telemetry events.`);
    } catch {
      setTelemetryStatus("Network error while deleting your UX telemetry data.");
    } finally {
      setDeletingTelemetry(false);
      setConfirmDeleteTelemetry(false);
    }
  };

  const activeFontMeta =
    FONT_PRESETS.find((item) => item.id === fontPreset) ?? FONT_PRESETS[0]!;

  return (
    <section
      className={`pm-view ${className}`.trim()}
      aria-labelledby="appearance-studio-heading"
    >
      <header className="pm-view-heading">
        <div>
          <h1 id="appearance-studio-heading">Appearance &amp; Design Studio</h1>
          <p>
            Configure the 24 design presets, Dual-Color WCAG contrast engine, self-hosted
            Latin and Khmer typography, glass optics, resolution scaling, motion speed,
            and acoustic feedback.
          </p>
        </div>

        <div className="pm-heading-actions">
          <button
            type="button"
            className={`pm-secondary-button pm-button-small ${resolvedThemeMode === "dark" ? "is-selected" : ""}`}
            onClick={() => {
              setThemeMode("dark");
              setStatusFeedback("Dark glass polarity active.");
            }}
          >
            <SparkleSvg />
            Dark Glass
          </button>
          <button
            type="button"
            className={`pm-secondary-button pm-button-small ${resolvedThemeMode === "light" ? "is-selected" : ""}`}
            onClick={() => {
              setThemeMode("light");
              setStatusFeedback("Porcelain light polarity active.");
            }}
          >
            Light Mode
          </button>
          {onOpenPreferences && (
            <button
              type="button"
              className="pm-secondary-button pm-button-small"
              onClick={onOpenPreferences}
            >
              Workspace Preferences
            </button>
          )}
          {onBackToWorkspace && (
            <button
              type="button"
              className="pm-secondary-button pm-button-small"
              onClick={onBackToWorkspace}
            >
              Back to Workspace
            </button>
          )}
          <button
            type="button"
            className="pm-button pm-button-quiet pm-button-small"
            onClick={() => {
              resetAllPreferences();
              setStatusFeedback("Restored Generative Canvas dark glass and default studio settings.");
            }}
          >
            Reset to Defaults
          </button>
        </div>
      </header>

      {statusFeedback && (
        <p className="pm-inline-feedback" role="status" style={{ marginBottom: 14 }}>
          {statusFeedback}
        </p>
      )}

      <div className="pm-appearance-stack">
        {/* 1. 24-Theme Studio Grid */}
        <article className="pm-glass-panel">
          <button
            type="button"
            className="pm-collapsible-trigger"
            data-testid="appearance-theme-dropdown-trigger"
            aria-expanded={themesOpen}
            onClick={() => setThemesOpen((prev) => !prev)}
          >
            <div>
              <h2 style={{ margin: 0, fontSize: 16 }}>Design Themes (24 Presets)</h2>
              <p style={{ margin: "3px 0 0", fontSize: 12.5, color: "var(--pm-text-secondary)" }}>
                Active: <strong>{presetName}</strong> — {presetMeta.subtitle}
              </p>
            </div>
            <div className="pm-collapsible-trigger-meta">
              <span className="pm-theme-badge">
                {resolvedThemeMode === "light" ? "Light" : "Dark"}
              </span>
              <span className={`pm-collapsible-chevron ${themesOpen ? "is-open" : ""}`}>
                <ChevronDownSvg />
              </span>
            </div>
          </button>

          <div className={`pm-collapsible-body ${themesOpen ? "is-open" : ""}`}>
            <div className="pm-collapsible-body-inner">
              <div
                className="pm-theme-grid"
                data-tour-id="appearance-theme-grid"
                role="group"
                aria-label="Design theme presets"
              >
                {THEME_DEFINITIONS.map((def) => {
                  const selected = theme === def.id;
                  const customOverride = themeColors[def.id];
                  const hasCustom = Boolean(customOverride?.primary || customOverride?.secondary);
                  return (
                    <button
                      key={def.id}
                      type="button"
                      className={`pm-theme-card ${selected ? "is-selected" : ""}`}
                      aria-pressed={selected}
                      data-theme-preset={def.id}
                      onClick={() => {
                        setTheme(def.id);
                        setStatusFeedback(`${def.name} theme applied.`);
                      }}
                    >
                      <div className="pm-theme-card-head">
                        <span className="pm-theme-swatch">
                          <i style={{ backgroundColor: def.swatches[0] }} />
                          <b style={{ backgroundColor: def.swatches[1] }} />
                          <em style={{ backgroundColor: def.swatches[2] }} />
                        </span>
                        <div className="pm-color-picker-row">
                          {hasCustom && (
                            <span
                              className="pm-theme-custom-dot"
                              title="Custom primary or secondary override saved"
                            />
                          )}
                          {def.isDefaultDark && (
                            <span className="pm-theme-badge">Default Dark</span>
                          )}
                          {def.isDefaultLight && (
                            <span className="pm-theme-badge">Default Light</span>
                          )}
                          {!def.isDefaultDark && !def.isDefaultLight && (
                            <span className="pm-theme-badge">
                              {def.isLight ? "Light" : "Dark"}
                            </span>
                          )}
                        </div>
                      </div>
                      <strong>{def.name}</strong>
                      <small>{def.subtitle}</small>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </article>

        {/* 2. Dual-Color Theme Editor */}
        <article className="pm-glass-panel">
          <button
            type="button"
            className="pm-collapsible-trigger"
            data-testid="appearance-colors-dropdown-trigger"
            aria-expanded={colorsOpen}
            onClick={() => setColorsOpen((prev) => !prev)}
          >
            <div>
              <h2 style={{ margin: 0, fontSize: 16 }}>Dual-Color Palette Customizer</h2>
              <p style={{ margin: "3px 0 0", fontSize: 12.5, color: "var(--pm-text-secondary)" }}>
                Primary {primaryColor} · Secondary {secondaryColor}
              </p>
            </div>
            <div className="pm-collapsible-trigger-meta">
              <span className={`pm-collapsible-chevron ${colorsOpen ? "is-open" : ""}`}>
                <ChevronDownSvg />
              </span>
            </div>
          </button>

          <div className={`pm-collapsible-body ${colorsOpen ? "is-open" : ""}`}>
            <div className="pm-collapsible-body-inner" style={{ paddingTop: 14 }}>
              <ThemeColorEditor variant="full" />
            </div>
          </div>
        </article>

        {/* 3. Typography & Self-Hosted Khmer Fallback Stack */}
        <article className="pm-glass-panel">
          <button
            type="button"
            className="pm-collapsible-trigger"
            data-testid="appearance-font-dropdown-trigger"
            aria-expanded={fontsOpen}
            onClick={() => setFontsOpen((prev) => !prev)}
          >
            <div>
              <h2 style={{ margin: 0, fontSize: 16 }}>Self-Hosted Typography &amp; Khmer Clarity</h2>
              <p style={{ margin: "3px 0 0", fontSize: 12.5, color: "var(--pm-text-secondary)" }}>
                {activeFontMeta.name} · Every stack preserves Noto Sans Khmer &amp; Kantumruy Pro
                (1.8 prose / 1.65 heading line-height, 0 letter-spacing).
              </p>
            </div>
            <div className="pm-collapsible-trigger-meta">
              <span className="pm-theme-badge">{fontScale}</span>
              <span className={`pm-collapsible-chevron ${fontsOpen ? "is-open" : ""}`}>
                <ChevronDownSvg />
              </span>
            </div>
          </button>

          <div className={`pm-collapsible-body ${fontsOpen ? "is-open" : ""}`}>
            <div className="pm-collapsible-body-inner" style={{ paddingTop: 14 }}>
              <div style={{ marginBottom: 14 }}>
                <span className="pm-field-label">Interface Type Scale</span>
                <div className="pm-segment" role="group" aria-label="Font scale">
                  {SCALE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`pm-segment-item ${fontScale === opt.id ? "is-selected" : ""}`}
                      aria-pressed={fontScale === opt.id}
                      onClick={() => setFontScale(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pm-font-grid" role="group" aria-label="Font presets">
                {FONT_PRESETS.map((font) => {
                  const selected = fontPreset === font.id;
                  return (
                    <button
                      key={font.id}
                      type="button"
                      className={`pm-font-card ${selected ? "is-selected" : ""}`}
                      aria-pressed={selected}
                      style={{ fontFamily: font.fontStack } as CSSProperties}
                      onMouseEnter={() => {
                        void ensureFontPresetLoaded(font.id);
                      }}
                      onFocus={() => {
                        void ensureFontPresetLoaded(font.id);
                      }}
                      onClick={() => {
                        void ensureFontPresetLoaded(font.id);
                        setFontPreset(font.id);
                        setStatusFeedback(`Typography switched to ${font.name}.`);
                      }}
                    >
                      <span className="pm-theme-badge">{font.category}</span>
                      <strong>{font.name}</strong>
                      <span
                        className="pm-font-sample"
                        style={{ fontFamily: font.previewFont }}
                      >
                        {font.sample}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </article>

        {/* 4. Glass Optics, Accessibility Contrast & Motion Calibration */}
        <div className="pm-appearance-grid">
          <article className="pm-glass-panel">
            <div className="pm-panel-header">
              <div>
                <h2>Glass Optics &amp; Atmosphere</h2>
                <p>Tune backdrop depth, ambient orbs, and WCAG high contrast.</p>
              </div>
            </div>
            <div className="pm-panel-body">
              <div>
                <span className="pm-field-label">Glass Intensity Tier</span>
                <div className="pm-segment" role="group" aria-label="Glass intensity">
                  {GLASS_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`pm-segment-item ${glassIntensity === opt.id ? "is-selected" : ""}`}
                      aria-pressed={glassIntensity === opt.id}
                      onClick={() => setGlassIntensity(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pm-switch-row">
                <div>
                  <strong>High Contrast Mode</strong>
                  <small>Boosts borders and removes translucent blur for strict legibility</small>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={highContrast}
                  aria-label="Toggle high contrast mode"
                  className={`pm-switch ${highContrast ? "is-on" : ""}`}
                  onClick={() => setHighContrast(!highContrast)}
                >
                  <span />
                </button>
              </div>

              <div className="pm-switch-row">
                <div>
                  <strong>Ambient Background Orbs</strong>
                  <small>Subtle radial depth outside document, sheet, and BI precision surfaces</small>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={ambientOrbs}
                  aria-label="Toggle ambient background orbs"
                  className={`pm-switch ${ambientOrbs ? "is-on" : ""}`}
                  onClick={() => setAmbientOrbs(!ambientOrbs)}
                >
                  <span />
                </button>
              </div>
            </div>
          </article>

          <article className="pm-glass-panel">
            <div className="pm-panel-header">
              <div>
                <h2>Motion Speed &amp; Reduced Motion</h2>
                <p>Control cursor reactivity, panel springs, and reduced-motion safety.</p>
              </div>
            </div>
            <div className="pm-panel-body">
              <div>
                <span className="pm-field-label">Cursor &amp; UI Motion Cadence</span>
                <div className="pm-segment" role="group" aria-label="Motion speed">
                  {MOTION_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`pm-segment-item ${motionSpeed === opt.id ? "is-selected" : ""}`}
                      aria-pressed={motionSpeed === opt.id}
                      onClick={() => setMotionSpeed(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pm-switch-row">
                <div>
                  <strong>Reduce Non-Essential Motion</strong>
                  <small>Sets instant transitions and pauses cursor tilt / click ripples</small>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={reducedMotion}
                  aria-label="Toggle reduced motion"
                  className={`pm-switch ${reducedMotion ? "is-on" : ""}`}
                  onClick={() => setReducedMotion(!reducedMotion)}
                >
                  <span />
                </button>
              </div>
            </div>
          </article>
        </div>

        {/* 5. Optional AI Thinking Motion Slot (mounted by Wave B when enabled) */}
        {thinkingMotionSlot && (
          <article className="pm-glass-panel">
            <div className="pm-panel-header">
              <div>
                <h2>AI Thinking Motion Studio</h2>
                <p>Configure neural thinking indicators across chat and AI workspace panels.</p>
              </div>
            </div>
            <div className="pm-panel-body pm-motion-studio-slot">{thinkingMotionSlot}</div>
          </article>
        )}

        {/* 6. Display Resolution Scaling */}
        <article className="pm-glass-panel">
          <div className="pm-panel-header">
            <div>
              <h2>Display Resolution &amp; Workspace Density</h2>
              <p>Adapt shell width and viewport gutters across laptop, desktop, and 4K screens.</p>
            </div>
          </div>
          <div className="pm-panel-body">
            <DisplayResolutionSettings />
          </div>
        </article>

        {/* 7. Acoustic Feedback Engine */}
        <article className="pm-glass-panel">
          <div className="pm-panel-header">
            <div>
              <h2>Sound &amp; Acoustic Feedback</h2>
              <p>Zero-dependency Web Audio cues with quiet hours and per-event calibration.</p>
            </div>
          </div>
          <div className="pm-panel-body">
            <SoundSettingsPanel />
          </div>
        </article>

        {/* 8. Privacy & Product Usability Telemetry */}
        <article className="pm-glass-panel" data-testid="appearance-privacy-telemetry">
          <div className="pm-panel-header">
            <div>
              <h2>Privacy &amp; Product Usability Telemetry</h2>
              <p>
                First-party interaction diagnostics (rage clicks, dead clicks, quick bounces, and workflow
                completion) to help improve platform usability without collecting document content or PII.
              </p>
            </div>
          </div>
          <div className="pm-panel-body">
            <div className="pm-switch-row">
              <div>
                <strong>Opt Out of UX Behavior Telemetry</strong>
                <small>
                  Pauses automatic friction and feature-usage tracking on this device. Document content,
                  spreadsheet cells, AI prompts, and emails are never collected.
                </small>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={telemetryOptedOut}
                aria-label="Opt out of UX behavior telemetry"
                data-testid="telemetry-opt-out-switch"
                className={`pm-switch ${telemetryOptedOut ? "is-on" : ""}`}
                onClick={handleToggleTelemetryOptOut}
              >
                <span />
              </button>
            </div>

            <div className="pm-heading-actions">
              {!confirmDeleteTelemetry ? (
                <button
                  type="button"
                  className="pm-secondary-button pm-button-small"
                  data-testid="telemetry-delete-my-data"
                  disabled={deletingTelemetry}
                  onClick={() => {
                    setTelemetryStatus(null);
                    setConfirmDeleteTelemetry(true);
                  }}
                >
                  Delete My Telemetry Data
                </button>
              ) : (
                <div
                  className="pm-heading-actions"
                  role="group"
                  aria-label="Confirm deletion of your UX telemetry data"
                >
                  <button
                    type="button"
                    className="pm-primary-button pm-button-small"
                    data-testid="telemetry-confirm-delete-my-data"
                    disabled={deletingTelemetry}
                    onClick={() => void handleDeleteMyTelemetryData()}
                  >
                    {deletingTelemetry ? "Deleting..." : "Confirm Delete My Data"}
                  </button>
                  <button
                    type="button"
                    className="pm-secondary-button pm-button-small"
                    data-testid="telemetry-cancel-delete-my-data"
                    disabled={deletingTelemetry}
                    onClick={() => setConfirmDeleteTelemetry(false)}
                  >
                    Cancel
                  </button>
                </div>
              )}
              {telemetryStatus && (
                <span className="pm-field-hint" role="status" data-testid="telemetry-privacy-status">
                  {telemetryStatus}
                </span>
              )}
            </div>
          </div>
        </article>
      </div>
    </section>
  );
}
