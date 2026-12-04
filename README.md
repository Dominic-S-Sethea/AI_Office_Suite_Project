# AI Office Suite

Bilingual (English / ខ្មែរ) modular document, spreadsheet, presentation, analytics, and governed AI productivity platform built as a strict TypeScript/ESM monorepo.

## Prerequisites

- **Node.js:** `>=22.18.0` (native TypeScript execution & `node --test`/Vitest support)
- **PostgreSQL:** `16+` (for `jwt-pg` multi-tenant Row-Level Security mode)
- **Optional:** Docker Engine `24+` + Docker Compose v2+ for containerized full-stack runs, Chromium/Edge for HarfBuzz PDF rendering

## Workspace Architecture (`22` Workspaces)

- **Packages:** `packages/shared-contracts`, `packages/validation`
- **Platform:** `platform/audit`, `platform/authorization`, `platform/database`, `platform/identity`, `platform/storage`
- **Engines:** `engines/analytics`, `engines/calculation`, `engines/data-processing`, `engines/document`, `engines/file-conversion`, `engines/intelligence`, `engines/presentation`, `engines/speech`
- **Modules & Apps:** `modules/ai`, `modules/documents`, `apps/api`, `apps/workers`, `apps/mcp-gemini`, `apps/web`

## Implemented Capabilities (Milestones M1–M7 & Stages 1–3)

- **Document Studio (`M2`, Live):** Rich bilingual EN/ខ្មែរ Tiptap v3 authoring with safe `https://`/`mailto:` hyperlinks, validated PNG/JPEG/WebP raster images (`<= 2 MB`), 5 bilingual corporate templates (`GET /api/documents/templates`), table row/column controls, Khmer-grapheme-safe Find & Replace (`Intl.Segmenter`), DOCX/PDF round-trip, and Dark/Light/System workspace themes.
- **Embedded AI MCP Server (`M1` + Stage 1, Live Local/PGlite):** In-process `@modelcontextprotocol/sdk` (`InMemoryTransport`) agent backend over `/api/ai/agent/*` exposing `20` tools (`15` read-only tools incl. `list_dashboards` + `5` approval-gated proposal tools incl. `plan_dashboard_generation`), plus least-privilege `mcp_external_servers` schema (`MCP_EXTERNAL_CONNECTORS_ENABLED=false` fail-closed `423`).
- **Governance Console & Certified Analytics (`M3`–`M4`, Live Local/PGlite):** Live `/api/admin/*` tenant overview, hashed invitations, usage quotas, and backup export; live `/api/analytics/*` `FIN-POL-V1` BigInt dataset certification and `/api/integration/*` governed linked-metric refresh (`pinned_snapshot` immutability + `409` optimistic locking).
- **Spreadsheets, Presentations, PowerBI Dashboards & Data Analysis Explorer (`M5`–`M6` + Stages 1–3):** Interactive Spreadsheet Studio (`/api/spreadsheets*` with CSV/XLSX/AI plan+apply), Presentation Studio (`/api/presentations*` with PPTX/PDF export), **PowerBI Dashboard & Diagram Studio** (`/api/bi/dashboards*` + legacy `/api/bi/reports*` supporting `13` visual types, `6` diagram kinds, EN/KM AI generation, manual diagram builder, cross-filtering, narrative insights, SVG export, and Push-to-Deck rendered strictly via `<img>` data URIs), **Data Analysis & Pivot Explorer** (`/api/analytics/explorer/*` with CSV/XLSX upload, deterministic `null ≠ 0` profiling, 1D/2D pivot + What-If scenarios, Pearson correlation matrix, Tukey IQR anomaly detection, OLS 3-period forecast, bilingual EN/ខ្មែរ `Ask Data`, formula-safe CSV export, and one-click Send to Power BI Dashboard), and Reporting Packages/Outbox (`/api/workflow/*`).
- **PM UI Infrastructure & Governance UX (Stage 2):** `24`-theme `--pm-*` design system (`generative-ui` dark glass default, `porcelain` light default), `10` self-hosted `@fontsource/*` presets preserving Khmer typography, `Appearance` studio, `Ctrl+K` Command Palette, `Thinking Motion V2`, `GuidedNavigation`, `FeedbackDrawer` (`/api/v1/feedback`), strictly `owner`-only AI Visual Editor (`/api/v1/ai-visual-editor/*`), Glass Login shell, and `/api/ui-layout/:key` preference persistence (`5` least-privilege `ui_platform` tables behind `SECURITY DEFINER` RPCs alongside the `24` `FORCE RLS` tables).
- **UX Behavior Telemetry Platform (Stage 3, Live Local/PGlite):** Privacy-first usability, friction, funnel, and viewport/locale parity analytics backed by auxiliary `ux_telemetry_events` (`4` `SECURITY DEFINER` RPCs preserving the `24` `FORCE RLS` tables invariant) and `/api/v1/telemetry/*` (`6` routes) with `SENSITIVE_META_KEY_RE` PII metadata scrubbing, SHA-256 `usr_*` actor pseudonymization, client opt-out + self-service `DELETE /api/v1/telemetry/my-data` erasure, audited `owner`/`administrator` `DELETE /api/v1/telemetry/retention` purge, and `UxTelemetryPanel`.
- **Fail-Closed Gates (`423` / `503`):** Outbound LLM inference (`ALLOW_LIVE_AI_PROVIDERS=false` -> `423`), external MCP connectors (`423`), external P1 reporting delivery (`423`), Chromium PDF rendering (`503` when binary absent), commercial vendor selections (`APPROVAL-03..07`), and live PG16 host RLS (`TEST_POSTGRES_URL=...`).

## Quick-Start

### Local Development (`provisional-local` loopback mode)

```bash
npm ci
npm run dev
```

Starts the API server on `http://127.0.0.1:4100` (`provisional-local` loopback only) and the Vite web workspace on `http://127.0.0.1:5174`.

### Production / `jwt-pg` Docker Compose Mode

See [`documentation/DEVOPS_RUNBOOK.md`](documentation/DEVOPS_RUNBOOK.md) for required environment variables (`POSTGRES_PASSWORD`, `POSTGRES_APP_PASSWORD`, `JWT_SECRET`, `AI_PROPOSAL_SIGNING_SECRET`, `PII_PSEUDONYMIZATION_KEY`) and database operations (`npm run db:migrate`, `npm run db:verify-rls`, `npm run db:backup`, `npm run db:restore`).

## Core Scripts

| Script | Purpose |
| :--- | :--- |
| `npm run typecheck` | Workspace-wide TypeScript check (`tsconfig.typecheck.json`) |
| `npm run build` | Build API, isolated Workers, MCP Gemini Gateway & Vite Web bundle |
| `npm test` | Run full Vitest test suite |
| `npm run bench:check` | Verify performance regression budgets |
| `npm run lint:hygiene` | Check tracked files, secret patterns & speech gate invariants |
| `npm run lint:licenses` | Enforce SPDX permissive license compliance across workspaces |
| `npm run sbom` | Generate CycloneDX 1.5 JSON SBOM (`coverage/sbom.cdx.json`) |

## Documentation & Governance

- [DevOps & Operations Runbook](documentation/DEVOPS_RUNBOOK.md)
- [Gemini Web, Antigravity & Gemini CLI MCP Setup Guide](documentation/GEMINI_MCP_CLI_SETUP.md)
- [Security & Compliance Audit Report](documentation/SECURITY_AUDIT_REPORT.md)
- [Dependency & License Policy](security/DEPENDENCY_LICENSE_POLICY.md)
- [Product Specification](PRODUCT.md) · [Design System](DESIGN.md)
