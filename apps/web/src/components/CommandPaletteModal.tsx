import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { trapDialogTabKey } from "../lib/apiClient.ts";
import { isImeComposing } from "../lib/tabListKeyboard.ts";
import { useUxTelemetry } from "../hooks/useUxTelemetry.tsx";

export type CommandStudioTarget =
  | "documents"
  | "spreadsheets"
  | "presentations"
  | "analytics"
  | "appearance";

export type CommandPaletteCategory =
  | "Studios"
  | "Create & BI"
  | "AI & Tools"
  | "Appearance";

export interface CommandPaletteActionItem {
  id: string;
  category: CommandPaletteCategory;
  title: string;
  subtitle: string;
  shortcut?: string;
  keywords: readonly string[];
  accentVar: string;
  icon:
    | "documents"
    | "spreadsheets"
    | "presentations"
    | "analytics"
    | "appearance"
    | "mcp"
    | "new-doc"
    | "new-bi"
    | "guide"
    | "feedback"
    | "theme-dark"
    | "theme-light"
    | "visual-editor";
  disabled?: boolean;
  onExecute: () => void;
}

export interface CommandPaletteModalProps {
  isOpen: boolean;
  onClose: () => void;
  onRequestOpen?: () => void;
  role?: string | null;
  activeStudio?: string;
  embeddedMcpOpen?: boolean;
  aiVisualEditorOpen?: boolean;
  currentThemePreset?: string;
  onSwitchStudio?: (studio: CommandStudioTarget) => void;
  onToggleEmbeddedMcp?: () => void;
  onOpenNewDocument?: () => void;
  onOpenNewPowerBiDashboard?: () => void;
  onOpenGuidedNavigation?: () => void;
  onOpenFeedbackDrawer?: () => void;
  onQuickSwitchTheme?: (preset: "generative-ui" | "porcelain") => void;
  onToggleAiVisualEditor?: () => void;
  extraCommands?: ReadonlyArray<CommandPaletteActionItem>;
}

export function useCommandPaletteShortcut(
  enabled: boolean,
  isOpen: boolean,
  onToggle: () => void,
): void {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        // Defer when a different modal dialog is currently blocking behind
        const activeModal = document.querySelector('[role="dialog"][aria-modal="true"]');
        if (activeModal && !isOpen) {
          return;
        }
        event.preventDefault();
        onToggle();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, isOpen, onToggle]);
}

function CommandGlyph({
  icon,
}: {
  icon: CommandPaletteActionItem["icon"];
}) {
  const common = {
    width: 18,
    height: 18,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.85,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true as const,
  };

  switch (icon) {
    case "documents":
      return (
        <svg {...common}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="8" y1="13" x2="16" y2="13" />
          <line x1="8" y1="17" x2="13" y2="17" />
        </svg>
      );
    case "spreadsheets":
      return (
        <svg {...common}>
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <line x1="3" y1="9" x2="21" y2="9" />
          <line x1="3" y1="15" x2="21" y2="15" />
          <line x1="9" y1="3" x2="9" y2="21" />
          <line x1="15" y1="9" x2="15" y2="21" />
        </svg>
      );
    case "presentations":
      return (
        <svg {...common}>
          <rect x="2" y="4" width="20" height="13" rx="2" />
          <line x1="12" y1="17" x2="12" y2="21" />
          <line x1="8" y1="21" x2="16" y2="21" />
          <polyline points="8 11 11 8.5 13.5 11 16 8" />
        </svg>
      );
    case "analytics":
    case "new-bi":
      return (
        <svg {...common}>
          <line x1="18" y1="20" x2="18" y2="10" />
          <line x1="12" y1="20" x2="12" y2="4" />
          <line x1="6" y1="20" x2="6" y2="14" />
        </svg>
      );
    case "appearance":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <circle cx="9" cy="10" r="1.2" fill="currentColor" stroke="none" />
          <circle cx="13.5" cy="8.5" r="1.2" fill="currentColor" stroke="none" />
          <circle cx="15.5" cy="12.5" r="1.2" fill="currentColor" stroke="none" />
          <path d="M12 21a3 3 0 0 1 0-6h1.5a2.5 2.5 0 0 0 0-5" />
        </svg>
      );
    case "mcp":
      return (
        <svg {...common}>
          <rect x="7" y="7" width="10" height="10" rx="2" />
          <path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4" />
        </svg>
      );
    case "new-doc":
      return (
        <svg {...common}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="12" y1="12" x2="12" y2="18" />
          <line x1="9" y1="15" x2="15" y2="15" />
        </svg>
      );
    case "guide":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <polygon points="10 14 12 8 16 10 14 14 10 14" />
        </svg>
      );
    case "feedback":
      return (
        <svg {...common}>
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          <line x1="8" y1="9" x2="16" y2="9" />
          <line x1="8" y1="13" x2="13" y2="13" />
        </svg>
      );
    case "theme-dark":
      return (
        <svg {...common}>
          <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z" />
        </svg>
      );
    case "theme-light":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
        </svg>
      );
    case "visual-editor":
      return (
        <svg {...common}>
          <path d="m12 3 1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3Z" />
          <path d="M5 19h14" />
        </svg>
      );
  }
}

