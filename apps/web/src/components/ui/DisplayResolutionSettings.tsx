import { useEffect, useState } from "react";
import {
  DISPLAY_RESOLUTION_PROFILES,
  getResolutionProfile,
  useDisplayResolution,
} from "../../theme/ThemeProvider.tsx";

export interface DisplayResolutionSettingsProps {
  className?: string;
}

export function DisplayResolutionSettings({
  className = "",
}: DisplayResolutionSettingsProps) {
  const {
    displayResolution,
    customResolution,
    detectedDisplay,
    resolutionRecommendation,
    setDisplayResolution,
    applyRecommendedResolution,
    resetDisplayResolution,
  } = useDisplayResolution();

  const [customWidth, setCustomWidth] = useState(
    String(customResolution?.width ?? detectedDisplay.width ?? 1920),
  );
  const [customHeight, setCustomHeight] = useState(
    String(customResolution?.height ?? detectedDisplay.height ?? 1080),
  );
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (customResolution) {
      setCustomWidth(String(customResolution.width));
      setCustomHeight(String(customResolution.height));
    }
  }, [customResolution]);

  const activeProfile = getResolutionProfile(displayResolution, customResolution);

  const handleApplyCustom = () => {
    const w = Number.parseInt(customWidth, 10);
    const h = Number.parseInt(customHeight, 10);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 320 || w > 7680 || h < 320 || h > 4320) {
      setValidationError("Custom resolution must be between 320x320 and 7680x4320 pixels.");
      return;
    }
    setValidationError(null);
    setDisplayResolution("custom", { width: w, height: h });
  };

  return (
    <div className={`pm-resolution-panel ${className}`.trim()}>
      <div className="pm-resolution-detected">
        <div>
          <strong>Detected Display: </strong>
          <span className="pm-tabular">
            {detectedDisplay.width} × {detectedDisplay.height}px
          </span>
          <span style={{ color: "var(--pm-text-muted)", marginLeft: 8 }}>
            (Active: {activeProfile.label} · Scale {Math.round(activeProfile.scale * 100)}%)
          </span>
        </div>

        <div className="pm-color-picker-row">
          {resolutionRecommendation && (
            <button
              type="button"
              className="pm-primary-button pm-button-small"
              onClick={applyRecommendedResolution}
            >
              Match {resolutionRecommendation.targetLabel}
            </button>
          )}
          <button
            type="button"
            className="pm-button pm-button-quiet pm-button-small"
            onClick={resetDisplayResolution}
          >
            Reset Default
          </button>
        </div>
      </div>

      <div className="pm-resolution-grid" role="group" aria-label="Display resolution presets">
        {DISPLAY_RESOLUTION_PROFILES.map((profile) => {
          const selected = displayResolution === profile.id;
          return (
            <button
              key={profile.id}
              type="button"
              className={`pm-resolution-card ${selected ? "is-selected" : ""}`}
              aria-pressed={selected}
              onClick={() => {
                setValidationError(null);
                setDisplayResolution(profile.id);
              }}
            >
              <strong className="pm-tabular">{profile.label}</strong>
              <small className="pm-tabular">
                Max shell {profile.shellMaxWidth} · {Math.round(profile.scale * 100)}% scale
              </small>
            </button>
          );
        })}
      </div>

      <div className="pm-resolution-custom-row">
        <div>
          <label className="pm-field-label" htmlFor="pm-custom-res-width">
            Custom Width (px)
          </label>
          <input
            id="pm-custom-res-width"
            type="number"
            min={320}
            max={7680}
            className="pm-hex-input"
            value={customWidth}
            onChange={(e) => setCustomWidth(e.target.value)}
          />
        </div>
        <div>
          <label className="pm-field-label" htmlFor="pm-custom-res-height">
            Custom Height (px)
          </label>
          <input
            id="pm-custom-res-height"
            type="number"
            min={320}
            max={4320}
            className="pm-hex-input"
            value={customHeight}
            onChange={(e) => setCustomHeight(e.target.value)}
          />
        </div>
        <button
          type="button"
          className="pm-secondary-button pm-button-small"
          onClick={handleApplyCustom}
        >
          Apply Custom
        </button>
      </div>

      {validationError && (
        <p className="pm-inline-error" role="alert">
          {validationError}
        </p>
      )}
    </div>
  );
}
