import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import type {
  ActorContext,
  InvitationRecord,
  InvitationStatus,
  ModelRoutingPolicy,
  OrganizationRecord,
  PlanEntitlements,
  QuotaDimension,
  TenantSubscription,
  UsageLedgerEntry,
  VoicePolicyConfig,
  WorkspaceRole,
} from "@ai-office-suite/shared-contracts";
import { redactAuditValue } from "@ai-office-suite/audit";
import {
  AuthorizationError,
  assertCanManageTargetRole,
  assertPolicyAllowed,
} from "@ai-office-suite/authorization";
import {
  DatabaseConflictError,
  DEFAULT_PLAN_VERSIONS,
  exportTenantLogicalBackupSnapshot,
  GovernanceError,
  PlatformGovernanceService,
  sha256Hex,
  withTenantTransaction,
  type PgDatabaseAdapter,
} from "@ai-office-suite/database";
import { AuthenticationError } from "@ai-office-suite/identity";
import { DocumentEngineError } from "@ai-office-suite/document-engine";
import type { DocumentGateway } from "../documentGateway.ts";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID_PARAM = /^[^\s/\\]{1,160}$/;

const WORKSPACE_ROLES: readonly [WorkspaceRole, ...WorkspaceRole[]] = [
  "owner",
  "administrator",
  "workspace_manager",
  "billing_admin",
  "auditor",
  "editor",
  "reviewer",
  "viewer",
];

const createInvitationBodySchema = z
  .object({
    email: z.string().trim().email().max(255),
    role: z.enum(WORKSPACE_ROLES).optional(),
    invitedRole: z.enum(WORKSPACE_ROLES).optional(),
    expiresInSeconds: z.number().int().min(1).max(2_592_000).optional(),
    workspaceId: z.string().trim().min(1).max(160).optional(),
    tenantId: z.string().trim().min(1).max(160).optional(),
  })
  .refine((data) => Boolean(data.role ?? data.invitedRole), {
    message: "Invitation 'role' is required.",
    path: ["role"],
  });

const usageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
  tenantId: z.string().trim().min(1).max(160).optional(),
});

const overviewQuerySchema = z.object({
  tenantId: z.string().trim().min(1).max(160).optional(),
});

const backupExportBodySchema = z
  .object({
    tenantId: z.string().trim().min(1).max(160).optional(),
  })
  .optional();

export interface PublicInvitationSummary {
  invitationId: string;
  tenantId: string;
  workspaceId: string;
  email: string;
  invitedRole: WorkspaceRole;
  invitedBy: string;
  status: InvitationStatus;
  expiresAt: string;
  createdAt: string;
  consumedAt?: string;
  revokedAt?: string;
  tokenRedacted: true;
}

export interface QuotaDimensionSummary {
  dimension: QuotaDimension;
  limit: number;
  used: number;
  remaining: number;
  unit: string;
}

export interface GovernanceOverviewResponse {
  authMode: "jwt-pg" | "provisional-local";
  tenantId: string;
  workspaceId: string;
  organization: OrganizationRecord;
  subscription: TenantSubscription;
  quotas: QuotaDimensionSummary[];
  activePolicies: {
    aiPolicy: ModelRoutingPolicy | null;
    voicePolicy: VoicePolicyConfig | null;
  };
  invitations: {
    pending: PublicInvitationSummary[];
    revoked: PublicInvitationSummary[];
    all: PublicInvitationSummary[];
  };
  recentInvoicesAndUsage: {
    periodKey: string;
    totalEstimatedCostMicroUsd: number;
    totalEstimatedCostUsd: string;
    entryCount: number;
    recentEntries: UsageLedgerEntry[];
    invoices: Array<{
      invoiceId: string;
      periodKey: string;
      planId: string;
      status: "paid" | "open" | "draft" | "past_due";
      amountUsd: string;
      isMock: true;
      issuedAt: string;
    }>;
  };
}

interface TenantLocalGovernanceState {
  organization: OrganizationRecord;
  subscription: TenantSubscription;
  aiPolicy: ModelRoutingPolicy;
  voicePolicy: VoicePolicyConfig;
  invitations: Map<string, InvitationRecord>;
  usageLedger: UsageLedgerEntry[];
  usageByDimension: Record<QuotaDimension, number>;
}

