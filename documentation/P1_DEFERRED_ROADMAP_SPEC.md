# Deferred P1 Technical Specification & `24` `FORCE RLS` Invariant Architecture

- **Status:** Deferred P1 Technical Specification — **Architecture & Scoping Only (Fail-Closed HTTP `423` Pending Stage 4, `S1 -> S2 -> S3` Exit & Explicit Founder/CTO P1 Authorization)**
- **Authority & Traceability:** Preserves 100% of the `51` original parent requirements (`46 P0`, `5 P1`) and `313` canonical acceptance tests under `CR-008` (`APPROVAL-01`, `APPROVAL-02`).
- **Companion Specifications:**
  - `documentation/DEVELOPMENT_ROADMAP.md` (canonical phase & gate sequence)
  - `documentation/REQUIREMENTS_TRACEABILITY_MATRIX.md` (`51` parents / `313` tests verified by live `RC-T07` parser)
  - `documentation/REQUIREMENTS_REGISTER.md` (change control `CR-001`..`CR-008` & P1 subrequirements)
  - `documentation/TECHNICAL_DECISIONS.md` (`ADR-P1-RLS-01` Draft ADR)
  - `documentation/SLICE_S1_S3_IMPLEMENTATION_BLUEPRINT.md` (prerequisite `S1 -> S2 -> S3` production blueprint)
  - `documentation/D2_POSTGRESQL_DESIGN.md`, `documentation/WORKFLOW_EXECUTION_SPECIFICATION.md`, `documentation/BI_REFRESH_AND_PUBLICATION_POLICY.md`, `documentation/SECURITY_MODEL.md`, `AGENTS.md`
- **Scope & Read-Only Boundary Note (`RC-P1-05`):** All P1 features remain strictly unimplemented / locked fail-closed (HTTP `423`) in the current baseline. All `RC-P1-05` (`VOC-03`) specifications below are derived solely from canonical roadmap, RTM, voice benchmark (`documentation/VOICE_BENCHMARK.md`), and consolidation test contracts (`tests/v14-rc00-consolidation-and-tf01.test.ts`); `engines/speech/` was not inspected or modified.

---

## 1. Complete Deferred P1 Scope & Acceptance Matrix

Every deferred P1 roadmap test ID and subrequirement (`RC-P1-01..05`, `BI-T33`, `BI-T34`, `INT-04.01..03`) is mapped verbatim against `documentation/AI_Office_Suite_FR12_FR13_Main_Research_Report_V1.4.md`, `documentation/DEVELOPMENT_ROADMAP.md`, `documentation/BI_ACCEPTANCE_MATRIX.md`, `documentation/INTEGRATION_ACCEPTANCE_MATRIX.md`, and `documentation/REQUIREMENTS_TRACEABILITY_MATRIX.md`.

### 1.1 Primary Deferred P1 Specifications

