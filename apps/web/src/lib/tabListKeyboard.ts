import type { KeyboardEvent } from "react";

/**
 * Implements WAI-ARIA horizontal tablist keyboard navigation (ArrowLeft, ArrowRight, Home, End)
 * and moves focus onto the newly selected [role="tab"] element within the same tablist.
 */
export function handleTabListKeyDown<T extends string>(
  event: KeyboardEvent<HTMLElement>,
  tabs: readonly T[],
  activeTab: T,
  onSelect: (tabId: T) => void,
): void {
  if (tabs.length === 0) return;
  const currentIndex = Math.max(0, tabs.indexOf(activeTab));
  let nextIndex: number | null = null;

  if (event.key === "ArrowRight") {
    nextIndex = (currentIndex + 1) % tabs.length;
  } else if (event.key === "ArrowLeft") {
    nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
  } else if (event.key === "Home") {
    nextIndex = 0;
  } else if (event.key === "End") {
    nextIndex = tabs.length - 1;
  }

  if (nextIndex === null) return;
  event.preventDefault();
  const nextTabId = tabs[nextIndex]!;
  onSelect(nextTabId);

  const tabButtons = event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]');
  const nextButton = tabButtons[nextIndex];
  if (nextButton) {
    nextButton.focus();
  } else {
    queueMicrotask(() => {
      event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[nextIndex]?.focus();
    });
  }
}
