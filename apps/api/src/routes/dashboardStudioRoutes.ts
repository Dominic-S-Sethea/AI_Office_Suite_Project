import { randomUUID } from "node:crypto";
import type { Express, Request } from "express";
import { z } from "zod";
import type {
  ActorContext,
  ChartSpec,
  DashboardActiveFilters,
  DashboardAiProposal,
  DashboardCanvasTile,
  InteractiveDashboardDocument,
  PresentationSlide,
  SlideElement,
} from "@ai-office-suite/shared-contracts";
import type { AuditStore } from "@ai-office-suite/audit";
import { assertCanPerform, assertTenantWorkspaceAccess } from "@ai-office-suite/authorization";
import {
  applyDashboardProposal,
  createCuratedDashboardDocument,
  CURATED_DASHBOARD_TEMPLATES,
  evaluateInteractiveDashboard,
  generateDashboardNarrativeInsights,
  IntelligenceEngineError,
  planDashboardGeneration,
  type EvaluatedInteractiveDashboard,
} from "@ai-office-suite/intelligence-engine";
import { scanForUnsafeAnalyticalInput, validateChartSpecSafety } from "@ai-office-suite/validation";
import type { StudioArtifactStore } from "../studioArtifactStore.ts";
import {
  collectionPaginationQuerySchema,
  handleStudioRouteError,
  isValidStudioIdParam,
  paginateCollection,
  safeStudioDownloadFilename,
  setNoStoreHeaders,
} from "./spreadsheetRoutes.ts";

export class DashboardStudioError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "DashboardStudioError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface DashboardSummary {
  dashboardId: string;
  title: string;
  titleKm?: string;
  description?: string;
  revision: number;
  themeMode: "auto" | "dark" | "light";
  tileCount: number;
  activeFilters: DashboardActiveFilters;
  createdAt: string;
  updatedAt: string;
}

export interface DashboardStudioStore {
  listDashboards(actor: ActorContext): Promise<DashboardSummary[]>;
  getDashboard(actor: ActorContext, dashboardId: string): Promise<InteractiveDashboardDocument>;
  createDashboard(
    actor: ActorContext,
    input: {
      title?: string;
      titleKm?: string;
      description?: string;
      templateId?: string;
      themeMode?: "auto" | "dark" | "light";
      tiles?: DashboardCanvasTile[];
      activeFilters?: DashboardActiveFilters;
    },
  ): Promise<InteractiveDashboardDocument>;
  updateDashboard(
    actor: ActorContext,
    dashboardId: string,
    input: {
      expectedRevision: number;
      title?: string;
      titleKm?: string;
      description?: string;
      themeMode?: "auto" | "dark" | "light";
      activeFilters?: DashboardActiveFilters;
      tiles: DashboardCanvasTile[];
    },
  ): Promise<InteractiveDashboardDocument>;
  deleteDashboard(actor: ActorContext, dashboardId: string): Promise<{ deleted: true; dashboardId: string }>;
  renderDashboard(
    actor: ActorContext,
    dashboardId: string,
    input?: DashboardActiveFilters & { theme?: "dark" | "light" },
  ): Promise<EvaluatedInteractiveDashboard>;
  planAiDashboard(
    actor: ActorContext,
    dashboardId: string,
    input: { prompt: string; inputLanguage?: "en" | "km" },
  ): Promise<DashboardAiProposal>;
  applyAiDashboard(
    actor: ActorContext,
    dashboardId: string,
    proposal: DashboardAiProposal,
    approved: boolean,
  ): Promise<{ dashboard: InteractiveDashboardDocument; evaluated: EvaluatedInteractiveDashboard }>;
  pushDashboardToDeck(
    actor: ActorContext,
    dashboardId: string,
    input: {
      presentationId?: string;
      tileId?: string;
      title?: string;
      departments?: string[];
      region?: string;
      currency?: "USD" | "KHR";
      language?: "en" | "km";
      selectedCategory?: string;
      theme?: "dark" | "light";
    },
  ): Promise<{ presentation: { presentationId: string; title: string; revision: number }; slideId: string; mode: "updated" | "appended"; tileId: string }>;
  exportDashboardSvg(
    actor: ActorContext,
    dashboardId: string,
    input?: DashboardActiveFilters & { tileId?: string; theme?: "dark" | "light" },
  ): Promise<{ svg: string; filename: string }>;
}