| P1 Test / Sub-ID | Parent & Workstream | Roadmap Phase | Canonical Scope & V1.4 Acceptance Criteria | Prerequisites & Current Baseline Status |
| :--- | :--- | :--- | :--- | :--- |
| **`RC-P1-01`** | `DOC-05` (P1, FR-02 Document Studio) | Post-`D3..D6` | Approved tracked changes & comments interchange, mail merge / structured data binding, and content-control profile (`<w:sdt>` currently detected & flagged on import); reference DOCX round-trip, revision/permission safety, and zero silent loss (`V1.4` L453, L535). | Requires `DOC-01..04`, `D3..D6`, `TF-02` (desktop Word QA), P1 authorization. **Current:** `PLANNED_P1` (`tests/v14-rc00-consolidation-and-tf01.test.ts`). |
| **`RC-P1-02`** | `SHT-06` (P1, FR-03 Spreadsheet; `SHT-06.01..03`, `SHT-AI-10`, `SHT-VOICE-08`) | Post-`SS-01..05` | Supported PivotTables (currently detected & flagged on import), what-if / scenario modeling, and extended enterprise formula catalog; varied inputs, zero aggregation drift, preserve original assumptions and interoperability profile (`V1.4` L459, L536). | Requires `SHT-02`, `ANA`, `SS-01..05`, `TF-03` (`APPROVAL-04` commercial grid/formula license), P1 authorization. **Current:** `PLANNED_P1`. |
| **`RC-P1-03`** | `ANA-04` (P1, FR-05 Business Analysis; `ANA-04.01..05`, `ANA-AI-08`, `ANA-VOICE-05`) | `AN-08` / Post-`AN-01..07` | Advanced relationship/grain & semantic models (`ANA-04.01`), Business Scenario Lab (`ANA-04.02`), forecasting with time-ordered held-out evaluation, naive benchmark, error/uncertainty intervals, and insufficient-history behavior (`ANA-04.03`), multiple regression & hypothesis tests (`ANA-04.04`), and governed external data connectors (`ANA-04.05`). Forecast outputs remain strictly isolated from certified historical metrics (`RSL-03`, `V1.4` L430, L469, L537). *(Note: exploratory OLS/scenario helpers in `engines/analytics/src/dataExplorerEngine.ts` must remain strictly separated from certified `FIN-POL-V1` metrics.)* | Requires `DAT`, `BI`, `AN-01..07`, `DP-01+`, `FIN-POL-V1`, P1 authorization. **Current:** `PLANNED_P1`. |
| **`RC-P1-04`** | `INT-04` (P1, FR-08 Cross-Module Integration; `INT-04.01..03`, `INT-AI-08`, `INT-VOICE-05`) | **`XI-10`** | Approved recurring refresh with explicit scope, schedule, stale/failure state, and deduplicated trigger events; **strictly no automatic publication**; immediate actor revocation/cancellation enforcement and authorized recipient filtering (`V1.4` L479, L538; directly linked to `BI-T33..T34`). | Requires `INT-01..03`, `XI-01..09`, `PLT-05` (`pa_jobs`), `ENG-BI-01..10`, P1 authorization. **Current:** `PLANNED_P1`. |
| **`INT-04.01`** | `INT-04` (FR-08 Cross-Module Integration) | **`XI-10`** | **Scheduled linked-content refresh:** recurring draft-only refresh of `LinkedObjectBinding` targets across Spreadsheet, Document, Dashboard, and Presentation drafts with deduplicated window triggers, failure retention, and zero mutation of `pinned_snapshot` published packages (`documentation/INTEGRATION_ACCEPTANCE_MATRIX.md` L34). | Requires `XI-05` durable workflows, `pa_jobs`, `BI-T34`, P1 authorization. **Current:** `PENDING P1`. |
| **`INT-04.02`** | `INT-04` (FR-08 Cross-Module Integration) | **`XI-10`** | **Visual workflow builder:** governed DAG authoring surface compiling strictly onto allowlisted `WorkflowDefinition` steps (no arbitrary code/SQL execution), preserving per-step live RBAC re-authorization (`INT-T11`), `xi_workflow_runs` crash/rehydrate durability (`INT-T14`), and mandatory human approval before publication (`INT-T17`). | Requires `XI-05`, `XI-07`, `engines/integration/src/aiWorkflowPlanner.ts`, P1 authorization. **Current:** `PENDING P1`. |
| **`INT-04.03`** | `INT-04` (FR-08 Cross-Module Integration) | **`XI-10`** | **External connectors:** governed outbound publication & integration delivery targets (HTTPS webhooks, email dispatch, external ERP/MCP servers) extending `xi_outbox_events` beyond `internal_outbox` under SSRF, secret-isolation, and policy controls. | Requires `XI-06` (`xi_outbox_events`), SSRF guards, HTTP `423` unlock, MFA/RBAC, P1 authorization. **Current:** `PENDING P1` (locked fail-closed `423`). |
| **`RC-P1-05`** | `VOC-03` (P1, FR-10 Voice Intelligence; `VOC-03.01..07`) | Post-`VI-01+` | Real-time streaming partials (`VOC-03.01`), bilingual EN/KM TTS (`VOC-03.02`), VAD & barge-in (`VOC-03.03`), within-utterance EN/KM code-switching (`VOC-03.04`), custom pronunciation lexicon (`VOC-03.05`), continuous multi-turn hands-free workflow (`VOC-03.06`), and live native `km-KH` corpus evaluation (`VOC-03.07`); separates playback cancellation from business-operation cancellation, prohibits partial-event mutations, and enforces zero-retention privacy & session budgets (`V1.4` L489, L539). | Requires `VOC-01..02`, `TF-09` consented native `km-KH` corpus (`APPROVAL-03`/`APPROVAL-07`), `VI-01+`, P1 authorization. **Current:** **`VERIFIED_FAIL_CLOSED`** — all `7` `P1VoiceFeatureId` gates throw HTTP `423` (`6x P1_VOICE_FEATURE_GATED`, `1x CONSENTED_CORPUS_PENDING`) in `tests/v14-rc00-consolidation-and-tf01.test.ts` L760–777. |
| **`BI-T33`** | `BI-03` (`BI-03.11`, FR-07 Intelligence Studio) | **`ENG-BI-11`** | **Governed KPI threshold alert (P1):** evaluates certified fresh FR-05 metric on schedule or dataset manifest advance; enforces alert event deduplication, configurable cooldown window, and per-recipient RBAC + `DataScopePolicy` (`allowedDepartments`, `allowedColumns`) intersection so restricted numbers never leak to unauthorized recipients (`documentation/BI_ACCEPTANCE_MATRIX.md` L41, `documentation/BI_REFRESH_AND_PUBLICATION_POLICY.md` L21, `V1.4` L853). | Requires `BI-01..03`, `ENG-BI-01..10`, `pa_jobs`, `DataScopePolicy`, `BI-T34`, P1 authorization. **Current:** `PLANNED_P1`. |
| **`BI-T34`** | `BI-03` (`BI-03.10`, FR-07 Intelligence Studio) | **`ENG-BI-11`** | **Scheduled automated BI refresh (P1):** validates target certified dataset manifest version, records refresh execution history, retains `previousGoodManifestVersion` with explicit `STALE_MANIFEST_RETAINED` warning on failure/cancellation (`BI-T21` parity), re-evaluates actor/policy revocation, and mutates **draft reports only** — never auto-publishes `PublishedBiSnapshot` (`documentation/BI_ACCEPTANCE_MATRIX.md` L42, `documentation/BI_REFRESH_AND_PUBLICATION_POLICY.md` L21, `V1.4` L854). | Requires `BI-01..03`, `ENG-BI-01..10`, `pa_jobs`, `INT-04.01`, P1 authorization. **Current:** `PLANNED_P1`. |

### 1.2 Companion Deferred P1 Subrequirements of P0 Parents (Preserved for Traceability)

Per `documentation/REQUIREMENTS_REGISTER.md` (L20, L39–41, L72–77), the following P1 subrequirements retain their original IDs and require feature-specific tests and authorization before activation:
- **Workspace:** `WS-13` (advanced real-time collaboration), `WS-14` (scheduled recurring workflows), `WS-15` (desktop & self-hosted air-gapped deployment).
- **Intelligence & Presentations:** `BI-01.12`, `BI-02.09..10`, `BI-03.12` (advanced visuals/expansion); `PPT-01.11`, `PPT-02.06`, `PPT-03.07`, `PPT-AI-10`, `PPT-VOICE-06..07`.
- **AI Core & Platform Admin:** `AI-04.06`, `AI-05.06`; `PLT-01.10` (external OIDC/SCIM federation), `PLT-02.06`, `PLT-06.07` (live Stripe/billing webhook integration).

---

## 2. Dependency Order & Phased Execution Graph

