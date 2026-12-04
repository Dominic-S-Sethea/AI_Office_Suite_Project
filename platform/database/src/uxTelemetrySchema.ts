import { randomUUID } from "node:crypto";
import type {
  UxTelemetryEventRecord,
  UxTelemetryEventType,
  UxTelemetryLocale,
  UxTelemetryMetadataMap,
  UxTelemetryOutcome,
  UxTelemetryStudioId,
  UxTelemetryViewportBucket,
  WorkspaceRole,
} from "@ai-office-suite/shared-contracts";
import type { PgDatabaseAdapter } from "./adapter.ts";
import { DatabaseConflictError } from "./documentRepository.ts";
import { withTenantTransaction } from "./schema.ts";

export const UX_TELEMETRY_SCHEMA_VERSION = "2026.12.v1-ux-telemetry";
const UX_TELEMETRY_SCHEMA_LOCK_KEY = 84102007;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface UxTelemetryQueryParams {
  tenantId: string;
  workspaceId: string;
  sinceIso?: string;
  studioId?: UxTelemetryStudioId;
  featureArea?: string;
  eventType?: UxTelemetryEventType;
  viewportBucket?: UxTelemetryViewportBucket;
  locale?: UxTelemetryLocale;
  limit?: number;
  offset?: number;
}

export type UxTelemetryNewEventInput = Omit<UxTelemetryEventRecord, "eventId" | "createdAt"> & {
  eventId?: string;
};

export interface UxTelemetryStore {
  ingestEvents(events: ReadonlyArray<UxTelemetryNewEventInput>): Promise<UxTelemetryEventRecord[]>;
  queryEvents(params: UxTelemetryQueryParams): Promise<UxTelemetryEventRecord[]>;
  deleteUserEvents(params: {
    tenantId: string;
    workspaceId: string;
    userId: string;
  }): Promise<number>;
  purgeOlderThan(params: {
    tenantId: string;
    workspaceId: string;
    cutoffIso: string;
  }): Promise<number>;
}