function SearchLensGlyph() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="7" />
      <line x1="20" y1="20" x2="16.2" y2="16.2" />
    </svg>
  );
}

const BACKDROP_STYLE: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1300,
  display: "flex",
  alignItems: "flex-start",
  justifyContent: "center",
  padding: "min(8vh, 64px) 16px 24px",
  background: "var(--backdrop, rgba(6, 10, 20, 0.64))",
  backdropFilter: "blur(8px)",
};

const PANEL_STYLE: CSSProperties = {
  width: "min(780px, 100%)",
  maxHeight: "min(82vh, 680px)",
  display: "flex",
  flexDirection: "column",
  borderRadius: "14px",
  border: "1px solid var(--pm-border-strong, var(--border-strong, #3b4c63))",
  background: "var(--pm-glass-strong, var(--surface, #11192b))",
  color: "var(--pm-text, var(--text, #edf2f7))",
  boxShadow: "var(--pm-shadow-float, var(--shadow-lg, 0 18px 44px rgba(0, 0, 0, 0.42)))",
  overflow: "hidden",
};

const SEARCH_BAR_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "10px",
  padding: "12px 16px",
  borderBottom: "1px solid var(--pm-border, var(--border, #253349))",
};

const INPUT_STYLE: CSSProperties = {
  flex: "1 1 auto",
  minWidth: 0,
  height: "36px",
  border: "1px solid transparent",
  borderRadius: "8px",
  padding: "0 8px",
  background: "transparent",
  color: "var(--pm-text, var(--text, #edf2f7))",
  fontSize: "14px",
  lineHeight: 1.5,
  letterSpacing: "0em",
  outline: "none",
};

const LISTBOX_STYLE: CSSProperties = {
  flex: "1 1 auto",
  minHeight: 0,
  overflowY: "auto",
  padding: "12px 16px 16px",
  display: "grid",
  gap: "14px",
};

const FOOTER_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  flexWrap: "wrap",
  gap: "12px",
  padding: "9px 16px",
  borderTop: "1px solid var(--pm-border, var(--border, #253349))",
  fontSize: "11.5px",
  color: "var(--pm-text-muted, var(--muted, #94a3b8))",
};

const KBD_STYLE: CSSProperties = {
  fontSize: "11px",
  fontFamily: "var(--pm-font-mono, ui-monospace, monospace)",
  padding: "2px 7px",
  borderRadius: "6px",
  border: "1px solid var(--pm-border, var(--border, #3b4c63))",
  background: "var(--pm-glass-soft, var(--surface-subtle, rgba(255, 255, 255, 0.06)))",
  color: "var(--pm-text-secondary, var(--text-secondary, #cbd5e1))",
  whiteSpace: "nowrap",
};