P1 engineering MUST NOT start until Stage 4 external feasibility gates (`TF-02..TF-12`) and progressive P0 production slices (`S1 -> S2 -> S3`) pass exit review and Founder/CTO issues explicit P1 authorization.

```mermaid
flowchart TD
    S4["Stage 4 External Gates (TF-02..TF-12, APPROVAL-03..05, 07)"]
    S1["Slice S1: Document-First Production (D3..D6, DOC-01..03, PLT-01..04)"]
    S2["Slice S2: Numerical Intelligence (SS-01..12, DP-01..12, AN-01..09, PLT-05..06)"]
    S3["Slice S3: Integrated Reporting (PS-01..12, ENG-BI-01..10, XI-01..09)"]
    P1GATE["Founder/CTO P1 Authorization Gate (Unlock Targeted HTTP 423 Flags)"]

    W_FOUND["Wave P1-A: Auxiliary P1 RPC Schema, DB JobRunner/Outbox, Backup v4"]
    DOC05["RC-P1-01 (DOC-05: Track Changes, Mail Merge, Content Controls)"]
    SHT06["RC-P1-02 (SHT-06: PivotTables, What-If, Extended Formulas)"]
    ANA04["RC-P1-03 (ANA-04: Forecasting, Backtesting, Scenario Lab, Connectors)"]
    BIT34["BI-T34 (ENG-BI-11: Scheduled BI Draft Refresh)"]
    BIT33["BI-T33 (ENG-BI-11: Governed KPI Threshold Alerts)"]
    INT41["INT-04.01 (XI-10: Scheduled Linked-Content Refresh)"]
    INT42["INT-04.02 (XI-10: Visual Workflow Builder DAG)"]
    INT43["INT-04.03 (XI-10: External Outbound Connectors)"]
    RCP14["RC-P1-04 (INT-04: Recurring Automation Acceptance Gate)"]
    TF09["TF-09 Consented Native km-KH Speech Corpus"]
    VOC03["RC-P1-05 (VOC-03: Streaming, EN/KM TTS, Barge-In, Code-Switch)"]

    S4 --> S1
    S1 --> S2
    S2 --> S3
    S3 --> P1GATE
    P1GATE --> W_FOUND

    W_FOUND --> DOC05
    W_FOUND --> SHT06
    W_FOUND --> ANA04
    W_FOUND --> BIT34
    BIT34 --> BIT33
    BIT34 --> INT41
    W_FOUND --> INT42
    W_FOUND --> INT43
    INT41 --> RCP14
    BIT33 --> RCP14
    INT42 --> RCP14
    INT43 --> RCP14

    S4 --> TF09
    P1GATE --> VOC03
    TF09 --> VOC03
```

### Phased Rollout Waves (Post-P1 Authorization)

| Wave | Scope | Hard Exit Gate |
| :--- | :--- | :--- |
| **Wave P1-A (Platform Foundations)** | Additive P1 auxiliary schema (`84102008+`) + `verifyDatabaseRlsReadiness()` zero-privilege checks; dedicated DB-backed `jobRunner` + `xi_outbox_events` dispatcher; `snapshotVersion: 4` logical backup/restore parity; dual-activation HTTP `423` policy framework. | `24` `FORCE RLS` invariant preserved; zero regressions across all 53+ suites; `PLT-T35`/`RC-T06` backup/restore parity verified. |
| **Wave P1-B (Governed Automation & BI)** | `BI-T34` scheduled BI draft refresh -> `INT-04.01` scheduled linked-content refresh -> `BI-T33` governed KPI threshold alerts -> `INT-04.02` visual workflow builder DAG. | `BI-T33`, `BI-T34`, `INT-04.01`, `INT-04.02` passing; zero auto-publication proven; revocation/cooldown/dedup verified. |
| **Wave P1-C (Connectors & Studio Expansion)** | `INT-04.03` external outbound connectors (SSRF + MFA + `423` unlock), `RC-P1-01` (`DOC-05`), `RC-P1-02` (`SHT-06`), `RC-P1-03` (`ANA-04`). | `RC-P1-01..04` passing; desktop Word/Excel round-trip verified; SSRF/DNS-rebinding pentest passed; certified vs forecast isolation verified. |
| **Wave P1-D (Conversational Voice)** | `RC-P1-05` (`VOC-03.01..07`) after `TF-09` consented native `km-KH` speech corpus & `VI-01+` completion. | `RC-P1-05` real EN/KM intelligibility, barge-in separation, zero partial-event mutation, and budget controls verified. |

---

## 3. Verified `24` `FORCE RLS` Invariant & P1 Schema Strategy (`AGENTS.md` Rule 3)

### 3.1 Exact Verified Inventory of All `24` `FORCE ROW LEVEL SECURITY` Tables

Every table below enforces `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` with fail-closed `NULLIF(current_setting('app.current_tenant_id', true), '')::uuid` executed inside `withTenantTransaction()` (`platform/database/src/schema.ts` L848–874) under `SET LOCAL ROLE app_runtime`.

