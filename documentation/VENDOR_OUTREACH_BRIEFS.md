# Commercial Licensing & Vendor Outreach Briefs — AI Office Suite (`APPROVAL-04` Evaluation Pack)

**Status:** Approved for Vendor Outreach Prep (`Approval #3`); **`APPROVAL-04` (Technology/Edition/License Selection) PENDING FOUNDER REVIEW** — **No commercial license purchase, trial download of unapproved packages, or binding contract is authorized without explicit founder review of written vendor responses and PoC evidence.**  
**Prepared For:** Founder Procurement & CTO Architecture Review  
**Scope:** Multi-tenant SME Cloud SaaS (`10–250` seats/org) with optional future self-hosted / private-VPC deployment (`WS-15`).  
**Cross-References:** `documentation/TECHNICAL_DECISIONS.md` (`TD-DOC-01`, `TD-SHT-01`, Draft `ADR-DOC-01`, Draft `ADR-SHT-01`), `documentation/D1_FEASIBILITY_REPORT.md`, `documentation/DOCUMENT_COMPATIBILITY_MATRIX.md`, `documentation/SPREADSHEET_FEASIBILITY_REPORT.md`, `documentation/FINANCIAL_PRECISION_POLICY.md`, `documentation/SLICE_S1_S3_IMPLEMENTATION_BLUEPRINT.md`.

---

## 1. Tiptap Pages (`@tiptap-pro/extension-pages`) — Document Studio Pagination (`TD-DOC-01`)

- **Context:** AI Office Suite currently runs `@tiptap/core@3.35.0`, `@tiptap/react@3.35.0`, `@tiptap/pm@3.35.0`, and `prosemirror-*` (`MIT`) paired with `docx@9.16.0` (`MIT`), `mammoth@1.13.0` (`BSD-2-Clause`), `fflate@0.8.3` (`MIT`), self-hosted `@fontsource/noto-sans-khmer@5.3.0` / `@fontsource/kantumruy-pro@5.3.0` (`OFL-1.1`), and hardened headless Chromium/HarfBuzz PDF rendering (`engines/file-conversion/src/pdfExporter.ts`). `@tiptap-pro/extension-pages` is **NOT installed**. Currently `apps/web/src/components/DocumentEditor.tsx` renders a continuous `.page-sheet` Scroll View (`Scroll View (Paginated on PDF Export)`). Before `D3` builds interactive multi-page editing UX, we need written pricing, redistribution terms, and Khmer validation for **Tiptap Pages** vs. bounded custom ProseMirror pagination.
- **Outreach Questions to Vendor:**
  1. Does a single Tiptap commercial license cover SaaS multi-tenant redistribution across an unlimited number of SME customer organizations and seats, or is pricing metered per end-user / MAU / workspace?
  2. What offline / self-hosted license validation guarantees apply for air-gapped or private-VPC SME deployments (`WS-15`)?
  3. Does `@tiptap-pro/extension-pages` preserve complex **Khmer Unicode (`km-KH`) coeng subscripts and zero-width word wrapping (`Intl.Segmenter` / ICU)** across automatic page breaks without splitting stacked clusters?
  4. Are source maps and deterministic Node/Playwright print-parity hooks included?
- **Acceptance Criteria Before Purchase:** Validated 10-page bilingual Khmer/English contract sample without coeng clipping (`0` dangling/split `U+17D2` clusters, `1.8` prose / `1.65` heading line-height, `0` letter-spacing), Chromium HarfBuzz PDF break parity (`NFR-T36`), desktop Word open (`NFR-T33`), and predictable unit-economics per SME tenant.

---

## 2. Univer Pro — Spreadsheet Studio Engine Candidate #1 (`TD-SHT-01`)

- **Context:** Univer core packages (`@univerjs/*`) are `Apache-2.0`, while **Univer Pro** covers full-fidelity server XLSX import/export, collaborative formulas, print/PDF, and pivot/chart capabilities (`R-04`). Neither `@univerjs/core` nor `@univerjs/sheets` is currently installed in `package-lock.json`.
- **Outreach Questions to Vendor:**
  1. Exact feature boundary between `Apache-2.0` Univer core and commercial **Univer Pro** (specifically: formula engine, Excel XLSX import/export fidelity, conditional formatting, data validation, and PivotTables).
  2. Commercial OEM / SaaS redistribution license structure (flat platform fee vs. per-tenant / per-seat tier) for SME customers (`10–250` staff/org) plus self-hosted / air-gapped deployment (`WS-15`).
  3. Server-side Node headless recalculation package availability & memory footprint for `200,000+`-cell workbooks (`SHT-01.02`) inside isolated `apps/workers` subprocesses.
  4. Native Khmer (`Noto Sans Khmer`, `Kantumruy Pro`) rendering, IME composition, coeng subscript integrity, and WCAG 2.2 AA screen-reader / keyboard accessibility inside canvas/DOM grid cells (`RISK-15`), plus Excel `1900`/`1904` date systems.
