import http from "node:http";
import express, { type NextFunction, type Request, type Response } from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  ActorContext,
  UxTelemetryEventRecord,
  UxTelemetryInsightsReport,
} from "@ai-office-suite/shared-contracts";
import { InMemoryAuditStore } from "@ai-office-suite/audit";
import { AuthorizationError, isWorkspaceRole } from "@ai-office-suite/authorization";
import {
  PgliteDatabaseAdapter,
  PostgreSqlDocumentRepository,
  UiPlatformRepository,
  UxTelemetryRepository,
  initializePaGovernanceSchema,
  initializePostgreSqlSchema,
  initializeUiPlatformSchema,
  initializeUxTelemetrySchema,
  verifyDatabaseRlsReadiness,
  verifyPaRlsReadiness,
  withTenantTransaction,
} from "@ai-office-suite/database";
import { DocumentService } from "@ai-office-suite/documents-module";
import { AuthenticationError, authenticateUserWithPassword, hashPassword } from "@ai-office-suite/identity";
import { createJwtAuthMiddleware, type AuthenticatedRequest } from "@ai-office-suite/identity/express";
import { initializeIntegrationSchema } from "@ai-office-suite/integration-engine";
import { InMemoryStorageAdapter } from "@ai-office-suite/storage";
import { AiDocumentExecutor } from "@ai-office-suite/ai-module";
import { LocalDocumentGateway, PgDocumentGateway } from "../apps/api/src/documentGateway.ts";
import {
  createInMemoryUiPlatformStore,
  registerUiPlatformRoutes,
} from "../apps/api/src/routes/uiPlatformRoutes.ts";
import {
  computeUxTelemetryInsights,
  escapeCsvCell,
  registerUxTelemetryRoutes,
  sanitizeTelemetryMetadata,
} from "../apps/api/src/routes/uxTelemetryRoutes.ts";

async function startRouteServer(setup: (app: express.Express) => void): Promise<{
  baseUrl: string;
  stop: () => Promise<void>;
}> {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  setup(app);
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AuthenticationError || err instanceof AuthorizationError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : "Internal error" });
  });

  let server!: http.Server;
  const baseUrl = await new Promise<string>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr !== "object") {
        throw new Error("Failed to bind ephemeral port.");
      }
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
  return {
    baseUrl,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function headersFor(actor: ActorContext): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "x-tenant-id": actor.tenantId,
    "x-workspace-id": actor.workspaceId,
    "x-user-id": actor.userId,
    "x-workspace-role": actor.role,
  };
}

