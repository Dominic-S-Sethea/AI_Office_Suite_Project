---
description: AI Office Suite workspace engineering, security, database, Docker, and pure CSS UI guardrails approved from learning_proposal.md.
---

# AI Office Suite Workspace Rules

## 1. Windows PowerShell 5.1 Command & Subprocess Hygiene
- Never chain commands with `&&` in Windows PowerShell 5.1; use `; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }` and invoke `npm.cmd` and `npx.cmd`.
- Keep all subprocess launches (`scripts/dev.mjs`, Chromium PDF/PNG exporters, isolated `apps/workers`) strictly argv-based with `windowsHide: true` and `shell: false` (never `shell: true`).

## 2. Container Boundary (`modules/ai` vs `engines/intelligence`)
- Never add static imports of `@ai-office-suite/intelligence-engine` inside `modules/ai/` because `docker/Dockerfile.mcp-gemini` builds without `engines/intelligence`.
- Expose new AI-assisted studio tools (`list_dashboards`, `plan_dashboard_generation`) through optional async adapter callbacks on `EmbeddedMcpStudioBackend` wired at composition time in `apps/api/src/app.ts`.

## 3. `24` `FORCE RLS` Invariant & Auxiliary `SECURITY DEFINER` Tables
- Preserve the exact `24` tenant-scoped `FORCE ROW LEVEL SECURITY` tables invariant asserted under `platform/database/` (Core `8`, XI `7`, PA-00 `9`).
- For auxiliary platform/UI persistence tables (`user_ui_preferences`, `user_feedback`, `ui_visual_overrides`, `ui_visual_proposals`, `ui_visual_revisions`, `ux_telemetry_events`, `mcp_oauth_*`, `mcp_external_servers`, `migration_batches`, `schema_migrations`), keep direct table privileges revoked from `app_runtime` (`REVOKE ALL ... FROM app_runtime`) and expose narrow `SECURITY DEFINER SET search_path = public, pg_temp` RPC functions.
- Register new API route prefixes (`/api/ui-layout`, `/api/v1`) immediately in `PROTECTED_API_PREFIXES` (`apps/api/src/routes/authRoutes.ts`) and `noStorePrefixes` (`apps/api/src/app.ts`).

## 4. Pure CSS `--pm-*` Engine, `DESIGN.md` Token Parity & Khmer Typography
- Never introduce Tailwind CSS or external font CDNs; use pure CSS `--pm-*` custom properties and self-hosted `@fontsource/*` imports (`apps/web/src/styles/fonts.ts`).
- Preserve Khmer typography defaults: `1.8` prose / `1.65` heading line-height and `0` letter-spacing so coeng subscripts never clip.
- Sync intentional new color, typography, and border-radius tokens into `DESIGN.md` YAML frontmatter so `impeccable detect --json` maintains `0` `design-system-*` token advisories.

## 5. Authoring Clarity Mode, Zero-Sink SVG Rendering & Standalone Test Fallback
- Mark document manuscripts (`.page-sheet`) and BI / diagram authoring canvases with `data-authoring-clarity="true"` and `data-cursor-ignore="true"`.
- Render server-generated charts and diagrams via `<img src={svgToDataUri(...)} />`; never use `eval(`, `new Function`, `innerHTML`, or `dangerouslySetInnerHTML`.
- Keep context provider fallback guards via `useOptionalTheme()` inside `apps/web/src/App.tsx` so isolated Vitest mounts of `<App />` without `apps/web/src/main.tsx` share live context safely.

## 6. CSS Cascade Ordering for Mobile Touch Targets & Responsive Reflow
- Place `@media (max-width: 640px), (pointer: coarse)` `min-height: 44px` overrides at the bottom of stylesheets (or with higher specificity than component `.pm-*-trigger` rules) so mobile tap targets never shrink below `44px`.
- Ensure `.page-sheet` and flex/grid containers reflow cleanly (`min-width: 0; max-width: 100%`, fluid sheet widths) across intermediate (`<=1180px`) and mobile (`<=960px`) breakpoints.

## 7. Observable Dev Daemons & Read-Only Audit Freeze Gate
- When verifying live UI flows on Windows, start separate API (`tsx`) and Vite dev daemons and wait for explicit `server.started` and `Local: http://127.0.0.1:5174/` readiness in logs before invoking browser checks.
- Freeze all workspace edits after passing the full verification gate (`lint:hygiene`, `lint:licenses`, `sbom`, `typecheck`, `build`, `npm.cmd test`, `bench:check`, `npm.cmd audit --omit=dev --audit-level=high`) before executing a read-only `/ui-audit` pass, and await explicit user approval before modifying any audit findings.