- **Acceptance Criteria Before Purchase:** Transparent written OEM quote + written Core-vs-Pro matrix + `200k`-cell browser & headless worker benchmark + Khmer canvas/IME/WCAG accessibility sign-off + desktop Excel reopen (`NFR-T34`).

---

## 3. Handsontable + HyperFormula Commercial — Spreadsheet Engine Candidate #2 (`TD-SHT-01`)

- **Context:** Open-source HyperFormula is `GPL-3.0-only` (`R-02` — prohibited in closed commercial SaaS without a commercial dual-license and rejected by `scripts/check-licenses.mjs`). Neither `handsontable` nor `hyperformula` is installed in `package-lock.json`. Therefore **BOTH** Handsontable and HyperFormula must be quoted under written commercial OEM terms. Note also that HyperFormula lacks dynamic array spill (`FILTER`/`UNIQUE`/`SORT`) and structured table references (`documentation/SPREADSHEET_FEASIBILITY_REPORT.md`), and does not include native XLSX I/O (requiring retention of hardened `exceljs@4.4.0` or a permissive alternative).
- **Outreach Questions to Vendor:**
  1. Bundled annual OEM/SaaS pricing for **Handsontable + HyperFormula Commercial** covering multi-tenant cloud SaaS + future air-gapped / self-hosted option (`WS-15`).
  2. Does HyperFormula commercial support deterministic headless Node.js worker execution decoupled from browser UI state, plus Excel-compatible `ROUND`, `SUMIFS`, `XLOOKUP`/`VLOOKUP`, and `1900`/`1904` date serials? What is the roadmap for dynamic array spill (`FILTER`/`UNIQUE`/`SORT`) and structured table references?
  3. Explicit redistribution rights covering our backend calculation workers (`SHT-03`) and frontend grid, plus CI/staging/developer seat counts.
- **Acceptance Criteria Before Purchase:** Written commercial redistribution clarity eliminating all `GPL-3.0-only` obligations + `200k`-cell DOM grid & headless worker memory/latency test + Khmer column-wrap/IME verification + desktop Excel reopen (`NFR-T34`).

---

## 4. ONLYOFFICE Docs Developer Edition — Optional Document & Spreadsheet Backup Benchmark (`R-01`)

- **Context:** **ONLYOFFICE Community Edition is permanently excluded (`AGPL v3`, `R-01`)** and blocked by `scripts/check-licenses.mjs`. Only the proprietary **Developer Edition** is eligible as an **optional backup benchmark** if both primary spreadsheet candidates fail mandatory gates or pricing. It already failed `D1.01` Document Studio criteria due to heavy multi-service Document Server container footprint, constrained `DocsAPI` plugin sandbox for approval-gated AI, and documented historical canvas Khmer shaping/cursor caveats.
- **Outreach Questions to Vendor:**
  1. Concurrent connection pricing and hardware/RAM footprint for SME SaaS hosting of ONLYOFFICE Document Server Developer Edition.
  2. API/Plugin hooks for enforcing AI Office Suite's **approval-gated AI proposals**, RBAC permissions, and linked governed datasets (`LinkedMetricReference`) without exposing raw document server bypasses.
  3. HarfBuzz/ICU Khmer rendering parity in collaborative Document & Spreadsheet canvases.
- **Acceptance Criteria (Only If Escalated to Backup Benchmark):** Written Developer Edition commercial terms waiving AGPL + Khmer cluster/cursor pass + container memory envelope within SME SaaS unit economics.

---

## 5. Non-Negotiable Procurement Guardrails

1. Every commercial license agreement must explicitly waive copyleft (`AGPL` / `GPL-3.0`) propagation across our proprietary codebase.
2. No per-developer-seat ambush clauses or undocumented production-volume overage penalties.
3. Founder & legal counsel must review the actual vendor SLA and DPA before any procurement payment.

---

## 6. `APPROVAL-04` Mandatory Pass/Fail Hard Gates (V1.4 §18 — Outside Weighted Scoring)

Per `documentation/AI_Office_Suite_FR12_FR13_Main_Research_Report_V1.4.md` (§18), **mandatory hard gates are evaluated BEFORE weighted scoring**. Any candidate with an unresolved mandatory failure is **REJECTED or BLOCKED** — it MUST NOT be averaged away by a high weighted score on other dimensions.