export const UX_TELEMETRY_SCHEMA_SQL = `
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    CREATE ROLE app_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

-- Auxiliary UX behavior telemetry table (least-privilege SECURITY DEFINER RPC isolation; preserves exact 24 FORCE RLS invariant)
CREATE TABLE IF NOT EXISTS ux_telemetry_events (
  event_id        UUID PRIMARY KEY,
  tenant_id       UUID NOT NULL REFERENCES organizations(tenant_id) ON DELETE CASCADE,
  workspace_id    UUID NOT NULL,
  user_id         UUID NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  actor_role      TEXT NOT NULL,
  session_id      TEXT NOT NULL,
  event_type      TEXT NOT NULL CHECK (event_type IN ('page_view', 'feature_use', 'funnel_step', 'friction_signal', 'error', 'performance', 'feedback_link')),
  studio_id       TEXT NOT NULL CHECK (studio_id IN ('documents', 'spreadsheets', 'presentations', 'analytics', 'appearance', 'shell')),
  feature_area    TEXT NOT NULL,
  action          TEXT NOT NULL,
  target_id       TEXT NULL,
  flow_name       TEXT NULL,
  flow_step       TEXT NULL,
  outcome         TEXT NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'cancelled', 'abandoned', 'error', 'friction')),
  duration_ms     INTEGER NULL CHECK (duration_ms IS NULL OR (duration_ms >= 0 AND duration_ms <= 86400000)),
  viewport_bucket TEXT NOT NULL DEFAULT 'desktop' CHECK (viewport_bucket IN ('mobile', 'tablet', 'desktop', 'ultrawide')),
  locale          TEXT NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'km', 'bilingual')),
  metadata_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS ux_telemetry_tenant_ws_occurred_idx
  ON ux_telemetry_events (tenant_id, workspace_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS ux_telemetry_tenant_ws_feature_idx
  ON ux_telemetry_events (tenant_id, workspace_id, feature_area, occurred_at DESC);

CREATE INDEX IF NOT EXISTS ux_telemetry_tenant_ws_user_idx
  ON ux_telemetry_events (tenant_id, workspace_id, user_id, occurred_at DESC);

-- Revoke all direct table privileges from app_runtime so access flows exclusively through tenant-scoped RPCs
REVOKE ALL ON TABLE ux_telemetry_events FROM app_runtime;

CREATE OR REPLACE FUNCTION ux_telemetry_insert_event(
  p_event_id UUID,
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_user_id UUID,
  p_actor_role TEXT,
  p_session_id TEXT,
  p_event_type TEXT,
  p_studio_id TEXT,
  p_feature_area TEXT,
  p_action TEXT,
  p_target_id TEXT,
  p_flow_name TEXT,
  p_flow_step TEXT,
  p_outcome TEXT,
  p_duration_ms INTEGER,
  p_viewport_bucket TEXT,
  p_locale TEXT,
  p_metadata_json JSONB,
  p_occurred_at TIMESTAMPTZ
)
RETURNS TABLE (
  event_id UUID,
  created_at TIMESTAMPTZ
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
  INSERT INTO public.ux_telemetry_events (
    event_id,
    tenant_id,
    workspace_id,
    user_id,
    actor_role,
    session_id,
    event_type,
    studio_id,
    feature_area,
    action,
    target_id,
    flow_name,
    flow_step,
    outcome,
    duration_ms,
    viewport_bucket,
    locale,
    metadata_json,
    occurred_at
  )
  VALUES (
    p_event_id,
    p_tenant_id,
    p_workspace_id,
    p_user_id,
    p_actor_role,
    p_session_id,
    p_event_type,
    p_studio_id,
    p_feature_area,
    p_action,
    p_target_id,
    p_flow_name,
    p_flow_step,
    COALESCE(p_outcome, 'success'),
    p_duration_ms,
    COALESCE(p_viewport_bucket, 'desktop'),
    COALESCE(p_locale, 'en'),
    COALESCE(p_metadata_json, '{}'::jsonb),
    COALESCE(p_occurred_at, clock_timestamp())
  )
  RETURNING
    public.ux_telemetry_events.event_id,
    public.ux_telemetry_events.created_at;
END;
$$;

REVOKE ALL ON FUNCTION ux_telemetry_insert_event(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, JSONB, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ux_telemetry_insert_event(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, JSONB, TIMESTAMPTZ) TO app_runtime;

CREATE OR REPLACE FUNCTION ux_telemetry_query_events(
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_since TIMESTAMPTZ,
  p_studio_id TEXT,
  p_feature_area TEXT,
  p_event_type TEXT,
  p_viewport_bucket TEXT,
  p_locale TEXT,
  p_limit INTEGER,
  p_offset INTEGER
)
RETURNS TABLE (
  event_id UUID,
  tenant_id UUID,
  workspace_id UUID,
  user_id UUID,
  actor_role TEXT,
  session_id TEXT,
  event_type TEXT,
  studio_id TEXT,
  feature_area TEXT,
  action TEXT,
  target_id TEXT,
  flow_name TEXT,
  flow_step TEXT,
  outcome TEXT,
  duration_ms INTEGER,
  viewport_bucket TEXT,
  locale TEXT,
  metadata_json JSONB,
  occurred_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ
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
    e.event_id,
    e.tenant_id,
    e.workspace_id,
    e.user_id,
    e.actor_role,
    e.session_id,
    e.event_type,
    e.studio_id,
    e.feature_area,
    e.action,
    e.target_id,
    e.flow_name,
    e.flow_step,
    e.outcome,
    e.duration_ms,
    e.viewport_bucket,
    e.locale,
    e.metadata_json,
    e.occurred_at,
    e.created_at
  FROM public.ux_telemetry_events e
  WHERE e.tenant_id = p_tenant_id
    AND e.workspace_id = p_workspace_id
    AND (p_since IS NULL OR e.occurred_at >= p_since)
    AND (p_studio_id IS NULL OR e.studio_id = p_studio_id)
    AND (p_feature_area IS NULL OR e.feature_area = p_feature_area)
    AND (p_event_type IS NULL OR e.event_type = p_event_type)
    AND (p_viewport_bucket IS NULL OR e.viewport_bucket = p_viewport_bucket)
    AND (p_locale IS NULL OR e.locale = p_locale)
  ORDER BY e.occurred_at DESC, e.event_id DESC
  LIMIT GREATEST(1, LEAST(5000, COALESCE(p_limit, 1000)))
  OFFSET GREATEST(0, COALESCE(p_offset, 0));
END;
$$;

REVOKE ALL ON FUNCTION ux_telemetry_query_events(UUID, UUID, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ux_telemetry_query_events(UUID, UUID, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) TO app_runtime;

CREATE OR REPLACE FUNCTION ux_telemetry_delete_user_events(
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_user_id UUID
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
    DELETE FROM public.ux_telemetry_events e
    WHERE e.tenant_id = p_tenant_id
      AND e.workspace_id = p_workspace_id
      AND e.user_id = p_user_id
    RETURNING e.event_id
  )
  SELECT COUNT(*)::INTEGER INTO v_deleted FROM deleted;
  RETURN COALESCE(v_deleted, 0);
END;
$$;

REVOKE ALL ON FUNCTION ux_telemetry_delete_user_events(UUID, UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ux_telemetry_delete_user_events(UUID, UUID, UUID) TO app_runtime;

CREATE OR REPLACE FUNCTION ux_telemetry_purge_older_than(
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_cutoff TIMESTAMPTZ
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
    DELETE FROM public.ux_telemetry_events e
    WHERE e.tenant_id = p_tenant_id
      AND e.workspace_id = p_workspace_id
      AND e.occurred_at < p_cutoff
    RETURNING e.event_id
  )
  SELECT COUNT(*)::INTEGER INTO v_deleted FROM deleted;
  RETURN COALESCE(v_deleted, 0);
END;
$$;

REVOKE ALL ON FUNCTION ux_telemetry_purge_older_than(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ux_telemetry_purge_older_than(UUID, UUID, TIMESTAMPTZ) TO app_runtime;
`;

