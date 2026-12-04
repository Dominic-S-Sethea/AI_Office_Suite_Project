import type { WorkspaceRole } from "./core.ts";

export type UxTelemetryEventType =
  | "page_view"
  | "feature_use"
  | "funnel_step"
  | "friction_signal"
  | "error"
  | "performance"
  | "feedback_link";

export type UxTelemetryOutcome =
  | "success"
  | "cancelled"
  | "abandoned"
  | "error"
  | "friction";

export type UxTelemetryViewportBucket =
  | "mobile"
  | "tablet"
  | "desktop"
  | "ultrawide";

export type UxTelemetryStudioId =
  | "documents"
  | "spreadsheets"
  | "presentations"
  | "analytics"
  | "appearance"
  | "shell";

export type UxTelemetryLocale = "en" | "km" | "bilingual";

export type UxTelemetryHealthStatus = "healthy" | "watch" | "needs_attention";

export type UxTelemetryMetadataPrimitive = string | number | boolean;
export type UxTelemetryMetadataMap = Record<string, UxTelemetryMetadataPrimitive>;

export interface PlatformTrackedFeatureDescriptor {
  featureArea: string;
  label: string;
  studioId: UxTelemetryStudioId;
  description: string;
}

export const PLATFORM_TRACKED_FEATURES: readonly PlatformTrackedFeatureDescriptor[] = [
  {
    featureArea: "document_editor",
    label: "Document Studio",
    studioId: "documents",
    description: "Bilingual EN/KM document authoring, TipTap editing, saving, and DOCX/PDF export.",
  },
  {
    featureArea: "spreadsheet_studio",
    label: "Spreadsheet Studio",
    studioId: "spreadsheets",
    description: "Workbook grid, formulas, USD/KHR currencies, and AI spreadsheet proposals.",
  },
  {
    featureArea: "presentation_studio",
    label: "Presentation Studio",
    studioId: "presentations",
    description: "Slide deck stage, layout editing, speaker notes, and PPTX/PDF export.",
  },
  {
    featureArea: "powerbi_studio",
    label: "BI & Power BI Canvas",
    studioId: "analytics",
    description: "Interactive dashboards, slicers, chart tiles, and deterministic SVG diagrams.",
  },
  {
    featureArea: "data_explorer",
    label: "Data Explorer & Pivot",
    studioId: "analytics",
    description: "CSV/XLSX upload, pivot tables, correlations, anomalies, and what-if forecasting.",
  },
  {
    featureArea: "data_prep",
    label: "Data Preparation",
    studioId: "documents",
    description: "Staging datasets, profiling anomalies, and schema quality validation.",
  },
  {
    featureArea: "ai_voice_dock",
    label: "AI & Voice Dock",
    studioId: "documents",
    description: "Bilingual AI suggestions, voice commands, and embedded MCP drawer.",
  },
  {
    featureArea: "command_palette",
    label: "Command Palette (Ctrl+K)",
    studioId: "shell",
    description: "Keyboard-first navigation, quick studio switches, and command discovery.",
  },
  {
    featureArea: "guided_navigation",
    label: "Guided Tour & Help",
    studioId: "shell",
    description: "Interactive step-by-step workspace walkthroughs and help triggers.",
  },
  {
    featureArea: "feedback_drawer",
    label: "Feedback & Triage",
    studioId: "shell",
    description: "In-app issue reporting, UI polish feedback, and admin triage queue.",
  },
  {
    featureArea: "appearance_studio",
    label: "Appearance & Themes",
    studioId: "appearance",
    description: "24 design presets, dual-color picker, typography, glass optics, and privacy settings.",
  },
  {
    featureArea: "version_audit",
    label: "Version History & Audit",
    studioId: "documents",
    description: "Revision timeline, EN/KM block diff inspection, restore guardrails, and audit trail.",
  },
  {
    featureArea: "workflow_packages",
    label: "Workflows & Packages",
    studioId: "documents",
    description: "Linked certified metrics, reporting packages, and publication outbox.",
  },
  {
    featureArea: "left_nav_rail",
    label: "Left Navigation Rail",
    studioId: "shell",
    description: "Section accordions, utility triggers, and responsive sidebar drawer.",
  },
  {
    featureArea: "admin_governance",
    label: "Admin & Governance",
    studioId: "shell",
    description: "8-role RBAC controls, policy gates, quotas, backup/restore, and telemetry insights.",
  },
] as const;

export interface UxTelemetryIngestEventInput {
  sessionId: string;
  eventType: UxTelemetryEventType;
  studioId: UxTelemetryStudioId;
  featureArea: string;
  action: string;
  targetId?: string;
  flowName?: string;
  flowStep?: string;
  outcome?: UxTelemetryOutcome;
  durationMs?: number;
  viewportBucket?: UxTelemetryViewportBucket;
  locale?: UxTelemetryLocale;
  metadata?: UxTelemetryMetadataMap;
  occurredAt?: string;
}

