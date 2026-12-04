import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { redactAuditValue } from "@ai-office-suite/audit";
import { evaluatePolicyDecision } from "@ai-office-suite/authorization";
import {
  generateOpaqueOAuthSecret,
  McpOAuthRepository,
  PostgreSqlDocumentRepository,
  verifyPkceS256,
  type PgDatabaseAdapter,
} from "@ai-office-suite/database";
import { authenticateUserWithPassword, AuthenticationError, parseCookie } from "@ai-office-suite/identity";
import { escapeHtml } from "@ai-office-suite/validation";
import type { McpGatewayConfig } from "./config.ts";
import {
  createMcpRateLimiter,
  getSupportedScopesForConfig,
  isAllowedRedirectUri,
  resolveAllowedScopes,
} from "./security.ts";

const CSRF_COOKIE_NAME = "mcp_oauth_csrf";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const dcrRequestSchema = z
  .object({
    client_name: z.string().trim().min(1).max(120).optional(),
    redirect_uris: z.array(z.string().trim().min(1).max(512)).min(1).max(10),
    grant_types: z.array(z.string().trim()).min(1).max(4).optional(),
    response_types: z.array(z.string().trim()).min(1).max(4).optional(),
    token_endpoint_auth_method: z.enum(["none", "client_secret_post", "client_secret_basic"]).optional(),
    scope: z.string().max(500).optional(),
  })
  .strict();