describe("UX Behavior Telemetry & Usability Insights Platform", () => {
  describe("1. Privacy Sanitization, Scoring Engine & CSV Injection Defense", () => {
    it("scrubs PII/secret metadata keys and neutralizes CSV formula injection", () => {
      const clean = sanitizeTelemetryMetadata({
        email: "alice@secret.test",
        prompt: "Summarize Q4 financials",
        query: "confidential merger",
        token: ["sk", "proj", "secret123456789012345678901234"].join("-"),
        user: "alice",
        userId: "u-secret",
        ip: "10.0.0.1",
        clientIp: "192.168.1.1",
        url: "https://internal.local/secret",
        pageUrl: "https://internal.local/doc",
        filename: "payroll-2026.csv",
        __proto__: { polluted: true },
        reason: "Timeout contacting bob@example.com with sk-12345678901234567890",
        clickCount: 4,
        hadUnsaved: true,
        tooltip: "Save tooltip",
      });

      expect(clean).not.toHaveProperty("email");
      expect(clean).not.toHaveProperty("prompt");
      expect(clean).not.toHaveProperty("query");
      expect(clean).not.toHaveProperty("token");
      expect(clean).not.toHaveProperty("user");
      expect(clean).not.toHaveProperty("userId");
      expect(clean).not.toHaveProperty("ip");
      expect(clean).not.toHaveProperty("clientIp");
      expect(clean).not.toHaveProperty("url");
      expect(clean).not.toHaveProperty("pageUrl");
      expect(clean).not.toHaveProperty("filename");
      expect(clean.clickCount).toBe(4);
      expect(clean.hadUnsaved).toBe(true);
      expect(clean.tooltip).toBe("Save tooltip");
      expect(String(clean.reason)).toContain("[REDACTED_EMAIL]");
      expect(String(clean.reason)).toContain("[REDACTED]");
      expect(String(clean.reason)).not.toContain("bob@example.com");

      expect(escapeCsvCell("=CMD|'/C calc'!A0")).toBe("'=CMD|'/C calc'!A0");
      expect(escapeCsvCell("  =CMD|'/C calc'!A0")).toBe("'  =CMD|'/C calc'!A0");
      expect(escapeCsvCell("+SUM(A1:A2)")).toBe("'+SUM(A1:A2)");
      expect(escapeCsvCell("-2+3")).toBe("'-2+3");
      expect(escapeCsvCell("@HYPERLINK(\"http://evil\")")).toBe("\"'@HYPERLINK(\"\"http://evil\"\")\"");
    });

    it("scores healthy vs high-friction features and produces concrete UX recommendations", () => {
      const now = new Date("2026-12-04T12:00:00.000Z");
      const baseEv = (over: Partial<UxTelemetryEventRecord>): UxTelemetryEventRecord => ({
        eventId: `ev_${Math.random().toString(36).slice(2)}`,
        tenantId: "t1",
        workspaceId: "w1",
        userId: "u1",
        actorRole: "editor",
        sessionId: "ses_abc123",
        eventType: "feature_use",
        studioId: "documents",
        featureArea: "document_editor",
        action: "edit",
        targetId: null,
        flowName: null,
        flowStep: null,
        outcome: "success",
        durationMs: null,
        viewportBucket: "desktop",
        locale: "en",
        metadata: {},
        occurredAt: "2026-12-04T11:00:00.000Z",
        createdAt: "2026-12-04T11:00:00.000Z",
        ...over,
      });

      const events: UxTelemetryEventRecord[] = [
        baseEv({ eventType: "page_view", action: "studio_view" }),
        baseEv({ eventType: "feature_use", action: "save" }),
        baseEv({ eventType: "feature_use", action: "format" }),
        baseEv({ eventType: "funnel_step", flowName: "save_document", flowStep: "start", action: "flow_start" }),
        baseEv({ eventType: "funnel_step", flowName: "save_document", flowStep: "complete", action: "flow_complete", durationMs: 240 }),
        // High-friction data_prep feature
        baseEv({ studioId: "documents", featureArea: "data_prep", eventType: "page_view", action: "panel_view" }),
        baseEv({ studioId: "documents", featureArea: "data_prep", eventType: "friction_signal", action: "rage_click", targetId: "stage-csv-btn", outcome: "friction", viewportBucket: "mobile" }),
        baseEv({ studioId: "documents", featureArea: "data_prep", eventType: "friction_signal", action: "rage_click", targetId: "stage-csv-btn", outcome: "friction", viewportBucket: "mobile", userId: "u2" }),
        baseEv({ studioId: "documents", featureArea: "data_prep", eventType: "friction_signal", action: "dead_click", targetId: "profile-help-chip", outcome: "friction" }),
        baseEv({ studioId: "documents", featureArea: "data_prep", eventType: "friction_signal", action: "quick_bounce", outcome: "friction", durationMs: 1400 }),
        baseEv({ studioId: "documents", featureArea: "data_prep", eventType: "error", action: "stage_failed", targetId: "stage-csv-btn", outcome: "error" }),
        baseEv({ studioId: "documents", featureArea: "data_prep", eventType: "funnel_step", flowName: "stage_dataset", flowStep: "start", action: "flow_start" }),
        baseEv({ studioId: "documents", featureArea: "data_prep", eventType: "funnel_step", flowName: "stage_dataset", flowStep: "abandon", action: "flow_abandon", outcome: "abandoned", durationMs: 3200 }),
      ];

      const report = computeUxTelemetryInsights({
        events,
        windowDays: 30,
        filters: { studioId: null, viewportBucket: null, locale: null, featureArea: null },
        now,
      });

      const healthyDoc = report.features.find((f) => f.featureArea === "document_editor");
      const brokenPrep = report.features.find((f) => f.featureArea === "data_prep");

      expect(healthyDoc?.status).toBe("healthy");
      expect(healthyDoc!.usabilityScore).toBeGreaterThanOrEqual(80);
      expect(brokenPrep?.status).toBe("needs_attention");
      expect(brokenPrep!.usabilityScore).toBeLessThan(60);
      expect(report.needsAttention.map((f) => f.featureArea)).toContain("data_prep");
      expect(report.frictionHotspots[0]?.targetId).toBe("stage-csv-btn");
      expect(report.recommendations.some((r) => r.featureArea === "data_prep")).toBe(true);
      expect(report.adoptionGaps.some((g) => g.featureArea === "spreadsheet_studio")).toBe(true);
    });
  });

  describe("2. Provisional-Local Mode (In-Memory Store, RBAC, Feedback Correlation, Exports & Retention)", () => {
    const tenantA = "tenant_tel_a";
    const tenantB = "tenant_tel_b";
    const wsA = "ws_tel_a";
    const wsB = "ws_tel_b";

    const ownerA: ActorContext = { tenantId: tenantA, workspaceId: wsA, userId: "u_owner_a", role: "owner" };
    const adminA: ActorContext = { tenantId: tenantA, workspaceId: wsA, userId: "u_admin_a", role: "administrator" };
    const managerA: ActorContext = { tenantId: tenantA, workspaceId: wsA, userId: "u_mgr_a", role: "workspace_manager" };
    const auditorA: ActorContext = { tenantId: tenantA, workspaceId: wsA, userId: "u_aud_a", role: "auditor" };
    const editorA: ActorContext = { tenantId: tenantA, workspaceId: wsA, userId: "u_editor_a", role: "editor" };
    const viewerA: ActorContext = { tenantId: tenantA, workspaceId: wsA, userId: "u_viewer_a", role: "viewer" };
    const ownerB: ActorContext = { tenantId: tenantB, workspaceId: wsB, userId: "u_owner_b", role: "owner" };

    let audit: InMemoryAuditStore;
    let baseUrl: string;
    let stopServer: () => Promise<void>;

    beforeAll(async () => {
      const storage = new InMemoryStorageAdapter();
      audit = new InMemoryAuditStore();
      const docs = new DocumentService(storage, audit);
      const aiExec = new AiDocumentExecutor(docs, audit);
      const gateway = new LocalDocumentGateway(docs, aiExec, audit, { storage });
      const uiStore = createInMemoryUiPlatformStore();

      const srv = await startRouteServer((app) => {
        const getActor = (req: Request): ActorContext => {
          const roleRaw = String(req.header("x-workspace-role") ?? "editor").toLowerCase();
          return {
            tenantId: String(req.header("x-tenant-id") ?? tenantA),
            workspaceId: String(req.header("x-workspace-id") ?? wsA),
            userId: String(req.header("x-user-id") ?? editorA.userId),
            role: isWorkspaceRole(roleRaw) ? roleRaw : "editor",
          };
        };
        registerUiPlatformRoutes(app, { gateway, getActor, store: uiStore });
        registerUxTelemetryRoutes(app, { gateway, getActor, uiPlatformStore: uiStore });
      });
      baseUrl = srv.baseUrl;
      stopServer = srv.stop;
    });

    afterAll(async () => {
      await stopServer();
    });

    it("enforces validation, spoofing defense, RBAC, feedback correlation, exports, and deletion flows", async () => {
      // Invalid batch payloads -> 400
      const emptyRes = await fetch(`${baseUrl}/api/v1/telemetry/events`, {
        method: "POST",
        headers: headersFor(editorA),
        body: JSON.stringify({ events: [] }),
      });
      expect(emptyRes.status).toBe(400);
      expect(emptyRes.headers.get("cache-control")).toContain("no-store");

      const tooMany = Array.from({ length: 51 }, () => ({
        sessionId: "ses_batch_test",
        eventType: "feature_use",
        studioId: "documents",
        featureArea: "document_editor",
        action: "save",
      }));
      const overCapRes = await fetch(`${baseUrl}/api/v1/telemetry/events`, {
        method: "POST",
        headers: headersFor(editorA),
        body: JSON.stringify({ events: tooMany }),
      });
      expect(overCapRes.status).toBe(400);

      // Submit feedback correlated with Data Preparation
      const fbRes = await fetch(`${baseUrl}/api/v1/feedback`, {
        method: "POST",
        headers: headersFor(editorA),
        body: JSON.stringify({
          category: "bug",
          priority: "high",
          view_id: "data_prep",
          description: "Staging CSV button feels unresponsive on mobile.",
        }),
      });
      expect(fbRes.status).toBe(201);

      // Ingest mixed events (including old event > 120d ago for retention test, plus Khmer mobile friction)
      const oldIso = new Date(Date.now() - 120 * 86_400_000).toISOString();
      const recentIso = new Date(Date.now() - 60_000).toISOString();

      const ingestEditor = await fetch(`${baseUrl}/api/v1/telemetry/events`, {
        method: "POST",
        headers: headersFor(editorA),
        body: JSON.stringify({
          events: [
            {
              sessionId: "ses_ed_1",
              eventType: "page_view",
              studioId: "documents",
              featureArea: "document_editor",
              action: "studio_view",
              locale: "en",
              viewportBucket: "desktop",
              occurredAt: recentIso,
            },
            {
              sessionId: "ses_ed_1",
              eventType: "funnel_step",
              studioId: "documents",
              featureArea: "document_editor",
              action: "flow_start",
              flowName: "create_document",
              flowStep: "start",
              occurredAt: recentIso,
            },
            {
              sessionId: "ses_ed_1",
              eventType: "funnel_step",
              studioId: "documents",
              featureArea: "document_editor",
              action: "flow_complete",
              flowName: "create_document",
              flowStep: "complete",
              durationMs: 950,
              occurredAt: recentIso,
            },
            {
              sessionId: "ses_ed_2",
              eventType: "friction_signal",
              studioId: "documents",
              featureArea: "data_prep",
              action: "rage_click",
              targetId: "stage-csv-btn",
              outcome: "friction",
              viewportBucket: "mobile",
              locale: "km",
              metadata: {
                email: "leak@corp.test",
                prompt: "raw secret prompt",
                clickCount: 4,
              },
              occurredAt: recentIso,
            },
            {
              sessionId: "ses_ed_2",
              eventType: "error",
              studioId: "documents",
              featureArea: "data_prep",
              action: "stage_failed",
              targetId: "stage-csv-btn",
              outcome: "error",
              viewportBucket: "mobile",
              locale: "km",
              occurredAt: recentIso,
            },
            {
              sessionId: "ses_ed_old",
              eventType: "feature_use",
              studioId: "documents",
              featureArea: "document_editor",
              action: "legacy_open",
              occurredAt: oldIso,
            },
          ],
        }),
      });
      expect(ingestEditor.status).toBe(202);
      expect(await ingestEditor.json()).toMatchObject({ accepted: 6 });

      // Viewer ingests one event too (for self-service delete check)
      const ingestViewer = await fetch(`${baseUrl}/api/v1/telemetry/events`, {
        method: "POST",
        headers: headersFor(viewerA),
        body: JSON.stringify({
          events: [
            {
              sessionId: "ses_vw_1",
              eventType: "feature_use",
              studioId: "analytics",
              featureArea: "powerbi_studio",
              action: "filter_apply",
              occurredAt: recentIso,
            },
          ],
        }),
      });
      expect(ingestViewer.status).toBe(202);

      // RBAC: editor & viewer CANNOT read insights/events/export
      for (const deniedActor of [editorA, viewerA]) {
        const denyIns = await fetch(`${baseUrl}/api/v1/telemetry/insights`, {
          headers: headersFor(deniedActor),
        });
        expect(denyIns.status).toBe(403);
        const denyEv = await fetch(`${baseUrl}/api/v1/telemetry/events`, {
          headers: headersFor(deniedActor),
        });
        expect(denyEv.status).toBe(403);
        const denyExp = await fetch(`${baseUrl}/api/v1/telemetry/export`, {
          headers: headersFor(deniedActor),
        });
        expect(denyExp.status).toBe(403);
      }

      // RBAC: owner, administrator, workspace_manager, auditor CAN read insights
      for (const readActor of [ownerA, adminA, managerA, auditorA]) {
        const okRes = await fetch(`${baseUrl}/api/v1/telemetry/insights?windowDays=30`, {
          headers: headersFor(readActor),
        });
        expect(okRes.status).toBe(200);
      }

      // Verify insights payload + correlated feedback + filtered query
      const insRes = await fetch(`${baseUrl}/api/v1/telemetry/insights?windowDays=30`, {
        headers: headersFor(ownerA),
      });
      const insights = (await insRes.json()) as UxTelemetryInsightsReport;
      expect(insights.summary.totalEvents).toBe(6); // old event > 30d excluded from 30d window
      expect(insights.summary.correlatedOpenFeedbackCount).toBe(1);
      const dataPrepHealth = insights.features.find((f) => f.featureArea === "data_prep");
      expect(dataPrepHealth?.openFeedbackCount).toBe(1);
      expect(dataPrepHealth?.status).toBe("needs_attention");

      // Locale & viewport filter check
      const kmMobileRes = await fetch(
        `${baseUrl}/api/v1/telemetry/insights?windowDays=30&viewportBucket=mobile&locale=km`,
        { headers: headersFor(ownerA) },
      );
      const kmMobileReport = (await kmMobileRes.json()) as UxTelemetryInsightsReport;
      expect(kmMobileReport.summary.totalEvents).toBe(2);

      // Pseudonymized event list strips raw userId and sensitive metadata keys
      const evListRes = await fetch(`${baseUrl}/api/v1/telemetry/events?windowDays=30`, {
        headers: headersFor(ownerA),
      });
      const evListBody = (await evListRes.json()) as {
        items: Array<{ actorHash: string; userId?: string; metadata: Record<string, unknown> }>;
      };
      const rageItem = evListBody.items.find((i) => i.metadata.clickCount === 4);
      expect(rageItem).toBeTruthy();
      expect(rageItem!.actorHash).toMatch(/^usr_[0-9a-f]{10}$/);
      expect(rageItem).not.toHaveProperty("userId");
      expect(rageItem!.metadata).not.toHaveProperty("email");
      expect(rageItem!.metadata).not.toHaveProperty("prompt");

      // CSV & JSON exports
      const csvRes = await fetch(`${baseUrl}/api/v1/telemetry/export?format=csv&windowDays=30`, {
        headers: headersFor(ownerA),
      });
      expect(csvRes.status).toBe(200);
      expect(csvRes.headers.get("content-type")).toContain("text/csv");
      expect(csvRes.headers.get("content-disposition")).toContain("attachment");
      const csvText = await csvRes.text();
      expect(csvText).toContain("feature_health,data_prep");

      const jsonExpRes = await fetch(`${baseUrl}/api/v1/telemetry/export?format=json&windowDays=30`, {
        headers: headersFor(ownerA),
      });
      expect(jsonExpRes.status).toBe(200);
      expect(jsonExpRes.headers.get("content-disposition")).toContain(".json");

      // Cross-tenant isolation: Tenant B sees 0 Tenant A events
      const betaInsRes = await fetch(`${baseUrl}/api/v1/telemetry/insights?windowDays=30`, {
        headers: headersFor(ownerB),
      });
      const betaInsights = (await betaInsRes.json()) as UxTelemetryInsightsReport;
      expect(betaInsights.summary.totalEvents).toBe(0);

      // Self-service privacy deletion deletes only viewerA's 1 event
      const delMineRes = await fetch(`${baseUrl}/api/v1/telemetry/my-data`, {
        method: "DELETE",
        headers: headersFor(viewerA),
      });
      expect(delMineRes.status).toBe(200);
      expect(await delMineRes.json()).toEqual({ ok: true, deletedCount: 1 });

      // Retention purge RBAC: auditor & editor denied; owner purges >90d event (the 120d-old row)
      const denyPurge = await fetch(`${baseUrl}/api/v1/telemetry/retention?olderThanDays=90`, {
        method: "DELETE",
        headers: headersFor(auditorA),
      });
      expect(denyPurge.status).toBe(403);

      const purgeRes = await fetch(`${baseUrl}/api/v1/telemetry/retention?olderThanDays=90`, {
        method: "DELETE",
        headers: headersFor(ownerA),
      });
      expect(purgeRes.status).toBe(200);
      const purgeJson = (await purgeRes.json()) as { ok: boolean; deletedCount: number };
      expect(purgeJson).toMatchObject({ ok: true, deletedCount: 1 });

      const auditActions = audit.listAll(tenantA, wsA).map((a) => a.action);
      expect(auditActions).toContain("ux_telemetry.insights_denied");
      expect(auditActions).toContain("ux_telemetry.retention_purge_denied");
      expect(auditActions).toContain("ux_telemetry.retention_purge");
    });
  });

  describe("3. PostgreSQL PGlite jwt-pg Mode (Least-Privilege RPCs & Exact 24 FORCE RLS Invariant)", () => {
    const TENANT_A = "11111111-1111-4111-8111-111111111301";
    const WS_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa301";
    const TENANT_B = "22222222-2222-4222-8222-222222222302";
    const WS_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb302";

    const USER_A_OWNER = "33333333-3333-4333-8333-333333333301";
    const USER_A_EDITOR = "33333333-3333-4333-8333-333333333303";
    const USER_B_OWNER = "44444444-4444-4444-8444-444444444305";

    let db: PgliteDatabaseAdapter;
    let baseUrl: string;
    let stopServer: () => Promise<void>;
    const tokens: Record<string, string> = {};

    beforeAll(async () => {
      db = new PgliteDatabaseAdapter();
      await db.ready();
      await initializePostgreSqlSchema(db);
      await initializeIntegrationSchema(db);
      await initializePaGovernanceSchema(db);
      await initializeUiPlatformSchema(db);
      const firstInit = await initializeUxTelemetrySchema(db);
      expect(firstInit.applied).toBe(true);
      const secondInit = await initializeUxTelemetrySchema(db);
      expect(secondInit.applied).toBe(false);

      const pwHash = await hashPassword("UxTelemetryPass!2026");
      await db.query(
        "INSERT INTO organizations (tenant_id, name, status) VALUES ($1::uuid, 'Tel Alpha', 'active'), ($2::uuid, 'Tel Beta', 'active')",
        [TENANT_A, TENANT_B],
      );
      await db.query(
        "INSERT INTO workspaces (tenant_id, workspace_id, name) VALUES ($1::uuid, $2::uuid, 'Alpha WS'), ($3::uuid, $4::uuid, 'Beta WS')",
        [TENANT_A, WS_A, TENANT_B, WS_B],
      );
      await db.query(
        `INSERT INTO users (user_id, email, password_hash, token_version, status) VALUES
         ($1::uuid, 'owner@telalpha.test', $4, 1, 'active'),
         ($2::uuid, 'editor@telalpha.test', $4, 1, 'active'),
         ($3::uuid, 'owner@telbeta.test', $4, 1, 'active')`,
        [USER_A_OWNER, USER_A_EDITOR, USER_B_OWNER, pwHash],
      );
      await db.query(
        `INSERT INTO memberships (tenant_id, workspace_id, user_id, role, status, content_access) VALUES
         ($1::uuid, $2::uuid, $3::uuid, 'owner', 'active', true),
         ($1::uuid, $2::uuid, $4::uuid, 'editor', 'active', true),
         ($5::uuid, $6::uuid, $7::uuid, 'owner', 'active', true)`,
        [TENANT_A, WS_A, USER_A_OWNER, USER_A_EDITOR, TENANT_B, WS_B, USER_B_OWNER],
      );

      for (const [key, email, tenantId, workspaceId] of [
        ["ownerA", "owner@telalpha.test", TENANT_A, WS_A],
        ["editorA", "editor@telalpha.test", TENANT_A, WS_A],
        ["ownerB", "owner@telbeta.test", TENANT_B, WS_B],
      ] as const) {
        const auth = await authenticateUserWithPassword({
          db,
          email,
          password: "UxTelemetryPass!2026",
          tenantId,
          workspaceId,
        });
        tokens[key] = auth.token;
      }

      const pgRepo = new PostgreSqlDocumentRepository(db);
      const gateway = new PgDocumentGateway(pgRepo);
      const jwtMiddleware = createJwtAuthMiddleware(db, ["http://127.0.0.1"]);

      const srv = await startRouteServer((app) => {
        app.use("/api", jwtMiddleware as unknown as express.RequestHandler);
        registerUxTelemetryRoutes(app, {
          gateway,
          db,
          uiPlatformStore: new UiPlatformRepository(db),
          getActor: (req: Request): ActorContext => {
            const authReq = req as AuthenticatedRequest;
            if (!authReq.actor) {
              throw new AuthenticationError(401, "MISSING_TOKEN", "Authentication required.");
            }
            return authReq.actor;
          },
        });
      });
      baseUrl = srv.baseUrl;
      stopServer = srv.stop;
    });

    afterAll(async () => {
      await stopServer();
      await db.close();
    });

    it("preserves exact 24 FORCE RLS tables and revokes direct table privileges on ux_telemetry_events", async () => {
      const readiness = await verifyDatabaseRlsReadiness(db);
      const paReadiness = await verifyPaRlsReadiness(db);
      expect(readiness.ready).toBe(true);
      expect(paReadiness.paForceRlsEnabled).toBe(true);

      const forceRlsRes = await db.query<{ relname: string }>(
        `SELECT c.relname
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relrowsecurity = true
           AND c.relforcerowsecurity = true
         ORDER BY c.relname`,
      );
      expect(forceRlsRes.rows).toHaveLength(24);

      const privRes = await db.query<{ has_priv: boolean }>(
        `SELECT has_table_privilege('app_runtime', 'public.ux_telemetry_events', 'SELECT,INSERT,UPDATE,DELETE') AS has_priv`,
      );
      expect(privRes.rows[0]?.has_priv).toBe(false);

      await expect(
        withTenantTransaction(db, TENANT_A, async (tx) => {
          await tx.query("SELECT * FROM ux_telemetry_events");
        }),
      ).rejects.toThrow(/permission denied/i);

      await expect(
        withTenantTransaction(
          db,
          TENANT_A,
          async (tx) => {
            await tx.query(
              "SELECT * FROM ux_telemetry_query_events($1::uuid, $2::uuid, NULL, NULL, NULL, NULL, NULL, NULL, 10, 0)",
              [TENANT_B, WS_A],
            );
          },
          WS_A,
        ),
      ).rejects.toThrow(/TENANT_CONTEXT_MISMATCH/i);

      // Repository direct check works via SECURITY DEFINER RPCs
      const repo = new UxTelemetryRepository(db);
      expect(
        await repo.queryEvents({ tenantId: TENANT_A, workspaceId: WS_A, limit: 10 }),
      ).toEqual([]);
    });

    it("persists JWT telemetry via RPCs, isolates tenants, deletes user rows, and audits retention purge", async () => {
      const unauth = await fetch(`${baseUrl}/api/v1/telemetry/insights`);
      expect(unauth.status).toBe(401);

      const ownerHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokens.ownerA}`,
      };
      const editorHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokens.editorA}`,
      };
      const betaHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokens.ownerB}`,
      };

      const oldIso = new Date(Date.now() - 100 * 86_400_000).toISOString();
      const nowIso = new Date(Date.now() - 10_000).toISOString();

      const ingestRes = await fetch(`${baseUrl}/api/v1/telemetry/events`, {
        method: "POST",
        headers: editorHeaders,
        body: JSON.stringify({
          events: [
            {
              sessionId: "ses_pg_1",
              eventType: "friction_signal",
              studioId: "spreadsheets",
              featureArea: "spreadsheet_studio",
              action: "dead_click",
              targetId: "formula-fx-chip",
              outcome: "friction",
              occurredAt: nowIso,
            },
            {
              sessionId: "ses_pg_old",
              eventType: "feature_use",
              studioId: "spreadsheets",
              featureArea: "spreadsheet_studio",
              action: "old_import",
              occurredAt: oldIso,
            },
          ],
        }),
      });
      expect(ingestRes.status).toBe(202);

      const insightsRes = await fetch(`${baseUrl}/api/v1/telemetry/insights?windowDays=30`, {
        headers: ownerHeaders,
      });
      expect(insightsRes.status).toBe(200);
      const report = (await insightsRes.json()) as UxTelemetryInsightsReport;
      expect(report.summary.totalEvents).toBe(1);
      expect(report.frictionHotspots[0]?.targetId).toBe("formula-fx-chip");

      // Cross-tenant Beta sees 0 Alpha rows
      const betaRes = await fetch(`${baseUrl}/api/v1/telemetry/insights?windowDays=30`, {
        headers: betaHeaders,
      });
      const betaReport = (await betaRes.json()) as UxTelemetryInsightsReport;
      expect(betaReport.summary.totalEvents).toBe(0);

      // Retention purge removes the 100-day-old event and records audit_logs
      const purgeRes = await fetch(`${baseUrl}/api/v1/telemetry/retention?olderThanDays=90`, {
        method: "DELETE",
        headers: ownerHeaders,
      });
      expect(purgeRes.status).toBe(200);
      expect(await purgeRes.json()).toMatchObject({ ok: true, deletedCount: 1 });

      const auditCheck = await db.query<{ action: string }>(
        "SELECT action FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'ux_telemetry.retention_purge'",
        [TENANT_A],
      );
      expect(auditCheck.rows).toHaveLength(1);

      // Editor deletes their remaining telemetry event
      const delMineRes = await fetch(`${baseUrl}/api/v1/telemetry/my-data`, {
        method: "DELETE",
        headers: editorHeaders,
      });
      expect(delMineRes.status).toBe(200);
      expect(await delMineRes.json()).toEqual({ ok: true, deletedCount: 1 });
    });
  });
});
