import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  THEME_STORAGE_KEY,
  resolveTheme as resolveLegacyThemeMode,
  type ThemePreference as LegacyThemeModePreference,
} from "../lib/theme.ts";
import { ensureFontPresetLoaded } from "../styles/fonts.ts";
import {
  CUSTOM_PRIMARY_CSS_VARS,
  CUSTOM_SECONDARY_CSS_VARS,
  PRIMARY_SWATCH_PRESETS,
  contrastRatio,
  derivePrimaryTokens,
  deriveSecondaryTokens,
  ensureReadableAccentOnSurface,
  isLightColor,
  pickReadableInk,
  relativeLuminance,
  type PrimarySwatchPreset,
  type ThemeColorOverride,
  type ThemeColorOverridesMap,
} from "./themePalette.ts";
import {
  DEFAULT_DISPLAY_RESOLUTION,
  DISPLAY_RESOLUTION_PROFILES,
  buildResolutionRecommendation,
  detectScreenResolution,
  getResolutionProfile,
  sanitizeCustomResolution,
  type CustomResolution,
  type DetectedDisplay,
  type DisplayResolutionId,
  type ResolutionRecommendation,
} from "../utils/displayResolution.ts";
import {
  DEFAULT_SOUND_SETTINGS,
  SOUND_EVENT_CATALOG,
  SOUND_PACK_PRESETS,
  SOUND_PATCH_CATALOG,
  applySoundPackToSettings,
  getSoundPlaybackStatus,
  playSoundEvent,
  previewSoundPatch,
  sanitizeSoundSettings,
  syncSoundSettings,
  type SoundEventId,
  type SoundEventSetting,
  type SoundPatchId,
  type SoundProfilePackId,
  type SoundSettings,
} from "../utils/soundEngine.ts";

export type {
  CustomResolution,
  DetectedDisplay,
  DisplayResolutionId,
  PrimarySwatchPreset,
  ResolutionRecommendation,
  SoundEventId,
  SoundEventSetting,
  SoundPatchId,
  SoundProfilePackId,
  SoundSettings,
  ThemeColorOverride,
  ThemeColorOverridesMap,
};

export {
  CUSTOM_PRIMARY_CSS_VARS,
  CUSTOM_SECONDARY_CSS_VARS,
  DEFAULT_DISPLAY_RESOLUTION,
  DEFAULT_SOUND_SETTINGS,
  DISPLAY_RESOLUTION_PROFILES,
  PRIMARY_SWATCH_PRESETS,
  SOUND_EVENT_CATALOG,
  SOUND_PACK_PRESETS,
  SOUND_PATCH_CATALOG,
  contrastRatio,
  derivePrimaryTokens,
  deriveSecondaryTokens,
  ensureReadableAccentOnSurface,
  getResolutionProfile,
  getSoundPlaybackStatus,
  isLightColor,
  pickReadableInk,
  playSoundEvent,
  previewSoundPatch,
  relativeLuminance,
};

export type ThemePreset =
  | "generative-ui"
  | "voice-gesture"
  | "liquid-glass"
  | "bento-2"
  | "agentic-ux"
  | "micro-motion"
  | "tactile-maximalism"
  | "ambient-ai"
  | "hyper-local"
  | "cinematic-scroll"
  | "liquid-aurora"
  | "cyber-neon"
  | "solar-glass"
  | "crystal"
  | "violet"
  | "aurora"
  | "ember"
  | "emerald"
  | "porcelain"
  | "bento-violet"
  | "interface-3d"
  | "neumorphism"
  | "hyperrealism"
  | "brutalism";

export type FontPresetId =
  | "jakarta-space"
  | "inter-mono"
  | "outfit"
  | "dm-sans"
  | "poppins"
  | "montserrat"
  | "roboto"
  | "syne"
  | "space-grotesk"
  | "kantumruy-pro";

export type FontScaleId = "compact" | "comfortable" | "large";
export type GlassIntensityId = "subtle" | "liquid" | "ultra";
export type MotionSpeedId = "cinematic" | "balanced" | "reduced";
export type ThemeModePreference = LegacyThemeModePreference;

export type DefaultLandingRoute = "documents" | "spreadsheets" | "presentation" | "bi";
export type TaskViewMode = "list" | "grid";
export type TaskPriorityDefault = "low" | "medium" | "high" | "urgent";
export type DueWindowId = 3 | 7 | 14;

export interface ThemeDefinition {
  id: ThemePreset;
  name: string;
  subtitle: string;
  category: "2026 Modern" | "Atmospheric Glass" | "Tactile & Crisp";
  primaryColor: string;
  accent: string;
  secondaryAccent: string;
  swatches: [string, string, string];
  isLight: boolean;
  isDefaultDark?: boolean;
  isDefaultLight?: boolean;
}

export interface ColorSwatchPreset {
  id: string;
  name: string;
  accent: string;
  secondaryAccent: string;
  note: string;
}

export interface FontPresetDefinition {
  id: FontPresetId;
  name: string;
  category: string;
  headingFamily: string;
  bodyFamily: string;
  fontStack: string;
  headingStack: string;
  previewFont: string;
  sample: string;
}

export interface WorkspacePreferences {
  fontPreset: FontPresetId;
  fontScale: FontScaleId;
  glassIntensity: GlassIntensityId;
  highContrast: boolean;
  ambientOrbs: boolean;
  motionSpeed: MotionSpeedId;
  reducedMotion: boolean;
  displayResolution: DisplayResolutionId;
  customResolution: CustomResolution | null;
  dismissedResolutionKey: string | null;
  sound: SoundSettings;
  defaultLanding: DefaultLandingRoute;
  sidebarCompact: boolean;
  showWelcomeBanner: boolean;
  taskDefaultView: TaskViewMode;
  confirmBeforeDelete: boolean;
  defaultTaskPriority: TaskPriorityDefault;
  dueSoonWindowDays: DueWindowId;
  desktopNotifications: boolean;
}

export const KHMER_FONT_FALLBACK = "'Noto Sans Khmer', 'Kantumruy Pro'" as const;
export const SYSTEM_SANS_TAIL = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif" as const;

export const DEFAULT_THEME_ID: ThemePreset = "generative-ui";
export const DEFAULT_LIGHT_THEME_ID: ThemePreset = "porcelain";

export const ORB_SUPPRESSED_THEMES: ReadonlySet<ThemePreset> = new Set([
  "porcelain",
  "brutalism",
  "neumorphism",
]);

