import { randomUUID } from "node:crypto";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { redactAuditValue } from "@ai-office-suite/audit";
import { AuthorizationError } from "@ai-office-suite/authorization";
import {
  DatabaseConflictError,
  McpOAuthRepository,
  PostgreSqlDocumentRepository,
  verifyDatabaseRlsReadiness,
  type PgDatabaseAdapter,
} from "@ai-office-suite/database";
import { loadMcpGatewayConfig, type McpGatewayConfig } from "./config.ts";
import { registerMcpOAuthRoutes } from "./oauthServer.ts";
import { createHostAndOriginMiddleware, createMcpRateLimiter } from "./security.ts";
import { createConfiguredMcpServer, reverifyLiveActorContext } from "./toolRegistry.ts";

export interface CreateMcpGeminiAppOptions {
  db: PgDatabaseAdapter;
  config?: McpGatewayConfig;
  rateLimitEnabled?: boolean;
  isShuttingDown?: () => boolean;
  enableStructuredLogs?: boolean;
  logSink?: (line: string) => void;
}

export function createMcpGeminiApp(options: CreateMcpGeminiAppOptions): Express {
  const config =
    options.config ??
    loadMcpGatewayConfig({
      NODE_ENV: process.env.NODE_ENV ?? "test",
      MCP_HOST: "127.0.0.1",
      MCP_PORT: "8788",
      DATABASE_URL: process.env.DATABASE_URL ?? "postgres://local:pglite@127.0.0.1:5432/test",
    });

  const db = options.db;
  const oauthRepo = new McpOAuthRepository(db);
  const pgRepo = new PostgreSqlDocumentRepository(db);
  const enableLogs = options.enableStructuredLogs ?? process.env.NODE_ENV !== "test";
  const sink = options.logSink ?? ((line: string) => process.stdout.write(`${line}\n`));

  const logEvent = (level: "info" | "warn" | "error", event: string, fields: Record<string, unknown> = {}): void => {
    if (!enableLogs) return;
    sink(
      JSON.stringify(
        redactAuditValue({
          ts: new Date().toISOString(),
          level,
          service: "ai-office-suite-mcp-gemini",
          event,
          ...fields,
        }),
      ),
    );
  };

  const app = express();
  app.disable("x-powered-by");
  if (config.trustProxy !== false) {
    app.set("trust proxy", config.trustProxy);
  }

  app.use((req, res, next) => {
    const reqId = randomUUID();
    (req as Request & { requestId?: string }).requestId = reqId;
    res.setHeader("X-Request-Id", reqId);
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("Pragma", "no-cache");
    next();
  });

  app.use(
    helmet({
      contentSecurityPolicy: false, // /oauth/authorize GET sets its own strict CSP header
      referrerPolicy: { policy: "no-referrer" },
    }),
  );

  // Emergency kill switch (Stage 11 MCP_ENABLED=false)
  app.use((req, res, next) => {
    if (!config.enabled && req.path !== "/healthz") {
      res.status(503).json({
        error: "MCP gateway is currently disabled via MCP_ENABLED=false kill switch.",
        code: "MCP_DISABLED",
      });
      return;
    }
    next();
  });

  app.use(createHostAndOriginMiddleware(config));

  app.get("/healthz", (_req, res) => {
    res.json({
      status: config.enabled ? "ok" : "disabled",
      service: "ai-office-suite-mcp-gemini",
      clientProfile: config.clientProfile,
      writeToolsEnabled: config.writeToolsEnabled,
    });
  });

  app.get("/ready", async (_req, res) => {
    if (options.isShuttingDown?.()) {
      res.status(503).json({ status: "draining" });
      return;
    }
    try {
      const readiness = await verifyDatabaseRlsReadiness(db, {
        requireNonSuperuserConnection: config.requireNonSuperuserDb,
      });
      const oauthTables = await db.query<{ ready: boolean }>(
        `SELECT (to_regclass('public.mcp_oauth_clients') IS NOT NULL
             AND to_regclass('public.mcp_oauth_tokens') IS NOT NULL) AS ready`,
      );
      const ok = readiness.ready && Boolean(oauthTables.rows[0]?.ready);
      res.status(ok ? 200 : 503).json({
        status: ok ? "ready" : "degraded",
        mcpEnabled: config.enabled,
        clientProfile: config.clientProfile,
      });
    } catch {
      res.status(503).json({ status: "degraded", code: "READINESS_ERROR" });
    }
  });

  const rateLimitEnabled = options.rateLimitEnabled ?? process.env.NODE_ENV !== "test";
  if (rateLimitEnabled) {
    const limiter = createMcpRateLimiter({
      db,
      windowMs: config.rateLimitWindowMs,
      maxRequests: config.rateLimitMax,
      onRateLimited: (_req, key) => {
        logEvent("warn", "mcp.rate_limit_exceeded", { bucket: key.split(":").slice(0, 2).join(":") });
      },
    });
    app.use(["/oauth", "/mcp", "/v1/mcp"], limiter);
  }

  app.use(express.urlencoded({ extended: false, limit: `${config.maxBodyBytes}b` }));
  app.use(express.json({ limit: `${config.maxBodyBytes}b` }));

  registerMcpOAuthRoutes(app, { config, db, oauthRepo, pgRepo, logEvent, rateLimitEnabled });

  const sendBearerChallenge = (res: Response, errorCode: string, description: string): void => {
    res.setHeader(
      "WWW-Authenticate",
      `Bearer realm="ai-office-suite-mcp", resource_metadata="${config.publicOrigin}/.well-known/oauth-protected-resource/mcp", error="${errorCode}"`,
    );
    res.status(401).json({ error: errorCode, error_description: description });
  };

  const handleMcpRequest = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const authHeader = req.headers.authorization;
      const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      if (!bearerToken) {
        sendBearerChallenge(res, "invalid_token", "OAuth 2.1 Bearer access token required.");
        return;
      }

      const tokenRecord = await oauthRepo.verifyAccessToken(bearerToken);
      if (!tokenRecord) {
        sendBearerChallenge(res, "invalid_token", "Access token is invalid, expired, or revoked.");
        return;
      }

      const verifiedActor = await reverifyLiveActorContext(db, tokenRecord);
      if (!verifiedActor) {
        sendBearerChallenge(res, "invalid_token", "Actor membership, organization, or role is no longer active.");
        return;
      }

      if (req.method !== "POST") {
        // Stateless JSON-response Streamable HTTP: GET/DELETE return 405 Method Not Allowed cleanly per spec
        res.status(405).setHeader("Allow", "POST").json({
          jsonrpc: "2.0",
          error: { code: -32000, message: "Method not allowed in stateless Streamable HTTP mode; use POST /mcp." },
          id: null,
        });
        return;
      }

      const server = createConfiguredMcpServer({ config, pgRepo, verified: verifiedActor });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      res.on("close", () => {
        void transport.close();
        void server.close();
      });

      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      next(err);
    }
  };

  app.all("/mcp", (req, res, next) => {
    void handleMcpRequest(req, res, next);
  });
  app.all("/v1/mcp", (req, res, next) => {
    void handleMcpRequest(req, res, next);
  });

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found", code: "NOT_FOUND" });
  });

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AuthorizationError || err instanceof DatabaseConflictError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    const httpErr = err as { status?: number; statusCode?: number; type?: string };
    const status = httpErr?.status ?? httpErr?.statusCode;
    if (httpErr?.type === "entity.too.large" || status === 413) {
      res.status(413).json({ error: "MCP request payload exceeded configured max body size.", code: "PAYLOAD_TOO_LARGE" });
      return;
    }
    if (httpErr?.type === "entity.parse.failed" || (err instanceof SyntaxError && status === 400)) {
      res.status(400).json({ error: "Malformed JSON request body.", code: "INVALID_JSON" });
      return;
    }
    logEvent("error", "mcp.unhandled_error", {
      path: req.path,
      error: redactAuditValue(err instanceof Error ? err.message : String(err)),
    });
    res.status(500).json({ error: "Internal MCP gateway error.", code: "INTERNAL_ERROR" });
  });

  return app;
}
