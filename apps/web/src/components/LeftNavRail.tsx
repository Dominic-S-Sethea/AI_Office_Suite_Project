import { memo, useEffect, useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";

export type FixedHeaderId =
  | "files"
  | "layout"
  | "data"
  | "workflows"
  | "versions"
  | "admin";

export interface NavSubHeaderItem {
  id: string;
  label: string;
  badge?: string;
  disabled?: boolean;
  active?: boolean;
  title?: string;
  onSelect: () => void;
}

export interface NavFixedHeaderGroup {
  id: FixedHeaderId;
  label: string;
  shortTag: string;
  subHeaders: NavSubHeaderItem[];
}

interface LeftNavRailProps {
  groups: NavFixedHeaderGroup[];
  openHeaderId: FixedHeaderId | null;
  onToggleHeader: (id: FixedHeaderId | null) => void;
  mobileOpen?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  appearanceActive?: boolean;
  onOpenAppearance?: () => void;
  onOpenFeedback?: () => void;
  onOpenCommandPalette?: () => void;
  onOpenGuidedNavigation?: () => void;
  onCloseMobile?: () => void;
}

function SectionIcon({ id }: { id: FixedHeaderId }) {
  switch (id) {
    case "files":
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="8" y1="13" x2="16" y2="13" />
          <line x1="8" y1="17" x2="13" y2="17" />
        </svg>
      );
    case "layout":
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <line x1="3" y1="9" x2="21" y2="9" />
          <line x1="9" y1="21" x2="9" y2="9" />
        </svg>
      );
    case "data":
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <line x1="18" y1="20" x2="18" y2="10" />
          <line x1="12" y1="20" x2="12" y2="4" />
          <line x1="6" y1="20" x2="6" y2="14" />
        </svg>
      );
    case "workflows":
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="6" cy="6" r="3" />
          <circle cx="18" cy="6" r="3" />
          <circle cx="12" cy="18" r="3" />
          <path d="M6 9v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V9" />
          <line x1="12" y1="14" x2="12" y2="15" />
        </svg>
      );
    case "versions":
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <polyline points="12 7 12 12 15.5 14" />
        </svg>
      );
    case "admin":
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          <polyline points="9 12 11 14 15 10" />
        </svg>
      );
  }
}

