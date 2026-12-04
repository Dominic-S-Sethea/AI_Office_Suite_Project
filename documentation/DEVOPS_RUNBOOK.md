# DevOps, Containerization & Operations Runbook — AI Office Suite

**Last Updated:** 2026-12-04  
**Supported Runtime:** Node.js `>=22.18.0` (native TypeScript execution), PostgreSQL `16+`, Docker Engine `24+` / Docker Compose v2+

---

## 1. Quick-Start Full-Stack Deployment (Docker Compose, `jwt-pg` Mode)

1. Copy `.env.example` to `.env` (never commit `.env`):
   ```bash
   cp .env.example .env
   ```
2. Configure strong required secrets in `.env` (see `.env.example` for all supported variables):
   - `POSTGRES_PASSWORD`: PostgreSQL superuser/migration password (`>=12` characters; required by `docker-compose.yml`)
   - `POSTGRES_APP_USER` / `POSTGRES_APP_PASSWORD`: least-privilege `aios_app` runtime role credentials (`>=12` characters password; required by `docker-compose.yml` and provisioned automatically during `npm run db:migrate` or via `node scripts/db-cli.mjs provision-app-role`)
   - `JWT_SECRET`: session HMAC secret (`>=32` random characters; e.g. `openssl rand -base64 32`; required by `docker-compose.yml`)
   - `PII_PSEUDONYMIZATION_KEY` & `AI_PROPOSAL_SIGNING_SECRET`: distinct cryptographic secrets (`>=32` random characters; required by `docker-compose.yml` and `loadApiServerConfig()` when `NODE_ENV=production`)
   - Optional Chromium container sandbox flag: `CHROMIUM_NO_SANDBOX=false` by default (set `"true"` only in rootless/no-new-privileges containers that cannot enable user namespaces)
   - Distributed rate limiting & isolated OOXML/PDF workers: `RATE_LIMIT_STORE=postgres`, `ISOLATED_PARSER_WORKERS=true`, and `PARSER_WORKER_URL=http://workers:4200` run automatically in Docker Compose and production `jwt-pg` mode (`workers` runs in a dedicated zero-secret, zero-DB container built from `docker/Dockerfile.workers`).
   - Explicit CORS & DB TLS in `NODE_ENV=production`: `CORS_ORIGIN` and `PG_SSL_MODE` (`disable` | `require` | `verify-full`) must be configured explicitly
3. Build and start PostgreSQL 16 + migration job + isolated `workers` (`UID 1000`) + non-root `api` (`UID 1000`) + unprivileged Nginx `web` (`UID 101`) + Phase 1 loopback read-only `mcp-gemini` (`UID 1000` on `127.0.0.1:8788`, built from `docker/Dockerfile.mcp-gemini`; see [`documentation/GEMINI_MCP_CLI_SETUP.md`](GEMINI_MCP_CLI_SETUP.md)):
   ```bash
   docker compose up -d --build
   ```
4. Verify readiness and RLS integrity:
   ```bash
   curl -fsS http://127.0.0.1:8080/api/ready
   ```
   Expected non-production response (`HTTP 200`):
   ```json
   {"status":"ready","authMode":"jwt-pg","engine":"node-pg","checks":{"connectivity":true,"appRuntimeLeastPrivilege":true,"currentConnectionLeastPrivilege":true,"usersPasswordHashIsolated":true,"coreForceRlsEnabled":true,"paForceRlsEnabled":true,"missingForceRlsTables":[]}}
   ```
   *(In `NODE_ENV=production`, `/api/ready` returns a minimal redacted `{ "status": "ready", "requestId": "..." }` payload without internal diagnostic checks.)*

> **Fail-Closed Safety:** `docker-compose.yml` refuses to start if `POSTGRES_PASSWORD`, `POSTGRES_APP_PASSWORD`, `JWT_SECRET`, `PII_PSEUDONYMIZATION_KEY`, or `AI_PROPOSAL_SIGNING_SECRET` are unset, and `apps/api/src/server.ts` refuses to start in `provisional-local` mode if `NODE_ENV=production` or `HOST` is non-loopback.