| # | Group | Table Name | Defining File & Advisory Lock | RLS Scope & `app_runtime` Immutability |
| :-: | :--- | :--- | :--- | :--- |
| 1 | Core (8) | `organizations` | `platform/database/src/schema.ts` (`2026.11.v2.2-core`, lock `84102001`) | Tenant-only (`SELECT, INSERT, UPDATE`) |
| 2 | Core (8) | `memberships` | `platform/database/src/schema.ts` | Tenant + optional workspace (`SELECT, INSERT, UPDATE`) |
| 3 | Core (8) | `workspaces` | `platform/database/src/schema.ts` | Tenant + optional workspace (`SELECT, INSERT, UPDATE`) |
| 4 | Core (8) | `documents` | `platform/database/src/schema.ts` | Tenant + optional workspace (`SELECT, INSERT, UPDATE`) |
| 5 | Core (8) | `document_versions` | `platform/database/src/schema.ts` | Tenant + `EXISTS` workspace on `documents`; **`REVOKE UPDATE, DELETE`** |
| 6 | Core (8) | `idempotency_keys` | `platform/database/src/schema.ts` | Tenant-only (`SELECT, INSERT, UPDATE, DELETE`) |
| 7 | Core (8) | `audit_logs` | `platform/database/src/schema.ts` | Tenant + optional workspace; **`REVOKE UPDATE, DELETE`** |
| 8 | Core (8) | `ai_applied_operations` | `platform/database/src/schema.ts` | Tenant + optional workspace; **`REVOKE UPDATE, DELETE`** |
| 9 | XI (7) | `xi_artifacts` | `engines/integration/src/pgPersistence.ts` (`2026.11.v3-xi`, lock `84102002`) | Tenant + optional workspace (`SELECT, INSERT, UPDATE`) |
| 10 | XI (7) | `xi_artifact_revisions` | `engines/integration/src/pgPersistence.ts` | Tenant + nullable/opt workspace; additive `payload_json`; **`REVOKE UPDATE, DELETE`** |
| 11 | XI (7) | `xi_dependency_edges` | `engines/integration/src/pgPersistence.ts` | Tenant + optional workspace (`SELECT, INSERT, UPDATE`) |
| 12 | XI (7) | `xi_workflow_runs` | `engines/integration/src/pgPersistence.ts` | Tenant + optional workspace; `UNIQUE(tenant_id, workspace_id, idempotency_key)` |
| 13 | XI (7) | `xi_reporting_packages` | `engines/integration/src/pgPersistence.ts` | Tenant + optional workspace (`SELECT, INSERT, UPDATE`) |
| 14 | XI (7) | `xi_package_approvals` | `engines/integration/src/pgPersistence.ts` | Tenant + nullable/opt workspace; **`REVOKE DELETE`** |
| 15 | XI (7) | `xi_outbox_events` | `engines/integration/src/pgPersistence.ts` | Tenant + nullable/opt workspace; `UNIQUE(tenant_id, idempotency_key)`; **`REVOKE DELETE`** |
| 16 | PA-00 (9) | `pa_invitations` | `platform/database/src/paSchema.ts` (`2026.11.v3.2-pa00`, lock `84102003`) | Tenant + optional workspace (`SELECT, INSERT, UPDATE`) |
| 17 | PA-00 (9) | `pa_tenant_subscriptions` | `platform/database/src/paSchema.ts` | Tenant-only (`SELECT, INSERT, UPDATE`) |
| 18 | PA-00 (9) | `pa_usage_reservations` | `platform/database/src/paSchema.ts` | Tenant-only (`SELECT, INSERT, UPDATE`) |
| 19 | PA-00 (9) | `pa_usage_ledger` | `platform/database/src/paSchema.ts` | Tenant-only; **`REVOKE UPDATE, DELETE`** |
| 20 | PA-00 (9) | `pa_billing_webhooks` | `platform/database/src/paSchema.ts` | Tenant-only (`SELECT, INSERT, UPDATE`) |
| 21 | PA-00 (9) | `pa_file_objects` | `platform/database/src/paSchema.ts` | Tenant + optional workspace (`SELECT, INSERT, UPDATE, DELETE`) |
| 22 | PA-00 (9) | `pa_jobs` | `platform/database/src/paSchema.ts` | Tenant + optional workspace; fenced-lease queue (`SELECT, INSERT, UPDATE`) |
| 23 | PA-00 (9) | `pa_ai_policies` | `platform/database/src/paSchema.ts` | Tenant-only (`SELECT, INSERT, UPDATE`) |
| 24 | PA-00 (9) | `pa_voice_policies` | `platform/database/src/paSchema.ts` | Tenant-only (`SELECT, INSERT, UPDATE`) |

*(Non-RLS global/metadata tables: `schema_migrations`, `migration_batches`, and `pa_plan_versions` [`GRANT SELECT TO app_runtime`].)*

### 3.2 Exact Files, Runtime Probes & Test Suites Asserting the `24` Invariant

- **Runtime & CLI Probes:**
  1. `platform/database/src/schema.ts` L731–839 (`CORE_RLS_TABLES` [8], `verifyDatabaseRlsReadiness` — verifies `app_runtime` non-superuser/`NOBYPASSRLS`, zero direct `app_runtime` privileges on `users.password_hash`, `revoked_session_tokens`, `api_rate_limits`, `mcp_oauth_tokens`, and all 8 Core `FORCE RLS` tables).
  2. `platform/database/src/paSchema.ts` L6–16, L423–442 (`PA_RLS_TABLES` [9], `verifyPaRlsReadiness`).
  3. `apps/api/src/app.ts` L702–723 (`GET /api/ready` combines `verifyDatabaseRlsReadiness` + `verifyPaRlsReadiness`).
  4. `scripts/db-cli.mjs` L25–53, L113–172 (`ALL_TENANT_RLS_TABLES` [24], `cmdVerifyRls`, immutable/append-only grant verification).
- **Automated Test Suites (`7` suites asserting `24`):**
  1. `tests/d2-live-postgres16-rls.test.ts` L225–259 (`expect(expectedRlsTables).toHaveLength(24)` + live PostgreSQL 16 `pg_class` verification).
  2. `tests/m5-m6-studios-packages.test.ts` L697–722 (`pg_class` `relrowsecurity = true AND relforcerowsecurity = true` -> `toHaveLength(24)`).
  3. `tests/embedded-mcp-server.test.ts` L601–620 (`COUNT(*) WHERE relforcerowsecurity = true` -> `toBe(24)` + verifies `mcp_external_servers` has `can_ext: false, rel_rls: false`).
  4. `tests/ui-platform-routes.test.ts` L718–761 (`forceRlsRes.rows` -> `toHaveLength(24)` + verifies zero direct `app_runtime` privileges & `permission denied` on all 5 UI platform tables).
  5. `tests/ux-telemetry-routes.test.ts` L567–600 (`forceRlsRes.rows` -> `toHaveLength(24)` + verifies zero direct `app_runtime` privileges & `permission denied` on `ux_telemetry_events`).
  6. `tests/wp5-supplychain-devops-ci.test.ts` L108–114 (`PA_RLS_TABLES` length `9`, `scripts/db-cli.mjs`, docs assert `24` tenant-scoped tables).
  7. `tests/r2-wp5-qa-supplychain-devops.test.ts` L133–136 (`documentation/DEVOPS_RUNBOOK.md` and `documentation/SECURITY_AUDIT_REPORT.md` assert `24` tenant-scoped tables).

