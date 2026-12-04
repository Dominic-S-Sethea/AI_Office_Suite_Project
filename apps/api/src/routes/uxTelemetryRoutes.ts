import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import { redactAuditString } from "@ai-office-suite/audit";
import { AuthorizationError } from "@ai-office-suite/authorization";
import {
  DatabaseConflictError,
  UxTelemetryRepository,
  type PgDatabaseAdapter,
  type UiFeedbackRecord,
  type UxTelemetryNewEventInput,
  type UxTelemetryQueryParams,
  type UxTelemetryStore,
} from "@ai-office-suite/database";
import { AuthenticationError } from "@ai-office-suite/identity";
import {
  PLATFORM_TRACKED_FEATURES,
  type ActorContext,
  type UxTelemetryAdoptionGap,
  type UxTelemetryDailyPoint,
  type UxTelemetryDimensionSummary,
  type UxTelemetryEventRecord,
  type UxTelemetryEventType,
  type UxTelemetryFeatureHealth,
  type UxTelemetryFrictionHotspot,
  type UxTelemetryFunnelSummary,
  type UxTelemetryHealthStatus,
  type UxTelemetryInsightsReport,
  type UxTelemetryLocale,
  type UxTelemetryMetadataMap,
  type UxTelemetryOutcome,
  type UxTelemetryRecommendation,
  type UxTelemetryRedactedEventItem,
  type UxTelemetryStudioId,
  type UxTelemetryViewportBucket,
} from "@ai-office-suite/shared-contracts";
import { escapeSafeCsvCell } from "@ai-office-suite/validation";
import type { DocumentGateway } from "../documentGateway.ts";
import type { UiPlatformStore } from "./uiPlatformRoutes.ts";

export const MAX_TELEMETRY_BATCH = 50;
export const MAX_TELEMETRY_METADATA_KEYS = 12;
export const MAX_TELEMETRY_METADATA_STR_LEN = 120;
export const MAX_TELEMETRY_QUERY_EVENTS = 5000;

const IDENT_RE = /^[a-z0-9_.:/-]{1,64}$/i;
const TARGET_ID_RE = /^[a-z0-9_.:/#-]{1,96}$/i;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{4,96}$/;

const SENSITIVE_META_KEY_RE =
  /(email|password|secret|token|key|auth|cookie|credential|prompt|content|body|text|value|query|search|title|phone|address|ssn|document|cell|transcript|filename|file[_-]?name|username|user[_-]?(?:id|name|agent|email)|ip[_-]?addr(?:ess)?|(?:client|remote|source|target|request|page|current)[_-]?(?:ip|url)|(?:^|[_.:/-])(?:user|ip|url)(?:$|[_.:/-]))/i;
const EMAIL_SCRUB_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

const EVENT_TYPE_VALUES: readonly [UxTelemetryEventType, ...UxTelemetryEventType[]] = [
  "page_view",
  "feature_use",
  "funnel_step",
  "friction_signal",
  "error",
  "performance",
  "feedback_link",
];

const OUTCOME_VALUES: readonly [UxTelemetryOutcome, ...UxTelemetryOutcome[]] = [
  "success",
  "cancelled",
  "abandoned",
  "error",
  "friction",
];

const VIEWPORT_VALUES: readonly [UxTelemetryViewportBucket, ...UxTelemetryViewportBucket[]] = [
  "mobile",
  "tablet",
  "desktop",
  "ultrawide",
];

const STUDIO_VALUES: readonly [UxTelemetryStudioId, ...UxTelemetryStudioId[]] = [
  "documents",
  "spreadsheets",
  "presentations",
  "analytics",
  "appearance",
  "shell",
];

const LOCALE_VALUES: readonly [UxTelemetryLocale, ...UxTelemetryLocale[]] = [
  "en",
  "km",
  "bilingual",
];

export const TELEMETRY_READ_ROLES: ReadonlySet<ActorContext["role"]> = new Set([
  "owner",
  "administrator",
  "workspace_manager",
  "auditor",
]);

export const TELEMETRY_ADMIN_ROLES: ReadonlySet<ActorContext["role"]> = new Set([
  "owner",
  "administrator",
]);

export class UxTelemetryError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "UxTelemetryError";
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

export function scrubTelemetryString(raw: string, maxLen = MAX_TELEMETRY_METADATA_STR_LEN): string {
  const withoutControls = raw.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  const redacted = redactAuditString(withoutControls).replace(EMAIL_SCRUB_RE, "[REDACTED_EMAIL]");
  return redacted.slice(0, maxLen);
}

export function sanitizeTelemetryMetadata(raw: unknown): UxTelemetryMetadataMap {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) {
    throw new UxTelemetryError(400, "INVALID_TELEMETRY_METADATA", "metadata must be a plain JSON object.");
  }
  const clean: UxTelemetryMetadataMap = {};
  let acceptedCount = 0;
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    if (rawKey === "__proto__" || rawKey === "constructor" || rawKey === "prototype") {
      continue;
    }
    const key = rawKey.trim();
    if (!IDENT_RE.test(key)) {
      continue;
    }
    if (SENSITIVE_META_KEY_RE.test(key)) {
      continue;
    }
    if (typeof rawVal === "string") {
      clean[key] = scrubTelemetryString(rawVal, MAX_TELEMETRY_METADATA_STR_LEN);
      acceptedCount++;
    } else if (typeof rawVal === "number" && Number.isFinite(rawVal)) {
      clean[key] = rawVal;
      acceptedCount++;
    } else if (typeof rawVal === "boolean") {
      clean[key] = rawVal;
      acceptedCount++;
    }
    if (acceptedCount >= MAX_TELEMETRY_METADATA_KEYS) {
      break;
    }
  }
  return clean;
}

const EPHEMERAL_TELEMETRY_HMAC_KEY = randomBytes(32).toString("hex");

function resolveTelemetryPseudonymizationKey(): string {
  const configured = process.env.PII_PSEUDONYMIZATION_KEY?.trim();
  if (configured && configured.length >= 1) {
    return configured;
  }
  if (process.env.NODE_ENV === "production") {
    throw new UxTelemetryError(
      500,
      "MISSING_PII_HMAC_KEY",
      "PII_PSEUDONYMIZATION_KEY must be configured in production for actor pseudonymization.",
    );
  }
  return EPHEMERAL_TELEMETRY_HMAC_KEY;
}