| Hard Gate ID | Mandatory Requirement | Document Pagination (`TD-DOC-01`) | Spreadsheet Engine (`TD-SHT-01`) | Fail Condition |
| :--- | :--- | :--- | :--- | :--- |
| **HG-01** | **Lawful Commercial License & Zero Copyleft Propagation** | Written MIT/commercial SaaS multi-tenant redistribution terms; zero AGPL/GPL contamination. | Written OEM terms eliminating `GPL-3.0-only` (`R-02`) and `AGPL v3` (`R-01`), plus explicit Univer Core (`Apache-2.0`) vs. Pro boundary (`R-04`). | Missing written license waiver, copyleft viral trigger, or undisclosed per-tenant sublicense ban. |
| **HG-02** | **Security, Privacy & Offline `WS-15` Validation** | Zero mandatory telemetry/phone-home; zero `eval`/`innerHTML` XSS sinks; offline/air-gapped VPC key validation; pure CSS `--pm-*` (no CDN fonts). | Zero outbound phone-home; macro `.xlsm` (`vbaProject.bin`) & external link blocking; OWASP CSV formula-injection neutralization (`SHT-T17`); offline `WS-15` worker execution. | Online-only license activation that breaks air-gapped VPCs, mandatory cloud document upload, or XSS/macro bypass. |
| **HG-03** | **Core Editability, Precision & Bilingual EN/KM Correctness** | Zero dangling/clipped Khmer `U+17D2` coeng subscripts across page breaks (`1.8` prose / `1.65` heading, `0` letter-spacing); lossless `StudioDocument` + `tiptapCodec.ts` round-trip. | Deterministic Excel formula semantics (`ROUND`, `SUMIFS`, `VLOOKUP`, `1900`/`1904` dates, cycle detection, explicit `#NAME?` never silent `0`); raw value vs. display format (`"001245"` text ID, `USD`/`KHR` tags); **`FIN-POL-V1` BigInt metrics strictly retained in `engines/analytics`**. | Silent coeng corruption, silent `#NAME? -> 0` coercion, leading-zero stripping, or overriding server `FIN-POL-V1` BigInt authority. |
| **HG-04** | **Accessibility (`WCAG 2.2 AA`) & Recoverability** | Keyboard-operable editing, `data-authoring-clarity="true"` compatibility, optimistic revision `409` safety, clean rollback to Scroll View + HarfBuzz PDF. | Full keyboard grid navigation + screen-reader ARIA cell/header semantics (`RISK-15`), protected-cell `403` guard (`SHT-T09`), clean rollback via `SpreadsheetGridAdapter` (`apps/web/src/components/SpreadsheetStudio.tsx`). | Inaccessible canvas-only grid with no ARIA fallback, or irreversible proprietary storage format. |

---

## 7. Weighted Evaluation Matrices (V1.4 §18 Weights — Unmeasured Cells Marked `PENDING POC/QUOTE`)

All weights follow V1.4 §18 verbatim: **Fidelity & Correctness (`25%`)**, **Integration & Customization (`20%`)**, **Operational Simplicity & Maintainability (`15%`)**, **Resource Performance (`15%`)**, **EN/KM & Accessibility (`15%`)**, **Commercial Cost & TCO (`10%`)**. Per V1.4 §18, **scores are NEVER invented without empirical PoC or written quote evidence**; unavailable metrics are explicitly marked **`PENDING POC/QUOTE`**.

### 7.1 Matrix A — Document Studio Pagination (`TD-DOC-01` / Draft `ADR-DOC-01`)