---

## 2. Database Operations CLI (`scripts/db-cli.mjs`)

All commands require `DATABASE_URL` pointing to PostgreSQL 16+:

| Task | Command | Behavior |
| :--- | :--- | :--- |
| **Apply Core + XI + PA-00 + MCP + UI Platform + UX Telemetry Schemas** | `npm run db:migrate` | Idempotently creates Core, XI (incl. `xi_artifact_revisions.payload_json`), PA-00, MCP (`mcp_oauth_*`, `mcp_external_servers`), Stage 2 UI Platform (`user_ui_preferences`, `user_feedback`, `ui_visual_overrides`, `ui_visual_proposals`, `ui_visual_revisions`), and Stage 3 UX Telemetry (`ux-telemetry-v1`: `ux_telemetry_events`) tables, least-privilege `app_runtime` role (and provisions `POSTGRES_APP_USER` when set), `FORCE ROW LEVEL SECURITY` policies across all `24` tenant-scoped tables (`8` Core + `7` XI + `9` PA-00), `SECURITY DEFINER SET search_path = public, pg_temp` routines across MCP, UI Platform (`15` RPCs), and UX Telemetry (`4` RPCs: `ux_telemetry_insert_event`, `ux_telemetry_query_events`, `ux_telemetry_delete_user_events`, `ux_telemetry_purge_older_than`) with direct table access revoked from `app_runtime`, and append-only `REVOKE UPDATE, DELETE` grants. |
| **Provision Non-Superuser App Role** | `node scripts/db-cli.mjs provision-app-role` | Explicitly creates/rotates the `NOSUPERUSER NOBYPASSRLS` runtime login role (`POSTGRES_APP_USER` / `POSTGRES_APP_PASSWORD`). |
| **Verify RLS & Privileges** | `npm run db:verify-rls` | Audits `pg_roles`, all `24` tenant-scoped tables (`core` + `xi` + `pa_*`) in `pg_class`, `users.password_hash` isolation, and `information_schema.role_table_grants`; exits non-zero on any drift. |
| **Logical Backup** | `npm run db:backup -- ./backup.json` | Atomically writes Core, XI, and PA-00 logical JSON snapshots (`0600` temp + rename) + SHA-256 digest covering the `24` tenant-scoped tables and intentionally excluding auxiliary/ephemeral tables (`mcp_oauth_*`, `mcp_external_servers`, `user_ui_preferences`, `user_feedback`, `ui_visual_*`, `ux_telemetry_events`, `migration_batches`, `schema_migrations`) (store outside repo, encrypted at rest). |
| **Logical Restore** | `npm run db:restore -- ./backup.json` | Verifies v2 SHA-256 integrity, asserts backup role RLS-bypass capability, and restores Core, XI, and PA-00 snapshots (`24` tenant-scoped tables) into a clean target database inside an atomic transaction. |
| **Local Dev Seed** | `DEV_SEED_PASSWORD=... npm run db:seed-dev` | Requires explicit `DEV_SEED_PASSWORD` (`>=12` chars); seeds local demo tenant/workspace + `owner@dev.local`, `editor@dev.local`, `viewer@dev.local`. **Hard-refuses if `NODE_ENV=production` or password missing.** |

---

## 3. Observability, Health & Graceful Shutdown

