import { formatApiErrorMessage, safeReadJson } from "../../lib/apiClient.ts";

export type AnnotationKind = "box" | "arrow" | "freehand" | "pin";

export interface AnnotationPoint {
  x: number;
  y: number;
}

export interface AnnotationItem {
  id: string;
  type: AnnotationKind;
  color?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  x2?: number;
  y2?: number;
  points?: AnnotationPoint[];
  text?: string;
}

export type EditorInteractionMode = "select" | "annotate" | "browse";

export interface EditableComponentDefinition {
  componentId: string;
  label: string;
  category: string;
  description: string;
  selectors: string[];
  defaultVars: Record<string, string>;
  allowedProperties: string[];
}

export interface ActiveComponentOverride {
  componentId: string;
  cssVars: Record<string, string>;
  customCss: string;
  revisionNumber: number;
  activeRevisionId?: string | null;
  updatedBy?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface VisualEditProposalRecord {
  proposalId: string;
  tenantId?: string;
  componentId: string;
  prompt: string;
  proposedCss: string;
  proposedVars: Record<string, string>;
  summary: string;
  warnings: string[];
  status: "proposed" | "applied" | "discarded" | "failed";
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface VisualEditRevisionRecord {
  revisionId: string;
  tenantId?: string;
  componentId: string;
  proposalId: string | null;
  revisionNumber: number;
  previousCss: string;
  previousVars: Record<string, string>;
  appliedCss: string;
  appliedVars: Record<string, string>;
  summary: string;
  appliedBy?: string;
  createdAt: string;
}

const BASE = "/api/v1/ai-visual-editor";

const SAFE_COMPONENT_ID_RE = /^[a-z0-9_-]{1,64}$/i;
const SAFE_CSS_VAR_NAME_RE = /^--(?:pm|aios)-[a-z0-9-]{1,48}$/;
const SAFE_SELECTOR_RE =
  /^(?:\[data-ai-component-id="[a-z0-9_-]+"\]|\.[a-z0-9_-]+|#[a-z0-9_-]+)$/i;
const UNSAFE_CSS_VALUE_RE =
  /(?:url\s*\(|expression\s*\(|@import|@charset|@namespace|javascript:|vbscript:|data:|behavior\s*:|-moz-binding|<script|<\/style|[<>\\]|\0)/i;
const SAFE_VALUE_CHARS_RE = /^[#a-z0-9\s.,()%+\-/*"'_]+$/i;

export const SAFE_CSS_PROPERTIES: ReadonlySet<string> = new Set([
  "background",
  "background-color",
  "color",
  "border",
  "border-color",
  "border-width",
  "border-style",
  "border-radius",
  "box-shadow",
  "backdrop-filter",
  "opacity",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "gap",
  "row-gap",
  "column-gap",
  "font-size",
  "font-weight",
  "letter-spacing",
  "line-height",
  "filter",
]);

export function sanitizeCssVarValue(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 160) return null;
  if (trimmed.includes(";") || trimmed.includes("{") || trimmed.includes("}")) return null;
  if (UNSAFE_CSS_VALUE_RE.test(trimmed)) return null;
  if (!SAFE_VALUE_CHARS_RE.test(trimmed)) return null;
  return trimmed;
}

export function sanitizeCssVarsMap(
  raw: Record<string, unknown> | undefined | null,
): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!SAFE_CSS_VAR_NAME_RE.test(key)) continue;
    const safeVal = sanitizeCssVarValue(value);
    if (safeVal !== null) {
      clean[key] = safeVal;
    }
  }
  return clean;
}

export function sanitizeCustomCssDeclarations(rawCss: unknown): string {
  if (typeof rawCss !== "string" || !rawCss.trim()) return "";
  if (rawCss.includes("{") || rawCss.includes("}")) {
    return "";
  }
  const safeParts: string[] = [];
  for (const segment of rawCss.split(";")) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) continue;
    const prop = trimmed.slice(0, colonIdx).trim().toLowerCase();
    const val = trimmed.slice(colonIdx + 1).trim();
    if (!SAFE_CSS_PROPERTIES.has(prop)) continue;
    const safeVal = sanitizeCssVarValue(val);
    if (safeVal === null) continue;
    safeParts.push(`${prop}: ${safeVal}`);
  }
  return safeParts.join("; ");
}

export function buildSafeOverrideStylesheet(
  overrides: Record<string, ActiveComponentOverride>,
  components: ReadonlyArray<EditableComponentDefinition>,
): string {
  const componentById = new Map(components.map((c) => [c.componentId, c]));
  const rules: string[] = [];

  for (const [componentId, override] of Object.entries(overrides)) {
    if (!SAFE_COMPONENT_ID_RE.test(componentId)) continue;
    const cleanVars = sanitizeCssVarsMap(override.cssVars);
    const cleanCss = sanitizeCustomCssDeclarations(override.customCss);

    const varDecls = Object.entries(cleanVars).map(([k, v]) => `${k}: ${v}`);
    const decls = [...varDecls, ...(cleanCss ? [cleanCss] : [])];
    if (decls.length === 0) continue;

    const def = componentById.get(componentId);
    const selectors = new Set<string>([`[data-ai-component-id="${componentId}"]`]);
    for (const sel of def?.selectors ?? []) {
      const trimmed = sel.trim();
      if (SAFE_SELECTOR_RE.test(trimmed)) {
        selectors.add(trimmed);
      }
    }

    rules.push(`${Array.from(selectors).join(", ")} { ${decls.join("; ")}; }`);
  }

  return rules.join("\n");
}