export const THEME_DEFINITIONS: ThemeDefinition[] = [
  {
    id: "generative-ui",
    name: "Generative Canvas",
    subtitle: "Liquid indigo glass canvas with obsidian violet depth (Default)",
    category: "2026 Modern",
    primaryColor: "#1E1136",
    accent: "#6366F1",
    secondaryAccent: "#A855F7",
    swatches: ["#1E1136", "#6366F1", "#A855F7"],
    isLight: false,
    isDefaultDark: true,
  },
  {
    id: "voice-gesture",
    name: "Spatial Glass",
    subtitle: "Zero-glare pitch obsidian glass with crisp ice highlights",
    category: "2026 Modern",
    primaryColor: "#000000",
    accent: "#FFFFFF",
    secondaryAccent: "#38BDF8",
    swatches: ["#000000", "#FFFFFF", "#38BDF8"],
    isLight: false,
  },
  {
    id: "liquid-glass",
    name: "Liquid Glass",
    subtitle: "Translucent sapphire frosted glass with specular light rims",
    category: "Atmospheric Glass",
    primaryColor: "#06111E",
    accent: "#38BDF8",
    secondaryAccent: "#818CF8",
    swatches: ["#06111E", "#38BDF8", "#818CF8"],
    isLight: false,
  },
  {
    id: "bento-2",
    name: "Bento Clarity",
    subtitle: "Structured geometric bento surfaces with cobalt precision",
    category: "Tactile & Crisp",
    primaryColor: "#0A0F1A",
    accent: "#3B82F6",
    secondaryAccent: "#60A5FA",
    swatches: ["#0A0F1A", "#3B82F6", "#60A5FA"],
    isLight: false,
  },
  {
    id: "agentic-ux",
    name: "Terminal HUD",
    subtitle: "Calibrated sage telemetry typography over dark pine obsidian",
    category: "2026 Modern",
    primaryColor: "#040806",
    accent: "#10B981",
    secondaryAccent: "#34D399",
    swatches: ["#040806", "#10B981", "#34D399"],
    isLight: false,
  },
  {
    id: "micro-motion",
    name: "Motion Silk",
    subtitle: "Graphite satin glass with cool alabaster kinetic borders",
    category: "2026 Modern",
    primaryColor: "#0D1117",
    accent: "#E2E8F0",
    secondaryAccent: "#94A3B8",
    swatches: ["#0D1117", "#E2E8F0", "#94A3B8"],
    isLight: false,
  },
  {
    id: "tactile-maximalism",
    name: "Tactile Maximalism",
    subtitle: "Velvet plum studio surfaces with vibrant rose-crimson energy",
    category: "Tactile & Crisp",
    primaryColor: "#160814",
    accent: "#FF5E8E",
    secondaryAccent: "#F43F5E",
    swatches: ["#160814", "#FF5E8E", "#F43F5E"],
    isLight: false,
  },
  {
    id: "ambient-ai",
    name: "Ambient Aura",
    subtitle: "Deep teal mist surface with calm bioluminescent glow",
    category: "Atmospheric Glass",
    primaryColor: "#051314",
    accent: "#2DD4BF",
    secondaryAccent: "#5EEAD4",
    swatches: ["#051314", "#2DD4BF", "#5EEAD4"],
    isLight: false,
  },
  {
    id: "hyper-local",
    name: "Terracotta Earth",
    subtitle: "Warm espresso slate anchored by burnt amber highlights",
    category: "Tactile & Crisp",
    primaryColor: "#1C1009",
    accent: "#E67E22",
    secondaryAccent: "#F59E0B",
    swatches: ["#1C1009", "#E67E22", "#F59E0B"],
    isLight: false,
  },
  {
    id: "cinematic-scroll",
    name: "Cinema Gold",
    subtitle: "Anamorphic noir backdrop with warm champagne gold accents",
    category: "Atmospheric Glass",
    primaryColor: "#0B0907",
    accent: "#D4AF37",
    secondaryAccent: "#FBBF24",
    swatches: ["#0B0907", "#D4AF37", "#FBBF24"],
    isLight: false,
  },
  {
    id: "liquid-aurora",
    name: "Liquid Aurora",
    subtitle: "Polar sky frosted layers blending ice blue and mint borealis",
    category: "Atmospheric Glass",
    primaryColor: "#07131E",
    accent: "#7DD3FC",
    secondaryAccent: "#34D399",
    swatches: ["#07131E", "#7DD3FC", "#34D399"],
    isLight: false,
  },
  {
    id: "cyber-neon",
    name: "Cyber Neon",
    subtitle: "Electric midnight synthwave frame with razor cyan & magenta",
    category: "2026 Modern",
    primaryColor: "#050510",
    accent: "#00F0FF",
    secondaryAccent: "#EC4899",
    swatches: ["#050510", "#00F0FF", "#EC4899"],
    isLight: false,
  },
  {
    id: "solar-glass",
    name: "Solar Glass",
    subtitle: "Sunlit airy glass paper with clean sapphire control chrome",
    category: "Atmospheric Glass",
    primaryColor: "#EFF6FF",
    accent: "#2563EB",
    secondaryAccent: "#0EA5E9",
    swatches: ["#EFF6FF", "#2563EB", "#0EA5E9"],
    isLight: true,
  },
  {
    id: "crystal",
    name: "Obsidian Blue",
    subtitle: "Classic abyssal black glass illuminated by crisp azure blue",
    category: "Atmospheric Glass",
    primaryColor: "#040507",
    accent: "#54C8FF",
    secondaryAccent: "#38BDF8",
    swatches: ["#040507", "#54C8FF", "#38BDF8"],
    isLight: false,
  },
  {
    id: "violet",
    name: "Violet Prism",
    subtitle: "Refracted amethyst shadows paired with soft orchid ink",
    category: "Atmospheric Glass",
    primaryColor: "#0E081A",
    accent: "#C7A6FF",
    secondaryAccent: "#A78BFA",
    swatches: ["#0E081A", "#C7A6FF", "#A78BFA"],
    isLight: false,
  },
  {
    id: "aurora",
    name: "Aurora Teal",
    subtitle: "Oceanic trench glass with luminous cyan-seafoam accents",
    category: "Atmospheric Glass",
    primaryColor: "#041214",
    accent: "#22D3EE",
    secondaryAccent: "#87E2C0",
    swatches: ["#041214", "#22D3EE", "#87E2C0"],
    isLight: false,
  },
  {
    id: "ember",
    name: "Ember Coral",
    subtitle: "Charcoal hearth glass with warm apricot-peach highlights",
    category: "Atmospheric Glass",
    primaryColor: "#160C07",
    accent: "#FFC47A",
    secondaryAccent: "#FB923C",
    swatches: ["#160C07", "#FFC47A", "#FB923C"],
    isLight: false,
  },
  {
    id: "emerald",
    name: "Emerald Glass",
    subtitle: "Deep botanical jade layers with vibrant mint telemetry",
    category: "Atmospheric Glass",
    primaryColor: "#04140E",
    accent: "#67E7AD",
    secondaryAccent: "#10B981",
    swatches: ["#04140E", "#67E7AD", "#10B981"],
    isLight: false,
  },
  {
    id: "porcelain",
    name: "Porcelain Light",
    subtitle: "Daylight architectural studio surface with crisp cobalt ink",
    category: "Tactile & Crisp",
    primaryColor: "#E2E8F0",
    accent: "#4773D8",
    secondaryAccent: "#6366F1",
    swatches: ["#E2E8F0", "#4773D8", "#6366F1"],
    isLight: true,
    isDefaultLight: true,
  },
  {
    id: "bento-violet",
    name: "Bento Violet",
    subtitle: "Modular dark card grid framed by crisp ultraviolet borders",
    category: "Tactile & Crisp",
    primaryColor: "#0F0B1E",
    accent: "#8B5CF6",
    secondaryAccent: "#A78BFA",
    swatches: ["#0F0B1E", "#8B5CF6", "#A78BFA"],
    isLight: false,
  },
  {
    id: "interface-3d",
    name: "Interface 3D",
    subtitle: "Beveled spatial panels with specular cyan depth edges",
    category: "Tactile & Crisp",
    primaryColor: "#071019",
    accent: "#06B6D4",
    secondaryAccent: "#38BDF8",
    swatches: ["#071019", "#06B6D4", "#38BDF8"],
    isLight: false,
  },
  {
    id: "neumorphism",
    name: "Neumorphism",
    subtitle: "Soft extruded clay daylight surfaces without harsh hairlines",
    category: "Tactile & Crisp",
    primaryColor: "#E0E5EC",
    accent: "#6366F1",
    secondaryAccent: "#4F46E5",
    swatches: ["#E0E5EC", "#6366F1", "#4F46E5"],
    isLight: true,
  },
  {
    id: "hyperrealism",
    name: "Hyperrealism Gold",
    subtitle: "Brushed dark bronze hardware with anodized gold highlights",
    category: "Tactile & Crisp",
    primaryColor: "#120F07",
    accent: "#FFDF73",
    secondaryAccent: "#F59E0B",
    swatches: ["#120F07", "#FFDF73", "#F59E0B"],
    isLight: false,
  },
  {
    id: "brutalism",
    name: "Neo-Brutalism",
    subtitle: "Editorial poster paper with bold 3px ink strokes and pop rose",
    category: "Tactile & Crisp",
    primaryColor: "#FBF9F2",
    accent: "#FF3366",
    secondaryAccent: "#2563EB",
    swatches: ["#FBF9F2", "#FF3366", "#2563EB"],
    isLight: true,
  },
];

export const THEME_PRESETS: ThemeDefinition[] = THEME_DEFINITIONS;

