import { randomUUID } from "node:crypto";
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import type { ActorContext } from "@ai-office-suite/shared-contracts";
import { AuthorizationError, assertPolicyAllowed } from "@ai-office-suite/authorization";
import {
  DatabaseConflictError,
  McpOAuthRepository,
  type McpExternalAuthMode,
  type McpExternalServerRecord,
  type McpExternalTransport,
  type PgDatabaseAdapter,
} from "@ai-office-suite/database";
import { DocumentEngineError } from "@ai-office-suite/document-engine";
import { AuthenticationError } from "@ai-office-suite/identity";
import { documentOperationProposalSchema } from "@ai-office-suite/validation";
import {
  AiPlanningError,
  assertEmbeddedMcpEnabled,
  inspectWithEmbeddedMcp,
  isExternalMcpConnectorsEnabled,
  listAgentTools,
  planWithEmbeddedMcp,
  resolveAndValidateExternalMcpEndpoint,
  scanUntrustedMcpArgs,
  validateExternalMcpEndpoint,
  type EmbeddedMcpStudioBackend,
} from "@ai-office-suite/ai-module";
import type { DocumentGateway } from "../documentGateway.ts";

const CONNECTOR_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

const inspectBodySchema = z
  .object({
    tool: z.string().trim().min(1).max(80).optional(),
    args: z.record(z.string().max(64), z.unknown()).optional(),
    documentId: z.string().trim().min(1).max(160).optional(),
    query: z.string().trim().min(1).max(500).optional(),
    resourceUri: z.string().trim().min(1).max(300).optional(),
  })
  .strict();

const planBodySchema = z
  .object({
    tool: z
      .enum([
        "plan_document_edit",
        "plan_spreadsheet_edit",
        "plan_bi_query",
        "plan_workflow_package",
        "plan_dashboard_generation",
      ])
      .optional(),
    documentId: z.string().trim().min(1).max(160).optional(),
    command: z.string().trim().min(1).max(2000).optional(),
    expectedRevision: z.number().int().min(1).max(2_147_483_647).optional(),
    inputLanguage: z.enum(["en", "km"]).optional(),
    outputLanguage: z.enum(["en", "km", "match"]).optional(),
    selection: z
      .object({
        blockId: z.string().min(1).max(120),
        startOffset: z.number().int().min(0).max(100_000).optional(),
        endOffset: z.number().int().min(0).max(100_000).optional(),
        selectedText: z.string().max(20_000).optional(),
        selectionHash: z.string().max(128).optional(),
      })
      .strict()
      .refine(
        (s) => s.startOffset === undefined || s.endOffset === undefined || s.startOffset <= s.endOffset,
        { message: "selection.startOffset must be <= selection.endOffset." },
      )
      .optional(),
    args: z.record(z.string().max(64), z.unknown()).optional(),
  })
  .strict();

const applyBodySchema = z
  .object({
    documentId: z.string().trim().min(1).max(160).optional(),
    proposal: documentOperationProposalSchema,
    approved: z.boolean(),
  })
  .strict();

const upsertConnectorBodySchema = z
  .object({
    connectorId: z
      .string()
      .trim()
      .regex(CONNECTOR_ID_PATTERN, "connectorId must be 1-80 chars of A-Z, a-z, 0-9, _ or -.")
      .optional(),
    name: z.string().trim().min(1).max(120),
    endpointUrl: z.string().trim().min(1).max(2048),
    transport: z.enum(["streamable_http", "stdio_disabled"]).default("streamable_http"),
    enabled: z.boolean().default(false),
    authMode: z.enum(["none", "bearer_secret_ref", "oauth2_pkce"]).default("oauth2_pkce"),
  })
  .strict();

export interface ExternalMcpConnectorStore {
  list(tenantId: string, workspaceId: string): Promise<McpExternalServerRecord[]>;
  upsert(params: {
    connectorId?: string;
    tenantId: string;
    workspaceId: string;
    name: string;
    endpointUrl: string;
    transport: McpExternalTransport;
    enabled: boolean;
    authMode: McpExternalAuthMode;
    createdBy: string;
  }): Promise<McpExternalServerRecord>;
  delete(tenantId: string, workspaceId: string, connectorId: string): Promise<boolean>;
}