const visualTypeSchema = z.enum([
  "kpi_card",
  "bar",
  "stacked_bar",
  "line",
  "area",
  "donut",
  "combo",
  "waterfall",
  "funnel",
  "scatter",
  "heatmap",
  "table",
  "diagram",
]);

const diagramKindSchema = z.enum([
  "flowchart",
  "org_chart",
  "architecture",
  "swimlane",
  "value_stream",
  "decision_tree",
]);

const diagramNodeSchema = z.object({
  id: z.string().trim().min(1).max(120),
  label: z.string().trim().min(1).max(200),
  subtitle: z.string().max(240).optional(),
  kind: z.enum(["source", "process", "store", "decision", "kpi", "actor", "service", "output"]).optional(),
  lane: z.string().max(120).optional(),
  status: z.enum(["healthy", "warning", "critical", "neutral"]).optional(),
  metricText: z.string().max(80).optional(),
  column: z.number().int().min(0).max(50).optional(),
  row: z.number().int().min(0).max(50).optional(),
});

const diagramEdgeSchema = z.object({
  id: z.string().trim().min(1).max(120),
  fromId: z.string().trim().min(1).max(120),
  toId: z.string().trim().min(1).max(120),
  label: z.string().max(160).optional(),
  style: z.enum(["solid", "dashed"]).optional(),
});

const diagramSpecSchema = z.object({
  diagramId: z.string().trim().min(1).max(120),
  kind: diagramKindSchema,
  titleEn: z.string().trim().min(1).max(200),
  titleKm: z.string().max(200),
  direction: z.enum(["LR", "TB"]).optional(),
  nodes: z.array(diagramNodeSchema).max(100),
  edges: z.array(diagramEdgeSchema).max(200),
});

const chartSpecLooseSchema = z
  .object({
    chartId: z.string().trim().min(1).max(120),
    kind: z.string().trim().min(1).max(40),
    titleEn: z.string().max(200),
    titleKm: z.string().max(200),
    altSummaryEn: z.string().max(400),
    altSummaryKm: z.string().max(400),
    unit: z.string().max(40),
    currency: z.string().max(16).optional(),
    yAxisStartsAtZero: z.boolean(),
    categories: z.array(z.string().max(120)).max(64),
    series: z.array(z.record(z.string(), z.unknown())).max(24),
    binding: z.record(z.string(), z.unknown()),
    themeVersion: z.number().int().min(1),
    linkedMetricRefs: z.array(z.record(z.string(), z.unknown())).max(40),
  })
  .passthrough();

const tileSchema = z.object({
  tileId: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(200),
  titleKm: z.string().max(200).optional(),
  visualType: visualTypeSchema,
  colSpan: z.union([z.literal(4), z.literal(6), z.literal(8), z.literal(12)]),
  rowHeight: z.enum(["sm", "md", "lg"]).optional(),
  datasetSource: z.string().max(160).optional(),
  chartSpec: chartSpecLooseSchema.optional(),
  diagramSpec: diagramSpecSchema.optional(),
  kpiConfig: z
    .object({
      value: z.string().max(120),
      delta: z.string().max(120).optional(),
      deltaPositive: z.boolean().optional(),
      sparkline: z.array(z.number().finite()).max(60).optional(),
      goalLabel: z.string().max(120).optional(),
      unit: z.string().max(40).optional(),
      metricRef: z.string().max(120).optional(),
      category: z.string().max(120).optional(),
    })
    .optional(),
  tableConfig: z
    .object({
      columns: z.array(z.string().max(120)).max(30),
      rows: z.array(z.array(z.string().max(300)).max(30)).max(200),
      categoryColumnIndex: z.number().int().min(0).max(29).optional(),
    })
    .optional(),
  crossFilterField: z.string().max(80).optional(),
  goalValue: z.number().finite().optional(),
  paletteId: z.string().max(60).optional(),
});