export interface UxTelemetryEventRecord {
  eventId: string;
  tenantId: string;
  workspaceId: string;
  userId: string;
  actorRole: WorkspaceRole;
  sessionId: string;
  eventType: UxTelemetryEventType;
  studioId: UxTelemetryStudioId;
  featureArea: string;
  action: string;
  targetId: string | null;
  flowName: string | null;
  flowStep: string | null;
  outcome: UxTelemetryOutcome;
  durationMs: number | null;
  viewportBucket: UxTelemetryViewportBucket;
  locale: UxTelemetryLocale;
  metadata: UxTelemetryMetadataMap;
  occurredAt: string;
  createdAt: string;
}

export interface UxTelemetryRedactedEventItem {
  eventId: string;
  actorHash: string;
  actorRole: WorkspaceRole;
  sessionId: string;
  eventType: UxTelemetryEventType;
  studioId: UxTelemetryStudioId;
  featureArea: string;
  action: string;
  targetId: string | null;
  flowName: string | null;
  flowStep: string | null;
  outcome: UxTelemetryOutcome;
  durationMs: number | null;
  viewportBucket: UxTelemetryViewportBucket;
  locale: UxTelemetryLocale;
  metadata: UxTelemetryMetadataMap;
  occurredAt: string;
}

export interface UxTelemetryFeatureHealth {
  featureArea: string;
  label: string;
  studioId: UxTelemetryStudioId;
  views: number;
  interactions: number;
  uniqueUsers: number;
  rageClicks: number;
  deadClicks: number;
  quickBounces: number;
  errors: number;
  slowInteractions: number;
  helpTriggers: number;
  feedbackReports: number;
  openFeedbackCount: number;
  medianDurationMs: number | null;
  p95DurationMs: number | null;
  errorRatePct: number;
  frictionRatePct: number;
  funnelAbandonmentRatePct: number;
  usabilityScore: number;
  status: UxTelemetryHealthStatus;
  topIssues: string[];
  recommendations: string[];
}

export interface UxTelemetryFunnelSummary {
  flowName: string;
  featureArea: string;
  studioId: UxTelemetryStudioId;
  started: number;
  completed: number;
  abandoned: number;
  errored: number;
  completionRatePct: number;
  abandonmentRatePct: number;
  medianCompletionMs: number | null;
}

export interface UxTelemetryFrictionHotspot {
  targetId: string;
  featureArea: string;
  studioId: UxTelemetryStudioId;
  rageClicks: number;
  deadClicks: number;
  errors: number;
  totalFriction: number;
  affectedUsers: number;
  dominantViewport: UxTelemetryViewportBucket;
  suggestion: string;
}

export interface UxTelemetryAdoptionGap {
  featureArea: string;
  label: string;
  studioId: UxTelemetryStudioId;
  description: string;
  interactions: number;
  uniqueUsers: number;
  reason: string;
}

export interface UxTelemetryRecommendation {
  id: string;
  priority: "high" | "medium" | "low";
  featureArea: string;
  studioId: UxTelemetryStudioId;
  usabilityScore: number;
  title: string;
  evidence: string;
  actionableChange: string;
}

export interface UxTelemetryDimensionSummary {
  key: string;
  label: string;
  totalEvents: number;
  uniqueUsers: number;
  frictionEvents: number;
  errorEvents: number;
  frictionRatePct: number;
  errorRatePct: number;
  usabilityScore: number;
}

export interface UxTelemetryDailyPoint {
  date: string;
  totalEvents: number;
  frictionEvents: number;
  errorEvents: number;
  uniqueSessions: number;
}

export interface UxTelemetryInsightsReport {
  generatedAt: string;
  windowDays: number;
  filters: {
    studioId: UxTelemetryStudioId | null;
    viewportBucket: UxTelemetryViewportBucket | null;
    locale: UxTelemetryLocale | null;
    featureArea: string | null;
  };
  summary: {
    totalEvents: number;
    uniqueUsers: number;
    uniqueSessions: number;
    overallUsabilityScore: number;
    totalFrictionSignals: number;
    totalErrors: number;
    avgFlowCompletionRatePct: number | null;
    needsAttentionCount: number;
    watchCount: number;
    healthyCount: number;
    correlatedOpenFeedbackCount: number;
  };
  features: UxTelemetryFeatureHealth[];
  needsAttention: UxTelemetryFeatureHealth[];
  funnels: UxTelemetryFunnelSummary[];
  frictionHotspots: UxTelemetryFrictionHotspot[];
  adoptionGaps: UxTelemetryAdoptionGap[];
  recommendations: UxTelemetryRecommendation[];
  studioBreakdown: UxTelemetryDimensionSummary[];
  viewportBreakdown: UxTelemetryDimensionSummary[];
  localeBreakdown: UxTelemetryDimensionSummary[];
  dailyTrend: UxTelemetryDailyPoint[];
}
