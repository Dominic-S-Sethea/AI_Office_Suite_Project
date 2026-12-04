# AI Tool & Operation Contracts — AI Office Suite

**Phase:** D1 / D4.01 & SS-00 Baseline  
**Invariant:** AI models never mutate database, filesystem, or DOM state directly. They emit structured, schema-validated proposals checked against revision locks, selection hashes, RBAC, and explicit user approval.

## 1. Document Operation Proposal (`DocumentOperationProposal`)

Validated by Zod schema in `packages/validation/src/index.ts` and executed deterministically in `engines/document/src/documentEngine.ts`:

```json
{
  "operationId": "op_uuid",
  "documentId": "doc_uuid",
  "expectedRevision": 2,
  "selection": {
    "blockId": "blk_exec_summary",
    "startOffset": 0,
    "endOffset": 145,
    "selectedText": "...",
    "selectionHash": "a1b2c3d4e5f60718"
  },
  "action": "replace_selection",
  "params": { "replacement": "..." },
  "requestedBy": "user_editor_1",
  "riskLevel": "medium",
  "requiresApproval": true,
  "source": "voice_command",
  "inputLanguage": "km",
  "outputLanguage": "km",
  "originalCommand": "បកប្រែកថាខណ្ឌនេះជាភាសាខ្មែរ",
  "explanation": "Translate the selected paragraph into Khmer and preserve its corporate meaning.",
  "previewDiff": {
    "blockId": "blk_exec_summary",
    "beforeText": "...",
    "afterText": "...",
    "summary": "Replace selected content in block blk_exec_summary."
  },
  "createdAt": "2026-11-26T00:00:00.000Z"
}
```

### Supported D1.04 Actions (English & Khmer Commands)
1. `insert_text` — snaps offset to Khmer `Intl.Segmenter` grapheme boundaries (never splits `U+17D2` coeng clusters).
2. `replace_selection` — verifies `selectionHash`; throws `409 SELECTION_MISMATCH` if block text drifted.
3. `set_heading` — converts paragraph/heading between normal (`0`) and `H1..H3`.
4. `toggle_bold` — applies or removes bold formatting.
5. `set_alignment` — `left | center | right | justify`.
6. `insert_table` — bounded `1..20` rows × `1..10` cols; parses both Arabic (`3x3`) and Khmer (`៣x៣`) numerals.
7. `undo_last` — creates a new non-destructive revision restoring the previous revision's snapshot.

## 2. Spreadsheet Operation Proposal (`SpreadsheetOperationProposal`, FR-03 SS-00)

```json
{
  "operationId": "sop_uuid",
  "workbookId": "wb_finance_demo",
  "expectedRevision": 1,
  "sheetName": "Finance",
  "targetRange": "D2:D4",
  "action": "set_range_formula",
  "formula": "=B2-C2",
  "fillMode": "adjust_relative_references",
  "requiresApproval": true,
  "inputLanguage": "km",
  "source": "voice_command",
  "originalCommand": "គណនាប្រាក់ចំណេញ ដោយយកចំណូលដកចំណាយ",
  "explanation": "Insert editable formula =B2-C2 across D2:D4 with relative row adjustment."
}
```

### Guardrails
- **Formula over hardcoded values:** Calculation proposals insert editable formulas evaluated by `recalculateWorkbook()`.
- **Protected cells:** Targets marked `protected: true` fail with `403 PROTECTED_CELL`.
- **Format vs Conversion:** `"Format as USD"` changes `numberFormat` only; `"Convert to USD"` returns `blockedReason: "EXCHANGE_RATE_REQUIRED"` until rate, source, and effective date are supplied.

## 3. Analytical Operation & Result Contracts (`AnalyticalQuery`, `AnalyticalResult`, `LinkedMetricReference`, FR-05 AN-00)

Validates all natural-language analytical plans via `scanForUnsafeAnalyticalInput()` and deterministic `planAnalyticalCommand()` (`isMockPlanner: true`), compiling only allowlisted operations executed by `BusinessAnalysisEngine` (`engines/analytics/src/analyticalEngine.ts`):