- **Liveness Probe:** `GET /api/health` -> `200` (stateless service/auth-mode check).
- **Readiness Probe:** `GET /api/ready` -> `200` when PostgreSQL connectivity, `app_runtime` non-superuser/nobypassrls, `usersPasswordHashIsolated`, and `FORCE ROW LEVEL SECURITY` on all active tables pass; `503 degraded` otherwise.
- **MCP Kill Switches:** `MCP_ENABLED=false` disables the external `apps/mcp-gemini` gateway (`503 MCP_DISABLED`); `EMBEDDED_MCP_ENABLED=false` disables in-process `/api/ai/agent/*` (`503 EMBEDDED_MCP_DISABLED`); `MCP_EXTERNAL_CONNECTORS_ENABLED=false` keeps outbound MCP connector probes fail-closed (`423 EXTERNAL_MCP_DISABLED`).
- **Operational Metrics:** `GET /api/metrics` (also supports `GET /api/metrics?format=prometheus`; rate-limited; strictly restricted to `owner` or `administrator` via `metrics:read` across both `jwt-pg` and `provisional-local` modes) -> returns request status classes, rolling `p50`/`p95`/`max` latency, rate-limit rejection counters, RSS MB, and live `pg-pool` `totalCount`/`idleCount`/`waitingCount`.
- **Correlation & Redacted Logging:** Every response emits `X-Request-Id`. Structured JSON stdout logs pass through `redactAuditValue()` so JWTs, `aios_session` cookies, passwords, Postgres URIs, cloud keys, and secrets are never logged.
- **Graceful Shutdown:** `SIGTERM` / `SIGINT` drains active HTTP connections (`server.close`) and closes the PostgreSQL pool (`db.close`) cleanly within a 10-second timeout.

---

## 4. Incident Response: Emergency Session Revocation SOP

1. **Single-User Compromise:** User or admin invokes `POST /api/auth/revoke-sessions` (or DBA executes `UPDATE users SET token_version = token_version + 1 WHERE user_id = $1::uuid;`). Every existing JWT/cookie for that user fails immediately with `401 TOKEN_REVOKED` on the next request. `POST /api/auth/logout` also records the active token `jti` into `revoked_session_tokens`.
2. **Tenant Suspension:** Execute `UPDATE organizations SET status = 'suspended' WHERE tenant_id = $1::uuid;`. All active sessions for that tenant immediately fail with `403 ORGANIZATION_SUSPENDED`.
3. **JWT Signing Secret Rotation:** Rotate `JWT_SECRET` in secret manager and restart API replicas; all existing sessions are immediately invalidated across all tenants.

---

## 5. CI/CD Verification Pipeline (`.github/workflows/ci.yml`)

Every push to `main` or `feasibility/**` and every pull request executes three jobs on `ubuntu-latest`:
1. **`validate`:** `npm ci` -> `npm run lint:hygiene` -> `npm run lint:licenses` -> `npm run sbom` -> `npm run typecheck` -> `npm run build` -> `npm test` (`REQUIRE_CHROMIUM=true`, `CHROMIUM_NO_SANDBOX=true`) -> `npm run bench:check` -> `npm audit --omit=dev --audit-level=high`.
2. **`postgres16-rls`:** Boots an ephemeral `postgres:16-alpine` service container with `REQUIRE_LIVE_PG=true` and runs `npm run db:migrate`, `npm run db:verify-rls`, non-skippable `tests/d2-live-postgres16-rls.test.ts` (including multi-replica `aios_app` PG16 rate limiting) + `tests/v13-pa00-platform-admin.test.ts`, and `tests/stress-load-benchmarks.test.ts`.
3. **`docker-smoke`:** Validates `docker compose config --quiet` with all required secrets, builds `Dockerfile.api` (verifying production `loadApiServerConfig` defaults, `scripts/db-cli.mjs` loading, `/api/health`, and bundled `@fontsource` assets), builds `Dockerfile.workers` (verifying zero `pg` installation and subprocess secret stripping), builds `Dockerfile.web` (`nginx -t`), and builds `Dockerfile.mcp-gemini` (verifying `read_only_pilot` config defaults, OAuth discovery metadata, and `401 WWW-Authenticate`).

---

## 6. Staging Load, Multi-AZ HA Failover, Alerting & Live `E2E-06` Readiness Packet (`TF-10`, `TF-11` — Gated Pending `APPROVAL-05`/`APPROVAL-06`)