function LeftNavRailInner({
  groups,
  openHeaderId,
  onToggleHeader,
  mobileOpen = false,
  collapsed = false,
  onToggleCollapse,
  appearanceActive = false,
  onOpenAppearance,
  onOpenFeedback,
  onOpenCommandPalette,
  onOpenGuidedNavigation,
  onCloseMobile,
}: LeftNavRailProps) {
  const railRef = useRef<HTMLElement | null>(null);
  const headerBtnRefs = useRef<Partial<Record<FixedHeaderId, HTMLButtonElement | null>>>({});

  useEffect(() => {
    if (!openHeaderId) return;

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        // Let active modal dialogs / drawers handle Escape first so focus restoration isn't corrupted
        if (e.defaultPrevented || document.querySelector('[aria-modal="true"]')) {
          return;
        }
        e.preventDefault();
        const closingHeaderId = openHeaderId;
        const focusWasInRail =
          document.activeElement instanceof HTMLElement && railRef.current?.contains(document.activeElement);
        onToggleHeader(null);
        if (focusWasInRail && closingHeaderId) {
          headerBtnRefs.current[closingHeaderId]?.focus();
        }
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [openHeaderId, onToggleHeader]);

  useEffect(() => {
    if (!mobileOpen || !onCloseMobile) return;
    const handleMobileEsc = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      onCloseMobile();
      window.requestAnimationFrame(() => {
        const toggleBtn = document.querySelector<HTMLElement>('[data-tour-id="mobile-nav-toggle"]');
        toggleBtn?.focus();
      });
    };
    window.addEventListener("keydown", handleMobileEsc);
    return () => {
      window.removeEventListener("keydown", handleMobileEsc);
    };
  }, [mobileOpen, onCloseMobile]);

  function handleHeaderKeyDown(
    e: ReactKeyboardEvent<HTMLButtonElement>,
    group: NavFixedHeaderGroup,
    index: number,
  ) {
    if (groups.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const nextGroup = groups[(index + 1) % groups.length]!;
      headerBtnRefs.current[nextGroup.id]?.focus();
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      const prevGroup = groups[(index - 1 + groups.length) % groups.length]!;
      headerBtnRefs.current[prevGroup.id]?.focus();
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      const firstGroup = groups[0]!;
      headerBtnRefs.current[firstGroup.id]?.focus();
      return;
    }
    if (e.key === "End") {
      e.preventDefault();
      const lastGroup = groups[groups.length - 1]!;
      headerBtnRefs.current[lastGroup.id]?.focus();
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      if (openHeaderId !== group.id) {
        onToggleHeader(group.id);
      }
      requestAnimationFrame(() => {
        const menuEl = document.getElementById(`subheaders-${group.id}`);
        const firstEnabled = menuEl?.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)');
        firstEnabled?.focus();
      });
    }
  }

  function handleSubHeaderKeyDown(
    e: ReactKeyboardEvent<HTMLButtonElement>,
    groupId: FixedHeaderId,
  ) {
    const menuEl = document.getElementById(`subheaders-${groupId}`);
    if (!menuEl) return;

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      onToggleHeader(null);
      headerBtnRefs.current[groupId]?.focus();
      return;
    }

    const enabledItems = Array.from(
      menuEl.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'),
    );
    if (enabledItems.length === 0) return;
    const currentIdx = enabledItems.indexOf(e.currentTarget);

    if (e.key === "ArrowDown") {
      e.preventDefault();
      enabledItems[(currentIdx + 1) % enabledItems.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      enabledItems[(currentIdx - 1 + enabledItems.length) % enabledItems.length]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      enabledItems[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      enabledItems[enabledItems.length - 1]?.focus();
    }
  }

  const hasUtilities = Boolean(
    onOpenAppearance || onOpenFeedback || onOpenCommandPalette || onOpenGuidedNavigation,
  );

  return (
    <>
      {mobileOpen && onCloseMobile && (
        <div
          className="left-rail-mobile-backdrop"
          aria-hidden="true"
          onClick={() => {
            onCloseMobile();
            window.requestAnimationFrame(() => {
              const toggleBtn = document.querySelector<HTMLElement>('[data-tour-id="mobile-nav-toggle"]');
              toggleBtn?.focus();
            });
          }}
        />
      )}
      <nav
        id="workspace-left-rail"
        ref={railRef}
        data-ai-component-id="left-nav-rail"
        className={`left-fixed-rail ${mobileOpen ? "is-mobile-open" : ""} ${collapsed ? "is-collapsed" : ""}`.trim()}
        aria-label="Workspace Sections"
      >
        <div className="left-rail-heading-row">
          <div className="left-rail-heading">{collapsed ? "Nav" : "Sections"}</div>
          {mobileOpen && onCloseMobile && (
            <button
              type="button"
              className="pm-rail-mobile-close-btn"
              aria-label="Close sections menu"
              onClick={() => {
                onCloseMobile();
                window.requestAnimationFrame(() => {
                  const toggleBtn = document.querySelector<HTMLElement>('[data-tour-id="mobile-nav-toggle"]');
                  toggleBtn?.focus();
                });
              }}
              title="Close sections menu"
            >
              ✕
            </button>
          )}
          {onToggleCollapse && (
          <button
            type="button"
            className="pm-rail-collapse-btn"
            aria-label={collapsed ? "Expand navigation rail" : "Collapse navigation rail"}
            aria-expanded={!collapsed}
            onClick={onToggleCollapse}
            title={collapsed ? "Expand rail" : "Collapse rail"}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              {collapsed ? <polyline points="9 18 15 12 9 6" /> : <polyline points="15 18 9 12 15 6" />}
            </svg>
          </button>
        )}
      </div>
      <ul className="fixed-header-list" role="menubar" aria-orientation="vertical">
        {groups.map((group, groupIndex) => {
          const isOpen = openHeaderId === group.id;
          const menuId = `subheaders-${group.id}`;
          const hasActiveSub = group.subHeaders.some((s) => s.active);

          return (
            <li
              key={group.id}
              className={`fixed-header-item ${isOpen ? "is-open" : ""}`}
              role="none"
            >
              <button
                ref={(el) => {
                  headerBtnRefs.current[group.id] = el;
                }}
                type="button"
                role="menuitem"
                data-tour-id={`nav-group-${group.id}`}
                aria-haspopup="menu"
                aria-expanded={isOpen}
                aria-controls={menuId}
                className={`fixed-header-btn ${isOpen ? "is-open" : ""} ${hasActiveSub ? "has-active" : ""}`}
                onClick={() => onToggleHeader(isOpen ? null : group.id)}
                onKeyDown={(e) => handleHeaderKeyDown(e, group, groupIndex)}
              >
                <span className="fixed-header-accent" aria-hidden="true" />
                <span className="fixed-header-icon" aria-hidden="true">
                  <SectionIcon id={group.id} />
                </span>
                <span className="fixed-header-label">{group.label}</span>
                <svg
                  className={`fixed-header-chevron ${isOpen ? "is-open" : ""}`}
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
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>

              {/* Smooth vertical downward accordion dropdown (stays mounted for fluid open & close transitions) */}
              <div
                id={menuId}
                role="menu"
                aria-label={`${group.label} sub-headers`}
                aria-hidden={!isOpen}
                inert={!isOpen ? true : undefined}
                className={`vertical-dropdown-wrap ${isOpen ? "is-open" : ""}`}
              >
                <div className="vertical-dropdown-inner" role="none">
                  <div className="vertical-subheaders-list" role="none">
                    {group.subHeaders.map((sub, idx) => (
                      <div
                        key={sub.id}
                        className="vertical-subheader-row"
                        style={{ "--item-index": idx } as CSSProperties}
                        role="none"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          tabIndex={isOpen ? 0 : -1}
                          data-tour-id={sub.id === "new_blank" ? "new-document-trigger" : `nav-sub-${sub.id}`}
                          data-testid={sub.id === "new_blank" ? "new-document-trigger" : undefined}
                          disabled={sub.disabled}
                          title={sub.title}
                          aria-current={sub.active ? "true" : undefined}
                          className={`vertical-subheader-btn ${sub.active ? "is-active" : ""}`}
                          onClick={() => sub.onSelect()}
                          onKeyDown={(e) => handleSubHeaderKeyDown(e, group.id)}
                        >
                          <span className="vertical-subheader-dot" aria-hidden="true" />
                          <span className="vertical-subheader-label">{sub.label}</span>
                          {sub.badge && <span className="subheader-badge">{sub.badge}</span>}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      {hasUtilities && (
        <div className="pm-left-rail-utilities" role="group" aria-label="Workspace tools">
          {onOpenCommandPalette && (
            <button
              type="button"
              className="pm-rail-utility-btn"
              onClick={onOpenCommandPalette}
              title="Command Palette (Ctrl+K)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              {!collapsed && <span>Command Palette</span>}
              {!collapsed && <kbd className="pm-keycap">Ctrl+K</kbd>}
            </button>
          )}
          {onOpenAppearance && (
            <button
              type="button"
              className={`pm-rail-utility-btn ${appearanceActive ? "is-active" : ""}`}
              onClick={onOpenAppearance}
              aria-current={appearanceActive ? "page" : undefined}
              title="Appearance & 24-Theme Studio"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <circle cx="12" cy="8" r="1.5" />
                <circle cx="8.5" cy="13" r="1.5" />
                <circle cx="15.5" cy="13" r="1.5" />
              </svg>
              {!collapsed && <span>Appearance &amp; Themes</span>}
            </button>
          )}
          {onOpenGuidedNavigation && (
            <button
              type="button"
              className="pm-rail-utility-btn"
              onClick={onOpenGuidedNavigation}
              title="Open Guided Navigation Tour"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
              {!collapsed && <span>Guided Tour</span>}
            </button>
          )}
          {onOpenFeedback && (
            <button
              type="button"
              className="pm-rail-utility-btn"
              onClick={onOpenFeedback}
              title="Submit UI/UX Feedback"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
              {!collapsed && <span>Feedback</span>}
            </button>
          )}
        </div>
      )}
      </nav>
    </>
  );
}

export const LeftNavRail = memo(LeftNavRailInner);