export class VisualEditorApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function requestJson<T>(
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<T> {
  const res = await fetch(url, {
    method: options.method ?? "GET",
    credentials: "include",
    headers: {
      ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(options.headers ?? {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });

  const data = await safeReadJson(res);
  if (!res.ok) {
    throw new VisualEditorApiError(
      res.status,
      formatApiErrorMessage(res, data, `Visual Editor request failed (HTTP ${res.status})`),
    );
  }
  return data as unknown as T;
}

export const visualEditorApi = {
  getStatus(apiHeaders?: Record<string, string>): Promise<{
    enabled: boolean;
    componentCount: number;
    activeOverrideCount: number;
    canEdit: boolean;
    allowLiveAiProviders?: boolean;
    modelRouterConfigured?: boolean;
  }> {
    return requestJson(`${BASE}/status`, { headers: apiHeaders });
  },

  getComponents(apiHeaders?: Record<string, string>): Promise<{
    components: EditableComponentDefinition[];
    overrides: Record<string, ActiveComponentOverride>;
    canEdit: boolean;
  }> {
    return requestJson(`${BASE}/components`, { headers: apiHeaders });
  },

  getOverrides(apiHeaders?: Record<string, string>): Promise<{
    overrides: Record<string, ActiveComponentOverride>;
    canEdit: boolean;
  }> {
    return requestJson(`${BASE}/overrides`, { headers: apiHeaders });
  },

  propose(
    input: {
      componentId: string;
      prompt: string;
      route?: string;
      annotations?: AnnotationItem[];
      cssVars?: Record<string, string>;
      customCss?: string;
    },
    apiHeaders?: Record<string, string>,
  ): Promise<{ proposal: VisualEditProposalRecord }> {
    return requestJson(`${BASE}/propose`, {
      method: "POST",
      headers: apiHeaders,
      body: input,
    });
  },

  getProposal(
    proposalId: string,
    apiHeaders?: Record<string, string>,
  ): Promise<{ proposal: VisualEditProposalRecord }> {
    return requestJson(`${BASE}/proposals/${encodeURIComponent(proposalId)}`, {
      headers: apiHeaders,
    });
  },

  refineProposal(
    proposalId: string,
    input: { prompt: string; annotations?: AnnotationItem[] },
    apiHeaders?: Record<string, string>,
  ): Promise<{ proposal: VisualEditProposalRecord }> {
    return requestJson(`${BASE}/proposals/${encodeURIComponent(proposalId)}/refine`, {
      method: "POST",
      headers: apiHeaders,
      body: input,
    });
  },

  applyProposal(
    proposalId: string,
    apiHeaders?: Record<string, string>,
  ): Promise<{
    revision: VisualEditRevisionRecord;
    overrides: Record<string, ActiveComponentOverride>;
  }> {
    return requestJson(`${BASE}/proposals/${encodeURIComponent(proposalId)}/apply`, {
      method: "POST",
      headers: apiHeaders,
      body: {},
    });
  },

  discardProposal(
    proposalId: string,
    apiHeaders?: Record<string, string>,
  ): Promise<{ discarded: boolean; proposal: VisualEditProposalRecord }> {
    return requestJson(`${BASE}/proposals/${encodeURIComponent(proposalId)}/discard`, {
      method: "POST",
      headers: apiHeaders,
      body: {},
    });
  },

  listRevisions(
    componentId?: string,
    apiHeaders?: Record<string, string>,
  ): Promise<{ revisions: VisualEditRevisionRecord[] }> {
    const qs = componentId ? `?componentId=${encodeURIComponent(componentId)}` : "";
    return requestJson(`${BASE}/revisions${qs}`, { headers: apiHeaders });
  },

  rollbackRevision(
    revisionId: string,
    apiHeaders?: Record<string, string>,
  ): Promise<{
    revision: VisualEditRevisionRecord;
    overrides: Record<string, ActiveComponentOverride>;
  }> {
    return requestJson(`${BASE}/revisions/${encodeURIComponent(revisionId)}/rollback`, {
      method: "POST",
      headers: apiHeaders,
      body: {},
    });
  },

  resetComponent(
    componentId: string,
    apiHeaders?: Record<string, string>,
  ): Promise<{
    revision: VisualEditRevisionRecord;
    overrides: Record<string, ActiveComponentOverride>;
  }> {
    return requestJson(`${BASE}/components/${encodeURIComponent(componentId)}/reset`, {
      method: "POST",
      headers: apiHeaders,
      body: {},
    });
  },
};