> **Governance Gate:** All staging cloud deployments, multi-user load runs, Multi-AZ failovers, and live `E2E-06` drills below are **spec-ready and gated** — do not provision cloud staging infrastructure or execute external provider drills until `APPROVAL-03`/`APPROVAL-05`/`APPROVAL-06` (and `APPROVAL-07` for any external AI/speech) are explicitly granted.

### 6.1 Staging Topology & Load Test Spec (`NFR-T01`, `NFR-T02`)

Derived directly from `docker-compose.yml` container limits, `apps/api/src/config.ts`, `apps/api/src/app.ts`, and `apps/workers/src/workerServer.ts`:

- **Container & Pool Baseline (`docker-compose.yml`):**
  - `api`: `2.0` vCPU, `1g` RAM, `pids_limit: 256`, `read_only: true`, `PG_POOL_MAX=10`, `PG_STATEMENT_TIMEOUT_MS=15000`, `PG_SSL_MODE=verify-full` (mandatory TLS certificate + hostname verification in staging/prod with `PG_SSL_CA_FILE`), `RATE_LIMIT_STORE=postgres`, `ISOLATED_PARSER_WORKERS=true`, `PARSER_WORKER_URL=http://workers:4200`, `MAX_CONCURRENT_PDF_EXPORTS=2`, `MAX_CONCURRENT_DATA_PREP=2`, `READY_CACHE_TTL_MS=2000`.
  - `workers`: `1.0` vCPU, `512m` RAM, `pids_limit: 128`, `read_only: true`, zero DB credentials (`no pg`), zero `JWT_SECRET`, `MAX_CONCURRENT_WORKER_JOBS=4`, `WORKER_TIMEOUT_MS=30000`, `WORKER_MAX_OLD_SPACE_MB=256`, `CHROMIUM_NO_SANDBOX=false`.
  - `web` (`nginx-unprivileged`): `1.0` vCPU, `256m` RAM, `client_max_body_size 18m`, `proxy_read_timeout 60s`, edge TLS termination forwarding `X-Forwarded-Proto: https` (`TRUST_PROXY=1`).
  - `postgres`: Multi-AZ PostgreSQL 16+ Primary + Synchronous Standby (dedicated NVMe storage outside OneDrive/sync folders), `aios_app` runtime login role (`NOSUPERUSER NOBYPASSRLS`), PgBouncer/pool headroom sized so `(api_replicas × PG_POOL_MAX) + (mcp_replicas × PG_POOL_MAX)` stays `<= 70%` of PostgreSQL `max_connections`.
- **Multi-Replica Staging Topology:**
  - Minimum `2` `api` replicas behind L7 load balancer (`total PG pool budget = 20 connections`) + `2` `workers` replicas (`total isolated worker slots = 8 concurrent jobs`) + `2` `web` Nginx replicas + `1` loopback/VPC-restricted `mcp-gemini` replica (`PG_POOL_MAX=10`, `MCP_CLIENT_PROFILE=read_only_pilot`) + `1` Primary/Standby Multi-AZ PostgreSQL 16 cluster + Prometheus/Alertmanager scrape stack.
- **Ramp & Soak Workload Mix (Multi-Tenant Synthetic Traffic across `Tenant A` & `Tenant B`, Standard + Restricted Workspaces):**
  1. **Document Edits & Optimistic Concurrency (`35%`):** Concurrent `GET`/`PUT /api/documents/:id` edits with intentional stale `expectedRevision` collisions validating `409 REVISION_CONFLICT` (`EPQ`-safe `FOR UPDATE` on `documents` alone).
  2. **Isolated OOXML & Chromium PDF Workers (`15%`):** `POST /api/documents/import/docx`, `POST /api/documents/:id/export/pdf`, `POST /api/spreadsheets/:id/export/xlsx`, `POST /api/presentations/:id/export/pdf` driving `pdfExportGate` (`2`/replica) and `workers` `MAX_CONCURRENT_WORKER_JOBS=4` (`503 SERVICE_BUSY` / `WORKER_BUSY` clean backpressure verification).
  3. **BI & Data Explorer Queries (`25%`):** `POST /api/bi/reports/:id/query`, `POST /api/bi/dashboards/:id/render`, `POST /api/analytics/explorer/datasets/:id/analyze`, `POST /api/analytics/explorer/datasets/:id/ask`, and `POST /api/data-prep/stage-and-profile` exercising `dataPrepGate` (`2`/replica), `FIN-POL-V1` BigInt parity, and bounded DuckDB memory/spill.
  4. **UX Behavior Telemetry & UI Preferences (`25%`):** High-frequency `POST /api/v1/telemetry/events` (`<=50` events/batch, `64kb` body cap) across `4` `SECURITY DEFINER` RPCs + periodic `GET /api/v1/telemetry/insights` and `GET/PUT /api/ui-layout/:key`.
  - **Execution Profile:** `15m` linear ramp (`10 -> 150` concurrent virtual users across `>=10` synthetic tenant sessions), `60m` steady-state soak, and `5m` burst spike (`>300 req/min` per actor) verifying PostgreSQL-backed distributed `429 RATE_LIMITED` (`RATE_LIMIT_STORE=postgres`) across all `api` replicas.
