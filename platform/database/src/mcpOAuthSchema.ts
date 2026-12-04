import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { WorkspaceRole } from "@ai-office-suite/shared-contracts";
import type { PgDatabaseAdapter } from "./adapter.ts";
import { DatabaseConflictError } from "./documentRepository.ts";
import { withTenantTransaction } from "./schema.ts";

export const MCP_OAUTH_SCHEMA_VERSION = "2026.11.v1.0-mcp-oauth";
const MCP_OAUTH_SCHEMA_LOCK_KEY = 84102005;

export type McpClientProfile = "read_only_pilot" | "propose_only";

export const MCP_OAUTH_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
  client_id           TEXT PRIMARY KEY,
  client_secret_sha256 CHAR(64) NULL,
  client_name         TEXT NOT NULL,
  redirect_uris       JSONB NOT NULL,
  grant_types         JSONB NOT NULL,
  allowed_scopes      JSONB NOT NULL,
  client_profile      TEXT NOT NULL CHECK (client_profile IN ('read_only_pilot', 'propose_only')),
  is_dynamic          BOOLEAN NOT NULL DEFAULT true,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mcp_oauth_auth_codes (
  code_sha256           CHAR(64) PRIMARY KEY,
  client_id             TEXT NOT NULL REFERENCES mcp_oauth_clients(client_id) ON DELETE CASCADE,
  user_id               UUID NOT NULL REFERENCES users(user_id),
  tenant_id             UUID NOT NULL REFERENCES organizations(tenant_id),
  workspace_id          UUID NOT NULL,
  role                  TEXT NOT NULL,
  redirect_uri          TEXT NOT NULL,
  code_challenge        TEXT NOT NULL,
  code_challenge_method TEXT NOT NULL CHECK (code_challenge_method = 'S256'),
  scopes                JSONB NOT NULL,
  resource              TEXT NULL,
  expires_at            TIMESTAMPTZ NOT NULL,
  consumed_at           TIMESTAMPTZ NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mcp_oauth_auth_codes_expires_idx ON mcp_oauth_auth_codes (expires_at);

CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
  token_id      UUID PRIMARY KEY,
  family_id     UUID NOT NULL,
  token_type    TEXT NOT NULL CHECK (token_type IN ('access', 'refresh')),
  token_sha256  CHAR(64) NOT NULL UNIQUE,
  client_id     TEXT NOT NULL REFERENCES mcp_oauth_clients(client_id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(user_id),
  tenant_id     UUID NOT NULL REFERENCES organizations(tenant_id),
  workspace_id  UUID NOT NULL,
  role          TEXT NOT NULL,
  token_version INTEGER NOT NULL,
  scopes        JSONB NOT NULL,
  resource      TEXT NULL,
  expires_at    TIMESTAMPTZ NOT NULL,
  rotated_at    TIMESTAMPTZ NULL,
  revoked_at    TIMESTAMPTZ NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mcp_oauth_tokens_family_idx ON mcp_oauth_tokens (family_id);
CREATE INDEX IF NOT EXISTS mcp_oauth_tokens_expires_idx ON mcp_oauth_tokens (expires_at);
CREATE INDEX IF NOT EXISTS mcp_oauth_tokens_user_idx ON mcp_oauth_tokens (user_id, tenant_id);

CREATE TABLE IF NOT EXISTS mcp_external_servers (
  connector_id  TEXT PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES organizations(tenant_id) ON DELETE CASCADE,
  workspace_id  UUID NOT NULL,
  name          TEXT NOT NULL,
  endpoint_url  TEXT NOT NULL,
  transport     TEXT NOT NULL CHECK (transport IN ('streamable_http', 'stdio_disabled')),
  enabled       BOOLEAN NOT NULL DEFAULT false,
  auth_mode     TEXT NOT NULL CHECK (auth_mode IN ('none', 'bearer_secret_ref', 'oauth2_pkce')),
  created_by    UUID NOT NULL REFERENCES users(user_id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mcp_external_servers_tenant_ws_idx ON mcp_external_servers (tenant_id, workspace_id);

REVOKE ALL ON TABLE mcp_oauth_clients, mcp_oauth_auth_codes, mcp_oauth_tokens, mcp_external_servers FROM app_runtime;

CREATE OR REPLACE FUNCTION mcp_oauth_upsert_client(
  p_client_id TEXT,
  p_client_secret_sha256 TEXT,
  p_client_name TEXT,
  p_redirect_uris JSONB,
  p_grant_types JSONB,
  p_allowed_scopes JSONB,
  p_client_profile TEXT,
  p_is_dynamic BOOLEAN
)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO public.mcp_oauth_clients (
    client_id, client_secret_sha256, client_name, redirect_uris,
    grant_types, allowed_scopes, client_profile, is_dynamic
  )
  VALUES (
    p_client_id, p_client_secret_sha256, p_client_name, p_redirect_uris,
    p_grant_types, p_allowed_scopes, p_client_profile, p_is_dynamic
  )
  ON CONFLICT (client_id) DO UPDATE
  SET
    client_name = EXCLUDED.client_name,
    redirect_uris = EXCLUDED.redirect_uris,
    grant_types = EXCLUDED.grant_types,
    allowed_scopes = EXCLUDED.allowed_scopes,
    client_profile = EXCLUDED.client_profile;
$$;

REVOKE ALL ON FUNCTION mcp_oauth_upsert_client(TEXT, TEXT, TEXT, JSONB, JSONB, JSONB, TEXT, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mcp_oauth_upsert_client(TEXT, TEXT, TEXT, JSONB, JSONB, JSONB, TEXT, BOOLEAN) TO app_runtime;

CREATE OR REPLACE FUNCTION mcp_oauth_get_client(p_client_id TEXT)
RETURNS TABLE (
  client_id TEXT,
  client_secret_sha256 TEXT,
  client_name TEXT,
  redirect_uris JSONB,
  grant_types JSONB,
  allowed_scopes JSONB,
  client_profile TEXT,
  is_dynamic BOOLEAN
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    c.client_id,
    c.client_secret_sha256::text,
    c.client_name,
    c.redirect_uris,
    c.grant_types,
    c.allowed_scopes,
    c.client_profile,
    c.is_dynamic
  FROM public.mcp_oauth_clients c
  WHERE c.client_id = p_client_id
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION mcp_oauth_get_client(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mcp_oauth_get_client(TEXT) TO app_runtime;

CREATE OR REPLACE FUNCTION mcp_oauth_create_auth_code(
  p_code_sha256 TEXT,
  p_client_id TEXT,
  p_user_id UUID,
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_role TEXT,
  p_redirect_uri TEXT,
  p_code_challenge TEXT,
  p_scopes JSONB,
  p_resource TEXT,
  p_ttl_seconds INTEGER
)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH pruned AS (
    DELETE FROM public.mcp_oauth_auth_codes WHERE expires_at <= clock_timestamp()
  )
  INSERT INTO public.mcp_oauth_auth_codes (
    code_sha256, client_id, user_id, tenant_id, workspace_id, role,
    redirect_uri, code_challenge, code_challenge_method, scopes, resource, expires_at
  )
  VALUES (
    p_code_sha256, p_client_id, p_user_id, p_tenant_id, p_workspace_id, p_role,
    p_redirect_uri, p_code_challenge, 'S256', p_scopes, p_resource,
    clock_timestamp() + (GREATEST(30, LEAST(600, COALESCE(p_ttl_seconds, 300))) * interval '1 second')
  );
$$;

REVOKE ALL ON FUNCTION mcp_oauth_create_auth_code(TEXT, TEXT, UUID, UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mcp_oauth_create_auth_code(TEXT, TEXT, UUID, UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, INTEGER) TO app_runtime;

DROP FUNCTION IF EXISTS mcp_oauth_consume_auth_code(TEXT);
CREATE OR REPLACE FUNCTION mcp_oauth_consume_auth_code(p_code_sha256 TEXT)
RETURNS TABLE (
  client_id TEXT,
  user_id UUID,
  tenant_id UUID,
  workspace_id UUID,
  role TEXT,
  redirect_uri TEXT,
  code_challenge TEXT,
  code_challenge_method TEXT,
  scopes JSONB,
  resource TEXT,
  user_status TEXT,
  live_token_version INTEGER
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH consumed AS (
    UPDATE public.mcp_oauth_auth_codes c
    SET consumed_at = clock_timestamp()
    WHERE c.code_sha256 = p_code_sha256
      AND c.consumed_at IS NULL
      AND c.expires_at > clock_timestamp()
    RETURNING
      c.client_id,
      c.user_id,
      c.tenant_id,
      c.workspace_id,
      c.role,
      c.redirect_uri,
      c.code_challenge,
      c.code_challenge_method,
      c.scopes,
      c.resource
  )
  SELECT
    cs.client_id,
    cs.user_id,
    cs.tenant_id,
    cs.workspace_id,
    cs.role,
    cs.redirect_uri,
    cs.code_challenge,
    cs.code_challenge_method,
    cs.scopes,
    cs.resource,
    u.status AS user_status,
    u.token_version AS live_token_version
  FROM consumed cs
  JOIN public.users u ON u.user_id = cs.user_id;
$$;

REVOKE ALL ON FUNCTION mcp_oauth_consume_auth_code(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mcp_oauth_consume_auth_code(TEXT) TO app_runtime;

CREATE OR REPLACE FUNCTION mcp_oauth_store_token(
  p_token_id UUID,
  p_family_id UUID,
  p_token_type TEXT,
  p_token_sha256 TEXT,
  p_client_id TEXT,
  p_user_id UUID,
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_role TEXT,
  p_token_version INTEGER,
  p_scopes JSONB,
  p_resource TEXT,
  p_ttl_seconds INTEGER
)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO public.mcp_oauth_tokens (
    token_id, family_id, token_type, token_sha256, client_id,
    user_id, tenant_id, workspace_id, role, token_version,
    scopes, resource, expires_at
  )
  VALUES (
    p_token_id, p_family_id, p_token_type, p_token_sha256, p_client_id,
    p_user_id, p_tenant_id, p_workspace_id, p_role, p_token_version,
    p_scopes, p_resource,
    clock_timestamp() + (GREATEST(60, LEAST(2592000, COALESCE(p_ttl_seconds, 1800))) * interval '1 second')
  );
$$;

REVOKE ALL ON FUNCTION mcp_oauth_store_token(UUID, UUID, TEXT, TEXT, TEXT, UUID, UUID, UUID, TEXT, INTEGER, JSONB, TEXT, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mcp_oauth_store_token(UUID, UUID, TEXT, TEXT, TEXT, UUID, UUID, UUID, TEXT, INTEGER, JSONB, TEXT, INTEGER) TO app_runtime;

CREATE OR REPLACE FUNCTION mcp_oauth_lookup_token(p_token_sha256 TEXT)
RETURNS TABLE (
  token_id UUID,
  family_id UUID,
  token_type TEXT,
  client_id TEXT,
  user_id UUID,
  tenant_id UUID,
  workspace_id UUID,
  role TEXT,
  token_version INTEGER,
  scopes JSONB,
  resource TEXT,
  expires_at TIMESTAMPTZ,
  rotated_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  expired BOOLEAN,
  user_status TEXT,
  live_token_version INTEGER
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    t.token_id,
    t.family_id,
    t.token_type,
    t.client_id,
    t.user_id,
    t.tenant_id,
    t.workspace_id,
    t.role,
    t.token_version,
    t.scopes,
    t.resource,
    t.expires_at,
    t.rotated_at,
    t.revoked_at,
    (t.expires_at <= clock_timestamp()) AS expired,
    u.status AS user_status,
    u.token_version AS live_token_version
  FROM public.mcp_oauth_tokens t
  JOIN public.users u ON u.user_id = t.user_id
  WHERE t.token_sha256 = p_token_sha256
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION mcp_oauth_lookup_token(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mcp_oauth_lookup_token(TEXT) TO app_runtime;

CREATE OR REPLACE FUNCTION mcp_oauth_consume_refresh_token(p_token_sha256 TEXT)
RETURNS TABLE (
  token_id UUID,
  family_id UUID,
  client_id TEXT,
  user_id UUID,
  tenant_id UUID,
  workspace_id UUID,
  role TEXT,
  token_version INTEGER,
  scopes JSONB,
  resource TEXT,
  user_status TEXT,
  live_token_version INTEGER
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH updated AS (
    UPDATE public.mcp_oauth_tokens t
    SET rotated_at = clock_timestamp()
    WHERE t.token_sha256 = p_token_sha256
      AND t.token_type = 'refresh'
      AND t.rotated_at IS NULL
      AND t.revoked_at IS NULL
      AND t.expires_at > clock_timestamp()
    RETURNING
      t.token_id, t.family_id, t.client_id, t.user_id, t.tenant_id,
      t.workspace_id, t.role, t.token_version, t.scopes, t.resource
  )
  SELECT
    up.token_id,
    up.family_id,
    up.client_id,
    up.user_id,
    up.tenant_id,
    up.workspace_id,
    up.role,
    up.token_version,
    up.scopes,
    up.resource,
    u.status AS user_status,
    u.token_version AS live_token_version
  FROM updated up
  JOIN public.users u ON u.user_id = up.user_id;
$$;

REVOKE ALL ON FUNCTION mcp_oauth_consume_refresh_token(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mcp_oauth_consume_refresh_token(TEXT) TO app_runtime;

CREATE OR REPLACE FUNCTION mcp_oauth_revoke_token_by_hash(p_token_sha256 TEXT)
RETURNS TABLE (
  revoked_count INTEGER,
  family_id UUID,
  token_type TEXT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH target AS (
    SELECT t.family_id, t.token_type
    FROM public.mcp_oauth_tokens t
    WHERE t.token_sha256 = p_token_sha256
    LIMIT 1
  ),
  rev AS (
    UPDATE public.mcp_oauth_tokens t
    SET revoked_at = COALESCE(t.revoked_at, clock_timestamp())
    FROM target tg
    WHERE t.token_sha256 = p_token_sha256
       OR (tg.token_type = 'refresh' AND t.family_id = tg.family_id)
    RETURNING t.token_id
  )
  SELECT
    (SELECT COUNT(*)::INTEGER FROM rev) AS revoked_count,
    (SELECT family_id FROM target) AS family_id,
    (SELECT token_type FROM target) AS token_type;
$$;

REVOKE ALL ON FUNCTION mcp_oauth_revoke_token_by_hash(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mcp_oauth_revoke_token_by_hash(TEXT) TO app_runtime;

CREATE OR REPLACE FUNCTION mcp_oauth_revoke_family(p_family_id UUID)
RETURNS INTEGER
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH rev AS (
    UPDATE public.mcp_oauth_tokens
    SET revoked_at = COALESCE(revoked_at, clock_timestamp())
    WHERE family_id = p_family_id
    RETURNING token_id
  )
  SELECT COUNT(*)::INTEGER FROM rev;
$$;

REVOKE ALL ON FUNCTION mcp_oauth_revoke_family(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mcp_oauth_revoke_family(UUID) TO app_runtime;

CREATE OR REPLACE FUNCTION mcp_oauth_revoke_user_tokens(p_user_id UUID)
RETURNS INTEGER
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH rev AS (
    UPDATE public.mcp_oauth_tokens
    SET revoked_at = COALESCE(revoked_at, clock_timestamp())
    WHERE user_id = p_user_id
    RETURNING token_id
  )
  SELECT COUNT(*)::INTEGER FROM rev;
$$;

REVOKE ALL ON FUNCTION mcp_oauth_revoke_user_tokens(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mcp_oauth_revoke_user_tokens(UUID) TO app_runtime;

CREATE OR REPLACE FUNCTION mcp_upsert_external_server(
  p_connector_id TEXT,
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_name TEXT,
  p_endpoint_url TEXT,
  p_transport TEXT,
  p_enabled BOOLEAN,
  p_auth_mode TEXT,
  p_created_by UUID
)
RETURNS TABLE (
  connector_id TEXT,
  tenant_id UUID,
  workspace_id UUID,
  name TEXT,
  endpoint_url TEXT,
  transport TEXT,
  enabled BOOLEAN,
  auth_mode TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF NULLIF(current_setting('app.current_tenant_id', true), '')::uuid IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  INSERT INTO public.mcp_external_servers (
    connector_id, tenant_id, workspace_id, name, endpoint_url,
    transport, enabled, auth_mode, created_by
  )
  VALUES (
    p_connector_id, p_tenant_id, p_workspace_id, p_name, p_endpoint_url,
    p_transport, COALESCE(p_enabled, false), p_auth_mode, p_created_by
  )
  ON CONFLICT (connector_id) DO UPDATE
  SET
    name = EXCLUDED.name,
    endpoint_url = EXCLUDED.endpoint_url,
    transport = EXCLUDED.transport,
    enabled = EXCLUDED.enabled,
    auth_mode = EXCLUDED.auth_mode,
    updated_at = clock_timestamp()
  WHERE public.mcp_external_servers.tenant_id = EXCLUDED.tenant_id
    AND public.mcp_external_servers.workspace_id = EXCLUDED.workspace_id
  RETURNING
    public.mcp_external_servers.connector_id,
    public.mcp_external_servers.tenant_id,
    public.mcp_external_servers.workspace_id,
    public.mcp_external_servers.name,
    public.mcp_external_servers.endpoint_url,
    public.mcp_external_servers.transport,
    public.mcp_external_servers.enabled,
    public.mcp_external_servers.auth_mode,
    public.mcp_external_servers.created_by,
    public.mcp_external_servers.created_at,
    public.mcp_external_servers.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION mcp_upsert_external_server(TEXT, UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mcp_upsert_external_server(TEXT, UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, UUID) TO app_runtime;

CREATE OR REPLACE FUNCTION mcp_list_external_servers(
  p_tenant_id UUID,
  p_workspace_id UUID
)
RETURNS TABLE (
  connector_id TEXT,
  tenant_id UUID,
  workspace_id UUID,
  name TEXT,
  endpoint_url TEXT,
  transport TEXT,
  enabled BOOLEAN,
  auth_mode TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF NULLIF(current_setting('app.current_tenant_id', true), '')::uuid IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    s.connector_id,
    s.tenant_id,
    s.workspace_id,
    s.name,
    s.endpoint_url,
    s.transport,
    s.enabled,
    s.auth_mode,
    s.created_by,
    s.created_at,
    s.updated_at
  FROM public.mcp_external_servers s
  WHERE s.tenant_id = p_tenant_id
    AND s.workspace_id = p_workspace_id
  ORDER BY s.created_at DESC, s.connector_id ASC;
END;
$$;

REVOKE ALL ON FUNCTION mcp_list_external_servers(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mcp_list_external_servers(UUID, UUID) TO app_runtime;

CREATE OR REPLACE FUNCTION mcp_delete_external_server(
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_connector_id TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deleted INTEGER;
BEGIN
  IF NULLIF(current_setting('app.current_tenant_id', true), '')::uuid IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH' USING ERRCODE = '42501';
  END IF;

  WITH deleted AS (
    DELETE FROM public.mcp_external_servers s
    WHERE s.connector_id = p_connector_id
      AND s.tenant_id = p_tenant_id
      AND s.workspace_id = p_workspace_id
    RETURNING s.connector_id
  )
  SELECT COUNT(*)::INTEGER INTO v_deleted FROM deleted;
  RETURN COALESCE(v_deleted, 0);
END;
$$;

REVOKE ALL ON FUNCTION mcp_delete_external_server(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mcp_delete_external_server(UUID, UUID, TEXT) TO app_runtime;
`;

export async function initializeMcpOAuthSchema(
  db: PgDatabaseAdapter,
  options: { force?: boolean } = {},
): Promise<{ applied: boolean; version: string }> {
  return db.withTransaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [MCP_OAUTH_SCHEMA_LOCK_KEY]);
    if (!options.force) {
      const check = await tx.query<{
        version: string;
        tables_present: boolean;
        fn_present: boolean;
      }>(
        `SELECT version,
                (
                  to_regclass('public.mcp_oauth_clients') IS NOT NULL
                  AND to_regclass('public.mcp_oauth_auth_codes') IS NOT NULL
                  AND to_regclass('public.mcp_oauth_tokens') IS NOT NULL
                  AND to_regclass('public.mcp_external_servers') IS NOT NULL
                ) AS tables_present,
                (
                  EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mcp_oauth_upsert_client')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mcp_oauth_consume_refresh_token')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mcp_oauth_revoke_family')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mcp_upsert_external_server' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mcp_list_external_servers' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mcp_delete_external_server' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                ) AS fn_present
         FROM schema_migrations
         WHERE version = $1`,
        [MCP_OAUTH_SCHEMA_VERSION],
      );
      if (check.rows.length > 0 && check.rows[0]?.tables_present && check.rows[0]?.fn_present) {
        return { applied: false, version: MCP_OAUTH_SCHEMA_VERSION };
      }
    }
    await tx.exec(MCP_OAUTH_SCHEMA_SQL);
    await tx.query(
      "INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING",
      [MCP_OAUTH_SCHEMA_VERSION],
    );
    return { applied: true, version: MCP_OAUTH_SCHEMA_VERSION };
  });
}

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function generateOpaqueOAuthSecret(byteLength = 32): string {
  return randomBytes(byteLength).toString("base64url");
}

export function computePkceS256Challenge(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

export function verifyPkceS256(verifier: string, expectedChallenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(expectedChallenge)) return false;
  const computed = computePkceS256Challenge(verifier);
  const a = Buffer.from(computed, "utf8");
  const b = Buffer.from(expectedChallenge, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface McpOAuthClientRecord {
  clientId: string;
  clientSecretSha256: string | null;
  clientName: string;
  redirectUris: string[];
  grantTypes: string[];
  allowedScopes: string[];
  clientProfile: McpClientProfile;
  isDynamic: boolean;
}

export interface McpOAuthCodePayload {
  clientId: string;
  userId: string;
  tenantId: string;
  workspaceId: string;
  role: WorkspaceRole;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  scopes: string[];
  resource: string | null;
}

export interface ConsumedMcpOAuthCodePayload extends McpOAuthCodePayload {
  userStatus: string;
  liveTokenVersion: number;
}

export interface McpAccessTokenVerification {
  tokenId: string;
  familyId: string;
  clientId: string;
  userId: string;
  tenantId: string;
  workspaceId: string;
  role: WorkspaceRole;
  tokenVersion: number;
  scopes: string[];
  resource: string | null;
}

export type McpExternalTransport = "streamable_http" | "stdio_disabled";
export type McpExternalAuthMode = "none" | "bearer_secret_ref" | "oauth2_pkce";

export interface McpExternalServerRecord {
  connectorId: string;
  tenantId: string;
  workspaceId: string;
  name: string;
  endpointUrl: string;
  transport: McpExternalTransport;
  enabled: boolean;
  authMode: McpExternalAuthMode;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

function toIsoTimestamp(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "string") {
    const ms = Date.parse(val);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : val;
  }
  return new Date().toISOString();
}

interface McpExternalServerRow extends Record<string, unknown> {
  connector_id: string;
  tenant_id: string;
  workspace_id: string;
  name: string;
  endpoint_url: string;
  transport: string;
  enabled: boolean;
  auth_mode: string;
  created_by: string;
  created_at: unknown;
  updated_at: unknown;
}

function mapExternalServerRow(row: McpExternalServerRow): McpExternalServerRecord {
  return {
    connectorId: row.connector_id,
    tenantId: row.tenant_id,
    workspaceId: row.workspace_id,
    name: row.name,
    endpointUrl: row.endpoint_url,
    transport: row.transport === "stdio_disabled" ? "stdio_disabled" : "streamable_http",
    enabled: Boolean(row.enabled),
    authMode:
      row.auth_mode === "none" || row.auth_mode === "bearer_secret_ref"
        ? row.auth_mode
        : "oauth2_pkce",
    createdBy: row.created_by,
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

function parseJsonStringArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map((v) => String(v));
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * PostgreSQL-backed OAuth 2.1 client, PKCE authorization code, and rotating token repository.
 * Stores SHA-256 digests only and enforces least privilege via SECURITY DEFINER RPC routines.
 */
export class McpOAuthRepository {
  private readonly db: PgDatabaseAdapter;

  constructor(db: PgDatabaseAdapter) {
    this.db = db;
  }

  async registerClient(params: {
    clientId?: string;
    clientSecret?: string;
    clientName: string;
    redirectUris: string[];
    grantTypes?: string[];
    allowedScopes: string[];
    clientProfile: McpClientProfile;
    isDynamic?: boolean;
  }): Promise<McpOAuthClientRecord> {
    const clientId = params.clientId ?? `mcp_cli_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const clientSecretSha256 = params.clientSecret ? sha256Hex(params.clientSecret) : null;
    const grantTypes = params.grantTypes ?? ["authorization_code", "refresh_token"];

    await this.db.query(
      "SELECT mcp_oauth_upsert_client($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8)",
      [
        clientId,
        clientSecretSha256,
        params.clientName.slice(0, 120),
        JSON.stringify(params.redirectUris),
        JSON.stringify(grantTypes),
        JSON.stringify(params.allowedScopes),
        params.clientProfile,
        params.isDynamic ?? true,
      ],
    );

    return {
      clientId,
      clientSecretSha256,
      clientName: params.clientName.slice(0, 120),
      redirectUris: [...params.redirectUris],
      grantTypes,
      allowedScopes: [...params.allowedScopes],
      clientProfile: params.clientProfile,
      isDynamic: params.isDynamic ?? true,
    };
  }

  async getClient(clientId: string): Promise<McpOAuthClientRecord | null> {
    const res = await this.db.query<{
      client_id: string;
      client_secret_sha256: string | null;
      client_name: string;
      redirect_uris: unknown;
      grant_types: unknown;
      allowed_scopes: unknown;
      client_profile: string;
      is_dynamic: boolean;
    }>("SELECT * FROM mcp_oauth_get_client($1)", [clientId]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      clientId: row.client_id,
      clientSecretSha256: row.client_secret_sha256,
      clientName: row.client_name,
      redirectUris: parseJsonStringArray(row.redirect_uris),
      grantTypes: parseJsonStringArray(row.grant_types),
      allowedScopes: parseJsonStringArray(row.allowed_scopes),
      clientProfile: row.client_profile === "propose_only" ? "propose_only" : "read_only_pilot",
      isDynamic: Boolean(row.is_dynamic),
    };
  }

  verifyClientSecret(client: McpOAuthClientRecord, presentedSecret: string | undefined): boolean {
    if (!client.clientSecretSha256) return true; // public PKCE client
    if (!presentedSecret) return false;
    const candidateHash = Buffer.from(sha256Hex(presentedSecret), "utf8");
    const storedHash = Buffer.from(client.clientSecretSha256, "utf8");
    return candidateHash.length === storedHash.length && timingSafeEqual(candidateHash, storedHash);
  }

  async issueAuthCode(params: Omit<McpOAuthCodePayload, "codeChallengeMethod"> & { ttlSeconds?: number }): Promise<string> {
    const rawCode = generateOpaqueOAuthSecret(32);
    const codeSha256 = sha256Hex(rawCode);
    await this.db.query(
      "SELECT mcp_oauth_create_auth_code($1, $2, $3::uuid, $4::uuid, $5::uuid, $6, $7, $8, $9::jsonb, $10, $11)",
      [
        codeSha256,
        params.clientId,
        params.userId,
        params.tenantId,
        params.workspaceId,
        params.role,
        params.redirectUri,
        params.codeChallenge,
        JSON.stringify(params.scopes),
        params.resource,
        params.ttlSeconds ?? 300,
      ],
    );
    return rawCode;
  }

  async consumeAuthCode(rawCode: string): Promise<ConsumedMcpOAuthCodePayload | null> {
    const codeSha256 = sha256Hex(rawCode);
    const res = await this.db.query<{
      client_id: string;
      user_id: string;
      tenant_id: string;
      workspace_id: string;
      role: string;
      redirect_uri: string;
      code_challenge: string;
      code_challenge_method: string;
      scopes: unknown;
      resource: string | null;
      user_status: string;
      live_token_version: number;
    }>("SELECT * FROM mcp_oauth_consume_auth_code($1)", [codeSha256]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      clientId: row.client_id,
      userId: row.user_id,
      tenantId: row.tenant_id,
      workspaceId: row.workspace_id,
      role: row.role as WorkspaceRole,
      redirectUri: row.redirect_uri,
      codeChallenge: row.code_challenge,
      codeChallengeMethod: "S256",
      scopes: parseJsonStringArray(row.scopes),
      resource: row.resource,
      userStatus: row.user_status,
      liveTokenVersion: Number(row.live_token_version),
    };
  }

  async issueTokenPair(params: {
    familyId?: string;
    clientId: string;
    userId: string;
    tenantId: string;
    workspaceId: string;
    role: WorkspaceRole;
    tokenVersion: number;
    scopes: string[];
    resource: string | null;
    accessTtlSeconds: number;
    refreshTtlSeconds: number;
  }): Promise<{
    familyId: string;
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
  }> {
    const familyId = params.familyId ?? randomUUID();
    const accessToken = generateOpaqueOAuthSecret(32);
    const refreshToken = generateOpaqueOAuthSecret(32);

    await this.db.withTransaction(async (tx) => {
      await tx.query(
        "SELECT mcp_oauth_store_token($1::uuid, $2::uuid, 'access', $3, $4, $5::uuid, $6::uuid, $7::uuid, $8, $9, $10::jsonb, $11, $12)",
        [
          randomUUID(),
          familyId,
          sha256Hex(accessToken),
          params.clientId,
          params.userId,
          params.tenantId,
          params.workspaceId,
          params.role,
          params.tokenVersion,
          JSON.stringify(params.scopes),
          params.resource,
          params.accessTtlSeconds,
        ],
      );
      await tx.query(
        "SELECT mcp_oauth_store_token($1::uuid, $2::uuid, 'refresh', $3, $4, $5::uuid, $6::uuid, $7::uuid, $8, $9, $10::jsonb, $11, $12)",
        [
          randomUUID(),
          familyId,
          sha256Hex(refreshToken),
          params.clientId,
          params.userId,
          params.tenantId,
          params.workspaceId,
          params.role,
          params.tokenVersion,
          JSON.stringify(params.scopes),
          params.resource,
          params.refreshTtlSeconds,
        ],
      );
    });

    return {
      familyId,
      accessToken,
      refreshToken,
      expiresIn: params.accessTtlSeconds,
    };
  }

  async verifyAccessToken(rawAccessToken: string): Promise<McpAccessTokenVerification | null> {
    if (!rawAccessToken || rawAccessToken.length < 16) return null;
    const res = await this.db.query<{
      token_id: string;
      family_id: string;
      token_type: string;
      client_id: string;
      user_id: string;
      tenant_id: string;
      workspace_id: string;
      role: string;
      token_version: number;
      scopes: unknown;
      resource: string | null;
      rotated_at: string | null;
      revoked_at: string | null;
      expired: boolean;
      user_status: string;
      live_token_version: number;
    }>("SELECT * FROM mcp_oauth_lookup_token($1)", [sha256Hex(rawAccessToken)]);

    const row = res.rows[0];
    if (!row) return null;
    if (row.token_type !== "access") return null;
    if (row.expired || row.revoked_at || row.rotated_at) return null;
    if (row.user_status !== "active" || row.live_token_version !== row.token_version) return null;

    return {
      tokenId: row.token_id,
      familyId: row.family_id,
      clientId: row.client_id,
      userId: row.user_id,
      tenantId: row.tenant_id,
      workspaceId: row.workspace_id,
      role: row.role as WorkspaceRole,
      tokenVersion: Number(row.token_version),
      scopes: parseJsonStringArray(row.scopes),
      resource: row.resource,
    };
  }

  async rotateRefreshToken(params: {
    rawRefreshToken: string;
    clientId: string;
    accessTtlSeconds: number;
    refreshTtlSeconds: number;
  }): Promise<
    | { ok: true; tokens: { familyId: string; accessToken: string; refreshToken: string; expiresIn: number }; scopes: string[] }
    | { ok: false; reason: "invalid_or_expired" | "replay_family_revoked" | "client_mismatch" | "user_revoked" }
  > {
    const hash = sha256Hex(params.rawRefreshToken);
    const consumedRes = await this.db.query<{
      token_id: string;
      family_id: string;
      client_id: string;
      user_id: string;
      tenant_id: string;
      workspace_id: string;
      role: string;
      token_version: number;
      scopes: unknown;
      resource: string | null;
      user_status: string;
      live_token_version: number;
    }>("SELECT * FROM mcp_oauth_consume_refresh_token($1)", [hash]);

    const row = consumedRes.rows[0];
    if (!row) {
      // Check whether this refresh token was already rotated/revoked (reuse attack -> revoke entire family!)
      const existingRes = await this.db.query<{
        family_id: string;
        token_type: string;
        rotated_at: string | null;
        revoked_at: string | null;
      }>("SELECT family_id, token_type, rotated_at, revoked_at FROM mcp_oauth_lookup_token($1)", [hash]);
      const existing = existingRes.rows[0];
      if (existing && existing.token_type === "refresh" && (existing.rotated_at || existing.revoked_at)) {
        await this.db.query("SELECT mcp_oauth_revoke_family($1::uuid)", [existing.family_id]);
        return { ok: false, reason: "replay_family_revoked" };
      }
      return { ok: false, reason: "invalid_or_expired" };
    }

    if (row.client_id !== params.clientId) {
      await this.db.query("SELECT mcp_oauth_revoke_family($1::uuid)", [row.family_id]);
      return { ok: false, reason: "client_mismatch" };
    }

    if (row.user_status !== "active" || row.live_token_version !== Number(row.token_version)) {
      await this.db.query("SELECT mcp_oauth_revoke_family($1::uuid)", [row.family_id]);
      return { ok: false, reason: "user_revoked" };
    }

    const scopes = parseJsonStringArray(row.scopes);
    const nextPair = await this.issueTokenPair({
      familyId: row.family_id,
      clientId: row.client_id,
      userId: row.user_id,
      tenantId: row.tenant_id,
      workspaceId: row.workspace_id,
      role: row.role as WorkspaceRole,
      tokenVersion: Number(row.live_token_version),
      scopes,
      resource: row.resource,
      accessTtlSeconds: params.accessTtlSeconds,
      refreshTtlSeconds: params.refreshTtlSeconds,
    });
    return { ok: true, tokens: nextPair, scopes };
  }

  async revokeToken(rawToken: string): Promise<{ revokedCount: number; tokenType: string | null }> {
    if (!rawToken) return { revokedCount: 0, tokenType: null };
    const res = await this.db.query<{ revoked_count: number; token_type: string | null }>(
      "SELECT revoked_count, token_type FROM mcp_oauth_revoke_token_by_hash($1)",
      [sha256Hex(rawToken)],
    );
    return {
      revokedCount: Number(res.rows[0]?.revoked_count ?? 0),
      tokenType: res.rows[0]?.token_type ?? null,
    };
  }

  async listExternalServers(tenantId: string, workspaceId: string): Promise<McpExternalServerRecord[]> {
    return withTenantTransaction(
      this.db,
      tenantId,
      async (tx) => {
        const res = await tx.query<McpExternalServerRow>(
          "SELECT * FROM mcp_list_external_servers($1::uuid, $2::uuid)",
          [tenantId, workspaceId],
        );
        return res.rows.map(mapExternalServerRow);
      },
      workspaceId,
    );
  }

  async upsertExternalServer(params: {
    connectorId?: string;
    tenantId: string;
    workspaceId: string;
    name: string;
    endpointUrl: string;
    transport: McpExternalTransport;
    enabled: boolean;
    authMode: McpExternalAuthMode;
    createdBy: string;
  }): Promise<McpExternalServerRecord> {
    const connectorId =
      params.connectorId?.trim() || `mcp_ext_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    return withTenantTransaction(
      this.db,
      params.tenantId,
      async (tx) => {
        const res = await tx.query<McpExternalServerRow>(
          "SELECT * FROM mcp_upsert_external_server($1, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9::uuid)",
          [
            connectorId,
            params.tenantId,
            params.workspaceId,
            params.name.slice(0, 120),
            params.endpointUrl,
            params.transport,
            params.enabled,
            params.authMode,
            params.createdBy,
          ],
        );
        const row = res.rows[0];
        if (!row) {
          throw new DatabaseConflictError(
            409,
            "CONNECTOR_ID_CONFLICT",
            `External MCP connector '${connectorId}' already exists in another tenant or workspace.`,
          );
        }
        return mapExternalServerRow(row);
      },
      params.workspaceId,
    );
  }

  async deleteExternalServer(
    tenantId: string,
    workspaceId: string,
    connectorId: string,
  ): Promise<boolean> {
    return withTenantTransaction(
      this.db,
      tenantId,
      async (tx) => {
        const res = await tx.query<{ deleted_count: number }>(
          "SELECT mcp_delete_external_server($1::uuid, $2::uuid, $3) AS deleted_count",
          [tenantId, workspaceId, connectorId],
        );
        return Number(res.rows[0]?.deleted_count ?? 0) > 0;
      },
      workspaceId,
    );
  }
}
