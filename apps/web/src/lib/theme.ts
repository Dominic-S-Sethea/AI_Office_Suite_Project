export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";
export type PaperSurfaceMode = "theme" | "print";

export const THEME_STORAGE_KEY = "aios.theme.preference";
export const PAPER_STORAGE_KEY = "aios.paper.surface";
export const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

/** Safely loads the persisted color-theme preference, defaulting to "dark" on first visit. */
export function loadThemePreference(): ThemePreference {
  if (typeof window === "undefined") return "dark";
  try {
    const raw = window.localStorage?.getItem(THEME_STORAGE_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") {
      return raw;
    }
  } catch {
    // Ignore blocked storage access (private browsing or sandboxed webview)
  }
  return "dark";
}

/** Persists the selected color-theme preference cleanly without throwing when storage is unavailable. */
export function saveThemePreference(preference: ThemePreference): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Ignore quota or restricted storage errors
  }
}

/** Loads whether the manuscript sheet follows the active theme or forces print-white paper. */
export function loadPaperSurfaceMode(): PaperSurfaceMode {
  if (typeof window === "undefined") return "theme";
  try {
    const raw = window.localStorage?.getItem(PAPER_STORAGE_KEY);
    if (raw === "theme" || raw === "print") {
      return raw;
    }
  } catch {
    // Ignore blocked storage access
  }
  return "theme";
}

/** Persists the user's manuscript paper surface preference. */
export function savePaperSurfaceMode(mode: PaperSurfaceMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(PAPER_STORAGE_KEY, mode);
  } catch {
    // Ignore quota or restricted storage errors
  }
}

/** Resolves "light" | "dark" | "system" against the OS color-scheme media query. */
export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === "light" || preference === "dark") {
    return preference;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia(DARK_MEDIA_QUERY).matches ? "dark" : "light";
  }
  return "dark";
}

/** Applies the resolved theme attribute and native color-scheme hint on the root HTML element. */
export function applyResolvedTheme(resolved: ResolvedTheme): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.pmPolarity = resolved;
  root.style.colorScheme = resolved;
}

/** Initializes the document theme before React mounts to prevent initial flash. */
export function initializeThemeBeforeRender(): ThemePreference {
  const preference = loadThemePreference();
  const resolved = resolveTheme(preference);
  applyResolvedTheme(resolved);
  if (typeof document !== "undefined" && document.documentElement && typeof window !== "undefined") {
    try {
      const rawPm = window.localStorage?.getItem("pm-theme-preference-v2");
      if (rawPm) {
        const parsed = JSON.parse(rawPm) as { theme?: unknown };
        if (typeof parsed?.theme === "string" && parsed.theme.trim()) {
          document.documentElement.dataset.pmTheme = parsed.theme.trim();
          return preference;
        }
      }
    } catch {
      // Ignore blocked or invalid JSON storage
    }
    document.documentElement.dataset.pmTheme = resolved === "light" ? "porcelain" : "generative-ui";
  }
  return preference;
}