| Criterion (V1.4 Weight) | Option A1: Tiptap Pages (`@tiptap-pro/extension-pages`) | Option A2: Bounded Custom ProseMirror Pagination | Option A3 (Baseline / Fallback): Scroll View + Chromium HarfBuzz Print Preview |
| :--- | :--- | :--- | :--- |
| **Hard Gates (`HG-01`..`HG-04`)** | **`PENDING POC/QUOTE`** *(needs commercial/offline terms & Khmer break PoC)* | **PASS (MIT Core)** *(subject to `D3` Khmer/table split QA)* | **PASS (Verified Locally)** *(single continuous `.page-sheet`; no live in-editor page breaks)* |
| **Fidelity & Correctness (25%)** | **`PENDING POC/QUOTE`** — Native interactive page breaks, running headers/footers; print parity vs. `pdfExporter.ts` & Word (`NFR-T33`) untested. | **`PENDING POC`** — Full control over `PageLayoutConfig` & `pdfExporter.ts` parity, but multi-page table splitting & footnote flow are complex. | **2.5 / 5** *(Verified Local)* — Exact PDF `@page` export (`DOC-T06`, `NFR-T36`), but no visual page-break pagination while typing (`DocumentEditor.tsx` L1364). |
| **Integration & Customization (20%)** | **`PENDING POC`** — Native `@tiptap/react@3.35.0` extension; must prove compatibility with `blockId`, atomic `linkedMetricPlaceholder`, `SafeImageNode`, `SafeLinkMark`, and `tiptapCodec.ts`. | **4.5 / 5** *(Architectural)* — 100% app-owned ProseMirror decoration/measurement plugins over canonical `StudioDocument`; zero schema friction. | **5.0 / 5** *(Verified Local)* — Already shipped and wired end-to-end with `tiptapCodec.ts`, `409` revision locking, and `data-authoring-clarity="true"`. |
| **Operational Simplicity & Maintainability (15%)** | **3.5 / 5** *(Provisional)* — Offloads pagination maintenance to Tiptap, but introduces private npm registry credentials in CI & vendor upgrade coupling (`R-03`). | **2.0 / 5** *(Provisional)* — High ongoing engineering maintenance for browser font metrics, zoom/resize reflow, and split-table caret bugs. | **5.0 / 5** *(Verified Local)* — Zero extra dependencies or pagination engine state to maintain. |
| **Resource Performance (15%)** | **`PENDING POC`** — 10-page & 50-page reflow typing latency and layout-thrash metrics unmeasured. | **`PENDING POC`** — DOM height measurement loops on large Khmer docs require bounded debouncing/virtualization. | **4.5 / 5** *(Verified Local)* — Single ProseMirror view; low overhead (`H24` dirty-transition serialization). |
| **EN/KM Typography & Accessibility (15%)** | **`PENDING POC`** — Must prove `0` clipped/split `U+17D2` coengs at auto page breaks under `1.8` / `1.65` line-height, `0` letter-spacing, `<=960px` mobile reflow. | **`PENDING POC`** — Inherits browser HarfBuzz/ICU + `Intl.Segmenter("km")` directly; must verify screen-reader page landmarks & mobile reflow. | **4.5 / 5** *(Verified Local)* — Verified `0` dangling coengs (`tests/d1-khmer-typography.test.ts`), `1.8`/`1.65` CSS rules (`styles.css` L832–855), `44px` mobile targets. |
| **Commercial Cost & TCO (10%)** | **`PENDING QUOTE`** — Recurring commercial pricing tier (flat vs. MAU/seat/workspace) & `WS-15` offline fees undisclosed (`TBD`). | **3.5 / 5** *(Provisional)* — `$0` third-party license fee, offset by internal `D3` engineering build & ongoing QA hours. | **5.0 / 5** *(Verified Local)* — `$0` license cost (`MIT` core + local Chromium/Edge). |
| **Preliminary Weighted Total** | **`PENDING POC/QUOTE` (Cannot rank yet)** | **`PENDING POC` (Cannot rank yet)** | **Baseline Reference (Fallback Only — does not fulfill interactive pagination UX alone)** |

### 7.2 Matrix B — Spreadsheet Studio Grid & Formula Engine (`TD-SHT-01` / Draft `ADR-SHT-01`)