export function anonymizeActorId(tenantId: string, userId: string): string {
  const digest = createHmac("sha256", resolveTelemetryPseudonymizationKey())
    .update(`${tenantId}:${userId}`)
    .digest("hex")
    .slice(0, 10);
  return `usr_${digest}`;
}

export function createInMemoryUxTelemetryStore(maxPerScope = 20_000): UxTelemetryStore {
  const scopes = new Map<string, UxTelemetryEventRecord[]>();
  const scopeKey = (tenantId: string, workspaceId: string) => `${tenantId}::${workspaceId}`;

  return {
    async ingestEvents(events: ReadonlyArray<UxTelemetryNewEventInput>): Promise<UxTelemetryEventRecord[]> {
      const nowIso = new Date().toISOString();
      const inserted: UxTelemetryEventRecord[] = [];
      for (const ev of events) {
        const key = scopeKey(ev.tenantId, ev.workspaceId);
        const bucket = scopes.get(key) ?? [];
        const record: UxTelemetryEventRecord = {
          ...ev,
          eventId: ev.eventId ?? randomUUID(),
          createdAt: nowIso,
        };
        bucket.push(record);
        if (bucket.length > maxPerScope) {
          bucket.splice(0, bucket.length - maxPerScope);
        }
        scopes.set(key, bucket);
        inserted.push(record);
      }
      return inserted;
    },

    async queryEvents(params: UxTelemetryQueryParams): Promise<UxTelemetryEventRecord[]> {
      const bucket = scopes.get(scopeKey(params.tenantId, params.workspaceId)) ?? [];
      const sinceMs = params.sinceIso ? Date.parse(params.sinceIso) : Number.NaN;
      const filtered = bucket.filter((ev) => {
        if (Number.isFinite(sinceMs) && Date.parse(ev.occurredAt) < sinceMs) return false;
        if (params.studioId && ev.studioId !== params.studioId) return false;
        if (params.featureArea && ev.featureArea !== params.featureArea) return false;
        if (params.eventType && ev.eventType !== params.eventType) return false;
        if (params.viewportBucket && ev.viewportBucket !== params.viewportBucket) return false;
        if (params.locale && ev.locale !== params.locale) return false;
        return true;
      });
      filtered.sort(
        (a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.eventId.localeCompare(a.eventId),
      );
      const limit = Math.max(1, Math.min(MAX_TELEMETRY_QUERY_EVENTS, params.limit ?? 1000));
      const offset = Math.max(0, params.offset ?? 0);
      return filtered.slice(offset, offset + limit);
    },

    async deleteUserEvents(params): Promise<number> {
      const key = scopeKey(params.tenantId, params.workspaceId);
      const bucket = scopes.get(key);
      if (!bucket) return 0;
      const remaining = bucket.filter((ev) => ev.userId !== params.userId);
      const deleted = bucket.length - remaining.length;
      scopes.set(key, remaining);
      return deleted;
    },

    async purgeOlderThan(params): Promise<number> {
      const key = scopeKey(params.tenantId, params.workspaceId);
      const bucket = scopes.get(key);
      if (!bucket) return 0;
      const cutoffMs = Date.parse(params.cutoffIso);
      if (!Number.isFinite(cutoffMs)) return 0;
      const remaining = bucket.filter((ev) => Date.parse(ev.occurredAt) >= cutoffMs);
      const deleted = bucket.length - remaining.length;
      scopes.set(key, remaining);
      return deleted;
    },
  };
}

// =============================================================================
// Usability Insights & Friction Scoring Engine
// =============================================================================

const FEATURE_META_MAP = new Map(
  PLATFORM_TRACKED_FEATURES.map((f) => [f.featureArea, f]),
);

function humanizeFeatureArea(featureArea: string): string {
  return featureArea
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function mapFeedbackViewToFeatureArea(viewId: string | null): string | null {
  if (!viewId) return null;
  const normalized = viewId.trim().toLowerCase();
  if (!normalized) return null;
  if (FEATURE_META_MAP.has(normalized)) return normalized;
  if (normalized.includes("document")) return "document_editor";
  if (normalized.includes("spreadsheet")) return "spreadsheet_studio";
  if (normalized.includes("presentation")) return "presentation_studio";
  if (normalized.includes("explorer") || normalized.includes("pivot")) return "data_explorer";
  if (normalized.includes("prep") || normalized.includes("stage")) return "data_prep";
  if (normalized.includes("powerbi") || normalized.includes("bi") || normalized.includes("diagram")) {
    return "powerbi_studio";
  }
  if (normalized.includes("mcp") || normalized.includes("voice") || normalized.includes("ai")) {
    return "ai_voice_dock";
  }
  if (normalized.includes("appearance") || normalized.includes("theme")) return "appearance_studio";
  if (normalized.includes("admin") || normalized.includes("governance")) return "admin_governance";
  if (normalized.includes("command")) return "command_palette";
  if (normalized.includes("guide") || normalized.includes("tour")) return "guided_navigation";
  if (normalized.includes("version") || normalized.includes("audit")) return "version_audit";
  if (normalized.includes("workflow") || normalized.includes("package")) return "workflow_packages";
  return null;
}

function computePercentile(sortedAsc: number[], pct: number): number | null {
  if (sortedAsc.length === 0) return null;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.floor((sortedAsc.length - 1) * pct)));
  return Math.round(sortedAsc[idx] ?? 0);
}

function roundPct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function classifyHealthStatus(score: number): UxTelemetryHealthStatus {
  if (score < 60) return "needs_attention";
  if (score < 80) return "watch";
  return "healthy";
}

function isFrictionEvent(ev: UxTelemetryEventRecord): boolean {
  return ev.eventType === "friction_signal" || ev.outcome === "friction";
}

function isErrorEvent(ev: UxTelemetryEventRecord): boolean {
  return ev.eventType === "error" || ev.outcome === "error";
}

function isHelpTriggerEvent(ev: UxTelemetryEventRecord): boolean {
  return (
    ev.action === "help_trigger" ||
    ev.action === "empty_search" ||
    ev.action === "guided_tour_open" ||
    ev.action === "open_guided_nav"
  );
}

