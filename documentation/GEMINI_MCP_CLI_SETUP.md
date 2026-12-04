# Gemini Web, Antigravity IDE/CLI & Gemini CLI — Local MCP Setup Guide (Phase 1)

## 1. Architecture & Safety Boundaries

`apps/mcp-gemini` (`@ai-office-suite/mcp-gemini`) exposes a standalone **Streamable HTTP MCP Gateway** (`POST /mcp`, stateless JSON response mode) backed by **OAuth 2.1 + PKCE (`S256`)**, **RFC 7591 Dynamic Client Registration (DCR)**, and **RFC 9728 / RFC 8414 discovery metadata** persisted in PostgreSQL (`mcp_oauth_clients`, `mcp_oauth_auth_codes`, `mcp_oauth_tokens`).

- **Default bind address:** `http://127.0.0.1:8788` (loopback-only in Phase 1).
- **Default client profile:** `MCP_CLIENT_PROFILE=read_only_pilot` with `MCP_WRITE_TOOLS_ENABLED=false`.
- **OAuth scopes permitted in pilot:** `documents:read`, `workspace:read`.
- **Mutating & privileged scopes denied:** `documents:propose`, `documents:write`, `ai:apply`, and `audit:read` are stripped/rejected both at OAuth issuance and at MCP tool execution regardless of user role.
- **Database least privilege:** Non-superuser `app_runtime` DB connections cannot directly query `mcp_oauth_*` or `mcp_external_servers` tables or `users`; all token/client/connector operations execute through `SECURITY DEFINER` PostgreSQL RPC functions storing **SHA-256 hashes only** and reusing refresh-token family revocation on replay.
- **Direction B isolation (`ALLOW_LIVE_AI_PROVIDERS=false`):** `apps/api`'s internal AI provider routes remain fail-closed (`HTTP 423`) unless explicitly authorized separately.
- **In-Process Embedded AI MCP Server (`M1`, `modules/ai/src/mcpEmbeddedServer.ts`):** `apps/api` exposes `/api/ai/agent/*` (`GET /tools`, `POST /inspect`, `POST /plan`, `POST /apply`, and `/connectors*`) over `@modelcontextprotocol/sdk` `InMemoryTransport` sharing canonical `MCP_DOC_READ_TOOL_DESCRIPTORS` from `modules/ai/src/mcpCatalog.ts` alongside 7 studio read tools and 5 two-tier approval-gated proposal tools (`20` total tools). `EMBEDDED_MCP_ENABLED=false` fails closed (`503 EMBEDDED_MCP_DISABLED`), and external connector probing (`POST /api/ai/agent/connectors/:connectorId/test`) fails closed (`423 EXTERNAL_MCP_DISABLED`) while `MCP_EXTERNAL_CONNECTORS_ENABLED=false`.

### Exact Read-Only Pilot Tool Catalog (8 Tools)

| Tool Name | Required OAuth Scope | Purpose |
| --- | --- | --- |
| `list_documents` | `documents:read` | Paginated tenant document listing (`q`, `language`, `limit`, `offset`) |
| `get_document` | `documents:read` | Structured metadata, layout, and blocks for one authorized `documentId` |
| `get_document_outline` | `documents:read` | Heading hierarchy, block-type counts, and English/Khmer Unicode coverage |
| `list_document_versions` | `documents:read` | Immutable revision history for a document (`asc` / `desc`) |
| `diff_document_versions` | `documents:read` | Block-level diff between two document revisions |
| `search_documents_content` | `documents:read` | Search titles and plain-text blocks across authorized workspace documents |
| `get_workspace_summary` | `workspace:read` | Read-only workspace metrics and active policy boundary summary |
| `check_document_export_readiness` | `documents:read` | Khmer shaping and page layout readiness check for DOCX/PDF export |

---

## 2. Local Loopback Startup & Verification

### Prerequisites

- PostgreSQL 16 running with schema initialized (or via Docker Compose `migrate` service).
- Environment variables configured (see `.env.example`):
  - `DATABASE_URL=postgres://aios_app:<password>@127.0.0.1:5432/aios_suite`
  - `MCP_HOST=127.0.0.1`
  - `MCP_PORT=8788`
  - `MCP_PUBLIC_ORIGIN=http://127.0.0.1:8788`
  - `MCP_CLIENT_PROFILE=read_only_pilot`
  - `MCP_WRITE_TOOLS_ENABLED=false`

### Migrate & Start Locally (Windows PowerShell)

```powershell
npm.cmd run db:migrate
npm.cmd run build:mcp-gemini
npm.cmd --workspace=@ai-office-suite/mcp-gemini run dev
```

Or built start:

```powershell
npm.cmd --workspace=@ai-office-suite/mcp-gemini run start
```

### Verify Local Health & Discovery Endpoints