| Criterion (V1.4 Weight) | Option B1: Univer (`@univerjs/*` Apache-2.0 Core + Commercial Pro) | Option B2: Handsontable + HyperFormula Commercial | Option B3 (Optional Backup): ONLYOFFICE Docs Developer Edition | Option B4 (Reference / Fallback): SS-00 Custom Spike (`exceljs` + 19-fn Evaluator) |
| :--- | :--- | :--- | :--- | :--- |
| **Hard Gates (`HG-01`..`HG-04`)** | **`PENDING POC/QUOTE`** *(needs written Core-vs-Pro boundary, OEM quote, and canvas Khmer/WCAG pass)* | **`PENDING POC/QUOTE`** *(OSS HyperFormula is `GPL-3.0-only` `R-02` — BLOCKED unless written commercial OEM bundle signed)* | **`PENDING POC/QUOTE`** *(CE permanently **REJECTED** `AGPL v3` `R-01`; Developer Edition backup only)* | **FAILS Full P0 Formula Scope** *(19 functions only; unvirtualized `40x20` HTML table; fallback/contract reference only)* |
| **Fidelity & Correctness (25%)** | **`PENDING POC/QUOTE`** — Built-in formula engine in core; server XLSX exchange, charts, pivots sit in Pro (`R-04`). `FIN-POL-V1` stays server-side (`engines/analytics`). | **3.5 / 5** *(Formula known)* / **`PENDING POC`** *(XLSX)* — ~350–400 functions, deterministic worker recalc, **lacks dynamic array spill (`FILTER`/`UNIQUE`/`SORT`) & structured tables**; no built-in XLSX I/O (retains `exceljs` w/ `R-11` moderate `uuid` advisory). | **`PENDING POC`** — Mature OOXML engine inside Document Server, but hard to isolate `FIN-POL-V1` governed metrics. | **1.5 / 5** *(Verified Local)* — Only 19 functions in `engines/calculation/src/formulaEngine.ts`; `#CYCLE!` prototype token; `exceljs` XLSX/CSV safety verified (`SHT-T01..T18`). |
| **Integration & Customization (20%)** | **4.0 / 5** *(Architectural)* — Structured command/mutation bus fits approval-gated AI (`SpreadsheetGridAdapter` seam in `SpreadsheetStudio.tsx`). | **4.0 / 5** *(Architectural)* — Clean React/DOM grid + decoupled HyperFormula engine; straightforward `SpreadsheetGridAdapter` + server worker wiring. | **2.5 / 5** *(Architectural)* — Constrained `DocsAPI` / connector sandbox complicates two-tier AI proposals & `LinkedMetricReference`. | **4.5 / 5** *(Verified Local)* — Full ownership, canonical `SpreadsheetWorkbook`, already wired to `SpreadsheetStudio.tsx`. |
| **Operational Simplicity & Maintainability (15%)** | **3.5 / 5** *(Provisional)* — Modular JS/TS packages, but Pro server XLSX/worker services add commercial deployment coupling. | **3.5 / 5** *(Provisional)* — Standard React + Node worker packaging, plus maintaining separate `exceljs`/XLSX interop layer. | **2.0 / 5** *(Provisional)* — Heavy multi-service Document Server containers, font-generation scripts, high RAM/ops overhead. | **2.0 / 5** *(Provisional)* — Prohibitive internal maintenance cost to build 300+ Excel functions & grid virtualization from scratch. |
| **Resource Performance (15%)** | **`PENDING POC`** — Canvas virtualization designed for large grids; browser `200k`-cell FPS/heap & headless Node worker RSS unmeasured. | **`PENDING POC`** — DOM table virtualization at `200k` cells & HyperFormula headless worker RSS unmeasured. | **`PENDING POC`** — High per-concurrent-connection server RAM footprint unmeasured. | **2.5 / 5** *(Verified Server Only)* — Server `200k` dense: `p50=2479.59 ms`, `p95=2609.55 ms`, `+68.98 MB` RSS; UI capped `40x20` unvirtualized. |
| **EN/KM Typography & Accessibility (15%)** | **`PENDING POC (HIGH RISK — `RISK-15`)`** — Canvas cell rendering risks Khmer `U+17D2` coeng clipping, IME cursor glitches, and poor WCAG 2.2 AA screen-reader support without explicit DOM accessibility overlay. | **`PENDING POC (STRONGER BASELINE)`** — HTML/DOM grid inherits browser HarfBuzz/ICU Khmer shaping & native ARIA table/grid semantics; needs column-width/wrap & IME verification. | **1.5 / 5** *(Documented Risk)* — Historical canvas complex-script shaping & cursor movement caveats in Khmer. | **3.5 / 5** *(Verified Local)* — Native HTML `<table>` + NFC Unicode, `"001245"` text IDs, `USD`/`KHR` tags verified. |
| **Commercial Cost & TCO (10%)** | **`PENDING QUOTE`** — Core `Apache-2.0` (`$0`), but Pro OEM/SaaS/`WS-15` pricing undisclosed (`TBD`). | **`PENDING QUOTE`** — Mandatory commercial dual-license bundle for BOTH Handsontable + HyperFormula undisclosed (`TBD`). | **`PENDING QUOTE`** — Developer Edition per-concurrent-connection pricing undisclosed (`TBD`). | **4.5 / 5** *(License only)* — `$0` license (`MIT`), very high engineering build TCO. |
| **Preliminary Weighted Total** | **`PENDING POC/QUOTE` (Cannot rank yet)** | **`PENDING POC/QUOTE` (Cannot rank yet)** | **Backup Only (`PENDING QUOTE`)** | **Fallback / Contract Reference Only** |

---

## 8. Measurable PoC Acceptance Criteria, Reference Fixtures & Baseline Benchmarks

All candidates MUST be evaluated on **identical synthetic bilingual fixtures** before `APPROVAL-04` sign-off (zero real customer data).

### 8.1 Document Pagination PoC Protocol (`TF-02` — `DOC-T02`, `DOC-T05`, `DOC-T06`, `NFR-T33`, `NFR-T36`)

