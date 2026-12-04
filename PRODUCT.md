# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary Users:** Finance, management, administration, and business analyst teams operating in corporate and bilingual English / ខ្មែរ environments.
- **Governance Roles:** Workspace Owners, Administrators, Workspace Managers, Billing Admins, Auditors, Editors, Reviewers (read-only plus DOCX/PDF export and audit inspection), and Viewers (read-only document and version inspection).

## Product Purpose

AI Office Suite provides an integrated, governance-ready productivity workspace where organizations can author, format, import, review, and export bilingual English and Khmer corporate documents cleanly today while sharing a unified deterministic analytical, data-preparation, and permission backbone for future spreadsheet, presentation, and business intelligence studios.

## Positioning

Unlike standalone generic office editors or unverified generative AI tools, AI Office Suite binds rich bilingual English/Khmer authoring directly to deterministic calculations, immutable revision histories, preview-before-apply AI/voice diffs, and backend-enforced 8-role RBAC with PostgreSQL Row-Level Security—without forcing business users to write Excel formulas, SQL, or DAX.

## Operating Context

- **Runtime Environments:** Browser web client (`apps/web`) backed by the Express API gateway (`apps/api`) in either authenticated PostgreSQL RLS mode (`jwt-pg`, `aios_session` HttpOnly cookie) or loopback local prototype mode (`provisional-local`).
- **Viewports & Formats:** Responsive workspace across desktop (`1440px+`), compact workstation (`1024px`), and mobile (`390px`) screens, supporting `A4` and `Letter` documents in portrait and landscape orientations.

## Capabilities and Constraints

- **Document Studio (Live):** Rich-text authoring via Tiptap/ProseMirror with `blockId` preservation, safe `https://`/`mailto:` hyperlinks, validated PNG/JPEG/WebP raster image blocks (`<= 2 MB`), 5 bilingual corporate templates, inline table row/column controls, Khmer-grapheme-safe Find & Replace (`Intl.Segmenter`), atomic read-only linked metric pills, bilingual fixture seeding, `.docx` import (`.docm` macro uploads blocked; SHA-256 diagnostics recorded), `.docx` export, paginated HarfBuzz `.pdf` export (`503` fail-closed when Chromium absent), optimistic `409` revision conflict recovery, immutable block-level diffs, two-step inline revision restore, and Dark/Light/System themes (with Dark/Print-White paper toggle).
- **Interactive Studios & Governance Modules (M1, M3–M7 & Stages 1–3 Live Local/PGlite; Commercial Gates Retained):**
  - **Embedded AI MCP Agent (`M1` + Stage 1):** In-process MCP server (`@modelcontextprotocol/sdk` `InMemoryTransport`) over `/api/ai/agent/*` exposing `20` tools (`15` read-only tools incl. `list_dashboards` + `5` approval-gated proposal tools incl. `plan_dashboard_generation`); external MCP connectors fail closed (`MCP_EXTERNAL_CONNECTORS_ENABLED=false` -> `HTTP 423`).
  - **Governance Console & Certified Analytics (`M3`–`M4`):** Live tenant overview, hashed invitation lifecycle, quota visibility, logical backup export (`/api/admin/*`), `FIN-POL-V1` BigInt dataset certification (`/api/analytics/*`), and governed linked-metric refresh (`/api/integration/*`) enforcing `pinned_snapshot` immutability.
  - **Spreadsheets, Presentations, PowerBI Dashboards & Diagrams (`M5`–`M6` + Stage 1):** Interactive Spreadsheet Studio (`S2` MVP with formula bar, CSV/XLSX export, and HMAC-signed AI proposals), Presentation Studio (`PS-00` filmstrip/stage/PPTX/PDF), **PowerBI Dashboard & Diagram Studio** (`/api/bi/dashboards*` + legacy `/api/bi/reports*`) supporting `13` visual types (`kpi_card`, `bar`, `stacked_bar`, `line`, `area`, `donut`, `combo`, `waterfall`, `funnel`, `scatter`, `heatmap`, `table`, `diagram`), `6` deterministic SVG diagram kinds (`flowchart`, `org_chart`, `architecture`, `swimlane`, `value_stream`, `decision_tree`), EN/KM AI generation (`400 PROMPT_INJECTION_BLOCKED`, HMAC-SHA256 two-tier approval), manual tile & diagram node/edge builder, interactive cross-filtering, narrative insights, SVG export, and Push-to-Deck rendered strictly via `<img src="data:image/svg+xml;base64,...">`, plus Reporting Package approve/publish/outbox (`/api/workflow/*`); commercial grid/deck/pages approvals (`APPROVAL-03..07`) and external P1 delivery targets (`HTTP 423`) remain gated.
  - **PM UI Platform, 24 Themes & Governance UX (Stage 2):** Pure CSS `--pm-*` design system (`24` presets defaulting to `generative-ui` dark glass and `porcelain` light, dual-color customization, `10` self-hosted `@fontsource/*` presets preserving Khmer stacks, Adaptive Authoring Clarity mode on authoring/BI precision surfaces), `Appearance` studio, `Ctrl+K` Command Palette, Thinking Motion V2, voice/intent Guided Navigation, scoped Feedback Drawer (`owner`/`administrator` triage), Glass Login shell, strictly `owner`-only AI Visual Editor (`/api/v1/ai-visual-editor/*` with sanitized CSS overrides and `423` external LLM gate), and per-user UI preferences (`/api/ui-layout/:key`).
  - **Data Analysis & Pivot Explorer (Stage 3):** Exploratory CSV/XLSX upload (`<= 5 MB`, `<= 50k` rows) and curated bilingual sample datasets via `/api/analytics/explorer/*` (`7` routes) and `DataExplorerStudio`, supporting deterministic `null != 0` profiling, Khmer-digit normalization, 1D/2D pivots with What-If scenarios, Pearson correlations, Tukey IQR anomalies, OLS 3-period forecast, bilingual EN/ខ្មែរ `Ask Data` (`400 PROMPT_INJECTION_BLOCKED`), formula-safe CSV export, and one-click `Send to Power BI Dashboard`.
  - **UX Behavior Telemetry Platform (Stage 3):** Privacy-first usability and friction telemetry backed by auxiliary `ux_telemetry_events` (`4` `SECURITY DEFINER` RPCs preserving `24` `FORCE RLS` tables) and `/api/v1/telemetry/*` (`6` routes) with `SENSITIVE_META_KEY_RE` PII metadata scrubbing, SHA-256 `usr_*` actor pseudonymization, client opt-out toggle, self-service `/my-data` deletion, audited `/retention` purge, CSV/JSON insights export, and `UxTelemetryPanel`.
