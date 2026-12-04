import type { CSSProperties } from "react";
import type { TargetBox } from "../../services/guidedNavigation/navigationController.ts";

export interface NavigationHighlightProps {
  targetBox: TargetBox | null;
  stepNumber: number;
  totalSteps: number;
  instruction: string;
  destinationName: string;
  fasterTip?: string;
  isCompleted: boolean;
  isPracticeMode: boolean;
  practiceHintVisible: boolean;
}

export function NavigationHighlight({
  targetBox,
  stepNumber,
  totalSteps,
  instruction,
  destinationName,
  fasterTip,
  isCompleted,
  isPracticeMode,
  practiceHintVisible,
}: NavigationHighlightProps) {
  const showSpotlight = Boolean(
    targetBox && (!isPracticeMode || practiceHintVisible || isCompleted),
  );

  const ringStyle: CSSProperties | undefined =
    targetBox && showSpotlight
      ? {
          top: `${Math.max(4, Math.round(targetBox.top - 6))}px`,
          left: `${Math.max(4, Math.round(targetBox.left - 6))}px`,
          width: `${Math.round(targetBox.width + 12)}px`,
          height: `${Math.round(targetBox.height + 12)}px`,
        }
      : undefined;

  return (
    <>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="visually-hidden"
        data-testid="guided-navigation-announcer"
      >
        {`${destinationName}. Step ${stepNumber} of ${totalSteps}: ${instruction}`}
      </div>

      {ringStyle ? (
        <div
          data-testid="guided-navigation-spotlight"
          className={`pm-guided-spotlight${isCompleted ? " is-completed" : ""}`}
          aria-hidden="true"
          style={ringStyle}
        />
      ) : null}

      <aside
        role="region"
        aria-label="Guided navigation step"
        data-testid="guided-navigation-callout"
        className="pm-guided-callout"
      >
        <div className="pm-guided-callout-head">
          <span>{destinationName}</span>
          <span>
            {isCompleted
              ? "Arrived"
              : isPracticeMode
                ? `Practice ${stepNumber}/${totalSteps}`
                : `Step ${stepNumber}/${totalSteps}`}
          </span>
        </div>

        <strong className="pm-guided-callout-instruction">{instruction}</strong>

        {isPracticeMode && !isCompleted ? (
          <small className="pm-guided-callout-hint">
            {practiceHintVisible
              ? "Hint: Follow the highlighted ring to complete this step."
              : "Your turn — click the control in the workspace (or click Show Hint below)."}
          </small>
        ) : null}

        {isCompleted && fasterTip ? (
          <small
            data-testid="guided-navigation-faster-tip"
            className="pm-guided-callout-tip"
          >
            Tip: {fasterTip}
          </small>
        ) : null}
      </aside>
    </>
  );
}