export interface LocalGovernanceStore {
  getOverview(actor: ActorContext): GovernanceOverviewResponse;
  createInvitation(params: {
    actor: ActorContext;
    email: string;
    invitedRole: WorkspaceRole;
    workspaceId: string;
    expiresInSeconds?: number;
  }): { invitation: InvitationRecord; rawToken: string };
  revokeInvitation(params: { actor: ActorContext; invitationId: string; workspaceId: string }): InvitationRecord;
  listUsageLedger(
    tenantId: string,
    options?: { limit?: number; offset?: number },
  ): { entries: UsageLedgerEntry[]; total: number; usageByDimension: Record<QuotaDimension, number> };
  recordUsage(entry: Omit<UsageLedgerEntry, "ledgerId" | "createdAt">): UsageLedgerEntry;
  getSnapshotState(tenantId: string): {
    organization: OrganizationRecord;
    subscription: TenantSubscription;
    aiPolicy: ModelRoutingPolicy;
    voicePolicy: VoicePolicyConfig;
    invitations: PublicInvitationSummary[];
    usageLedger: UsageLedgerEntry[];
  };
}

function setNoStoreHeaders(res: Response): void {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
}

function sendKnownGovernanceError(err: unknown, res: Response, next: NextFunction): void {
  if (
    err instanceof AuthenticationError ||
    err instanceof AuthorizationError ||
    err instanceof DatabaseConflictError ||
    err instanceof GovernanceError ||
    err instanceof DocumentEngineError
  ) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  next(err);
}

function assertOwnerOrAdmin(actor: ActorContext): void {
  if (!actor || !actor.tenantId || !actor.userId) {
    throw new AuthenticationError(401, "MISSING_ACTOR", "Authentication required.");
  }
  if (actor.role !== "owner" && actor.role !== "administrator") {
    throw new AuthorizationError(
      403,
      "FORBIDDEN_ROLE",
      `Role '${actor.role}' is not authorized for governance console endpoints (owner or administrator required).`,
    );
  }
}

function assertSameTenant(actor: ActorContext, requestedTenantId?: string): void {
  if (requestedTenantId && requestedTenantId !== actor.tenantId) {
    throw new AuthorizationError(403, "TENANT_ISOLATION_DENIED", "Cross-tenant governance access is denied.");
  }
}

function assertSameWorkspace(actor: ActorContext, requestedWorkspaceId?: string): void {
  if (requestedWorkspaceId && requestedWorkspaceId !== actor.workspaceId) {
    throw new AuthorizationError(403, "WORKSPACE_ISOLATION_DENIED", "Cross-workspace governance access is denied.");
  }
}

function sanitizeInvitationSummary(inv: Omit<InvitationRecord, "tokenSha256">): PublicInvitationSummary {
  return {
    invitationId: inv.invitationId,
    tenantId: inv.tenantId,
    workspaceId: inv.workspaceId,
    email: inv.email,
    invitedRole: inv.invitedRole,
    invitedBy: inv.invitedBy,
    status: inv.status,
    expiresAt: inv.expiresAt,
    createdAt: inv.createdAt,
    ...(inv.consumedAt ? { consumedAt: inv.consumedAt } : {}),
    ...(inv.revokedAt ? { revokedAt: inv.revokedAt } : {}),
    tokenRedacted: true,
  };
}

function formatMicroUsdToUsd(microUsd: number): string {
  const safe = Number.isFinite(microUsd) ? Math.max(0, Math.round(microUsd)) : 0;
  const cents = Math.round(safe / 10_000);
  const dollars = Math.floor(cents / 100);
  const remCents = cents % 100;
  return `$${dollars}.${String(remCents).padStart(2, "0")}`;
}

function buildQuotaSummaries(
  entitlements: PlanEntitlements,
  usedByDim: Partial<Record<QuotaDimension, number>>,
): QuotaDimensionSummary[] {
  const specs: Array<{ dimension: QuotaDimension; limit: number; unit: string }> = [
    { dimension: "seats", limit: entitlements.maxSeats, unit: "seats" },
    { dimension: "ai_tokens", limit: entitlements.monthlyAiTokens, unit: "tokens" },
    { dimension: "ai_requests", limit: entitlements.monthlyAiRequests, unit: "requests" },
    { dimension: "voice_seconds", limit: entitlements.monthlyVoiceSeconds, unit: "seconds" },
    { dimension: "storage_bytes", limit: entitlements.storageQuotaBytes, unit: "bytes" },
    { dimension: "concurrent_jobs", limit: entitlements.maxConcurrentJobs, unit: "jobs" },
  ];
  return specs.map((spec) => {
    const used = Math.max(0, Number(usedByDim[spec.dimension] ?? 0));
    return {
      dimension: spec.dimension,
      limit: spec.limit,
      used,
      remaining: Math.max(0, spec.limit - used),
      unit: spec.unit,
    };
  });
}

