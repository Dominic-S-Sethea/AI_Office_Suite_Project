import { randomUUID } from "node:crypto";
import type { PgDatabaseAdapter, PgQueryExecutor } from "./adapter.ts";
import { DatabaseConflictError } from "./documentRepository.ts";
import { withTenantTransaction } from "./schema.ts";

export const UI_PLATFORM_SCHEMA_VERSION = "2026.12.v1-ui-platform";
const UI_PLATFORM_SCHEMA_LOCK_KEY = 84102006;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type UiFeedbackCategory = "bug" | "ui_polish" | "feature_idea" | "qa_task" | "opinion";
export type UiFeedbackPriority = "low" | "normal" | "high" | "urgent";
export type UiFeedbackStatus =
  | "pending"
  | "new"
  | "reviewed"
  | "in_progress"
  | "resolved"
  | "dismissed"
  | "archived";
export type UiVisualProposalStatus = "proposed" | "applied" | "discarded" | "superseded";

export interface UiPreferenceRecord {
  preference_id: string;
  tenant_id: string;
  workspace_id: string;
  user_id: string;
  page_key: string;
  elements: unknown[];
  settings: Record<string, unknown>;
  is_locked: boolean;
  created_at: string;
  updated_at: string;
}

export interface UiFeedbackRecord {
  feedback_id: string;
  tenant_id: string;
  workspace_id: string;
  user_id: string;
  category: UiFeedbackCategory;
  title: string;
  description: string;
  view_id: string | null;
  department: string | null;
  priority: UiFeedbackPriority;
  status: UiFeedbackStatus;
  triage_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface UiFeedbackCounts {
  total: number;
  pending: number;
  new: number;
  reviewed: number;
  in_progress: number;
  resolved: number;
  dismissed: number;
  archived: number;
}

export interface UiVisualOverrideRecord {
  componentId: string;
  cssVars: Record<string, string>;
  customCss: string;
  revisionNumber: number;
  activeRevisionId: string | null;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface UiVisualProposalRecord {
  proposalId: string;
  tenantId: string;
  componentId: string;
  prompt: string;
  proposedCss: string;
  proposedVars: Record<string, string>;
  summary: string;
  warnings: string[];
  status: UiVisualProposalStatus;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface UiVisualRevisionRecord {
  revisionId: string;
  tenantId: string;
  componentId: string;
  proposalId: string | null;
  revisionNumber: number;
  previousCss: string;
  previousVars: Record<string, string>;
  appliedCss: string;
  appliedVars: Record<string, string>;
  summary: string;
  appliedBy: string;
  isActive: boolean;
  createdAt: string;
}

export const UI_PLATFORM_SCHEMA_SQL = `
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    CREATE ROLE app_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

-- 1. Per-user UI layout & appearance preferences (keyed by tenant, workspace, user, page_key)
CREATE TABLE IF NOT EXISTS user_ui_preferences (
  preference_id  UUID NOT NULL,
  tenant_id      UUID NOT NULL REFERENCES organizations(tenant_id) ON DELETE CASCADE,
  workspace_id   UUID NOT NULL,
  user_id        UUID NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  page_key       TEXT NOT NULL,
  elements_json  JSONB NOT NULL DEFAULT '[]'::jsonb,
  settings_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_locked      BOOLEAN NOT NULL DEFAULT false,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, workspace_id, user_id, page_key),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, workspace_id) ON DELETE CASCADE
);

-- 2. In-app user feedback & admin/owner triage queue
CREATE TABLE IF NOT EXISTS user_feedback (
  feedback_id  UUID PRIMARY KEY,
  tenant_id    UUID NOT NULL REFERENCES organizations(tenant_id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL,
  user_id      UUID NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  category     TEXT NOT NULL CHECK (category IN ('bug', 'ui_polish', 'feature_idea', 'qa_task', 'opinion')),
  title        TEXT NOT NULL,
  description  TEXT NOT NULL,
  view_id      TEXT NULL,
  department   TEXT NULL,
  priority     TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'new', 'reviewed', 'in_progress', 'resolved', 'dismissed', 'archived')),
  triage_note  TEXT NULL,
  reviewed_by  UUID NULL REFERENCES users(user_id) ON DELETE SET NULL,
  reviewed_at  TIMESTAMPTZ NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS user_feedback_tenant_ws_created_idx
  ON user_feedback (tenant_id, workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS user_feedback_tenant_user_created_idx
  ON user_feedback (tenant_id, workspace_id, user_id, created_at DESC);

-- 3. AI Visual Editor active component overrides (tenant-scoped, owner-managed)
CREATE TABLE IF NOT EXISTS ui_visual_overrides (
  tenant_id          UUID NOT NULL REFERENCES organizations(tenant_id) ON DELETE CASCADE,
  component_id       TEXT NOT NULL,
  css_vars_json      JSONB NOT NULL DEFAULT '{}'::jsonb,
  custom_css         TEXT NOT NULL DEFAULT '',
  active_revision_id UUID NULL,
  revision_number    INTEGER NOT NULL DEFAULT 1,
  updated_by         UUID NOT NULL REFERENCES users(user_id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, component_id)
);

-- 4. AI Visual Editor proposals (two-tier propose -> refine -> apply/discard)
CREATE TABLE IF NOT EXISTS ui_visual_proposals (
  proposal_id        UUID PRIMARY KEY,
  tenant_id          UUID NOT NULL REFERENCES organizations(tenant_id) ON DELETE CASCADE,
  component_id       TEXT NOT NULL,
  prompt             TEXT NOT NULL,
  proposed_css       TEXT NOT NULL DEFAULT '',
  proposed_vars_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  summary            TEXT NOT NULL,
  warnings_json      JSONB NOT NULL DEFAULT '[]'::jsonb,
  status             TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'applied', 'discarded', 'superseded')),
  created_by         UUID NOT NULL REFERENCES users(user_id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ui_visual_proposals_tenant_comp_idx
  ON ui_visual_proposals (tenant_id, component_id, created_at DESC);

-- 5. AI Visual Editor immutable revision history
CREATE TABLE IF NOT EXISTS ui_visual_revisions (
  revision_id        UUID PRIMARY KEY,
  tenant_id          UUID NOT NULL REFERENCES organizations(tenant_id) ON DELETE CASCADE,
  component_id       TEXT NOT NULL,
  proposal_id        UUID NULL REFERENCES ui_visual_proposals(proposal_id) ON DELETE SET NULL,
  revision_number    INTEGER NOT NULL DEFAULT 1,
  previous_css       TEXT NOT NULL DEFAULT '',
  previous_vars_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  applied_css        TEXT NOT NULL DEFAULT '',
  applied_vars_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
  summary            TEXT NOT NULL,
  applied_by         UUID NOT NULL REFERENCES users(user_id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ui_visual_revisions_tenant_comp_idx
  ON ui_visual_revisions (tenant_id, component_id, revision_number DESC);

-- Least-privilege table isolation matching mcpOAuthSchema.ts (preserves exact 24 FORCE RLS invariant)
REVOKE ALL ON TABLE
  user_ui_preferences,
  user_feedback,
  ui_visual_overrides,
  ui_visual_proposals,
  ui_visual_revisions
FROM app_runtime;

-- =============================================================================
-- SECURITY DEFINER RPCs: user_ui_preferences
-- =============================================================================

CREATE OR REPLACE FUNCTION ui_pref_get(
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_user_id UUID,
  p_page_key TEXT
)
RETURNS TABLE (
  preference_id UUID,
  tenant_id UUID,
  workspace_id UUID,
  user_id UUID,
  page_key TEXT,
  elements_json JSONB,
  settings_json JSONB,
  is_locked BOOLEAN,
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
    p.preference_id,
    p.tenant_id,
    p.workspace_id,
    p.user_id,
    p.page_key,
    p.elements_json,
    p.settings_json,
    p.is_locked,
    p.created_at,
    p.updated_at
  FROM public.user_ui_preferences p
  WHERE p.tenant_id = p_tenant_id
    AND p.workspace_id = p_workspace_id
    AND p.user_id = p_user_id
    AND p.page_key = p_page_key
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION ui_pref_get(UUID, UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_pref_get(UUID, UUID, UUID, TEXT) TO app_runtime;

CREATE OR REPLACE FUNCTION ui_pref_upsert(
  p_preference_id UUID,
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_user_id UUID,
  p_page_key TEXT,
  p_elements_json JSONB,
  p_settings_json JSONB,
  p_is_locked BOOLEAN
)
RETURNS TABLE (
  preference_id UUID,
  tenant_id UUID,
  workspace_id UUID,
  user_id UUID,
  page_key TEXT,
  elements_json JSONB,
  settings_json JSONB,
  is_locked BOOLEAN,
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
  INSERT INTO public.user_ui_preferences (
    preference_id, tenant_id, workspace_id, user_id, page_key,
    elements_json, settings_json, is_locked
  )
  VALUES (
    p_preference_id, p_tenant_id, p_workspace_id, p_user_id, p_page_key,
    COALESCE(p_elements_json, '[]'::jsonb),
    COALESCE(p_settings_json, '{}'::jsonb),
    COALESCE(p_is_locked, false)
  )
  ON CONFLICT (tenant_id, workspace_id, user_id, page_key) DO UPDATE
  SET
    elements_json = EXCLUDED.elements_json,
    settings_json = EXCLUDED.settings_json,
    is_locked = EXCLUDED.is_locked,
    updated_at = clock_timestamp()
  RETURNING
    public.user_ui_preferences.preference_id,
    public.user_ui_preferences.tenant_id,
    public.user_ui_preferences.workspace_id,
    public.user_ui_preferences.user_id,
    public.user_ui_preferences.page_key,
    public.user_ui_preferences.elements_json,
    public.user_ui_preferences.settings_json,
    public.user_ui_preferences.is_locked,
    public.user_ui_preferences.created_at,
    public.user_ui_preferences.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION ui_pref_upsert(UUID, UUID, UUID, UUID, TEXT, JSONB, JSONB, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_pref_upsert(UUID, UUID, UUID, UUID, TEXT, JSONB, JSONB, BOOLEAN) TO app_runtime;

CREATE OR REPLACE FUNCTION ui_pref_delete(
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_user_id UUID,
  p_page_key TEXT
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
    DELETE FROM public.user_ui_preferences p
    WHERE p.tenant_id = p_tenant_id
      AND p.workspace_id = p_workspace_id
      AND p.user_id = p_user_id
      AND p.page_key = p_page_key
    RETURNING p.preference_id
  )
  SELECT COUNT(*)::INTEGER INTO v_deleted FROM deleted;
  RETURN COALESCE(v_deleted, 0);
END;
$$;

REVOKE ALL ON FUNCTION ui_pref_delete(UUID, UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_pref_delete(UUID, UUID, UUID, TEXT) TO app_runtime;

-- =============================================================================
-- SECURITY DEFINER RPCs: user_feedback
-- =============================================================================

CREATE OR REPLACE FUNCTION ui_feedback_create(
  p_feedback_id UUID,
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_user_id UUID,
  p_category TEXT,
  p_title TEXT,
  p_description TEXT,
  p_view_id TEXT,
  p_department TEXT,
  p_priority TEXT
)
RETURNS TABLE (
  feedback_id UUID,
  tenant_id UUID,
  workspace_id UUID,
  user_id UUID,
  category TEXT,
  title TEXT,
  description TEXT,
  view_id TEXT,
  department TEXT,
  priority TEXT,
  status TEXT,
  triage_note TEXT,
  reviewed_by UUID,
  reviewed_at TIMESTAMPTZ,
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
  INSERT INTO public.user_feedback (
    feedback_id, tenant_id, workspace_id, user_id, category,
    title, description, view_id, department, priority, status
  )
  VALUES (
    p_feedback_id, p_tenant_id, p_workspace_id, p_user_id, p_category,
    p_title, p_description, p_view_id, p_department, p_priority, 'pending'
  )
  RETURNING
    public.user_feedback.feedback_id,
    public.user_feedback.tenant_id,
    public.user_feedback.workspace_id,
    public.user_feedback.user_id,
    public.user_feedback.category,
    public.user_feedback.title,
    public.user_feedback.description,
    public.user_feedback.view_id,
    public.user_feedback.department,
    public.user_feedback.priority,
    public.user_feedback.status,
    public.user_feedback.triage_note,
    public.user_feedback.reviewed_by,
    public.user_feedback.reviewed_at,
    public.user_feedback.created_at,
    public.user_feedback.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION ui_feedback_create(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_feedback_create(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO app_runtime;

CREATE OR REPLACE FUNCTION ui_feedback_list(
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_user_id UUID,
  p_include_all BOOLEAN,
  p_status TEXT,
  p_category TEXT,
  p_priority TEXT,
  p_view_id TEXT,
  p_department TEXT,
  p_query TEXT,
  p_limit INTEGER,
  p_offset INTEGER
)
RETURNS TABLE (
  feedback_id UUID,
  tenant_id UUID,
  workspace_id UUID,
  user_id UUID,
  category TEXT,
  title TEXT,
  description TEXT,
  view_id TEXT,
  department TEXT,
  priority TEXT,
  status TEXT,
  triage_note TEXT,
  reviewed_by UUID,
  reviewed_at TIMESTAMPTZ,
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
    f.feedback_id,
    f.tenant_id,
    f.workspace_id,
    f.user_id,
    f.category,
    f.title,
    f.description,
    f.view_id,
    f.department,
    f.priority,
    f.status,
    f.triage_note,
    f.reviewed_by,
    f.reviewed_at,
    f.created_at,
    f.updated_at
  FROM public.user_feedback f
  WHERE f.tenant_id = p_tenant_id
    AND f.workspace_id = p_workspace_id
    AND (COALESCE(p_include_all, false) OR f.user_id = p_user_id)
    AND (p_status IS NULL OR f.status = p_status)
    AND (p_category IS NULL OR f.category = p_category)
    AND (p_priority IS NULL OR f.priority = p_priority)
    AND (p_view_id IS NULL OR f.view_id = p_view_id)
    AND (p_department IS NULL OR f.department = p_department)
    AND (
      p_query IS NULL
      OR p_query = ''
      OR position(lower(p_query) IN lower(f.title)) > 0
      OR position(lower(p_query) IN lower(f.description)) > 0
    )
  ORDER BY f.created_at DESC, f.feedback_id DESC
  LIMIT GREATEST(1, LEAST(200, COALESCE(p_limit, 100)))
  OFFSET GREATEST(0, COALESCE(p_offset, 0));
END;
$$;

REVOKE ALL ON FUNCTION ui_feedback_list(UUID, UUID, UUID, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_feedback_list(UUID, UUID, UUID, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) TO app_runtime;

CREATE OR REPLACE FUNCTION ui_feedback_counts(
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_user_id UUID,
  p_include_all BOOLEAN
)
RETURNS TABLE (
  total INTEGER,
  pending_count INTEGER,
  new_count INTEGER,
  reviewed_count INTEGER,
  in_progress_count INTEGER,
  resolved_count INTEGER,
  dismissed_count INTEGER,
  archived_count INTEGER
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
    COUNT(*)::INTEGER AS total,
    COUNT(*) FILTER (WHERE f.status = 'pending')::INTEGER AS pending_count,
    COUNT(*) FILTER (WHERE f.status = 'new')::INTEGER AS new_count,
    COUNT(*) FILTER (WHERE f.status = 'reviewed')::INTEGER AS reviewed_count,
    COUNT(*) FILTER (WHERE f.status = 'in_progress')::INTEGER AS in_progress_count,
    COUNT(*) FILTER (WHERE f.status = 'resolved')::INTEGER AS resolved_count,
    COUNT(*) FILTER (WHERE f.status = 'dismissed')::INTEGER AS dismissed_count,
    COUNT(*) FILTER (WHERE f.status = 'archived')::INTEGER AS archived_count
  FROM public.user_feedback f
  WHERE f.tenant_id = p_tenant_id
    AND f.workspace_id = p_workspace_id
    AND (COALESCE(p_include_all, false) OR f.user_id = p_user_id);
END;
$$;

REVOKE ALL ON FUNCTION ui_feedback_counts(UUID, UUID, UUID, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_feedback_counts(UUID, UUID, UUID, BOOLEAN) TO app_runtime;

CREATE OR REPLACE FUNCTION ui_feedback_triage(
  p_tenant_id UUID,
  p_workspace_id UUID,
  p_feedback_id UUID,
  p_reviewed_by UUID,
  p_status TEXT,
  p_triage_note TEXT,
  p_update_triage_note BOOLEAN,
  p_priority TEXT,
  p_category TEXT,
  p_title TEXT
)
RETURNS TABLE (
  feedback_id UUID,
  tenant_id UUID,
  workspace_id UUID,
  user_id UUID,
  category TEXT,
  title TEXT,
  description TEXT,
  view_id TEXT,
  department TEXT,
  priority TEXT,
  status TEXT,
  triage_note TEXT,
  reviewed_by UUID,
  reviewed_at TIMESTAMPTZ,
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
  UPDATE public.user_feedback f
  SET
    status = COALESCE(p_status, f.status),
    triage_note = CASE
      WHEN COALESCE(p_update_triage_note, false) THEN p_triage_note
      ELSE f.triage_note
    END,
    priority = COALESCE(p_priority, f.priority),
    category = COALESCE(p_category, f.category),
    title = COALESCE(p_title, f.title),
    reviewed_by = p_reviewed_by,
    reviewed_at = clock_timestamp(),
    updated_at = clock_timestamp()
  WHERE f.feedback_id = p_feedback_id
    AND f.tenant_id = p_tenant_id
    AND f.workspace_id = p_workspace_id
  RETURNING
    f.feedback_id,
    f.tenant_id,
    f.workspace_id,
    f.user_id,
    f.category,
    f.title,
    f.description,
    f.view_id,
    f.department,
    f.priority,
    f.status,
    f.triage_note,
    f.reviewed_by,
    f.reviewed_at,
    f.created_at,
    f.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION ui_feedback_triage(UUID, UUID, UUID, UUID, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_feedback_triage(UUID, UUID, UUID, UUID, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT) TO app_runtime;

-- =============================================================================
-- SECURITY DEFINER RPCs: AI Visual Editor
-- =============================================================================

CREATE OR REPLACE FUNCTION ui_visual_list_overrides(p_tenant_id UUID)
RETURNS TABLE (
  tenant_id UUID,
  component_id TEXT,
  css_vars_json JSONB,
  custom_css TEXT,
  active_revision_id UUID,
  revision_number INTEGER,
  updated_by UUID,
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
    o.tenant_id,
    o.component_id,
    o.css_vars_json,
    o.custom_css,
    o.active_revision_id,
    o.revision_number,
    o.updated_by,
    o.created_at,
    o.updated_at
  FROM public.ui_visual_overrides o
  WHERE o.tenant_id = p_tenant_id
  ORDER BY o.component_id ASC;
END;
$$;

REVOKE ALL ON FUNCTION ui_visual_list_overrides(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_visual_list_overrides(UUID) TO app_runtime;

CREATE OR REPLACE FUNCTION ui_visual_create_proposal(
  p_proposal_id UUID,
  p_tenant_id UUID,
  p_component_id TEXT,
  p_prompt TEXT,
  p_proposed_css TEXT,
  p_proposed_vars_json JSONB,
  p_summary TEXT,
  p_warnings_json JSONB,
  p_created_by UUID,
  p_supersede_proposal_id UUID
)
RETURNS TABLE (
  proposal_id UUID,
  tenant_id UUID,
  component_id TEXT,
  prompt TEXT,
  proposed_css TEXT,
  proposed_vars_json JSONB,
  summary TEXT,
  warnings_json JSONB,
  status TEXT,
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

  IF p_supersede_proposal_id IS NOT NULL THEN
    UPDATE public.ui_visual_proposals p
    SET status = 'superseded', updated_at = clock_timestamp()
    WHERE p.proposal_id = p_supersede_proposal_id
      AND p.tenant_id = p_tenant_id
      AND p.status = 'proposed';
  END IF;

  RETURN QUERY
  INSERT INTO public.ui_visual_proposals (
    proposal_id, tenant_id, component_id, prompt,
    proposed_css, proposed_vars_json, summary, warnings_json,
    status, created_by
  )
  VALUES (
    p_proposal_id, p_tenant_id, p_component_id, p_prompt,
    COALESCE(p_proposed_css, ''),
    COALESCE(p_proposed_vars_json, '{}'::jsonb),
    p_summary,
    COALESCE(p_warnings_json, '[]'::jsonb),
    'proposed',
    p_created_by
  )
  RETURNING
    public.ui_visual_proposals.proposal_id,
    public.ui_visual_proposals.tenant_id,
    public.ui_visual_proposals.component_id,
    public.ui_visual_proposals.prompt,
    public.ui_visual_proposals.proposed_css,
    public.ui_visual_proposals.proposed_vars_json,
    public.ui_visual_proposals.summary,
    public.ui_visual_proposals.warnings_json,
    public.ui_visual_proposals.status,
    public.ui_visual_proposals.created_by,
    public.ui_visual_proposals.created_at,
    public.ui_visual_proposals.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION ui_visual_create_proposal(UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, JSONB, UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_visual_create_proposal(UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, JSONB, UUID, UUID) TO app_runtime;

CREATE OR REPLACE FUNCTION ui_visual_get_proposal(
  p_tenant_id UUID,
  p_proposal_id UUID
)
RETURNS TABLE (
  proposal_id UUID,
  tenant_id UUID,
  component_id TEXT,
  prompt TEXT,
  proposed_css TEXT,
  proposed_vars_json JSONB,
  summary TEXT,
  warnings_json JSONB,
  status TEXT,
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
    p.proposal_id,
    p.tenant_id,
    p.component_id,
    p.prompt,
    p.proposed_css,
    p.proposed_vars_json,
    p.summary,
    p.warnings_json,
    p.status,
    p.created_by,
    p.created_at,
    p.updated_at
  FROM public.ui_visual_proposals p
  WHERE p.proposal_id = p_proposal_id
    AND p.tenant_id = p_tenant_id
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION ui_visual_get_proposal(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_visual_get_proposal(UUID, UUID) TO app_runtime;

CREATE OR REPLACE FUNCTION ui_visual_discard_proposal(
  p_tenant_id UUID,
  p_proposal_id UUID
)
RETURNS TABLE (
  outcome TEXT,
  proposal_id UUID,
  tenant_id UUID,
  component_id TEXT,
  prompt TEXT,
  proposed_css TEXT,
  proposed_vars_json JSONB,
  summary TEXT,
  warnings_json JSONB,
  status TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_prop public.ui_visual_proposals%ROWTYPE;
BEGIN
  IF NULLIF(current_setting('app.current_tenant_id', true), '')::uuid IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_prop
  FROM public.ui_visual_proposals p
  WHERE p.proposal_id = p_proposal_id
    AND p.tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      'not_found'::text,
      NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::jsonb,
      NULL::text, NULL::jsonb, NULL::text, NULL::uuid, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  IF v_prop.status <> 'proposed' THEN
    RETURN QUERY SELECT
      'conflict'::text,
      v_prop.proposal_id, v_prop.tenant_id, v_prop.component_id, v_prop.prompt,
      v_prop.proposed_css, v_prop.proposed_vars_json, v_prop.summary, v_prop.warnings_json,
      v_prop.status, v_prop.created_by, v_prop.created_at, v_prop.updated_at;
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.ui_visual_proposals p
  SET status = 'discarded', updated_at = clock_timestamp()
  WHERE p.proposal_id = p_proposal_id
    AND p.tenant_id = p_tenant_id
  RETURNING
    'discarded'::text,
    p.proposal_id, p.tenant_id, p.component_id, p.prompt,
    p.proposed_css, p.proposed_vars_json, p.summary, p.warnings_json,
    p.status, p.created_by, p.created_at, p.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION ui_visual_discard_proposal(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_visual_discard_proposal(UUID, UUID) TO app_runtime;

CREATE OR REPLACE FUNCTION ui_visual_apply_proposal(
  p_tenant_id UUID,
  p_proposal_id UUID,
  p_revision_id UUID,
  p_applied_by UUID
)
RETURNS TABLE (
  outcome TEXT,
  revision_id UUID,
  tenant_id UUID,
  component_id TEXT,
  proposal_id UUID,
  revision_number INTEGER,
  previous_css TEXT,
  previous_vars_json JSONB,
  applied_css TEXT,
  applied_vars_json JSONB,
  summary TEXT,
  applied_by UUID,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_prop public.ui_visual_proposals%ROWTYPE;
  v_prev_css TEXT := '';
  v_prev_vars JSONB := '{}'::jsonb;
  v_next_rev INTEGER := 1;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF NULLIF(current_setting('app.current_tenant_id', true), '')::uuid IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_prop
  FROM public.ui_visual_proposals p
  WHERE p.proposal_id = p_proposal_id
    AND p.tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      'not_found'::text,
      NULL::uuid, NULL::uuid, NULL::text, NULL::uuid, NULL::integer,
      NULL::text, NULL::jsonb, NULL::text, NULL::jsonb, NULL::text, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;

  IF v_prop.status <> 'proposed' THEN
    RETURN QUERY SELECT
      'conflict'::text,
      NULL::uuid, v_prop.tenant_id, v_prop.component_id, v_prop.proposal_id, NULL::integer,
      NULL::text, NULL::jsonb, NULL::text, NULL::jsonb, v_prop.status, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;

  SELECT COALESCE(o.custom_css, ''), COALESCE(o.css_vars_json, '{}'::jsonb)
  INTO v_prev_css, v_prev_vars
  FROM public.ui_visual_overrides o
  WHERE o.tenant_id = p_tenant_id
    AND o.component_id = v_prop.component_id
  FOR UPDATE;

  v_prev_css := COALESCE(v_prev_css, '');
  v_prev_vars := COALESCE(v_prev_vars, '{}'::jsonb);

  SELECT COALESCE(MAX(r.revision_number), 0) + 1
  INTO v_next_rev
  FROM public.ui_visual_revisions r
  WHERE r.tenant_id = p_tenant_id
    AND r.component_id = v_prop.component_id;

  IF COALESCE(v_prop.proposed_css, '') = '' AND COALESCE(v_prop.proposed_vars_json, '{}'::jsonb) = '{}'::jsonb THEN
    DELETE FROM public.ui_visual_overrides o
    WHERE o.tenant_id = p_tenant_id
      AND o.component_id = v_prop.component_id;
  ELSE
    INSERT INTO public.ui_visual_overrides (
      tenant_id, component_id, css_vars_json, custom_css,
      active_revision_id, revision_number, updated_by, created_at, updated_at
    )
    VALUES (
      p_tenant_id, v_prop.component_id,
      COALESCE(v_prop.proposed_vars_json, '{}'::jsonb),
      COALESCE(v_prop.proposed_css, ''),
      p_revision_id, v_next_rev, p_applied_by, v_now, v_now
    )
    ON CONFLICT (tenant_id, component_id) DO UPDATE
    SET
      css_vars_json = EXCLUDED.css_vars_json,
      custom_css = EXCLUDED.custom_css,
      active_revision_id = EXCLUDED.active_revision_id,
      revision_number = EXCLUDED.revision_number,
      updated_by = EXCLUDED.updated_by,
      updated_at = EXCLUDED.updated_at;
  END IF;

  INSERT INTO public.ui_visual_revisions (
    revision_id, tenant_id, component_id, proposal_id, revision_number,
    previous_css, previous_vars_json, applied_css, applied_vars_json,
    summary, applied_by, created_at
  )
  VALUES (
    p_revision_id, p_tenant_id, v_prop.component_id, v_prop.proposal_id, v_next_rev,
    v_prev_css, v_prev_vars,
    COALESCE(v_prop.proposed_css, ''),
    COALESCE(v_prop.proposed_vars_json, '{}'::jsonb),
    v_prop.summary, p_applied_by, v_now
  );

  UPDATE public.ui_visual_proposals p
  SET status = 'applied', updated_at = v_now
  WHERE p.proposal_id = v_prop.proposal_id
    AND p.tenant_id = p_tenant_id;

  RETURN QUERY SELECT
    'applied'::text,
    p_revision_id,
    p_tenant_id,
    v_prop.component_id,
    v_prop.proposal_id,
    v_next_rev,
    v_prev_css,
    v_prev_vars,
    COALESCE(v_prop.proposed_css, ''),
    COALESCE(v_prop.proposed_vars_json, '{}'::jsonb),
    v_prop.summary,
    p_applied_by,
    v_now;
END;
$$;

REVOKE ALL ON FUNCTION ui_visual_apply_proposal(UUID, UUID, UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_visual_apply_proposal(UUID, UUID, UUID, UUID) TO app_runtime;

CREATE OR REPLACE FUNCTION ui_visual_list_revisions(
  p_tenant_id UUID,
  p_component_id TEXT,
  p_limit INTEGER
)
RETURNS TABLE (
  revision_id UUID,
  tenant_id UUID,
  component_id TEXT,
  proposal_id UUID,
  revision_number INTEGER,
  previous_css TEXT,
  previous_vars_json JSONB,
  applied_css TEXT,
  applied_vars_json JSONB,
  summary TEXT,
  applied_by UUID,
  is_active BOOLEAN,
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
    r.revision_id,
    r.tenant_id,
    r.component_id,
    r.proposal_id,
    r.revision_number,
    r.previous_css,
    r.previous_vars_json,
    r.applied_css,
    r.applied_vars_json,
    r.summary,
    r.applied_by,
    COALESCE(o.active_revision_id = r.revision_id, false) AS is_active,
    r.created_at
  FROM public.ui_visual_revisions r
  LEFT JOIN public.ui_visual_overrides o
    ON o.tenant_id = r.tenant_id
   AND o.component_id = r.component_id
  WHERE r.tenant_id = p_tenant_id
    AND (p_component_id IS NULL OR r.component_id = p_component_id)
  ORDER BY r.created_at DESC, r.revision_number DESC
  LIMIT GREATEST(1, LEAST(200, COALESCE(p_limit, 50)));
END;
$$;

REVOKE ALL ON FUNCTION ui_visual_list_revisions(UUID, TEXT, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_visual_list_revisions(UUID, TEXT, INTEGER) TO app_runtime;

CREATE OR REPLACE FUNCTION ui_visual_rollback_revision(
  p_tenant_id UUID,
  p_target_revision_id UUID,
  p_new_revision_id UUID,
  p_applied_by UUID
)
RETURNS TABLE (
  outcome TEXT,
  revision_id UUID,
  tenant_id UUID,
  component_id TEXT,
  proposal_id UUID,
  revision_number INTEGER,
  previous_css TEXT,
  previous_vars_json JSONB,
  applied_css TEXT,
  applied_vars_json JSONB,
  summary TEXT,
  applied_by UUID,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_target public.ui_visual_revisions%ROWTYPE;
  v_prev_css TEXT := '';
  v_prev_vars JSONB := '{}'::jsonb;
  v_active_rev_id UUID := NULL;
  v_restore_css TEXT := '';
  v_restore_vars JSONB := '{}'::jsonb;
  v_next_rev INTEGER := 1;
  v_summary TEXT;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF NULLIF(current_setting('app.current_tenant_id', true), '')::uuid IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_target
  FROM public.ui_visual_revisions r
  WHERE r.revision_id = p_target_revision_id
    AND r.tenant_id = p_tenant_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      'not_found'::text,
      NULL::uuid, NULL::uuid, NULL::text, NULL::uuid, NULL::integer,
      NULL::text, NULL::jsonb, NULL::text, NULL::jsonb, NULL::text, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;

  SELECT COALESCE(o.custom_css, ''), COALESCE(o.css_vars_json, '{}'::jsonb), o.active_revision_id
  INTO v_prev_css, v_prev_vars, v_active_rev_id
  FROM public.ui_visual_overrides o
  WHERE o.tenant_id = p_tenant_id
    AND o.component_id = v_target.component_id
  FOR UPDATE;

  v_prev_css := COALESCE(v_prev_css, '');
  v_prev_vars := COALESCE(v_prev_vars, '{}'::jsonb);

  IF v_active_rev_id IS NOT NULL AND v_active_rev_id = p_target_revision_id THEN
    v_restore_css := COALESCE(v_target.previous_css, '');
    v_restore_vars := COALESCE(v_target.previous_vars_json, '{}'::jsonb);
    v_summary := 'Rolled back revision #' || v_target.revision_number::text;
  ELSE
    v_restore_css := COALESCE(v_target.applied_css, '');
    v_restore_vars := COALESCE(v_target.applied_vars_json, '{}'::jsonb);
    v_summary := 'Restored revision #' || v_target.revision_number::text;
  END IF;

  SELECT COALESCE(MAX(r.revision_number), 0) + 1
  INTO v_next_rev
  FROM public.ui_visual_revisions r
  WHERE r.tenant_id = p_tenant_id
    AND r.component_id = v_target.component_id;

  IF v_restore_css = '' AND v_restore_vars = '{}'::jsonb THEN
    DELETE FROM public.ui_visual_overrides o
    WHERE o.tenant_id = p_tenant_id
      AND o.component_id = v_target.component_id;
  ELSE
    INSERT INTO public.ui_visual_overrides (
      tenant_id, component_id, css_vars_json, custom_css,
      active_revision_id, revision_number, updated_by, created_at, updated_at
    )
    VALUES (
      p_tenant_id, v_target.component_id, v_restore_vars, v_restore_css,
      p_new_revision_id, v_next_rev, p_applied_by, v_now, v_now
    )
    ON CONFLICT (tenant_id, component_id) DO UPDATE
    SET
      css_vars_json = EXCLUDED.css_vars_json,
      custom_css = EXCLUDED.custom_css,
      active_revision_id = EXCLUDED.active_revision_id,
      revision_number = EXCLUDED.revision_number,
      updated_by = EXCLUDED.updated_by,
      updated_at = EXCLUDED.updated_at;
  END IF;

  INSERT INTO public.ui_visual_revisions (
    revision_id, tenant_id, component_id, proposal_id, revision_number,
    previous_css, previous_vars_json, applied_css, applied_vars_json,
    summary, applied_by, created_at
  )
  VALUES (
    p_new_revision_id, p_tenant_id, v_target.component_id, NULL, v_next_rev,
    v_prev_css, v_prev_vars, v_restore_css, v_restore_vars,
    v_summary, p_applied_by, v_now
  );

  RETURN QUERY SELECT
    'rolled_back'::text,
    p_new_revision_id,
    p_tenant_id,
    v_target.component_id,
    NULL::uuid,
    v_next_rev,
    v_prev_css,
    v_prev_vars,
    v_restore_css,
    v_restore_vars,
    v_summary,
    p_applied_by,
    v_now;
END;
$$;

REVOKE ALL ON FUNCTION ui_visual_rollback_revision(UUID, UUID, UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_visual_rollback_revision(UUID, UUID, UUID, UUID) TO app_runtime;

CREATE OR REPLACE FUNCTION ui_visual_reset_component(
  p_tenant_id UUID,
  p_component_id TEXT,
  p_revision_id UUID,
  p_applied_by UUID,
  p_summary TEXT
)
RETURNS TABLE (
  revision_id UUID,
  tenant_id UUID,
  component_id TEXT,
  proposal_id UUID,
  revision_number INTEGER,
  previous_css TEXT,
  previous_vars_json JSONB,
  applied_css TEXT,
  applied_vars_json JSONB,
  summary TEXT,
  applied_by UUID,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_prev_css TEXT := '';
  v_prev_vars JSONB := '{}'::jsonb;
  v_next_rev INTEGER := 1;
  v_summary TEXT := COALESCE(NULLIF(trim(p_summary), ''), 'Reset component styling to workspace defaults');
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF NULLIF(current_setting('app.current_tenant_id', true), '')::uuid IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(o.custom_css, ''), COALESCE(o.css_vars_json, '{}'::jsonb)
  INTO v_prev_css, v_prev_vars
  FROM public.ui_visual_overrides o
  WHERE o.tenant_id = p_tenant_id
    AND o.component_id = p_component_id
  FOR UPDATE;

  v_prev_css := COALESCE(v_prev_css, '');
  v_prev_vars := COALESCE(v_prev_vars, '{}'::jsonb);

  SELECT COALESCE(MAX(r.revision_number), 0) + 1
  INTO v_next_rev
  FROM public.ui_visual_revisions r
  WHERE r.tenant_id = p_tenant_id
    AND r.component_id = p_component_id;

  DELETE FROM public.ui_visual_overrides o
  WHERE o.tenant_id = p_tenant_id
    AND o.component_id = p_component_id;

  INSERT INTO public.ui_visual_revisions (
    revision_id, tenant_id, component_id, proposal_id, revision_number,
    previous_css, previous_vars_json, applied_css, applied_vars_json,
    summary, applied_by, created_at
  )
  VALUES (
    p_revision_id, p_tenant_id, p_component_id, NULL, v_next_rev,
    v_prev_css, v_prev_vars, '', '{}'::jsonb,
    v_summary, p_applied_by, v_now
  );

  RETURN QUERY SELECT
    p_revision_id,
    p_tenant_id,
    p_component_id,
    NULL::uuid,
    v_next_rev,
    v_prev_css,
    v_prev_vars,
    ''::text,
    '{}'::jsonb,
    v_summary,
    p_applied_by,
    v_now;
END;
$$;

REVOKE ALL ON FUNCTION ui_visual_reset_component(UUID, TEXT, UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ui_visual_reset_component(UUID, TEXT, UUID, UUID, TEXT) TO app_runtime;
`;

export async function initializeUiPlatformSchema(
  db: PgDatabaseAdapter,
  options: { force?: boolean } = {},
): Promise<{ applied: boolean; version: string }> {
  return db.withTransaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [UI_PLATFORM_SCHEMA_LOCK_KEY]);
    await tx.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version     TEXT PRIMARY KEY,
        applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    if (!options.force) {
      const check = await tx.query<{
        version: string;
        tables_present: boolean;
        fn_present: boolean;
      }>(
        `SELECT version,
                (
                  to_regclass('public.user_ui_preferences') IS NOT NULL
                  AND to_regclass('public.user_feedback') IS NOT NULL
                  AND to_regclass('public.ui_visual_overrides') IS NOT NULL
                  AND to_regclass('public.ui_visual_proposals') IS NOT NULL
                  AND to_regclass('public.ui_visual_revisions') IS NOT NULL
                ) AS tables_present,
                (
                  EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_pref_get' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_pref_upsert' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_pref_delete' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_feedback_create' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_feedback_list' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_feedback_counts' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_feedback_triage' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_visual_list_overrides' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_visual_create_proposal' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_visual_get_proposal' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_visual_discard_proposal' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_visual_apply_proposal' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_visual_list_revisions' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_visual_rollback_revision' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                  AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ui_visual_reset_component' AND prosrc LIKE '%TENANT_CONTEXT_MISMATCH%')
                ) AS fn_present
         FROM schema_migrations
         WHERE version = $1`,
        [UI_PLATFORM_SCHEMA_VERSION],
      );
      if (check.rows.length > 0 && check.rows[0]?.tables_present && check.rows[0]?.fn_present) {
        return { applied: false, version: UI_PLATFORM_SCHEMA_VERSION };
      }
    }
    await tx.exec(UI_PLATFORM_SCHEMA_SQL);
    await tx.query(
      "INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING",
      [UI_PLATFORM_SCHEMA_VERSION],
    );
    return { applied: true, version: UI_PLATFORM_SCHEMA_VERSION };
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

function parseJsonArray(val: unknown): unknown[] {
  if (Array.isArray(val)) return val;
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseJsonStringArray(val: unknown): string[] {
  return parseJsonArray(val).map((v) => String(v));
}

function parseJsonObject(val: unknown): Record<string, unknown> {
  if (val && typeof val === "object" && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function parseJsonStringMap(val: unknown): Record<string, string> {
  const obj = parseJsonObject(val);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "string") {
      out[k] = v;
    }
  }
  return out;
}

function assertValidUuid(value: string, label: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new DatabaseConflictError(400, "INVALID_UUID", `Invalid ${label} UUID.`);
  }
}

interface UiPreferenceRow extends Record<string, unknown> {
  preference_id: string;
  tenant_id: string;
  workspace_id: string;
  user_id: string;
  page_key: string;
  elements_json: unknown;
  settings_json: unknown;
  is_locked: boolean;
  created_at: unknown;
  updated_at: unknown;
}

function mapPreferenceRow(row: UiPreferenceRow): UiPreferenceRecord {
  return {
    preference_id: row.preference_id,
    tenant_id: row.tenant_id,
    workspace_id: row.workspace_id,
    user_id: row.user_id,
    page_key: row.page_key,
    elements: parseJsonArray(row.elements_json),
    settings: parseJsonObject(row.settings_json),
    is_locked: Boolean(row.is_locked),
    created_at: toIsoTimestamp(row.created_at),
    updated_at: toIsoTimestamp(row.updated_at),
  };
}

interface UiFeedbackRow extends Record<string, unknown> {
  feedback_id: string;
  tenant_id: string;
  workspace_id: string;
  user_id: string;
  category: string;
  title: string;
  description: string;
  view_id: string | null;
  department: string | null;
  priority: string;
  status: string;
  triage_note: string | null;
  reviewed_by: string | null;
  reviewed_at: unknown;
  created_at: unknown;
  updated_at: unknown;
}

function mapFeedbackRow(row: UiFeedbackRow): UiFeedbackRecord {
  return {
    feedback_id: row.feedback_id,
    tenant_id: row.tenant_id,
    workspace_id: row.workspace_id,
    user_id: row.user_id,
    category: row.category as UiFeedbackCategory,
    title: row.title,
    description: row.description,
    view_id: row.view_id ?? null,
    department: row.department ?? null,
    priority: row.priority as UiFeedbackPriority,
    status: row.status as UiFeedbackStatus,
    triage_note: row.triage_note ?? null,
    reviewed_by: row.reviewed_by ?? null,
    reviewed_at: row.reviewed_at ? toIsoTimestamp(row.reviewed_at) : null,
    created_at: toIsoTimestamp(row.created_at),
    updated_at: toIsoTimestamp(row.updated_at),
  };
}

interface UiVisualOverrideRow extends Record<string, unknown> {
  tenant_id: string;
  component_id: string;
  css_vars_json: unknown;
  custom_css: string;
  active_revision_id: string | null;
  revision_number: number;
  updated_by: string;
  created_at: unknown;
  updated_at: unknown;
}

function mapOverrideRow(row: UiVisualOverrideRow): UiVisualOverrideRecord {
  return {
    componentId: row.component_id,
    cssVars: parseJsonStringMap(row.css_vars_json),
    customCss: row.custom_css ?? "",
    revisionNumber: Number(row.revision_number ?? 1),
    activeRevisionId: row.active_revision_id ?? null,
    updatedBy: row.updated_by,
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

interface UiVisualProposalRow extends Record<string, unknown> {
  proposal_id: string;
  tenant_id: string;
  component_id: string;
  prompt: string;
  proposed_css: string;
  proposed_vars_json: unknown;
  summary: string;
  warnings_json: unknown;
  status: string;
  created_by: string;
  created_at: unknown;
  updated_at: unknown;
}

function mapProposalRow(row: UiVisualProposalRow): UiVisualProposalRecord {
  return {
    proposalId: row.proposal_id,
    tenantId: row.tenant_id,
    componentId: row.component_id,
    prompt: row.prompt,
    proposedCss: row.proposed_css ?? "",
    proposedVars: parseJsonStringMap(row.proposed_vars_json),
    summary: row.summary,
    warnings: parseJsonStringArray(row.warnings_json),
    status: row.status as UiVisualProposalStatus,
    createdBy: row.created_by,
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

interface UiVisualRevisionRow extends Record<string, unknown> {
  revision_id: string;
  tenant_id: string;
  component_id: string;
  proposal_id: string | null;
  revision_number: number;
  previous_css: string;
  previous_vars_json: unknown;
  applied_css: string;
  applied_vars_json: unknown;
  summary: string;
  applied_by: string;
  is_active?: boolean;
  created_at: unknown;
}

function mapRevisionRow(row: UiVisualRevisionRow, defaultIsActive = false): UiVisualRevisionRecord {
  return {
    revisionId: row.revision_id,
    tenantId: row.tenant_id,
    componentId: row.component_id,
    proposalId: row.proposal_id ?? null,
    revisionNumber: Number(row.revision_number ?? 1),
    previousCss: row.previous_css ?? "",
    previousVars: parseJsonStringMap(row.previous_vars_json),
    appliedCss: row.applied_css ?? "",
    appliedVars: parseJsonStringMap(row.applied_vars_json),
    summary: row.summary,
    appliedBy: row.applied_by,
    isActive: row.is_active !== undefined ? Boolean(row.is_active) : defaultIsActive,
    createdAt: toIsoTimestamp(row.created_at),
  };
}

/**
 * Least-privilege PostgreSQL repository for UI preferences, feedback triage, and AI Visual Editor persistence.
 * Executes exclusively through SECURITY DEFINER RPC routines (table privileges revoked from app_runtime).
 */
export class UiPlatformRepository {
  private readonly db: PgDatabaseAdapter;

  constructor(db: PgDatabaseAdapter) {
    this.db = db;
  }

  // ---------------------------------------------------------------------------
  // Domain 1: UI Layout & Preferences
  // ---------------------------------------------------------------------------

  async getUiPreference(params: {
    tenantId: string;
    workspaceId: string;
    userId: string;
    pageKey: string;
  }): Promise<UiPreferenceRecord | null> {
    assertValidUuid(params.tenantId, "tenantId");
    assertValidUuid(params.workspaceId, "workspaceId");
    assertValidUuid(params.userId, "userId");
    return withTenantTransaction(
      this.db,
      params.tenantId,
      async (tx) => {
        const res = await tx.query<UiPreferenceRow>(
          "SELECT * FROM ui_pref_get($1::uuid, $2::uuid, $3::uuid, $4)",
          [params.tenantId, params.workspaceId, params.userId, params.pageKey],
        );
        return res.rows[0] ? mapPreferenceRow(res.rows[0]) : null;
      },
      params.workspaceId,
    );
  }

  async upsertUiPreference(params: {
    tenantId: string;
    workspaceId: string;
    userId: string;
    pageKey: string;
    elements: unknown[];
    settings: Record<string, unknown>;
    isLocked: boolean;
  }): Promise<UiPreferenceRecord> {
    assertValidUuid(params.tenantId, "tenantId");
    assertValidUuid(params.workspaceId, "workspaceId");
    assertValidUuid(params.userId, "userId");
    return withTenantTransaction(
      this.db,
      params.tenantId,
      async (tx) => {
        const res = await tx.query<UiPreferenceRow>(
          "SELECT * FROM ui_pref_upsert($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::jsonb, $7::jsonb, $8)",
          [
            randomUUID(),
            params.tenantId,
            params.workspaceId,
            params.userId,
            params.pageKey,
            JSON.stringify(params.elements),
            JSON.stringify(params.settings),
            params.isLocked,
          ],
        );
        const row = res.rows[0];
        if (!row) {
          throw new DatabaseConflictError(500, "UI_PREFERENCE_UPSERT_FAILED", "Failed to save UI preference.");
        }
        return mapPreferenceRow(row);
      },
      params.workspaceId,
    );
  }

  async deleteUiPreference(params: {
    tenantId: string;
    workspaceId: string;
    userId: string;
    pageKey: string;
  }): Promise<boolean> {
    assertValidUuid(params.tenantId, "tenantId");
    assertValidUuid(params.workspaceId, "workspaceId");
    assertValidUuid(params.userId, "userId");
    return withTenantTransaction(
      this.db,
      params.tenantId,
      async (tx) => {
        const res = await tx.query<{ deleted_count: number }>(
          "SELECT ui_pref_delete($1::uuid, $2::uuid, $3::uuid, $4) AS deleted_count",
          [params.tenantId, params.workspaceId, params.userId, params.pageKey],
        );
        return Number(res.rows[0]?.deleted_count ?? 0) > 0;
      },
      params.workspaceId,
    );
  }

  // ---------------------------------------------------------------------------
  // Domain 2: Feedback & Triage
  // ---------------------------------------------------------------------------

  async createFeedback(params: {
    tenantId: string;
    workspaceId: string;
    userId: string;
    category: UiFeedbackCategory;
    title: string;
    description: string;
    viewId: string | null;
    department: string | null;
    priority: UiFeedbackPriority;
  }): Promise<UiFeedbackRecord> {
    assertValidUuid(params.tenantId, "tenantId");
    assertValidUuid(params.workspaceId, "workspaceId");
    assertValidUuid(params.userId, "userId");
    return withTenantTransaction(
      this.db,
      params.tenantId,
      async (tx) => {
        const res = await tx.query<UiFeedbackRow>(
          "SELECT * FROM ui_feedback_create($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, $10)",
          [
            randomUUID(),
            params.tenantId,
            params.workspaceId,
            params.userId,
            params.category,
            params.title,
            params.description,
            params.viewId,
            params.department,
            params.priority,
          ],
        );
        const row = res.rows[0];
        if (!row) {
          throw new DatabaseConflictError(500, "FEEDBACK_CREATE_FAILED", "Failed to create feedback record.");
        }
        return mapFeedbackRow(row);
      },
      params.workspaceId,
    );
  }

  async listFeedback(params: {
    tenantId: string;
    workspaceId: string;
    userId: string;
    includeAll: boolean;
    status?: UiFeedbackStatus;
    category?: UiFeedbackCategory;
    priority?: UiFeedbackPriority;
    viewId?: string;
    department?: string;
    query?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: UiFeedbackRecord[]; counts: UiFeedbackCounts }> {
    assertValidUuid(params.tenantId, "tenantId");
    assertValidUuid(params.workspaceId, "workspaceId");
    assertValidUuid(params.userId, "userId");

    return withTenantTransaction(
      this.db,
      params.tenantId,
      async (tx) => {
        const itemsRes = await tx.query<UiFeedbackRow>(
          "SELECT * FROM ui_feedback_list($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
          [
            params.tenantId,
            params.workspaceId,
            params.userId,
            params.includeAll,
            params.status ?? null,
            params.category ?? null,
            params.priority ?? null,
            params.viewId ?? null,
            params.department ?? null,
            params.query ?? null,
            params.limit ?? 100,
            params.offset ?? 0,
          ],
        );
        const countsRes = await tx.query<{
          total: number;
          pending_count: number;
          new_count: number;
          reviewed_count: number;
          in_progress_count: number;
          resolved_count: number;
          dismissed_count: number;
          archived_count: number;
        }>("SELECT * FROM ui_feedback_counts($1::uuid, $2::uuid, $3::uuid, $4)", [
          params.tenantId,
          params.workspaceId,
          params.userId,
          params.includeAll,
        ]);

        const c = countsRes.rows[0];
        return {
          items: itemsRes.rows.map(mapFeedbackRow),
          counts: {
            total: Number(c?.total ?? 0),
            pending: Number(c?.pending_count ?? 0),
            new: Number(c?.new_count ?? 0),
            reviewed: Number(c?.reviewed_count ?? 0),
            in_progress: Number(c?.in_progress_count ?? 0),
            resolved: Number(c?.resolved_count ?? 0),
            dismissed: Number(c?.dismissed_count ?? 0),
            archived: Number(c?.archived_count ?? 0),
          },
        };
      },
      params.workspaceId,
    );
  }

  async triageFeedback(params: {
    tenantId: string;
    workspaceId: string;
    feedbackId: string;
    reviewedBy: string;
    status?: UiFeedbackStatus;
    triageNote?: string | null;
    updateTriageNote?: boolean;
    priority?: UiFeedbackPriority;
    category?: UiFeedbackCategory;
    title?: string;
  }): Promise<UiFeedbackRecord | null> {
    assertValidUuid(params.tenantId, "tenantId");
    assertValidUuid(params.workspaceId, "workspaceId");
    assertValidUuid(params.reviewedBy, "reviewedBy");
    if (!UUID_PATTERN.test(params.feedbackId)) {
      return null;
    }

    return withTenantTransaction(
      this.db,
      params.tenantId,
      async (tx) => {
        const res = await tx.query<UiFeedbackRow>(
          "SELECT * FROM ui_feedback_triage($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, $10)",
          [
            params.tenantId,
            params.workspaceId,
            params.feedbackId,
            params.reviewedBy,
            params.status ?? null,
            params.triageNote ?? null,
            Boolean(params.updateTriageNote),
            params.priority ?? null,
            params.category ?? null,
            params.title ?? null,
          ],
        );
        return res.rows[0] ? mapFeedbackRow(res.rows[0]) : null;
      },
      params.workspaceId,
    );
  }

  // ---------------------------------------------------------------------------
  // Domain 3: AI Visual Editor Overrides, Proposals & Revisions
  // ---------------------------------------------------------------------------

  private async listVisualOverridesWithExecutor(
    executor: PgQueryExecutor,
    tenantId: string,
  ): Promise<Record<string, UiVisualOverrideRecord>> {
    const res = await executor.query<UiVisualOverrideRow>(
      "SELECT * FROM ui_visual_list_overrides($1::uuid)",
      [tenantId],
    );
    const out: Record<string, UiVisualOverrideRecord> = {};
    for (const row of res.rows) {
      const mapped = mapOverrideRow(row);
      out[mapped.componentId] = mapped;
    }
    return out;
  }

  async listVisualOverrides(tenantId: string): Promise<Record<string, UiVisualOverrideRecord>> {
    assertValidUuid(tenantId, "tenantId");
    return withTenantTransaction(this.db, tenantId, (tx) => this.listVisualOverridesWithExecutor(tx, tenantId));
  }

  async createVisualProposal(params: {
    tenantId: string;
    componentId: string;
    prompt: string;
    proposedCss: string;
    proposedVars: Record<string, string>;
    summary: string;
    warnings: string[];
    createdBy: string;
    supersedeProposalId?: string | null;
  }): Promise<UiVisualProposalRecord> {
    assertValidUuid(params.tenantId, "tenantId");
    assertValidUuid(params.createdBy, "createdBy");
    const supersedeId =
      params.supersedeProposalId && UUID_PATTERN.test(params.supersedeProposalId)
        ? params.supersedeProposalId
        : null;
    return withTenantTransaction(this.db, params.tenantId, async (tx) => {
      const res = await tx.query<UiVisualProposalRow>(
        "SELECT * FROM ui_visual_create_proposal($1::uuid, $2::uuid, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9::uuid, $10::uuid)",
        [
          randomUUID(),
          params.tenantId,
          params.componentId,
          params.prompt,
          params.proposedCss,
          JSON.stringify(params.proposedVars),
          params.summary,
          JSON.stringify(params.warnings),
          params.createdBy,
          supersedeId,
        ],
      );
      const row = res.rows[0];
      if (!row) {
        throw new DatabaseConflictError(500, "PROPOSAL_CREATE_FAILED", "Failed to persist visual edit proposal.");
      }
      return mapProposalRow(row);
    });
  }

  async getVisualProposal(tenantId: string, proposalId: string): Promise<UiVisualProposalRecord | null> {
    assertValidUuid(tenantId, "tenantId");
    if (!UUID_PATTERN.test(proposalId)) return null;
    return withTenantTransaction(this.db, tenantId, async (tx) => {
      const res = await tx.query<UiVisualProposalRow>(
        "SELECT * FROM ui_visual_get_proposal($1::uuid, $2::uuid)",
        [tenantId, proposalId],
      );
      return res.rows[0] ? mapProposalRow(res.rows[0]) : null;
    });
  }

  async discardVisualProposal(tenantId: string, proposalId: string): Promise<UiVisualProposalRecord> {
    assertValidUuid(tenantId, "tenantId");
    if (!UUID_PATTERN.test(proposalId)) {
      throw new DatabaseConflictError(404, "PROPOSAL_NOT_FOUND", "Visual edit proposal not found.");
    }
    return withTenantTransaction(this.db, tenantId, async (tx) => {
      const res = await tx.query<UiVisualProposalRow & { outcome: string }>(
        "SELECT * FROM ui_visual_discard_proposal($1::uuid, $2::uuid)",
        [tenantId, proposalId],
      );
      const row = res.rows[0];
      if (!row || row.outcome === "not_found") {
        throw new DatabaseConflictError(404, "PROPOSAL_NOT_FOUND", "Visual edit proposal not found.");
      }
      if (row.outcome === "conflict") {
        throw new DatabaseConflictError(
          409,
          "PROPOSAL_CONFLICT",
          `Visual edit proposal cannot be discarded in status '${row.status}'.`,
        );
      }
      return mapProposalRow(row);
    });
  }

  async applyVisualProposal(params: {
    tenantId: string;
    proposalId: string;
    appliedBy: string;
  }): Promise<{
    revision: UiVisualRevisionRecord;
    overrides: Record<string, UiVisualOverrideRecord>;
  }> {
    assertValidUuid(params.tenantId, "tenantId");
    assertValidUuid(params.appliedBy, "appliedBy");
    if (!UUID_PATTERN.test(params.proposalId)) {
      throw new DatabaseConflictError(404, "PROPOSAL_NOT_FOUND", "Visual edit proposal not found.");
    }
    return withTenantTransaction(this.db, params.tenantId, async (tx) => {
      const res = await tx.query<UiVisualRevisionRow & { outcome: string }>(
        "SELECT * FROM ui_visual_apply_proposal($1::uuid, $2::uuid, $3::uuid, $4::uuid)",
        [params.tenantId, params.proposalId, randomUUID(), params.appliedBy],
      );
      const row = res.rows[0];
      if (!row || row.outcome === "not_found") {
        throw new DatabaseConflictError(404, "PROPOSAL_NOT_FOUND", "Visual edit proposal not found.");
      }
      if (row.outcome === "conflict") {
        throw new DatabaseConflictError(
          409,
          "PROPOSAL_CONFLICT",
          `Visual edit proposal cannot be applied in status '${row.summary}'.`,
        );
      }
      const overrides = await this.listVisualOverridesWithExecutor(tx, params.tenantId);
      const isActive = overrides[row.component_id]?.activeRevisionId === row.revision_id;
      return {
        revision: mapRevisionRow(row, isActive),
        overrides,
      };
    });
  }

  async listVisualRevisions(
    tenantId: string,
    options: { componentId?: string; limit?: number } = {},
  ): Promise<UiVisualRevisionRecord[]> {
    assertValidUuid(tenantId, "tenantId");
    return withTenantTransaction(this.db, tenantId, async (tx) => {
      const res = await tx.query<UiVisualRevisionRow>(
        "SELECT * FROM ui_visual_list_revisions($1::uuid, $2, $3)",
        [tenantId, options.componentId ?? null, options.limit ?? 50],
      );
      return res.rows.map((row) => mapRevisionRow(row));
    });
  }

  async rollbackVisualRevision(params: {
    tenantId: string;
    revisionId: string;
    appliedBy: string;
    isValidComponentId?: (id: string) => boolean;
  }): Promise<{
    revision: UiVisualRevisionRecord;
    overrides: Record<string, UiVisualOverrideRecord>;
  }> {
    assertValidUuid(params.tenantId, "tenantId");
    assertValidUuid(params.appliedBy, "appliedBy");
    if (params.revisionId.startsWith("default:")) {
      const componentId = params.revisionId.slice("default:".length);
      if (params.isValidComponentId && !params.isValidComponentId(componentId)) {
        throw new DatabaseConflictError(400, "INVALID_COMPONENT", `Unknown component '${componentId}'.`);
      }
      return this.resetVisualComponent({
        tenantId: params.tenantId,
        componentId,
        appliedBy: params.appliedBy,
        summary: "Rolled back to workspace default styling",
      });
    }
    if (!UUID_PATTERN.test(params.revisionId)) {
      throw new DatabaseConflictError(404, "REVISION_NOT_FOUND", "Visual edit revision not found.");
    }
    return withTenantTransaction(this.db, params.tenantId, async (tx) => {
      const res = await tx.query<UiVisualRevisionRow & { outcome: string }>(
        "SELECT * FROM ui_visual_rollback_revision($1::uuid, $2::uuid, $3::uuid, $4::uuid)",
        [params.tenantId, params.revisionId, randomUUID(), params.appliedBy],
      );
      const row = res.rows[0];
      if (!row || row.outcome === "not_found") {
        throw new DatabaseConflictError(404, "REVISION_NOT_FOUND", "Visual edit revision not found.");
      }
      const overrides = await this.listVisualOverridesWithExecutor(tx, params.tenantId);
      const isActive = overrides[row.component_id]?.activeRevisionId === row.revision_id;
      return {
        revision: mapRevisionRow(row, isActive),
        overrides,
      };
    });
  }

  async resetVisualComponent(params: {
    tenantId: string;
    componentId: string;
    appliedBy: string;
    summary?: string;
  }): Promise<{
    revision: UiVisualRevisionRecord;
    overrides: Record<string, UiVisualOverrideRecord>;
  }> {
    assertValidUuid(params.tenantId, "tenantId");
    assertValidUuid(params.appliedBy, "appliedBy");
    return withTenantTransaction(this.db, params.tenantId, async (tx) => {
      const res = await tx.query<UiVisualRevisionRow>(
        "SELECT * FROM ui_visual_reset_component($1::uuid, $2, $3::uuid, $4::uuid, $5)",
        [
          params.tenantId,
          params.componentId,
          randomUUID(),
          params.appliedBy,
          params.summary ?? "Reset component styling to workspace defaults",
        ],
      );
      const row = res.rows[0];
      if (!row) {
        throw new DatabaseConflictError(500, "RESET_FAILED", "Failed to reset component styling.");
      }
      const overrides = await this.listVisualOverridesWithExecutor(tx, params.tenantId);
      return {
        revision: mapRevisionRow(row, false),
        overrides,
      };
    });
  }
}