- **Precondition Fix Required Before Parity Measurement (Verified Code Gap):** `engines/file-conversion/src/pdfExporter.ts` currently uses `body { line-height: 1.65 }` (`L372`) and `h1, h2, h3 { line-height: 1.4 }` (`L398`) plus static top/bottom `.doc-header`/`.doc-footer` flow divs (`--no-pdf-header-footer`, `L477`). Align `pdfExporter.ts` to the workspace Khmer invariant (`1.8` prose / `1.65` heading, `0` letter-spacing per `AGENTS.md` Rule 4 and `apps/web/src/styles.css` L832–855) and per-page running headers/footers before scoring editor-vs-PDF break parity.
- **Standard Fixture:** 10-page bilingual EN/KM corporate management report extending `tests/fixtures/bilingual-management-report.ts` with stacked Khmer coeng clusters (`ក្រុមហ៊ុន`, `ស្រ្តី`, `ព្រះរាជាណាចក្រកម្ពុជា`), continuous zero-space Khmer prose paragraphs, mixed Khmer (`២០២៦`) and Arabic (`2026`) numerals, multi-page 25-row bilingual table, `SafeImageNode` raster image, atomic `linkedMetricPlaceholder`, explicit `page_break`, and both `A4`/`Letter` (`portrait` & `landscape`).
- **Pass/Fail Acceptance Criteria:**
  1. **Khmer Integrity (`DOC-T02`, `NFR-T36`):** `0` dangling `U+17D2` coengs (`analyzeKhmerText().danglingCoengCount === 0`), `0` clipped subscripts/superscripts across automatic page breaks (visual PNG inspection at `100%` and `125%` zoom), intact `Intl.Segmenter("km")` find/replace & selection offsets.
  2. **Print Parity (`DOC-T06`, `NFR-T36`):** In-editor total page count equals hardened Chromium HarfBuzz PDF `pageCount` (`±0` pages on 10-page fixture) with no orphaned section headings or split atomic `linkedMetricPlaceholder` cards.
  3. **DOCX & Desktop Reference Round-Trip (`DOC-T05`, `NFR-T33`):** Exported `.docx` (`docx@9.16.0` with `w:cs="Noto Sans Khmer"`) opens cleanly in desktop Microsoft Word with readable Khmer glyphs, intact tables, headers/footers, and page numbers (`BLOCKED_EXTERNAL` until desktop QA host provisioned under `APPROVAL-03`).
  4. **AST & Security Invariants:** Lossless `toTiptapJson` / `fromTiptapJson` round-trip (`engines/document/src/tiptapCodec.ts`) preserving every `blockId`, `409` optimistic revision locking, zero `innerHTML`/`dangerouslySetInnerHTML`, `data-authoring-clarity="true"` compliance, and clean reflow at `<=1180px` / `<=960px` (`44px` coarse-pointer controls).
  5. **Typing & Reflow Responsiveness:** Keystroke-to-paint `p95 <= 50 ms` on the 10-page bilingual fixture with zero scroll-jump oscillation across page boundaries.

### 8.2 Spreadsheet Engine PoC Protocol (`TF-03` — `SHT-T01..T18`, `NFR-T34`, `FIN-POL-V1`)

- **Empirical SS-00 Local Baseline (Measured Reference — `tests/d1-spreadsheet-feasibility.test.ts`):**
  Measured on Windows 11 Pro `10.0.26300`, AMD Ryzen 7 5800H (8C/16T), `31.36 GB` RAM, Node `v24.22.3` x64 (1 warm-up + 5 measured runs):
  - **Workload A (`dense_1k_x_20` — `20,000` cells, 25% formulas):** `buildMs = 63.68 ms`, `p50 = 248.67 ms`, `p95 = 316.29 ms`, `rssDelta = +43.35 MB`
  - **Workload B (`sparse_10k_x_20` — `47,000` stored cells):** `buildMs = 163.14 ms`, `p50 = 671.71 ms`, `p95 = 724.25 ms`, `rssDelta = +91.32 MB`
  - **Workload C (`dense_10k_x_20` — `200,000` stored cells):** `buildMs = 604.76 ms`, `p50 = 2479.59 ms`, `p95 = 2609.55 ms`, `rssDelta = +68.98 MB`
  - **Server Governed Analytics Baseline (`TF-04`, `tests/tf04-duckdb-1m-and-stats.test.ts`):** DuckDB `@duckdb/node-api@1.4.5-r.1` + `FIN-POL-V1` BigInt processed `1,000,000` bilingual USD/KHR rows in `580.8 ms` (`+125 MB` RSS, `memory_limit='256MB'`).