```powershell
Invoke-RestMethod http://127.0.0.1:8788/healthz
Invoke-RestMethod http://127.0.0.1:8788/ready
Invoke-RestMethod http://127.0.0.1:8788/.well-known/oauth-protected-resource/mcp
Invoke-RestMethod http://127.0.0.1:8788/.well-known/oauth-authorization-server
```

Unauthenticated `POST http://127.0.0.1:8788/mcp` must return `401 Unauthorized` with a `WWW-Authenticate: Bearer ... resource_metadata="..."` challenge header.

---

## 3. Antigravity IDE & Antigravity CLI (`agy`) Workspace Plugin

A workspace-scoped Antigravity plugin template is checked in at `.agents/plugins/ai-office-suite/`:

- `.agents/plugins/ai-office-suite/plugin.json` (`"disabled": true` by default — safe opt-in)
- `.agents/plugins/ai-office-suite/mcp_config.json` (`url: "http://127.0.0.1:8788/mcp"`)
- `.agents/plugins/ai-office-suite/rules/AGENTS.md` (untrusted workspace content & read-only guardrails)
- `.agents/plugins/ai-office-suite/skills/ai-office-doc-review/SKILL.md`

### Enabling the Plugin in Antigravity IDE

1. Start the local MCP gateway (`http://127.0.0.1:8788`).
2. Review `.agents/plugins/ai-office-suite/mcp_config.json` and `rules/AGENTS.md`.
3. Enable `.agents/plugins/ai-office-suite/plugin.json` (set `"disabled": false` locally or enable it in the Antigravity Plugins panel) — do **not** overwrite your global `~/.gemini/config/mcp_config.json`.

### Installing Antigravity CLI (`agy`) Manually (Security Review Required)

> [!CAUTION]
> Always inspect external installer scripts and official Google/Antigravity release checksums before executing anything on your machine. Do not pipe remote scripts blindly without reading them first.

1. Check if `agy` is already available from your Antigravity IDE installation:
   ```powershell
   Get-Command agy -ErrorAction SilentlyContinue
   ```
2. If not on `PATH`, follow the official Google Antigravity CLI documentation/installer from the Google Developer Portal, download the Windows binary/archive to a temporary folder, inspect its digital signature/hash, and add the verified bin directory to your User `PATH`.
3. Once verified and running in the repository root, Antigravity CLI discovers `.agents/plugins/ai-office-suite/`.

---

## 4. Gemini CLI Opt-In Setup

A non-intrusive configuration template is provided at `.gemini/settings.json.example`:

- Keep `"trust": false` so Gemini CLI prompts before tool invocation.
- Keep `"includeTools"` explicitly restricted to the 8 read-only tools.
- Keep `"oauth.scopes"` limited to `["documents:read", "workspace:read"]`.

To opt in locally (optional, manual step):

1. Inspect `.gemini/settings.json.example`.
2. Merge the `mcpServers.ai_office_suite_mcp` block manually into your personal `~/.gemini/settings.json` (never commit secrets or user settings into git).
3. Authenticate using the interactive OAuth 2.1 + PKCE (`S256`) browser consent flow at `http://127.0.0.1:8788/oauth/authorize`.

---

## 5. Gemini Chat Web Integration (Post-Gate-G03 Opt-In HTTPS Exposure)

> [!IMPORTANT]
> Public exposure is **disabled in Phase 1**. Keep `MCP_HOST=127.0.0.1` and do not start any tunnel or reverse proxy until Gate G03 automated + human verification passes and you explicitly decide to expose the gateway over HTTPS.

When authorized for Gemini Chat Web ("Connected Apps"):

1. Route **only** a dedicated TLS hostname (for example `https://mcp.your-domain.example`) through `cloudflared` or a TLS reverse proxy directly to `http://127.0.0.1:8788` (or keep public bind off on the container/host).
2. Configure:
   - `MCP_PUBLIC_ORIGIN=https://mcp.your-domain.example`
   - `TRUST_PROXY=1` (matching exact reverse proxy hop count)
   - `MCP_CLIENT_PROFILE=read_only_pilot`
   - `MCP_WRITE_TOOLS_ENABLED=false`
3. Note that `https://vertexaisearch.google.com/oauth-redirect` is pre-allowed in DCR redirect-URI validation alongside RFC 8252 loopback URIs (`http://127.0.0.1:<port>/...` and `http://localhost:<port>/...`). All other external redirect URIs are rejected unless explicitly allowlisted in `MCP_ALLOWED_REDIRECT_URIS`.

---

## 6. Emergency Rollback & Token Revocation

- **Instant Kill Switch:** Set `MCP_ENABLED=false` and restart/reload `mcp-gemini`. All `/oauth/*` and `/mcp` endpoints immediately fail closed with `HTTP 503` (`code: "MCP_DISABLED"`), while `/healthz` reports `{ "status": "disabled" }`.
- **Token Revocation:**
  - Single token / token-family revocation: `POST http://127.0.0.1:8788/oauth/revoke` with `token=<raw_token>`.
  - User-wide revocation: incrementing `users.token_version` invalidates all active MCP access and refresh tokens on the very next request (in addition to `memberships.status != 'active'` and `organizations.status != 'active'` checks).