export const COLOR_SWATCH_PRESETS: ColorSwatchPreset[] = [
  { id: "indigo-bloom", name: "Indigo Bloom", accent: "#6366F1", secondaryAccent: "#A855F7", note: "Default AI Suite indigo" },
  { id: "ice-blue", name: "Ice Cyan", accent: "#54C8FF", secondaryAccent: "#38BDF8", note: "Crisp glass azure" },
  { id: "cobalt-royal", name: "Cobalt Royal", accent: "#2563EB", secondaryAccent: "#3B82F6", note: "High-contrast royal blue" },
  { id: "electric-violet", name: "Electric Violet", accent: "#8B5CF6", secondaryAccent: "#C084FC", note: "Studio ultraviolet" },
  { id: "emerald-pulse", name: "Emerald Pulse", accent: "#10B981", secondaryAccent: "#34D399", note: "Calm pine emerald" },
  { id: "aurora-teal", name: "Aurora Teal", accent: "#14B8A6", secondaryAccent: "#2DD4BF", note: "Bioluminescent teal" },
  { id: "coral-rose", name: "Coral Rose", accent: "#FF5E8E", secondaryAccent: "#FB7185", note: "Vibrant studio rose" },
  { id: "amber-flare", name: "Amber Flare", accent: "#F59E0B", secondaryAccent: "#FBBF24", note: "Warm golden amber" },
  { id: "crimson-punch", name: "Crimson Punch", accent: "#EF4444", secondaryAccent: "#F87171", note: "Precision crimson" },
  { id: "cyber-aqua", name: "Cyber Aqua", accent: "#06B6D4", secondaryAccent: "#22D3EE", note: "HUD specular cyan" },
  { id: "silver-frost", name: "Silver Frost", accent: "#E2E8F0", secondaryAccent: "#94A3B8", note: "Neutral silver monochrome" },
  { id: "champagne-gold", name: "Champagne Gold", accent: "#D4AF37", secondaryAccent: "#FFDF73", note: "Editorial warm gold" },
];