export async function initializeUxTelemetrySchema(
  db: PgDatabaseAdapter,
  options: { force?: boolean } = {},
): Promise<{ applied: boolean; version: string }> {
  return db.withTransaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [UX_TELEMETRY_SCHEMA_LOCK_KEY]);
    await tx.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version     TEXT PRIMARY KEY,
        applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    if (!options.force) {
      const check = await tx.query<{
        version: string;
        table_present: boolean;
        fn_present: boolean;
      }>(
        `SELECT version,
                (to_regclass('public.ux_telemetry_events') IS NOT NULL) AS table_present,
                (
                  EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ux_telemetry_insert_event' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ux_telemetry_query_events' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ux_telemetry_delete_user_events' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ux_telemetry_purge_older_than' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                ) AS fn_present
         FROM schema_migrations
         WHERE version = $1`,
        [UX_TELEMETRY_SCHEMA_VERSION],
      );
      if (check.rows.length > 0 && check.rows[0]?.table_present && check.rows[0]?.fn_present) {
        return { applied: false, version: UX_TELEMETRY_SCHEMA_VERSION };
      }
    }
    await tx.exec(UX_TELEMETRY_SCHEMA_SQL);
    await tx.query(
      "INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING",
      [UX_TELEMETRY_SCHEMA_VERSION],
    );
    return { applied: true, version: UX_TELEMETRY_SCHEMA_VERSION };
  });
}

function toIsoTimestamp(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "string") {
    const ms = Date.parse(val);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : val;
  }
  return new Date().toISOString();
}

function parseTelemetryMetadata(val: unknown): UxTelemetryMetadataMap {
  let obj: unknown = val;
  if (typeof val === "string") {
    try {
      obj = JSON.parse(val) as unknown;
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return {};
  }
  const out: UxTelemetryMetadataMap = {};
  for (const [key, rawVal] of Object.entries(obj)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (typeof rawVal === "string" || typeof rawVal === "number" || typeof rawVal === "boolean") {
      out[key] = rawVal;
    }
  }
  return out;
}

function assertValidUuid(value: string, label: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new DatabaseConflictError(400, "INVALID_UUID", `Invalid ${label} UUID.`);
  }
}

interface UxTelemetryEventRow extends Record<string, unknown> {
  event_id: string;
  tenant_id: string;
  workspace_id: string;
  user_id: string;
  actor_role: string;
  session_id: string;
  event_type: string;
  studio_id: string;
  feature_area: string;
  action: string;
  target_id: string | null;
  flow_name: string | null;
  flow_step: string | null;
  outcome: string;
  duration_ms: number | null;
  viewport_bucket: string;
  locale: string;
  metadata_json: unknown;
  occurred_at: unknown;
  created_at: unknown;
}

function mapTelemetryEventRow(row: UxTelemetryEventRow): UxTelemetryEventRecord {
  return {
    eventId: row.event_id,
    tenantId: row.tenant_id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    actorRole: row.actor_role as WorkspaceRole,
    sessionId: row.session_id,
    eventType: row.event_type as UxTelemetryEventType,
    studioId: row.studio_id as UxTelemetryStudioId,
    featureArea: row.feature_area,
    action: row.action,
    targetId: row.target_id ?? null,
    flowName: row.flow_name ?? null,
    flowStep: row.flow_step ?? null,
    outcome: row.outcome as UxTelemetryOutcome,
    durationMs: row.duration_ms === null || row.duration_ms === undefined ? null : Number(row.duration_ms),
    viewportBucket: row.viewport_bucket as UxTelemetryViewportBucket,
    locale: row.locale as UxTelemetryLocale,
    metadata: parseTelemetryMetadata(row.metadata_json),
    occurredAt: toIsoTimestamp(row.occurred_at),
    createdAt: toIsoTimestamp(row.created_at),
  };
}

/**
 * Least-privilege PostgreSQL repository for privacy-first UX behavior telemetry.
 * Executes exclusively through SECURITY DEFINER RPC routines (direct table privileges revoked from app_runtime).
 */
export class UxTelemetryRepository implements UxTelemetryStore {
  private readonly db: PgDatabaseAdapter;