- **AI & Voice Safety Gates:** Contextual, command, and dictation modes generate structured operation proposals tied to `expectedRevision` and require explicit human approval before applying. Voice controls use deterministic `MockSpeechAdapter` (`isMock: true`); external cloud LLM/STT adapters fail closed (`HTTP 423`) unless authorized.
- **Permission Boundaries:** `reviewer` cannot edit, create, or restore; `viewer` cannot edit, export (`export:export`), or inspect workspace audit trails (`audit:read`), while still retaining `document:read` access to immutable versions and revision diffs and `dashboard:read` access to interactive Power BI cross-filtering and SVG snapshots. Only `owner` can propose/apply/rollback AI Visual Editor overrides; only `owner` or `administrator` can triage workspace feedback (`scope=all` / `PATCH /api/v1/feedback`). For UX Behavior Telemetry (`/api/v1/telemetry/*`), `TELEMETRY_READ_ROLES` (`owner`, `administrator`, `workspace_manager`, `auditor`) can view insights, pseudonymized events, and CSV/JSON exports; `TELEMETRY_ADMIN_ROLES` (`owner`, `administrator`) can execute audited workspace `/retention` purges; and all 8 workspace roles can ingest telemetry events (`POST /api/v1/telemetry/events`) and delete their own telemetry via self-service `DELETE /api/v1/telemetry/my-data`.

## Brand Commitments

- **Naming:** Product title **"AI Office Suite"** and top-level studios **"Document Studio"**, **"Spreadsheets"**, **"Presentations"**, **"Intelligence BI"** (PowerBI Studio + Data Analysis & Pivot Explorer + Legacy BI toggle), and **"Appearance"**.
- **Voice & Honesty Commitments:** Formal, bilingual English / ខ្មែរ corporate tone; preserve explicit status disclosures (`Live`, `SIMULATED (isMock: true)`, `Live API`, `Live Controls`, `Reference Benchmark`, `423` policy gates, and `Scroll View (Paginated on PDF Export)`).
- **Non-Fabrication Rule:** Do not invent customer logos, testimonials, SLA guarantees, commercial pricing tiers, or live acoustic WER metrics.

## Evidence on Hand

- Live web studio client and modular workspace components (`apps/web/src/`).
- Bilingual English/Khmer corporate management report fixture (`tests/fixtures/bilingual-management-report.ts`).
- Backend API gateway and domain/platform engines (`apps/api/src/`, `engines/`, `modules/`, `platform/`, `packages/`).
- Verification and security regression suites (`tests/`).
- **Recorded Absences:** External customer case studies, commercial pricing/billing tiers, and real-microphone Khmer/English acoustic WER field telemetry are absent and must never be fabricated.

## Product Principles

1. **Explainable Determinism:** Mutations, financial figures, and AI suggestions remain inspectable, non-destructive, and bound to revision locks before altering approved content.
2. **Honest Surface Boundaries:** Simulated voice adapters (`isMock: true`), fail-closed external gates (`423`/`503`), and static benchmark sub-panels (`Reference Benchmark`) are unmistakably distinguished from live local/PGlite API mutations.
3. **Bilingual Parity First:** English and ខ្មែរ scripts share first-class fidelity across editing, grapheme-boundary range snapping, revision diffs, and document exports.
4. **Clarity Over Silent Denial:** Role restrictions (`reviewer`, `viewer`, `audit:read`) surface actionable explanations directly in context rather than disabling controls without reason.

## Accessibility & Inclusion

- **Baseline Standard:** WCAG 2.2 AA contrast (`>= 4.5:1` for normal copy, `>= 3:1` for large text and UI boundaries) and full keyboard operability (`Tab` focus trapping and `Escape` dismissal on modals/drawers, arrow-key navigation across tabs and rail menus, and safe focus restoration).
- **Touch & Pointer Targets:** Minimum `32px` desktop controls (exceeding WCAG 2.2 SC 2.5.8 `24x24px`) and `>= 44x44px` interactive targets on mobile (`<= 640px`) and `pointer: coarse` input devices.
- **Khmer Script & Motion Inclusion:** Generous vertical clearance (`0` artificial letter-spacing, unclipped Khmer coeng subscripts and vowel signs), per-document language tagging without mislabeling mixed bilingual copy, and complete `prefers-reduced-motion` compliance across transitions, animations, and scroll behavior.
