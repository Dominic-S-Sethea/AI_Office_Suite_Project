/// <reference types="vite/client" />
/**
 * Self-hosted webfont imports via `@fontsource/*`.
 * Zero external font CDN requests; includes Khmer script support (`Kantumruy Pro` and `Noto Sans Khmer`).
 * Boot imports cover the default `jakarta-space` preset, `space-grotesk`, `jetbrains-mono`, and Khmer families;
 * optional font presets are loaded on demand via `ensureFontPresetLoaded`.
 */

// Default Boot UI, Heading, Monospace & Khmer Families
import "@fontsource/plus-jakarta-sans/400.css";
import "@fontsource/plus-jakarta-sans/500.css";
import "@fontsource/plus-jakarta-sans/600.css";
import "@fontsource/plus-jakarta-sans/700.css";
import "@fontsource/plus-jakarta-sans/800.css";

import "@fontsource/space-grotesk/400.css";
import "@fontsource/space-grotesk/500.css";
import "@fontsource/space-grotesk/600.css";
import "@fontsource/space-grotesk/700.css";

import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import "@fontsource/jetbrains-mono/700.css";

// Self-hosted Khmer Typography Guarantees
import "@fontsource/kantumruy-pro/400.css";
import "@fontsource/kantumruy-pro/500.css";
import "@fontsource/kantumruy-pro/600.css";
import "@fontsource/kantumruy-pro/700.css";

import "@fontsource/noto-sans-khmer/400.css";
import "@fontsource/noto-sans-khmer/500.css";
import "@fontsource/noto-sans-khmer/600.css";
import "@fontsource/noto-sans-khmer/700.css";

const loadedFontPresets = new Set<string>([
  "jakarta-space",
  "space-grotesk",
  "kantumruy-pro",
]);
const pendingFontPresets = new Map<string, Promise<void>>();

const FONT_PRESET_LOADERS: Record<string, () => Promise<unknown[]>> = {
  "inter-mono": () =>
    Promise.all([
      import("@fontsource/inter/400.css"),
      import("@fontsource/inter/500.css"),
      import("@fontsource/inter/600.css"),
      import("@fontsource/inter/700.css"),
    ]),
  outfit: () =>
    Promise.all([
      import("@fontsource/outfit/400.css"),
      import("@fontsource/outfit/500.css"),
      import("@fontsource/outfit/600.css"),
      import("@fontsource/outfit/700.css"),
      import("@fontsource/outfit/800.css"),
    ]),
  "dm-sans": () =>
    Promise.all([
      import("@fontsource/dm-sans/400.css"),
      import("@fontsource/dm-sans/500.css"),
      import("@fontsource/dm-sans/600.css"),
      import("@fontsource/dm-sans/700.css"),
    ]),
  poppins: () =>
    Promise.all([
      import("@fontsource/poppins/400.css"),
      import("@fontsource/poppins/500.css"),
      import("@fontsource/poppins/600.css"),
      import("@fontsource/poppins/700.css"),
    ]),
  montserrat: () =>
    Promise.all([
      import("@fontsource/montserrat/300.css"),
      import("@fontsource/montserrat/400.css"),
      import("@fontsource/montserrat/500.css"),
      import("@fontsource/montserrat/600.css"),
      import("@fontsource/montserrat/700.css"),
      import("@fontsource/montserrat/800.css"),
    ]),
  roboto: () =>
    Promise.all([
      import("@fontsource/roboto/400.css"),
      import("@fontsource/roboto/500.css"),
      import("@fontsource/roboto/700.css"),
    ]),
  syne: () =>
    Promise.all([
      import("@fontsource/syne/600.css"),
      import("@fontsource/syne/700.css"),
      import("@fontsource/syne/800.css"),
    ]),
};

/**
 * Loads self-hosted `@fontsource/*` CSS bundles on demand for optional font presets.
 */
export function ensureFontPresetLoaded(presetId: string): Promise<void> {
  if (loadedFontPresets.has(presetId)) {
    return Promise.resolve();
  }
  const existing = pendingFontPresets.get(presetId);
  if (existing) {
    return existing;
  }
  const loader = FONT_PRESET_LOADERS[presetId];
  if (!loader) {
    loadedFontPresets.add(presetId);
    return Promise.resolve();
  }
  const task = loader()
    .then(() => {
      loadedFontPresets.add(presetId);
    })
    .catch(() => {
      // Non-browser test environments may not resolve dynamic CSS modules; allow retry.
    })
    .finally(() => {
      pendingFontPresets.delete(presetId);
    });
  pendingFontPresets.set(presetId, task);
  return task;
}