### 3.3 Exact Auxiliary `SECURITY DEFINER` Tables (`13` Tables) & How They Preserve the `24` Invariant

All `13` auxiliary tables below deliberately omit `FORCE ROW LEVEL SECURITY` (keeping `COUNT(relforcerowsecurity = true) = 24`) while maintaining equivalent fail-closed tenant isolation via:
1. `REVOKE ALL ON TABLE <tbl> FROM app_runtime` (direct SQL by `app_runtime` fails with `permission denied`),
2. Narrow `SECURITY DEFINER SET search_path = public, pg_temp` SQL routines (`REVOKE ALL ON FUNCTION ... FROM PUBLIC; GRANT EXECUTE ON FUNCTION ... TO app_runtime`),
3. Mandatory validated UUID `p_tenant_id` / `p_workspace_id` parameters enforced in every query predicate, and
4. Composite foreign keys to `organizations(tenant_id)` and `workspaces(tenant_id, workspace_id)`.

| Schema Module | Advisory Lock | Auxiliary Tables (`13` total) | Exposed `SECURITY DEFINER` RPC Surface |
| :--- | :---: | :--- | :--- |
| `platform/database/src/schema.ts` | `84102001` | `users` (column-level `SELECT` excluding `password_hash`), `revoked_session_tokens`, `api_rate_limits` | `auth_lookup_user_for_login`, `auth_bump_user_token_version`, `auth_count_other_active_tenant_memberships`, `auth_revoke_session_jti`, `auth_is_session_jti_revoked`, `rate_limit_check_and_increment`, `rate_limit_prune_expired` |
| `platform/database/src/mcpOAuthSchema.ts` | `84102005` | `mcp_oauth_clients`, `mcp_oauth_auth_codes`, `mcp_oauth_tokens`, `mcp_external_servers` | `13` `mcp_oauth_*` + `mcp_upsert/list/delete_external_server` RPCs |
| `platform/database/src/uiPlatformSchema.ts` | `84102006` | `user_ui_preferences`, `user_feedback`, `ui_visual_overrides`, `ui_visual_proposals`, `ui_visual_revisions` | `15` `ui_pref_*`, `ui_feedback_*`, `ui_visual_*` RPCs |
| `platform/database/src/uxTelemetrySchema.ts` | `84102007` | `ux_telemetry_events` | `4` `ux_telemetry_*` RPCs |

### 3.4 P1 Schema Strategy: Option 1 (Recommended) vs. Option 2 (`ADR-P1-RLS-01`)

#### Option 1 — Recommended Default: Preserve Exact `24` `FORCE RLS` + Auxiliary `SECURITY DEFINER` RPCs
- **Execution, Revision, Outbox & Audit Reuse (`24` `FORCE RLS` tables):** Route all P1 runtime executions through `pa_jobs`, artifact versions/payloads through `xi_artifacts` + `xi_artifact_revisions.payload_json` (and `documents`/`document_versions`), multi-step executions through `xi_workflow_runs`, publication approvals through `xi_package_approvals`, outbound event intents through `xi_outbox_events`, idempotency through `idempotency_keys`, and audit trails through `audit_logs`.
- **New P1 Auxiliary Configuration/Metadata Tables (advisory lock `84102008+`):**
  - `p1_refresh_schedules` (`BI-T34`, `INT-04.01`): cron expression, timezone (`Asia/Phnom_Penh` default), target artifact/report ID, creator `actor_id`, `DataScopePolicy` snapshot ref, enabled/paused state, `next_run_at`, last status/error.
  - `p1_bi_alert_rules` & `p1_bi_alert_deliveries` (`BI-T33`): metric ID, threshold operator/value (stored as exact integer minor units / decimal string per `FIN-POL-V1`), cooldown seconds, recipient list, dedup key `(tenant_id, rule_id, dataset_version, window_key)`, delivery outcome.
  - `p1_workflow_definitions` (`INT-04.02`): versioned DAG JSON over allowlisted step types, `requires_approval = true` invariant, `created_by`.
  - `p1_external_connector_policies` (`INT-04.03`, `ANA-04.05`): extends `mcp_external_servers` or stores tenant-scoped outbound webhook/connector allowlists, secret vault reference IDs (never raw credentials), TLS/SSRF status, enabled flag.
  - `p1_forecast_runs` (`RC-P1-03` / `ANA-04.03`): explicitly flagged `is_certified_historical = false`, backtest horizon, naive benchmark comparison, error metrics (MAE/MAPE/RMSE), uncertainty intervals.
  - `p1_doc_tracked_changes` (`RC-P1-01` / `DOC-05`): review thread/tracked-change/mail-merge metadata bound to `(tenant_id, document_id, revision)`.
