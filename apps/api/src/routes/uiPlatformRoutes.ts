import { randomUUID } from "node:crypto";
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import type { ActorContext } from "@ai-office-suite/shared-contracts";
import { AuthorizationError } from "@ai-office-suite/authorization";
import {
  DatabaseConflictError,
  UiPlatformRepository,
  type PgDatabaseAdapter,
  type UiFeedbackCategory,
  type UiFeedbackCounts,
  type UiFeedbackPriority,
  type UiFeedbackRecord,
  type UiFeedbackStatus,
  type UiPreferenceRecord,
  type UiVisualOverrideRecord,
  type UiVisualProposalRecord,
  type UiVisualRevisionRecord,
} from "@ai-office-suite/database";
import { AuthenticationError } from "@ai-office-suite/identity";
import { scanForPromptInjection } from "@ai-office-suite/validation";
import type { DocumentGateway } from "../documentGateway.ts";

export const PAGE_KEY_RE = /^[a-z0-9_-]{1,64}$/i;
export const MAX_UI_LAYOUT_ELEMENTS = 500;
export const MAX_UI_LAYOUT_BYTES = 64 * 1024;
export const MAX_VISUAL_CUSTOM_CSS_BYTES = 8 * 1024;
export const MAX_VISUAL_CSS_DECLARATIONS = 32;
export const MAX_VISUAL_CSS_VARS = 32;
export const MAX_VISUAL_CSS_VALUE_LEN = 240;

const SAFE_ID_PARAM_RE = /^[A-Za-z0-9._:-]{1,160}$/;
const PM_CSS_VAR_NAME_RE = /^--pm-[a-z0-9-]{1,60}$/;

export const ALLOWED_VISUAL_CSS_PROPERTIES = [
  "background",
  "background-color",
  "color",
  "border",
  "border-color",
  "border-radius",
  "box-shadow",
  "backdrop-filter",
  "opacity",
  "padding",
  "gap",
  "font-size",
  "font-weight",
  "letter-spacing",
  "line-height",
  "filter",
] as const;

const ALLOWED_VISUAL_CSS_PROPERTY_SET: ReadonlySet<string> = new Set(ALLOWED_VISUAL_CSS_PROPERTIES);