function buildDefaultPlanSubscription(tenantId: string): TenantSubscription {
  const plan = DEFAULT_PLAN_VERSIONS[1] ?? DEFAULT_PLAN_VERSIONS[0]!;
  return {
    tenantId,
    planId: plan.planId,
    planVersion: plan.version,
    status: "active",
    seatLimit: plan.entitlements.maxSeats,
    entitlements: structuredClone(plan.entitlements),
    policyVersion: 1,
    updatedAt: new Date().toISOString(),
  };
}

function buildDefaultAiPolicy(tenantId: string): ModelRoutingPolicy {
  return {
    tenantId,
    policyVersion: 1,
    rules: [
      {
        classification: "internal",
        allowedProviders: ["mock-deterministic", "local-sandbox", "google-gemini"],
        preferredOrder: ["mock-deterministic", "gemini-2.5-flash"],
        requireZeroDataRetention: true,
        allowedResidencies: ["local", "ap-southeast"],
        allowExternalProvider: false,
      },
      {
        classification: "restricted",
        allowedProviders: ["mock-deterministic", "local-sandbox"],
        preferredOrder: ["mock-deterministic"],
        requireZeroDataRetention: true,
        allowedResidencies: ["local"],
        allowExternalProvider: false,
      },
    ],
    updatedAt: new Date().toISOString(),
  };
}

function buildDefaultVoicePolicy(tenantId: string): VoicePolicyConfig {
  return {
    tenantId,
    policyVersion: 1,
    allowedLanguages: ["en-US", "km-KH"],
    allowedProviders: ["mock", "faster-whisper"],
    audioRetentionMode: "ephemeral_zero_retention",
    maxClipDurationSeconds: 120,
    minAutoConfirmConfidence: 0.85,
    requireReviewForFinancialCommands: true,
    updatedAt: new Date().toISOString(),
  };
}

function buildMockInvoices(subscription: TenantSubscription, totalMicroUsd: number, periodKey: string) {
  const baseCents = subscription.planId === "sme_pro" ? 9900 : subscription.planId === "sme_standard" ? 4900 : 0;
  const overageCents = Math.round(Math.max(0, totalMicroUsd) / 10_000);
  const totalCents = baseCents + overageCents;
  const dollars = Math.floor(totalCents / 100);
  const cents = totalCents % 100;
  return [
    {
      invoiceId: `inv_mock_${subscription.tenantId.slice(0, 8)}_${periodKey}`,
      periodKey,
      planId: subscription.planId,
      status: (subscription.status === "past_due" ? "past_due" : "paid") as "paid" | "past_due",
      amountUsd: `$${dollars}.${String(cents).padStart(2, "0")}`,
      isMock: true as const,
      issuedAt: `${periodKey}-01T00:00:00.000Z`,
    },
  ];
}

