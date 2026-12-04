import { useDisplayResolution } from "../../theme/ThemeProvider.tsx";

export interface ResolutionBannerProps {
  onOpenAppearance?: () => void;
  className?: string;
}

export function ResolutionBanner({
  onOpenAppearance,
  className = "",
}: ResolutionBannerProps) {
  const {
    detectedDisplay,
    resolutionRecommendation,
    dismissedResolutionKey,
    applyRecommendedResolution,
    dismissResolutionBanner,
  } = useDisplayResolution();

  if (!resolutionRecommendation) return null;

  const detectedKey = `${detectedDisplay.width}x${detectedDisplay.height}`;
  if (dismissedResolutionKey === detectedKey) return null;

  return (
    <div
      className={`pm-resolution-banner ${className}`.trim()}
      role="region"
      aria-label="Display resolution recommendation"
    >
      <div className="pm-resolution-banner-copy">
        <svg
          width={18}
          height={18}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="2" y="3" width="20" height="14" rx="2" />
          <path d="M8 21h8" />
          <path d="M12 17v4" />
        </svg>
        <span>
          Detected display{" "}
          <strong className="pm-tabular">
            {resolutionRecommendation.detectedWidth} × {resolutionRecommendation.detectedHeight}
          </strong>
          . Switch workspace scaling to{" "}
          <strong>{resolutionRecommendation.targetLabel}</strong>?
        </span>
      </div>

      <div className="pm-resolution-banner-actions">
        <button
          type="button"
          className="pm-primary-button pm-button-small"
          onClick={applyRecommendedResolution}
        >
          Apply {resolutionRecommendation.targetLabel}
        </button>
        {onOpenAppearance && (
          <button
            type="button"
            className="pm-secondary-button pm-button-small"
            onClick={onOpenAppearance}
          >
            Display Settings
          </button>
        )}
        <button
          type="button"
          className="pm-button pm-button-quiet pm-button-small"
          onClick={dismissResolutionBanner}
          aria-label="Dismiss resolution recommendation"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