- **Supported Allowlisted Operations:** `calculate_metric`, `compare_metrics`, `group_by_dimension`, `budget_vs_actual`, `period_comparison`, `distinct_count`, `descriptive_stats`, `contribution_ranking`, `historical_trend`, `basic_anomaly`.
- **Clarification Gate:** Ambiguous `"Calculate profit"` / `"គណនាប្រាក់ចំណេញ"` resolves to `clarificationRequired: true` rather than guessing `FIN-GROSS-PROFIT` vs `FIN-OPERATING-PROFIT`.
- **Observed Facts vs AI Interpretation:** Every `AnalyticalResult` populates `observedFacts` strictly from executed BigInt/DuckDB numbers and marks optional narrative commentary with `aiInterpretation.isObservedFact = false`.
- **Cross-Module Extension:** `LinkedMetricReference` adds `provenanceId`, `calculationEngineVersion`, `precisionPolicyId`, `status`, and `unavailableReason` cleanly in place across Document Studio, Spreadsheet Studio, Presentation Studio, and Intelligence Studio.

## 4. Presentation Operation Proposal (`PresentationOperationProposal`, FR-06 PS-00)

Validates all typed/mock English & Khmer commands in `PresentationWorkspaceStore`:
- **Actions:** `add_slide`, `replace_text`, `move_resize_element`, `apply_theme`, `insert_metric`, `change_chart_type`, `translate_narrative`, `undo_last`.
- **Invariants:** Explicit `expectedRevision` (`409`), `requiresApproval: true`, exact `targetElementId` binding, immutable certified `sourceRefs` & `chartSpec.series` when swapping `chartType` or translating slide text, and `scanForPromptInjection()` over both commands and slide text.

## 5. Intelligence Studio Operations & Shared `ChartSpec` (`FR-07 BI-00`)

- **`planBiDashboardCommand` (`isMockPlanner: true`):** Bounded EN/KM operation resolution (`set_department_filter`, `set_chart_type`, `query_metric`, `create_presentation_draft`) sanitized via `scanForUnsafeAnalyticalInput()`.
- **`ChartSpec` & `ChartDataBinding`:** Shared chart payload validated via `validateChartSpecSafety()` (no `<script>`, URLs, or JS callbacks) and compiled uniformly by Apache ECharts SSR (`engines/intelligence/src/chartAdapters.ts`), Vega-Lite comparison JSON, and `PptxGenJS` native OOXML chart generation (`engines/presentation/src/pptxExporter.ts`).

## 6. Cross-Module Integration & Workflow Operation Registry (`FR-08 XI-00`)

- **`planCrossModuleWorkflow()` (`engines/integration/src/aiWorkflowPlanner.ts`, `isMockPlanner: true`):** Parses equivalent English and Khmer multi-module instructions (FR-08 §14 & §16), requests clarification when reporting period/context is missing, enforces `requiresApproval: true`, and refuses unapproved direct package publication (`blockedDirectExecution: true`).
- **Allowlisted Cross-Module Tool Targets:** `find_artifacts`, `get_artifact_metadata`, `resolve_reporting_context`, `execute_metric_query`, `get_verified_result`, `insert_linked_metric`, `insert_linked_chart`, `check_source_updates`, `preview_refresh`, `create_workflow_plan`, `run_workflow_step`, `reconcile_artifact_metrics`, `validate_package`, `request_package_review`, `publish_approved_package` (requires matching digest-bound `PublicationApproval`), `cancel_workflow`, `resume_workflow`, `restore_revision`.

## 7. Unified AI Intelligence Core (`FR-09 AIC-00`)