function toIsoString(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

/**
 * Creates a tenant-scoped in-memory governance store for `provisional-local` mode.
 */
export function createLocalGovernanceStore(): LocalGovernanceStore {
  const tenants = new Map<string, TenantLocalGovernanceState>();

  const ensureTenant = (tenantId: string): TenantLocalGovernanceState => {
    let state = tenants.get(tenantId);
    if (!state) {
      const now = new Date().toISOString();
      state = {
        organization: {
          tenantId,
          name: `Workspace Organization (${tenantId.slice(0, 14)})`,
          status: "active",
          mfaRequiredForPrivileged: false,
          createdAt: now,
        },
        subscription: buildDefaultPlanSubscription(tenantId),
        aiPolicy: buildDefaultAiPolicy(tenantId),
        voicePolicy: buildDefaultVoicePolicy(tenantId),
        invitations: new Map(),
        usageLedger: [],
        usageByDimension: {
          ai_tokens: 0,
          ai_requests: 0,
          voice_seconds: 0,
          storage_bytes: 0,
          concurrent_jobs: 0,
          seats: 1,
        },
      };
      tenants.set(tenantId, state);
    }
    return state;
  };

  const retireExpiredInvitations = (state: TenantLocalGovernanceState): void => {
    const nowMs = Date.now();
    for (const inv of state.invitations.values()) {
      if (inv.status === "pending" && Date.parse(inv.expiresAt) <= nowMs) {
        inv.status = "expired";
      }
    }
  };

  return {
    getOverview(actor) {
      const state = ensureTenant(actor.tenantId);
      retireExpiredInvitations(state);
      const allInvitations = Array.from(state.invitations.values())
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((inv) => sanitizeInvitationSummary(inv));
      const periodKey = new Date().toISOString().slice(0, 7);
      const totalEstimatedCostMicroUsd = state.usageLedger.reduce(
        (sum, entry) => sum + entry.estimatedCostMicroUsd,
        0,
      );
      return {
        authMode: "provisional-local",
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        organization: structuredClone(state.organization),
        subscription: structuredClone(state.subscription),
        quotas: buildQuotaSummaries(state.subscription.entitlements, state.usageByDimension),
        activePolicies: {
          aiPolicy: structuredClone(state.aiPolicy),
          voicePolicy: structuredClone(state.voicePolicy),
        },
        invitations: {
          pending: allInvitations.filter((i) => i.status === "pending"),
          revoked: allInvitations.filter((i) => i.status === "revoked"),
          all: allInvitations,
        },
        recentInvoicesAndUsage: {
          periodKey,
          totalEstimatedCostMicroUsd,
          totalEstimatedCostUsd: formatMicroUsdToUsd(totalEstimatedCostMicroUsd),
          entryCount: state.usageLedger.length,
          recentEntries: state.usageLedger.slice(0, 20).map((e) => structuredClone(e)),
          invoices: buildMockInvoices(state.subscription, totalEstimatedCostMicroUsd, periodKey),
        },
      };
    },

    createInvitation({ actor, email, invitedRole, workspaceId, expiresInSeconds }) {
      const state = ensureTenant(actor.tenantId);
      retireExpiredInvitations(state);
      const normalizedEmail = email.trim().toLowerCase();
      if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        throw new GovernanceError(400, "INVALID_INVITATION_EMAIL", "Invitation email address is invalid.");
      }
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: workspaceId,
        resource: "invitation",
        action: "invite",
        source: "manual",
        organizationStatus: state.organization.status,
      });
      assertCanManageTargetRole(actor, invitedRole, "invite");

      for (const existing of state.invitations.values()) {
        if (
          existing.workspaceId === workspaceId &&
          existing.email.toLowerCase() === normalizedEmail &&
          existing.status === "pending"
        ) {
          throw new GovernanceError(
            409,
            "INVITATION_ALREADY_PENDING",
            "An active pending invitation already exists for this email in this workspace.",
          );
        }
      }

      const ttl = expiresInSeconds ?? 86_400;
      const nowIso = new Date().toISOString();
      const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
      const invitationId = randomUUID();
      const rawToken = `inv_${randomBytes(24).toString("base64url")}`;
      const tokenSha256 = sha256Hex(rawToken);

      const invitation: InvitationRecord = {
        invitationId,
        tenantId: actor.tenantId,
        workspaceId,
        email: normalizedEmail,
        invitedRole,
        invitedBy: actor.userId,
        tokenSha256,
        status: "pending",
        expiresAt,
        createdAt: nowIso,
      };
      state.invitations.set(invitationId, invitation);
      return { invitation: structuredClone(invitation), rawToken };
    },

    revokeInvitation({ actor, invitationId, workspaceId }) {
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: workspaceId,
        resource: "invitation",
        action: "revoke",
        source: "manual",
      });

      let target: InvitationRecord | undefined;
      let ownerTenantState: TenantLocalGovernanceState | undefined;
      for (const state of tenants.values()) {
        const candidate = state.invitations.get(invitationId);
        if (candidate) {
          target = candidate;
          ownerTenantState = state;
          break;
        }
      }
      if (!target || !ownerTenantState) {
        throw new GovernanceError(404, "INVITATION_NOT_PENDING", "Invitation not found or no longer pending.");
      }
      if (target.tenantId !== actor.tenantId) {
        throw new AuthorizationError(403, "TENANT_ISOLATION_DENIED", "Cross-tenant invitation access is denied.");
      }
      if (target.workspaceId !== workspaceId) {
        throw new AuthorizationError(403, "WORKSPACE_ISOLATION_DENIED", "Cross-workspace invitation access is denied.");
      }
      retireExpiredInvitations(ownerTenantState);
      if (target.status !== "pending") {
        throw new GovernanceError(404, "INVITATION_NOT_PENDING", "Invitation not found or no longer pending.");
      }
      assertCanManageTargetRole(actor, target.invitedRole, "revoke invitation for");

      target.status = "revoked";
      target.revokedAt = new Date().toISOString();
      return structuredClone(target);
    },

    listUsageLedger(tenantId, options) {
      const state = ensureTenant(tenantId);
      const limit = Math.min(200, Math.max(1, Math.trunc(options?.limit ?? 50)));
      const offset = Math.min(100_000, Math.max(0, Math.trunc(options?.offset ?? 0)));
      return {
        entries: state.usageLedger.slice(offset, offset + limit).map((e) => structuredClone(e)),
        total: state.usageLedger.length,
        usageByDimension: { ...state.usageByDimension },
      };
    },

    recordUsage(entry) {
      const state = ensureTenant(entry.tenantId);
      const full: UsageLedgerEntry = {
        ...entry,
        ledgerId: randomUUID(),
        createdAt: new Date().toISOString(),
      };
      state.usageLedger.unshift(full);
      state.usageByDimension[entry.dimension] = (state.usageByDimension[entry.dimension] ?? 0) + entry.units;
      return structuredClone(full);
    },

    getSnapshotState(tenantId) {
      const state = ensureTenant(tenantId);
      retireExpiredInvitations(state);
      return {
        organization: structuredClone(state.organization),
        subscription: structuredClone(state.subscription),
        aiPolicy: structuredClone(state.aiPolicy),
        voicePolicy: structuredClone(state.voicePolicy),
        invitations: Array.from(state.invitations.values()).map((i) => sanitizeInvitationSummary(i)),
        usageLedger: state.usageLedger.map((u) => structuredClone(u)),
      };
    },
  };
}