const FORBIDDEN_CSS_TOKENS_RE =
  /(?:url|expression|image-set|cross-fade|paint|attr|env)\s*\(|javascript\s*:|vbscript\s*:|data\s*:|behavior\s*:|-moz-binding|@import|@charset|@keyframes|@font-face|@media|<\s*\/?\s*[a-z!?]|[{}<>\\]|\/\*|\*\/|`/i;

const FORBIDDEN_RAW_CSS_DECL_RE = /(?:\bposition\s*:|\bz-index\s*:|\bcontent\s*:)/i;

const CSS_VALUE_ALLOWED_CHARS_RE = /^[a-zA-Z0-9\s.,#%()+\-/:_]+$/;

export const FEEDBACK_CATEGORIES: readonly [UiFeedbackCategory, ...UiFeedbackCategory[]] = [
  "bug",
  "ui_polish",
  "feature_idea",
  "qa_task",
  "opinion",
];

export const FEEDBACK_PRIORITIES: readonly [UiFeedbackPriority, ...UiFeedbackPriority[]] = [
  "low",
  "normal",
  "high",
  "urgent",
];

export const FEEDBACK_STATUSES: readonly [UiFeedbackStatus, ...UiFeedbackStatus[]] = [
  "pending",
  "new",
  "reviewed",
  "in_progress",
  "resolved",
  "dismissed",
  "archived",
];

export interface RegisteredVisualComponent {
  componentId: string;
  label: string;
  category: "shell" | "studios" | "ai" | "governance";
  description: string;
  selectors: string[];
  defaultVars: Record<string, string>;
  allowedProperties: readonly string[];
}

export const AI_VISUAL_EDITOR_COMPONENTS: readonly RegisteredVisualComponent[] = [
  {
    componentId: "topbar",
    label: "Top Navigation Bar",
    category: "shell",
    description: "Global application header with workspace context, theme, and studio actions.",
    selectors: [".topbar", '[data-ai-component-id="topbar"]'],
    defaultVars: { "--pm-topbar-bg": "var(--chrome-bg)", "--pm-topbar-border": "var(--chrome-border)" },
    allowedProperties: ALLOWED_VISUAL_CSS_PROPERTIES,
  },
  {
    componentId: "studio-tabs",
    label: "Studio Mode Switcher Tabs",
    category: "shell",
    description: "Top-level navigation tabs switching Documents, Spreadsheets, Presentations, BI, and Appearance.",
    selectors: [".studio-tabs", '[data-ai-component-id="studio-tabs"]'],
    defaultVars: { "--pm-tabs-gap": "8px", "--pm-tabs-radius": "10px" },
    allowedProperties: ALLOWED_VISUAL_CSS_PROPERTIES,
  },
  {
    componentId: "left-nav-rail",
    label: "Left Navigation Rail",
    category: "shell",
    description: "Collapsible left workspace navigation rail and document/utility list.",
    selectors: [".left-nav-rail", '[data-ai-component-id="left-nav-rail"]'],
    defaultVars: { "--pm-rail-bg": "var(--chrome-surface)", "--pm-rail-radius": "12px" },
    allowedProperties: ALLOWED_VISUAL_CSS_PROPERTIES,
  },
  {
    componentId: "workspace-main",
    label: "Workspace Main Canvas",
    category: "shell",
    description: "Primary multi-studio content container and Bento backdrop.",
    selectors: [".workspace-main", '[data-ai-component-id="workspace-main"]'],
    defaultVars: { "--pm-workspace-bg": "var(--bg)", "--pm-workspace-pad": "16px" },
    allowedProperties: ALLOWED_VISUAL_CSS_PROPERTIES,
  },
  {
    componentId: "document-canvas",
    label: "Document Editor Canvas",
    category: "studios",
    description: "Manuscript page surface and bilingual TipTap editing sheet.",
    selectors: [".document-canvas", ".page-sheet", '[data-ai-component-id="document-canvas"]'],
    defaultVars: { "--pm-doc-surface": "var(--sheet-bg)", "--pm-doc-radius": "12px" },
    allowedProperties: ALLOWED_VISUAL_CSS_PROPERTIES,
  },
  {
    componentId: "spreadsheet-studio",
    label: "Spreadsheet Studio",
    category: "studios",
    description: "Structured grid workbook editor, formula bar, and USD/KHR cell surface.",
    selectors: [".spreadsheet-studio", '[data-ai-component-id="spreadsheet-studio"]'],
    defaultVars: { "--pm-sheet-surface": "var(--surface)", "--pm-sheet-radius": "12px" },
    allowedProperties: ALLOWED_VISUAL_CSS_PROPERTIES,
  },
  {
    componentId: "presentation-studio",
    label: "Presentation Studio",
    category: "studios",
    description: "Slide deck stage, slide sorter strip, and speaker notes workspace.",
    selectors: [".presentation-studio", '[data-ai-component-id="presentation-studio"]'],
    defaultVars: { "--pm-deck-surface": "var(--surface)", "--pm-deck-radius": "14px" },
    allowedProperties: ALLOWED_VISUAL_CSS_PROPERTIES,
  },
  {
    componentId: "bi-studio",
    label: "BI Studio",
    category: "studios",
    description: "Governed KPI dashboard and analytical dataset workspace.",
    selectors: [".bi-studio", '[data-ai-component-id="bi-studio"]'],
    defaultVars: { "--pm-bi-surface": "var(--surface)", "--pm-bi-radius": "14px" },
    allowedProperties: ALLOWED_VISUAL_CSS_PROPERTIES,
  },
  {
    componentId: "powerbi-canvas",
    label: "Power BI Interactive Canvas",
    category: "studios",
    description: "Interactive Bento chart grid, cross-filtering slicers, and diagram canvas.",
    selectors: [".powerbi-canvas", '[data-ai-component-id="powerbi-canvas"]'],
    defaultVars: { "--pm-powerbi-gap": "14px", "--pm-powerbi-radius": "14px" },
    allowedProperties: ALLOWED_VISUAL_CSS_PROPERTIES,
  },
  {
    componentId: "ai-voice-dock",
    label: "AI & Voice Dock",
    category: "ai",
    description: "Bilingual AI assistant, voice transcription, and embedded MCP drawer.",
    selectors: [".ai-voice-dock", '[data-ai-component-id="ai-voice-dock"]'],
    defaultVars: { "--pm-dock-surface": "var(--surface)", "--pm-dock-radius": "14px" },
    allowedProperties: ALLOWED_VISUAL_CSS_PROPERTIES,
  },
  {
    componentId: "workspace-subpanel",
    label: "Workspace Sub-Panel",
    category: "governance",
    description: "Governance console, certified metrics, linked metrics, and reporting packages drawer.",
    selectors: [".workspace-subpanel", '[data-ai-component-id="workspace-subpanel"]'],
    defaultVars: { "--pm-subpanel-surface": "var(--surface)", "--pm-subpanel-radius": "12px" },
    allowedProperties: ALLOWED_VISUAL_CSS_PROPERTIES,
  },
  {
    componentId: "appearance-studio",
    label: "Appearance & Preferences Studio",
    category: "shell",
    description: "24-theme palette gallery, dual-color picker, typography, glass, and motion controls.",
    selectors: [".appearance-studio", '[data-ai-component-id="appearance-studio"]'],
    defaultVars: { "--pm-appearance-surface": "var(--surface)", "--pm-appearance-radius": "16px" },
    allowedProperties: ALLOWED_VISUAL_CSS_PROPERTIES,
  },
];

const REGISTERED_COMPONENT_MAP = new Map(
  AI_VISUAL_EDITOR_COMPONENTS.map((comp) => [comp.componentId, comp]),
);

export class UiPlatformError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "UiPlatformError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function setNoStoreHeaders(res: Response): void {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertSafeCssValue(rawValue: string, label: string): string {
  const normalized = rawValue.replace(/[\p{Cf}\u034F]/gu, "").trim();
  if (!normalized || normalized.length > MAX_VISUAL_CSS_VALUE_LEN) {
    throw new UiPlatformError(
      400,
      "INVALID_VISUAL_CSS",
      `CSS value for '${label}' must be 1-${MAX_VISUAL_CSS_VALUE_LEN} characters.`,
    );
  }
  if (/[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new UiPlatformError(
      400,
      "INVALID_VISUAL_CSS",
      `CSS value for '${label}' contains disallowed control characters.`,
    );
  }
  if (FORBIDDEN_CSS_TOKENS_RE.test(normalized) || normalized.includes(";")) {
    throw new UiPlatformError(
      400,
      "UNSAFE_VISUAL_CSS",
      `CSS value for '${label}' rejected due to disallowed URL, script, import, or expression token.`,
    );
  }
  if (!CSS_VALUE_ALLOWED_CHARS_RE.test(normalized)) {
    throw new UiPlatformError(
      400,
      "INVALID_VISUAL_CSS",
      `CSS value for '${label}' contains unsupported syntax characters.`,
    );
  }
  return normalized;
}

export function sanitizeVisualOverrideCss(rawCss: unknown): string {
  if (rawCss === undefined || rawCss === null) return "";
  if (typeof rawCss !== "string") {
    throw new UiPlatformError(400, "INVALID_VISUAL_CSS", "customCss must be a string.");
  }
  const trimmed = rawCss.trim();
  if (!trimmed) return "";
  if (Buffer.byteLength(trimmed, "utf8") > MAX_VISUAL_CUSTOM_CSS_BYTES) {
    throw new UiPlatformError(
      400,
      "INVALID_VISUAL_CSS",
      `customCss exceeds ${MAX_VISUAL_CUSTOM_CSS_BYTES} bytes limit.`,
    );
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(trimmed)) {
    throw new UiPlatformError(
      400,
      "UNSAFE_VISUAL_CSS",
      "customCss contains disallowed control or invisible characters.",
    );
  }
  if (FORBIDDEN_CSS_TOKENS_RE.test(trimmed) || FORBIDDEN_RAW_CSS_DECL_RE.test(trimmed)) {
    throw new UiPlatformError(
      400,
      "UNSAFE_VISUAL_CSS",
      "customCss rejected due to disallowed CSS construct (url, expression, @import, script, position, z-index, or content).",
    );
  }

  const declarations = trimmed
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (declarations.length > MAX_VISUAL_CSS_DECLARATIONS) {
    throw new UiPlatformError(
      400,
      "INVALID_VISUAL_CSS",
      `customCss cannot exceed ${MAX_VISUAL_CSS_DECLARATIONS} declarations.`,
    );
  }

  const normalizedDecls: string[] = [];
  for (const decl of declarations) {
    const colonIdx = decl.indexOf(":");
    if (colonIdx <= 0) {
      throw new UiPlatformError(400, "INVALID_VISUAL_CSS", "Each CSS declaration must have 'property: value' form.");
    }
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const rawVal = decl.slice(colonIdx + 1).trim();
    if (!ALLOWED_VISUAL_CSS_PROPERTY_SET.has(prop)) {
      throw new UiPlatformError(
        400,
        "DISALLOWED_CSS_PROPERTY",
        `CSS property '${prop}' is not in the safe visual editor allowlist.`,
      );
    }
    const cleanVal = assertSafeCssValue(rawVal, prop);
    normalizedDecls.push(`${prop}: ${cleanVal}`);
  }

  return normalizedDecls.length > 0 ? `${normalizedDecls.join("; ")};` : "";
}

export function sanitizeCssVarOverrides(rawVars: unknown): Record<string, string> {
  if (rawVars === undefined || rawVars === null) return {};
  if (!isPlainObject(rawVars)) {
    throw new UiPlatformError(400, "INVALID_CSS_VARS", "cssVars must be a plain JSON object.");
  }
  const entries = Object.entries(rawVars);
  if (entries.length > MAX_VISUAL_CSS_VARS) {
    throw new UiPlatformError(
      400,
      "INVALID_CSS_VARS",
      `cssVars cannot exceed ${MAX_VISUAL_CSS_VARS} entries.`,
    );
  }
  const clean: Record<string, string> = {};
  for (const [rawKey, rawVal] of entries) {
    if (rawKey === "__proto__" || rawKey === "constructor" || rawKey === "prototype") {
      throw new UiPlatformError(400, "DISALLOWED_CSS_VAR", `Forbidden CSS variable key '${rawKey}'.`);
    }
    const key = rawKey.trim();
    if (!PM_CSS_VAR_NAME_RE.test(key)) {
      throw new UiPlatformError(
        400,
        "DISALLOWED_CSS_VAR",
        `CSS variable '${key}' must strictly match --pm-* naming.`,
      );
    }
    if (typeof rawVal !== "string") {
      throw new UiPlatformError(400, "INVALID_CSS_VARS", `CSS variable '${key}' value must be a string.`);
    }
    clean[key] = assertSafeCssValue(rawVal, key);
  }
  return clean;
}

function assertSafeVisualPrompt(prompt: string): string {
  const trimmed = prompt.trim();
  if (!trimmed || trimmed.length > 2000) {
    throw new UiPlatformError(400, "INVALID_PROMPT", "prompt must be 1-2000 characters.");
  }
  const promptScan = scanForPromptInjection(trimmed);
  if (!promptScan.safe) {
    throw new UiPlatformError(
      400,
      "PROMPT_INJECTION_BLOCKED",
      promptScan.reasons[0] ?? "Prompt injection pattern rejected.",
    );
  }
  if (FORBIDDEN_CSS_TOKENS_RE.test(trimmed) || FORBIDDEN_RAW_CSS_DECL_RE.test(trimmed)) {
    throw new UiPlatformError(
      400,
      "UNSAFE_VISUAL_CSS",
      "Visual prompt contains disallowed CSS/HTML injection sequence.",
    );
  }
  return trimmed;
}

const COLOR_HEX_MAP: Readonly<Record<string, string>> = {
  blue: "#2563eb",
  indigo: "#4f46e5",
  purple: "#7c3aed",
  violet: "#8b5cf6",
  emerald: "#059669",
  green: "#16a34a",
  teal: "#0d9488",
  amber: "#d97706",
  orange: "#ea580c",
  red: "#dc2626",
  rose: "#e11d48",
  cyan: "#0891b2",
  slate: "#475569",
};

function parseCssDeclarationMap(cssText: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!cssText.trim()) return map;
  for (const part of cssText.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(":");
    if (idx <= 0) continue;
    map.set(trimmed.slice(0, idx).trim().toLowerCase(), trimmed.slice(idx + 1).trim());
  }
  return map;
}

function serializeCssDeclarationMap(map: Map<string, string>): string {
  if (map.size === 0) return "";
  return `${Array.from(map.entries())
    .map(([k, v]) => `${k}: ${v}`)
    .join("; ")};`;
}

function generateDeterministicVisualProposal(input: {
  component: RegisteredVisualComponent;
  prompt: string;
  baseCss: string;
  baseVars: Record<string, string>;
  explicitCss?: string;
  explicitVars?: Record<string, string>;
}): {
  proposedCss: string;
  proposedVars: Record<string, string>;
  summary: string;
  warnings: string[];
} {
  const lower = input.prompt.toLowerCase();
  const warnings: string[] = [];

  if (/\b(?:reset|clear\s+overrides?|restore\s+defaults?|revert\s+to\s+default)\b/i.test(lower)) {
    return {
      proposedCss: "",
      proposedVars: {},
      summary: `Reset ${input.component.label} overrides to workspace defaults.`,
      warnings,
    };
  }

  const decls = parseCssDeclarationMap(input.baseCss);
  const vars: Record<string, string> = { ...input.baseVars };
  const changes: string[] = [];

  if (/\b(?:glass|frosted|blur|translucent|liquid)\b/i.test(lower)) {
    decls.set("backdrop-filter", "blur(14px)");
    decls.set("background-color", "rgba(15, 23, 42, 0.74)");
    decls.set("border", "1px solid rgba(148, 163, 184, 0.24)");
    vars["--pm-glass-blur"] = "14px";
    vars["--pm-surface-glass"] = "rgba(15, 23, 42, 0.74)";
    changes.push("glass blur");
  }

  if (/\b(?:glow|accent\s+glow|highlight|elevated?|shadow|depth|neon)\b/i.test(lower)) {
    decls.set(
      "box-shadow",
      "0 0 0 1px rgba(96, 165, 250, 0.45), 0 10px 28px rgba(37, 99, 235, 0.28)",
    );
    decls.set("border-color", "#60a5fa");
    vars["--pm-accent-glow"] = "0 10px 28px rgba(37, 99, 235, 0.28)";
    vars["--pm-accent"] = "#60a5fa";
    changes.push("accent glow");
  }

  const radiusNumMatch = lower.match(/\b(?:border[\s-]?radius|radius|rounded|corners?)\s*(?:of|to|:|=)?\s*(\d{1,2})\s*(?:px)?\b/);
  if (radiusNumMatch) {
    const px = Math.max(0, Math.min(28, Number(radiusNumMatch[1])));
    decls.set("border-radius", `${px}px`);
    vars["--pm-radius"] = `${px}px`;
    changes.push(`radius ${px}px`);
  } else if (/\b(?:pill|extra\s+rounded)\b/i.test(lower)) {
    decls.set("border-radius", "22px");
    vars["--pm-radius"] = "22px";
    changes.push("pill radius");
  } else if (/\b(?:rounded|soft\s+corners?)\b/i.test(lower)) {
    decls.set("border-radius", "16px");
    vars["--pm-radius"] = "16px";
    changes.push("rounded corners");
  } else if (/\b(?:sharp|square|crisp\s+corners?)\b/i.test(lower)) {
    decls.set("border-radius", "4px");
    vars["--pm-radius"] = "4px";
    changes.push("sharp corners");
  }

  if (/\b(?:larger|bigger|increase)\s+(?:text|font|type|typography|scale)\b/i.test(lower)) {
    decls.set("font-size", "1.0625rem");
    decls.set("line-height", "1.65");
    vars["--pm-font-scale"] = "1.06";
    changes.push("larger typography scale");
  } else if (/\b(?:smaller|compact\s+text|tighter\s+type|typography\s+scale)\b/i.test(lower)) {
    decls.set("font-size", "0.9375rem");
    decls.set("line-height", "1.5");
    vars["--pm-font-scale"] = "0.94";
    changes.push("compact typography scale");
  } else if (/\b(?:bold|strong\s+heading|heavier\s+font)\b/i.test(lower)) {
    decls.set("font-weight", "600");
    changes.push("font weight 600");
  }

  const paddingMatch = lower.match(/\bpadding\s*(?:of|to|:|=)?\s*(\d{1,2})\s*(?:px)?\b/);
  const gapMatch = lower.match(/\bgap\s*(?:of|to|:|=)?\s*(\d{1,2})\s*(?:px)?\b/);
  if (paddingMatch) {
    const px = Math.max(4, Math.min(40, Number(paddingMatch[1])));
    decls.set("padding", `${px}px`);
    vars["--pm-space-pad"] = `${px}px`;
    changes.push(`padding ${px}px`);
  }
  if (gapMatch) {
    const px = Math.max(4, Math.min(32, Number(gapMatch[1])));
    decls.set("gap", `${px}px`);
    vars["--pm-space-gap"] = `${px}px`;
    changes.push(`gap ${px}px`);
  }
  if (!paddingMatch && !gapMatch) {
    if (/\b(?:compact|dense|tight|tighter\s+spacing)\b/i.test(lower)) {
      decls.set("padding", "10px");
      decls.set("gap", "8px");
      vars["--pm-space-pad"] = "10px";
      vars["--pm-space-gap"] = "8px";
      changes.push("compact spacing");
    } else if (/\b(?:spacious|roomy|airy|more\s+spacing|relaxed)\b/i.test(lower)) {
      decls.set("padding", "24px");
      decls.set("gap", "18px");
      vars["--pm-space-pad"] = "24px";
      vars["--pm-space-gap"] = "18px";
      changes.push("spacious spacing");
    }
  }

  const hexMatch = input.prompt.match(/#[0-9a-fA-F]{6}\b/);
  if (hexMatch) {
    const hex = hexMatch[0].toLowerCase();
    if (/\b(?:background|bg|surface|fill)\b/i.test(lower)) {
      decls.set("background-color", hex);
      vars["--pm-surface"] = hex;
    } else {
      decls.set("border-color", hex);
      vars["--pm-accent"] = hex;
    }
    changes.push(`color ${hex}`);
  } else {
    for (const [name, hex] of Object.entries(COLOR_HEX_MAP)) {
      if (new RegExp(`\\b${name}\\b`, "i").test(lower)) {
        decls.set("border-color", hex);
        vars["--pm-accent"] = hex;
        changes.push(`${name} accent`);
        break;
      }
    }
  }

  if (/\b(?:muted|subtle|soft\s+opacity)\b/i.test(lower)) {
    decls.set("opacity", "0.92");
    changes.push("subtle opacity");
  }

  if (input.explicitCss) {
    for (const [prop, val] of parseCssDeclarationMap(input.explicitCss)) {
      decls.set(prop, val);
    }
    changes.push("custom CSS declarations");
  }

  if (input.explicitVars && Object.keys(input.explicitVars).length > 0) {
    for (const [k, v] of Object.entries(input.explicitVars)) {
      vars[k] = v;
    }
    changes.push("CSS custom variables");
  }

  if (changes.length === 0) {
    decls.set("box-shadow", "0 6px 20px rgba(15, 23, 42, 0.14)");
    vars["--pm-elevation"] = "0 6px 20px rgba(15, 23, 42, 0.14)";
    changes.push("subtle surface elevation");
    warnings.push(
      "Applied balanced surface elevation; mention keywords like 'glass blur', 'accent glow', '16px radius', 'larger typography', or 'compact spacing' for targeted tokens.",
    );
  }

  const sanitizedCss = sanitizeVisualOverrideCss(serializeCssDeclarationMap(decls));
  const sanitizedVars = sanitizeCssVarOverrides(vars);

  return {
    proposedCss: sanitizedCss,
    proposedVars: sanitizedVars,
    summary: `Updated ${changes.join(", ")} on ${input.component.label}.`,
    warnings,
  };
}

// =============================================================================
// Unified Persistence Adapter (PG RPC Repository OR Provisional In-Memory Store)
// =============================================================================

export interface UiPlatformStore {
  getUiPreference(params: {
    tenantId: string;
    workspaceId: string;
    userId: string;
    pageKey: string;
  }): Promise<UiPreferenceRecord | null>;
  upsertUiPreference(params: {
    tenantId: string;
    workspaceId: string;
    userId: string;
    pageKey: string;
    elements: unknown[];
    settings: Record<string, unknown>;
    isLocked: boolean;
  }): Promise<UiPreferenceRecord>;
  deleteUiPreference(params: {
    tenantId: string;
    workspaceId: string;
    userId: string;
    pageKey: string;
  }): Promise<boolean>;

  createFeedback(params: {
    tenantId: string;
    workspaceId: string;
    userId: string;
    category: UiFeedbackCategory;
    title: string;
    description: string;
    viewId: string | null;
    department: string | null;
    priority: UiFeedbackPriority;
  }): Promise<UiFeedbackRecord>;
  listFeedback(params: {
    tenantId: string;
    workspaceId: string;
    userId: string;
    includeAll: boolean;
    status?: UiFeedbackStatus;
    category?: UiFeedbackCategory;
    priority?: UiFeedbackPriority;
    viewId?: string;
    department?: string;
    query?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: UiFeedbackRecord[]; counts: UiFeedbackCounts }>;
  triageFeedback(params: {
    tenantId: string;
    workspaceId: string;
    feedbackId: string;
    reviewedBy: string;
    status?: UiFeedbackStatus;
    triageNote?: string | null;
    updateTriageNote?: boolean;
    priority?: UiFeedbackPriority;
    category?: UiFeedbackCategory;
    title?: string;
  }): Promise<UiFeedbackRecord | null>;

  listVisualOverrides(tenantId: string): Promise<Record<string, UiVisualOverrideRecord>>;
  createVisualProposal(params: {
    tenantId: string;
    componentId: string;
    prompt: string;
    proposedCss: string;
    proposedVars: Record<string, string>;
    summary: string;
    warnings: string[];
    createdBy: string;
    supersedeProposalId?: string | null;
  }): Promise<UiVisualProposalRecord>;
  getVisualProposal(tenantId: string, proposalId: string): Promise<UiVisualProposalRecord | null>;
  discardVisualProposal(tenantId: string, proposalId: string): Promise<UiVisualProposalRecord>;
  applyVisualProposal(params: {
    tenantId: string;
    proposalId: string;
    appliedBy: string;
  }): Promise<{ revision: UiVisualRevisionRecord; overrides: Record<string, UiVisualOverrideRecord> }>;
  listVisualRevisions(
    tenantId: string,
    options?: { componentId?: string; limit?: number },
  ): Promise<UiVisualRevisionRecord[]>;
  rollbackVisualRevision(params: {
    tenantId: string;
    revisionId: string;
    appliedBy: string;
    isValidComponentId?: (id: string) => boolean;
  }): Promise<{ revision: UiVisualRevisionRecord; overrides: Record<string, UiVisualOverrideRecord> }>;
  resetVisualComponent(params: {
    tenantId: string;
    componentId: string;
    appliedBy: string;
    summary?: string;
  }): Promise<{ revision: UiVisualRevisionRecord; overrides: Record<string, UiVisualOverrideRecord> }>;
}

function emptyFeedbackCounts(): UiFeedbackCounts {
  return {
    total: 0,
    pending: 0,
    new: 0,
    reviewed: 0,
    in_progress: 0,
    resolved: 0,
    dismissed: 0,
    archived: 0,
  };
}

export function createInMemoryUiPlatformStore(): UiPlatformStore {
  const preferences = new Map<string, UiPreferenceRecord>();
  const feedbackByScope = new Map<string, Map<string, UiFeedbackRecord>>();
  const visualOverridesByTenant = new Map<string, Map<string, UiVisualOverrideRecord>>();
  const visualProposalsByTenant = new Map<string, Map<string, UiVisualProposalRecord>>();
  const visualRevisionsByTenant = new Map<string, UiVisualRevisionRecord[]>();

  const prefKey = (tenantId: string, workspaceId: string, userId: string, pageKey: string) =>
    `${tenantId}::${workspaceId}::${userId}::${pageKey}`;
  const scopeKey = (tenantId: string, workspaceId: string) => `${tenantId}::${workspaceId}`;

  const cloneOverrides = (tenantId: string): Record<string, UiVisualOverrideRecord> => {
    const map = visualOverridesByTenant.get(tenantId);
    const out: Record<string, UiVisualOverrideRecord> = {};
    if (!map) return out;
    for (const [compId, rec] of map.entries()) {
      out[compId] = { ...rec, cssVars: { ...rec.cssVars } };
    }
    return out;
  };

  const nextRevisionNumber = (tenantId: string, componentId: string): number => {
    const list = visualRevisionsByTenant.get(tenantId) ?? [];
    let maxRev = 0;
    for (const r of list) {
      if (r.componentId === componentId && r.revisionNumber > maxRev) {
        maxRev = r.revisionNumber;
      }
    }
    return maxRev + 1;
  };

  const resetComponentInternal = (params: {
    tenantId: string;
    componentId: string;
    appliedBy: string;
    summary: string;
  }): { revision: UiVisualRevisionRecord; overrides: Record<string, UiVisualOverrideRecord> } => {
    let overridesMap = visualOverridesByTenant.get(params.tenantId);
    if (!overridesMap) {
      overridesMap = new Map();
      visualOverridesByTenant.set(params.tenantId, overridesMap);
    }
    const existing = overridesMap.get(params.componentId);
    const revNum = nextRevisionNumber(params.tenantId, params.componentId);
    const now = new Date().toISOString();
    const revision: UiVisualRevisionRecord = {
      revisionId: randomUUID(),
      tenantId: params.tenantId,
      componentId: params.componentId,
      proposalId: null,
      revisionNumber: revNum,
      previousCss: existing?.customCss ?? "",
      previousVars: existing ? { ...existing.cssVars } : {},
      appliedCss: "",
      appliedVars: {},
      summary: params.summary,
      appliedBy: params.appliedBy,
      isActive: false,
      createdAt: now,
    };
    overridesMap.delete(params.componentId);
    const revList = visualRevisionsByTenant.get(params.tenantId) ?? [];
    revList.push(revision);
    visualRevisionsByTenant.set(params.tenantId, revList);
    return { revision: { ...revision }, overrides: cloneOverrides(params.tenantId) };
  };

  return {
    async getUiPreference(params) {
      const rec = preferences.get(
        prefKey(params.tenantId, params.workspaceId, params.userId, params.pageKey),
      );
      return rec ? { ...rec, elements: [...rec.elements], settings: { ...rec.settings } } : null;
    },
    async upsertUiPreference(params) {
      const k = prefKey(params.tenantId, params.workspaceId, params.userId, params.pageKey);
      const existing = preferences.get(k);
      const now = new Date().toISOString();
      const record: UiPreferenceRecord = {
        preference_id: existing?.preference_id ?? randomUUID(),
        tenant_id: params.tenantId,
        workspace_id: params.workspaceId,
        user_id: params.userId,
        page_key: params.pageKey,
        elements: [...params.elements],
        settings: { ...params.settings },
        is_locked: params.isLocked,
        created_at: existing?.created_at ?? now,
        updated_at: now,
      };
      preferences.set(k, record);
      return { ...record, elements: [...record.elements], settings: { ...record.settings } };
    },
    async deleteUiPreference(params) {
      return preferences.delete(
        prefKey(params.tenantId, params.workspaceId, params.userId, params.pageKey),
      );
    },

    async createFeedback(params) {
      const sk = scopeKey(params.tenantId, params.workspaceId);
      let map = feedbackByScope.get(sk);
      if (!map) {
        map = new Map();
        feedbackByScope.set(sk, map);
      }
      const now = new Date().toISOString();
      const rec: UiFeedbackRecord = {
        feedback_id: randomUUID(),
        tenant_id: params.tenantId,
        workspace_id: params.workspaceId,
        user_id: params.userId,
        category: params.category,
        title: params.title,
        description: params.description,
        view_id: params.viewId,
        department: params.department,
        priority: params.priority,
        status: "pending",
        triage_note: null,
        reviewed_by: null,
        reviewed_at: null,
        created_at: now,
        updated_at: now,
      };
      map.set(rec.feedback_id, rec);
      return { ...rec };
    },
    async listFeedback(params) {
      const map = feedbackByScope.get(scopeKey(params.tenantId, params.workspaceId));
      if (!map) return { items: [], counts: emptyFeedbackCounts() };
      const scoped = Array.from(map.values()).filter(
        (item) => params.includeAll || item.user_id === params.userId,
      );
      const counts = emptyFeedbackCounts();
      counts.total = scoped.length;
      for (const item of scoped) {
        counts[item.status] += 1;
      }
      const qLower = params.query?.trim().toLowerCase();
      const filtered = scoped
        .filter((item) => {
          if (params.status && item.status !== params.status) return false;
          if (params.category && item.category !== params.category) return false;
          if (params.priority && item.priority !== params.priority) return false;
          if (params.viewId && item.view_id !== params.viewId) return false;
          if (params.department && item.department !== params.department) return false;
          if (
            qLower &&
            !item.title.toLowerCase().includes(qLower) &&
            !item.description.toLowerCase().includes(qLower)
          ) {
            return false;
          }
          return true;
        })
        .sort(
          (a, b) =>
            b.created_at.localeCompare(a.created_at) || b.feedback_id.localeCompare(a.feedback_id),
        );
      const offset = Math.max(0, params.offset ?? 0);
      const limit = Math.max(1, Math.min(200, params.limit ?? 100));
      return {
        items: filtered.slice(offset, offset + limit).map((item) => ({ ...item })),
        counts,
      };
    },
    async triageFeedback(params) {
      const map = feedbackByScope.get(scopeKey(params.tenantId, params.workspaceId));
      if (!map) return null;
      const existing = map.get(params.feedbackId);
      if (!existing) return null;
      const now = new Date().toISOString();
      const updated: UiFeedbackRecord = {
        ...existing,
        status: params.status ?? existing.status,
        triage_note: params.updateTriageNote ? (params.triageNote ?? null) : existing.triage_note,
        priority: params.priority ?? existing.priority,
        category: params.category ?? existing.category,
        title: params.title ?? existing.title,
        reviewed_by: params.reviewedBy,
        reviewed_at: now,
        updated_at: now,
      };
      map.set(params.feedbackId, updated);
      return { ...updated };
    },

    async listVisualOverrides(tenantId) {
      return cloneOverrides(tenantId);
    },
    async createVisualProposal(params) {
      let propMap = visualProposalsByTenant.get(params.tenantId);
      if (!propMap) {
        propMap = new Map();
        visualProposalsByTenant.set(params.tenantId, propMap);
      }
      const now = new Date().toISOString();
      if (params.supersedeProposalId) {
        const prev = propMap.get(params.supersedeProposalId);
        if (prev && prev.status === "proposed") {
          propMap.set(prev.proposalId, { ...prev, status: "superseded", updatedAt: now });
        }
      }
      const proposal: UiVisualProposalRecord = {
        proposalId: randomUUID(),
        tenantId: params.tenantId,
        componentId: params.componentId,
        prompt: params.prompt,
        proposedCss: params.proposedCss,
        proposedVars: { ...params.proposedVars },
        summary: params.summary,
        warnings: [...params.warnings],
        status: "proposed",
        createdBy: params.createdBy,
        createdAt: now,
        updatedAt: now,
      };
      propMap.set(proposal.proposalId, proposal);
      return { ...proposal, proposedVars: { ...proposal.proposedVars }, warnings: [...proposal.warnings] };
    },
    async getVisualProposal(tenantId, proposalId) {
      const p = visualProposalsByTenant.get(tenantId)?.get(proposalId);
      return p ? { ...p, proposedVars: { ...p.proposedVars }, warnings: [...p.warnings] } : null;
    },
    async discardVisualProposal(tenantId, proposalId) {
      const propMap = visualProposalsByTenant.get(tenantId);
      const existing = propMap?.get(proposalId);
      if (!existing) {
        throw new DatabaseConflictError(404, "PROPOSAL_NOT_FOUND", "Visual edit proposal not found.");
      }
      if (existing.status !== "proposed") {
        throw new DatabaseConflictError(
          409,
          "PROPOSAL_CONFLICT",
          `Visual edit proposal cannot be discarded in status '${existing.status}'.`,
        );
      }
      const updated: UiVisualProposalRecord = {
        ...existing,
        status: "discarded",
        updatedAt: new Date().toISOString(),
      };
      propMap!.set(proposalId, updated);
      return { ...updated, proposedVars: { ...updated.proposedVars }, warnings: [...updated.warnings] };
    },
    async applyVisualProposal(params) {
      const propMap = visualProposalsByTenant.get(params.tenantId);
      const prop = propMap?.get(params.proposalId);
      if (!prop) {
        throw new DatabaseConflictError(404, "PROPOSAL_NOT_FOUND", "Visual edit proposal not found.");
      }
      if (prop.status !== "proposed") {
        throw new DatabaseConflictError(
          409,
          "PROPOSAL_CONFLICT",
          `Visual edit proposal cannot be applied in status '${prop.status}'.`,
        );
      }
      let overridesMap = visualOverridesByTenant.get(params.tenantId);
      if (!overridesMap) {
        overridesMap = new Map();
        visualOverridesByTenant.set(params.tenantId, overridesMap);
      }
      const existingOverride = overridesMap.get(prop.componentId);
      const revNum = nextRevisionNumber(params.tenantId, prop.componentId);
      const now = new Date().toISOString();
      const revisionId = randomUUID();
      const isReset = prop.proposedCss === "" && Object.keys(prop.proposedVars).length === 0;
      const revision: UiVisualRevisionRecord = {
        revisionId,
        tenantId: params.tenantId,
        componentId: prop.componentId,
        proposalId: prop.proposalId,
        revisionNumber: revNum,
        previousCss: existingOverride?.customCss ?? "",
        previousVars: existingOverride ? { ...existingOverride.cssVars } : {},
        appliedCss: prop.proposedCss,
        appliedVars: { ...prop.proposedVars },
        summary: prop.summary,
        appliedBy: params.appliedBy,
        isActive: !isReset,
        createdAt: now,
      };
      if (isReset) {
        overridesMap.delete(prop.componentId);
      } else {
        overridesMap.set(prop.componentId, {
          componentId: prop.componentId,
          cssVars: { ...prop.proposedVars },
          customCss: prop.proposedCss,
          revisionNumber: revNum,
          activeRevisionId: revisionId,
          updatedBy: params.appliedBy,
          createdAt: existingOverride?.createdAt ?? now,
          updatedAt: now,
        });
      }
      propMap!.set(prop.proposalId, { ...prop, status: "applied", updatedAt: now });
      const revList = visualRevisionsByTenant.get(params.tenantId) ?? [];
      revList.push(revision);
      visualRevisionsByTenant.set(params.tenantId, revList);
      return { revision: { ...revision }, overrides: cloneOverrides(params.tenantId) };
    },
    async listVisualRevisions(tenantId, options = {}) {
      const list = visualRevisionsByTenant.get(tenantId) ?? [];
      const overridesMap = visualOverridesByTenant.get(tenantId);
      const limit = Math.max(1, Math.min(200, options.limit ?? 50));
      return list
        .filter((r) => !options.componentId || r.componentId === options.componentId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.revisionNumber - a.revisionNumber)
        .slice(0, limit)
        .map((r) => ({
          ...r,
          previousVars: { ...r.previousVars },
          appliedVars: { ...r.appliedVars },
          isActive: overridesMap?.get(r.componentId)?.activeRevisionId === r.revisionId,
        }));
    },
    async rollbackVisualRevision(params) {
      if (params.revisionId.startsWith("default:")) {
        const componentId = params.revisionId.slice("default:".length);
        if (params.isValidComponentId && !params.isValidComponentId(componentId)) {
          throw new DatabaseConflictError(400, "INVALID_COMPONENT", `Unknown component '${componentId}'.`);
        }
        return resetComponentInternal({
          tenantId: params.tenantId,
          componentId,
          appliedBy: params.appliedBy,
          summary: "Rolled back to workspace default styling",
        });
      }
      const list = visualRevisionsByTenant.get(params.tenantId) ?? [];
      const target = list.find((r) => r.revisionId === params.revisionId);
      if (!target) {
        throw new DatabaseConflictError(404, "REVISION_NOT_FOUND", "Visual edit revision not found.");
      }
      let overridesMap = visualOverridesByTenant.get(params.tenantId);
      if (!overridesMap) {
        overridesMap = new Map();
        visualOverridesByTenant.set(params.tenantId, overridesMap);
      }
      const existingOverride = overridesMap.get(target.componentId);
      const isTargetActive = existingOverride?.activeRevisionId === target.revisionId;
      const restoreCss = isTargetActive ? target.previousCss : target.appliedCss;
      const restoreVars = isTargetActive ? { ...target.previousVars } : { ...target.appliedVars };
      const summary = isTargetActive
        ? `Rolled back revision #${target.revisionNumber}`
        : `Restored revision #${target.revisionNumber}`;
      const revNum = nextRevisionNumber(params.tenantId, target.componentId);
      const now = new Date().toISOString();
      const newRevisionId = randomUUID();
      const isCleared = restoreCss === "" && Object.keys(restoreVars).length === 0;
      const revision: UiVisualRevisionRecord = {
        revisionId: newRevisionId,
        tenantId: params.tenantId,
        componentId: target.componentId,
        proposalId: null,
        revisionNumber: revNum,
        previousCss: existingOverride?.customCss ?? "",
        previousVars: existingOverride ? { ...existingOverride.cssVars } : {},
        appliedCss: restoreCss,
        appliedVars: restoreVars,
        summary,
        appliedBy: params.appliedBy,
        isActive: !isCleared,
        createdAt: now,
      };
      if (isCleared) {
        overridesMap.delete(target.componentId);
      } else {
        overridesMap.set(target.componentId, {
          componentId: target.componentId,
          cssVars: { ...restoreVars },
          customCss: restoreCss,
          revisionNumber: revNum,
          activeRevisionId: newRevisionId,
          updatedBy: params.appliedBy,
          createdAt: existingOverride?.createdAt ?? now,
          updatedAt: now,
        });
      }
      list.push(revision);
      visualRevisionsByTenant.set(params.tenantId, list);
      return { revision: { ...revision }, overrides: cloneOverrides(params.tenantId) };
    },
    async resetVisualComponent(params) {
      return resetComponentInternal({
        tenantId: params.tenantId,
        componentId: params.componentId,
        appliedBy: params.appliedBy,
        summary: params.summary ?? "Reset component styling to workspace defaults",
      });
    },
  };
}