function parseBasicClientCredentials(req: Request): { clientId?: string; clientSecret?: string } {
  const raw = req.headers.authorization;
  if (!raw || !raw.startsWith("Basic ")) return {};
  try {
    const decoded = Buffer.from(raw.slice(6).trim(), "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    if (colon <= 0) return {};
    return {
      clientId: decodeURIComponent(decoded.slice(0, colon)),
      clientSecret: decodeURIComponent(decoded.slice(colon + 1)),
    };
  } catch {
    return {};
  }
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length > 0 && bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function buildConsentHtml(params: {
  clientName: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scopes: string[];
  resource: string;
  csrfToken: string;
  errorMessage?: string;
  emailPrefill?: string;
  tenantPrefill?: string;
  workspacePrefill?: string;
}): string {
  const errBanner = params.errorMessage
    ? `<div role="alert" style="padding:10px 12px;margin-bottom:14px;border-radius:6px;background:#fef2f2;color:#991b1b;border:1px solid #fecaca;">${escapeHtml(params.errorMessage)}</div>`
    : "";
  const scopeItems = params.scopes.map((s) => `<li><code>${escapeHtml(s)}</code></li>`).join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Authorize AI Office Suite MCP Access</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background:#f8fafc; color:#0f172a; margin:0; padding:24px; }
    main { max-width:460px; margin:24px auto; background:#fff; border:1px solid #e2e8f0; border-radius:10px; padding:24px; }
    label { display:block; font-size:13px; font-weight:600; margin-top:12px; margin-bottom:4px; }
    input { width:100%; box-sizing:border-box; padding:8px 10px; border:1px solid #cbd5e1; border-radius:6px; font-size:14px; }
    button { width:100%; margin-top:18px; padding:10px 14px; border:0; border-radius:6px; background:#0f172a; color:#fff; font-weight:600; cursor:pointer; }
    .scopes { background:#f1f5f9; padding:10px 14px; border-radius:6px; font-size:13px; margin:12px 0; }
  </style>
</head>
<body>
  <main>
    <h1 style="font-size:18px;margin-top:0;">Authorize MCP Client</h1>
    <p style="font-size:14px;color:#334155;">Client <strong>${escapeHtml(params.clientName)}</strong> requests access to AI Office Suite.</p>
    <div class="scopes">
      <strong>Permitted Read-Only Scopes:</strong>
      <ul style="margin:6px 0 0 18px;padding:0;">${scopeItems}</ul>
    </div>
    ${errBanner}
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="csrf_token" value="${escapeHtml(params.csrfToken)}" />
      <input type="hidden" name="client_id" value="${escapeHtml(params.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(params.redirectUri)}" />
      <input type="hidden" name="state" value="${escapeHtml(params.state)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(params.codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="S256" />
      <input type="hidden" name="scope" value="${escapeHtml(params.scopes.join(" "))}" />
      <input type="hidden" name="resource" value="${escapeHtml(params.resource)}" />
      <label for="email">Work Email</label>
      <input id="email" name="email" type="email" required value="${escapeHtml(params.emailPrefill ?? "")}" autocomplete="username" />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required autocomplete="current-password" />
      <label for="tenantId">Tenant UUID</label>
      <input id="tenantId" name="tenantId" type="text" required value="${escapeHtml(params.tenantPrefill ?? "")}" placeholder="xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx" />
      <label for="workspaceId">Workspace UUID</label>
      <input id="workspaceId" name="workspaceId" type="text" required value="${escapeHtml(params.workspacePrefill ?? "")}" placeholder="xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx" />
      <button type="submit">Approve Read-Only Access</button>
    </form>
  </main>
</body>
</html>`;
}

function normalizeResourceUri(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.hash || parsed.search || parsed.username || parsed.password) {
    return null;
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin.toLowerCase()}${cleanPath}`;
}

function validateGatewayResource(
  rawResource: unknown,
  config: Pick<McpGatewayConfig, "publicOrigin">,
): { ok: true; resource: string | null } | { ok: false; description: string } {
  if (rawResource === undefined || rawResource === null) {
    return { ok: true, resource: null };
  }
  const entries = Array.isArray(rawResource) ? rawResource : [rawResource];
  const nonEmpty: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== "string") {
      return { ok: false, description: "Invalid RFC 8707 resource parameter type." };
    }
    const trimmed = entry.trim();
    if (trimmed.length > 0) nonEmpty.push(trimmed);
  }
  if (nonEmpty.length === 0) {
    return { ok: true, resource: null };
  }

  const originBase = config.publicOrigin.toLowerCase().replace(/\/+$/, "");
  const allowedResources = new Set<string>([
    originBase,
    `${originBase}/mcp`,
    `${originBase}/v1/mcp`,
  ]);

  let canonicalResource: string | null = null;
  for (const candidate of nonEmpty) {
    const normalized = normalizeResourceUri(candidate);
    if (!normalized || !allowedResources.has(normalized)) {
      return {
        ok: false,
        description: `Target resource '${candidate}' is not permitted for this MCP gateway.`,
      };
    }
    canonicalResource ??= normalized;
  }

  return { ok: true, resource: canonicalResource };
}

export interface McpOAuthRouteDeps {
  config: McpGatewayConfig;
  db: PgDatabaseAdapter;
  oauthRepo: McpOAuthRepository;
  pgRepo: PostgreSqlDocumentRepository;
  logEvent: (level: "info" | "warn" | "error", event: string, fields?: Record<string, unknown>) => void;
  rateLimitEnabled?: boolean;
}

export function registerMcpOAuthRoutes(app: Express, deps: McpOAuthRouteDeps): void {
  const { config, db, oauthRepo, pgRepo, logEvent } = deps;
  const authorizeRateLimitEnabled = deps.rateLimitEnabled ?? process.env.NODE_ENV !== "test";
  const authorizeLoginLimiter = authorizeRateLimitEnabled
    ? createMcpRateLimiter({
        db,
        windowMs: config.rateLimitWindowMs,
        maxRequests: Math.min(10, Math.max(5, Math.floor(config.rateLimitMax / 2))),
        keyBuilder: (req) => {
          const ip = String(req.ip || req.socket?.remoteAddress || "unknown").trim().slice(0, 96);
          const email =
            typeof req.body === "object" &&
            req.body !== null &&
            typeof (req.body as { email?: unknown }).email === "string"
              ? (req.body as { email: string }).email.trim().toLowerCase().slice(0, 120)
              : "";
          return `mcp:auth_login:${ip}:${email}`;
        },
        onRateLimited: (_req, key) => {
          logEvent("warn", "mcp.oauth_authorize_rate_limited", {
            bucket: key.split(":").slice(0, 2).join(":"),
          });
        },
      })
    : null;

  const protectedResourceMetadata = () => ({
    resource: `${config.publicOrigin}/mcp`,
    authorization_servers: [config.publicOrigin],
    scopes_supported: getSupportedScopesForConfig(config),
    bearer_methods_supported: ["header"],
  });

  app.get("/.well-known/oauth-protected-resource", (_req, res) => {
    res.json(protectedResourceMetadata());
  });
  app.get("/.well-known/oauth-protected-resource/mcp", (_req, res) => {
    res.json(protectedResourceMetadata());
  });
  app.get("/.well-known/oauth-protected-resource/v1/mcp", (_req, res) => {
    res.json(protectedResourceMetadata());
  });

  app.get("/.well-known/oauth-authorization-server", (_req, res) => {
    res.json({
      issuer: config.publicOrigin,
      authorization_endpoint: `${config.publicOrigin}/oauth/authorize`,
      token_endpoint: `${config.publicOrigin}/oauth/token`,
      registration_endpoint: `${config.publicOrigin}/oauth/register`,
      revocation_endpoint: `${config.publicOrigin}/oauth/revoke`,
      scopes_supported: getSupportedScopesForConfig(config),
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      code_challenge_methods_supported: ["S256"],
    });
  });

  // RFC 7591 Dynamic Client Registration
  app.post("/oauth/register", async (req, res) => {
    const parsed = dcrRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "invalid_client_metadata",
        error_description: "Invalid dynamic client registration payload.",
        details: parsed.error.flatten(),
      });
      return;
    }

    const badRedirect = parsed.data.redirect_uris.find(
      (u) => !isAllowedRedirectUri(u, config.allowedRedirectUris),
    );
    if (badRedirect) {
      logEvent("warn", "mcp.oauth_dcr_rejected_redirect", { redirectUri: badRedirect });
      res.status(400).json({
        error: "invalid_redirect_uri",
        error_description: "Redirect URI must be an approved HTTPS callback (e.g. vertexaisearch.google.com) or RFC 8252 loopback URL.",
      });
      return;
    }

    const grantTypes = parsed.data.grant_types ?? ["authorization_code", "refresh_token"];
    if (grantTypes.some((g) => g !== "authorization_code" && g !== "refresh_token")) {
      res.status(400).json({
        error: "invalid_client_metadata",
        error_description: "Only authorization_code and refresh_token grant types are supported.",
      });
      return;
    }

    const scopeCheck = resolveAllowedScopes(parsed.data.scope, config);
    if (!scopeCheck.ok) {
      res.status(400).json({
        error: "invalid_scope",
        error_description: `Requested scope(s) [${scopeCheck.rejectedScopes.join(", ")}] are prohibited under profile '${config.clientProfile}' (writeToolsEnabled=${String(config.writeToolsEnabled)}).`,
      });
      return;
    }

    const authMethod = parsed.data.token_endpoint_auth_method ?? "none";
    const clientSecret = authMethod === "none" ? undefined : generateOpaqueOAuthSecret(32);

    const record = await oauthRepo.registerClient({
      ...(clientSecret ? { clientSecret } : {}),
      clientName: parsed.data.client_name ?? "Gemini / CLI MCP Client",
      redirectUris: parsed.data.redirect_uris,
      grantTypes,
      allowedScopes: scopeCheck.scopes,
      clientProfile: config.clientProfile,
      isDynamic: true,
    });

    logEvent("info", "mcp.oauth_dcr_registered", {
      clientId: record.clientId,
      clientProfile: record.clientProfile,
      allowedScopes: record.allowedScopes,
    });

    res.status(201).json({
      client_id: record.clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      client_name: record.clientName,
      redirect_uris: record.redirectUris,
      grant_types: record.grantTypes,
      token_endpoint_auth_method: authMethod,
      scope: record.allowedScopes.join(" "),
      client_profile: record.clientProfile,
    });
  });

  app.get("/oauth/authorize", async (req, res) => {
    const clientId = String(req.query.client_id ?? "").trim();
    const redirectUri = String(req.query.redirect_uri ?? "").trim();
    const responseType = String(req.query.response_type ?? "").trim();
    const codeChallenge = String(req.query.code_challenge ?? "").trim();
    const codeChallengeMethod = String(req.query.code_challenge_method ?? "").trim();
    const rawScope = typeof req.query.scope === "string" ? req.query.scope : "";
    const state = String(req.query.state ?? "");

    const client = clientId ? await oauthRepo.getClient(clientId) : null;
    if (!client) {
      res.status(400).json({ error: "invalid_client", error_description: "Unknown client_id." });
      return;
    }
    if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
      res.status(400).json({ error: "invalid_redirect_uri", error_description: "Unregistered redirect_uri." });
      return;
    }
    if (responseType !== "code") {
      res.status(400).json({ error: "unsupported_response_type", error_description: "Only response_type=code is supported." });
      return;
    }
    if (codeChallengeMethod !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
      res.status(400).json({
        error: "invalid_request",
        error_description: "OAuth 2.1 requires PKCE code_challenge_method=S256 with valid challenge.",
      });
      return;
    }
    const resourceCheck = validateGatewayResource(req.query.resource, config);
    if (!resourceCheck.ok) {
      res.status(400).json({
        error: "invalid_target",
        error_description: resourceCheck.description,
      });
      return;
    }
    const scopeCheck = resolveAllowedScopes(rawScope, config, client.allowedScopes);
    if (!scopeCheck.ok) {
      res.status(400).json({
        error: "invalid_scope",
        error_description: `Scope(s) [${scopeCheck.rejectedScopes.join(", ")}] denied by MCP security policy.`,
      });
      return;
    }

    const csrfToken = randomBytes(24).toString("base64url");
    const isHttps = config.publicOrigin.startsWith("https://");
    res.setHeader(
      "Set-Cookie",
      `${CSRF_COOKIE_NAME}=${csrfToken}; HttpOnly; SameSite=Lax; Path=/oauth/authorize${isHttps ? "; Secure" : ""}`,
    );
    let formActionDirective = "form-action 'self'";
    try {
      const redirectOrigin = new URL(redirectUri).origin;
      if (redirectOrigin && redirectOrigin !== "null" && /^https?:\/\/[^\s;,'"]+$/.test(redirectOrigin)) {
        formActionDirective = `form-action 'self' ${redirectOrigin}`;
      }
    } catch {
      // Keep strict 'self' fallback if redirectUri has no HTTP(S) origin
    }
    res.setHeader(
      "Content-Security-Policy",
      `default-src 'none'; style-src 'unsafe-inline'; ${formActionDirective}; frame-ancestors 'none'; base-uri 'none'`,
    );
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.status(200).send(
      buildConsentHtml({
        clientName: client.clientName,
        clientId: client.clientId,
        redirectUri,
        state,
        codeChallenge,
        scopes: scopeCheck.scopes,
        resource: resourceCheck.resource ?? `${config.publicOrigin}/mcp`,
        csrfToken,
      }),
    );
  });

  app.post(
    "/oauth/authorize",
    ...(authorizeLoginLimiter ? [authorizeLoginLimiter] : []),
    async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const clientId = String(body.client_id ?? "").trim();
    const redirectUri = String(body.redirect_uri ?? "").trim();
    const state = String(body.state ?? "");
    const codeChallenge = String(body.code_challenge ?? "").trim();
    const codeChallengeMethod = String(body.code_challenge_method ?? "").trim();
    const rawScope = typeof body.scope === "string" ? body.scope : "";
    const email = String(body.email ?? "").trim();
    const password = String(body.password ?? "");
    const tenantId = String(body.tenantId ?? "").trim();
    const workspaceId = String(body.workspaceId ?? "").trim();
    const csrfBody = String(body.csrf_token ?? "").trim();
    const csrfCookie = parseCookie(req.headers.cookie, CSRF_COOKIE_NAME) ?? "";

    const client = clientId ? await oauthRepo.getClient(clientId) : null;
    if (!client || !redirectUri || !client.redirectUris.includes(redirectUri)) {
      res.status(400).json({ error: "invalid_request", error_description: "Invalid client_id or redirect_uri." });
      return;
    }
    if (codeChallengeMethod !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
      res.status(400).json({ error: "invalid_request", error_description: "PKCE S256 challenge required." });
      return;
    }
    if (!csrfBody || !csrfCookie || !constantTimeStringEqual(csrfBody, csrfCookie)) {
      res.status(403).json({ error: "invalid_request", error_description: "Missing or invalid OAuth consent CSRF token." });
      return;
    }

    const resourceCheck = validateGatewayResource(body.resource, config);
    if (!resourceCheck.ok) {
      res.status(400).json({
        error: "invalid_target",
        error_description: resourceCheck.description,
      });
      return;
    }

    const scopeCheck = resolveAllowedScopes(rawScope, config, client.allowedScopes);
    if (!scopeCheck.ok) {
      res.status(400).json({
        error: "invalid_scope",
        error_description: `Scope(s) [${scopeCheck.rejectedScopes.join(", ")}] denied by MCP security policy.`,
      });
      return;
    }

    if (!email || !password || !UUID_RE.test(tenantId) || !UUID_RE.test(workspaceId)) {
      res.status(400).json({
        error: "invalid_request",
        error_description: "Valid email, password, tenantId UUID, and workspaceId UUID are required.",
      });
      return;
    }

    try {
      const session = await authenticateUserWithPassword({
        db,
        email,
        password,
        tenantId,
        workspaceId,
      });

      const decision = evaluatePolicyDecision({
        actor: session.actor,
        resourceTenantId: session.actor.tenantId,
        resourceWorkspaceId: session.actor.workspaceId,
        resource: "document",
        action: "read",
        source: "manual",
        ...(session.actor.workspaceVisibility ? { workspaceVisibility: session.actor.workspaceVisibility } : {}),
      });
      if (!decision.allowed) {
        res.status(403).json({
          error: "access_denied",
          error_description: decision.reason,
        });
        return;
      }

      const code = await oauthRepo.issueAuthCode({
        clientId: client.clientId,
        userId: session.actor.userId,
        tenantId: session.actor.tenantId,
        workspaceId: session.actor.workspaceId,
        role: session.actor.role,
        redirectUri,
        codeChallenge,
        scopes: scopeCheck.scopes,
        resource: resourceCheck.resource,
      });

      await pgRepo.recordAudit(session.actor, {
        tenantId: session.actor.tenantId,
        workspaceId: session.actor.workspaceId,
        actorId: session.actor.userId,
        actorRole: session.actor.role,
        source: "manual",
        action: "mcp.oauth_authorized",
        outcome: "success",
        targetType: "mcp_client",
        summary: `Authorized MCP client '${client.clientName}' with scopes [${scopeCheck.scopes.join(", ")}].`,
        metadata: {
          clientId: client.clientId,
          scopes: scopeCheck.scopes,
        },
      });

      const isHttps = config.publicOrigin.startsWith("https://");
      res.setHeader(
        "Set-Cookie",
        `${CSRF_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/oauth/authorize; Max-Age=0${isHttps ? "; Secure" : ""}`,
      );
      const target = new URL(redirectUri);
      target.searchParams.set("code", code);
      if (state) target.searchParams.set("state", state);
      res.redirect(302, target.toString());
    } catch (err) {
      if (err instanceof AuthenticationError) {
        res.status(err.statusCode).json({ error: "access_denied", error_description: err.message });
        return;
      }
      logEvent("error", "mcp.oauth_authorize_error", {
        error: redactAuditValue(err instanceof Error ? err.message : String(err)),
      });
      res.status(500).json({ error: "server_error", error_description: "Authorization failed." });
    }
  });

  app.post("/oauth/token", async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const basic = parseBasicClientCredentials(req);
    const clientId = (basic.clientId ?? String(body.client_id ?? "")).trim();
    const clientSecret = basic.clientSecret ?? (typeof body.client_secret === "string" ? body.client_secret : undefined);
    const grantType = String(body.grant_type ?? "").trim();

    const client = clientId ? await oauthRepo.getClient(clientId) : null;
    if (!client || !oauthRepo.verifyClientSecret(client, clientSecret)) {
      res.status(401).json({ error: "invalid_client", error_description: "Invalid client credentials." });
      return;
    }

    const tokenResourceCheck = validateGatewayResource(body.resource, config);
    if (!tokenResourceCheck.ok) {
      res.status(400).json({
        error: "invalid_target",
        error_description: tokenResourceCheck.description,
      });
      return;
    }

    if (grantType === "authorization_code") {
      const codeRaw = String(body.code ?? "").trim();
      const redirectUri = String(body.redirect_uri ?? "").trim();
      const codeVerifier = String(body.code_verifier ?? "").trim();
      if (!codeRaw || !redirectUri || !codeVerifier) {
        res.status(400).json({ error: "invalid_request", error_description: "Missing code, redirect_uri, or code_verifier." });
        return;
      }

      const authCode = await oauthRepo.consumeAuthCode(codeRaw);
      if (!authCode) {
        res.status(400).json({ error: "invalid_grant", error_description: "Authorization code is invalid, expired, or already used." });
        return;
      }
      if (authCode.clientId !== client.clientId || authCode.redirectUri !== redirectUri) {
        res.status(400).json({ error: "invalid_grant", error_description: "Authorization code client or redirect_uri mismatch." });
        return;
      }
      if (!verifyPkceS256(codeVerifier, authCode.codeChallenge)) {
        res.status(400).json({ error: "invalid_grant", error_description: "PKCE S256 code_verifier check failed." });
        return;
      }

      if (tokenResourceCheck.resource && authCode.resource) {
        const grantedNorm = normalizeResourceUri(authCode.resource);
        if (grantedNorm && grantedNorm !== tokenResourceCheck.resource) {
          res.status(400).json({
            error: "invalid_target",
            error_description: "Requested token resource does not match authorization grant resource.",
          });
          return;
        }
      }

      const scopeCheck = resolveAllowedScopes(authCode.scopes, config, client.allowedScopes);
      if (!scopeCheck.ok) {
        res.status(400).json({ error: "invalid_scope", error_description: "Requested grant scopes violate active MCP policy." });
        return;
      }

      if (authCode.userStatus !== "active") {
        res.status(400).json({ error: "invalid_grant", error_description: "User account is not active." });
        return;
      }

      const issued = await oauthRepo.issueTokenPair({
        clientId: client.clientId,
        userId: authCode.userId,
        tenantId: authCode.tenantId,
        workspaceId: authCode.workspaceId,
        role: authCode.role,
        tokenVersion: authCode.liveTokenVersion,
        scopes: scopeCheck.scopes,
        resource: tokenResourceCheck.resource ?? authCode.resource,
        accessTtlSeconds: config.accessTokenTtlSeconds,
        refreshTtlSeconds: config.refreshTokenTtlSeconds,
      });

      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Pragma", "no-cache");
      res.status(200).json({
        access_token: issued.accessToken,
        token_type: "Bearer",
        expires_in: issued.expiresIn,
        refresh_token: issued.refreshToken,
        scope: scopeCheck.scopes.join(" "),
      });
      return;
    }

    if (grantType === "refresh_token") {
      const refreshRaw = String(body.refresh_token ?? "").trim();
      if (!refreshRaw) {
        res.status(400).json({ error: "invalid_request", error_description: "Missing refresh_token." });
        return;
      }
      const rotated = await oauthRepo.rotateRefreshToken({
        rawRefreshToken: refreshRaw,
        clientId: client.clientId,
        accessTtlSeconds: config.accessTokenTtlSeconds,
        refreshTtlSeconds: config.refreshTokenTtlSeconds,
      });
      if (!rotated.ok) {
        if (rotated.reason === "replay_family_revoked") {
          logEvent("warn", "mcp.oauth_refresh_replay_detected", { clientId: client.clientId });
        }
        res.status(400).json({
          error: "invalid_grant",
          error_description:
            rotated.reason === "replay_family_revoked"
              ? "Refresh token reuse detected; token family has been revoked."
              : "Refresh token is invalid, expired, or revoked.",
        });
        return;
      }

      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Pragma", "no-cache");
      res.status(200).json({
        access_token: rotated.tokens.accessToken,
        token_type: "Bearer",
        expires_in: rotated.tokens.expiresIn,
        refresh_token: rotated.tokens.refreshToken,
        scope: rotated.scopes.join(" "),
      });
      return;
    }

    res.status(400).json({ error: "unsupported_grant_type", error_description: "Unsupported grant_type." });
  });

  app.post("/oauth/revoke", async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const basic = parseBasicClientCredentials(req);
    const clientId = (basic.clientId ?? String(body.client_id ?? "")).trim();
    const clientSecret = basic.clientSecret ?? (typeof body.client_secret === "string" ? body.client_secret : undefined);

    if (clientId) {
      const client = await oauthRepo.getClient(clientId);
      if (
        !client ||
        !oauthRepo.verifyClientSecret(client, clientSecret) ||
        (!client.clientSecretSha256 && Boolean(clientSecret))
      ) {
        res.status(401).json({ error: "invalid_client" });
        return;
      }
    } else if (clientSecret) {
      res.status(401).json({ error: "invalid_client" });
      return;
    }

    const token = String(body.token ?? "").trim();
    const outcome = await oauthRepo.revokeToken(token);
    logEvent("info", "mcp.oauth_token_revoked", { revokedCount: outcome.revokedCount });
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ ok: true, revokedCount: outcome.revokedCount });
  });
}