- **Standard Fixtures:** (a) Bilingual multi-sheet USD/KHR financial workbook (`Finance` + `Executive` sheets, Khmer labels `Sales / ផ្នែកលក់`, leading-zero text ID `"001245"`, stored `0.15` vs. `0.00%`, cross-sheet `=Finance!E5`, absolute `$G$1`, `1900`/`1904` dates, circular ref, unsupported function `XLOOKUP` check, protected formula cell, prompt-injection text, OWASP CSV formula trigger `=CMD("calc")`); (b) `200,000`-cell dense benchmark workbook (`SHT-01.02`).
- **Pass/Fail Acceptance Criteria:**
  1. **Formula & Error Semantics (`SHT-T01..T04`, `SHT-T08`):** Accurate MVP Excel formula execution (`SUM`, `SUMIFS`, `AVERAGE`, `IF`, `IFERROR`, `VLOOKUP`/`XLOOKUP`, `ROUND`, `1900`/`1904` dates, cross-sheet & `$A$1` copy semantics), explicit circular-reference detection, explicit `#NAME?` / warning on unsupported functions (never silently `0`).
  2. **`FIN-POL-V1` Boundary & Locale Integrity (`SHT-T05`, `SHT-T14`, `SHT-T15`):** Raw stored values strictly separated from display format; `"001245"` preserved as string (`numFmt: "@"`); explicit `USD` vs. `KHR` separation (`EXCHANGE_RATE_REQUIRED` on ambiguous conversion); certified financial reporting figures delegated strictly to `engines/analytics/src/precision.ts` (`BigInt` minor units) and reconciled `100%` (`ANA-T01..T18`).
  3. **Browser & Headless Worker Scale (`SHT-01.02`):** Browser `200,000`-cell grid achieves smooth virtualized scrolling (`>= 30 FPS` minimum, target `60 FPS`, bounded JS heap) AND headless Node worker (`apps/workers`, `shell: false`, `windowsHide: true`) recalculates `200k` dense cells at or below the SS-00 baseline (`p95 <= 2,600 ms`, bounded RSS).
  4. **Khmer Cell Rendering, IME & WCAG 2.2 AA (`RISK-15`):** Khmer coeng clusters (`ព្រះរាជាណាចក្រកម្ពុជា`, `ផ្នែកលក់`) render and edit via Khmer IME with `0` vertical clipping (`1.8` line-height / `0` letter-spacing where applicable), full keyboard-only cell navigation/formula editing, and verifiable screen-reader cell coordinates/values/errors announcement.
  5. **Interop & Security (`SHT-T09`, `SHT-T10`, `SHT-T13`, `SHT-T17`, `NFR-T34`):** Real `.xlsx` export opens cleanly in desktop Microsoft Excel (`BLOCKED_EXTERNAL` until `APPROVAL-03` desktop QA); `.xlsm`/`vbaProject.bin` rejected (`MACRO_WORKBOOK_BLOCKED`); external workbook links blocked; OWASP CSV export neutralizes `=`, `+`, `-`, `@` payloads; protected formula cells reject overwrite (`403 PROTECTED_CELL`).

---

## 9. TCO & Unit-Economics Intake Template (All Pricing `TBD — Vendor Quote Required`)

*Governance Rule: Zero prices below are estimated or assumed. Populate ONLY from signed written vendor quotes before `APPROVAL-04` decision review.*

| Pricing / Commercial Parameter | Tiptap Pages (`@tiptap-pro/extension-pages`) | Univer Pro (`@univerjs/*`) | Handsontable + HyperFormula Commercial | ONLYOFFICE Docs Developer Edition (Backup) |
| :--- | :--- | :--- | :--- | :--- |
| **Metering Unit** *(flat / dev seat / MAU / org / concurrent conn)* | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` |
| **Tier 1 — Early Pilot (`5` SME orgs, ~`125` total seats)** | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` |
| **Tier 2 — Growth SaaS (`25` SME orgs, ~`1,250` total seats)** | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` |
| **Tier 3 — Scale SaaS (`100` SME orgs, ~`10,000` total seats)** | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` |
| **Developer / CI / Staging Environment Fee** | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` |
| **Headless Backend Worker (`apps/workers`) Redistribution Fee** | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` |
| **Self-Hosted / Air-Gapped VPC (`WS-15`) Add-On / Key Model** | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` |
| **Annual Renewal Escalation Cap (%)** | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` |
| **Support SLA / Critical Security Patch Turnaround** | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` |
| **3-Year Cumulative License + Engineering TCO** | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` | `TBD — Vendor Quote Required` |

---

## 10. Legal & Commercial Red-Flag Checklist

Reject or renegotiate any vendor contract containing ANY of the following red flags prior to `APPROVAL-04`:

- [ ] **Copyleft Residual Exposure:** Agreement fails to explicitly supersede `GPL-3.0-only` (HyperFormula) or `AGPL v3` (ONLYOFFICE) across both browser bundles and backend `apps/workers` containers.
- [ ] **Unbounded Per-End-User / Per-Tenant Sublicense Fees:** Metering breaks SME SaaS margin (`10–250` seats/org) or requires disclosing customer PII/org identities to the vendor.
- [ ] **Mandatory Phone-Home / Online Activation:** License validation fails in air-gapped private VPC deployments (`WS-15`), CI test runners, or transient internet outages.
- [ ] **Forced Cloud Processing / Non-ZDR Telemetry:** Package transmits document/workbook content or metadata to vendor servers (violating `NFR-03` privacy & ZDR guarantees).
- [ ] **Per-Developer-Seat Audit Traps:** Ambiguous definitions counting non-frontend/DevOps engineers, CI bots, or contractors as billable developer seats.
- [ ] **No Perpetual Fallback / Sunset Protection:** License revocation or non-renewal immediately bricks existing SME customers' ability to read/export their own documents/workbooks (violating `R-27` / `PLT-T31` read-existing-work invariant).
- [ ] **Uncapped Renewal Increases or Unilateral Feature Re-Tiering:** Vendor can move `Apache-2.0` / base tier features into higher paid tiers mid-term without notice or price cap.

---

## 11. Vendor Lock-In Mitigation & Rollback Architecture

