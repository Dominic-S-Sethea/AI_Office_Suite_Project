import type { CSSProperties } from "react";

export interface GuidedCursorProps {
  x: number;
  y: number;
  isClicking: boolean;
  visible: boolean;
}

export function GuidedCursor({ x, y, isClicking, visible }: GuidedCursorProps) {
  if (!visible) return null;

  const wrapperStyle: CSSProperties = {
    transform: `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`,
  };

  return (
    <div
      data-testid="guided-tutorial-cursor"
      className="pm-guided-cursor"
      aria-hidden="true"
      style={wrapperStyle}
    >
      {isClicking ? (
        <span
          data-testid="guided-cursor-ripple"
          className="pm-guided-cursor-ripple"
        />
      ) : null}

      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        className={`pm-guided-cursor-pointer${isClicking ? " is-clicking" : ""}`}
      >
        <path
          d="M4 3L11.5 20L14.2 13.8L20.5 11.2L4 3Z"
          fill="var(--pm-accent, var(--primary, #2563eb))"
          stroke="var(--pm-canvas, #080d17)"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
      </svg>

      <span className="pm-guided-cursor-tag">Guide</span>
    </div>
  );
}