function createInMemoryConnectorStore(): ExternalMcpConnectorStore {
  const byScope = new Map<string, Map<string, McpExternalServerRecord>>();
  const ownerById = new Map<string, string>();
  const scopeKey = (tenantId: string, workspaceId: string) => `${tenantId}::${workspaceId}`;

  return {
    async list(tenantId, workspaceId) {
      const scopeMap = byScope.get(scopeKey(tenantId, workspaceId));
      if (!scopeMap) return [];
      return Array.from(scopeMap.values()).sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt) || a.connectorId.localeCompare(b.connectorId),
      );
    },
    async upsert(params) {
      const key = scopeKey(params.tenantId, params.workspaceId);
      const connectorId =
        params.connectorId?.trim() || `mcp_ext_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
      const existingOwner = ownerById.get(connectorId);
      if (existingOwner && existingOwner !== key) {
        throw new DatabaseConflictError(
          409,
          "CONNECTOR_ID_CONFLICT",
          `External MCP connector '${connectorId}' already exists in another tenant or workspace.`,
        );
      }
      let scopeMap = byScope.get(key);
      if (!scopeMap) {
        scopeMap = new Map();
        byScope.set(key, scopeMap);
      }
      const existing = scopeMap.get(connectorId);
      const now = new Date().toISOString();
      const record: McpExternalServerRecord = {
        connectorId,
        tenantId: params.tenantId,
        workspaceId: params.workspaceId,
        name: params.name.slice(0, 120),
        endpointUrl: params.endpointUrl,
        transport: params.transport,
        enabled: params.enabled,
        authMode: params.authMode,
        createdBy: existing?.createdBy ?? params.createdBy,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      ownerById.set(connectorId, key);
      scopeMap.set(connectorId, record);
      return { ...record };
    },
    async delete(tenantId, workspaceId, connectorId) {
      const key = scopeKey(tenantId, workspaceId);
      const scopeMap = byScope.get(key);
      if (!scopeMap || !scopeMap.has(connectorId)) return false;
      scopeMap.delete(connectorId);
      ownerById.delete(connectorId);
      return true;
    },
  };
}

function createPgConnectorStore(db: PgDatabaseAdapter): ExternalMcpConnectorStore {
  const repo = new McpOAuthRepository(db);
  return {
    list: (tenantId, workspaceId) => repo.listExternalServers(tenantId, workspaceId),
    upsert: (params) => repo.upsertExternalServer(params),
    delete: (tenantId, workspaceId, connectorId) =>
      repo.deleteExternalServer(tenantId, workspaceId, connectorId),
  };
}

function handleAgentRouteError(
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
    err instanceof DocumentEngineError ||
    err instanceof AiPlanningError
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

export interface PublicExternalConnectorDto {
  connectorId: string;
  name: string;
  endpointUrl: string;
  transport: McpExternalTransport;
  authMode: McpExternalAuthMode;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * Projects an external connector record to its safe public API DTO,
 * stripping internal tenant/audit metadata and any raw secret fields.
 */
export function toPublicExternalConnectorDto(
  record: McpExternalServerRecord,
): PublicExternalConnectorDto {
  return {
    connectorId: record.connectorId,
    name: record.name,
    endpointUrl: record.endpointUrl,
    transport: record.transport,
    authMode: record.authMode,
    enabled: record.enabled,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export interface EmbeddedMcpRoutesDeps {
  gateway: DocumentGateway;
  getActor: (req: Request) => ActorContext;
  db?: PgDatabaseAdapter;
  studioBackend?: Omit<EmbeddedMcpStudioBackend, "documents">;
  connectorStore?: ExternalMcpConnectorStore;
}

export function registerEmbeddedMcpRoutes(app: Express, deps: EmbeddedMcpRoutesDeps): void {
  const { gateway, getActor } = deps;
  const backend: EmbeddedMcpStudioBackend = {
    documents: gateway,
    ...(deps.studioBackend ?? {}),
  };
  const connectorStore =
    deps.connectorStore ?? (deps.db ? createPgConnectorStore(deps.db) : createInMemoryConnectorStore());

  app.use("/api/ai/agent", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("Pragma", "no-cache");
    next();
  });

  app.get("/api/ai/agent/tools", async (req, res, next) => {
    try {
      assertEmbeddedMcpEnabled();
      const actor = getActor(req);
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "document",
        action: "read",
        source: "manual",
        isReadExistingAuthorizedWork: true,
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });
      const catalog = await listAgentTools({ actor, backend });
      res.json({
        enabled: true,
        externalConnectorsEnabled: isExternalMcpConnectorsEnabled(),
        ...catalog,
      });
    } catch (err) {
      handleAgentRouteError(err, req, res, next);
    }
  });

  app.post("/api/ai/agent/inspect", async (req, res, next) => {
    try {
      assertEmbeddedMcpEnabled();
      const actor = getActor(req);
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "document",
        action: "read",
        source: "manual",
        isReadExistingAuthorizedWork: true,
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });
      const parsed = inspectBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid AI inspect request",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }
      const outcome = await inspectWithEmbeddedMcp({
        actor,
        backend,
        ...parsed.data,
      });
      res.json({
        mode: "read_only_inspect",
        mutatedPersistentState: false,
        ...outcome,
      });
    } catch (err) {
      handleAgentRouteError(err, req, res, next);
    }
  });

  app.post("/api/ai/agent/plan", async (req, res, next) => {
    try {
      assertEmbeddedMcpEnabled();
      const actor = getActor(req);
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "ai_assistant",
        action: "read",
        source: "typed_ai",
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });
      const parsed = planBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid AI plan request",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }
      const selectedTool = parsed.data.tool ?? "plan_document_edit";
      if (
        selectedTool === "plan_document_edit" &&
        !parsed.data.args &&
        (!parsed.data.documentId || !parsed.data.command)
      ) {
        res.status(400).json({
          error: "plan_document_edit requires documentId and command (or args).",
          code: "VALIDATION_ERROR",
        });
        return;
      }
      if (selectedTool !== "plan_document_edit" && !parsed.data.args) {
        res.status(400).json({
          error: `Tool '${selectedTool}' requires an args object.`,
          code: "VALIDATION_ERROR",
        });
        return;
      }

      const planned = await planWithEmbeddedMcp({
        actor,
        backend,
        ...parsed.data,
      });
      res.json({
        mode: "two_tier_proposal",
        requiresApproval: planned.requiresApproval,
        mutatedPersistentState: planned.mutatedPersistentState,
        proposalType: planned.proposalType,
        proposal: planned.proposal,
        trace: planned.trace,
      });
    } catch (err) {
      handleAgentRouteError(err, req, res, next);
    }
  });

  app.post("/api/ai/agent/apply", async (req, res, next) => {
    try {
      assertEmbeddedMcpEnabled();
      const actor = getActor(req);
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "ai_assistant",
        action: "apply_ai",
        source: "typed_ai",
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "document",
        action: "write",
        source: "typed_ai",
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });
      const parsed = applyBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid AI apply request",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }
      if (parsed.data.documentId && parsed.data.documentId !== parsed.data.proposal.documentId) {
        res.status(400).json({
          error: "Proposal documentId mismatch",
          code: "DOCUMENT_MISMATCH",
        });
        return;
      }
      const result = await gateway.applyAiOperation(
        actor,
        parsed.data.proposal.documentId,
        parsed.data.proposal,
        parsed.data.approved,
      );
      res.json(result);
    } catch (err) {
      handleAgentRouteError(err, req, res, next);
    }
  });

  app.get("/api/ai/agent/connectors", async (req, res, next) => {
    try {
      assertEmbeddedMcpEnabled();
      const actor = getActor(req);
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "document",
        action: "read",
        source: "manual",
        isReadExistingAuthorizedWork: true,
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });
      const connectors = await connectorStore.list(actor.tenantId, actor.workspaceId);
      res.json({
        externalConnectorsEnabled: isExternalMcpConnectorsEnabled(),
        connectors: connectors.map(toPublicExternalConnectorDto),
      });
    } catch (err) {
      handleAgentRouteError(err, req, res, next);
    }
  });

  app.post("/api/ai/agent/connectors", async (req, res, next) => {
    try {
      assertEmbeddedMcpEnabled();
      const actor = getActor(req);
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "workspace",
        action: "manage",
        source: "manual",
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });
      const parsed = upsertConnectorBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid MCP connector payload",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        });
        return;
      }

      try {
        scanUntrustedMcpArgs(parsed.data, "connector");
      } catch (scanErr) {
        await gateway.recordAudit(actor, {
          tenantId: actor.tenantId,
          workspaceId: actor.workspaceId,
          actorId: actor.userId,
          actorRole: actor.role,
          source: "manual",
          action: "mcp_external.connector_prompt_injection_rejected",
          outcome: "denied",
          targetType: "mcp_connector",
          summary: "Rejected connector payload containing prompt-injection pattern.",
        });
        res.status(400).json({
          error: scanErr instanceof Error ? scanErr.message : "Prompt-injection pattern rejected.",
          code: "PROMPT_INJECTION_BLOCKED",
        });
        return;
      }

      const urlCheck = validateExternalMcpEndpoint(parsed.data.endpointUrl);
      if (!urlCheck.ok) {
        await gateway.recordAudit(actor, {
          tenantId: actor.tenantId,
          workspaceId: actor.workspaceId,
          actorId: actor.userId,
          actorRole: actor.role,
          source: "manual",
          action: "mcp_external.connector_ssrf_rejected",
          outcome: "denied",
          targetType: "mcp_connector",
          summary: `Rejected external MCP connector endpoint (${urlCheck.code}): ${urlCheck.reason}`,
          metadata: { code: urlCheck.code },
        });
        res.status(400).json({
          error: urlCheck.reason,
          code: urlCheck.code,
        });
        return;
      }

      if (parsed.data.transport === "stdio_disabled" && parsed.data.enabled) {
        res.status(400).json({
          error: "stdio transport is disabled; only streamable_http connectors can be enabled.",
          code: "STDIO_TRANSPORT_DISABLED",
        });
        return;
      }

      const externalEnabled = isExternalMcpConnectorsEnabled();
      const effectiveEnabled =
        externalEnabled && parsed.data.transport !== "stdio_disabled" ? parsed.data.enabled : false;

      const connector = await connectorStore.upsert({
        ...(parsed.data.connectorId ? { connectorId: parsed.data.connectorId } : {}),
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        name: parsed.data.name,
        endpointUrl: urlCheck.normalizedUrl,
        transport: parsed.data.transport,
        enabled: effectiveEnabled,
        authMode: parsed.data.authMode,
        createdBy: actor.userId,
      });

      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "mcp_external.connector_upserted",
        outcome: "success",
        targetType: "mcp_connector",
        summary: `Registered external MCP connector '${connector.name}' (${connector.connectorId}, transport=${connector.transport}, enabled=${String(connector.enabled)}).`,
        metadata: {
          connectorId: connector.connectorId,
          transport: connector.transport,
          authMode: connector.authMode,
          enabled: connector.enabled,
        },
      });

      res.status(201).json({
        connector: toPublicExternalConnectorDto(connector),
        externalConnectorsEnabled: externalEnabled,
      });
    } catch (err) {
      handleAgentRouteError(err, req, res, next);
    }
  });

  app.delete("/api/ai/agent/connectors/:connectorId", async (req, res, next) => {
    try {
      assertEmbeddedMcpEnabled();
      const actor = getActor(req);
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "workspace",
        action: "manage",
        source: "manual",
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });
      const connectorId = String(req.params.connectorId ?? "").trim();
      if (!CONNECTOR_ID_PATTERN.test(connectorId)) {
        res.status(400).json({ error: "Invalid connectorId parameter", code: "INVALID_CONNECTOR_ID" });
        return;
      }
      const deleted = await connectorStore.delete(actor.tenantId, actor.workspaceId, connectorId);
      if (!deleted) {
        res.status(404).json({
          error: `External MCP connector '${connectorId}' was not found.`,
          code: "CONNECTOR_NOT_FOUND",
        });
        return;
      }
      await gateway.recordAudit(actor, {
        tenantId: actor.tenantId,
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        actorRole: actor.role,
        source: "manual",
        action: "mcp_external.connector_deleted",
        outcome: "success",
        targetType: "mcp_connector",
        summary: `Deleted external MCP connector '${connectorId}'.`,
        metadata: { connectorId },
      });
      res.json({ deleted: true, connectorId });
    } catch (err) {
      handleAgentRouteError(err, req, res, next);
    }
  });

  app.post("/api/ai/agent/connectors/:connectorId/test", async (req, res, next) => {
    try {
      assertEmbeddedMcpEnabled();
      const actor = getActor(req);
      assertPolicyAllowed({
        actor,
        resourceTenantId: actor.tenantId,
        resourceWorkspaceId: actor.workspaceId,
        resource: "workspace",
        action: "manage",
        source: "manual",
        ...(actor.workspaceVisibility ? { workspaceVisibility: actor.workspaceVisibility } : {}),
      });
      const connectorId = String(req.params.connectorId ?? "").trim();
      if (!CONNECTOR_ID_PATTERN.test(connectorId)) {
        res.status(400).json({ error: "Invalid connectorId parameter", code: "INVALID_CONNECTOR_ID" });
        return;
      }

      if (!isExternalMcpConnectorsEnabled()) {
        await gateway.recordAudit(actor, {
          tenantId: actor.tenantId,
          workspaceId: actor.workspaceId,
          actorId: actor.userId,
          actorRole: actor.role,
          source: "manual",
          action: "mcp_external.connector_test_blocked_disabled",
          outcome: "denied",
          targetType: "mcp_connector",
          summary: `Blocked external MCP connector test for '${connectorId}' while MCP_EXTERNAL_CONNECTORS_ENABLED=false.`,
          metadata: { connectorId },
        });
        res.status(423).json({
          error: "External MCP connectors are disabled fail-closed until MCP_EXTERNAL_CONNECTORS_ENABLED=true.",
          code: "EXTERNAL_MCP_DISABLED",
        });
        return;
      }

      const connectors = await connectorStore.list(actor.tenantId, actor.workspaceId);
      const found = connectors.find((c) => c.connectorId === connectorId);
      if (!found) {
        res.status(404).json({
          error: `External MCP connector '${connectorId}' was not found.`,
          code: "CONNECTOR_NOT_FOUND",
        });
        return;
      }
      if (found.transport === "stdio_disabled") {
        res.status(400).json({
          error: "stdio transport is permanently disabled for external MCP connectors.",
          code: "STDIO_TRANSPORT_DISABLED",
        });
        return;
      }

      const validation = await resolveAndValidateExternalMcpEndpoint(found.endpointUrl);
      if (!validation.ok) {
        await gateway.recordAudit(actor, {
          tenantId: actor.tenantId,
          workspaceId: actor.workspaceId,
          actorId: actor.userId,
          actorRole: actor.role,
          source: "manual",
          action: "mcp_external.connector_ssrf_blocked",
          outcome: "denied",
          targetType: "mcp_connector",
          summary: `Blocked external MCP connector test '${connectorId}' (${validation.code}): ${validation.reason}`,
          metadata: {
            connectorId: found.connectorId,
            code: validation.code,
          },
        });
        res.status(400).json({
          error: validation.reason,
          code: validation.code,
        });
        return;
      }

      res.json({
        ok: true,
        connectorId: found.connectorId,
        validated: true,
        networkCallExecuted: false,
        notice: "External endpoint validated; outbound transport execution is deferred.",
      });
    } catch (err) {
      handleAgentRouteError(err, req, res, next);
    }
  });
}