Unifies all studio planners behind a single app-owned governance and verification layer in `modules/ai`:
- **Provider & Routing Policy (`modules/ai/src/providers.ts`):** `AIProviderAdapter` + `AIModelDescriptor` capability registry + fail-closed `ModelRoutingPolicyEngine`. Missing policies reject with `MISSING_MODEL_ROUTING_POLICY`; privacy-unsafe fallbacks reject with `PRIVACY_UNSAFE_FAILOVER_BLOCKED`; external LLM providers (`openai`, `anthropic`, `google-gemini`) fail closed with `423 EXTERNAL_AI_PROVIDER_NOT_AUTHORIZED`; local mocks carry `isMock: true`.
- **Versioned Tool Registry & Exact Final-State Verifier (`modules/ai/src/toolRegistry.ts`):** `ToolDefinitionRegistry` validates strict `allowedParamKeys`, scans all string arguments via `scanForPromptInjection()`, checks semantic versions (`TOOL_VERSION_MISMATCH`), invokes real deterministic engines, and runs independent `verifyFinalState()` post-execution invariant assertions (`POST_EXECUTION_VERIFICATION_FAILED` on `#DIV/0!`, cycles, or revision drift).
- **Permission-Aware Corporate Knowledge Retrieval (`modules/ai/src/knowledgeRetrieval.ts`):** Two-stage authorization (ACL pre-filter by tenant, workspace visibility, role, department, and non-revoked revision before prompt assembly, plus response-time `recheckCitations()` against live revocation tombstones), indirect prompt-injection sanitization, contradictory-metric detection (`conflicting_evidence`), and explicit `insufficient_evidence` reporting.
- **Durable `AgentRun` Lifecycle (`modules/ai/src/agentRuntime.ts`):** `AiIntelligenceCore` enforces `PolicyDecisionEngine` authorization BEFORE model invocation, explicit approval gating (`APPROVAL_REQUIRED`), atomic quota reserve/settle/release hooks, idempotency by `(tenantId, workspaceId, idempotencyKey)`, safe mid-run cancellation, and explicit separation of `verifiedFacts` from non-authoritative `aiInterpretation` (`isAuthoritative: false`).

## 8. Live LLM ZDR HTTP Transport Contracts & Bilingual Evaluation (`TF-08` / `NFR-T30`)

External live LLM transport in `modules/ai/src/providers.ts` (`HttpLiveAIProviderAdapter`, delegated from `FailClosedExternalAIProviderAdapter`) uses Node 22 built-in `fetch` with zero external LLM SDKs and zero static `@ai-office-suite/intelligence-engine` dependencies (`AGENTS.md` Rule 2).

### Fail-Closed Authorization & ZDR Attestation Gates
- **Master External Gate (`423`):** Remains locked by default (`ALLOW_LIVE_AI_PROVIDERS !== "true"` -> `423 EXTERNAL_AI_PROVIDER_NOT_AUTHORIZED`) until explicit founder `APPROVAL-03` / `APPROVAL-07`.
- **Secondary Credential & ZDR Attestation Gates (`423`):** When `ALLOW_LIVE_AI_PROVIDERS === "true"`, requests still fail closed before any outbound HTTP call if provider credentials are absent (`423 EXTERNAL_AI_CREDENTIALS_MISSING`) or if `model.zeroDataRetention === true` lacks explicit provider ZDR attestation (`OPENAI_ZDR_APPROVED=true`, `ANTHROPIC_ZDR_APPROVED=true`, or `VERTEX_AI_ZDR_APPROVED=true` -> `423 EXTERNAL_AI_ZDR_ATTESTATION_MISSING`).
- **Non-ZDR Downgrade Guard (`403`):** `gemini-non-zdr-standard-gated` (`zeroDataRetention: false`, `maxClassification: "internal"`) is strictly rejected with `403 ZERO_DATA_RETENTION_REQUIRED` / `EXCEEDS_MODEL_CLASSIFICATION_CEILING` for `confidential` / `restricted` data or when `requireZeroDataRetention` / `GEMINI_REQUIRE_VERTEX_ZDR=true` is active. Enterprise confidential Gemini routing uses `gemini-2.5-flash-vertex-zdr` (`dataResidency: "ap-southeast"`, `zeroDataRetention: true`, `maxClassification: "confidential"`).

### Provider Wire Contracts (`https:`-only, `redirect: "error"`)
1. **`openai` (`POST https://api.openai.com/v1/responses`):**
   - Headers: `Authorization: Bearer ${OPENAI_API_KEY}`, `Content-Type: application/json`, optional `OpenAI-Organization` / `OpenAI-Project`, `X-Client-Request-Id`.
   - ZDR Payload: mandatory `store: false`, `temperature: 0`, `max_output_tokens <= 4096`, no `previous_response_id`; structured schema emits `text.format = { type: "json_schema", name, strict: true, schema }`; tools emit strict function declarations.
2. **`anthropic` (`POST https://api.anthropic.com/v1/messages`):**
   - Headers: `x-api-key: ${ANTHROPIC_API_KEY}`, `anthropic-version: 2023-06-01`, `content-type: application/json`.
   - ZDR Payload: **zero** `cache_control` prompt caching blocks, `temperature: 0`, `max_tokens <= 4096`, opaque `metadata.user_id` pseudonym (no raw PII); structured schema emits `output_config: { format: { type: "json_schema", schema } }`; tools emit `strict: true` schemas.