// =============================================================================
// Validation Schemas & Helpers
// =============================================================================

const feedbackCreateSchema = z
  .object({
    category: z.enum(FEEDBACK_CATEGORIES).optional(),
    title: z.string().trim().max(120).optional(),
    description: z.string().max(10_000).optional(),
    full_prompt: z.string().max(10_000).optional(),
    prompt: z.string().max(10_000).optional(),
    view_id: z.string().trim().max(120).nullable().optional(),
    viewId: z.string().trim().max(120).nullable().optional(),
    source_route: z.string().trim().max(120).nullable().optional(),
    department: z.string().trim().max(120).nullable().optional(),
    priority: z.enum(FEEDBACK_PRIORITIES).optional(),
  })
  .strict();

const feedbackListQuerySchema = z.object({
  scope: z.enum(["mine", "all"]).optional(),
  mine: z.enum(["true", "false", "1", "0"]).optional(),
  status: z.enum(FEEDBACK_STATUSES).optional(),
  category: z.enum(FEEDBACK_CATEGORIES).optional(),
  priority: z.enum(FEEDBACK_PRIORITIES).optional(),
  view_id: z.string().trim().max(120).optional(),
  viewId: z.string().trim().max(120).optional(),
  department: z.string().trim().max(120).optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
});

const feedbackTriageBodySchema = z
  .object({
    feedback_id: z.string().trim().min(1).max(160).optional(),
    feedbackId: z.string().trim().min(1).max(160).optional(),
    status: z.enum(FEEDBACK_STATUSES).optional(),
    triage_note: z.string().max(1_000).nullable().optional(),
    triageNote: z.string().max(1_000).nullable().optional(),
    priority: z.enum(FEEDBACK_PRIORITIES).optional(),
    category: z.enum(FEEDBACK_CATEGORIES).optional(),
    title: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

const visualAnnotationSchema = z
  .object({
    id: z.string().max(64).optional(),
    type: z.enum(["box", "arrow", "freehand", "pin"]),
    color: z.string().max(40).optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    width: z.number().finite().optional(),
    height: z.number().finite().optional(),
    x2: z.number().finite().optional(),
    y2: z.number().finite().optional(),
    points: z
      .array(z.object({ x: z.number().finite(), y: z.number().finite() }).strict())
      .max(120)
      .optional(),
    text: z.string().max(280).optional(),
  })
  .strict();

const visualProposeBodySchema = z
  .object({
    componentId: z.string().trim().min(1).max(80),
    prompt: z.string().min(1).max(2_000),
    customCss: z.string().max(MAX_VISUAL_CUSTOM_CSS_BYTES).optional(),
    cssVars: z.record(z.string().max(80), z.unknown()).optional(),
    mode: z.enum(["auto", "local", "deterministic", "live_llm", "external", "model_router"]).optional(),
    route: z.string().trim().max(200).optional(),
    annotations: z.array(visualAnnotationSchema).max(24).optional(),
  })
  .strict();

const visualRefineBodySchema = z
  .object({
    prompt: z.string().min(1).max(2_000),
    customCss: z.string().max(MAX_VISUAL_CUSTOM_CSS_BYTES).optional(),
    cssVars: z.record(z.string().max(80), z.unknown()).optional(),
    mode: z.enum(["auto", "local", "deterministic", "live_llm", "external", "model_router"]).optional(),
    annotations: z.array(visualAnnotationSchema).max(24).optional(),
  })
  .strict();

function stripControlCharsKeepNewlines(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

function sanitizeSingleLine(raw: string, maxLength: number): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length <= maxLength ? cleaned : cleaned.slice(0, maxLength).trimEnd();
}

function deriveFeedbackTitle(description: string, explicitTitle?: string): string {
  if (explicitTitle) {
    const clean = sanitizeSingleLine(explicitTitle, 120);
    if (clean.length > 0) return clean;
  }
  const firstLine =
    description
      .split("\n")
      .map((line) => sanitizeSingleLine(line, 120))
      .find((line) => line.length > 0) ?? sanitizeSingleLine(description, 120);
  return firstLine || "Workspace Feedback";
}

function isFeedbackTriageRole(role: ActorContext["role"]): boolean {
  return role === "owner" || role === "administrator";
}

function assertVisualEditorOwner(actor: ActorContext): void {
  if (actor.role !== "owner") {
    throw new AuthorizationError(
      403,
      "FORBIDDEN_ROLE",
      `Role '${actor.role}' is not authorized to mutate AI Visual Editor styles; strictly 'owner' role is required.`,
    );
  }
}

function assertSafeLiveAiMode(mode?: string): void {
  if (mode === "live_llm" || mode === "external" || mode === "model_router") {
    if (process.env.ALLOW_LIVE_AI_PROVIDERS !== "true") {
      throw new UiPlatformError(
        423,
        "EXTERNAL_AI_PROVIDER_NOT_AUTHORIZED",
        "External LLM providers are locked fail-closed until ALLOW_LIVE_AI_PROVIDERS=true.",
      );
    }
    throw new UiPlatformError(
      501,
      "EXTERNAL_AI_TRANSPORT_DEFERRED",
      "Outbound LLM transport is deferred; use deterministic local visual editor mode.",
    );
  }
}

function handleUiPlatformRouteError(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const requestId = (req as Request & { requestId?: string }).requestId;
  if (
    err instanceof AuthenticationError ||
    err instanceof AuthorizationError ||
    err instanceof DatabaseConflictError ||
    err instanceof UiPlatformError
  ) {
    res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      ...(requestId ? { requestId } : {}),
    });
    return;
  }
  next(err);
}