- **Mandatory Hardening Requirements under Option 1:**
  1. `REVOKE ALL ON TABLE ... FROM app_runtime` on every new P1 table; expose narrow `SECURITY DEFINER SET search_path = public, pg_temp` RPCs (`REVOKE ALL FROM PUBLIC; GRANT EXECUTE TO app_runtime`).
  2. Extend `verifyDatabaseRlsReadiness()` (`platform/database/src/schema.ts` L769–800) with `has_table_privilege('app_runtime', 'public.p1_*', 'SELECT,INSERT,UPDATE,DELETE') = false` assertions.
  3. **Close Logical Backup/Restore Parity Gap (`snapshotVersion: 4`):** `exportPaExtendedLogicalBackup()` and `restorePaExtendedLogicalBackup()` (`platform/database/src/governanceRepository.ts` L3105–3271, currently `snapshotVersion: 3`) export only Core + XI + PA (`24` `FORCE RLS` + `users` + `pa_plan_versions`) and do **not** capture auxiliary tables. Before any P1 table holds production configuration, bump backup/restore to `snapshotVersion: 4` including durable P1 tables with SHA-256 digest verification and `PLT-T35`/`RC-T06` revoked-membership/visibility preservation.

#### Option 2 — Governed `24 -> 24+N` `FORCE RLS` Invariant Bump (Alternative)
If Founder/CTO prefers direct `app_runtime` `FORCE ROW LEVEL SECURITY` on tenant-core P1 tables instead of `SECURITY DEFINER` RPCs, an explicit P1 ADR MUST atomically update all of the following in one coordinated release:
1. `AGENTS.md` Rule 3 (`24` -> `24+N`),
2. `scripts/db-cli.mjs` (`ALL_TENANT_RLS_TABLES`),
3. `platform/database/src/` readiness probes + `apps/api/src/app.ts` `/api/ready`,
4. All `7` test suites listed in §3.2,
5. `documentation/DEVOPS_RUNBOOK.md` and `documentation/SECURITY_AUDIT_REPORT.md`, and
6. `exportPaExtendedLogicalBackup` / `restorePaExtendedLogicalBackup` (`platform/database/src/governanceRepository.ts`).

---

## 4. Worker Queue/Cron Split, API Prefixes, HTTP `423`/SSRF Gates & RBAC/Audit/Rollback

### 4.1 Worker Architecture (`apps/workers` + `pa_jobs` + `xi_outbox_events`)

- **Verified Current Boundary:** `apps/workers/src/index.ts`, `apps/workers/src/protocol.ts`, `apps/workers/src/workerServer.ts`, `apps/workers/src/parserWorkerProcess.ts`, and `docker/Dockerfile.workers` implement a strictly **zero-secret, zero-DB, stateless subprocess sandbox** for untrusted OOXML parsing and headless Chromium PDF rendering (`parse_docx`, `parse_xlsx`, `parse_pptx`, `stage_xlsx`, `render_pdf`, `health_probe`). Subprocesses spawn strictly via argv (`spawn(process.execPath, [...], { shell: false, windowsHide: true, env: buildSanitizedWorkerEnv(...) })` per `AGENTS.md` Rule 1), and `docker/Dockerfile.workers` intentionally omits `pg`, `platform/database`, `platform/identity`, and secrets. There is currently **no** DB job poller, cron scheduler, or outbox dispatcher in `apps/workers/`.
- **Required P1 Process & Credential Split:**
  1. **Preserve Zero-Secret Parser Sandbox:** `apps/workers/src/parserWorkerProcess.ts` MUST NEVER receive `DATABASE_URL`, JWT secrets, or external connector keys.
  2. **Introduce Separate DB-Connected Job/Schedule/Outbox Runner (Planned P1 — not yet created, e.g., dedicated `jobRunner` entrypoint/container connecting as non-superuser `aios_app` -> `SET LOCAL ROLE app_runtime`):**
     - **Schedule Scanner (`INT-04.01`, `BI-T34`, `BI-T33`):** Acquires bounded advisory/skip-locked due-schedule rows and calls `PlatformGovernanceService.enqueueJob()` (`platform/database/src/governanceRepository.ts` L2440–2582) with a deterministic window `idempotency_key` (`sched:<scheduleId>:<isoWindow>`). This guarantees deduplication via `UNIQUE(tenant_id, workspace_id, idempotency_key)`, enforces `maxConcurrentJobs`, and reserves atomic `concurrent_jobs` quota in `pa_usage_reservations`.
     - **Fenced Execution Loop:** Claims work via `claimNextJobLease()` (`FOR UPDATE SKIP LOCKED`, monotonic `fencing_generation`, cryptographic `lease_token`), refreshes via `heartbeatJobLease()`, commits via `completeJob()` (`409 STALE_LEASE_FENCING_CONFLICT` blocks split-brain stale workers), supports cancellation via `requestJobCancellation()`, and reaps crashed workers via `reclaimExpiredLeases()` (requeue up to `max_attempts`, then `dead_letter` + release quota).
     - **Mandatory Pre-Step Live Re-Authorization:** Before executing any scheduled refresh, workflow step (`engines/integration/src/integrationEngine.ts` L1783–1796), or alert dispatch, re-query live `memberships.status = 'active'`, `users.status = 'active'`, `token_version`/`revocation_epoch`, and current `DataScopePolicy` version (`INT-T11`, `BI-T19`, `RC-P1-04`, `BI-T33`). Revoked principals immediately transition runs to `recovery_required` / pause schedules with zero mutation of published snapshots.
     - **Outbox Dispatcher (`xi_outbox_events`):** Polls `WHERE status = 'pending'` using `xi_outbox_pending_idx`, dispatches idempotently keyed by `idempotency_key`, and marks `status = 'dispatched'` (`REVOKE DELETE`). Keeps `internal_outbox` default and blocks external targets with HTTP `423` unless unlocked.
     - **Heavy Parse/Render Delegation:** Delegates untrusted OOXML/PDF/DuckDB work from the DB-backed runner over HTTP or argv subprocess to `IsolatedParserWorkerClient` (`shell: false`, `windowsHide: true`).