- **Target Staging SLOs & Exit Criteria (`NFR-T01`, `NFR-T02` — Pending `APPROVAL-05`):**
  - **Latency:** Core CRUD/document/telemetry API `p95 <= 300 ms`, `p99 <= 800 ms`; BI/Data Explorer queries `p95 <= 1500 ms`; isolated DOCX/XLSX/PDF worker exports `p95 <= 5000 ms`.
  - **Tenant & Data Integrity:** `0` cross-tenant/cross-workspace reads or writes (`0` RLS escapes verified via continuous canary probes between `Tenant A` and `Tenant B`); `0` `FIN-POL-V1` minor-unit reconciliation mismatches.
  - **Backpressure & Pool Stability:** `5xx` rate `< 0.1%` across full `60m` soak; burst traffic triggers deterministic `429 RATE_LIMITED` + `Retry-After` (with zero OOM kills or `preParseIpLimiter` bypass); saturated PDF/data-prep queues return clean `503` + `Retry-After: 2`; steady-state `aios_db_pool_connections{state="waiting"} == 0` (zero sustained `pg-pool` starvation, zero unrecovered `PG_STATEMENT_TIMEOUT_MS=15000` pileups).

### 6.2 Multi-AZ HA Failover, Backup/Restore & Live Alerting Drill (`NFR-T14`, `NFR-T17`, `NFR-T19`, `NFR-T39`)

1. **PG16 Multi-AZ Standby Promotion:**
   - Trigger planned/forced failover from Primary AZ to Standby AZ during active `30%` steady-state write workload.
   - Verify `PG_SSL_MODE=verify-full` enforces CA + hostname verification on reconnect to promoted standby (`0` plaintext fallback).
   - Observe `/api/ready` (`503 degraded` during transient reconnect window -> `200 ready` once promoted primary passes `verifyDatabaseRlsReadiness` + `verifyPaRlsReadiness`).
2. **API & Worker `SIGTERM` `10s` Graceful Drain:**
   - Send `SIGTERM` to rolling `api` and `workers` containers during active load; verify `createGracefulShutdown` (`apps/api/src/server.ts`, `timeoutMs = 10_000`) immediately flips `/api/ready` to `503 { "status": "draining" }`, calls `server.closeIdleConnections()`, finishes in-flight requests cleanly, and runs `db.close()` before `10s` expiry (`exit 0`, zero `server.shutdown_forced_timeout`).
   - Verify isolated `workers` restarts cleanly with zero orphaned Chromium or Node child processes (`WORKER_TIMEOUT_MS=30000`).
3. **`pa_jobs` `fencing_generation` + `lease_token` Fencing Validation:**
   - Kill a `workers`/`api` job runner mid-execution while holding an active `pa_jobs` lease (`state = 'running'`).
   - Confirm `reclaimExpiredLeases` requeues expired jobs (`attempt < max_attempts`) or dead-letters exhausted jobs (`dead_letter` + releases quota reservation), `acquireNextJob` increments `fencing_generation = fencing_generation + 1` and issues a new `lease_token`, and any delayed completion/heartbeat from the partitioned old worker fails closed with `409 STALE_LEASE_FENCING_CONFLICT` (`0` duplicate commits or double-settled `pa_usage_ledger` rows).