function dominantStudioForEvents(events: UxTelemetryEventRecord[], fallback: UxTelemetryStudioId): UxTelemetryStudioId {
  if (events.length === 0) return fallback;
  const counts = new Map<UxTelemetryStudioId, number>();
  for (const ev of events) {
    counts.set(ev.studioId, (counts.get(ev.studioId) ?? 0) + 1);
  }
  let best = fallback;
  let bestCount = -1;
  for (const [studio, count] of counts.entries()) {
    if (count > bestCount) {
      best = studio;
      bestCount = count;
    }
  }
  return best;
}

function buildDimensionBreakdown(
  keys: ReadonlyArray<{ key: string; label: string }>,
  events: UxTelemetryEventRecord[],
  picker: (ev: UxTelemetryEventRecord) => string,
): UxTelemetryDimensionSummary[] {
  const byKey = new Map<string, UxTelemetryEventRecord[]>();
  for (const ev of events) {
    const k = picker(ev);
    const list = byKey.get(k) ?? [];
    list.push(ev);
    byKey.set(k, list);
  }

  const out: UxTelemetryDimensionSummary[] = [];
  for (const { key, label } of keys) {
    const list = byKey.get(key) ?? [];
    if (list.length === 0) continue;
    const users = new Set(list.map((e) => e.userId)).size;
    const frictionEvents = list.filter(isFrictionEvent).length;
    const errorEvents = list.filter(isErrorEvent).length;
    const base = Math.max(1, list.length);
    const frictionRate = frictionEvents / base;
    const errorRate = errorEvents / base;
    const score = Math.max(
      0,
      Math.min(100, Math.round(100 - Math.min(45, errorRate * 120) - Math.min(45, frictionRate * 100))),
    );
    out.push({
      key,
      label,
      totalEvents: list.length,
      uniqueUsers: users,
      frictionEvents,
      errorEvents,
      frictionRatePct: roundPct(frictionEvents, base),
      errorRatePct: roundPct(errorEvents, base),
      usabilityScore: score,
    });
  }
  return out;
}

function buildHotspotSuggestion(rageClicks: number, deadClicks: number, errors: number): string {
  if (rageClicks >= deadClicks && rageClicks >= errors && rageClicks > 0) {
    return "Add immediate loading/busy feedback, debounce double-clicks, and verify handler latency.";
  }
  if (deadClicks >= errors && deadClicks > 0) {
    return "Element looks interactive without producing visible change; wire click handler or add disabled tooltip.";
  }
  return "Surface clear inline error guidance and recovery action directly next to this control.";
}

