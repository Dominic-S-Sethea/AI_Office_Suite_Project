import { useEffect, useState } from "react";
import { ThinkingIndicator } from "./ThinkingIndicator.tsx";

export interface ThinkingBlockProps {
  text: string;
  active: boolean;
  seconds?: number;
  prompt?: string;
  toolName?: string;
  theme?: "dark" | "light";
}

function ChevronRightIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="9 6 15 12 9 18" />
    </svg>
  );
}

export function ThinkingBlock({
  text,
  active,
  seconds,
  prompt,
  toolName,
  theme,
}: ThinkingBlockProps) {
  const [open, setOpen] = useState(active);
  const [manual, setManual] = useState(false);
  const [liveElapsed, setLiveElapsed] = useState(0);

  useEffect(() => {
    if (!manual) setOpen(active);
  }, [active, manual]);

  useEffect(() => {
    if (!active) {
      setLiveElapsed(0);
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setLiveElapsed(Math.max(1, Math.round((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  if (!text) return null;

  const headerLabel = active
    ? `Thinking${liveElapsed > 0 ? ` · ${liveElapsed}s` : "..."}`
    : seconds !== undefined
      ? `Thought for ${seconds}s`
      : "Thinking completed";

  return (
    <section className={`pm-chat-thinking${active ? " is-active" : ""}`}>
      <button
        type="button"
        className="pm-chat-thinking-toggle"
        aria-expanded={open}
        onClick={() => {
          setManual(true);
          setOpen(!open);
        }}
      >
        <span className="pm-ws-thinking-head-left">
          <ThinkingIndicator
            placement="chat"
            state={active ? "thinking" : "completed"}
            size={18}
            prompt={prompt}
            toolName={toolName}
            theme={theme}
            decorative
          />
          <span>{headerLabel}</span>
        </span>
        <span
          className={`pm-ws-thinking-chevron${open ? " is-open" : ""}`}
          aria-hidden="true"
        >
          <ChevronRightIcon />
        </span>
      </button>
      {open && <div className="pm-ws-thinking-body">{text}</div>}
    </section>
  );
}