4. **Post-Failover RLS & Privilege Verification:**
   - Immediately run `npm run db:verify-rls` against the promoted PG16 primary; require exit `0` confirming `app_runtime` remains `NOSUPERUSER NOBYPASSRLS`, `users.password_hash` remains isolated, all `24` tenant-scoped tables enforce `ENABLE + FORCE ROW LEVEL SECURITY`, and immutable ledgers (`audit_logs`, `document_versions`, `ai_applied_operations`, `xi_artifact_revisions`, `pa_usage_ledger`) preserve `REVOKE UPDATE, DELETE`.
5. **RPO / RTO Measurement Targets (`NFR-T17`, `NFR-T19`):**
   - Measure wall-clock Multi-AZ failover **RTO target `<= 60 seconds`** (probe detection + DNS/endpoint promotion + API pool recovery) and **RPO target `~0 seconds`** (synchronous Multi-AZ standby, `<= 5 minutes` WAL PITR fallback).
   - Execute full logical `pa-extended-v3` backup (`npm run db:backup`) + clean-database restore (`npm run db:restore`) + `LocalPrivateObjectStore` SHA-256 snapshot restore verification + `ux_telemetry_events` count/retention check, confirming additive PA-00 columns (`organizations.mfa_required_for_privileged`, `workspaces.visibility`, `memberships.status`, `memberships.content_access`) remain intact post-restore.
6. **Prometheus Scrape & Concrete Alert Thresholds (`NFR-T14`):**
   - Configure Prometheus scraper using a dedicated short-lived Bearer token (`POST /api/auth/token`, principal holding `owner`/`administrator` `metrics:read`, rotated automatically) scraping `GET /api/metrics?format=prometheus` every `15s` for `aios_uptime_seconds`, `aios_http_requests_total`, `aios_http_responses_total{status_class}`, `aios_rate_limited_total`, `aios_http_request_duration_ms{quantile="0.5|0.95|max"}`, `aios_process_memory_rss_mb`, and `aios_db_pool_connections{state="total|idle|waiting"}`.
   - Enforce concrete staging/production alert rules:

| Signal | Metric / Probe | Warning Threshold | Critical Page Threshold |
| :--- | :--- | :--- | :--- |
| **HTTP `5xx` Error Rate** | `aios_http_responses_total{status_class="5xx"}` / `aios_http_requests_total` | `> 1.0%` for `5m` | `> 2.0%` for `2m` |
| **API `p95` Latency** | `aios_http_request_duration_ms{quantile="0.95"}` | `> 500 ms` for `5m` | `> 1000 ms` for `3m` |
| **DB Pool Saturation** | `aios_db_pool_connections{state="waiting"}` | `> 0` sustained `60s` | `>= 5` or `total == PG_POOL_MAX` for `2m` |
| **Readiness Failure** | `GET /api/ready` HTTP `503` | `1` replica degraded `> 30s` | `>= 2` consecutive failures across LB |
| **`429` Rate-Limit Surge** | `rate(aios_rate_limited_total[5m])` | `> 5%` of total traffic or auth spike | Sustained auth `429` flood (`> 50/min` IP) |
| **Worker / Job Failures** | `workers /health` `!= 200` or `503 WORKER_BUSY` / `pa_jobs` `dead_letter` | `> 3` `dead_letter` jobs / `15m` | Any worker down `> 60s` or `503 PDF_RENDERER_UNAVAILABLE` |
| **Backup Staleness** | Time since last verified WAL archive / `db:backup` SHA-256 | `> 24h` without verified snapshot | `> 26h` or checksum verification failure |

