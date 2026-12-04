import { useAIVisualEditor } from "../../hooks/useAIVisualEditor.tsx";

function SparkIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m12 3 1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3Z" />
      <path d="M5 19h14" />
    </svg>
  );
}

export function AIEditTopbarButton({ role }: { role?: string | null }) {
  const { enabled, canEdit, isOpen, toggleEditor, overrides } = useAIVisualEditor();
  const effectiveOwner = role ? role.toLowerCase() === "owner" : canEdit;
  if (!enabled || !effectiveOwner) return null;

  const overrideCount = Object.keys(overrides).length;

  return (
    <button
      type="button"
      data-ai-editor-ui="true"
      data-testid="ai-visual-editor-trigger"
      className={`pm-ai-edit-trigger${isOpen ? " is-active" : ""}`}
      onClick={toggleEditor}
      aria-pressed={isOpen}
      title="Edit UI components with AI (Alt+E, Owner only)"
    >
      <SparkIcon />
      <span>Edit with AI</span>
      {isOpen ? (
        <span className="pm-ai-edit-pulse" aria-hidden="true" />
      ) : overrideCount > 0 ? (
        <span className="pm-ai-edit-count">{overrideCount}</span>
      ) : null}
    </button>
  );
}

export function AIEditFloatingBar({ role }: { role?: string | null }) {
  const {
    canEdit,
    isOpen,
    interactionMode,
    setInteractionMode,
    selectedComponentId,
    selectedDefinition,
    closeEditor,
  } = useAIVisualEditor();

  const effectiveOwner = role ? role.toLowerCase() === "owner" : canEdit;
  if (!effectiveOwner || !isOpen) return null;

  return (
    <div
      data-ai-editor-ui="true"
      data-testid="ai-visual-editor-floating-bar"
      className="pm-ai-floating-bar"
      role="toolbar"
      aria-label="Edit with AI controls"
    >
      <strong className="pm-ai-bar-label">
        {selectedDefinition ? selectedDefinition.label : "Select any UI block"}
      </strong>
      <span className="pm-ai-bar-sep" aria-hidden="true">|</span>
      <button
        type="button"
        className={`pm-ai-mode-btn${interactionMode === "select" ? " is-active" : ""}`}
        onClick={() => setInteractionMode("select")}
      >
        Select
      </button>
      <button
        type="button"
        className={`pm-ai-mode-btn${interactionMode === "annotate" ? " is-active" : ""}`}
        disabled={!selectedComponentId}
        onClick={() => setInteractionMode("annotate")}
        title={
          selectedComponentId
            ? "Draw annotations on selected component"
            : "Select a component first"
        }
      >
        Annotate
      </button>
      <button
        type="button"
        className={`pm-ai-mode-btn${interactionMode === "browse" ? " is-active" : ""}`}
        onClick={() => setInteractionMode("browse")}
        title="Interact with page controls normally while keeping panel open"
      >
        Browse
      </button>
      <span className="pm-ai-bar-sep" aria-hidden="true">|</span>
      <button
        type="button"
        className="pm-ai-mode-btn"
        onClick={closeEditor}
        aria-label="Exit Edit with AI"
        title="Exit Edit with AI (Esc)"
      >
        Exit
      </button>
    </div>
  );
}