export interface GovernanceRoutesDeps {
  gateway: DocumentGateway;
  getActor: (req: Request) => ActorContext;
  db?: PgDatabaseAdapter;
  authMode?: "provisional-local" | "jwt-pg";
  governanceService?: PlatformGovernanceService;
  localStore?: LocalGovernanceStore;
}

export function registerGovernanceRoutes(app: Express, deps: GovernanceRoutesDeps): void {
  const { gateway, getActor, db } = deps;
  const useJwtPg = Boolean(db) && deps.authMode !== "provisional-local";
  const govService = deps.governanceService ?? (useJwtPg && db ? new PlatformGovernanceService(db) : undefined);
  const localStore = deps.localStore ?? createLocalGovernanceStore();

  const validateInvitationIdParam = (raw: string, res: Response): string | null => {
    if (!SAFE_ID_PARAM.test(raw) || raw.includes("..")) {
      res.status(400).json({ error: "Invalid invitation id parameter", code: "INVALID_INVITATION_ID" });
      return null;
    }
    return raw;
  };

  app.get("/api/admin/overview", async (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      const actor = getActor(req);
      assertOwnerOrAdmin(actor);

      const parsed = overviewQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid overview query", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      assertSameTenant(actor, parsed.data.tenantId);

      if (!useJwtPg || !db || !govService) {
        res.json(localStore.getOverview(actor));
        return;
      }

      const [org, sub, aiPolicy, voicePolicy, usageEntries] = await Promise.all([
        govService.getOrganization(actor.tenantId),
        govService.getTenantSubscription(actor.tenantId),
        govService.getAiPolicy(actor.tenantId),
        govService.getVoicePolicy(actor.tenantId),
        govService.listUsageLedger(actor, actor.tenantId, { limit: 20, offset: 0 }).catch(() => []),
      ]);

      const periodKey = new Date().toISOString().slice(0, 7);
      const { invitations, usageByDimension } = await withTenantTransaction(db, actor.tenantId, async (tx) => {
        const paCheck = await tx.query<{ inv_tbl: string | null; res_tbl: string | null }>(
          `SELECT to_regclass('public.pa_invitations')::text AS inv_tbl,
                  to_regclass('public.pa_usage_reservations')::text AS res_tbl`,
        );
        const invRows: PublicInvitationSummary[] = [];
        const dims: Partial<Record<QuotaDimension, number>> = {};

        if (paCheck.rows[0]?.inv_tbl) {
          const invRes = await tx.query<{
            invitation_id: string;
            tenant_id: string;
            workspace_id: string;
            email: string;
            invited_role: WorkspaceRole;
            invited_by: string;
            status: InvitationStatus;
            expires_at: Date | string;
            created_at: Date | string;
            consumed_at: Date | string | null;
            revoked_at: Date | string | null;
          }>(
            `SELECT invitation_id, tenant_id, workspace_id, email, invited_role, invited_by,
                    status, expires_at, created_at, consumed_at, revoked_at
             FROM pa_invitations
             WHERE tenant_id = $1::uuid
             ORDER BY created_at DESC
             LIMIT 100`,
            [actor.tenantId],
          );
          for (const r of invRes.rows) {
            invRows.push(
              sanitizeInvitationSummary({
                invitationId: r.invitation_id,
                tenantId: r.tenant_id,
                workspaceId: r.workspace_id,
                email: r.email,
                invitedRole: r.invited_role,
                invitedBy: r.invited_by,
                status: r.status,
                expiresAt: toIsoString(r.expires_at),
                createdAt: toIsoString(r.created_at),
                ...(r.consumed_at ? { consumedAt: toIsoString(r.consumed_at) } : {}),
                ...(r.revoked_at ? { revokedAt: toIsoString(r.revoked_at) } : {}),
              }),
            );
          }
        }

        if (paCheck.rows[0]?.res_tbl) {
          const resUsage = await tx.query<{ dimension: QuotaDimension; total: string | number }>(
            `SELECT dimension,
                    COALESCE(SUM(CASE WHEN status = 'reserved' THEN reserved_units WHEN status = 'settled' THEN settled_units ELSE 0 END), 0) AS total
             FROM pa_usage_reservations
             WHERE tenant_id = $1::uuid AND (period_key = $2 OR dimension IN ('storage_bytes', 'seats'))
             GROUP BY dimension`,
            [actor.tenantId, periodKey],
          );
          for (const r of resUsage.rows) {
            dims[r.dimension] = Number(r.total ?? 0);
          }
        }

        return { invitations: invRows, usageByDimension: dims };
      });

      const effectiveSub = sub ?? buildDefaultPlanSubscription(actor.tenantId);
      const effectiveOrg: OrganizationRecord = org ?? {
        tenantId: actor.tenantId,
        name: `Organization ${actor.tenantId.slice(0, 8)}`,
        status: "active",
        mfaRequiredForPrivileged: false,
        createdAt: new Date().toISOString(),
      };
      const totalEstimatedCostMicroUsd = usageEntries.reduce((sum, e) => sum + e.estimatedCostMicroUsd, 0);

      const response: GovernanceOverviewResponse = {
        authMode: "jwt-pg",
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        organization: effectiveOrg,
        subscription: effectiveSub,
        quotas: buildQuotaSummaries(effectiveSub.entitlements, usageByDimension),
        activePolicies: {
          aiPolicy: aiPolicy ?? null,
          voicePolicy: voicePolicy ?? null,
        },
        invitations: {
          pending: invitations.filter((i) => i.status === "pending"),
          revoked: invitations.filter((i) => i.status === "revoked"),
          all: invitations,
        },
        recentInvoicesAndUsage: {
          periodKey,
          totalEstimatedCostMicroUsd,
          totalEstimatedCostUsd: formatMicroUsdToUsd(totalEstimatedCostMicroUsd),
          entryCount: usageEntries.length,
          recentEntries: usageEntries,
          invoices: buildMockInvoices(effectiveSub, totalEstimatedCostMicroUsd, periodKey),
        },
      };
      res.json(response);
    } catch (err) {
      sendKnownGovernanceError(err, res, next);
    }
  });

  app.post("/api/admin/invitations", async (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      const actor = getActor(req);
      assertOwnerOrAdmin(actor);

      const parsed = createInvitationBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid invitation payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }

      assertSameTenant(actor, parsed.data.tenantId);
      assertSameWorkspace(actor, parsed.data.workspaceId);

      const invitedRole = (parsed.data.role ?? parsed.data.invitedRole)!;
      const targetWorkspaceId = parsed.data.workspaceId ?? actor.workspaceId;

      if (useJwtPg && govService) {
        const { invitation, rawToken } = await govService.createInvitation({
          actor,
          tenantId: actor.tenantId,
          workspaceId: targetWorkspaceId,
          email: parsed.data.email,
          invitedRole,
          ...(typeof parsed.data.expiresInSeconds === "number"
            ? { expiresInSeconds: parsed.data.expiresInSeconds }
            : {}),
        });
        res.status(201).json({
          invitation: sanitizeInvitationSummary(invitation),
          inviteToken: rawToken,
        });
        return;
      }

      const { invitation, rawToken } = localStore.createInvitation({
        actor,
        email: parsed.data.email,
        invitedRole,
        workspaceId: targetWorkspaceId,
        ...(typeof parsed.data.expiresInSeconds === "number"
          ? { expiresInSeconds: parsed.data.expiresInSeconds }
          : {}),
      });

      const maskedEmail = (() => {
        const at = invitation.email.indexOf("@");
        if (at <= 0) return "[REDACTED_EMAIL]";
        return `${invitation.email.slice(0, 1)}***@${invitation.email.slice(at + 1)}`;
      })();

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: targetWorkspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "invitation.created",
        outcome: "success",
        targetType: "invitation",
        summary: `Invitation created for ${maskedEmail} as '${invitedRole}'.`,
        metadata: {
          invitationId: invitation.invitationId,
          emailMasked: maskedEmail,
          invitedRole,
          expiresAt: invitation.expiresAt,
          raw_invite_token: "[REDACTED]",
        },
      });

      res.status(201).json({
        invitation: sanitizeInvitationSummary(invitation),
        inviteToken: rawToken,
      });
    } catch (err) {
      sendKnownGovernanceError(err, res, next);
    }
  });

  app.post("/api/admin/invitations/:id/revoke", async (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      const actor = getActor(req);
      assertOwnerOrAdmin(actor);

      const invitationId = validateInvitationIdParam(req.params.id, res);
      if (!invitationId) return;

      if (useJwtPg && govService) {
        if (!UUID_PATTERN.test(invitationId)) {
          throw new GovernanceError(404, "INVITATION_NOT_PENDING", "Invitation not found or no longer pending.");
        }
        await govService.revokeInvitation({
          actor,
          tenantId: actor.tenantId,
          workspaceId: actor.workspaceId,
          invitationId,
        });
        res.json({ ok: true, revoked: true, invitationId, status: "revoked" });
        return;
      }

      const revoked = localStore.revokeInvitation({
        actor,
        invitationId,
        workspaceId: actor.workspaceId,
      });

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "invitation.revoked",
        outcome: "success",
        targetType: "invitation",
        summary: `Invitation ${invitationId} revoked.`,
        metadata: { invitationId, email: revoked.email },
      });

      res.json({
        ok: true,
        revoked: true,
        invitationId,
        status: "revoked",
        invitation: sanitizeInvitationSummary(revoked),
      });
    } catch (err) {
      sendKnownGovernanceError(err, res, next);
    }
  });

  app.get("/api/admin/usage", async (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      const actor = getActor(req);
      assertOwnerOrAdmin(actor);

      const parsed = usageQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid usage query", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      assertSameTenant(actor, parsed.data.tenantId);

      const periodKey = new Date().toISOString().slice(0, 7);

      if (useJwtPg && govService) {
        const entries = await govService.listUsageLedger(actor, actor.tenantId, {
          limit: parsed.data.limit ?? 50,
          offset: parsed.data.offset ?? 0,
        });
        const totalEstimatedCostMicroUsd = entries.reduce((sum, e) => sum + e.estimatedCostMicroUsd, 0);
        const byDimension: Record<string, { units: number; estimatedCostMicroUsd: number; count: number }> = {};
        for (const e of entries) {
          const cur = byDimension[e.dimension] ?? { units: 0, estimatedCostMicroUsd: 0, count: 0 };
          cur.units += e.units;
          cur.estimatedCostMicroUsd += e.estimatedCostMicroUsd;
          cur.count += 1;
          byDimension[e.dimension] = cur;
        }
        res.json({
          authMode: "jwt-pg",
          tenantId: actor.tenantId,
          periodKey,
          total: entries.length,
          summary: {
            totalEstimatedCostMicroUsd,
            totalEstimatedCostUsd: formatMicroUsdToUsd(totalEstimatedCostMicroUsd),
            byDimension,
          },
          entries,
        });
        return;
      }

      const localUsage = localStore.listUsageLedger(actor.tenantId, {
        limit: parsed.data.limit ?? 50,
        offset: parsed.data.offset ?? 0,
      });
      const totalEstimatedCostMicroUsd = localUsage.entries.reduce((sum, e) => sum + e.estimatedCostMicroUsd, 0);
      const byDimension: Record<string, { units: number; estimatedCostMicroUsd: number; count: number }> = {};
      for (const e of localUsage.entries) {
        const cur = byDimension[e.dimension] ?? { units: 0, estimatedCostMicroUsd: 0, count: 0 };
        cur.units += e.units;
        cur.estimatedCostMicroUsd += e.estimatedCostMicroUsd;
        cur.count += 1;
        byDimension[e.dimension] = cur;
      }
      res.json({
        authMode: "provisional-local",
        tenantId: actor.tenantId,
        periodKey,
        total: localUsage.total,
        summary: {
          totalEstimatedCostMicroUsd,
          totalEstimatedCostUsd: formatMicroUsdToUsd(totalEstimatedCostMicroUsd),
          usageByDimension: localUsage.usageByDimension,
          byDimension,
        },
        entries: localUsage.entries,
      });
    } catch (err) {
      sendKnownGovernanceError(err, res, next);
    }
  });

  app.post("/api/admin/backup/export", async (req, res, next) => {
    setNoStoreHeaders(res);
    try {
      const actor = getActor(req);
      assertOwnerOrAdmin(actor);

      const parsed = backupExportBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid backup export payload", code: "VALIDATION_ERROR", issues: parsed.error.issues });
        return;
      }
      assertSameTenant(actor, parsed.data?.tenantId);

      const exportedAt = new Date().toISOString();

      if (useJwtPg && db) {
        const tenantSnapshot = await exportTenantLogicalBackupSnapshot(db, actor.tenantId);

        await gateway.recordAudit(actor, {
          tenantId: actor.tenantId,
          workspaceId: actor.workspaceId,
          actorId: actor.userId,
          actorRole: actor.role,
          source: "export",
          action: "backup.exported",
          outcome: "success",
          targetType: "backup",
          summary: `Exported tenant-scoped logical backup snapshot (${String(tenantSnapshot.integritySha256).slice(0, 12)}).`,
          metadata: { mode: "jwt-pg", integritySha256: tenantSnapshot.integritySha256 },
        });

        res.json({
          scope: "tenant",
          mode: "jwt-pg",
          tenantId: actor.tenantId,
          exportedAt,
          snapshot: tenantSnapshot,
        });
        return;
      }

      const localState = localStore.getSnapshotState(actor.tenantId);
      let documents: unknown[] = [];
      try {
        const page = await gateway.listDocuments(actor, { limit: 100, offset: 0 });
        documents = page.documents;
      } catch (err) {
        if (!(err instanceof AuthorizationError)) {
          throw err;
        }
      }

      const bundlePayload = redactAuditValue({
        snapshotVersion: 2,
        mode: "provisional-local",
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        exportedAt,
        organization: localState.organization,
        subscription: localState.subscription,
        activePolicies: {
          aiPolicy: localState.aiPolicy,
          voicePolicy: localState.voicePolicy,
        },
        invitations: localState.invitations,
        usageLedger: localState.usageLedger,
        documents,
      }) as Record<string, unknown>;

      const integritySha256 = createHash("sha256").update(JSON.stringify(bundlePayload), "utf8").digest("hex");
      const snapshot = {
        ...bundlePayload,
        integritySha256,
      };

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "export",
        action: "backup.exported",
        outcome: "success",
        targetType: "backup",
        summary: `Exported tenant-scoped local backup bundle (${integritySha256.slice(0, 12)}).`,
        metadata: { mode: "provisional-local", integritySha256, documentCount: documents.length },
      });

      res.json({
        scope: "tenant",
        mode: "provisional-local",
        tenantId: actor.tenantId,
        exportedAt,
        snapshot,
      });
    } catch (err) {
      sendKnownGovernanceError(err, res, next);
    }
  });
}