async function recordDeniedBestEffort(
  gateway: DocumentGateway,
  actor: ActorContext,
  action: string,
  targetType: string,
  summary: string,
  metadata?: Record<string, unknown>,
): Promise<void> {
  try {
    await gateway.recordAudit(actor, {
      tenantId: actor.tenantId,
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
      actorRole: actor.role,
      source: "manual",
      action,
      outcome: "denied",
      targetType,
      summary,
      metadata,
    });
  } catch {
    // Best-effort denied audit logging must never mask 403 responses.
  }
}

// =============================================================================
// Express Route Registration
// =============================================================================

export interface UiPlatformRoutesDeps {
  gateway: DocumentGateway;
  getActor: (req: Request) => ActorContext;
  db?: PgDatabaseAdapter;
  store?: UiPlatformStore;
}

export function registerUiPlatformRoutes(app: Express, deps: UiPlatformRoutesDeps): void {
  const { gateway, getActor } = deps;
  const store: UiPlatformStore =
    deps.store ?? (deps.db ? new UiPlatformRepository(deps.db) : createInMemoryUiPlatformStore());

  // ---------------------------------------------------------------------------
  // 1. UI Layout & Per-User Preferences: /api/ui-layout/:key
  // ---------------------------------------------------------------------------

  app.get("/api/ui-layout/:key", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const key = String(req.params.key ?? "").trim();
      if (!PAGE_KEY_RE.test(key)) {
        res.status(400).json({ error: "Invalid page key", code: "INVALID_PAGE_KEY" });
        return;
      }
      const layout = await store.getUiPreference({
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        userId: actor.userId,
        pageKey: key,
      });
      res.json({ layout });
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });

  const handleSaveUiLayout = async (req: Request, res: Response, next: NextFunction) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const key = String(req.params.key ?? "").trim();
      if (!PAGE_KEY_RE.test(key)) {
        res.status(400).json({ error: "Invalid page key", code: "INVALID_PAGE_KEY" });
        return;
      }
      if (!isPlainObject(req.body)) {
        res.status(400).json({ error: "Request body must be a JSON object", code: "VALIDATION_ERROR" });
        return;
      }

      const rawElements = req.body.elements;
      const rawSettings = req.body.settings;
      if (rawElements === undefined && rawSettings === undefined) {
        res.status(400).json({
          error: "At least one of 'elements' or 'settings' is required.",
          code: "VALIDATION_ERROR",
        });
        return;
      }
      if (rawElements !== undefined && !Array.isArray(rawElements)) {
        res.status(400).json({ error: "elements must be an array", code: "VALIDATION_ERROR" });
        return;
      }
      if (rawSettings !== undefined && !isPlainObject(rawSettings)) {
        res.status(400).json({ error: "settings must be a JSON object", code: "VALIDATION_ERROR" });
        return;
      }

      const elements = rawElements ?? [];
      const settings = rawSettings ?? {};
      if (elements.length > MAX_UI_LAYOUT_ELEMENTS) {
        res.status(400).json({
          error: `elements exceeds ${MAX_UI_LAYOUT_ELEMENTS} entries`,
          code: "ELEMENTS_LIMIT_EXCEEDED",
        });
        return;
      }

      const payloadBytes = Buffer.byteLength(JSON.stringify({ elements, settings }), "utf8");
      if (payloadBytes > MAX_UI_LAYOUT_BYTES) {
        res.status(400).json({
          error: `UI layout payload exceeds ${MAX_UI_LAYOUT_BYTES} bytes (64 KB) limit.`,
          code: "LAYOUT_PAYLOAD_TOO_LARGE",
        });
        return;
      }

      const isLocked = Boolean(req.body.is_locked ?? req.body.isLocked ?? false);
      const layout = await store.upsertUiPreference({
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        userId: actor.userId,
        pageKey: key,
        elements,
        settings,
        isLocked,
      });
      res.json({ layout });
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  };

  app.post("/api/ui-layout/:key", handleSaveUiLayout);
  app.put("/api/ui-layout/:key", handleSaveUiLayout);

  app.delete("/api/ui-layout/:key", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const key = String(req.params.key ?? "").trim();
      if (!PAGE_KEY_RE.test(key)) {
        res.status(400).json({ error: "Invalid page key", code: "INVALID_PAGE_KEY" });
        return;
      }
      const deleted = await store.deleteUiPreference({
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        userId: actor.userId,
        pageKey: key,
      });
      res.json({
        deleted,
        page_key: key,
        message: deleted ? "Layout reset" : "No layout found",
      });
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });

  // ---------------------------------------------------------------------------
  // 2. Feedback & Admin/Owner Triage: /api/v1/feedback
  // ---------------------------------------------------------------------------

  app.get("/api/v1/feedback", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const parsed = feedbackListQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid feedback query parameters",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }

      const canTriage = isFeedbackTriageRole(actor.role);
      const { scope, mine } = parsed.data;
      if (scope === "all" && !canTriage) {
        await recordDeniedBestEffort(
          gateway,
          actor,
          "ui_feedback.triage_list_denied",
          "ui_feedback",
          `Role '${actor.role}' denied listing all tenant feedback submissions.`,
        );
        throw new AuthorizationError(
          403,
          "FORBIDDEN_ROLE",
          `Role '${actor.role}' cannot list all workspace feedback; owner or administrator role required.`,
        );
      }

      const mineOnly = mine === "true" || mine === "1" || scope === "mine";
      const includeAll = canTriage && !mineOnly;
      const result = await store.listFeedback({
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        userId: actor.userId,
        includeAll,
        status: parsed.data.status,
        category: parsed.data.category,
        priority: parsed.data.priority,
        viewId: parsed.data.view_id ?? parsed.data.viewId,
        department: parsed.data.department,
        query: parsed.data.q,
        limit: parsed.data.limit,
        offset: parsed.data.offset,
      });

      res.json({
        items: result.items,
        counts: result.counts,
        total: result.counts.total,
        canTriage,
      });
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });

  app.post("/api/v1/feedback", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const parsed = feedbackCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid feedback payload",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }

      const rawDesc =
        parsed.data.description ?? parsed.data.full_prompt ?? parsed.data.prompt ?? "";
      const cleanDesc = stripControlCharsKeepNewlines(rawDesc).trim();
      if (!cleanDesc) {
        res.status(400).json({
          error: "Feedback description is required.",
          code: "INVALID_DESCRIPTION",
        });
        return;
      }

      const title = deriveFeedbackTitle(cleanDesc, parsed.data.title);
      const category = parsed.data.category ?? "opinion";
      const priority = parsed.data.priority ?? "normal";
      const viewId =
        parsed.data.view_id ?? parsed.data.viewId ?? parsed.data.source_route ?? null;
      const department = parsed.data.department ?? null;

      const item = await store.createFeedback({
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        userId: actor.userId,
        category,
        title,
        description: cleanDesc,
        viewId: viewId && viewId.length > 0 ? sanitizeSingleLine(viewId, 120) : null,
        department: department && department.length > 0 ? sanitizeSingleLine(department, 120) : null,
        priority,
      });

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "ui_feedback.submitted",
        outcome: "success",
        targetType: "ui_feedback",
        summary: `Submitted ${item.category} feedback '${item.title}' (${item.feedback_id}).`,
        metadata: {
          feedbackId: item.feedback_id,
          category: item.category,
          priority: item.priority,
          viewId: item.view_id,
          department: item.department,
        },
      });

      res.status(201).json({ item });
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });

  const handleTriageFeedback = async (req: Request, res: Response, next: NextFunction) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      if (!isFeedbackTriageRole(actor.role)) {
        await recordDeniedBestEffort(
          gateway,
          actor,
          "ui_feedback.triage_denied",
          "ui_feedback",
          `Role '${actor.role}' denied triaging feedback.`,
        );
        throw new AuthorizationError(
          403,
          "FORBIDDEN_ROLE",
          `Role '${actor.role}' cannot triage feedback; owner or administrator role required.`,
        );
      }

      const parsed = feedbackTriageBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid feedback triage payload",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }

      const paramId = typeof req.params.id === "string" ? req.params.id.trim() : "";
      const bodyId = parsed.data.feedback_id ?? parsed.data.feedbackId ?? "";
      const feedbackId = paramId || bodyId;
      if (!feedbackId || !SAFE_ID_PARAM_RE.test(feedbackId)) {
        res.status(400).json({ error: "Valid feedback id is required", code: "INVALID_FEEDBACK_ID" });
        return;
      }

      const hasTriageNote =
        parsed.data.triage_note !== undefined || parsed.data.triageNote !== undefined;
      const rawNote =
        parsed.data.triage_note !== undefined ? parsed.data.triage_note : parsed.data.triageNote;
      const cleanNote =
        typeof rawNote === "string"
          ? stripControlCharsKeepNewlines(rawNote).trim() || null
          : null;

      if (
        !parsed.data.status &&
        !hasTriageNote &&
        !parsed.data.priority &&
        !parsed.data.category &&
        !parsed.data.title
      ) {
        res.status(400).json({
          error: "At least one triage update field (status, triage_note, priority, category, title) is required.",
          code: "VALIDATION_ERROR",
        });
        return;
      }

      const item = await store.triageFeedback({
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        feedbackId,
        reviewedBy: actor.userId,
        status: parsed.data.status,
        triageNote: cleanNote,
        updateTriageNote: hasTriageNote,
        priority: parsed.data.priority,
        category: parsed.data.category,
        title: parsed.data.title ? sanitizeSingleLine(parsed.data.title, 120) : undefined,
      });

      if (!item) {
        res.status(404).json({ error: "Feedback item not found", code: "FEEDBACK_NOT_FOUND" });
        return;
      }

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "ui_feedback.triaged",
        outcome: "success",
        targetType: "ui_feedback",
        summary: `Triaged feedback '${item.title}' (${item.feedback_id}) -> status=${item.status}.`,
        metadata: {
          feedbackId: item.feedback_id,
          status: item.status,
          priority: item.priority,
        },
      });

      res.json({ item });
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  };

  app.patch("/api/v1/feedback", handleTriageFeedback);
  app.patch("/api/v1/feedback/:id", handleTriageFeedback);

  // ---------------------------------------------------------------------------
  // 3. AI Visual Editor: /api/v1/ai-visual-editor/*
  // ---------------------------------------------------------------------------

  app.get("/api/v1/ai-visual-editor/status", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const overrides = await store.listVisualOverrides(actor.tenantId);
      res.json({
        enabled: true,
        componentCount: AI_VISUAL_EDITOR_COMPONENTS.length,
        activeOverrideCount: Object.keys(overrides).length,
        canEdit: actor.role === "owner",
        allowLiveAiProviders: process.env.ALLOW_LIVE_AI_PROVIDERS === "true",
        modelRouterConfigured: false,
      });
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });

  app.get("/api/v1/ai-visual-editor/components", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const overrides = await store.listVisualOverrides(actor.tenantId);
      res.json({
        components: AI_VISUAL_EDITOR_COMPONENTS,
        overrides,
        canEdit: actor.role === "owner",
      });
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });

  app.get("/api/v1/ai-visual-editor/overrides", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const overrides = await store.listVisualOverrides(actor.tenantId);
      res.json({
        overrides,
        canEdit: actor.role === "owner",
      });
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });

  app.post("/api/v1/ai-visual-editor/propose", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      try {
        assertVisualEditorOwner(actor);
      } catch (authErr) {
        await recordDeniedBestEffort(
          gateway,
          actor,
          "ai_visual_editor.access_denied",
          "ui_visual_editor",
          `Role '${actor.role}' denied proposing AI visual edit.`,
        );
        throw authErr;
      }

      const parsed = visualProposeBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid visual edit proposal payload",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }

      assertSafeLiveAiMode(parsed.data.mode);
      const component = REGISTERED_COMPONENT_MAP.get(parsed.data.componentId);
      if (!component) {
        res.status(400).json({
          error: `Unknown registered visual component '${parsed.data.componentId}'.`,
          code: "INVALID_COMPONENT",
        });
        return;
      }

      const safePrompt = assertSafeVisualPrompt(parsed.data.prompt);
      const annotationNotes = (parsed.data.annotations ?? [])
        .map((ann) => ann.text?.trim())
        .filter((txt): txt is string => Boolean(txt && txt.length > 0))
        .map((txt) => assertSafeVisualPrompt(txt));
      const combinedPrompt =
        annotationNotes.length > 0 ? `${safePrompt} ${annotationNotes.join(" ")}` : safePrompt;
      const explicitCss = sanitizeVisualOverrideCss(parsed.data.customCss);
      const explicitVars = sanitizeCssVarOverrides(parsed.data.cssVars);

      const overrides = await store.listVisualOverrides(actor.tenantId);
      const current = overrides[component.componentId];

      const generated = generateDeterministicVisualProposal({
        component,
        prompt: combinedPrompt,
        baseCss: current?.customCss ?? "",
        baseVars: current?.cssVars ?? {},
        explicitCss,
        explicitVars,
      });

      const proposal = await store.createVisualProposal({
        tenantId: actor.tenantId,
        componentId: component.componentId,
        prompt: safePrompt,
        proposedCss: generated.proposedCss,
        proposedVars: generated.proposedVars,
        summary: generated.summary,
        warnings: generated.warnings,
        createdBy: actor.userId,
      });

      res.status(201).json({ proposal });
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });

  app.get("/api/v1/ai-visual-editor/proposals/:id", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      assertVisualEditorOwner(actor);
      const id = String(req.params.id ?? "").trim();
      if (!SAFE_ID_PARAM_RE.test(id)) {
        res.status(400).json({ error: "Invalid proposal id", code: "INVALID_PROPOSAL_ID" });
        return;
      }
      const proposal = await store.getVisualProposal(actor.tenantId, id);
      if (!proposal) {
        res.status(404).json({ error: "Visual edit proposal not found", code: "PROPOSAL_NOT_FOUND" });
        return;
      }
      res.json({ proposal });
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });

  app.post("/api/v1/ai-visual-editor/proposals/:id/refine", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      try {
        assertVisualEditorOwner(actor);
      } catch (authErr) {
        await recordDeniedBestEffort(
          gateway,
          actor,
          "ai_visual_editor.access_denied",
          "ui_visual_editor",
          `Role '${actor.role}' denied refining AI visual edit.`,
        );
        throw authErr;
      }

      const id = String(req.params.id ?? "").trim();
      if (!SAFE_ID_PARAM_RE.test(id)) {
        res.status(400).json({ error: "Invalid proposal id", code: "INVALID_PROPOSAL_ID" });
        return;
      }
      const parsed = visualRefineBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid visual edit refinement payload",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }

      assertSafeLiveAiMode(parsed.data.mode);
      const existing = await store.getVisualProposal(actor.tenantId, id);
      if (!existing) {
        res.status(404).json({ error: "Visual edit proposal not found", code: "PROPOSAL_NOT_FOUND" });
        return;
      }
      if (existing.status !== "proposed") {
        res.status(409).json({
          error: `Proposal cannot be refined in status '${existing.status}'.`,
          code: "PROPOSAL_CONFLICT",
        });
        return;
      }
      const component = REGISTERED_COMPONENT_MAP.get(existing.componentId);
      if (!component) {
        res.status(400).json({ error: "Unknown component on proposal", code: "INVALID_COMPONENT" });
        return;
      }

      const safePrompt = assertSafeVisualPrompt(parsed.data.prompt);
      const annotationNotes = (parsed.data.annotations ?? [])
        .map((ann) => ann.text?.trim())
        .filter((txt): txt is string => Boolean(txt && txt.length > 0))
        .map((txt) => assertSafeVisualPrompt(txt));
      const combinedPrompt =
        annotationNotes.length > 0 ? `${safePrompt} ${annotationNotes.join(" ")}` : safePrompt;
      const explicitCss = sanitizeVisualOverrideCss(parsed.data.customCss);
      const explicitVars = sanitizeCssVarOverrides(parsed.data.cssVars);

      const generated = generateDeterministicVisualProposal({
        component,
        prompt: combinedPrompt,
        baseCss: existing.proposedCss,
        baseVars: existing.proposedVars,
        explicitCss,
        explicitVars,
      });

      const proposal = await store.createVisualProposal({
        tenantId: actor.tenantId,
        componentId: component.componentId,
        prompt: safePrompt,
        proposedCss: generated.proposedCss,
        proposedVars: generated.proposedVars,
        summary: generated.summary,
        warnings: generated.warnings,
        createdBy: actor.userId,
        supersedeProposalId: existing.proposalId,
      });

      res.status(201).json({ proposal });
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });

  app.post("/api/v1/ai-visual-editor/proposals/:id/apply", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      try {
        assertVisualEditorOwner(actor);
      } catch (authErr) {
        await recordDeniedBestEffort(
          gateway,
          actor,
          "ai_visual_editor.access_denied",
          "ui_visual_editor",
          `Role '${actor.role}' denied applying AI visual edit.`,
        );
        throw authErr;
      }

      const id = String(req.params.id ?? "").trim();
      if (!SAFE_ID_PARAM_RE.test(id)) {
        res.status(400).json({ error: "Invalid proposal id", code: "INVALID_PROPOSAL_ID" });
        return;
      }

      // Defense-in-depth: re-sanitize stored proposal CSS & vars before applying
      const existing = await store.getVisualProposal(actor.tenantId, id);
      if (existing) {
        sanitizeVisualOverrideCss(existing.proposedCss);
        sanitizeCssVarOverrides(existing.proposedVars);
      }

      const result = await store.applyVisualProposal({
        tenantId: actor.tenantId,
        proposalId: id,
        appliedBy: actor.userId,
      });

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "ai_visual_editor.applied",
        outcome: "success",
        targetType: "ui_visual_editor",
        revisionAfter: result.revision.revisionNumber,
        summary: `Applied AI visual edit rev #${result.revision.revisionNumber} to '${result.revision.componentId}': ${result.revision.summary}`,
        metadata: {
          componentId: result.revision.componentId,
          revisionId: result.revision.revisionId,
          proposalId: result.revision.proposalId,
        },
      });

      res.json(result);
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });

  app.post("/api/v1/ai-visual-editor/proposals/:id/discard", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      assertVisualEditorOwner(actor);
      const id = String(req.params.id ?? "").trim();
      if (!SAFE_ID_PARAM_RE.test(id)) {
        res.status(400).json({ error: "Invalid proposal id", code: "INVALID_PROPOSAL_ID" });
        return;
      }
      const proposal = await store.discardVisualProposal(actor.tenantId, id);
      res.json({ discarded: true, proposal });
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });

  app.get("/api/v1/ai-visual-editor/revisions", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      assertVisualEditorOwner(actor);
      const componentId =
        typeof req.query.componentId === "string" && req.query.componentId.trim()
          ? req.query.componentId.trim()
          : undefined;
      if (componentId && !REGISTERED_COMPONENT_MAP.has(componentId)) {
        res.status(400).json({ error: `Unknown component '${componentId}'.`, code: "INVALID_COMPONENT" });
        return;
      }
      const rawLimit =
        typeof req.query.limit === "string" && /^\d+$/.test(req.query.limit.trim())
          ? Number(req.query.limit.trim())
          : undefined;
      const revisions = await store.listVisualRevisions(actor.tenantId, {
        componentId,
        limit: rawLimit,
      });
      res.json({ revisions });
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });

  app.post("/api/v1/ai-visual-editor/revisions/:id/rollback", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      try {
        assertVisualEditorOwner(actor);
      } catch (authErr) {
        await recordDeniedBestEffort(
          gateway,
          actor,
          "ai_visual_editor.access_denied",
          "ui_visual_editor",
          `Role '${actor.role}' denied rolling back AI visual edit.`,
        );
        throw authErr;
      }

      const id = String(req.params.id ?? "").trim();
      if (!SAFE_ID_PARAM_RE.test(id)) {
        res.status(400).json({ error: "Invalid revision id", code: "INVALID_REVISION_ID" });
        return;
      }
      const result = await store.rollbackVisualRevision({
        tenantId: actor.tenantId,
        revisionId: id,
        appliedBy: actor.userId,
        isValidComponentId: (compId) => REGISTERED_COMPONENT_MAP.has(compId),
      });

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "ai_visual_editor.rolled_back",
        outcome: "success",
        targetType: "ui_visual_editor",
        revisionAfter: result.revision.revisionNumber,
        summary: `Rolled back visual override on '${result.revision.componentId}' (rev #${result.revision.revisionNumber}).`,
        metadata: {
          componentId: result.revision.componentId,
          revisionId: result.revision.revisionId,
          targetRevisionId: id,
        },
      });

      res.json(result);
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });

  app.post("/api/v1/ai-visual-editor/components/:componentId/reset", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      try {
        assertVisualEditorOwner(actor);
      } catch (authErr) {
        await recordDeniedBestEffort(
          gateway,
          actor,
          "ai_visual_editor.access_denied",
          "ui_visual_editor",
          `Role '${actor.role}' denied resetting AI visual component.`,
        );
        throw authErr;
      }

      const componentId = String(req.params.componentId ?? "").trim();
      const component = REGISTERED_COMPONENT_MAP.get(componentId);
      if (!component) {
        res.status(400).json({ error: `Unknown component '${componentId}'.`, code: "INVALID_COMPONENT" });
        return;
      }

      const result = await store.resetVisualComponent({
        tenantId: actor.tenantId,
        componentId: component.componentId,
        appliedBy: actor.userId,
        summary: `Reset ${component.label} styling to workspace defaults`,
      });

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "ai_visual_editor.reset",
        outcome: "success",
        targetType: "ui_visual_editor",
        revisionAfter: result.revision.revisionNumber,
        summary: `Reset visual overrides for '${component.componentId}' (rev #${result.revision.revisionNumber}).`,
        metadata: {
          componentId: component.componentId,
          revisionId: result.revision.revisionId,
        },
      });

      res.json(result);
    } catch (err) {
      handleUiPlatformRouteError(err, req, res, next);
    }
  });
}
