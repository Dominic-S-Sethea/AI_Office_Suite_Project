import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ActorContext, StudioDocument } from "@ai-office-suite/shared-contracts";
import { InMemoryAuditStore } from "@ai-office-suite/audit";
import { isWorkspaceRole } from "@ai-office-suite/authorization";
import {
  initializePaGovernanceSchema,
  initializePostgreSqlSchema,
  PgliteDatabaseAdapter,
  PlatformGovernanceService,
  PostgreSqlDocumentRepository,
} from "@ai-office-suite/database";
import { hashPassword } from "@ai-office-suite/identity";
import { InMemoryStorageAdapter } from "@ai-office-suite/storage";
import { DocumentService } from "@ai-office-suite/documents-module";
import { AiDocumentExecutor } from "@ai-office-suite/ai-module";
import { LocalDocumentGateway, PgDocumentGateway } from "../apps/api/src/documentGateway.ts";
import {
  createLocalGovernanceStore,
  registerGovernanceRoutes,
} from "../apps/api/src/routes/governanceRoutes.ts";
import {
  createAnalyticsIntegrationStore,
  registerAnalyticsAndIntegrationRoutes,
} from "../apps/api/src/routes/analyticsAndIntegrationRoutes.ts";

function headerActor(req: express.Request): ActorContext {
  const roleHeader = String(req.header("x-workspace-role") ?? "editor").toLowerCase();
  const role = isWorkspaceRole(roleHeader) ? roleHeader : "editor";
  return {
    tenantId: String(req.header("x-tenant-id") ?? "tenant_a"),
    workspaceId: String(req.header("x-workspace-id") ?? "ws_a"),
    userId: String(req.header("x-user-id") ?? "user_a"),
    role,
  };
}

function actorHeaders(actor: ActorContext): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "x-tenant-id": actor.tenantId,
    "x-workspace-id": actor.workspaceId,
    "x-user-id": actor.userId,
    "x-workspace-role": actor.role,
  };
}