AI Office Suite prevents irreversible vendor lock-in by keeping **canonical persistence schemas, security invariants, and governed financial precision 100% application-owned**, isolating every commercial UI/calculation engine behind thin replaceable adapters:

```mermaid
flowchart LR
    subgraph DocBoundary["Document Studio Adapter Boundary (TD-DOC-01)"]
        DStore["Canonical StudioDocument JSON + PageLayoutConfig"] --> Codec["engines/document/src/tiptapCodec.ts"]
        Codec --> PagExt["Swappable Pagination Layer (Tiptap Pages OR Custom ProseMirror OR Scroll View)"]
        DStore --> PdfOut["engines/file-conversion/src/pdfExporter.ts (Chromium HarfBuzz PDF)"]
        DStore --> DocxOut["engines/file-conversion/src/docxExporter.ts (docx MIT)"]
    end
    subgraph SheetBoundary["Spreadsheet Studio Adapter Boundary (TD-SHT-01)"]
        WStore["Canonical SpreadsheetWorkbook JSON (shared-contracts)"] --> GridAdp["SpreadsheetGridAdapter (SpreadsheetStudio.tsx)"]
        GridAdp --> GridImpl["Swappable UI Grid (Univer OR Handsontable OR DefaultLedgerGrid)"]
        WStore --> CalcAdp["SpreadsheetCalculationAdapter (engines/calculation)"]
        CalcAdp --> CalcImpl["Swappable Formula/XLSX Engine (Univer Worker OR HyperFormula + exceljs OR SS-00 Spike)"]
        GovFin["Certified Metrics (engines/analytics FIN-POL-V1 BigInt + DuckDB)"] -.->|"Authoritative Read-Only Link"| WStore
    end
```

- **Document Studio Rollback (`TD-DOC-01`):** `StudioDocument`, `PageLayoutConfig`, `page_break` blocks, and `DocumentVersion` snapshots (`packages/shared-contracts/src/documents.ts`) store zero proprietary Tiptap Pages layout markup. Reverting from `@tiptap-pro/extension-pages` to Bounded Custom ProseMirror Pagination or `Scroll View + Chromium HarfBuzz Print Preview` is a frontend extension feature-flag swap with **zero database migration and zero document loss**.
- **Spreadsheet Studio Rollback (`TD-SHT-01`):** `apps/web/src/components/SpreadsheetStudio.tsx` (`L18–L30`, `L280–L293`) ALREADY exposes `SpreadsheetGridAdapter` (defaulting to `DEFAULT_GRID_ADAPTER`). Wrapping backend recalculation and XLSX I/O behind a parallel `SpreadsheetCalculationAdapter` over canonical `SpreadsheetWorkbook` JSON (`packages/shared-contracts/src/spreadsheetsAndData.ts`) ensures switching between Univer and Handsontable + HyperFormula — or degrading safely to `DefaultLedgerGrid` + server spike — requires **zero database schema migration** and **never affects `FIN-POL-V1` certified analytics (`engines/analytics/src/precision.ts`)**.

---

## 12. Disclosed Unknowns & Pre-Purchase Governance Gate (`APPROVAL-04`)

1. **Vendor Commercial Pricing & Legal Terms (`TBD`):** Zero written quotes, metering tables, renewal caps, SLA/DPA texts, or offline `WS-15` license verification specs have been received for Tiptap Pages, Univer Pro, Handsontable + HyperFormula Commercial, or ONLYOFFICE Developer Edition.
2. **Univer Core vs. Pro Boundary (`R-04`):** Exact API and packaging split between `Apache-2.0` Univer core and commercial Univer Pro (server XLSX exchange, charts, pivots, conditional formatting, data validation, headless Node recalculation) requires written confirmation.
3. **Empirical Browser & Desktop QA Gaps (`BLOCKED_EXTERNAL`):** Live browser PoCs (`200k`-cell FPS/RSS, Univer canvas Khmer IME/coeng/WCAG ARIA, Handsontable DOM `200k`-cell virtualization, Tiptap Pages Khmer auto-break coeng fidelity) and desktop Office reference opens (`NFR-T33` Word, `NFR-T34` Excel, `NFR-T35` PowerPoint) have not yet executed.
4. **Local Code Preconditions Independent of Vendor Choice:**
   - Align `engines/file-conversion/src/pdfExporter.ts` line-height (`1.65`/`1.4` -> `1.8`/`1.65`) and running per-page headers/footers before `TF-02` parity measurement.
   - Track `exceljs@4.4.0` transitive moderate `uuid <11.1.1` advisory (`GHSA-w5hq-g745-h8pq`, `R-11`) if `exceljs` is retained alongside Handsontable + HyperFormula or Univer Core.
   - Note `engines/analytics/src/precision.ts` (`L197`) enforces `rateScale = 10` for exact BigInt FX conversion (higher precision than `documentation/FINANCIAL_PRECISION_POLICY.md` `L30` citing 6 decimals).