  constructor(db: PgDatabaseAdapter) {
    this.db = db;
  }

  async ingestEvents(events: ReadonlyArray<UxTelemetryNewEventInput>): Promise<UxTelemetryEventRecord[]> {
    if (events.length === 0) return [];
    for (const ev of events) {
      assertValidUuid(ev.tenantId, "tenantId");
      assertValidUuid(ev.workspaceId, "workspaceId");
      assertValidUuid(ev.userId, "userId");
      if (ev.eventId) {
        assertValidUuid(ev.eventId, "eventId");
      }
    }

    const grouped = new Map<string, { tenantId: string; workspaceId: string; items: UxTelemetryNewEventInput[] }>();
    for (const ev of events) {
      const key = `${ev.tenantId}::${ev.workspaceId}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.items.push(ev);
      } else {
        grouped.set(key, { tenantId: ev.tenantId, workspaceId: ev.workspaceId, items: [ev] });
      }
    }

    const inserted: UxTelemetryEventRecord[] = [];
    for (const group of grouped.values()) {
      await withTenantTransaction(
        this.db,
        group.tenantId,
        async (tx) => {
          for (const ev of group.items) {
            const eventId = ev.eventId ?? randomUUID();
            const res = await tx.query<{ event_id: string; created_at: unknown }>(
              "SELECT * FROM ux_telemetry_insert_event($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb, $19::timestamptz)",
              [
                eventId,
                ev.tenantId,
                ev.workspaceId,
                ev.userId,
                ev.actorRole,
                ev.sessionId,
                ev.eventType,
                ev.studioId,
                ev.featureArea,
                ev.action,
                ev.targetId,
                ev.flowName,
                ev.flowStep,
                ev.outcome,
                ev.durationMs,
                ev.viewportBucket,
                ev.locale,
                JSON.stringify(ev.metadata),
                ev.occurredAt,
              ],
            );
            const row = res.rows[0];
            if (!row) {
              throw new DatabaseConflictError(500, "TELEMETRY_INSERT_FAILED", "Failed to store UX telemetry event.");
            }
            inserted.push({
              ...ev,
              eventId: row.event_id,
              createdAt: toIsoTimestamp(row.created_at),
            });
          }
        },
        group.workspaceId,
      );
    }
    return inserted;
  }

  async queryEvents(params: UxTelemetryQueryParams): Promise<UxTelemetryEventRecord[]> {
    assertValidUuid(params.tenantId, "tenantId");
    assertValidUuid(params.workspaceId, "workspaceId");
    return withTenantTransaction(
      this.db,
      params.tenantId,
      async (tx) => {
        const res = await tx.query<UxTelemetryEventRow>(
          "SELECT * FROM ux_telemetry_query_events($1::uuid, $2::uuid, $3::timestamptz, $4, $5, $6, $7, $8, $9, $10)",
          [
            params.tenantId,
            params.workspaceId,
            params.sinceIso ?? null,
            params.studioId ?? null,
            params.featureArea ?? null,
            params.eventType ?? null,
            params.viewportBucket ?? null,
            params.locale ?? null,
            params.limit ?? 1000,
            params.offset ?? 0,
          ],
        );
        return res.rows.map(mapTelemetryEventRow);
      },
      params.workspaceId,
    );
  }

  async deleteUserEvents(params: {
    tenantId: string;
    workspaceId: string;
    userId: string;
  }): Promise<number> {
    assertValidUuid(params.tenantId, "tenantId");
    assertValidUuid(params.workspaceId, "workspaceId");
    assertValidUuid(params.userId, "userId");
    return withTenantTransaction(
      this.db,
      params.tenantId,
      async (tx) => {
        const res = await tx.query<{ ux_telemetry_delete_user_events: number }>(
          "SELECT ux_telemetry_delete_user_events($1::uuid, $2::uuid, $3::uuid)",
          [params.tenantId, params.workspaceId, params.userId],
        );
        return Number(res.rows[0]?.ux_telemetry_delete_user_events ?? 0);
      },
      params.workspaceId,
    );
  }

  async purgeOlderThan(params: {
    tenantId: string;
    workspaceId: string;
    cutoffIso: string;
  }): Promise<number> {
    assertValidUuid(params.tenantId, "tenantId");
    assertValidUuid(params.workspaceId, "workspaceId");
    return withTenantTransaction(
      this.db,
      params.tenantId,
      async (tx) => {
        const res = await tx.query<{ ux_telemetry_purge_older_than: number }>(
          "SELECT ux_telemetry_purge_older_than($1::uuid, $2::uuid, $3::timestamptz)",
          [params.tenantId, params.workspaceId, params.cutoffIso],
        );
        return Number(res.rows[0]?.ux_telemetry_purge_older_than ?? 0);
      },
      params.workspaceId,
    );
  }
}