async function startServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  return { server, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const WS_A = "aaaa1111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const WS_B = "bbbb2222-2222-4222-8222-222222222222";

const OWNER_A: ActorContext = {
  tenantId: TENANT_A,
  workspaceId: WS_A,
  userId: "00000001-0000-4000-8000-000000000001",
  role: "owner",
};
const ADMIN_A: ActorContext = {
  tenantId: TENANT_A,
  workspaceId: WS_A,
  userId: "00000001-0000-4000-8000-000000000002",
  role: "administrator",
};
const EDITOR_A: ActorContext = {
  tenantId: TENANT_A,
  workspaceId: WS_A,
  userId: "00000001-0000-4000-8000-000000000003",
  role: "editor",
};
const VIEWER_A: ActorContext = {
  tenantId: TENANT_A,
  workspaceId: WS_A,
  userId: "00000001-0000-4000-8000-000000000004",
  role: "viewer",
};
const OWNER_B: ActorContext = {
  tenantId: TENANT_B,
  workspaceId: WS_B,
  userId: "00000002-0000-4000-8000-000000000001",
  role: "owner",
};

describe("M3 & M4 — Governance Console, FIN-POL-V1 Analytics Certification & Governed Metric Links", () => {
  describe("Provisional-Local Gateway Mode (M3 + M4)", () => {
    let server: Server;
    let baseUrl: string;
    let audit: InMemoryAuditStore;
    let gateway: LocalDocumentGateway;
    const localGovStore = createLocalGovernanceStore();
    const analyticsStore = createAnalyticsIntegrationStore();

    beforeAll(async () => {
      const storage = new InMemoryStorageAdapter();
      audit = new InMemoryAuditStore();
      const docs = new DocumentService(storage, audit);
      const ai = new AiDocumentExecutor(docs, audit);
      gateway = new LocalDocumentGateway(docs, ai, audit, { storage });

      localGovStore.recordUsage({
        tenantId: TENANT_A,
        workspaceId: WS_A,
        actorId: OWNER_A.userId,
        source: "typed_ai",
        dimension: "ai_tokens",
        units: 2_500,
        estimatedCostMicroUsd: 15_000,
        providerId: "mock-deterministic",
        modelId: "mock-v1",
        correlationId: "corr_seed_a",
        isMock: true,
      });

      const app = express();
      app.use(express.json());
      registerGovernanceRoutes(app, {
        gateway,
        getActor: headerActor,
        authMode: "provisional-local",
        localStore: localGovStore,
      });
      registerAnalyticsAndIntegrationRoutes(app, {
        gateway,
        getActor: headerActor,
        store: analyticsStore,
      });

      const started = await startServer(app);
      server = started.server;
      baseUrl = started.baseUrl;
    });

    afterAll(async () => {
      await closeServer(server);
    });

    it("M3: enforces owner/admin RBAC, handles invite lifecycle without leaking tokens/hashes, reports usage, exports tenant backup, and enforces cross-tenant isolation", async () => {
      // 1. Editor & viewer blocked with 403 across all admin governance endpoints
      for (const deniedActor of [EDITOR_A, VIEWER_A]) {
        const ovRes = await fetch(`${baseUrl}/api/admin/overview`, { headers: actorHeaders(deniedActor) });
        expect(ovRes.status).toBe(403);

        const invRes = await fetch(`${baseUrl}/api/admin/invitations`, {
          method: "POST",
          headers: actorHeaders(deniedActor),
          body: JSON.stringify({ email: "blocked@tenanta.kh", role: "viewer" }),
        });
        expect(invRes.status).toBe(403);

        const revRes = await fetch(`${baseUrl}/api/admin/invitations/fake-id/revoke`, {
          method: "POST",
          headers: actorHeaders(deniedActor),
        });
        expect(revRes.status).toBe(403);

        const usageRes = await fetch(`${baseUrl}/api/admin/usage`, { headers: actorHeaders(deniedActor) });
        expect(usageRes.status).toBe(403);

        const bkpRes = await fetch(`${baseUrl}/api/admin/backup/export`, {
          method: "POST",
          headers: actorHeaders(deniedActor),
        });
        expect(bkpRes.status).toBe(403);
      }

      // 2. Owner and administrator allowed on overview
      const ownerOvRes = await fetch(`${baseUrl}/api/admin/overview`, { headers: actorHeaders(OWNER_A) });
      expect(ownerOvRes.status).toBe(200);
      expect(ownerOvRes.headers.get("cache-control")).toContain("no-store");
      const adminOvRes = await fetch(`${baseUrl}/api/admin/overview`, { headers: actorHeaders(ADMIN_A) });
      expect(adminOvRes.status).toBe(200);

      // 3. Create invitation returns plaintext inviteToken ONCE; never leaked in overview or audit logs
      const createInvRes = await fetch(`${baseUrl}/api/admin/invitations`, {
        method: "POST",
        headers: actorHeaders(ADMIN_A),
        body: JSON.stringify({ email: "cfo.delegate@tenanta.kh", role: "editor", expiresInSeconds: 3600 }),
      });
      expect(createInvRes.status).toBe(201);
      expect(createInvRes.headers.get("cache-control")).toContain("no-store");
      const createInvBody = (await createInvRes.json()) as {
        invitation: { invitationId: string; status: string; email: string; tokenRedacted: boolean; tokenSha256?: string };
        inviteToken: string;
      };
      expect(createInvBody.inviteToken.startsWith("inv_")).toBe(true);
      expect(createInvBody.invitation.status).toBe("pending");
      expect(createInvBody.invitation.email).toBe("cfo.delegate@tenanta.kh");
      expect(createInvBody.invitation.tokenRedacted).toBe(true);
      expect(createInvBody.invitation.tokenSha256).toBeUndefined();

      // Administrator cannot invite owner (role hierarchy)
      const escRes = await fetch(`${baseUrl}/api/admin/invitations`, {
        method: "POST",
        headers: actorHeaders(ADMIN_A),
        body: JSON.stringify({ email: "escalate@tenanta.kh", role: "owner" }),
      });
      expect(escRes.status).toBe(403);

      // Overview lists pending invite WITHOUT raw token or SHA-256 hash
      const ovAfterInvRes = await fetch(`${baseUrl}/api/admin/overview`, { headers: actorHeaders(OWNER_A) });
      expect(ovAfterInvRes.status).toBe(200);
      const ovAfterInvText = await ovAfterInvRes.text();
      expect(ovAfterInvText).not.toContain(createInvBody.inviteToken);
      const ovAfterInv = JSON.parse(ovAfterInvText) as {
        invitations: { pending: Array<{ invitationId: string; tokenSha256?: string }>; revoked: unknown[] };
        subscription: { planId: string };
        quotas: Array<{ dimension: string; used: number }>;
      };
      expect(ovAfterInv.invitations.pending).toHaveLength(1);
      expect(ovAfterInv.invitations.pending[0]?.invitationId).toBe(createInvBody.invitation.invitationId);
      expect(ovAfterInv.invitations.pending[0]?.tokenSha256).toBeUndefined();
      expect(ovAfterInv.quotas.find((q) => q.dimension === "ai_tokens")?.used).toBe(2_500);

      // Audit log never contains raw invite token
      const auditEvents = audit.listAll(TENANT_A, WS_A);
      expect(JSON.stringify(auditEvents)).not.toContain(createInvBody.inviteToken);
      expect(auditEvents.some((e) => e.action === "invitation.created")).toBe(true);

      // 4. Cross-tenant overview & revoke isolation
      const tenantBOvRes = await fetch(`${baseUrl}/api/admin/overview`, { headers: actorHeaders(OWNER_B) });
      expect(tenantBOvRes.status).toBe(200);
      const tenantBOv = (await tenantBOvRes.json()) as {
        invitations: { all: unknown[] };
      };
      expect(tenantBOv.invitations.all).toHaveLength(0);

      const crossTenantQueryRes = await fetch(`${baseUrl}/api/admin/overview?tenantId=${TENANT_A}`, {
        headers: actorHeaders(OWNER_B),
      });
      expect(crossTenantQueryRes.status).toBe(403);

      const crossRevokeRes = await fetch(
        `${baseUrl}/api/admin/invitations/${createInvBody.invitation.invitationId}/revoke`,
        {
          method: "POST",
          headers: actorHeaders(OWNER_B),
        },
      );
      expect(crossRevokeRes.status).toBe(403);

      // 5. Revoke pending invitation + audit
      const revokeRes = await fetch(
        `${baseUrl}/api/admin/invitations/${createInvBody.invitation.invitationId}/revoke`,
        {
          method: "POST",
          headers: actorHeaders(OWNER_A),
        },
      );
      expect(revokeRes.status).toBe(200);
      const revokeBody = (await revokeRes.json()) as { revoked: boolean; status: string };
      expect(revokeBody.revoked).toBe(true);
      expect(revokeBody.status).toBe("revoked");

      const ovAfterRevoke = (await (
        await fetch(`${baseUrl}/api/admin/overview`, { headers: actorHeaders(OWNER_A) })
      ).json()) as { invitations: { pending: unknown[]; revoked: Array<{ invitationId: string }> } };
      expect(ovAfterRevoke.invitations.pending).toHaveLength(0);
      expect(ovAfterRevoke.invitations.revoked).toHaveLength(1);

      // 6. Usage ledger endpoint
      const usageRes = await fetch(`${baseUrl}/api/admin/usage`, { headers: actorHeaders(OWNER_A) });
      expect(usageRes.status).toBe(200);
      expect(usageRes.headers.get("cache-control")).toContain("no-store");
      const usageBody = (await usageRes.json()) as {
        total: number;
        entries: Array<{ dimension: string; units: number }>;
      };
      expect(usageBody.total).toBe(1);
      expect(usageBody.entries[0]?.units).toBe(2_500);

      // 7. Backup export sets no-store, scopes to tenant, and redacts raw tokens
      await gateway.createDocument(OWNER_A, { title: "Tenant A Confidential Policy", language: "en" });
      await gateway.createDocument(OWNER_B, { title: "Tenant B Secret Strategy", language: "en" });

      const bkpRes = await fetch(`${baseUrl}/api/admin/backup/export`, {
        method: "POST",
        headers: actorHeaders(OWNER_A),
        body: JSON.stringify({}),
      });
      expect(bkpRes.status).toBe(200);
      expect(bkpRes.headers.get("cache-control")).toContain("no-store");
      const bkpText = await bkpRes.text();
      expect(bkpText).not.toContain(createInvBody.inviteToken);
      expect(bkpText).not.toContain("Tenant B Secret Strategy");
      const bkpBody = JSON.parse(bkpText) as {
        scope: string;
        tenantId: string;
        snapshot: { integritySha256: string; documents: StudioDocument[] };
      };
      expect(bkpBody.scope).toBe("tenant");
      expect(bkpBody.tenantId).toBe(TENANT_A);
      expect(bkpBody.snapshot.integritySha256).toMatch(/^[0-9a-f]{64}$/);
      expect(bkpBody.snapshot.documents.some((d) => d.title === "Tenant A Confidential Policy")).toBe(true);
    });

    it("M4: certifies FIN-POL-V1 exact BigInt metrics, creates auto_sync & pinned_snapshot links, enforces pinned immutability, revision 409, viewer 403, and tenant isolation", async () => {
      // 1. IEEE-754 precision trap: 0.10 + 0.20 = 0.30 exact minorUnits="30"
      const trapRes = await fetch(`${baseUrl}/api/analytics/certify-dataset`, {
        method: "POST",
        headers: actorHeaders(EDITOR_A),
        body: JSON.stringify({
          datasetId: "ds_precision_trap",
          reportingPeriod: "2026-11",
          rows: [
            { rowId: "t1", grossSales: "0.10", returnsDiscounts: "0.00", cogs: "0.00", opex: "0.00" },
            { rowId: "t2", grossSales: "0.20", returnsDiscounts: "0.00", cogs: "0.00", opex: "0.00" },
          ],
        }),
      });
      expect(trapRes.status).toBe(200);
      const trapBody = (await trapRes.json()) as {
        policyId: string;
        approvalStatus: string;
        metrics: Array<{ metricId: string; minorUnits: string; decimalString: string; displayValue: string }>;
      };
      expect(trapBody.policyId).toBe("FIN-POL-V1");
      expect(trapBody.approvalStatus).toBe("certified");
      const trapNetSales = trapBody.metrics.find((m) => m.metricId === "FIN-NET-SALES");
      expect(trapNetSales?.minorUnits).toBe("30");
      expect(trapNetSales?.decimalString).toBe("0.30");
      expect(trapNetSales?.displayValue).toBe("$0.30");

      // Missing required numeric amount blocks certification
      const missingRes = await fetch(`${baseUrl}/api/analytics/certify-dataset`, {
        method: "POST",
        headers: actorHeaders(EDITOR_A),
        body: JSON.stringify({
          datasetId: "ds_invalid_missing",
          rows: [{ rowId: "bad1", grossSales: null, cogs: "10.00" }],
        }),
      });
      expect(missingRes.status).toBe(422);

      // Viewer blocked from certifying dataset
      const viewerCertRes = await fetch(`${baseUrl}/api/analytics/certify-dataset`, {
        method: "POST",
        headers: actorHeaders(VIEWER_A),
        body: JSON.stringify({
          datasetId: "ds_viewer_blocked",
          rows: [{ rowId: "v1", grossSales: "100.00" }],
        }),
      });
      expect(viewerCertRes.status).toBe(403);

      // 2. Certify Management Finance Dataset V1 ($150k net sales, $40k operating profit, 26.67% margin; voided excluded)
      const certV1Res = await fetch(`${baseUrl}/api/analytics/certify-dataset`, {
        method: "POST",
        headers: actorHeaders(EDITOR_A),
        body: JSON.stringify({
          datasetId: "ds_mgmt_fin",
          reportingPeriod: "2026-11",
          rows: [
            {
              rowId: "r1",
              department: "Sales",
              customerId: "C1",
              status: "posted",
              grossSales: "80000.00",
              returnsDiscounts: "0.00",
              cogs: "50000.00",
              opex: "10000.00",
            },
            {
              rowId: "r2",
              department: "Services",
              customerId: "C2",
              status: "posted",
              grossSales: "70000.00",
              returnsDiscounts: "0.00",
              cogs: "40000.00",
              opex: "10000.00",
            },
            {
              rowId: "r_void",
              department: "Sales",
              customerId: "C9",
              status: "voided",
              grossSales: "999999.00",
              returnsDiscounts: "0.00",
              cogs: "0.00",
              opex: "0.00",
            },
          ],
        }),
      });
      expect(certV1Res.status).toBe(200);
      const certV1Body = (await certV1Res.json()) as {
        datasetVersion: number;
        inputRowCount: number;
        excludedRowCount: number;
      };
      expect(certV1Body.datasetVersion).toBe(1);
      expect(certV1Body.inputRowCount).toBe(2);
      expect(certV1Body.excludedRowCount).toBe(1);

      // GET /api/analytics/metrics returns certified metadata
      const getMetricsRes = await fetch(`${baseUrl}/api/analytics/metrics?datasetId=ds_mgmt_fin`, {
        headers: actorHeaders(VIEWER_A),
      });
      expect(getMetricsRes.status).toBe(200);
      const getMetricsBody = (await getMetricsRes.json()) as {
        policyId: string;
        approvalStatus: string;
        metrics: Array<{ metricId: string; displayValue: string; minorUnits: string; policyId: string; approvalStatus: string }>;
      };
      expect(getMetricsBody.policyId).toBe("FIN-POL-V1");
      expect(getMetricsBody.metrics.find((m) => m.metricId === "FIN-NET-SALES")?.displayValue).toBe("$150,000.00");
      expect(getMetricsBody.metrics.find((m) => m.metricId === "FIN-NET-SALES")?.minorUnits).toBe("15000000");
      expect(getMetricsBody.metrics.find((m) => m.metricId === "FIN-OPERATING-PROFIT")?.displayValue).toBe("$40,000.00");
      expect(getMetricsBody.metrics.find((m) => m.metricId === "FIN-OPERATING-MARGIN")?.displayValue).toBe("26.67%");

      // Tenant B sees zero Tenant A metrics
      const tenantBMetricsRes = await fetch(`${baseUrl}/api/analytics/metrics?datasetId=ds_mgmt_fin`, {
        headers: actorHeaders(OWNER_B),
      });
      expect(tenantBMetricsRes.status).toBe(200);
      const tenantBMetricsBody = (await tenantBMetricsRes.json()) as { metrics: unknown[] };
      expect(tenantBMetricsBody.metrics).toHaveLength(0);

      // 3. Create target document with linked_metric_placeholder + text paragraph block
      const targetDoc = await gateway.createDocument(EDITOR_A, {
        title: "Board Monthly Finance Report",
        language: "bilingual",
        blocks: [
          {
            id: "blk_net_sales_kpi",
            type: "linked_metric_placeholder",
            metric: {
              datasetId: "ds_mgmt_fin",
              datasetVersion: "v1",
              metricId: "FIN-NET-SALES",
              metricVersion: "v1",
              reportingPeriod: "2026-11",
              filterContext: {},
              unit: "currency",
              currency: "USD",
              approvalStatus: "certified",
              freshnessTimestamp: new Date().toISOString(),
              mode: "live_draft",
              displayLabel: "Net sales revenue",
              cachedFormattedValue: "$150,000.00",
            },
          },
          {
            id: "blk_op_profit_pinned",
            type: "linked_metric_placeholder",
            metric: {
              datasetId: "ds_mgmt_fin",
              datasetVersion: "v1",
              metricId: "FIN-OPERATING-PROFIT",
              metricVersion: "v1",
              reportingPeriod: "2026-11",
              filterContext: {},
              unit: "currency",
              currency: "USD",
              approvalStatus: "published_snapshot",
              freshnessTimestamp: new Date().toISOString(),
              mode: "published_snapshot",
              displayLabel: "Operating profit",
              cachedFormattedValue: "$40,000.00",
            },
          },
          {
            id: "blk_narrative_text",
            type: "paragraph",
            runs: [{ text: "November Net Sales closed at $150,000.00 across Sales and Services." }],
          },
        ],
      });
      expect(targetDoc.revision).toBe(1);

      // 4. Create auto_sync and pinned_snapshot links (viewer blocked 403)
      const viewerLinkRes = await fetch(`${baseUrl}/api/integration/links`, {
        method: "POST",
        headers: actorHeaders(VIEWER_A),
        body: JSON.stringify({
          mode: "auto_sync",
          datasetId: "ds_mgmt_fin",
          metricId: "FIN-NET-SALES",
          documentId: targetDoc.documentId,
          blockId: "blk_net_sales_kpi",
        }),
      });
      expect(viewerLinkRes.status).toBe(403);

      const autoLinkRes = await fetch(`${baseUrl}/api/integration/links`, {
        method: "POST",
        headers: actorHeaders(EDITOR_A),
        body: JSON.stringify({
          mode: "auto_sync",
          datasetId: "ds_mgmt_fin",
          metricId: "FIN-NET-SALES",
          documentId: targetDoc.documentId,
          blockId: "blk_net_sales_kpi",
        }),
      });
      expect(autoLinkRes.status).toBe(201);
      const autoLinkBody = (await autoLinkRes.json()) as {
        binding: { bindingId: string; mode: string; state: string };
      };
      expect(autoLinkBody.binding.mode).toBe("auto_sync");
      expect(autoLinkBody.binding.state).toBe("current");

      const textLinkRes = await fetch(`${baseUrl}/api/integration/links`, {
        method: "POST",
        headers: actorHeaders(EDITOR_A),
        body: JSON.stringify({
          mode: "auto_sync",
          datasetId: "ds_mgmt_fin",
          metricId: "FIN-NET-SALES",
          documentId: targetDoc.documentId,
          blockId: "blk_narrative_text",
        }),
      });
      expect(textLinkRes.status).toBe(201);

      const pinnedLinkRes = await fetch(`${baseUrl}/api/integration/links`, {
        method: "POST",
        headers: actorHeaders(EDITOR_A),
        body: JSON.stringify({
          mode: "pinned_snapshot",
          datasetId: "ds_mgmt_fin",
          metricId: "FIN-OPERATING-PROFIT",
          documentId: targetDoc.documentId,
          blockId: "blk_op_profit_pinned",
        }),
      });
      expect(pinnedLinkRes.status).toBe(201);
      const pinnedLinkBody = (await pinnedLinkRes.json()) as {
        binding: { bindingId: string; mode: string; pinnedImmutable: boolean; state: string };
      };
      expect(pinnedLinkBody.binding.mode).toBe("pinned_snapshot");
      expect(pinnedLinkBody.binding.pinnedImmutable).toBe(true);
      expect(pinnedLinkBody.binding.state).toBe("pinned");

      // Cross-tenant link creation against Tenant A's document blocked
      const crossLinkRes = await fetch(`${baseUrl}/api/integration/links`, {
        method: "POST",
        headers: actorHeaders(OWNER_B),
        body: JSON.stringify({
          mode: "auto_sync",
          datasetId: "ds_mgmt_fin",
          metricId: "FIN-NET-SALES",
          documentId: targetDoc.documentId,
          blockId: "blk_net_sales_kpi",
        }),
      });
      expect(crossLinkRes.status).toBe(403);

      // 5. Certify V2 dataset (+$10,000 Sales, +$6,000 COGS => Net Sales $160,000.00, Operating Profit $44,000.00)
      const certV2Res = await fetch(`${baseUrl}/api/analytics/certify-dataset`, {
        method: "POST",
        headers: actorHeaders(EDITOR_A),
        body: JSON.stringify({
          datasetId: "ds_mgmt_fin",
          reportingPeriod: "2026-11",
          rows: [
            {
              rowId: "r1",
              department: "Sales",
              customerId: "C1",
              status: "posted",
              grossSales: "90000.00",
              returnsDiscounts: "0.00",
              cogs: "56000.00",
              opex: "10000.00",
            },
            {
              rowId: "r2",
              department: "Services",
              customerId: "C2",
              status: "posted",
              grossSales: "70000.00",
              returnsDiscounts: "0.00",
              cogs: "40000.00",
              opex: "10000.00",
            },
          ],
        }),
      });
      expect(certV2Res.status).toBe(200);
      expect(((await certV2Res.json()) as { datasetVersion: number }).datasetVersion).toBe(2);

      // GET /api/integration/links shows update_available on auto_sync and pinned on pinned_snapshot
      const listLinksRes = await fetch(`${baseUrl}/api/integration/links?documentId=${targetDoc.documentId}`, {
        headers: actorHeaders(VIEWER_A),
      });
      expect(listLinksRes.status).toBe(200);
      const listLinksBody = (await listLinksRes.json()) as {
        links: Array<{ bindingId: string; state: string; updateAvailable: boolean }>;
      };
      expect(listLinksBody.links).toHaveLength(3);
      expect(listLinksBody.links.find((l) => l.bindingId === autoLinkBody.binding.bindingId)?.state).toBe(
        "update_available",
      );
      expect(listLinksBody.links.find((l) => l.bindingId === pinnedLinkBody.binding.bindingId)?.state).toBe("pinned");

      // Tenant B sees 0 links
      const tenantBLinksRes = await fetch(`${baseUrl}/api/integration/links`, { headers: actorHeaders(OWNER_B) });
      expect(((await tenantBLinksRes.json()) as { links: unknown[] }).links).toHaveLength(0);

      // 6. Refresh preview (auto_sync + pinned_snapshot)
      const autoPreviewRes = await fetch(
        `${baseUrl}/api/integration/links/${autoLinkBody.binding.bindingId}/refresh-preview`,
        { method: "POST", headers: actorHeaders(EDITOR_A) },
      );
      expect(autoPreviewRes.status).toBe(200);
      const autoPreview = (await autoPreviewRes.json()) as {
        pinnedImmutable: boolean;
        canAutoApply: boolean;
        hasChanges: boolean;
        before: { displayValue: string };
        after: { displayValue: string };
      };
      expect(autoPreview.pinnedImmutable).toBe(false);
      expect(autoPreview.canAutoApply).toBe(true);
      expect(autoPreview.hasChanges).toBe(true);
      expect(autoPreview.before.displayValue).toBe("$150,000.00");
      expect(autoPreview.after.displayValue).toBe("$160,000.00");

      const pinnedPreviewRes = await fetch(
        `${baseUrl}/api/integration/links/${pinnedLinkBody.binding.bindingId}/refresh-preview`,
        { method: "POST", headers: actorHeaders(EDITOR_A) },
      );
      expect(pinnedPreviewRes.status).toBe(200);
      const pinnedPreview = (await pinnedPreviewRes.json()) as {
        pinnedImmutable: boolean;
        canAutoApply: boolean;
        blockedReason?: string;
        before: { displayValue: string };
        after: { displayValue: string };
      };
      expect(pinnedPreview.pinnedImmutable).toBe(true);
      expect(pinnedPreview.canAutoApply).toBe(false);
      expect(pinnedPreview.blockedReason).toBeTruthy();
      expect(pinnedPreview.before.displayValue).toBe("$40,000.00");
      expect(pinnedPreview.after.displayValue).toBe("$44,000.00");

      // 7. Refresh apply: viewer 403, tenant isolation 403, stale expectedRevision 409, pinned immutability 409
      const viewerApplyRes = await fetch(
        `${baseUrl}/api/integration/links/${autoLinkBody.binding.bindingId}/refresh-apply`,
        {
          method: "POST",
          headers: actorHeaders(VIEWER_A),
          body: JSON.stringify({ expectedRevision: 1 }),
        },
      );
      expect(viewerApplyRes.status).toBe(403);

      const crossApplyRes = await fetch(
        `${baseUrl}/api/integration/links/${autoLinkBody.binding.bindingId}/refresh-apply`,
        {
          method: "POST",
          headers: actorHeaders(OWNER_B),
          body: JSON.stringify({ expectedRevision: 1 }),
        },
      );
      expect(crossApplyRes.status).toBe(403);

      const staleLockRes = await fetch(
        `${baseUrl}/api/integration/links/${autoLinkBody.binding.bindingId}/refresh-apply`,
        {
          method: "POST",
          headers: actorHeaders(EDITOR_A),
          body: JSON.stringify({ expectedRevision: 99 }),
        },
      );
      expect(staleLockRes.status).toBe(409);
      expect(((await staleLockRes.json()) as { code: string }).code).toBe("REVISION_CONFLICT");

      const pinnedBlockedRes = await fetch(
        `${baseUrl}/api/integration/links/${pinnedLinkBody.binding.bindingId}/refresh-apply`,
        {
          method: "POST",
          headers: actorHeaders(EDITOR_A),
          body: JSON.stringify({ expectedRevision: 1 }),
        },
      );
      expect(pinnedBlockedRes.status).toBe(409);
      expect(((await pinnedBlockedRes.json()) as { code: string }).code).toBe("PINNED_SNAPSHOT_IMMUTABLE");

      // 8. Refresh apply succeeds on auto_sync placeholder block -> revision 1 -> 2
      const applyAutoRes = await fetch(
        `${baseUrl}/api/integration/links/${autoLinkBody.binding.bindingId}/refresh-apply`,
        {
          method: "POST",
          headers: actorHeaders(EDITOR_A),
          body: JSON.stringify({ expectedRevision: 1 }),
        },
      );
      expect(applyAutoRes.status).toBe(200);
      const applyAutoBody = (await applyAutoRes.json()) as {
        document: StudioDocument;
        binding: { state: string; sourceDatasetVersion: number };
      };
      expect(applyAutoBody.document.revision).toBe(2);
      expect(applyAutoBody.binding.state).toBe("current");
      expect(applyAutoBody.binding.sourceDatasetVersion).toBe(2);
      const updatedPlaceholder = applyAutoBody.document.blocks.find((b) => b.id === "blk_net_sales_kpi");
      expect(updatedPlaceholder?.type).toBe("linked_metric_placeholder");
      if (updatedPlaceholder?.type === "linked_metric_placeholder") {
        expect(updatedPlaceholder.metric.cachedFormattedValue).toBe("$160,000.00");
        expect(updatedPlaceholder.metric.datasetVersion).toBe("v2");
      }

      // Stale expectedRevision=1 on subsequent refresh-apply now returns 409
      const textLinkBody = (await textLinkRes.json()) as { binding: { bindingId: string } };
      const staleAfterUpdateRes = await fetch(
        `${baseUrl}/api/integration/links/${textLinkBody.binding.bindingId}/refresh-apply`,
        {
          method: "POST",
          headers: actorHeaders(EDITOR_A),
          body: JSON.stringify({ expectedRevision: 1 }),
        },
      );
      expect(staleAfterUpdateRes.status).toBe(409);

      // Unpin + apply on pinned_snapshot with current expectedRevision=2 succeeds -> revision 2 -> 3
      const unpinApplyRes = await fetch(
        `${baseUrl}/api/integration/links/${pinnedLinkBody.binding.bindingId}/refresh-apply`,
        {
          method: "POST",
          headers: actorHeaders(EDITOR_A),
          body: JSON.stringify({ expectedRevision: 2, unpin: true }),
        },
      );
      expect(unpinApplyRes.status).toBe(200);
      const unpinBody = (await unpinApplyRes.json()) as {
        document: StudioDocument;
        binding: { mode: string; pinnedImmutable: boolean };
        applied: { unpinned: boolean; afterValue: string };
      };
      expect(unpinBody.document.revision).toBe(3);
      expect(unpinBody.binding.mode).toBe("auto_sync");
      expect(unpinBody.binding.pinnedImmutable).toBe(false);
      expect(unpinBody.applied.unpinned).toBe(true);
      expect(unpinBody.applied.afterValue).toBe("$44,000.00");

      // Refresh apply on paragraph text block updates embedded formatted value cleanly -> revision 3 -> 4
      const textApplyRes = await fetch(
        `${baseUrl}/api/integration/links/${textLinkBody.binding.bindingId}/refresh-apply`,
        {
          method: "POST",
          headers: actorHeaders(EDITOR_A),
          body: JSON.stringify({ expectedRevision: 3 }),
        },
      );
      expect(textApplyRes.status).toBe(200);
      const textApplyBody = (await textApplyRes.json()) as { document: StudioDocument };
      expect(textApplyBody.document.revision).toBe(4);
      const updatedPara = textApplyBody.document.blocks.find((b) => b.id === "blk_narrative_text");
      expect(updatedPara?.type).toBe("paragraph");
      if (updatedPara?.type === "paragraph") {
        expect(updatedPara.runs.map((r) => r.text).join("")).toBe(
          "November Net Sales closed at $160,000.00 across Sales and Services.",
        );
      }

      // Audit trail recorded refresh block, conflict, and success events
      const docAudits = audit.listForDocument(TENANT_A, WS_A, targetDoc.documentId);
      expect(docAudits.some((e) => e.action === "integration.link_refresh_blocked_pinned")).toBe(true);
      expect(docAudits.some((e) => e.action === "integration.link_refresh_revision_conflict")).toBe(true);
      expect(docAudits.some((e) => e.action === "integration.link_refresh_applied")).toBe(true);
    });
  });

  describe("PostgreSQL / PGlite Governance Mode (jwt-pg)", () => {
    let db: PgliteDatabaseAdapter;
    let govService: PlatformGovernanceService;
    let server: Server;
    let baseUrl: string;

    beforeAll(async () => {
      db = new PgliteDatabaseAdapter();
      await db.ready();
      await initializePostgreSqlSchema(db);
      await initializePaGovernanceSchema(db);
      govService = new PlatformGovernanceService(db, { billingWebhookSecret: "m3-pg-test-webhook-secret-32chars" });
      await govService.seedDefaultPlans();

      const pwHash = await hashPassword("PgGovTestPass!2026");
      await govService.createOrganization({ tenantId: TENANT_A, name: "Tenant A PG Corp" });
      await govService.createOrganization({ tenantId: TENANT_B, name: "Tenant B PG Corp" });
      await govService.createWorkspace({ tenantId: TENANT_A, workspaceId: WS_A, name: "HQ A" });
      await govService.createWorkspace({ tenantId: TENANT_B, workspaceId: WS_B, name: "HQ B" });

      for (const actor of [OWNER_A, ADMIN_A, EDITOR_A, VIEWER_A, OWNER_B]) {
        await db.query(
          `INSERT INTO users (user_id, email, password_hash, token_version, status)
           VALUES ($1::uuid, $2, $3, 1, 'active')
           ON CONFLICT (user_id) DO NOTHING`,
          [actor.userId, `${actor.userId}@example.kh`, pwHash],
        );
      }

      await govService.upsertMembership({ tenantId: TENANT_A, workspaceId: WS_A, userId: OWNER_A.userId, role: "owner" });
      await govService.upsertMembership({ tenantId: TENANT_A, workspaceId: WS_A, userId: ADMIN_A.userId, role: "administrator" });
      await govService.upsertMembership({ tenantId: TENANT_A, workspaceId: WS_A, userId: EDITOR_A.userId, role: "editor" });
      await govService.upsertMembership({ tenantId: TENANT_A, workspaceId: WS_A, userId: VIEWER_A.userId, role: "viewer" });
      await govService.upsertMembership({ tenantId: TENANT_B, workspaceId: WS_B, userId: OWNER_B.userId, role: "owner" });

      await govService.assignTenantSubscription({
        tenantId: TENANT_A,
        planId: "sme_standard",
        planVersion: 1,
      });
      const resv = await govService.reserveQuota({
        tenantId: TENANT_A,
        workspaceId: WS_A,
        actorId: OWNER_A.userId,
        dimension: "ai_tokens",
        requestedUnits: 1_000,
        idempotencyKey: "m3_pg_usage_seed",
        correlationId: "corr_m3_pg",
      });
      await govService.settleQuota({
        tenantId: TENANT_A,
        reservationId: resv.reservationId,
        actualUnits: 850,
        estimatedCostMicroUsd: 4_250,
        source: "typed_ai",
        providerId: "mock-deterministic",
        modelId: "mock-v1",
      });

      const pgGateway = new PgDocumentGateway(new PostgreSqlDocumentRepository(db));
      const app = express();
      app.use(express.json());
      registerGovernanceRoutes(app, {
        gateway: pgGateway,
        getActor: headerActor,
        db,
        authMode: "jwt-pg",
        governanceService: govService,
      });

      const started = await startServer(app);
      server = started.server;
      baseUrl = started.baseUrl;
    });

    afterAll(async () => {
      if (server) await closeServer(server);
      if (db) await db.close();
    });

    it("M3 (jwt-pg): executes invitation create/overview/revoke, usage ledger, and tenant-scoped logical backup export without leaking secrets", async () => {
      const invRes = await fetch(`${baseUrl}/api/admin/invitations`, {
        method: "POST",
        headers: actorHeaders(OWNER_A),
        body: JSON.stringify({ email: "pg.invitee@tenanta.kh", role: "editor" }),
      });
      expect(invRes.status).toBe(201);
      const invBody = (await invRes.json()) as {
        invitation: { invitationId: string; status: string };
        inviteToken: string;
      };
      expect(invBody.inviteToken.startsWith("inv_")).toBe(true);

      const ovRes = await fetch(`${baseUrl}/api/admin/overview`, { headers: actorHeaders(ADMIN_A) });
      expect(ovRes.status).toBe(200);
      const ovText = await ovRes.text();
      expect(ovText).not.toContain(invBody.inviteToken);
      const ov = JSON.parse(ovText) as {
        authMode: string;
        subscription: { planId: string };
        invitations: { pending: Array<{ invitationId: string; tokenSha256?: string }> };
      };
      expect(ov.authMode).toBe("jwt-pg");
      expect(ov.subscription.planId).toBe("sme_standard");
      expect(ov.invitations.pending).toHaveLength(1);
      expect(ov.invitations.pending[0]?.tokenSha256).toBeUndefined();

      const revRes = await fetch(`${baseUrl}/api/admin/invitations/${invBody.invitation.invitationId}/revoke`, {
        method: "POST",
        headers: actorHeaders(OWNER_A),
      });
      expect(revRes.status).toBe(200);

      const usageRes = await fetch(`${baseUrl}/api/admin/usage`, { headers: actorHeaders(OWNER_A) });
      expect(usageRes.status).toBe(200);
      const usageBody = (await usageRes.json()) as {
        authMode: string;
        total: number;
        entries: Array<{ dimension: string; units: number }>;
      };
      expect(usageBody.authMode).toBe("jwt-pg");
      expect(usageBody.total).toBe(1);
      expect(usageBody.entries[0]?.units).toBe(850);

      const bkpRes = await fetch(`${baseUrl}/api/admin/backup/export`, {
        method: "POST",
        headers: actorHeaders(OWNER_A),
        body: JSON.stringify({}),
      });
      expect(bkpRes.status).toBe(200);
      expect(bkpRes.headers.get("cache-control")).toContain("no-store");
      const bkpText = await bkpRes.text();
      expect(bkpText).not.toContain(invBody.inviteToken);
      expect(bkpText).not.toContain("Tenant B PG Corp");
      const bkp = JSON.parse(bkpText) as {
        mode: string;
        snapshot: {
          organizations: Array<{ tenant_id: string }>;
          users: Array<{ password_hash: string }>;
        };
      };
      expect(bkp.mode).toBe("jwt-pg");
      expect(bkp.snapshot.organizations).toHaveLength(1);
      expect(bkp.snapshot.organizations[0]?.tenant_id).toBe(TENANT_A);
      expect(bkp.snapshot.users.every((u) => u.password_hash === "[REDACTED]")).toBe(true);
    });
  });
});