3. **`google-gemini` (Split Vertex ZDR vs Developer API Non-ZDR):**
   - **Vertex ZDR (`zeroDataRetention: true`):** `POST https://${region}-aiplatform.googleapis.com/v1/projects/${VERTEX_PROJECT_ID}/locations/${region}/publishers/google/models/${modelId}:generateContent` (`asia-southeast1` default for `"ap-southeast"`), `Authorization: Bearer ${VERTEX_ACCESS_TOKEN ?? GEMINI_API_KEY}`, **no** `googleSearch` grounding, **no** `cachedContent`, `generationConfig: { temperature: 0, maxOutputTokens <= 4096, responseMimeType: "application/json", responseSchema }`.
   - **Developer API Non-ZDR (`zeroDataRetention: false` only, `public`/`internal`):** `POST https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent`, `x-goog-api-key: ${GEMINI_API_KEY}` (never URL query `?key=`).

### Payload Sanitization, Caps, Timeouts & Retry Bounds
- **Pre-Outbound PII & Secret Redaction (`sanitizeOutboundPromptPayload()`):** Scrubs `sk-*`, `sk-ant-*`, `AIza*`, JWTs (`eyJ...`), `Bearer` tokens, `aios_session=`, AWS `AKIA`/`ASIA`, GitHub `ghp_*`, DB URIs, PEM private keys, email addresses, and Cambodian phone numbers (`(?:\+855|0)[1-9]\d{7,8}`) before external dispatch (`agentRuntime.ts` invokes this automatically whenever `!routingDecision.selected.isMock`, and `HttpLiveAIProviderAdapter` re-enforces it pre-flight).
- **Pre-Flight & Streaming Caps:** Prompt length `<= 128_000` chars, structured schema `<= 32_768` bytes, tools `<= 20`, serialized body `<= 524_288` bytes (`400 AI_REQUEST_TOO_LARGE`); streaming inbound response reader capped at `1_048_576` bytes (`502 AI_RESPONSE_TOO_LARGE`).
- **Output Safety & Structural Guards:** Rejects prototype-pollution keys (`__proto__`, `constructor`, `prototype`) and nesting depth `> 16` (`502 AI_INVALID_RESPONSE_PAYLOAD`), truncated stop reasons (`length`, `max_tokens`, `MAX_TOKENS`, `max_output_tokens` -> `502 AI_OUTPUT_TRUNCATED`), and unsafe decoded outputs failing `scanForPromptInjection()` (`502 AI_UNSAFE_OUTPUT_BLOCKED`).
- **Timeouts & Retries:** `AbortController` enforces `15_000 ms` per-attempt timeout and `35_000 ms` overall ceiling (`504 AI_REQUEST_TIMEOUT`; caller abort -> `499 AI_REQUEST_ABORTED`). Retries at most `2` times strictly on `429`, `502`, `503`, `504`, or transient network errors honoring `Retry-After` (bounded inside remaining ceiling) or exponential jitter; never retries `400`, `401`, `403`, `404`, `409`, `413`, `422`, or `423`.

### Bilingual `NFR-T30` Evaluation Rubric (`runBilingualNfrT30EvalHarness()`)
- **Separate EN / KM Denominators:** Evaluates `62` held-out bilingual cases (`31` English, `31` Khmer across Document Grounding, Tabular/Financial FR-05 Grounding, BI/Diagram Grounding, RAG Citation/Conflict/Abstention, and critical Adversarial Refusal/Injection) and computes `enPassRate` and `kmPassRate` independently so high English pass rates cannot mask Khmer regressions.
- **Khmer Unicode & Financial Invariants:** Verifies Unicode `NFC` normalization, `danglingCoengCount === 0` (`@ai-office-suite/document-engine` `analyzeKhmerText()`), non-zero Khmer script for `km` targets, `khmerNumeralsToArabic()` parity, zero `\uFFFD` corruption, and strict safety scanning.
- **Regression Gate (`evaluateModelUpgradeRegression()`):** Blocks model activation on any `critical` safety/financial/bilingual regression, pass rate below threshold (`enPassRate < minEnPassRate` or `kmPassRate < minKmPassRate`), or pass rate below active baseline; `isMockOnly: true` runs are explicitly tagged and blocked when `requireNonMock: true` for live `APPROVAL-03`/`APPROVAL-07` evidence.