export function computeUxTelemetryInsights(input: {
  events: ReadonlyArray<UxTelemetryEventRecord>;
  feedbackItems?: ReadonlyArray<UiFeedbackRecord>;
  windowDays: number;
  filters: {
    studioId: UxTelemetryStudioId | null;
    viewportBucket: UxTelemetryViewportBucket | null;
    locale: UxTelemetryLocale | null;
    featureArea: string | null;
  };
  now?: Date;
}): UxTelemetryInsightsReport {
  const now = input.now ?? new Date();
  const events = [...input.events];
  const openFeedbackByFeature = new Map<string, number>();
  let correlatedOpenFeedbackCount = 0;

  for (const fb of input.feedbackItems ?? []) {
    if (fb.status === "resolved" || fb.status === "dismissed" || fb.status === "archived") {
      continue;
    }
    const mapped = mapFeedbackViewToFeatureArea(fb.view_id);
    if (!mapped) continue;
    if (input.filters.featureArea && mapped !== input.filters.featureArea) continue;
    const meta = FEATURE_META_MAP.get(mapped);
    if (input.filters.studioId && meta && meta.studioId !== input.filters.studioId) continue;
    openFeedbackByFeature.set(mapped, (openFeedbackByFeature.get(mapped) ?? 0) + 1);
    correlatedOpenFeedbackCount++;
  }

  // Group events by featureArea
  const eventsByFeature = new Map<string, UxTelemetryEventRecord[]>();
  for (const ev of events) {
    const list = eventsByFeature.get(ev.featureArea) ?? [];
    list.push(ev);
    eventsByFeature.set(ev.featureArea, list);
  }

  // Compute funnels across all events
  const funnelEventsMap = new Map<string, UxTelemetryEventRecord[]>();
  for (const ev of events) {
    if (ev.eventType !== "funnel_step" || !ev.flowName) continue;
    const list = funnelEventsMap.get(ev.flowName) ?? [];
    list.push(ev);
    funnelEventsMap.set(ev.flowName, list);
  }

  const funnels: UxTelemetryFunnelSummary[] = [];
  const abandonmentByFeature = new Map<string, { abandoned: number; total: number }>();

  for (const [flowName, flowEvents] of funnelEventsMap.entries()) {
    const first = flowEvents[0]!;
    let started = 0;
    let completed = 0;
    let abandoned = 0;
    let errored = 0;
    const completionDurations: number[] = [];

    for (const ev of flowEvents) {
      if (ev.flowStep === "start" || ev.action === "flow_start") {
        started++;
      } else if ((ev.flowStep === "complete" || ev.action === "flow_complete") && ev.outcome === "success") {
        completed++;
        if (typeof ev.durationMs === "number" && ev.durationMs >= 0) {
          completionDurations.push(ev.durationMs);
        }
      } else if (
        ev.outcome === "abandoned" ||
        ev.outcome === "cancelled" ||
        ev.flowStep === "abandon" ||
        ev.action === "flow_abandon"
      ) {
        abandoned++;
      } else if (ev.outcome === "error" || ev.flowStep === "error" || ev.action === "flow_error") {
        errored++;
      }
    }

    const totalOutcomes = Math.max(started, completed + abandoned + errored, 1);
    completionDurations.sort((a, b) => a - b);
    const completionRatePct = roundPct(completed, totalOutcomes);
    const abandonmentRatePct = roundPct(abandoned + errored, totalOutcomes);

    funnels.push({
      flowName,
      featureArea: first.featureArea,
      studioId: dominantStudioForEvents(flowEvents, first.studioId),
      started: Math.max(started, completed + abandoned + errored),
      completed,
      abandoned,
      errored,
      completionRatePct,
      abandonmentRatePct,
      medianCompletionMs: computePercentile(completionDurations, 0.5),
    });

    const cur = abandonmentByFeature.get(first.featureArea) ?? { abandoned: 0, total: 0 };
    cur.abandoned += abandoned + errored;
    cur.total += totalOutcomes;
    abandonmentByFeature.set(first.featureArea, cur);
  }

  funnels.sort((a, b) => b.abandonmentRatePct - a.abandonmentRatePct || b.started - a.started);

  // Build per-feature usability health
  const allFeatureKeys = new Set<string>([
    ...eventsByFeature.keys(),
    ...openFeedbackByFeature.keys(),
  ]);

  const features: UxTelemetryFeatureHealth[] = [];
  const recommendations: UxTelemetryRecommendation[] = [];

  for (const featureArea of allFeatureKeys) {
    const list = eventsByFeature.get(featureArea) ?? [];
    const meta = FEATURE_META_MAP.get(featureArea);
    const label = meta?.label ?? humanizeFeatureArea(featureArea);
    const studioId = dominantStudioForEvents(list, meta?.studioId ?? "shell");

    let views = 0;
    let interactions = 0;
    let rageClicks = 0;
    let deadClicks = 0;
    let quickBounces = 0;
    let errors = 0;
    let slowInteractions = 0;
    let helpTriggers = 0;
    let feedbackLinkCount = 0;
    const durations: number[] = [];
    const users = new Set<string>();

    let mobileTotal = 0;
    let mobileProblem = 0;
    let khmerTotal = 0;
    let khmerProblem = 0;

    for (const ev of list) {
      users.add(ev.userId);
      if (ev.eventType === "page_view") views++;
      if (ev.eventType === "feature_use" || ev.eventType === "funnel_step" || ev.eventType === "performance") {
        interactions++;
      }
      if (ev.eventType === "friction_signal" && ev.action === "rage_click") rageClicks++;
      if (ev.eventType === "friction_signal" && ev.action === "dead_click") deadClicks++;
      if (ev.eventType === "friction_signal" && ev.action === "quick_bounce") quickBounces++;
      if (isErrorEvent(ev)) errors++;
      if (
        (ev.eventType === "performance" && ev.action === "slow_interaction") ||
        (ev.eventType === "feature_use" && typeof ev.durationMs === "number" && ev.durationMs >= 3000)
      ) {
        slowInteractions++;
      }
      if (isHelpTriggerEvent(ev)) helpTriggers++;
      if (ev.eventType === "feedback_link") feedbackLinkCount++;
      if (typeof ev.durationMs === "number" && ev.durationMs >= 0) {
        durations.push(ev.durationMs);
      }
      if (ev.viewportBucket === "mobile") {
        mobileTotal++;
        if (isFrictionEvent(ev) || isErrorEvent(ev)) mobileProblem++;
      }
      if (ev.locale === "km" || ev.locale === "bilingual") {
        khmerTotal++;
        if (isFrictionEvent(ev) || isErrorEvent(ev)) khmerProblem++;
      }
    }

    const openFeedbackCount = openFeedbackByFeature.get(featureArea) ?? 0;
    const feedbackReports = feedbackLinkCount + openFeedbackCount;
    const activityBase = Math.max(1, interactions + views);

    const errorRate = errors / activityBase;
    const rageRate = rageClicks / activityBase;
    const deadRate = deadClicks / activityBase;
    const bounceRate = views > 0 ? quickBounces / views : quickBounces / activityBase;
    const funnelAbandonStats = abandonmentByFeature.get(featureArea);
    const funnelAbandonRate =
      funnelAbandonStats && funnelAbandonStats.total > 0
        ? funnelAbandonStats.abandoned / funnelAbandonStats.total
        : 0;
    const escalationRate = (helpTriggers + feedbackReports) / activityBase;

    const errorPenalty = Math.min(35, errorRate * 120);
    const ragePenalty = Math.min(30, rageRate * 140);
    const deadPenalty = Math.min(20, deadRate * 90);
    const bouncePenalty = Math.min(20, bounceRate * 60);
    const abandonPenalty = Math.min(25, funnelAbandonRate * 45);
    const escalationPenalty = Math.min(15, escalationRate * 40 + Math.min(3, openFeedbackCount) * 3);

    const totalPenalty =
      errorPenalty +
      ragePenalty +
      deadPenalty +
      bouncePenalty +
      abandonPenalty +
      escalationPenalty;

    const usabilityScore = Math.max(0, Math.min(100, Math.round(100 - totalPenalty)));
    const status = classifyHealthStatus(usabilityScore);

    durations.sort((a, b) => a - b);
    const frictionCount = rageClicks + deadClicks + quickBounces;
    const topIssues: string[] = [];
    const featureRecs: string[] = [];

    const recPriority: "high" | "medium" | "low" =
      status === "needs_attention" ? "high" : status === "watch" ? "medium" : "low";

    if (rageClicks > 0) {
      topIssues.push(`${rageClicks} rage clicks`);
      const text = "Add immediate visual busy/disabled state and optimistic progress feedback on rapid-click controls.";
      featureRecs.push(text);
      recommendations.push({
        id: `${featureArea}:rage`,
        priority: recPriority,
        featureArea,
        studioId,
        usabilityScore,
        title: `Eliminate rage clicks in ${label}`,
        evidence: `${rageClicks} rage-click bursts across ${users.size || 1} users (${roundPct(rageClicks, activityBase)}% of activity).`,
        actionableChange: text,
      });
    }
    if (deadClicks > 0) {
      topIssues.push(`${deadClicks} dead clicks`);
      const text = "Wire click behavior or clarify disabled/non-interactive styling with explicit tooltips.";
      featureRecs.push(text);
      recommendations.push({
        id: `${featureArea}:dead`,
        priority: recPriority,
        featureArea,
        studioId,
        usabilityScore,
        title: `Fix unresponsive controls in ${label}`,
        evidence: `${deadClicks} dead clicks produced no UI response within 600ms.`,
        actionableChange: text,
      });
    }
    if (quickBounces > 0) {
      topIssues.push(`${quickBounces} quick bounces (<4s)`);
      const text = "Simplify initial layout hierarchy, add starter guidance in empty states, and surface the primary CTA above the fold.";
      featureRecs.push(text);
      recommendations.push({
        id: `${featureArea}:bounce`,
        priority: recPriority,
        featureArea,
        studioId,
        usabilityScore,
        title: `Reduce quick bounces in ${label}`,
        evidence: `${quickBounces} visits left within 4 seconds without performing an action.`,
        actionableChange: text,
      });
    }
    if (funnelAbandonRate >= 0.25) {
      const pct = roundPct(funnelAbandonStats?.abandoned ?? 0, funnelAbandonStats?.total ?? 1);
      topIssues.push(`${pct}% flow abandonment`);
      const text = "Shorten multi-step workflow forms, add inline pre-submit validation, and preserve user drafts.";
      featureRecs.push(text);
      recommendations.push({
        id: `${featureArea}:abandon`,
        priority: recPriority,
        featureArea,
        studioId,
        usabilityScore,
        title: `Improve workflow completion in ${label}`,
        evidence: `${pct}% of started workflows were abandoned or errored before completion.`,
        actionableChange: text,
      });
    }
    if (errors > 0) {
      topIssues.push(`${errors} runtime/action errors`);
      const text = "Inspect top failing controls and replace generic error banners with guided inline recovery.";
      featureRecs.push(text);
      recommendations.push({
        id: `${featureArea}:errors`,
        priority: recPriority,
        featureArea,
        studioId,
        usabilityScore,
        title: `Resolve user-facing errors in ${label}`,
        evidence: `${errors} error events recorded (${roundPct(errors, activityBase)}% error rate).`,
        actionableChange: text,
      });
    }
    if (slowInteractions > 0) {
      topIssues.push(`${slowInteractions} slow ops (>=3s)`);
      const text = "Move heavy parsing/rendering off the blocking UI path and display granular step progress.";
      featureRecs.push(text);
    }
    if (helpTriggers > 0 || openFeedbackCount > 0) {
      topIssues.push(`${helpTriggers} help triggers · ${openFeedbackCount} open feedback`);
      const text = "Add inline contextual hints next to complex controls and triage open user feedback reports.";
      featureRecs.push(text);
      if (openFeedbackCount > 0) {
        recommendations.push({
          id: `${featureArea}:feedback`,
          priority: recPriority,
          featureArea,
          studioId,
          usabilityScore,
          title: `Triage correlated feedback in ${label}`,
          evidence: `${openFeedbackCount} open feedback submissions correlate with this feature area.`,
          actionableChange: text,
        });
      }
    }
    if (mobileTotal >= 2 && mobileProblem / mobileTotal >= 0.2) {
      const text = "Verify >=44px mobile touch targets and horizontal reflow at narrow viewports.";
      topIssues.push(`Mobile friction ${roundPct(mobileProblem, mobileTotal)}%`);
      featureRecs.push(text);
    }
    if (khmerTotal >= 2 && khmerProblem / khmerTotal >= 0.2) {
      const text = "Audit Khmer typography line-height (1.65/1.8), label wrapping, and EN/KM prompt parity.";
      topIssues.push(`Khmer/Bilingual friction ${roundPct(khmerProblem, khmerTotal)}%`);
      featureRecs.push(text);
    }

    features.push({
      featureArea,
      label,
      studioId,
      views,
      interactions,
      uniqueUsers: users.size,
      rageClicks,
      deadClicks,
      quickBounces,
      errors,
      slowInteractions,
      helpTriggers,
      feedbackReports,
      openFeedbackCount,
      medianDurationMs: computePercentile(durations, 0.5),
      p95DurationMs: computePercentile(durations, 0.95),
      errorRatePct: roundPct(errors, activityBase),
      frictionRatePct: roundPct(frictionCount, activityBase),
      funnelAbandonmentRatePct: roundPct(funnelAbandonStats?.abandoned ?? 0, funnelAbandonStats?.total ?? 0),
      usabilityScore,
      status,
      topIssues,
      recommendations: Array.from(new Set(featureRecs)),
    });
  }

  features.sort((a, b) => a.usabilityScore - b.usabilityScore || b.errors - a.errors);
  const needsAttention = features.filter((f) => f.status === "needs_attention");

  // Compute friction hotspots by (studioId, featureArea, targetId)
  const hotspotMap = new Map<
    string,
    {
      targetId: string;
      featureArea: string;
      studioId: UxTelemetryStudioId;
      rageClicks: number;
      deadClicks: number;
      errors: number;
      users: Set<string>;
      viewports: Map<UxTelemetryViewportBucket, number>;
    }
  >();
  for (const ev of events) {
    if (!isFrictionEvent(ev) && !isErrorEvent(ev)) continue;
    const targetId = ev.targetId ?? "(surface)";
    const key = `${ev.studioId}::${ev.featureArea}::${targetId}`;
    const entry = hotspotMap.get(key) ?? {
      targetId,
      featureArea: ev.featureArea,
      studioId: ev.studioId,
      rageClicks: 0,
      deadClicks: 0,
      errors: 0,
      users: new Set<string>(),
      viewports: new Map<UxTelemetryViewportBucket, number>(),
    };
    if (ev.action === "rage_click") entry.rageClicks++;
    else if (ev.action === "dead_click") entry.deadClicks++;
    if (isErrorEvent(ev)) entry.errors++;
    entry.users.add(ev.userId);
    entry.viewports.set(ev.viewportBucket, (entry.viewports.get(ev.viewportBucket) ?? 0) + 1);
    hotspotMap.set(key, entry);
  }

  const frictionHotspots: UxTelemetryFrictionHotspot[] = Array.from(hotspotMap.values())
    .map((h) => {
      let dominantViewport: UxTelemetryViewportBucket = "desktop";
      let maxCount = -1;
      for (const [vp, count] of h.viewports.entries()) {
        if (count > maxCount) {
          dominantViewport = vp;
          maxCount = count;
        }
      }
      const totalFriction = h.rageClicks + h.deadClicks + h.errors;
      return {
        targetId: h.targetId,
        featureArea: h.featureArea,
        studioId: h.studioId,
        rageClicks: h.rageClicks,
        deadClicks: h.deadClicks,
        errors: h.errors,
        totalFriction,
        affectedUsers: h.users.size,
        dominantViewport,
        suggestion: buildHotspotSuggestion(h.rageClicks, h.deadClicks, h.errors),
      };
    })
    .filter((h) => h.totalFriction > 0)
    .sort((a, b) => b.totalFriction - a.totalFriction || b.affectedUsers - a.affectedUsers)
    .slice(0, 15);

  // Feature adoption & discovery gaps across PLATFORM_TRACKED_FEATURES
  const featureHealthMap = new Map(features.map((f) => [f.featureArea, f]));
  const adoptionGaps: UxTelemetryAdoptionGap[] = [];
  for (const desc of PLATFORM_TRACKED_FEATURES) {
    if (input.filters.studioId && desc.studioId !== input.filters.studioId) continue;
    if (input.filters.featureArea && desc.featureArea !== input.filters.featureArea) continue;
    const stats = featureHealthMap.get(desc.featureArea);
    const interactions = stats ? stats.interactions + stats.views : 0;
    const uniqueUsers = stats ? stats.uniqueUsers : 0;
    if (interactions < 3) {
      adoptionGaps.push({
        featureArea: desc.featureArea,
        label: desc.label,
        studioId: desc.studioId,
        description: desc.description,
        interactions,
        uniqueUsers,
        reason:
          interactions === 0
            ? "Zero recorded sessions — check navigation discoverability or Command Palette keywords."
            : `Low engagement (${interactions} events) — consider surfacing guided tour prompts or clearer entry points.`,
      });
    }
  }

  // Sort recommendations by severity priority then lowest usability score
  const priorityRank: Record<"high" | "medium" | "low", number> = { high: 0, medium: 1, low: 2 };
  recommendations.sort(
    (a, b) => priorityRank[a.priority] - priorityRank[b.priority] || a.usabilityScore - b.usabilityScore,
  );

  // Summary metrics
  const uniqueUsers = new Set(events.map((e) => e.userId)).size;
  const uniqueSessions = new Set(events.map((e) => e.sessionId)).size;
  const totalFrictionSignals = events.filter(isFrictionEvent).length;
  const totalErrors = events.filter(isErrorEvent).length;

  let weightedScoreSum = 0;
  let weightSum = 0;
  for (const f of features) {
    const w = Math.max(1, f.views + f.interactions + f.errors + f.rageClicks + f.deadClicks);
    weightedScoreSum += f.usabilityScore * w;
    weightSum += w;
  }
  const overallUsabilityScore = weightSum > 0 ? Math.round(weightedScoreSum / weightSum) : 100;

  const avgFlowCompletionRatePct =
    funnels.length > 0
      ? Math.round(
          (funnels.reduce((sum, f) => sum + f.completionRatePct, 0) / funnels.length) * 10,
        ) / 10
      : null;

  // Daily trend
  const dailyMap = new Map<
    string,
    { totalEvents: number; frictionEvents: number; errorEvents: number; sessions: Set<string> }
  >();
  for (const ev of events) {
    const day = ev.occurredAt.slice(0, 10);
    const entry = dailyMap.get(day) ?? {
      totalEvents: 0,
      frictionEvents: 0,
      errorEvents: 0,
      sessions: new Set<string>(),
    };
    entry.totalEvents++;
    if (isFrictionEvent(ev)) entry.frictionEvents++;
    if (isErrorEvent(ev)) entry.errorEvents++;
    entry.sessions.add(ev.sessionId);
    dailyMap.set(day, entry);
  }
  const dailyTrend: UxTelemetryDailyPoint[] = Array.from(dailyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, stats]) => ({
      date,
      totalEvents: stats.totalEvents,
      frictionEvents: stats.frictionEvents,
      errorEvents: stats.errorEvents,
      uniqueSessions: stats.sessions.size,
    }));

  const studioBreakdown = buildDimensionBreakdown(
    [
      { key: "documents", label: "Documents" },
      { key: "spreadsheets", label: "Spreadsheets" },
      { key: "presentations", label: "Presentations" },
      { key: "analytics", label: "BI & Analytics" },
      { key: "appearance", label: "Appearance" },
      { key: "shell", label: "Workspace Shell" },
    ],
    events,
    (ev) => ev.studioId,
  );

  const viewportBreakdown = buildDimensionBreakdown(
    [
      { key: "desktop", label: "Desktop" },
      { key: "ultrawide", label: "Ultrawide" },
      { key: "tablet", label: "Tablet" },
      { key: "mobile", label: "Mobile" },
    ],
    events,
    (ev) => ev.viewportBucket,
  );

  const localeBreakdown = buildDimensionBreakdown(
    [
      { key: "en", label: "English (EN)" },
      { key: "km", label: "Khmer (KM)" },
      { key: "bilingual", label: "Bilingual (EN/KM)" },
    ],
    events,
    (ev) => ev.locale,
  );

  return {
    generatedAt: now.toISOString(),
    windowDays: input.windowDays,
    filters: input.filters,
    summary: {
      totalEvents: events.length,
      uniqueUsers,
      uniqueSessions,
      overallUsabilityScore,
      totalFrictionSignals,
      totalErrors,
      avgFlowCompletionRatePct,
      needsAttentionCount: needsAttention.length,
      watchCount: features.filter((f) => f.status === "watch").length,
      healthyCount: features.filter((f) => f.status === "healthy").length,
      correlatedOpenFeedbackCount,
    },
    features,
    needsAttention,
    funnels,
    frictionHotspots,
    adoptionGaps,
    recommendations: recommendations.slice(0, 20),
    studioBreakdown,
    viewportBreakdown,
    localeBreakdown,
    dailyTrend,
  };
}