7. **Incident & Postmortem Drill Steps (`NFR-T39`):**
   - Execute one simulated fault drill (`PG` failover or worker OOM/hang): **Detect** (Alertmanager fires within SLA) -> **Triage** (correlate `X-Request-Id` and redacted JSON logs via `redactAuditValue`) -> **Contain** (apply Section 4 session/tenant revocation or MCP kill switches `MCP_ENABLED=false` / `EMBEDDED_MCP_ENABLED=false`) -> **Recover** (confirm `/api/ready` `200` + `npm run db:verify-rls` exit `0`) -> **Postmortem** (blameless review within `48h` documenting detection lag, RPO/RTO delta, threshold tuning, and runbook updates).

### 6.3 Live Production-Like `E2E-06` Release Drill Checklist (`TF-10` — Gated Pending `APPROVAL-03`/`APPROVAL-05`/`APPROVAL-07`)

Execute the complete cross-module golden journey in isolated staging (using synthetic bilingual EN/KM test organization data until `APPROVAL-07` pilot sign-off):

1. **Certified Financial Dataset Ingestion (`FIN-POL-V1`):** Upload bilingual USD/KHR financial CSV/XLSX via `POST /api/data-prep/stage-and-profile` and `POST /api/analytics/certify-dataset`, verify `BigInt` minor-unit control totals (`$150,000.00` / `26.67%` / `+20%` or golden dataset parity) and run interactive pivot/anomaly/forecast exploration (`POST /api/analytics/explorer/datasets/:id/analyze`).
2. **Linked Multi-Studio Package Assembly:** Build linked artifacts referencing the certified metrics: Spreadsheet (`xi_artifacts`), Bilingual EN/KM Document (`linked_metric_placeholder` + Khmer coeng text), Presentation (`StudioPresentation`), and Power BI Dashboard + SVG Diagram (`ChartSpec`), then execute `POST /api/integration/links/refresh-preview` -> `refresh-apply` verifying one-way sync and `409` on `pinned_snapshot`.
3. **Live Bilingual EN/KM AI & Voice Approval (`APPROVAL-07` Gated):** Run live EN/KM voice transcription + AI plan (`POST /api/speech/transcribe`, `/api/documents/:id/ai/plan`, `/api/bi/dashboards/:id/ai/plan`, or `/api/ai/agent/*`), validate `verifyFinalState` and explicit human confirmation (`approved: true` + `AI_PROPOSAL_SIGNING_SECRET` HMAC), and confirm atomic `ai_applied_operations` ledger persistence.
4. **Atomic PostgreSQL Outbox Publication (`commitPackagePublicationTx`):** Approve reporting package bound to manifest SHA-256 digest (`xi_package_approvals`), commit publication + immutable `xi_outbox_events` (`REVOKE DELETE`) inside an `aios_app` RLS transaction, and confirm `409` invalidation if an underlying artifact mutates post-approval.
5. **Export & Desktop Reference Open (`NFR-T33`, `NFR-T34`, `NFR-T35`, `PPT-T06`):** Export `.docx`, `.xlsx`, `.pptx`, and HarfBuzz `.pdf` via isolated `workers` container; open every exported artifact on reference Microsoft Word, Excel, and PowerPoint desktop installations verifying Khmer Unicode coeng shaping, formula parity, native charts, and zero security/repair dialogs.
6. **Backup/Restore & Revocation Parity:** Run `npm run db:backup` -> `npm run db:restore` into a clean PG16 instance + `LocalPrivateObjectStore` snapshot restore + `npm run db:verify-rls`; verify revoked users (`token_version`, `jti`, `revocation_epoch`), `restricted` workspace boundaries, `ux_telemetry_events` self-service `DELETE /api/v1/telemetry/my-data`, and `pa_usage_ledger` immutability remain enforced post-restore.
7. **Release Sign-Off Gate:** Archive signed `E2E-06` evidence bundle, load/HA metrics, and desktop Office screenshots against `APPROVAL-03`, `APPROVAL-05`, and `APPROVAL-07` before authorizing Stage 5 (`S1 -> S2 -> S3`) rollout.