- **Container Boundary (`AGENTS.md` Rule 2):** `docker/Dockerfile.mcp-gemini` builds without `engines/intelligence`. Never add static imports of `@ai-office-suite/intelligence-engine` inside `modules/ai/`; expose any P1 BI alert/schedule MCP tools strictly through optional async adapter callbacks on `EmbeddedMcpStudioBackend` wired at composition time in `apps/api/src/app.ts`.

### 4.2 API Prefix Registration (`PROTECTED_API_PREFIXES` & `noStorePrefixes`)

- **Verified `13` `PROTECTED_API_PREFIXES` (`apps/api/src/routes/authRoutes.ts` L25–39):** `/api/documents`, `/api/speech`, `/api/data-prep`, `/api/ai`, `/api/admin`, `/api/analytics`, `/api/integration`, `/api/spreadsheets`, `/api/presentations`, `/api/bi`, `/api/workflow`, `/api/ui-layout`, `/api/v1`.
- **Verified `15` `noStorePrefixes` (`apps/api/src/app.ts` L637–653):** `/api/auth`, `/api/metrics`, plus all `13` prefixes above.
- **P1 Route Mounting Plan:** Mount P1 endpoints under existing protected prefixes so JWT auth, `apiLimiter`, and `Cache-Control: no-store` apply automatically:
  - `RC-P1-01` (`DOC-05`): `/api/documents/:id/track-changes`, `/api/documents/:id/mail-merge`, `/api/documents/:id/content-controls`
  - `RC-P1-02` (`SHT-06`): `/api/spreadsheets/:id/pivots`, `/api/spreadsheets/:id/scenarios`
  - `RC-P1-03` (`ANA-04`): `/api/analytics/forecasts`, `/api/analytics/scenarios`, `/api/analytics/connectors`
  - `BI-T33` / `BI-T34`: `/api/bi/alerts*`, `/api/bi/schedules*`
  - `INT-04.01..03`: `/api/workflow/schedules*`, `/api/workflow/definitions*`, `/api/integration/connectors*`
  - `RC-P1-05` (`VOC-03`): `/api/speech/realtime*`, `/api/speech/tts*`
- **New Prefix Guardrail (`AGENTS.md` Rule 3):** If any new root prefix (e.g., `/api/schedules`, `/api/alerts`, `/api/connectors`) is ever introduced, register it simultaneously in `PROTECTED_API_PREFIXES` (`apps/api/src/routes/authRoutes.ts`), `noStorePrefixes` (`apps/api/src/app.ts`), and route-specific `express.json({ limit })` parsers (`apps/api/src/app.ts` L623–635).

### 4.3 HTTP `423` Fail-Closed Gates & SSRF Protections

- **Verified Existing HTTP `423` Gates (`5` active surfaces):**
  1. **Reporting Package External Delivery (`INT-04.03`):** `apps/api/src/studioArtifactStore.ts` L2482–2504 (`423 EXTERNAL_DELIVERY_POLICY_DISABLED`) blocks non-`internal_outbox` `deliveryTarget`, `externalTarget`, `externalDeliveryTargets`, `destinationUrl`, `webhookUrl`, `emailRecipients` and appends `reporting_package.external_delivery_blocked` audit event.
  2. **External MCP Connectors (`INT-04.03` / `M1`):** `modules/ai/src/mcpEmbeddedServer.ts` L232–248 and `apps/api/src/routes/embeddedMcpRoutes.ts` L609–627 (`423 EXTERNAL_MCP_DISABLED` while `MCP_EXTERNAL_CONNECTORS_ENABLED !== "true"`), paired with `validateExternalMcpEndpoint` HTTPS-only SSRF guard (blocks RFC1918, loopback, `169.254.0.0/16` metadata, CGNAT, ULA, multicast, `stdio_disabled`).
  3. **External Live LLMs (`AIC-00` / `TF-08`):** `modules/ai/src/providers.ts` L172–177 and `apps/api/src/routes/uiPlatformRoutes.ts` L1241–1249 (`423 EXTERNAL_AI_PROVIDER_NOT_AUTHORIZED` while `ALLOW_LIVE_AI_PROVIDERS !== "true"`).
  4. **All `7` `VOC-03` P1 Voice Features & Cloud STT (`RC-P1-05` / `TF-09`):** `tests/v14-rc00-consolidation-and-tf01.test.ts` L760–777 (`423 P1_VOICE_FEATURE_GATED` / `CONSENTED_CORPUS_PENDING` + cloud STT `423`).
  5. **Quarantined Object Downloads (`PLT-03`/`PLT-04`):** `platform/storage` blocks download of `quarantined` objects with HTTP `423`.
- **Mandatory P1 Dual-Activation & SSRF Contract:**
  - Every P1 capability (`DOC-05`, `SHT-06`, `ANA-04` external connectors/forecast, `BI-T33`, `BI-T34`, `INT-04.01..03`, `VOC-03`) MUST require **both** an explicit deployment environment flag **and** tenant entitlement in `pa_tenant_subscriptions.entitlements_json`, failing closed with HTTP `423` + append-only `audit_logs` (`outcome: 'denied'`) otherwise.
  - All outbound HTTP/webhook/connector deliveries (`INT-04.03`, `ANA-04.05`, `BI-T33` webhooks) MUST reuse `validateExternalMcpEndpoint` (`modules/ai/src/mcpEmbeddedServer.ts`), enforce HTTPS-only with TLS verification, disable HTTP redirects to blocked hosts, and perform post-DNS-resolution IP validation to defeat DNS rebinding.

### 4.4 RBAC, Audit & Rollback Impact Matrix (`platform/authorization/src/index.ts`)

Grounded in the 8-role `PolicyDecisionEngine` (`owner`, `administrator`, `workspace_manager`, `billing_admin`, `auditor`, `editor`, `reviewer`, `viewer`), `CONTENT_RESOURCES` exclusion for `billing_admin`/`auditor`, restricted-workspace `workspaceContentGrant`, and `PRIVILEGED_MFA_ACTIONS` step-up enforcement:

| P1 Item | Required Role & Policy Enforcement | Immutable `audit_logs` Events (`REVOKE UPDATE, DELETE`) | Rollback & Safe Recovery Guarantee |
| :--- | :--- | :--- | :--- |
| **`RC-P1-01` (`DOC-05`)** | `editor`+ for tracked changes/merge drafts; `reviewer`+ for change acceptance; `viewer`/`billing_admin`/`auditor` `403`. Restricted workspace grant enforced. | `document.track_change_proposed/accepted/rejected`, `document.mail_merge_executed`, `document.p1_blocked_423`. | Non-destructive `document_versions` (`restored_from_revision`); feature flag `423` disables P1 controls without altering canonical blocks. |
| **`RC-P1-02` (`SHT-06`)** | `editor`+ for pivots/scenarios; protected formula cells preserved; `viewer` `403`. | `spreadsheet.pivot_updated`, `spreadsheet.scenario_evaluated`, `spreadsheet.p1_blocked_423`. | Append-only `xi_artifact_revisions`; original workbook assumptions & `FIN-POL-V1` certified metrics remain immutable. |
| **`RC-P1-03` (`ANA-04`)** | `editor`+ for isolated scenarios/forecasts; `owner`/`administrator` + MFA step-up for external data connectors (`ANA-04.05`). | `analytics.forecast_executed`, `analytics.scenario_isolated`, `analytics.external_connector_denied_423`. | Forecasts stored separately (`is_certified_historical = false`); disabling flag leaves certified `BusinessAnalysisEngine` metrics untouched. |
| **`BI-T33` (KPI Alerts)** | `editor`/`workspace_manager`+ may author workspace alerts scoped strictly within creator's `DataScopePolicy`; **per-recipient RBAC + `DataScopePolicy` intersection** before delivery (`billing_admin`/`auditor` & out-of-scope viewers excluded). | `bi_alert.rule_upserted`, `bi_alert.triggered`, `bi_alert.deduped_or_cooldown`, `bi_alert.recipient_denied`, `bi_alert.blocked_423`. | Pause/kill switch stops dispatch immediately; `pa_jobs` cancel releases quota; zero mutation of BI reports or published snapshots. |
| **`BI-T34` & `INT-04.01` (Scheduled Refresh)** | `editor`/`workspace_manager`+ to configure workspace schedule; pre-run live membership/revocation check; **draft-only** — unattended cron NEVER holds `reporting_package:publish` or bypasses `xi_package_approvals` + `SELF_APPROVAL_FORBIDDEN`. | `schedule.created/paused/triggered/canceled`, `refresh.draft_succeeded/failed_retained_last_good`, `schedule.revoked_actor_stopped`. | Retains `previousGoodManifestVersion` + `STALE_MANIFEST_RETAINED`; `PublishedBiSnapshot` & `pinned_snapshot` packages untouched; `pa_jobs` fencing blocks stale writes. |
| **`INT-04.02` (Visual Workflow Builder)** | `editor`/`workspace_manager`+ to draft DAG over allowlisted steps; `reviewer`/`owner`/`administrator` mandatory for package approval. | `workflow_def.saved`, `workflow_run.started/resumed/cancelled/recovery_required`, `workflow_def.unsafe_step_blocked`. | Versioned `p1_workflow_definitions` rollback; `xi_workflow_runs` cancel (`409 WORKFLOW_CANCELLED`) leaves published packages intact. |
| **`INT-04.03` (External Connectors)** | **`owner`/`administrator` + MFA step-up (`PRIVILEGED_MFA_ACTIONS`)** to register/enable org connectors; SSRF validation + `MCP_EXTERNAL_CONNECTORS_ENABLED` + tenant policy required. | `connector.upserted/tested/deleted`, `connector.ssrf_rejected`, `outbox.external_dispatched`, `reporting_package.external_delivery_blocked` (`423`). | Instant env/policy kill switch reverts all dispatch to `internal_outbox` (`423` on external targets) with zero schema rollback; `xi_outbox_events` (`REVOKE DELETE`) preserves forensic trail. |
| **`RC-P1-05` (`VOC-03`)** | Same `speech:transcribe` + target resource RBAC as typed commands (voice is never authentication); budget reservation via `pa_usage_reservations`. | `voice.p1_feature_blocked_423`, `voice.session_started/barge_in/cancelled`, `voice.quota_settled`. | Existing `assertP1VoiceFeatureAuthorized()` (`423`) instant kill switch; zero-retention audio wiping; barge-in never mutates in-flight artifacts. |

---

## 5. Verification & Rollback Checklist Prior to Any Future P1 Implementation

1. **Additive-Only Migrations:** Every P1 DDL block uses `IF NOT EXISTS` + dedicated `pg_advisory_xact_lock` (`84102008+`) so rollback never requires destructive `DROP TABLE`.
2. **Invariant Gate:** `scripts/db-cli.mjs verify-rls` and all `7` suites asserting the `24` `FORCE RLS` invariant (or the governed ADR-approved count under Option 2) must pass alongside `npm.cmd run lint:hygiene`, `lint:licenses`, `sbom`, `typecheck`, `build`, `npm.cmd test`, `bench:check`, and `npm.cmd audit --omit=dev --audit-level=high`.
3. **Backup/Restore Parity Gate:** Automated test proving `exportPaExtendedLogicalBackup` / `restorePaExtendedLogicalBackup` (`snapshotVersion: 4`) round-trips all durable P1 tables while preserving revoked memberships and restricted workspace visibility (`PLT-T35`, `GOV-T08`, `RC-T06`).
4. **Zero-Secret Worker Isolation Gate:** Automated test proving `apps/workers/src/parserWorkerProcess.ts` `health_probe` exposes zero DB/API/connector secrets even after introducing the separate DB-backed P1 `jobRunner`.