// =============================================================================
// CSV Export with Strict Formula-Injection Neutralization
// =============================================================================

export function escapeCsvCell(value: unknown): string {
  return escapeSafeCsvCell(value).cell;
}

export function formatInsightsCsv(report: UxTelemetryInsightsReport): string {
  const lines: string[] = [];
  lines.push(
    [
      "section",
      "feature_or_flow",
      "studio_id",
      "status_or_viewport",
      "usability_score",
      "views_or_started",
      "interactions_or_completed",
      "unique_users",
      "rage_clicks",
      "dead_clicks",
      "quick_bounces",
      "errors",
      "abandonment_rate_pct",
      "recommendation",
    ]
      .map(escapeCsvCell)
      .join(","),
  );

  for (const f of report.features) {
    lines.push(
      [
        "feature_health",
        f.featureArea,
        f.studioId,
        f.status,
        f.usabilityScore,
        f.views,
        f.interactions,
        f.uniqueUsers,
        f.rageClicks,
        f.deadClicks,
        f.quickBounces,
        f.errors,
        f.funnelAbandonmentRatePct,
        f.recommendations.join(" | "),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }

  for (const fn of report.funnels) {
    lines.push(
      [
        "funnel",
        fn.flowName,
        fn.studioId,
        `${fn.completionRatePct}% complete`,
        "",
        fn.started,
        fn.completed,
        "",
        "",
        "",
        "",
        fn.errored,
        fn.abandonmentRatePct,
        "",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }

  for (const hs of report.frictionHotspots) {
    lines.push(
      [
        "hotspot",
        `${hs.featureArea}:${hs.targetId}`,
        hs.studioId,
        hs.dominantViewport,
        "",
        "",
        "",
        hs.affectedUsers,
        hs.rageClicks,
        hs.deadClicks,
        "",
        hs.errors,
        "",
        hs.suggestion,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }

  return `${lines.join("\n")}\n`;
}

// =============================================================================
// Zod Request Schemas
// =============================================================================

const ingestEventSchema = z.object({
  sessionId: z.string().trim().regex(SESSION_ID_RE),
  eventType: z.enum(EVENT_TYPE_VALUES),
  studioId: z.enum(STUDIO_VALUES),
  featureArea: z.string().trim().regex(IDENT_RE),
  action: z.string().trim().regex(IDENT_RE),
  targetId: z.string().trim().regex(TARGET_ID_RE).optional(),
  flowName: z.string().trim().regex(IDENT_RE).optional(),
  flowStep: z.string().trim().regex(IDENT_RE).optional(),
  outcome: z.enum(OUTCOME_VALUES).optional(),
  durationMs: z.number().int().min(0).max(86_400_000).optional(),
  viewportBucket: z.enum(VIEWPORT_VALUES).optional(),
  locale: z.enum(LOCALE_VALUES).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  occurredAt: z.string().trim().max(48).optional(),
});

const ingestBatchSchema = z.object({
  events: z.array(ingestEventSchema).min(1).max(MAX_TELEMETRY_BATCH),
});

const insightsQuerySchema = z.object({
  windowDays: z.coerce.number().int().min(1).max(90).optional(),
  studioId: z.enum(STUDIO_VALUES).optional(),
  featureArea: z.string().trim().regex(IDENT_RE).optional(),
  viewportBucket: z.enum(VIEWPORT_VALUES).optional(),
  locale: z.enum(LOCALE_VALUES).optional(),
});

const eventsQuerySchema = insightsQuerySchema.extend({
  eventType: z.enum(EVENT_TYPE_VALUES).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(10_000).optional(),
});

const exportQuerySchema = insightsQuerySchema.extend({
  format: z.enum(["json", "csv"]).optional(),
});

const retentionQuerySchema = z.object({
  olderThanDays: z.coerce.number().int().min(1).max(365).optional(),
});

function handleUxTelemetryRouteError(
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
    err instanceof UxTelemetryError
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
  summary: string,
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
      targetType: "ux_telemetry",
      summary,
    });
  } catch {
    // Best-effort denied audit logging must never mask 403 responses.
  }
}

export interface UxTelemetryRoutesDeps {
  gateway: DocumentGateway;
  getActor: (req: Request) => ActorContext;
  db?: PgDatabaseAdapter;
  store?: UxTelemetryStore;
  uiPlatformStore?: UiPlatformStore;
}

export function registerUxTelemetryRoutes(app: Express, deps: UxTelemetryRoutesDeps): void {
  const { gateway, getActor, uiPlatformStore } = deps;
  const store: UxTelemetryStore =
    deps.store ?? (deps.db ? new UxTelemetryRepository(deps.db) : createInMemoryUxTelemetryStore());

  function assertTelemetryReadRole(actor: ActorContext): void {
    if (!TELEMETRY_READ_ROLES.has(actor.role)) {
      throw new AuthorizationError(
        403,
        "FORBIDDEN_ROLE",
        `Role '${actor.role}' is not authorized to view UX telemetry insights; owner, administrator, workspace_manager, or auditor role required.`,
      );
    }
  }

  function assertTelemetryAdminRole(actor: ActorContext): void {
    if (!TELEMETRY_ADMIN_ROLES.has(actor.role)) {
      throw new AuthorizationError(
        403,
        "FORBIDDEN_ROLE",
        `Role '${actor.role}' is not authorized to purge workspace UX telemetry retention data; owner or administrator role required.`,
      );
    }
  }

  function normalizeOccurredAt(raw: string | undefined, nowMs: number): string {
    if (!raw) return new Date(nowMs).toISOString();
    const parsedMs = Date.parse(raw);
    if (!Number.isFinite(parsedMs)) {
      throw new UxTelemetryError(400, "INVALID_TIMESTAMP", "occurredAt must be a valid ISO-8601 timestamp.");
    }
    // Clamp client clock skew slightly in the future (+5m) and older than 365 days
    const clampedMs = Math.min(nowMs + 5 * 60_000, Math.max(nowMs - 365 * 86_400_000, parsedMs));
    return new Date(clampedMs).toISOString();
  }

  async function buildInsightsForActor(
    actor: ActorContext,
    query: z.infer<typeof insightsQuerySchema>,
  ): Promise<UxTelemetryInsightsReport> {
    const windowDays = query.windowDays ?? 30;
    const sinceIso = new Date(Date.now() - windowDays * 86_400_000).toISOString();
    const events = await store.queryEvents({
      tenantId: actor.tenantId,
      workspaceId: actor.workspaceId,
      sinceIso,
      studioId: query.studioId,
      featureArea: query.featureArea,
      viewportBucket: query.viewportBucket,
      locale: query.locale,
      limit: MAX_TELEMETRY_QUERY_EVENTS,
      offset: 0,
    });

    let feedbackItems: UiFeedbackRecord[] = [];
    if (uiPlatformStore) {
      try {
        const fbRes = await uiPlatformStore.listFeedback({
          tenantId: actor.tenantId,
          workspaceId: actor.workspaceId,
          userId: actor.userId,
          includeAll: true,
          limit: 200,
          offset: 0,
        });
        feedbackItems = fbRes.items;
      } catch {
        feedbackItems = [];
      }
    }

    return computeUxTelemetryInsights({
      events,
      feedbackItems,
      windowDays,
      filters: {
        studioId: query.studioId ?? null,
        viewportBucket: query.viewportBucket ?? null,
        locale: query.locale ?? null,
        featureArea: query.featureArea ?? null,
      },
    });
  }

  // 1. Batch event ingestion (any authenticated workspace member)
  app.post("/api/v1/telemetry/events", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const parsed = ingestBatchSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid UX telemetry event batch payload",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }

      const nowMs = Date.now();
      const records: UxTelemetryNewEventInput[] = parsed.data.events.map((ev) => ({
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        userId: actor.userId,
        actorRole: actor.role,
        sessionId: ev.sessionId,
        eventType: ev.eventType,
        studioId: ev.studioId,
        featureArea: ev.featureArea,
        action: ev.action,
        targetId: ev.targetId ?? null,
        flowName: ev.flowName ?? null,
        flowStep: ev.flowStep ?? null,
        outcome: ev.outcome ?? "success",
        durationMs: ev.durationMs ?? null,
        viewportBucket: ev.viewportBucket ?? "desktop",
        locale: ev.locale ?? "en",
        metadata: sanitizeTelemetryMetadata(ev.metadata),
        occurredAt: normalizeOccurredAt(ev.occurredAt, nowMs),
      }));

      const stored = await store.ingestEvents(records);
      res.status(202).json({
        accepted: stored.length,
        storedAt: new Date(nowMs).toISOString(),
      });
    } catch (err) {
      handleUxTelemetryRouteError(err, req, res, next);
    }
  });

  // 2. Aggregated usability insights & high-friction ranking
  app.get("/api/v1/telemetry/insights", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      if (!TELEMETRY_READ_ROLES.has(actor.role)) {
        await recordDeniedBestEffort(
          gateway,
          actor,
          "ux_telemetry.insights_denied",
          `Role '${actor.role}' denied reading UX telemetry insights.`,
        );
        assertTelemetryReadRole(actor);
      }
      const parsed = insightsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid UX telemetry insights query parameters",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }
      const report = await buildInsightsForActor(actor, parsed.data);
      res.json(report);
    } catch (err) {
      handleUxTelemetryRouteError(err, req, res, next);
    }
  });

  // 3. Pseudonymized recent telemetry event inspection
  app.get("/api/v1/telemetry/events", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      if (!TELEMETRY_READ_ROLES.has(actor.role)) {
        await recordDeniedBestEffort(
          gateway,
          actor,
          "ux_telemetry.events_denied",
          `Role '${actor.role}' denied reading UX telemetry events.`,
        );
        assertTelemetryReadRole(actor);
      }
      const parsed = eventsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid UX telemetry event query parameters",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }
      const windowDays = parsed.data.windowDays ?? 30;
      const sinceIso = new Date(Date.now() - windowDays * 86_400_000).toISOString();
      const rows = await store.queryEvents({
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        sinceIso,
        studioId: parsed.data.studioId,
        featureArea: parsed.data.featureArea,
        eventType: parsed.data.eventType,
        viewportBucket: parsed.data.viewportBucket,
        locale: parsed.data.locale,
        limit: parsed.data.limit ?? 100,
        offset: parsed.data.offset ?? 0,
      });

      const items: UxTelemetryRedactedEventItem[] = rows.map((ev) => ({
        eventId: ev.eventId,
        actorHash: anonymizeActorId(ev.tenantId, ev.userId),
        actorRole: ev.actorRole,
        sessionId: ev.sessionId,
        eventType: ev.eventType,
        studioId: ev.studioId,
        featureArea: ev.featureArea,
        action: ev.action,
        targetId: ev.targetId,
        flowName: ev.flowName,
        flowStep: ev.flowStep,
        outcome: ev.outcome,
        durationMs: ev.durationMs,
        viewportBucket: ev.viewportBucket,
        locale: ev.locale,
        metadata: ev.metadata,
        occurredAt: ev.occurredAt,
      }));

      res.json({
        items,
        total: items.length,
        windowDays,
      });
    } catch (err) {
      handleUxTelemetryRouteError(err, req, res, next);
    }
  });

  // 4. JSON / CSV report export (with CSV formula injection protection)
  app.get("/api/v1/telemetry/export", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      if (!TELEMETRY_READ_ROLES.has(actor.role)) {
        await recordDeniedBestEffort(
          gateway,
          actor,
          "ux_telemetry.export_denied",
          `Role '${actor.role}' denied exporting UX telemetry report.`,
        );
        assertTelemetryReadRole(actor);
      }
      const parsed = exportQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid UX telemetry export query parameters",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }

      const report = await buildInsightsForActor(actor, parsed.data);
      const format = parsed.data.format ?? "json";
      const dateStamp = report.generatedAt.slice(0, 10);

      if (format === "csv") {
        const csv = formatInsightsCsv(report);
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="ux-telemetry-insights-${dateStamp}.csv"`,
        );
        res.send(csv);
        return;
      }

      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="ux-telemetry-insights-${dateStamp}.json"`,
      );
      res.send(JSON.stringify(report, null, 2));
    } catch (err) {
      handleUxTelemetryRouteError(err, req, res, next);
    }
  });

  // 5. Self-service privacy deletion (any authenticated user deletes only their own telemetry rows)
  app.delete("/api/v1/telemetry/my-data", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const deletedCount = await store.deleteUserEvents({
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        userId: actor.userId,
      });
      res.json({
        ok: true,
        deletedCount,
      });
    } catch (err) {
      handleUxTelemetryRouteError(err, req, res, next);
    }
  });

  // 6. Owner/Admin retention purge with immutable audit trail
  app.delete("/api/v1/telemetry/retention", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      if (!TELEMETRY_ADMIN_ROLES.has(actor.role)) {
        await recordDeniedBestEffort(
          gateway,
          actor,
          "ux_telemetry.retention_purge_denied",
          `Role '${actor.role}' denied purging workspace UX telemetry retention data.`,
        );
        assertTelemetryAdminRole(actor);
      }

      const rawInput =
        req.query.olderThanDays !== undefined ? req.query : isPlainObject(req.body) ? req.body : {};
      const parsed = retentionQuerySchema.safeParse(rawInput);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid retention purge parameters",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }

      const olderThanDays = parsed.data.olderThanDays ?? 90;
      const cutoffIso = new Date(Date.now() - olderThanDays * 86_400_000).toISOString();
      const deletedCount = await store.purgeOlderThan({
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        cutoffIso,
      });

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "ux_telemetry.retention_purge",
        outcome: "success",
        targetType: "ux_telemetry",
        summary: `Purged ${deletedCount} UX telemetry events older than ${olderThanDays} days (before ${cutoffIso}).`,
        metadata: {
          olderThanDays,
          cutoffIso,
          deletedCount,
        },
      });

      res.json({
        ok: true,
        olderThanDays,
        cutoffIso,
        deletedCount,
      });
    } catch (err) {
      handleUxTelemetryRouteError(err, req, res, next);
    }
  });
}