const activeFiltersSchema = z.object({
  departments: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  region: z.string().trim().max(80).optional(),
  currency: z.enum(["USD", "KHR"]).optional(),
  language: z.enum(["en", "km"]).optional(),
  selectedCategory: z.string().trim().max(120).optional(),
});

const createDashboardSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  titleKm: z.string().trim().max(200).optional(),
  description: z.string().max(600).optional(),
  templateId: z.string().trim().max(120).optional(),
  themeMode: z.enum(["auto", "dark", "light"]).optional(),
  tiles: z.array(tileSchema).max(40).optional(),
  activeFilters: activeFiltersSchema.optional(),
});

const updateDashboardSchema = z.object({
  expectedRevision: z.number().int().min(1).max(2_147_483_647),
  title: z.string().trim().min(1).max(200).optional(),
  titleKm: z.string().trim().max(200).optional(),
  description: z.string().max(600).optional(),
  themeMode: z.enum(["auto", "dark", "light"]).optional(),
  activeFilters: activeFiltersSchema.optional(),
  tiles: z.array(tileSchema).max(40),
});

const renderDashboardSchema = activeFiltersSchema.extend({
  theme: z.enum(["dark", "light"]).optional(),
});

const aiPlanSchema = z.object({
  prompt: z.string().trim().min(1).max(2_000),
  inputLanguage: z.enum(["en", "km"]).optional(),
});

const aiApplySchema = z.object({
  proposal: z.object({
    proposalId: z.string().trim().min(1).max(120),
    dashboardId: z.string().trim().min(1).max(160),
    expectedRevision: z.number().int().min(1).max(2_147_483_647),
    prompt: z.string().min(1).max(2_000),
    inputLanguage: z.enum(["en", "km"]),
    actionSummary: z.string().min(1).max(500),
    addedTiles: z.array(tileSchema).max(20),
    updatedTiles: z.array(tileSchema).max(20),
    narrativeSummary: z.string().max(1_000),
    requiresApproval: z.literal(true),
    source: z.literal("typed_ai"),
    createdAt: z.string().min(1).max(80),
    proposalSignature: z.string().max(256).optional(),
  }),
  approved: z.boolean(),
});

const pushToDeckSchema = activeFiltersSchema.extend({
  presentationId: z.string().trim().min(1).max(160).optional(),
  tileId: z.string().trim().min(1).max(120).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  theme: z.enum(["dark", "light"]).optional(),
});

const exportSvgSchema = activeFiltersSchema.extend({
  tileId: z.string().trim().min(1).max(120).optional(),
  theme: z.enum(["dark", "light"]).optional(),
  format: z.enum(["svg", "json"]).optional(),
});

function scopeKey(tenantId: string, workspaceId: string): string {
  return `${tenantId}::${workspaceId}`;
}

function itemKey(tenantId: string, workspaceId: string, id: string): string {
  return `${tenantId}::${workspaceId}::${id}`;
}

function validateDashboardTilesSafety(tiles: DashboardCanvasTile[]): void {
  const seenTileIds = new Set<string>();
  for (const tile of tiles) {
    if (seenTileIds.has(tile.tileId)) {
      throw new DashboardStudioError(400, "DUPLICATE_TILE_ID", `Duplicate tileId '${tile.tileId}'.`);
    }
    seenTileIds.add(tile.tileId);

    const titleCheck = scanForUnsafeAnalyticalInput(tile.title);
    if (!titleCheck.safe) {
      throw new DashboardStudioError(400, "UNSAFE_DASHBOARD_INPUT", titleCheck.reasons.join(" "));
    }
    if (tile.chartSpec) {
      const safety = validateChartSpecSafety(tile.chartSpec);
      if (!safety.safe) {
        throw new DashboardStudioError(400, "UNSAFE_CHART_SPEC", safety.reasons.join(" "));
      }
    }
  }
}

