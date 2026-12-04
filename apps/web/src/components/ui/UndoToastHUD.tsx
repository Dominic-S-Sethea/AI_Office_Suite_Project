import { useEffect, useState } from "react";

export interface UndoToastFeedback {
  type: "undo" | "redo" | "action";
  message: string;
  durationMs?: number;
}

export interface UndoToastHUDProps {
  feedback?: UndoToastFeedback | null;
  className?: string;
}

export function UndoToastHUD({
  feedback: propFeedback = null,
  className = "",
}: UndoToastHUDProps) {
  const [eventFeedback, setEventFeedback] = useState<UndoToastFeedback | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let timer: number | undefined;
    const handleEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<Partial<UndoToastFeedback> | undefined>).detail;
      if (!detail || !detail.message) return;
      const item: UndoToastFeedback = {
        type: detail.type ?? "action",
        message: detail.message,
        durationMs: detail.durationMs,
      };
      setEventFeedback(item);
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        setEventFeedback(null);
      }, item.durationMs ?? 2400);
    };
    window.addEventListener("aios:undo-feedback", handleEvent);
    return () => {
      window.removeEventListener("aios:undo-feedback", handleEvent);
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  const active = propFeedback ?? eventFeedback;
  if (!active) return null;

  const badgeText =
    active.type === "undo"
      ? "Undid"
      : active.type === "redo"
        ? "Redid"
        : "Saved";

  return (
    <div
      className={`pm-undo-toast ${className}`.trim()}
      role="status"
      aria-live="polite"
    >
      <span className="pm-undo-toast-badge">{badgeText}</span>
      <span className="pm-undo-toast-msg">{active.message}</span>
    </div>
  );
}