export function CommandPaletteModal({
  isOpen,
  onClose,
  onRequestOpen,
  role = "viewer",
  activeStudio,
  embeddedMcpOpen = false,
  aiVisualEditorOpen = false,
  currentThemePreset,
  onSwitchStudio,
  onToggleEmbeddedMcp,
  onOpenNewDocument,
  onOpenNewPowerBiDashboard,
  onOpenGuidedNavigation,
  onOpenFeedbackDrawer,
  onQuickSwitchTheme,
  onToggleAiVisualEditor,
  extraCommands,
}: CommandPaletteModalProps) {
  const titleId = useId();
  const listboxId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const telemetry = useUxTelemetry();
  const lastEmptyQueryRef = useRef<string>("");

  const isOwner = (role ?? "").toLowerCase() === "owner";
  const canCreateContent =
    isOwner ||
    ["administrator", "workspace_manager", "editor"].includes(
      (role ?? "").toLowerCase(),
    );

  // Register Ctrl+K / Cmd+K global listener when onRequestOpen is wired
  useCommandPaletteShortcut(Boolean(onRequestOpen), isOpen, () => {
    if (isOpen) onClose();
    else onRequestOpen?.();
  });

  useEffect(() => {
    if (!isOpen) {
      setQuery("");
      setActiveIndex(0);
      return;
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const rafId = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      trapDialogTabKey(dialogRef.current, event);
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown, true);
      if (previousFocusRef.current && previousFocusRef.current.isConnected) {
        previousFocusRef.current.focus();
      }
    };
  }, [isOpen, onClose]);

  const commands = useMemo<CommandPaletteActionItem[]>(() => {
    const items: CommandPaletteActionItem[] = [
      {
        id: "studio-documents",
        category: "Studios",
        title: "Documents",
        subtitle:
          activeStudio === "documents"
            ? "Currently active · Bilingual EN/ខ្មែរ Document Studio"
            : "Switch to Document Studio",
        shortcut: "Studio",
        keywords: ["documents", "document studio", "editor", "khmer", "docx", "pdf", "ឯកសារ"],
        accentVar: "var(--pm-accent, var(--primary, #2563eb))",
        icon: "documents",
        onExecute: () => onSwitchStudio?.("documents"),
      },
      {
        id: "studio-spreadsheets",
        category: "Studios",
        title: "Spreadsheets",
        subtitle:
          activeStudio === "spreadsheets"
            ? "Currently active · Deterministic Formula & Grid Studio"
            : "Switch to Spreadsheets",
        shortcut: "Studio",
        keywords: ["spreadsheets", "sheet", "excel", "formula", "xlsx", "csv", "សៀវភៅបញ្ជី"],
        accentVar: "var(--pm-success, #065f46)",
        icon: "spreadsheets",
        onExecute: () => onSwitchStudio?.("spreadsheets"),
      },
      {
        id: "studio-presentations",
        category: "Studios",
        title: "Presentations",
        subtitle:
          activeStudio === "presentations"
            ? "Currently active · Slide Filmstrip & Deck Studio"
            : "Switch to Presentations",
        shortcut: "Studio",
        keywords: ["presentations", "deck", "slides", "pptx", "បទបង្ហាញ"],
        accentVar: "var(--pm-warning, #92400e)",
        icon: "presentations",
        onExecute: () => onSwitchStudio?.("presentations"),
      },
      {
        id: "studio-analytics",
        category: "Studios",
        title: "Intelligence BI",
        subtitle:
          activeStudio === "analytics"
            ? "Currently active · Power BI Dashboards & Diagrams"
            : "Switch to Intelligence BI Studio",
        shortcut: "BI",
        keywords: [
          "intelligence bi",
          "power bi",
          "analytics",
          "dashboard",
          "charts",
          "diagrams",
          "ផ្ទាំងគ្រប់គ្រង",
        ],
        accentVar: "var(--pm-accent, #38bdf8)",
        icon: "analytics",
        onExecute: () => onSwitchStudio?.("analytics"),
      },
      {
        id: "studio-appearance",
        category: "Studios",
        title: "Appearance",
        subtitle:
          activeStudio === "appearance"
            ? "Currently active · 24 Themes, Typography & Thinking Motion V2"
            : "Switch to Appearance Studio",
        shortcut: "Theme",
        keywords: ["appearance", "theme", "themes", "font", "thinking motion", "រូបរាង"],
        accentVar: "var(--pm-accent-2, #6366f1)",
        icon: "appearance",
        onExecute: () => onSwitchStudio?.("appearance"),
      },
      {
        id: "create-new-document",
        category: "Create & BI",
        title: "Open New Document",
        subtitle: canCreateContent
          ? "Create a blank or bilingual EN/ខ្មែរ corporate document"
          : `Requires Editor or Owner permission (current role: ${role ?? "viewer"})`,
        shortcut: "New Doc",
        keywords: ["new document", "create document", "template", "blank", "ឯកសារថ្មី"],
        accentVar: "var(--pm-accent, #2563eb)",
        icon: "new-doc",
        disabled: !canCreateContent,
        onExecute: () => onOpenNewDocument?.(),
      },
      {
        id: "create-new-powerbi",
        category: "Create & BI",
        title: "Open New Power BI Dashboard",
        subtitle: canCreateContent
          ? "Launch Intelligence BI dashboard & diagram generator"
          : "Open Intelligence BI Studio in read-only inspection mode",
        shortcut: "Power BI",
        keywords: [
          "new power bi dashboard",
          "power bi",
          "dashboard",
          "diagram",
          "waterfall",
          "charts",
        ],
        accentVar: "var(--pm-accent, #0ea5e9)",
        icon: "new-bi",
        onExecute: () => {
          if (onOpenNewPowerBiDashboard) {
            onOpenNewPowerBiDashboard();
          } else {
            onSwitchStudio?.("analytics");
          }
        },
      },
      {
        id: "tool-toggle-mcp",
        category: "AI & Tools",
        title: embeddedMcpOpen ? "Hide Embedded MCP" : "Toggle Embedded MCP",
        subtitle: "Open or collapse the in-process Embedded MCP inspector & planner",
        shortcut: "MCP",
        keywords: ["embedded mcp", "mcp", "ai agent", "tools", "connectors"],
        accentVar: "var(--pm-accent, #06b6d4)",
        icon: "mcp",
        onExecute: () => onToggleEmbeddedMcp?.(),
      },
      {
        id: "tool-guided-navigation",
        category: "AI & Tools",
        title: "Open Guided Navigation",
        subtitle: "Find any studio, governance check, or setting with interactive steps",
        shortcut: "Guide",
        keywords: ["guided navigation", "tour", "help", "show me", "find", "នាំផ្លូវ"],
        accentVar: "var(--pm-success, #10b981)",
        icon: "guide",
        onExecute: () => onOpenGuidedNavigation?.(),
      },
      {
        id: "tool-feedback-drawer",
        category: "AI & Tools",
        title: "Open Feedback Drawer",
        subtitle: "Submit bug reports, Khmer typography notes, or studio feedback",
        shortcut: "Feedback",
        keywords: ["feedback", "drawer", "report", "triage", "issue", "មតិកែលម្អ"],
        accentVar: "var(--pm-warning, #f59e0b)",
        icon: "feedback",
        onExecute: () => onOpenFeedbackDrawer?.(),
      },
      {
        id: "theme-dark-glass",
        category: "Appearance",
        title: "Quick-Switch Dark Glass",
        subtitle:
          currentThemePreset === "generative-ui"
            ? "Active preset · Dark Glass (Generative UI)"
            : "Apply Dark Glass workspace theme",
        shortcut: "Dark",
        keywords: ["dark glass", "dark", "theme", "generative-ui", "night", "ងងឹត"],
        accentVar: "var(--pm-accent, #54c8ff)",
        icon: "theme-dark",
        onExecute: () => onQuickSwitchTheme?.("generative-ui"),
      },
      {
        id: "theme-porcelain-light",
        category: "Appearance",
        title: "Quick-Switch Porcelain Light",
        subtitle:
          currentThemePreset === "porcelain"
            ? "Active preset · Porcelain Light"
            : "Apply crisp Porcelain Light editorial theme",
        shortcut: "Light",
        keywords: ["porcelain light", "light", "porcelain", "theme", "day", "ភ្លឺ"],
        accentVar: "var(--pm-accent-2, #1d4ed8)",
        icon: "theme-light",
        onExecute: () => onQuickSwitchTheme?.("porcelain"),
      },
    ];

    if (isOwner) {
      items.push({
        id: "owner-ai-visual-editor",
        category: "AI & Tools",
        title: aiVisualEditorOpen
          ? "Close AI Visual Editor"
          : "Toggle AI Visual Editor",
        subtitle: "Owner-only live CSS token & component visual inspector (Alt+E)",
        shortcut: "Alt+E",
        keywords: ["ai visual editor", "visual editor", "edit with ai", "owner", "css"],
        accentVar: "var(--pm-accent, #8b5cf6)",
        icon: "visual-editor",
        onExecute: () => onToggleAiVisualEditor?.(),
      });
    }

    if (extraCommands?.length) {
      items.push(...extraCommands);
    }

    return items;
  }, [
    activeStudio,
    aiVisualEditorOpen,
    canCreateContent,
    currentThemePreset,
    embeddedMcpOpen,
    extraCommands,
    isOwner,
    onOpenFeedbackDrawer,
    onOpenGuidedNavigation,
    onOpenNewDocument,
    onOpenNewPowerBiDashboard,
    onQuickSwitchTheme,
    onSwitchStudio,
    onToggleAiVisualEditor,
    onToggleEmbeddedMcp,
    role,
  ]);

  const filteredCommands = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return commands;
    return commands.filter((item) => {
      if (item.title.toLowerCase().includes(trimmed)) return true;
      if (item.subtitle.toLowerCase().includes(trimmed)) return true;
      if (item.category.toLowerCase().includes(trimmed)) return true;
      return item.keywords.some((kw) => kw.toLowerCase().includes(trimmed));
    });
  }, [commands, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (activeIndex >= filteredCommands.length && filteredCommands.length > 0) {
      setActiveIndex(0);
    }
  }, [activeIndex, filteredCommands.length]);

  useEffect(() => {
    const trimmed = query.trim();
    if (isOpen && trimmed.length >= 2 && filteredCommands.length === 0) {
      if (lastEmptyQueryRef.current !== trimmed) {
        lastEmptyQueryRef.current = trimmed;
        telemetry.track({
          eventType: "friction_signal",
          studioId: "shell",
          featureArea: "command_palette",
          action: "empty_search",
          targetId: "command-palette-search",
          outcome: "friction",
          metadata: { queryLength: trimmed.length },
        });
      }
    } else if (filteredCommands.length > 0 || !isOpen) {
      lastEmptyQueryRef.current = "";
    }
  }, [filteredCommands.length, isOpen, query, telemetry]);

  const executeItem = (item: CommandPaletteActionItem | undefined) => {
    if (!item || item.disabled) return;
    telemetry.trackFeatureUse("command_palette", "command_execute", {
      studioId: "shell",
      targetId: item.id,
      metadata: { category: item.category },
    });
    item.onExecute();
    onClose();
  };

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    const count = filteredCommands.length;
    if (event.key === "ArrowDown" || (event.key === "ArrowRight" && !query)) {
      event.preventDefault();
      if (count > 0) setActiveIndex((prev) => (prev + 1) % count);
      return;
    }
    if (event.key === "ArrowUp" || (event.key === "ArrowLeft" && !query)) {
      event.preventDefault();
      if (count > 0) setActiveIndex((prev) => (prev - 1 + count) % count);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (event.key === "End" && count > 0) {
      event.preventDefault();
      setActiveIndex(count - 1);
      return;
    }
    if (event.key === "Enter") {
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      if (isImeComposing(event) || event.repeat) return;
      executeItem(filteredCommands[activeIndex]);
    }
  };

  const groupedSections = useMemo(() => {
    const order: CommandPaletteCategory[] = [
      "Studios",
      "Create & BI",
      "AI & Tools",
      "Appearance",
    ];
    return order
      .map((category) => ({
        category,
        items: filteredCommands.filter((item) => item.category === category),
      }))
      .filter((group) => group.items.length > 0);
  }, [filteredCommands]);

  const indexMap = useMemo(() => {
    const map = new Map<string, number>();
    filteredCommands.forEach((item, idx) => map.set(item.id, idx));
    return map;
  }, [filteredCommands]);

  if (!isOpen) return null;

  const activeItem = filteredCommands[activeIndex];

  return (
    <div
      className="pm-command-backdrop"
      style={BACKDROP_STYLE}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="pm-command-dialog pm-command-palette"
        data-testid="command-palette-modal"
        style={PANEL_STYLE}
      >
        <h2 id={titleId} className="visually-hidden">
          Command palette
        </h2>

        <div className="pm-command-input" style={SEARCH_BAR_STYLE}>
          <span
            className="pm-command-search-logo"
            aria-hidden="true"
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: "32px",
              height: "32px",
              borderRadius: "8px",
              background: "var(--pm-accent-soft, var(--primary-soft, rgba(37, 99, 235, 0.16)))",
              color: "var(--pm-accent-text, var(--primary-text, #93c5fd))",
              flex: "none",
            }}
          >
            <SearchLensGlyph />
          </span>

          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={
              activeItem ? `aios-cmd-opt-${activeItem.id}` : undefined
            }
            aria-label="Search commands"
            placeholder="Search studios, Power BI, Embedded MCP, themes, or commands..."
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleInputKeyDown}
            style={INPUT_STYLE}
          />

          {query ? (
            <button
              type="button"
              className="btn btn-compact pm-command-clear"
              aria-label="Clear search"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
            >
              Clear
            </button>
          ) : null}

          <button
            type="button"
            className="btn btn-compact pm-command-esc-btn"
            aria-label="Close command palette"
            onClick={onClose}
          >
            Esc
          </button>
        </div>

        <div
          id={listboxId}
          role="listbox"
          aria-label="Command results"
          className="pm-command-body"
          style={LISTBOX_STYLE}
        >
          {filteredCommands.length === 0 ? (
            <div
              role="status"
              style={{
                padding: "24px 16px",
                textAlign: "center",
                borderRadius: "10px",
                border: "1px solid var(--pm-border, var(--border, #253349))",
                background: "var(--pm-glass-soft, var(--surface-subtle, rgba(255,255,255,0.03)))",
              }}
            >
              <strong style={{ display: "block", fontSize: "14px", marginBottom: "4px" }}>
                No matching commands
              </strong>
              <span
                style={{
                  fontSize: "12px",
                  color: "var(--pm-text-muted, var(--muted, #94a3b8))",
                }}
              >
                Try &ldquo;Documents&rdquo;, &ldquo;Power BI&rdquo;, &ldquo;MCP&rdquo;, &ldquo;Porcelain&rdquo;, or press Esc.
              </span>
            </div>
          ) : (
            groupedSections.map((section) => (
              <div
                key={section.category}
                className="pm-command-row-section"
                style={{ display: "grid", gap: "6px" }}
              >
                <div
                  className="pm-command-row-label"
                  style={{
                    fontSize: "10.5px",
                    fontWeight: 700,
                    letterSpacing: "0.08em",
                    textTransform: "uppercase",
                    color: "var(--pm-text-muted, var(--muted, #94a3b8))",
                  }}
                >
                  {section.category}
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
                    gap: "8px",
                  }}
                >
                  {section.items.map((item) => {
                    const idx = indexMap.get(item.id) ?? 0;
                    const isActive = idx === activeIndex;
                    return (
                      <button
                        key={item.id}
                        id={`aios-cmd-opt-${item.id}`}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        disabled={item.disabled}
                        className={`pm-command-card${isActive ? " is-active" : ""}`}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => executeItem(item)}
                        style={{
                          display: "grid",
                          gridTemplateColumns: "34px minmax(0, 1fr) auto",
                          alignItems: "center",
                          gap: "10px",
                          minHeight: "52px",
                          padding: "9px 11px",
                          borderRadius: "10px",
                          border: isActive
                            ? `1px solid ${item.accentVar}`
                            : "1px solid var(--pm-border, var(--border, #253349))",
                          background: isActive
                            ? "var(--pm-accent-soft, var(--primary-soft, rgba(37, 99, 235, 0.16)))"
                            : "var(--pm-glass-soft, var(--surface-subtle, rgba(255, 255, 255, 0.04)))",
                          color: "var(--pm-text, var(--text, #edf2f7))",
                          textAlign: "left",
                          cursor: item.disabled ? "not-allowed" : "pointer",
                          opacity: item.disabled ? 0.55 : 1,
                        }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            width: "34px",
                            height: "34px",
                            borderRadius: "8px",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            background:
                              "var(--pm-glass, var(--surface, rgba(15, 23, 42, 0.45)))",
                            border: "1px solid var(--pm-border, var(--border, #253349))",
                            color: item.accentVar,
                          }}
                        >
                          <CommandGlyph icon={item.icon} />
                        </span>
                        <span style={{ display: "grid", gap: "2px", minWidth: 0 }}>
                          <strong
                            style={{
                              fontSize: "13px",
                              fontWeight: 600,
                              lineHeight: 1.4,
                              letterSpacing: "0em",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {item.title}
                          </strong>
                          <small
                            style={{
                              fontSize: "11px",
                              lineHeight: 1.45,
                              letterSpacing: "0em",
                              color: "var(--pm-text-muted, var(--muted, #94a3b8))",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {item.subtitle}
                          </small>
                        </span>
                        {item.shortcut ? <kbd style={KBD_STYLE}>{item.shortcut}</kbd> : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="pm-command-footer" style={FOOTER_STYLE}>
          <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
            <span>Arrow keys to navigate</span>
            <span>Enter to run</span>
            <span>Esc to close</span>
          </div>
          <span>{filteredCommands.length} actions</span>
        </div>
      </div>
    </div>
  );
}