export function createDashboardStudioStore(opts?: {
  audit?: AuditStore;
  studioStore?: StudioArtifactStore;
}): DashboardStudioStore {
  const dashboards = new Map<string, InteractiveDashboardDocument>();
  const seededScopes = new Set<string>();
  const audit = opts?.audit;
  const studioStore = opts?.studioStore;

  const ensureSeededForScope = (actor: ActorContext): void => {
    const sk = scopeKey(actor.tenantId, actor.workspaceId);
    if (seededScopes.has(sk)) return;
    seededScopes.add(sk);

    CURATED_DASHBOARD_TEMPLATES.forEach((tpl, idx) => {
      const dashId = `dash_seed_${idx + 1}_${tpl.templateId}`;
      const doc = createCuratedDashboardDocument({
        templateId: tpl.templateId,
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        createdBy: "system_seed",
        dashboardId: dashId,
      });
      dashboards.set(itemKey(actor.tenantId, actor.workspaceId, dashId), doc);
    });
  };

  const recordAudit = async (
    actor: ActorContext,
    action: string,
    targetId: string,
    summary: string,
    outcome: "success" | "denied" | "failed" = "success",
  ): Promise<void> => {
    if (!audit) return;
    await audit.append({
      auditId: `aud_${randomUUID().slice(0, 10)}`,
      tenantId: actor.tenantId,
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
      actorRole: actor.role,
      source: "manual",
      action,
      outcome,
      summary,
      metadata: { targetId },
      createdAt: new Date().toISOString(),
    });
  };

  const getOwnedRecord = (actor: ActorContext, dashboardId: string): InteractiveDashboardDocument => {
    ensureSeededForScope(actor);
    const exact = dashboards.get(itemKey(actor.tenantId, actor.workspaceId, dashboardId));
    if (exact) return exact;
    for (const cand of dashboards.values()) {
      if (cand.dashboardId === dashboardId) {
        assertTenantWorkspaceAccess(actor, cand.tenantId, cand.workspaceId);
      }
    }
    throw new DashboardStudioError(404, "DASHBOARD_NOT_FOUND", `Dashboard '${dashboardId}' not found.`);
  };

  return {
    async listDashboards(actor) {
      assertCanPerform(actor, "dashboard", "read");
      ensureSeededForScope(actor);

      const list: DashboardSummary[] = [];
      for (const doc of dashboards.values()) {
        if (doc.tenantId === actor.tenantId && doc.workspaceId === actor.workspaceId) {
          list.push({
            dashboardId: doc.dashboardId,
            title: doc.title,
            titleKm: doc.titleKm,
            description: doc.description,
            revision: doc.revision,
            themeMode: doc.themeMode ?? "auto",
            tileCount: doc.tiles.length,
            activeFilters: structuredClone(doc.activeFilters),
            createdAt: doc.createdAt,
            updatedAt: doc.updatedAt,
          });
        }
      }
      return list;
    },

    async getDashboard(actor, dashboardId) {
      assertCanPerform(actor, "dashboard", "read");
      const doc = getOwnedRecord(actor, dashboardId);
      return structuredClone(doc);
    },

    async createDashboard(actor, input) {
      assertCanPerform(actor, "dashboard", "create");
      ensureSeededForScope(actor);

      if (input.title) {
        const check = scanForUnsafeAnalyticalInput(input.title);
        if (!check.safe) {
          throw new DashboardStudioError(400, "UNSAFE_DASHBOARD_INPUT", check.reasons.join(" "));
        }
      }
      if (input.tiles) {
        validateDashboardTilesSafety(input.tiles);
      }

      const created = createCuratedDashboardDocument({
        templateId: input.templateId,
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        createdBy: actor.userId,
        title: input.title,
        titleKm: input.titleKm,
        description: input.description,
      });

      if (input.themeMode) created.themeMode = input.themeMode;
      if (input.activeFilters) {
        created.activeFilters = { ...created.activeFilters, ...input.activeFilters };
      }
      if (input.tiles && input.tiles.length > 0) {
        created.tiles = structuredClone(input.tiles);
      }
      created.insights = generateDashboardNarrativeInsights(created, created.activeFilters);

      dashboards.set(itemKey(actor.tenantId, actor.workspaceId, created.dashboardId), created);
      await recordAudit(actor, "bi.dashboard.created", created.dashboardId, `Created dashboard '${created.title}'.`);
      return structuredClone(created);
    },

    async updateDashboard(actor, dashboardId, input) {
      assertCanPerform(actor, "dashboard", "write");
      const existing = getOwnedRecord(actor, dashboardId);

      if (input.expectedRevision !== existing.revision) {
        throw new DashboardStudioError(
          409,
          "REVISION_CONFLICT",
          `Dashboard modified concurrently (expected rev ${input.expectedRevision}, current rev ${existing.revision}).`,
        );
      }
      if (input.title) {
        const check = scanForUnsafeAnalyticalInput(input.title);
        if (!check.safe) {
          throw new DashboardStudioError(400, "UNSAFE_DASHBOARD_INPUT", check.reasons.join(" "));
        }
      }
      validateDashboardTilesSafety(input.tiles);

      const nextFilters: DashboardActiveFilters = input.activeFilters
        ? { ...existing.activeFilters, ...input.activeFilters }
        : existing.activeFilters;

      const updated: InteractiveDashboardDocument = {
        ...structuredClone(existing),
        title: input.title?.trim() || existing.title,
        titleKm: input.titleKm !== undefined ? input.titleKm : existing.titleKm,
        description: input.description !== undefined ? input.description : existing.description,
        themeMode: input.themeMode ?? existing.themeMode,
        activeFilters: nextFilters,
        tiles: structuredClone(input.tiles),
        revision: existing.revision + 1,
        updatedAt: new Date().toISOString(),
      };
      updated.insights = generateDashboardNarrativeInsights(updated, updated.activeFilters);

      dashboards.set(itemKey(actor.tenantId, actor.workspaceId, dashboardId), updated);
      await recordAudit(actor, "bi.dashboard.updated", dashboardId, `Updated dashboard '${updated.title}' to rev ${updated.revision}.`);
      return structuredClone(updated);
    },

    async deleteDashboard(actor, dashboardId) {
      assertCanPerform(actor, "dashboard", "write");
      const existing = getOwnedRecord(actor, dashboardId);
      dashboards.delete(itemKey(actor.tenantId, actor.workspaceId, dashboardId));
      await recordAudit(actor, "bi.dashboard.deleted", dashboardId, `Deleted dashboard '${existing.title}'.`);
      return { deleted: true, dashboardId };
    },

    async renderDashboard(actor, dashboardId, input) {
      assertCanPerform(actor, "dashboard", "read");
      const doc = getOwnedRecord(actor, dashboardId);
      const { theme, ...filters } = input ?? {};
      return evaluateInteractiveDashboard(structuredClone(doc), filters, { theme });
    },

    async planAiDashboard(actor, dashboardId, input) {
      assertCanPerform(actor, "ai_assistant", "read");
      assertCanPerform(actor, "dashboard", "write");
      const doc = getOwnedRecord(actor, dashboardId);
      return planDashboardGeneration({
        actor,
        dashboard: structuredClone(doc),
        prompt: input.prompt,
        inputLanguage: input.inputLanguage,
      });
    },

    async applyAiDashboard(actor, dashboardId, proposal, approved) {
      assertCanPerform(actor, "ai_assistant", "apply_ai");
      assertCanPerform(actor, "dashboard", "write");
      const doc = getOwnedRecord(actor, dashboardId);
      const updated = applyDashboardProposal({
        actor,
        dashboard: structuredClone(doc),
        proposal,
        approved,
      });
      dashboards.set(itemKey(actor.tenantId, actor.workspaceId, dashboardId), updated);
      await recordAudit(
        actor,
        "bi.dashboard.ai_applied",
        dashboardId,
        `Applied AI proposal '${proposal.proposalId}' (${proposal.actionSummary}) at rev ${updated.revision}.`,
      );
      const evaluated = evaluateInteractiveDashboard(structuredClone(updated), updated.activeFilters);
      return { dashboard: structuredClone(updated), evaluated };
    },

    async pushDashboardToDeck(actor, dashboardId, input) {
      assertCanPerform(actor, "dashboard", "read");
      assertCanPerform(actor, "presentation", "write");
      if (!studioStore) {
        throw new DashboardStudioError(
          503,
          "PRESENTATION_STORE_UNAVAILABLE",
          "Presentation studio store is not configured on this route.",
        );
      }

      const doc = getOwnedRecord(actor, dashboardId);
      const evaluated = evaluateInteractiveDashboard(
        structuredClone(doc),
        {
          departments: input.departments,
          region: input.region,
          currency: input.currency,
          language: input.language,
          selectedCategory: input.selectedCategory,
        },
        { theme: input.theme },
      );

      const targetTile =
        (input.tileId ? doc.tiles.find((t) => t.tileId === input.tileId) : undefined) ??
        doc.tiles.find((t) => t.chartSpec || t.diagramSpec) ??
        doc.tiles[0];
      if (!targetTile) {
        throw new DashboardStudioError(400, "NO_VISUAL_TILE", "Dashboard has no tiles to push.");
      }

      let targetPresentationId = input.presentationId;
      if (!targetPresentationId) {
        const decks = await studioStore.listPresentations(actor);
        targetPresentationId = decks[0]?.presentationId;
      }
      if (!targetPresentationId) {
        throw new DashboardStudioError(404, "PRESENTATION_NOT_FOUND", "No target presentation found.");
      }
      const deck = await studioStore.getPresentation(actor, targetPresentationId);

      const slideTitle = input.title?.trim() || `${targetTile.title} · ${doc.title}`;
      const slideKey = `bi_dash_${doc.dashboardId}_${targetTile.tileId}`;
      const existingIdx = deck.slides.findIndex((s) => s.slideId === slideKey);
      const targetSlideId = existingIdx >= 0 ? deck.slides[existingIdx]!.slideId : slideKey;

      const elements: SlideElement[] = [
        {
          elementId: "el_bi_dash_heading",
          type: "text",
          text: slideTitle,
          fontSizePt: 22,
          bold: true,
          color: deck.theme.primaryColor,
          bounds: { xIn: 0.7, yIn: 0.5, wIn: 11.8, hIn: 0.7 },
          zIndex: 1,
          locked: false,
          altText: slideTitle,
        },
      ];

      if (targetTile.chartSpec) {
        elements.push({
          elementId: "el_bi_dash_chart",
          type: "chart",
          chartSpec: structuredClone(targetTile.chartSpec),
          bounds: { xIn: 0.8, yIn: 1.5, wIn: 11.7, hIn: 5.1 },
          zIndex: 2,
          locked: false,
          altText: targetTile.chartSpec.altSummaryEn,
        });
      } else if (targetTile.diagramSpec) {
        const nodes = targetTile.diagramSpec.nodes.slice(0, 8);
        const cols = Math.min(4, Math.max(1, nodes.length));
        nodes.forEach((n, idx) => {
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          const xIn = 0.8 + col * 3.05;
          const yIn = 1.6 + row * 2.3;
          elements.push({
            elementId: `el_diag_node_${idx}`,
            type: "shape",
            shapeKind: "round_rect",
            fillColor: n.status === "warning" ? "#FEF3C7" : "#EFF6FF",
            borderColor: deck.theme.accentColor,
            labelText: n.metricText ? `${n.label}\n(${n.metricText})` : n.label,
            bounds: { xIn, yIn, wIn: 2.6, hIn: 1.4 },
            zIndex: 2 + idx,
            locked: false,
            altText: `${n.label}${n.subtitle ? `: ${n.subtitle}` : ""}`,
          });
        });
      } else if (targetTile.tableConfig) {
        elements.push({
          elementId: "el_bi_dash_table",
          type: "table",
          headers: targetTile.tableConfig.columns,
          rows: targetTile.tableConfig.rows.slice(0, 12),
          bounds: { xIn: 0.8, yIn: 1.5, wIn: 11.7, hIn: 5.0 },
          zIndex: 2,
          locked: false,
          altText: targetTile.title,
        });
      } else {
        elements.push({
          elementId: "el_bi_dash_kpi",
          type: "shape",
          shapeKind: "round_rect",
          fillColor: "#EFF6FF",
          borderColor: deck.theme.accentColor,
          labelText: `${targetTile.title}: ${targetTile.kpiConfig?.value ?? evaluated.baseKpis.netSales}`,
          bounds: { xIn: 1.4, yIn: 2.0, wIn: 10.5, hIn: 2.4 },
          zIndex: 2,
          locked: false,
          altText: targetTile.title,
        });
      }

      const newSlide: PresentationSlide = {
        slideId: targetSlideId,
        order: existingIdx >= 0 ? deck.slides[existingIdx]!.order : deck.slides.length + 1,
        layoutId: targetTile.chartSpec ? "chart_story" : targetTile.tableConfig ? "table_focus" : "kpi_summary",
        title: slideTitle,
        speakerNotes: `Synced from PowerBI Studio '${doc.title}' (Rev ${doc.revision}). Insights: ${evaluated.insights.map((i) => i.summary).join(" ")}`,
        readingOrder: elements.map((e) => e.elementId),
        sourceRefs: [],
        elements,
      };

      const nextSlides = structuredClone(deck.slides);
      const mode: "updated" | "appended" = existingIdx >= 0 ? "updated" : "appended";
      if (existingIdx >= 0) {
        nextSlides[existingIdx] = newSlide;
      } else {
        nextSlides.push(newSlide);
      }

      const updatedDeck = await studioStore.updatePresentation(actor, deck.presentationId, {
        expectedRevision: deck.revision,
        slides: nextSlides,
      });

      return {
        presentation: {
          presentationId: updatedDeck.presentationId,
          title: updatedDeck.title,
          revision: updatedDeck.revision,
        },
        slideId: targetSlideId,
        mode,
        tileId: targetTile.tileId,
      };
    },

    async exportDashboardSvg(actor, dashboardId, input) {
      assertCanPerform(actor, "dashboard", "read");
      const doc = getOwnedRecord(actor, dashboardId);
      const { tileId, theme, ...filters } = input ?? {};
      const evaluated = evaluateInteractiveDashboard(structuredClone(doc), filters, { theme });

      if (tileId) {
        const found = evaluated.evaluatedTiles.find((t) => t.tileId === tileId);
        if (found?.svg) {
          return {
            svg: found.svg,
            filename: safeStudioDownloadFilename(`${doc.title}-${found.title}.svg`, "visual.svg"),
          };
        }
      }
      return {
        svg: evaluated.compositeSvg,
        filename: safeStudioDownloadFilename(`${doc.title}-dashboard.svg`, "dashboard.svg"),
      };
    },
  };
}