export const FONT_PRESETS: FontPresetDefinition[] = [
  {
    id: "jakarta-space",
    name: "Plus Jakarta & Space Grotesk",
    category: "AI Suite Default",
    headingFamily: "'Space Grotesk'",
    bodyFamily: "'Plus Jakarta Sans'",
    fontStack: `'Plus Jakarta Sans', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    headingStack: `'Space Grotesk', 'Plus Jakarta Sans', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    previewFont: `'Plus Jakarta Sans', ${KHMER_FONT_FALLBACK}, sans-serif`,
    sample: "Sharp workspace hierarchy — ភាសាខ្មែរ",
  },
  {
    id: "inter-mono",
    name: "Inter & JetBrains Mono",
    category: "Technical Precision",
    headingFamily: "'Inter'",
    bodyFamily: "'Inter'",
    fontStack: `'Inter', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    headingStack: `'Inter', 'JetBrains Mono', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    previewFont: `'Inter', ${KHMER_FONT_FALLBACK}, sans-serif`,
    sample: "Clean tables & BI metrics — ទិន្នន័យ",
  },
  {
    id: "outfit",
    name: "Outfit Geometric",
    category: "Modern Product",
    headingFamily: "'Outfit'",
    bodyFamily: "'Outfit'",
    fontStack: `'Outfit', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    headingStack: `'Outfit', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    previewFont: `'Outfit', ${KHMER_FONT_FALLBACK}, sans-serif`,
    sample: "Balanced geometric rhythm — ឯកសារ",
  },
  {
    id: "dm-sans",
    name: "DM Sans",
    category: "Editorial UI",
    headingFamily: "'DM Sans'",
    bodyFamily: "'DM Sans'",
    fontStack: `'DM Sans', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    headingStack: `'DM Sans', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    previewFont: `'DM Sans', ${KHMER_FONT_FALLBACK}, sans-serif`,
    sample: "Readable low-glare prose — អត្ថបទ",
  },
  {
    id: "poppins",
    name: "Poppins Humanist",
    category: "Friendly Studio",
    headingFamily: "'Poppins'",
    bodyFamily: "'Poppins'",
    fontStack: `'Poppins', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    headingStack: `'Poppins', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    previewFont: `'Poppins', ${KHMER_FONT_FALLBACK}, sans-serif`,
    sample: "Warm circular headings — គម្រោង",
  },
  {
    id: "montserrat",
    name: "Montserrat",
    category: "Presentation Display",
    headingFamily: "'Montserrat'",
    bodyFamily: "'Montserrat'",
    fontStack: `'Montserrat', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    headingStack: `'Montserrat', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    previewFont: `'Montserrat', ${KHMER_FONT_FALLBACK}, sans-serif`,
    sample: "Structured executive decks — បទបង្ហាញ",
  },
  {
    id: "roboto",
    name: "Roboto Neo-Grotesk",
    category: "Dense Grids",
    headingFamily: "'Roboto'",
    bodyFamily: "'Roboto'",
    fontStack: `'Roboto', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    headingStack: `'Roboto', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    previewFont: `'Roboto', ${KHMER_FONT_FALLBACK}, sans-serif`,
    sample: "Crisp spreadsheet cells — តារាងទិន្នន័យ",
  },
  {
    id: "syne",
    name: "Syne Editorial",
    category: "Expressive Headings",
    headingFamily: "'Syne'",
    bodyFamily: "'Plus Jakarta Sans'",
    fontStack: `'Plus Jakarta Sans', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    headingStack: `'Syne', 'Plus Jakarta Sans', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    previewFont: `'Syne', ${KHMER_FONT_FALLBACK}, sans-serif`,
    sample: "Distinctive title presence — ចំណងជើង",
  },
  {
    id: "space-grotesk",
    name: "Space Grotesk Mono-Accent",
    category: "Architectural",
    headingFamily: "'Space Grotesk'",
    bodyFamily: "'Space Grotesk'",
    fontStack: `'Space Grotesk', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    headingStack: `'Space Grotesk', ${KHMER_FONT_FALLBACK}, ${SYSTEM_SANS_TAIL}`,
    previewFont: `'Space Grotesk', ${KHMER_FONT_FALLBACK}, sans-serif`,
    sample: "Technical command feel — ប្រព័ន្ធ",
  },
  {
    id: "kantumruy-pro",
    name: "Kantumruy Pro (Khmer Lead)",
    category: "Khmer Native First",
    headingFamily: "'Kantumruy Pro'",
    bodyFamily: "'Kantumruy Pro'",
    fontStack: `'Kantumruy Pro', 'Noto Sans Khmer', 'Plus Jakarta Sans', ${SYSTEM_SANS_TAIL}`,
    headingStack: `'Kantumruy Pro', 'Noto Sans Khmer', 'Space Grotesk', ${SYSTEM_SANS_TAIL}`,
    previewFont: `'Kantumruy Pro', 'Noto Sans Khmer', sans-serif`,
    sample: "ការិយាល័យ AI ឆ្លាតវៃ — Office Suite",
  },
];

export const DEFAULT_WORKSPACE_PREFERENCES: WorkspacePreferences = {
  fontPreset: "jakarta-space",
  fontScale: "comfortable",
  glassIntensity: "liquid",
  highContrast: false,
  ambientOrbs: true,
  motionSpeed: "cinematic",
  reducedMotion: false,
  displayResolution: DEFAULT_DISPLAY_RESOLUTION,
  customResolution: null,
  dismissedResolutionKey: null,
  sound: DEFAULT_SOUND_SETTINGS,
  defaultLanding: "documents",
  sidebarCompact: false,
  showWelcomeBanner: true,
  taskDefaultView: "list",
  confirmBeforeDelete: true,
  defaultTaskPriority: "medium",
  dueSoonWindowDays: 7,
  desktopNotifications: false,
};

const STORAGE_THEME_KEY = "pm-theme-preference-v2";
const STORAGE_SETTINGS_KEY = "pm-workspace-settings-v1";
const LEGACY_THEME_KEY = "pm-ui-theme";
const LEGACY_ACCENT_KEY = "pm-ui-custom-accent";
const SETTINGS_ENDPOINT = "/api/ui-layout/__user_settings__";
let inFlightSettingsFetchFn: typeof fetch | null = null;
let inFlightSettingsPromise: Promise<unknown> | null = null;

const THEME_BY_ID = new Map<ThemePreset, ThemeDefinition>(
  THEME_DEFINITIONS.map((item) => [item.id, item]),
);
const FONT_BY_ID = new Map<FontPresetId, FontPresetDefinition>(
  FONT_PRESETS.map((item) => [item.id, item]),
);

const LEGACY_THEME_ALIAS_MAP: Record<string, ThemePreset> = {
  obsidian: "crystal",
  prism: "violet",
  juniper: "emerald",
};

interface InternalThemeState {
  theme: ThemePreset;
  primaryColor: string;
  accent: string;
  hasCustomPrimary: boolean;
  hasCustomSecondary: boolean;
  themeColors: ThemeColorOverridesMap;
}

export interface ThemeProviderProps {
  children: ReactNode;
  initialTheme?: ThemePreset;
  initialThemeMode?: ThemeModePreference;
  apiHeaders?: Record<string, string> | (() => Record<string, string>);
  isAuthenticated?: boolean;
  disableServerSync?: boolean;
}

export interface ThemeContextValue {
  theme: ThemePreset;
  preset: ThemePreset;
  presetName: string;
  presetMeta: ThemeDefinition;
  themeMode: ThemeModePreference;
  resolvedThemeMode: "dark" | "light";
  primaryColor: string;
  secondaryColor: string;
  accent: string;
  hasCustomPrimary: boolean;
  hasCustomSecondary: boolean;
  hasCustomAccent: boolean;
  effectiveIsLight: boolean;
  isLightTheme: boolean;
  themeColors: ThemeColorOverridesMap;
  preferences: WorkspacePreferences;
  fontPreset: FontPresetId;
  fontScale: FontScaleId;
  glassIntensity: GlassIntensityId;
  highContrast: boolean;
  ambientOrbs: boolean;
  motionSpeed: MotionSpeedId;
  reducedMotion: boolean;
  displayResolution: DisplayResolutionId;
  customResolution: CustomResolution | null;
  dismissedResolutionKey: string | null;
  sound: SoundSettings;
  detectedDisplay: DetectedDisplay;
  resolutionRecommendation: ResolutionRecommendation | null;
  serverSynced: boolean;
  setTheme: (next: ThemePreset) => void;
  setPreset: (next: ThemePreset) => void;
  setThemeMode: (mode: ThemeModePreference) => void;
  setCustomPrimary: (hex: string) => boolean;
  setPrimaryColor: (hex: string) => boolean;
  setCustomSecondary: (hex: string) => boolean;
  setCustomAccent: (hex: string) => boolean;
  setAccent: (hex: string) => boolean;
  resetPrimary: () => void;
  resetSecondary: () => void;
  resetAccent: () => void;
  resetThemeColors: () => void;
  resetTheme: () => void;
  setFontPreset: (next: FontPresetId) => void;
  setFontScale: (next: FontScaleId) => void;
  setGlassIntensity: (next: GlassIntensityId) => void;
  setHighContrast: (next: boolean) => void;
  setAmbientOrbs: (next: boolean) => void;
  setMotionSpeed: (next: MotionSpeedId) => void;
  setReducedMotion: (next: boolean) => void;
  setDisplayResolution: (
    next: DisplayResolutionId,
    custom?: CustomResolution | null,
  ) => void;
  applyRecommendedResolution: () => void;
  dismissResolutionBanner: () => void;
  resetDisplayResolution: () => void;
  updateSoundSettings: (patch: Partial<SoundSettings>) => void;
  updateSoundEvent: (eventId: SoundEventId, patch: Partial<SoundEventSetting>) => void;
  applySoundPack: (pack: SoundProfilePackId) => void;
  resetSoundSettings: () => void;
  toggleMuteSounds: () => void;
  updatePreferences: (patch: Partial<WorkspacePreferences>) => void;
  resetAllPreferences: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function isHexColor(value: string): boolean {
  return /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(String(value || "").trim());
}

export function normalizeHexColor(value: string): string | null {
  const raw = String(value || "").trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    return `#${raw.toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw
      .split("")
      .map((ch) => ch + ch)
      .join("")
      .toUpperCase()}`;
  }
  return null;
}

function canonicalThemeId(raw: unknown): ThemePreset {
  if (typeof raw !== "string") return DEFAULT_THEME_ID;
  const trimmed = raw.trim();
  const mapped = LEGACY_THEME_ALIAS_MAP[trimmed] ?? trimmed;
  if (THEME_BY_ID.has(mapped as ThemePreset)) {
    return mapped as ThemePreset;
  }
  return DEFAULT_THEME_ID;
}

function safeStorageGet(key: string): string | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

function safeStorageRemove(key: string): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage errors.
  }
}

function sanitizeThemeColorsMap(raw: unknown): ThemeColorOverridesMap {
  if (!raw || typeof raw !== "object") return {};
  const result: ThemeColorOverridesMap = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const id = canonicalThemeId(key);
    if (!THEME_BY_ID.has(id) || id !== (LEGACY_THEME_ALIAS_MAP[key] ?? key)) {
      continue;
    }
    if (!val || typeof val !== "object") continue;
    const entry = val as { primary?: unknown; secondary?: unknown };
    const primary = typeof entry.primary === "string" ? normalizeHexColor(entry.primary) : null;
    const secondary = typeof entry.secondary === "string" ? normalizeHexColor(entry.secondary) : null;
    if (primary || secondary) {
      result[id] = {
        ...(primary ? { primary } : {}),
        ...(secondary ? { secondary } : {}),
      };
    }
  }
  return result;
}

function buildStateForTheme(
  themeId: ThemePreset,
  themeColors: ThemeColorOverridesMap,
): InternalThemeState {
  const def = THEME_BY_ID.get(themeId) ?? THEME_BY_ID.get(DEFAULT_THEME_ID)!;
  const override = themeColors[themeId];
  const hasCustomPrimary = Boolean(override?.primary);
  const hasCustomSecondary = Boolean(override?.secondary);
  return {
    theme: def.id,
    primaryColor: override?.primary ?? def.primaryColor,
    accent: override?.secondary ?? def.accent,
    hasCustomPrimary,
    hasCustomSecondary,
    themeColors,
  };
}

function sanitizePreferences(raw: unknown): WorkspacePreferences {
  if (!raw || typeof raw !== "object") {
    return {
      ...DEFAULT_WORKSPACE_PREFERENCES,
      sound: sanitizeSoundSettings(DEFAULT_SOUND_SETTINGS),
    };
  }
  const c = raw as Partial<WorkspacePreferences>;
  const fontPreset =
    c.fontPreset && FONT_BY_ID.has(c.fontPreset)
      ? c.fontPreset
      : DEFAULT_WORKSPACE_PREFERENCES.fontPreset;
  const fontScale: FontScaleId =
    c.fontScale === "compact" || c.fontScale === "comfortable" || c.fontScale === "large"
      ? c.fontScale
      : DEFAULT_WORKSPACE_PREFERENCES.fontScale;
  const glassIntensity: GlassIntensityId =
    c.glassIntensity === "subtle" ||
    c.glassIntensity === "liquid" ||
    c.glassIntensity === "ultra"
      ? c.glassIntensity
      : DEFAULT_WORKSPACE_PREFERENCES.glassIntensity;

  const reducedMotionFlag =
    typeof c.reducedMotion === "boolean"
      ? c.reducedMotion
      : c.motionSpeed === "reduced"
        ? true
        : DEFAULT_WORKSPACE_PREFERENCES.reducedMotion;

  const motionSpeed: MotionSpeedId =
    c.motionSpeed === "cinematic" ||
    c.motionSpeed === "balanced" ||
    c.motionSpeed === "reduced"
      ? c.motionSpeed
      : reducedMotionFlag
        ? "reduced"
        : DEFAULT_WORKSPACE_PREFERENCES.motionSpeed;

  const validResIds = new Set<string>([
    ...DISPLAY_RESOLUTION_PROFILES.map((p) => p.id),
    "custom",
  ]);
  const customResolution = sanitizeCustomResolution(c.customResolution);
  const displayResolution: DisplayResolutionId =
    c.displayResolution && validResIds.has(c.displayResolution)
      ? c.displayResolution === "custom" && !customResolution
        ? DEFAULT_DISPLAY_RESOLUTION
        : c.displayResolution
      : DEFAULT_WORKSPACE_PREFERENCES.displayResolution;

  const defaultLanding: DefaultLandingRoute =
    c.defaultLanding === "documents" ||
    c.defaultLanding === "spreadsheets" ||
    c.defaultLanding === "presentation" ||
    c.defaultLanding === "bi"
      ? c.defaultLanding
      : DEFAULT_WORKSPACE_PREFERENCES.defaultLanding;

  const taskDefaultView: TaskViewMode =
    c.taskDefaultView === "list" || c.taskDefaultView === "grid"
      ? c.taskDefaultView
      : DEFAULT_WORKSPACE_PREFERENCES.taskDefaultView;

  const defaultTaskPriority: TaskPriorityDefault =
    c.defaultTaskPriority === "low" ||
    c.defaultTaskPriority === "medium" ||
    c.defaultTaskPriority === "high" ||
    c.defaultTaskPriority === "urgent"
      ? c.defaultTaskPriority
      : DEFAULT_WORKSPACE_PREFERENCES.defaultTaskPriority;

  const dueSoonWindowDays: DueWindowId =
    c.dueSoonWindowDays === 3 ||
    c.dueSoonWindowDays === 7 ||
    c.dueSoonWindowDays === 14
      ? c.dueSoonWindowDays
      : DEFAULT_WORKSPACE_PREFERENCES.dueSoonWindowDays;

  return {
    fontPreset,
    fontScale,
    glassIntensity,
    highContrast:
      typeof c.highContrast === "boolean"
        ? c.highContrast
        : DEFAULT_WORKSPACE_PREFERENCES.highContrast,
    ambientOrbs:
      typeof c.ambientOrbs === "boolean"
        ? c.ambientOrbs
        : DEFAULT_WORKSPACE_PREFERENCES.ambientOrbs,
    motionSpeed,
    reducedMotion: motionSpeed === "reduced" || reducedMotionFlag,
    displayResolution,
    customResolution,
    dismissedResolutionKey:
      typeof c.dismissedResolutionKey === "string"
        ? c.dismissedResolutionKey
        : null,
    sound: sanitizeSoundSettings(c.sound),
    defaultLanding,
    sidebarCompact:
      typeof c.sidebarCompact === "boolean"
        ? c.sidebarCompact
        : DEFAULT_WORKSPACE_PREFERENCES.sidebarCompact,
    showWelcomeBanner:
      typeof c.showWelcomeBanner === "boolean"
        ? c.showWelcomeBanner
        : DEFAULT_WORKSPACE_PREFERENCES.showWelcomeBanner,
    taskDefaultView,
    confirmBeforeDelete:
      typeof c.confirmBeforeDelete === "boolean"
        ? c.confirmBeforeDelete
        : DEFAULT_WORKSPACE_PREFERENCES.confirmBeforeDelete,
    defaultTaskPriority,
    dueSoonWindowDays,
    desktopNotifications:
      typeof c.desktopNotifications === "boolean"
        ? c.desktopNotifications
        : DEFAULT_WORKSPACE_PREFERENCES.desktopNotifications,
  };
}

function hydrateThemeStateFromPayload(
  rawThemePayload: unknown,
  fallbackTheme: ThemePreset,
): InternalThemeState {
  if (!rawThemePayload || typeof rawThemePayload !== "object") {
    return buildStateForTheme(fallbackTheme, {});
  }
  const p = rawThemePayload as {
    theme?: unknown;
    preset?: unknown;
    primaryColor?: unknown;
    accent?: unknown;
    secondaryColor?: unknown;
    hasCustomPrimary?: unknown;
    hasCustomSecondary?: unknown;
    hasCustomAccent?: unknown;
    themeColors?: unknown;
  };
  const themeId = canonicalThemeId(p.theme ?? p.preset ?? fallbackTheme);
  const def = THEME_BY_ID.get(themeId) ?? THEME_BY_ID.get(DEFAULT_THEME_ID)!;
  const themeColors = sanitizeThemeColorsMap(p.themeColors);

  const explicitPrimary =
    typeof p.primaryColor === "string" ? normalizeHexColor(p.primaryColor) : null;
  if (
    explicitPrimary &&
    (p.hasCustomPrimary === true ||
      (p.hasCustomPrimary !== false && explicitPrimary !== def.primaryColor))
  ) {
    themeColors[themeId] = {
      ...themeColors[themeId],
      primary: explicitPrimary,
    };
  }

  const explicitAccentRaw =
    typeof p.secondaryColor === "string"
      ? p.secondaryColor
      : typeof p.accent === "string"
        ? p.accent
        : null;
  const explicitAccent = explicitAccentRaw ? normalizeHexColor(explicitAccentRaw) : null;
  if (
    explicitAccent &&
    (p.hasCustomSecondary === true ||
      p.hasCustomAccent === true ||
      (p.hasCustomSecondary !== false &&
        p.hasCustomAccent !== false &&
        explicitAccent !== def.accent))
  ) {
    themeColors[themeId] = {
      ...themeColors[themeId],
      secondary: explicitAccent,
    };
  }

  return buildStateForTheme(themeId, themeColors);
}

function loadInitialThemeState(
  initialTheme?: ThemePreset,
  initialThemeMode?: ThemeModePreference,
): InternalThemeState {
  const storedRaw = safeStorageGet(STORAGE_THEME_KEY);
  if (storedRaw) {
    try {
      const parsed = JSON.parse(storedRaw);
      return hydrateThemeStateFromPayload(parsed, initialTheme ?? DEFAULT_THEME_ID);
    } catch {
      // Fall through to legacy keys
    }
  }

  const legacyThemeRaw = safeStorageGet(LEGACY_THEME_KEY);
  const legacyAccentRaw = safeStorageGet(LEGACY_ACCENT_KEY);
  if (legacyThemeRaw || legacyAccentRaw) {
    const themeId = canonicalThemeId(legacyThemeRaw ?? initialTheme ?? DEFAULT_THEME_ID);
    const themeColors: ThemeColorOverridesMap = {};
    const normAccent = legacyAccentRaw ? normalizeHexColor(legacyAccentRaw) : null;
    if (normAccent) {
      themeColors[themeId] = { secondary: normAccent };
    }
    return buildStateForTheme(themeId, themeColors);
  }

  const storedLegacyPref = safeStorageGet(THEME_STORAGE_KEY);
  const mode =
    initialThemeMode ??
    (storedLegacyPref === "light" ||
    storedLegacyPref === "dark" ||
    storedLegacyPref === "system"
      ? storedLegacyPref
      : null);
  if (!initialTheme && mode) {
    const resolved = resolveLegacyThemeMode(mode);
    if (resolved === "light") {
      return buildStateForTheme(DEFAULT_LIGHT_THEME_ID, {});
    }
  }

  return buildStateForTheme(initialTheme ?? DEFAULT_THEME_ID, {});
}

function loadInitialPreferences(): WorkspacePreferences {
  const storedRaw = safeStorageGet(STORAGE_SETTINGS_KEY);
  if (storedRaw) {
    try {
      return sanitizePreferences(JSON.parse(storedRaw));
    } catch {
      return sanitizePreferences(null);
    }
  }
  return sanitizePreferences(null);
}

function loadInitialThemeMode(
  initialThemeMode: ThemeModePreference | undefined,
  initialIsLight: boolean,
): ThemeModePreference {
  if (initialThemeMode) return initialThemeMode;
  const legacyPref = safeStorageGet(THEME_STORAGE_KEY);
  if (legacyPref === "light" || legacyPref === "dark" || legacyPref === "system") {
    return legacyPref;
  }
  return initialIsLight ? "light" : "dark";
}

function resolveApiHeaders(
  apiHeaders?: Record<string, string> | (() => Record<string, string>),
): Record<string, string> {
  if (!apiHeaders) return {};
  return typeof apiHeaders === "function" ? apiHeaders() : { ...apiHeaders };
}

function parseHexRgbList(hex: string): string {
  const norm = normalizeHexColor(hex) ?? "#6366F1";
  const n = Number.parseInt(norm.slice(1), 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

export function getKhmerTypographyVars(fontPreset: FontPresetId): {
  bodyFont: string;
  headingFont: string;
  khmerLineHeight: string;
  khmerHeadingLineHeight: string;
  khmerLetterSpacing: string;
} {
  const font = FONT_BY_ID.get(fontPreset) ?? FONT_BY_ID.get("jakarta-space")!;
  return {
    bodyFont: font.fontStack,
    headingFont: font.headingStack,
    khmerLineHeight: "1.8",
    khmerHeadingLineHeight: "1.65",
    khmerLetterSpacing: "0",
  };
}

export function ThemeProvider({
  children,
  initialTheme,
  initialThemeMode,
  apiHeaders,
  isAuthenticated,
  disableServerSync = false,
}: ThemeProviderProps) {
  const [themeState, setThemeState] = useState<InternalThemeState>(() =>
    loadInitialThemeState(initialTheme, initialThemeMode),
  );
  const [preferences, setPreferences] = useState<WorkspacePreferences>(() =>
    loadInitialPreferences(),
  );
  const [themeMode, setThemeModeState] = useState<ThemeModePreference>(() => {
    const initial = loadInitialThemeState(initialTheme, initialThemeMode);
    const initialLight = isLightColor(initial.primaryColor);
    return loadInitialThemeMode(initialThemeMode, initialLight);
  });
  const [serverSynced, setServerSynced] = useState(false);
  const [detectedDisplay, setDetectedDisplay] = useState<DetectedDisplay>(() =>
    detectScreenResolution(),
  );

  const initialDef =
    THEME_BY_ID.get(themeState.theme) ?? THEME_BY_ID.get(DEFAULT_THEME_ID)!;
  const lastDarkThemeRef = useRef<ThemePreset>(
    initialDef.isLight ? DEFAULT_THEME_ID : initialDef.id,
  );
  const lastLightThemeRef = useRef<ThemePreset>(
    initialDef.isLight ? initialDef.id : DEFAULT_LIGHT_THEME_ID,
  );

  const userMutatedRef = useRef(false);
  const skipNextSaveRef = useRef(false);
  const apiHeadersRef = useRef(apiHeaders);
  apiHeadersRef.current = apiHeaders;

  const presetMeta = useMemo(
    () => THEME_BY_ID.get(themeState.theme) ?? THEME_BY_ID.get(DEFAULT_THEME_ID)!,
    [themeState.theme],
  );

  const effectiveIsLight = useMemo(
    () =>
      themeState.hasCustomPrimary
        ? isLightColor(themeState.primaryColor)
        : Boolean(presetMeta.isLight),
    [presetMeta.isLight, themeState.hasCustomPrimary, themeState.primaryColor],
  );

  // Remember the most recent dark/light preset for smooth Light/Dark/System switching
  useEffect(() => {
    if (presetMeta.isLight) {
      lastLightThemeRef.current = presetMeta.id;
    } else {
      lastDarkThemeRef.current = presetMeta.id;
    }
  }, [presetMeta]);

  // Listen to OS screen resize to keep DetectedDisplay fresh
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
      return;
    }
    const onResize = () => setDetectedDisplay(detectScreenResolution());
    window.addEventListener("resize", onResize, { passive: true });
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Listen to OS prefers-color-scheme changes when themeMode === "system"
  useEffect(() => {
    if (
      themeMode !== "system" ||
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mql = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = (event?: MediaQueryListEvent) => {
      const targetIsDark =
        typeof event?.matches === "boolean" ? event.matches : mql.matches;
      setThemeState((prev) => {
        const curDef = THEME_BY_ID.get(prev.theme) ?? THEME_BY_ID.get(DEFAULT_THEME_ID)!;
        if (targetIsDark && curDef.isLight) {
          return buildStateForTheme(lastDarkThemeRef.current, prev.themeColors);
        }
        if (!targetIsDark && !curDef.isLight) {
          return buildStateForTheme(lastLightThemeRef.current, prev.themeColors);
        }
        return prev;
      });
    };
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", handleChange);
      return () => mql.removeEventListener("change", handleChange);
    }
    return undefined;
  }, [themeMode]);

  // Synchronize all DOM data attributes and CSS custom properties before paint
  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const motionMode: MotionSpeedId =
      preferences.reducedMotion || preferences.motionSpeed === "reduced"
        ? "reduced"
        : preferences.motionSpeed;

    // 1. Core AI Office Suite + PM AI Suite DOM attributes
    root.setAttribute("data-theme", effectiveIsLight ? "light" : "dark");
    root.style.colorScheme = effectiveIsLight ? "light" : "dark";
    root.classList.toggle("dark", !effectiveIsLight);

    root.dataset.pmTheme = themeState.theme;
    root.dataset.pmPolarity = effectiveIsLight ? "light" : "dark";
    root.dataset.pmCustomPrimary = themeState.hasCustomPrimary ? "true" : "false";
    root.dataset.pmCustomSecondary = themeState.hasCustomSecondary ? "true" : "false";
    root.dataset.pmFont = preferences.fontPreset;
    root.dataset.pmScale = preferences.fontScale;
    root.dataset.pmGlass = preferences.glassIntensity;
    root.dataset.pmContrast = preferences.highContrast ? "high" : "standard";
    root.dataset.highContrast = preferences.highContrast ? "true" : "false";
    root.dataset.pmOrbs =
      preferences.ambientOrbs && !ORB_SUPPRESSED_THEMES.has(themeState.theme)
        ? "on"
        : "off";
    root.dataset.pmMotion = motionMode;
    root.dataset.reducedMotion = motionMode === "reduced" ? "true" : "false";
    root.dataset.pmResolution = preferences.displayResolution;

    // 2. Khmer-preserving font stacks (and on-demand self-hosted font loading)
    void ensureFontPresetLoaded(preferences.fontPreset);
    const typo = getKhmerTypographyVars(preferences.fontPreset);
    root.style.setProperty("--pm-font-body", typo.bodyFont);
    root.style.setProperty("--pm-font-sans", typo.bodyFont);
    root.style.setProperty("--pm-font-heading", typo.headingFont);
    root.style.setProperty("--pm-font-mono", "'JetBrains Mono', 'Noto Sans Khmer', ui-monospace, monospace");
    root.style.setProperty("--pm-khmer-line-height", typo.khmerLineHeight);
    root.style.setProperty("--pm-khmer-heading-line-height", typo.khmerHeadingLineHeight);
    root.style.setProperty("--pm-khmer-letter-spacing", typo.khmerLetterSpacing);

    // 3. Resolution scale CSS variables
    const resProfile = getResolutionProfile(
      preferences.displayResolution,
      preferences.customResolution,
    );
    root.style.setProperty("--pm-shell-max-width", resProfile.shellMaxWidth);
    root.style.setProperty("--pm-page-pad", resProfile.pagePad);
    root.style.setProperty("--pm-topbar-pad", resProfile.topbarPad);
    root.style.setProperty("--pm-ui-scale", String(resProfile.scale));

    // 4. Primary / Secondary Dual-Color Engine
    let effectiveSurfaceHex = presetMeta.primaryColor;
    if (themeState.hasCustomPrimary) {
      const derivedPrimary = derivePrimaryTokens(
        themeState.primaryColor,
        themeState.theme,
        preferences.glassIntensity,
        preferences.highContrast,
      );
      effectiveSurfaceHex = derivedPrimary.effectiveSurfaceHex;
      for (const [varName, value] of Object.entries(derivedPrimary.cssVars)) {
        if (varName === "color-scheme") {
          root.style.colorScheme = value;
        } else {
          root.style.setProperty(varName, value);
        }
      }
    } else {
      for (const varName of CUSTOM_PRIMARY_CSS_VARS) {
        root.style.removeProperty(varName);
      }
      // Compute surface luminance proxy for secondary readability check
      const approxPrimary = derivePrimaryTokens(
        presetMeta.primaryColor,
        themeState.theme,
        preferences.glassIntensity,
        preferences.highContrast,
      );
      effectiveSurfaceHex = approxPrimary.effectiveSurfaceHex;
    }

    if (themeState.hasCustomSecondary) {
      const normSecondary = normalizeHexColor(themeState.accent) ?? presetMeta.accent;
      const readableText = ensureReadableAccentOnSurface(
        normSecondary,
        effectiveSurfaceHex,
        effectiveIsLight,
      );
      root.style.setProperty("--pm-accent", normSecondary);
      root.style.setProperty("--pm-accent-rgb", parseHexRgbList(normSecondary));
      root.style.setProperty("--pm-accent-2", presetMeta.secondaryAccent);
      root.style.setProperty(
        "--pm-accent-2-rgb",
        parseHexRgbList(presetMeta.secondaryAccent),
      );
      root.style.setProperty("--pm-accent-ink", pickReadableInk(normSecondary));
      root.style.setProperty("--pm-accent-text", readableText);

      const derivedSecondary = deriveSecondaryTokens(
        normSecondary,
        effectiveSurfaceHex,
        effectiveIsLight,
        themeState.theme,
        presetMeta.secondaryAccent,
      );
      for (const [varName, value] of Object.entries(derivedSecondary)) {
        root.style.setProperty(varName, value);
      }
    } else {
      for (const varName of CUSTOM_SECONDARY_CSS_VARS) {
        root.style.removeProperty(varName);
      }
      root.style.removeProperty("--pm-accent");
      root.style.removeProperty("--pm-accent-rgb");
      root.style.removeProperty("--pm-accent-2");
      root.style.removeProperty("--pm-accent-2-rgb");
      root.style.removeProperty("--pm-accent-ink");
      root.style.removeProperty("--pm-accent-text");
    }

    // 5. Sound engine sync
    syncSoundSettings(preferences.sound, motionMode);
  }, [effectiveIsLight, preferences, presetMeta, themeState]);

  // Persist locally on changes
  useEffect(() => {
    safeStorageSet(
      STORAGE_THEME_KEY,
      JSON.stringify({
        theme: themeState.theme,
        primaryColor: themeState.primaryColor,
        accent: themeState.accent,
        hasCustomPrimary: themeState.hasCustomPrimary,
        hasCustomSecondary: themeState.hasCustomSecondary,
        themeColors: themeState.themeColors,
      }),
    );
    safeStorageSet(STORAGE_SETTINGS_KEY, JSON.stringify(preferences));
  }, [preferences, themeState]);

  // Hydrate once from `/api/ui-layout/__user_settings__`
  useEffect(() => {
    if (disableServerSync || typeof fetch !== "function") return;
    let active = true;

    const loadFromServer = async () => {
      try {
        const currentFetch = fetch;
        if (!inFlightSettingsPromise || inFlightSettingsFetchFn !== currentFetch) {
          inFlightSettingsFetchFn = currentFetch;
          inFlightSettingsPromise = currentFetch(SETTINGS_ENDPOINT, {
            method: "GET",
            credentials: "include",
            headers: resolveApiHeaders(apiHeadersRef.current),
          })
            .then(async (res) => {
              if (!res.ok) return null;
              return (await res.json()) as unknown;
            })
            .catch(() => null)
            .finally(() => {
              if (inFlightSettingsFetchFn === currentFetch) {
                inFlightSettingsPromise = null;
              }
            });
        }
        const rawBody = await inFlightSettingsPromise;
        if (!rawBody || !active) return;
        const body = rawBody as {
          layout?: {
            elements?: Array<{
              id?: string;
              style?: {
                themeState?: unknown;
                preferences?: unknown;
              };
            }>;
          } | null;
        };
        const style = body?.layout?.elements?.[0]?.style;
        if (!style || !active || userMutatedRef.current) {
          if (active) setServerSynced(true);
          return;
        }
        skipNextSaveRef.current = true;
        if (style.themeState) {
          setThemeState((prev) =>
            hydrateThemeStateFromPayload(style.themeState, prev.theme),
          );
        }
        if (style.preferences) {
          setPreferences(sanitizePreferences(style.preferences));
        }
        setServerSynced(true);
      } catch {
        // Offline / unauthenticated fallback stays silent and preserves localStorage.
      }
    };

    void loadFromServer();
    return () => {
      active = false;
    };
  }, [disableServerSync, isAuthenticated]);

  // Debounced server PUT strictly after explicit user mutations
  useEffect(() => {
    if (disableServerSync || typeof fetch !== "function") return;
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    if (!userMutatedRef.current) return;

    const timer = setTimeout(() => {
      const payload = {
        is_locked: false,
        elements: [
          {
            id: "workspace-preferences-v1",
            type: "settings",
            style: {
              themeState: {
                theme: themeState.theme,
                primaryColor: themeState.primaryColor,
                accent: themeState.accent,
                hasCustomPrimary: themeState.hasCustomPrimary,
                hasCustomSecondary: themeState.hasCustomSecondary,
                themeColors: themeState.themeColors,
              },
              preferences,
            },
          },
        ],
      };

      void fetch(SETTINGS_ENDPOINT, {
        method: "PUT",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...resolveApiHeaders(apiHeadersRef.current),
        },
        body: JSON.stringify(payload),
      }).catch(() => {
        // Local persistence already captured; ignore transient network failure.
      });
    }, 350);

    return () => clearTimeout(timer);
  }, [disableServerSync, preferences, themeState]);

  const markMutated = useCallback(() => {
    userMutatedRef.current = true;
  }, []);

  const setTheme = useCallback(
    (next: ThemePreset) => {
      markMutated();
      const canonical = canonicalThemeId(next);
      setThemeState((prev) => buildStateForTheme(canonical, prev.themeColors));
      const def = THEME_BY_ID.get(canonical);
      if (def) {
        const nextMode: "light" | "dark" = def.isLight ? "light" : "dark";
        setThemeModeState(nextMode);
        safeStorageSet(THEME_STORAGE_KEY, nextMode);
      }
    },
    [markMutated],
  );

  const setThemeMode = useCallback(
    (mode: ThemeModePreference) => {
      markMutated();
      setThemeModeState(mode);
      safeStorageSet(THEME_STORAGE_KEY, mode);
      const targetResolved = resolveLegacyThemeMode(mode);
      setThemeState((prev) => {
        const curDef = THEME_BY_ID.get(prev.theme) ?? THEME_BY_ID.get(DEFAULT_THEME_ID)!;
        if (targetResolved === "light" && !curDef.isLight) {
          return buildStateForTheme(lastLightThemeRef.current, prev.themeColors);
        }
        if (targetResolved === "dark" && curDef.isLight) {
          return buildStateForTheme(lastDarkThemeRef.current, prev.themeColors);
        }
        return prev;
      });
    },
    [markMutated],
  );

  const setCustomPrimary = useCallback(
    (hex: string): boolean => {
      const norm = normalizeHexColor(hex);
      if (!norm) return false;
      markMutated();
      setThemeState((prev) => {
        const nextColors: ThemeColorOverridesMap = {
          ...prev.themeColors,
          [prev.theme]: {
            ...prev.themeColors[prev.theme],
            primary: norm,
          },
        };
        return buildStateForTheme(prev.theme, nextColors);
      });
      return true;
    },
    [markMutated],
  );

  const setCustomSecondary = useCallback(
    (hex: string): boolean => {
      const norm = normalizeHexColor(hex);
      if (!norm) return false;
      markMutated();
      setThemeState((prev) => {
        const nextColors: ThemeColorOverridesMap = {
          ...prev.themeColors,
          [prev.theme]: {
            ...prev.themeColors[prev.theme],
            secondary: norm,
          },
        };
        return buildStateForTheme(prev.theme, nextColors);
      });
      return true;
    },
    [markMutated],
  );

  const resetPrimary = useCallback(() => {
    markMutated();
    setThemeState((prev) => {
      const existing = prev.themeColors[prev.theme];
      if (!existing) return prev;
      const nextColors = { ...prev.themeColors };
      if (existing.secondary) {
        nextColors[prev.theme] = { secondary: existing.secondary };
      } else {
        delete nextColors[prev.theme];
      }
      return buildStateForTheme(prev.theme, nextColors);
    });
  }, [markMutated]);

  const resetSecondary = useCallback(() => {
    markMutated();
    setThemeState((prev) => {
      const existing = prev.themeColors[prev.theme];
      if (!existing) return prev;
      const nextColors = { ...prev.themeColors };
      if (existing.primary) {
        nextColors[prev.theme] = { primary: existing.primary };
      } else {
        delete nextColors[prev.theme];
      }
      return buildStateForTheme(prev.theme, nextColors);
    });
  }, [markMutated]);

  const resetThemeColors = useCallback(() => {
    markMutated();
    setThemeState((prev) => {
      const nextColors = { ...prev.themeColors };
      delete nextColors[prev.theme];
      return buildStateForTheme(prev.theme, nextColors);
    });
  }, [markMutated]);

  const resetTheme = useCallback(() => {
    markMutated();
    lastDarkThemeRef.current = DEFAULT_THEME_ID;
    lastLightThemeRef.current = DEFAULT_LIGHT_THEME_ID;
    setThemeModeState("dark");
    safeStorageSet(THEME_STORAGE_KEY, "dark");
    setThemeState(buildStateForTheme(DEFAULT_THEME_ID, {}));
  }, [markMutated]);

  const updatePreferences = useCallback(
    (patch: Partial<WorkspacePreferences>) => {
      markMutated();
      setPreferences((prev) => {
        const nextMotionSpeed: MotionSpeedId =
          patch.motionSpeed ??
          (patch.reducedMotion === true
            ? "reduced"
            : patch.reducedMotion === false && prev.motionSpeed === "reduced"
              ? "cinematic"
              : prev.motionSpeed);
        const nextReduced =
          typeof patch.reducedMotion === "boolean"
            ? patch.reducedMotion
            : nextMotionSpeed === "reduced";
        return sanitizePreferences({
          ...prev,
          ...patch,
          motionSpeed: nextMotionSpeed,
          reducedMotion: nextReduced,
        });
      });
    },
    [markMutated],
  );

  const setFontPreset = useCallback(
    (fontPreset: FontPresetId) => updatePreferences({ fontPreset }),
    [updatePreferences],
  );
  const setFontScale = useCallback(
    (fontScale: FontScaleId) => updatePreferences({ fontScale }),
    [updatePreferences],
  );
  const setGlassIntensity = useCallback(
    (glassIntensity: GlassIntensityId) => updatePreferences({ glassIntensity }),
    [updatePreferences],
  );
  const setHighContrast = useCallback(
    (highContrast: boolean) => updatePreferences({ highContrast }),
    [updatePreferences],
  );
  const setAmbientOrbs = useCallback(
    (ambientOrbs: boolean) => updatePreferences({ ambientOrbs }),
    [updatePreferences],
  );
  const setMotionSpeed = useCallback(
    (motionSpeed: MotionSpeedId) =>
      updatePreferences({
        motionSpeed,
        reducedMotion: motionSpeed === "reduced",
      }),
    [updatePreferences],
  );
  const setReducedMotion = useCallback(
    (reducedMotion: boolean) =>
      updatePreferences({
        reducedMotion,
        motionSpeed: reducedMotion ? "reduced" : "cinematic",
      }),
    [updatePreferences],
  );

  const setDisplayResolution = useCallback(
    (next: DisplayResolutionId, custom?: CustomResolution | null) => {
      updatePreferences({
        displayResolution: next,
        customResolution: next === "custom" ? custom ?? preferences.customResolution : null,
      });
    },
    [preferences.customResolution, updatePreferences],
  );

  const resolutionRecommendation = useMemo(
    () =>
      buildResolutionRecommendation(
        preferences.displayResolution,
        preferences.customResolution,
        detectedDisplay,
      ),
    [detectedDisplay, preferences.customResolution, preferences.displayResolution],
  );

  const applyRecommendedResolution = useCallback(() => {
    if (!resolutionRecommendation) return;
    setDisplayResolution(
      resolutionRecommendation.targetId,
      resolutionRecommendation.targetCustom,
    );
  }, [resolutionRecommendation, setDisplayResolution]);

  const dismissResolutionBanner = useCallback(() => {
    const key = `${detectedDisplay.width}x${detectedDisplay.height}`;
    updatePreferences({ dismissedResolutionKey: key });
  }, [detectedDisplay.height, detectedDisplay.width, updatePreferences]);

  const resetDisplayResolution = useCallback(() => {
    updatePreferences({
      displayResolution: DEFAULT_DISPLAY_RESOLUTION,
      customResolution: null,
      dismissedResolutionKey: null,
    });
  }, [updatePreferences]);

  const updateSoundSettings = useCallback(
    (patch: Partial<SoundSettings>) => {
      markMutated();
      setPreferences((prev) =>
        sanitizePreferences({
          ...prev,
          sound: { ...prev.sound, ...patch },
        }),
      );
    },
    [markMutated],
  );

  const updateSoundEvent = useCallback(
    (eventId: SoundEventId, patch: Partial<SoundEventSetting>) => {
      markMutated();
      setPreferences((prev) =>
        sanitizePreferences({
          ...prev,
          sound: {
            ...prev.sound,
            events: {
              ...prev.sound.events,
              [eventId]: { ...prev.sound.events[eventId], ...patch },
            },
          },
        }),
      );
    },
    [markMutated],
  );

  const applySoundPack = useCallback(
    (pack: SoundProfilePackId) => {
      markMutated();
      setPreferences((prev) =>
        sanitizePreferences({
          ...prev,
          sound: applySoundPackToSettings(prev.sound, pack),
        }),
      );
    },
    [markMutated],
  );

  const resetSoundSettings = useCallback(() => {
    markMutated();
    setPreferences((prev) =>
      sanitizePreferences({
        ...prev,
        sound: DEFAULT_SOUND_SETTINGS,
      }),
    );
  }, [markMutated]);

  const toggleMuteSounds = useCallback(() => {
    markMutated();
    setPreferences((prev) =>
      sanitizePreferences({
        ...prev,
        sound: { ...prev.sound, muted: !prev.sound.muted },
      }),
    );
  }, [markMutated]);

  const resetAllPreferences = useCallback(() => {
    userMutatedRef.current = false;
    skipNextSaveRef.current = true;
    safeStorageRemove(STORAGE_THEME_KEY);
    safeStorageRemove(STORAGE_SETTINGS_KEY);
    safeStorageRemove(LEGACY_THEME_KEY);
    safeStorageRemove(LEGACY_ACCENT_KEY);
    safeStorageSet(THEME_STORAGE_KEY, "dark");

    lastDarkThemeRef.current = DEFAULT_THEME_ID;
    lastLightThemeRef.current = DEFAULT_LIGHT_THEME_ID;
    setThemeModeState("dark");
    setThemeState(buildStateForTheme(DEFAULT_THEME_ID, {}));
    setPreferences(sanitizePreferences(null));

    if (!disableServerSync && typeof fetch === "function") {
      void fetch(SETTINGS_ENDPOINT, {
        method: "DELETE",
        credentials: "include",
        headers: resolveApiHeaders(apiHeadersRef.current),
      }).catch(() => {});
    }
  }, [disableServerSync]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme: themeState.theme,
      preset: themeState.theme,
      presetName: presetMeta.name,
      presetMeta,
      themeMode,
      resolvedThemeMode: effectiveIsLight ? "light" : "dark",
      primaryColor: themeState.primaryColor,
      secondaryColor: themeState.accent,
      accent: themeState.accent,
      hasCustomPrimary: themeState.hasCustomPrimary,
      hasCustomSecondary: themeState.hasCustomSecondary,
      hasCustomAccent: themeState.hasCustomSecondary,
      effectiveIsLight,
      isLightTheme: effectiveIsLight,
      themeColors: themeState.themeColors,
      preferences,
      fontPreset: preferences.fontPreset,
      fontScale: preferences.fontScale,
      glassIntensity: preferences.glassIntensity,
      highContrast: preferences.highContrast,
      ambientOrbs: preferences.ambientOrbs,
      motionSpeed: preferences.motionSpeed,
      reducedMotion: preferences.reducedMotion,
      displayResolution: preferences.displayResolution,
      customResolution: preferences.customResolution,
      dismissedResolutionKey: preferences.dismissedResolutionKey,
      sound: preferences.sound,
      detectedDisplay,
      resolutionRecommendation,
      serverSynced,
      setTheme,
      setPreset: setTheme,
      setThemeMode,
      setCustomPrimary,
      setPrimaryColor: setCustomPrimary,
      setCustomSecondary,
      setCustomAccent: setCustomSecondary,
      setAccent: setCustomSecondary,
      resetPrimary,
      resetSecondary,
      resetAccent: resetSecondary,
      resetThemeColors,
      resetTheme,
      setFontPreset,
      setFontScale,
      setGlassIntensity,
      setHighContrast,
      setAmbientOrbs,
      setMotionSpeed,
      setReducedMotion,
      setDisplayResolution,
      applyRecommendedResolution,
      dismissResolutionBanner,
      resetDisplayResolution,
      updateSoundSettings,
      updateSoundEvent,
      applySoundPack,
      resetSoundSettings,
      toggleMuteSounds,
      updatePreferences,
      resetAllPreferences,
    }),
    [
      applyRecommendedResolution,
      applySoundPack,
      detectedDisplay,
      dismissResolutionBanner,
      effectiveIsLight,
      preferences,
      presetMeta,
      resetAllPreferences,
      resetDisplayResolution,
      resetPrimary,
      resetSecondary,
      resetSoundSettings,
      resetTheme,
      resetThemeColors,
      resolutionRecommendation,
      serverSynced,
      setAmbientOrbs,
      setCustomPrimary,
      setCustomSecondary,
      setDisplayResolution,
      setFontPreset,
      setFontScale,
      setGlassIntensity,
      setHighContrast,
      setMotionSpeed,
      setReducedMotion,
      setTheme,
      setThemeMode,
      themeMode,
      themeState,
      toggleMuteSounds,
      updatePreferences,
      updateSoundEvent,
      updateSoundSettings,
    ],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return ctx;
}

export function useOptionalTheme(): ThemeContextValue | null {
  return useContext(ThemeContext);
}

export function useDisplayResolution() {
  const {
    displayResolution,
    customResolution,
    detectedDisplay,
    resolutionRecommendation,
    dismissedResolutionKey,
    setDisplayResolution,
    applyRecommendedResolution,
    dismissResolutionBanner,
    resetDisplayResolution,
  } = useTheme();
  return {
    displayResolution,
    customResolution,
    detectedDisplay,
    resolutionRecommendation,
    dismissedResolutionKey,
    setDisplayResolution,
    applyRecommendedResolution,
    dismissResolutionBanner,
    resetDisplayResolution,
  };
}
