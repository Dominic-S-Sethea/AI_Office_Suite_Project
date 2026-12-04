import { useEffect, useMemo, useState } from "react";
import { handleTabListKeyDown } from "../../lib/tabListKeyboard.ts";
import {
  COLOR_SWATCH_PRESETS,
  PRIMARY_SWATCH_PRESETS,
  contrastRatio,
  derivePrimaryTokens,
  deriveSecondaryTokens,
  normalizeHexColor,
  useTheme,
} from "../../theme/ThemeProvider.tsx";

export interface ThemeColorEditorProps {
  variant?: "full" | "settings" | "compact";
  className?: string;
}

function CheckSvg({ size = 14 }: { size?: number }) {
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
      <path d="M20 6L9 17l-5-5" />
    </svg>
  );
}

function RotateResetSvg({ size = 14 }: { size?: number }) {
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
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  );
}

export function ThemeColorEditor({
  variant = "full",
  className = "",
}: ThemeColorEditorProps) {
  const {
    theme,
    presetName,
    presetMeta,
    primaryColor,
    secondaryColor,
    hasCustomPrimary,
    hasCustomSecondary,
    glassIntensity,
    highContrast,
    setCustomPrimary,
    setCustomSecondary,
    resetPrimary,
    resetSecondary,
    resetThemeColors,
  } = useTheme();

  const [primaryInput, setPrimaryInput] = useState(primaryColor);
  const [secondaryInput, setSecondaryInput] = useState(secondaryColor);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"primary" | "secondary">("primary");

  useEffect(() => {
    setPrimaryInput(primaryColor);
  }, [primaryColor]);

  useEffect(() => {
    setSecondaryInput(secondaryColor);
  }, [secondaryColor]);

  const previewContrast = useMemo(() => {
    const pTokens = derivePrimaryTokens(
      primaryColor,
      theme,
      glassIntensity,
      highContrast,
    );
    const sTokens = deriveSecondaryTokens(
      secondaryColor,
      pTokens.effectiveSurfaceHex,
      pTokens.isLight,
      theme,
      presetMeta.secondaryAccent,
    );
    const textRatio = contrastRatio(
      pTokens.cssVars["--pm-text"] ?? "#FFFFFF",
      pTokens.effectiveSurfaceHex,
    );
    const buttonRatio = contrastRatio(
      sTokens["--pm-btn-primary-color"] ?? "#FFFFFF",
      secondaryColor,
    );
    return {
      textRatio: Number(textRatio.toFixed(1)),
      buttonRatio: Number(buttonRatio.toFixed(1)),
      effectiveSurfaceHex: pTokens.effectiveSurfaceHex,
      effectiveTextHex: pTokens.cssVars["--pm-text"] ?? "#FFFFFF",
      effectiveBtnTextHex: sTokens["--pm-btn-primary-color"] ?? "#FFFFFF",
      isLight: pTokens.isLight,
    };
  }, [glassIntensity, highContrast, presetMeta.secondaryAccent, primaryColor, secondaryColor, theme]);

  const applyPrimaryHex = (candidate: string) => {
    const norm = normalizeHexColor(candidate);
    if (!norm) {
      setErrorMsg("Enter a valid 6-digit hexadecimal color for Primary (for example #1E1136).");
      return;
    }
    setErrorMsg(null);
    setCustomPrimary(norm);
    setPrimaryInput(norm);
    setStatusMsg(`Primary surface set to ${norm}.`);
  };

  const applySecondaryHex = (candidate: string) => {
    const norm = normalizeHexColor(candidate);
    if (!norm) {
      setErrorMsg("Enter a valid 6-digit hexadecimal color for Secondary (for example #6366F1).");
      return;
    }
    setErrorMsg(null);
    setCustomSecondary(norm);
    setSecondaryInput(norm);
    setStatusMsg(`Secondary accent set to ${norm}.`);
  };

  if (variant === "compact") {
    return (
      <div className={`pm-color-editor is-compact ${className}`.trim()}>
        <div
          className="pm-color-tabs"
          role="tablist"
          aria-label="Color role selector"
          onKeyDown={(e) => handleTabListKeyDown(e, ["primary", "secondary"] as const, activeTab, setActiveTab)}
        >
          <button
            type="button"
            role="tab"
            tabIndex={activeTab === "primary" ? 0 : -1}
            className={`pm-color-tab ${activeTab === "primary" ? "is-active" : ""}`}
            aria-selected={activeTab === "primary"}
            onClick={() => setActiveTab("primary")}
          >
            Primary
          </button>
          <button
            type="button"
            role="tab"
            tabIndex={activeTab === "secondary" ? 0 : -1}
            className={`pm-color-tab ${activeTab === "secondary" ? "is-active" : ""}`}
            aria-selected={activeTab === "secondary"}
            onClick={() => setActiveTab("secondary")}
          >
            Secondary
          </button>
        </div>

        {activeTab === "primary" ? (
          <div className="pm-color-role-card">
            <div className="pm-color-picker-row">
              <label className="pm-color-input" aria-label="Pick primary color">
                <input
                  type="color"
                  aria-label="Pick primary color"
                  value={normalizeHexColor(primaryInput) ?? primaryColor}
                  onChange={(e) => applyPrimaryHex(e.target.value)}
                />
              </label>
              <input
                type="text"
                aria-label="Primary color hex code"
                className="pm-hex-input"
                value={primaryInput}
                onChange={(e) => setPrimaryInput(e.target.value)}
                spellCheck={false}
              />
              <button
                type="button"
                className="pm-secondary-button pm-button-small"
                onClick={() => applyPrimaryHex(primaryInput)}
              >
                Apply primary color
              </button>
            </div>
            <div
              className="pm-popover-color-grid"
              role="group"
              aria-label="Primary color presets"
            >
              {PRIMARY_SWATCH_PRESETS.map((swatch) => {
                const selected = primaryColor === swatch.hex;
                return (
                  <button
                    key={swatch.id}
                    type="button"
                    className={`pm-popover-color-chip ${selected ? "is-selected" : ""}`}
                    aria-pressed={selected}
                    onClick={() => applyPrimaryHex(swatch.hex)}
                  >
                    <span
                      className="pm-color-swatch-chip"
                      style={{ backgroundColor: swatch.hex }}
                    />
                    <span>{swatch.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="pm-color-role-card">
            <div className="pm-color-picker-row">
              <label className="pm-color-input" aria-label="Pick secondary accent color">
                <input
                  type="color"
                  aria-label="Pick secondary accent color"
                  value={normalizeHexColor(secondaryInput) ?? secondaryColor}
                  onChange={(e) => applySecondaryHex(e.target.value)}
                />
              </label>
              <input
                type="text"
                aria-label="Secondary color hex code"
                className="pm-hex-input"
                value={secondaryInput}
                onChange={(e) => setSecondaryInput(e.target.value)}
                spellCheck={false}
              />
              <button
                type="button"
                className="pm-secondary-button pm-button-small"
                onClick={() => applySecondaryHex(secondaryInput)}
              >
                Apply secondary color
              </button>
            </div>
            <div
              className="pm-popover-color-grid"
              role="group"
              aria-label="Secondary accent presets"
            >
              {COLOR_SWATCH_PRESETS.map((swatch) => {
                const selected = secondaryColor === swatch.accent;
                return (
                  <button
                    key={swatch.id}
                    type="button"
                    className={`pm-popover-color-chip ${selected ? "is-selected" : ""}`}
                    aria-pressed={selected}
                    onClick={() => applySecondaryHex(swatch.accent)}
                  >
                    <span
                      className="pm-color-swatch-chip"
                      style={{ backgroundColor: swatch.accent }}
                    />
                    <span>{swatch.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="pm-color-picker-row">
          <button
            type="button"
            className="pm-button pm-button-quiet pm-button-small"
            onClick={() => {
              setErrorMsg(null);
              resetThemeColors();
              setStatusMsg(`Restored default palette for ${presetName}.`);
            }}
          >
            <RotateResetSvg size={13} />
            Reset Theme Colors
          </button>
        </div>

        {errorMsg && (
          <p className="pm-inline-error" role="alert">
            {errorMsg}
          </p>
        )}
        {statusMsg && !errorMsg && (
          <p className="pm-inline-feedback" role="status">
            {statusMsg}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className={`pm-color-editor ${className}`.trim()}>
      <div className="pm-panel-heading" style={{ padding: 0, borderBottom: 0 }}>
        <div>
          <h2>Glass &amp; Theme Colors</h2>
          <p>
            Customize Primary Canvas/Surface and Secondary Brand/Highlight colors independently
            per preset with automatic WCAG 2.2 AA ink calibration.
          </p>
        </div>
        <span className="pm-color-status-pill" data-testid="theme-color-status-pill">
          {presetName} · Primary {primaryColor} · Secondary {secondaryColor}
        </span>
      </div>

      <div className="pm-color-role-grid">
        {/* Primary Surface Role */}
        <div className="pm-color-role-card">
          <div className="pm-color-role-head">
            <div>
              <h3>Primary Canvas &amp; Surface</h3>
              <small>
                Default {presetMeta.primaryColor} · {previewContrast.isLight ? "Light polarity" : "Dark polarity"}
              </small>
            </div>
            <button
              type="button"
              className="pm-button pm-button-quiet pm-button-small"
              aria-label="Reset primary color"
              disabled={!hasCustomPrimary}
              onClick={() => {
                setErrorMsg(null);
                resetPrimary();
                setStatusMsg(`Reset Primary to ${presetMeta.primaryColor}.`);
              }}
            >
              Reset primary
            </button>
          </div>

          <div className="pm-color-picker-row">
            <label className="pm-color-input" aria-label="Pick primary color container">
              <input
                type="color"
                aria-label="Pick primary color"
                value={normalizeHexColor(primaryInput) ?? primaryColor}
                onChange={(e) => applyPrimaryHex(e.target.value)}
              />
            </label>
            <input
              type="text"
              aria-label="Primary color hex code"
              className="pm-hex-input"
              value={primaryInput}
              onChange={(e) => setPrimaryInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") applyPrimaryHex(primaryInput);
              }}
              placeholder="#1E1136"
              spellCheck={false}
            />
            <button
              type="button"
              className="pm-secondary-button pm-button-small"
              onClick={() => applyPrimaryHex(primaryInput)}
            >
              Apply primary
            </button>
          </div>

          <div
            className="pm-color-swatch-grid"
            role="group"
            aria-label="Primary color presets"
          >
            {PRIMARY_SWATCH_PRESETS.map((swatch) => {
              const selected = primaryColor === swatch.hex;
              return (
                <button
                  key={swatch.id}
                  type="button"
                  className={`pm-color-swatch-card ${selected ? "is-selected" : ""}`}
                  aria-pressed={selected}
                  onClick={() => applyPrimaryHex(swatch.hex)}
                >
                  <span
                    className="pm-color-swatch-chip"
                    style={{ backgroundColor: swatch.hex }}
                  />
                  <span className="pm-color-swatch-meta">
                    <strong>{swatch.name}</strong>
                    <small>{swatch.hex}</small>
                  </span>
                  {selected && <CheckSvg size={14} />}
                </button>
              );
            })}
          </div>
        </div>

        {/* Secondary Accent Role */}
        <div className="pm-color-role-card">
          <div className="pm-color-role-head">
            <div>
              <h3>Secondary Accent &amp; Controls</h3>
              <small>Default {presetMeta.accent} · Interactive controls &amp; focus rings</small>
            </div>
            <button
              type="button"
              className="pm-button pm-button-quiet pm-button-small"
              aria-label="Reset secondary color"
              disabled={!hasCustomSecondary}
              onClick={() => {
                setErrorMsg(null);
                resetSecondary();
                setStatusMsg(`Reset Secondary to ${presetMeta.accent}.`);
              }}
            >
              Reset secondary
            </button>
          </div>

          <div className="pm-color-picker-row">
            <label className="pm-color-input" aria-label="Pick secondary color container">
              <input
                type="color"
                aria-label="Pick secondary accent color"
                value={normalizeHexColor(secondaryInput) ?? secondaryColor}
                onChange={(e) => applySecondaryHex(e.target.value)}
              />
            </label>
            <input
              type="text"
              aria-label="Secondary color hex code"
              className="pm-hex-input"
              value={secondaryInput}
              onChange={(e) => setSecondaryInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") applySecondaryHex(secondaryInput);
              }}
              placeholder="#6366F1"
              spellCheck={false}
            />
            <button
              type="button"
              className="pm-secondary-button pm-button-small"
              onClick={() => applySecondaryHex(secondaryInput)}
            >
              Apply secondary
            </button>
          </div>

          <div
            className="pm-color-swatch-grid"
            role="group"
            aria-label="Secondary accent presets"
          >
            {COLOR_SWATCH_PRESETS.map((swatch) => {
              const selected = secondaryColor === swatch.accent;
              return (
                <button
                  key={swatch.id}
                  type="button"
                  className={`pm-color-swatch-card ${selected ? "is-selected" : ""}`}
                  aria-pressed={selected}
                  onClick={() => applySecondaryHex(swatch.accent)}
                >
                  <span
                    className="pm-color-swatch-chip"
                    style={{
                      background: `linear-gradient(135deg, ${swatch.accent}, ${swatch.secondaryAccent})`,
                    }}
                  />
                  <span className="pm-color-swatch-meta">
                    <strong>{swatch.name}</strong>
                    <small>{swatch.accent}</small>
                  </span>
                  {selected && <CheckSvg size={14} />}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Live WCAG Contrast Readout & Full Reset */}
      <div
        className="pm-color-preview-strip"
        style={{
          backgroundColor: previewContrast.effectiveSurfaceHex,
          color: previewContrast.effectiveTextHex,
        }}
      >
        <div className="pm-color-picker-row">
          <span
            className="pm-tabular"
            style={{ fontSize: 12, fontWeight: 700, color: previewContrast.effectiveTextHex }}
          >
            Surface Contrast {previewContrast.textRatio}:1 · CTA Contrast {previewContrast.buttonRatio}:1 (WCAG AA)
          </span>
          <span
            style={{
              padding: "3px 9px",
              borderRadius: 999,
              fontSize: 11.5,
              fontWeight: 700,
              backgroundColor: secondaryColor,
              color: previewContrast.effectiveBtnTextHex,
            }}
          >
            Sample Action
          </span>
        </div>

        <button
          type="button"
          className="pm-secondary-button pm-button-small"
          onClick={() => {
            setErrorMsg(null);
            resetThemeColors();
            setStatusMsg(`Restored default Primary & Secondary colors for ${presetName}.`);
          }}
        >
          <RotateResetSvg size={13} />
          Reset Theme Colors
        </button>
      </div>

      {errorMsg && (
        <p className="pm-inline-error" role="alert">
          {errorMsg}
        </p>
      )}
      {statusMsg && !errorMsg && (
        <p className="pm-inline-feedback" role="status">
          {statusMsg}
        </p>
      )}
    </div>
  );
}