export interface DashboardStudioRoutesDeps {
  store?: DashboardStudioStore;
  dashboardStore?: DashboardStudioStore;
  studioStore?: StudioArtifactStore;
  getActor: (req: Request) => ActorContext;
}

export function registerDashboardStudioRoutes(
  app: Express,
  deps: DashboardStudioRoutesDeps,
): void {
  const activeStore =
    deps.store ??
    deps.dashboardStore ??
    createDashboardStudioStore({ studioStore: deps.studioStore });
  const { getActor } = deps;

  const handleErr = (err: unknown, res: Parameters<typeof handleStudioRouteError>[1], next: Parameters<typeof handleStudioRouteError>[2]) => {
    if (err instanceof DashboardStudioError || err instanceof IntelligenceEngineError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    handleStudioRouteError(err, res, next);
  };

  app.get("/api/bi/dashboards", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const parsedQuery = collectionPaginationQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        res.status(400).json({ error: "Invalid pagination query", code: "VALIDATION_ERROR", issues: parsedQuery.error.issues });
        return;
      }
      const dashboards = await activeStore.listDashboards(actor);
      const page = paginateCollection(dashboards, parsedQuery.data);
      res.json({
        dashboards: page.items,
        total: page.total,
        limit: page.limit,
        offset: page.offset,
        templates: CURATED_DASHBOARD_TEMPLATES.map((t) => ({ templateId: t.templateId, title: t.title, titleKm: t.titleKm, description: t.description, category: t.category })),
      });
    } catch (err) {
      handleErr(err, res, next);
    }
  });

  app.post("/api/bi/dashboards", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      const actor = getActor(req);
      const parsed = createDashboardSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid dashboard payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const dashboard = await activeStore.createDashboard(actor, {
        ...parsed.data,
        tiles: parsed.data.tiles as unknown as DashboardCanvasTile[] | undefined,
      });
      res.status(201).json({ dashboard });
    } catch (err) {
      handleErr(err, res, next);
    }
  });

  app.get("/api/bi/dashboards/:id", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid dashboard id", code: "INVALID_DASHBOARD_ID" });
        return;
      }
      const actor = getActor(req);
      const dashboard = await activeStore.getDashboard(actor, req.params.id);
      res.json({ dashboard });
    } catch (err) {
      handleErr(err, res, next);
    }
  });

  app.put("/api/bi/dashboards/:id", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid dashboard id", code: "INVALID_DASHBOARD_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = updateDashboardSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid dashboard update payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const dashboard = await activeStore.updateDashboard(actor, req.params.id, {
        ...parsed.data,
        tiles: parsed.data.tiles as unknown as DashboardCanvasTile[],
      });
      res.json({ dashboard });
    } catch (err) {
      handleErr(err, res, next);
    }
  });

  app.delete("/api/bi/dashboards/:id", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid dashboard id", code: "INVALID_DASHBOARD_ID" });
        return;
      }
      const actor = getActor(req);
      const result = await activeStore.deleteDashboard(actor, req.params.id);
      res.json(result);
    } catch (err) {
      handleErr(err, res, next);
    }
  });

  app.post("/api/bi/dashboards/:id/render", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid dashboard id", code: "INVALID_DASHBOARD_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = renderDashboardSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid dashboard render payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const evaluated = await activeStore.renderDashboard(actor, req.params.id, parsed.data);
      res.json(evaluated);
    } catch (err) {
      handleErr(err, res, next);
    }
  });

  app.post("/api/bi/dashboards/:id/ai/plan", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid dashboard id", code: "INVALID_DASHBOARD_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = aiPlanSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid AI dashboard plan payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const proposal = await activeStore.planAiDashboard(actor, req.params.id, parsed.data);
      res.json({ proposal });
    } catch (err) {
      handleErr(err, res, next);
    }
  });

  app.post("/api/bi/dashboards/:id/ai/apply", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid dashboard id", code: "INVALID_DASHBOARD_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = aiApplySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid AI dashboard apply payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const result = await activeStore.applyAiDashboard(
        actor,
        req.params.id,
        parsed.data.proposal as unknown as DashboardAiProposal,
        parsed.data.approved,
      );
      res.json({ ...result, appliedProposalId: parsed.data.proposal.proposalId });
    } catch (err) {
      handleErr(err, res, next);
    }
  });

  app.post("/api/bi/dashboards/:id/push-to-deck", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid dashboard id", code: "INVALID_DASHBOARD_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = pushToDeckSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid push-to-deck payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const result = await activeStore.pushDashboardToDeck(actor, req.params.id, parsed.data);
      res.json(result);
    } catch (err) {
      handleErr(err, res, next);
    }
  });

  app.post("/api/bi/dashboards/:id/export/svg", async (req, res, next) => {
    try {
      setNoStoreHeaders(res);
      if (!isValidStudioIdParam(req.params.id)) {
        res.status(400).json({ error: "Invalid dashboard id", code: "INVALID_DASHBOARD_ID" });
        return;
      }
      const actor = getActor(req);
      const parsed = exportSvgSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid SVG export payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      const { svg, filename } = await activeStore.exportDashboardSvg(actor, req.params.id, parsed.data);
      if (parsed.data.format === "json" || req.query.format === "json") {
        res.json({ svg, filename });
        return;
      }
      res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.send(svg);
    } catch (err) {
      handleErr(err, res, next);
    }
  });
}