- **Disable Workspace Client Configs:** Set `"disabled": true` in `.agents/plugins/ai-office-suite/plugin.json` or remove the `ai_office_suite_mcp` block from `~/.gemini/settings.json`.

---

## 7. Gate-G03 3-Phase Rollout & `<5s` Emergency Rollback Checklist

### 3-Phase Rollout Sequence

| Phase | Target Clients & Exposure | Mandatory Security Guardrails | Gate Criteria |
| --- | --- | --- | --- |
| **Phase 1 — Loopback Local Pilot (Default)** | Antigravity IDE/CLI & Gemini CLI on `http://127.0.0.1:8788` only | `MCP_HOST=127.0.0.1`, `MCP_CLIENT_PROFILE=read_only_pilot`, `MCP_WRITE_TOOLS_ENABLED=false`, `MCP_EXTERNAL_CONNECTORS_ENABLED=false`, `ALLOW_LIVE_AI_PROVIDERS=false`; 8 read-only tools (`documents:read`, `workspace:read`); `workspace:manage` RBAC on `/api/ai/agent/connectors` mutations | Automated Vitest suite (`tests/mcp-gemini-gateway.test.ts`, `tests/embedded-mcp-server.test.ts`) + live PG16 RLS verification pass |
| **Phase 2 — Gate-G03 Opt-In HTTPS Exposure** | Gemini Chat Web ("Connected Apps") behind dedicated TLS reverse proxy / `cloudflared` | `MCP_PUBLIC_ORIGIN=https://<dedicated-host>`, `TRUST_PROXY=1`; loopback `GET /healthz` allowed only from `127.0.0.1` / `::1` without `Origin`; RFC 8707 `resource` strict validation (`400 invalid_target`); `; Secure` CSRF cookie flags; per-`(IP, email)` `/oauth/authorize` brute-force rate limiter (`429`); `MCP_WRITE_TOOLS_ENABLED=false` retained | Explicit Gate-G03 founder sign-off + external HTTPS staging smoke + `0` untrusted Host/Origin/redirect bypasses |
| **Phase 3 — Propose-Only & External Connectors (Post-Pilot)** | Opt-in proposal tools (`propose_only`) and/or external Streamable HTTP MCP connectors | `MCP_EXTERNAL_CONNECTORS_ENABLED=true` only with HTTPS port `443`-only, expanded SSRF CIDR blocks (incl. TEST-NETs, Teredo `2001::/32`, `2001:db8::/32`, `100::/64`), optional `MCP_EXTERNAL_ALLOWED_HOSTS` FQDN allowlist, pinned DNS-validated fetch (`redirect: "error"`, `1 MB` cap, `AbortSignal.timeout`), tool-schema SHA-256 digest pinning, and `\p{Cf}` / indirect prompt-injection scrubbing | Separate founder approval (`APPROVAL-05` / `APPROVAL-06`) + security re-audit before toggling `MCP_EXTERNAL_CONNECTORS_ENABLED=true` |

### `<5s` Emergency Rollback Checklist

Execute these steps in order if anomalous OAuth activity, prompt injection, or connector misbehavior is observed:

1. **Trigger Immediate Gateway Kill Switch (`<5s`):** Set `MCP_ENABLED=false` and restart/reload `mcp-gemini` (or `docker compose stop mcp-gemini`). Confirm `POST /mcp` and `/.well-known/oauth-*` fail closed with `HTTP 503` (`code: "MCP_DISABLED"`).
2. **Disable Embedded & External AI MCP Boundaries (`<5s`):** Set `EMBEDDED_MCP_ENABLED=false` (returns `503 EMBEDDED_MCP_DISABLED` on `/api/ai/agent/*`) and `MCP_EXTERNAL_CONNECTORS_ENABLED=false` (returns `423 EXTERNAL_MCP_DISABLED` on `/api/ai/agent/connectors/:id/test`), and revert `MCP_CLIENT_PROFILE=read_only_pilot` / `MCP_WRITE_TOOLS_ENABLED=false`.
3. **Sever Public Ingress Immediately:** Stop the `cloudflared` tunnel or remove the reverse-proxy `/mcp` & `/oauth` upstream route so only loopback `127.0.0.1` remains reachable.
4. **Revoke Active Tokens & Sessions:**
   - Call `POST /oauth/revoke` with `token=<token>` (requires valid `client_secret` whenever `client_id` is supplied) to revoke individual token families.
   - Increment `users.token_version` (or set `memberships.status` / `organizations.status` inactive) to immediately invalidate all active Bearer tokens on their next `POST /mcp` call.
5. **Post-Rollback Verification:** Confirm `GET /healthz` returns `"status": "disabled"`, `POST /mcp` returns `503` (or `401` if stopped at proxy), `POST /api/ai/agent/connectors/:id/test` returns `423`, and audit logs capture any denied events cleanly.
