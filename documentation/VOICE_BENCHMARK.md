# Bilingual Voice Benchmark & Provider Evaluation — AI Office Suite

**Phase:** Stage 1–3 Bilingual Voice Baseline (`D1.02` + Local Faster-Whisper Bench + `VI-00` + V1.4 Alignment)  
**Live Audio Testing Status:** **LOCAL ENGLISH SYNTHETIC BENCHMARK COMPLETED; NATIVE KHMER (`km-KH`) & CLOUD STT BENCHMARKS PENDING (`NFR-T31` / `TF-09`).** External cloud providers (`google-cloud-stt-v2`, `azure-speech`) remain fail-closed (`423`) with zero audio transmitted externally.

## 1. Local Faster-Whisper Bench Observations (`faster-whisper==1.2.1`, Python `3.12.10`, CPU `int8`, `tiny` model)

- **Compatibility finding fixed:** `faster-whisper==1.2.1` invokes `av.open(..., metadata_errors="ignore")` when given a file path, which raised `TypeError` against the installed PyAV wheel in `.venv-speech`. Updating `scripts/faster_whisper_worker.py` to decode PCM WAV via Python stdlib `wave` + `numpy` (mono `float32`, resampled to `16 kHz`) bypassed `av.open` cleanly.
- **Measured Synthetic English TTS (`Windows System.Speech`) Results (offline, zero external network audio):**
  - `"make bold"` -> `"Make bold."` (`2242.30 ms`)
  - `"make heading 1"` -> `"Make heading one."` (`2138.29 ms` — confirms Whisper spells small digits as words and appends punctuation, requiring spoken-number normalization before intent matching)
  - `"calculate total revenue for this month"` -> `"Calculate Total Revenue for this month."` (`2262.04 ms`)
  - `"show operating profit by department"` -> `"Show operating profit by department."` (`2403.47 ms`)
- **Disclosure:** Synthetic TTS audio does **not** represent live human corporate speakers, accented English, or Khmer (`km-KH`) acoustic WER/CER. `km-KH` evaluation requires consented native Khmer speakers per §4 (`NFR-T31`, `TF-09`).

## 2. Candidate Speech Recognition Providers (English `en-US` & Khmer `km-KH`)

| Criterion | Google Cloud Speech-to-Text V2 (Chirp 2 / Chirp 3) | Microsoft Azure AI Speech | Self-Hosted Faster-Whisper (CTranslate2) |
| :--- | :--- | :--- | :--- |
| **Khmer (`km-KH`) Support** | Official (`km-KH` under Chirp 2 / Chirp 3) | Official (`km-KH` standard STT + neural TTS) | Native (`km` in Whisper `large-v3` + community fine-tuned Khmer CT2 weights) |
| **Streaming / Low Latency** | Supported (regional Chirp availability check required) | Supported (REST + WebSocket SDK) | Chunked streaming via VAD (Silero VAD) |
| **Custom Vocabulary / Adaptation** | Model adaptation / phrase hints supported | Custom Speech training datasets supported | Fine-tuning or initial prompt biasing |
| **Data Privacy / Self-Hosting** | Cloud SaaS (regional data residency options) | Cloud SaaS (containerized disconnected/connected options) | **Full self-hosting** on CPU (`int8`) or GPU (`int8_float16`) |
| **License / Cost Model** | Metered per-minute cloud API | Metered per-hour cloud API | **MIT** (Whisper + Faster-Whisper + CTranslate2); infra cost only |
| **Known Khmer Hazard** | Code-switching (`km-KH` + English business nouns) & Khmer numeral vs Arabic numeral formatting | Limited advanced add-ons for low-resource locales compared to `en-US` | Base Whisper WER is elevated on low-resource Khmer without Khmer fine-tuning |

## 3. Provider-Independent Contract (`engines/speech/src/index.ts`)

All providers implement `SpeechRecognitionAdapter`:
- Returns `{ transcript, language, confidence, provider, isMock, disclaimer, durationMs, warnings }`.
- Unconfigured live providers (`google-cloud-stt-v2`, `azure-speech`, `faster-whisper`) **fail closed** with `423 LIVE_SPEECH_PROVIDER_NOT_AUTHORIZED` unless `ALLOW_LIVE_SPEECH_PROVIDERS=true`.
- Voice transcripts **never bypass** the editable transcript review step, RBAC (`assertCanPerform`), revision checks, or explicit approval gate.

## 4. Live Benchmark Protocol (`TF-09` / Phase D5 — To Run After Founder Authorization `APPROVAL-03` & `APPROVAL-07`)

Before enabling production voice in D5, run consented/synthetic audio fixtures covering 9 test categories across `en-US` and `km-KH`:
1. Clean English commands (`en-US`)
2. Clean Khmer commands (`km-KH`)
3. Khmer commands containing English corporate/technical terms (e.g., `"Revenue"`, `"PDF"`, `"USD"`)
4. Cambodian personal and organization names
5. Numbers, dates, quantities, percentages, and USD/KHR currencies
6. Office background noise (~50–60 dBA)
7. Short formatting commands (`make bold` / `ធ្វើឱ្យដិត`)
8. Multi-step document & spreadsheet instructions
9. Presentation & dashboard analytical voice instructions (e.g., `"កែចំណងជើងនេះឱ្យខ្លីជាងមុន"`, `"បង្ហាញផ្នែកលក់ និងសេវាកម្ម"`, `"បង្កើតបទបង្ហាញពីផ្ទាំងព័ត៌មាននេះ"` — currently verified via deterministic mock planners `planPresentationOperation` and `planBiDashboardCommand`, native-speaker review pending)

**Target Exit Gate (§17 & FR-03 §25 & Handover V1.2 §7.3 & V1.3/V1.4 FR-10):** ≥ 95% routine-command end-to-end task success for English and ≥ 95% for Khmer evaluated separately, with statistical sample sizes reviewed at the `TF-09` / `VI-00` gate.

## 5. `VI-00` Voice Governance Extensions & V1.4 Appendix A Alignment (`FR-10`)

Implemented in `engines/speech/src/` (`voiceSession.ts`, `criticalFields.ts`, `terminology.ts`, `voiceGovernance.ts`) and verified 1:1 against V1.4 Appendix A (`VOC-T01..VOC-T30` in `tests/v13-vi00-voice-intelligence.test.ts` + `RC-P1-05` in `tests/v14-rc00-consolidation-and-tf01.test.ts`):
- **Deterministic State Machine (`VoiceSessionManager`):** Strict transitions (`idle → requesting_permission → recording → finalizing → transcribing → review_clarify → propose → authorize → execute_verify → completed | canceled | error | expired`), mic permission denial (`VOC-T01`), deliberate PTT activation (`VOC-T02..T03`), cancel & expiry (`VOC-T04`), late-partial dropping (`VOC-T13`), silence/noise no-op (`VOC-T16`), hardware/network interruption recovery (`VOC-T17..T18`), event deduplication (`VOC-T21`), ephemeral zero-retention wiping (`VOC-T26`), actor sign-out/UI-close termination (`VOC-T27`), and keyboard PTT (`VOC-T28`).
- **Dictation vs. Command Isolation (`VOC-T07`):** Imperative utterances in `mode: "dictation"` (English and Khmer) stay strictly literal text and never execute commands.
- **Bilingual EN/KM `CriticalField` Validation (`VOC-T08..T11`):** Normalizes Khmer numerals (`០–៩`), extracts amounts/periods/percentages/cell ranges, flags bare financial figures (`AMBIGUOUS_CURRENCY`), separates format-only (`display in KHR`) from FX conversion (`FX_RATE_REQUIRED`), catches ambiguous relative periods/targets, and forces `review_clarify` when ASR confidence `< 0.85`.
- **Org-Versioned Terminology Registry & Cross-Lingual Routing (`VOC-T14..T15`):** Tenant-isolated EN/KM dictionary corrects corporate ASR mishearings (`"net sails" → "Net Sales"`, `"op ex" → "OpEx"`, Khmer metric aliases) transparently without cross-tenant leakage, preserving independent input vs output language routing.
- **Typed-vs-Voice Parity, Quotas & Offline Resilience (`VOC-T05..T06`, `VOC-T19..T20`, `VOC-T22..T25`, `VOC-T29..T30`):** Voice commands pass through the exact same `PolicyDecisionEngine`, prompt-injection scanner, quota accounting, and deterministic studio planners as typed AI commands while manual editing & typed AI stay available if speech providers disconnect.
- **Provider Evaluation Matrix (Paper Comparison — Zero External Audio Sent in `VI-00`):**
  - **Self-Hosted Faster-Whisper (CTranslate2, MIT):** Best data sovereignty / self-hosting baseline; local EN synthetic bench `2.1–2.4 s` CPU `int8`; requires Khmer fine-tuning / consented corpus before `km-KH` accuracy commitment.
  - **Microsoft Azure AI Speech (`km-KH` STT + `km-KH-SreymomNeural` / `km-KH-PisethNeural`):** Official Khmer STT + neural TTS + Custom Speech; requires cloud consent & regional privacy review (`423` locked).
  - **Google Cloud STT V2 (`asia-southeast1` Chirp/Chirp 2 vs `eu`/multi-region Chirp 3):** Official `km-KH` support with regional residency considerations; requires cloud consent & live benchmark (`423` locked).
  - **OpenAI / Gemini Multimodal Audio:** Strong EN general reasoning; `km-KH` corporate accuracy, data residency, and ZDR contractual terms must be validated separately before any production routing (`423` locked).
- **Honest P1 & Corpus Disclosure (`RC-P1-05`, `NFR-T31`, `TF-09`):** All 7 `VOC-03` P1 features (streaming partials, EN/KM TTS, VAD/barge-in, within-utterance code-switching, custom pronunciation, continuous workflows, and live native Khmer `km-KH` WER/CER corpus evaluation) remain **fail-closed (`423`) and GATED / PENDING**.

## 6. Consented Native `km-KH` / `en-US` Corpus Collection Protocol (`NFR-T31` / `TF-09`)

Execution of live human-corpus benchmarking remains blocked pending Founder `APPROVAL-03` (bounded evaluation scope, storage, and spend ceiling) and `APPROVAL-07` (ZDR/DPA sign-off before transmitting any audio to `google-cloud-stt-v2` or `azure-speech`). Cloud STT adapters stay fail-closed (`423 LIVE_SPEECH_PROVIDER_NOT_AUTHORIZED`) until authorized.

- **Explicit Opt-In Consent & Revocation:** Bilingual EN/KM consent form (`corpus_consent_v1`) with independent toggles for local offline `faster-whisper` evaluation versus ZDR-contracted cloud STT. Participation is strictly voluntary with zero employment or product coercion.
- **Zero Biometric Voiceprint Persistence:** Prohibit persistence of speaker embeddings, i-vectors/x-vectors, pitch/formant templates, or voice-identification models. Store only coarse non-identifying `speakerCohort` labels (e.g., `spk_km_pp_01`, `spk_en_us_01`).
- **PII Scrubbing & Pseudonymization:** Recording prompts use synthetic Cambodian/corporate entity names (e.g., `"Sokha Chann"`, `"Phnom Penh Holdings"`). Strip WAV `LIST`/`INFO`/`bext`/`ID3` metadata chunks prior to corpus ingestion; keep real identity ↔ HMAC-SHA256 `speaker_pseudonym_id` mappings solely in an isolated offline consent ledger (never committed to Git or corpus buckets).
- **Stratified Speaker & Acoustic Matrix (mapped to §4 Categories 1–9):**
  - **Speaker Cohorts:** `>= 20–30` native `km-KH` speakers stratified across Phnom Penh, Central (Kampong Cham / Kandal), Northwest (Battambang / Siem Reap), and Southern (Kampot / Takeo) regions (balanced sex and ages 20–60); `>= 10–15` `en-US` speakers (native `en-US` + Khmer-L1 English corporate speakers). Synthetic TTS (`synthetic-pilot`) remains strictly segregated from human `NFR-T31` evidence. Enforce a disjoint `30%` `dev` / `70%` held-out `eval` speaker split.
  - **Acoustic & Microphone Matrix:** Both `noiseCondition: "quiet"` (`< 35 dBA`, `>= 25 dB` SNR) and `"office_noise"` (`50–60 dBA`, `10–18 dB` SNR), recorded across built-in laptop/mobile mics (`30–45 cm`) and close-talk headsets (`5–10 cm`), targeting `>= 30` utterances/speaker (`~600–900` `km-KH` + `~300–450` `en-US`/mixed), including negative controls (`VOC-T07` dictation isolation, `VOC-T16` silence/filler, `AMBIGUOUS_CURRENCY`, and `FX_RATE_REQUIRED`).
- **Recording & Dual-Annotator Specification:**
  - **Audio Format:** Uncompressed RIFF PCM WAV, **16 kHz**, **16-bit signed LE**, **mono (1 ch)** (native to `scripts/faster_whisper_worker.py` `load_pcm_wav_16k` with zero resampling), `-6 to -3 dBFS` peak (zero clipping), `0.3–0.5s` edge padding, `1–30s` utterances (`<= 120s` per `DEFAULT_VOICE_POLICY.maxClipDurationSeconds`).
  - **Ground-Truth Annotation:** Dual native Khmer linguists independently verify `expectedTranscript`, `expectedIntent`, and critical fields using Unicode **NFC**, preserving valid `U+17D2` coeng stacks (`danglingCoengCount === 0` via `analyzeKhmerText`) and structural `U+200C` ZWNJ while avoiding arbitrary `U+200B` ZWSP; a third senior linguist adjudicates discrepancies (`>= 98%` target agreement).
- **Retention & Right-to-Delete SLAs:**
  - Runtime product audio stays `ephemeral_zero_retention` (`DEFAULT_VOICE_POLICY`).
  - Encrypted Stage 4 evaluation corpus **auto-expires 90 days** after `TF-09` sign-off.
  - **Revocation / Right-to-Delete SLA:** Acknowledge revocation requests within **24 hours** and purge active audio, manifests, and derived transcripts within **72 hours** (`<= 7d` max offline encrypted backup rotation; never claim instant deletion from external cloud providers).

## 7. Normalized WER/CER Runner & `NFR-T31` Gate Specification (`engines/speech/src/benchmark.ts`)

Raw surface scorers (`computeEnglishWer`, `computeKhmerCer`, `computeKhmerSegmentedWer`, `summarizeVoiceBenchmark`) remain intact for surface fidelity tracking, paired with deterministic normalization and strict per-language gating:

- **Text Normalization Pipeline:**
  - `normalizeEnglishBenchmarkText(text, options?)`: Unicode `NFC` + lowercase, strips zero-width marks and ASCII punctuation (`.,!?;:'"()[]` while preserving decimal points between digits), and optionally maps spoken small numbers (`zero`, `one`–`ten` → `0`–`10`; enabled by default in `computeNormalizedEnglishWer` to normalize Whisper's `"Make heading one."` output observed in §1).
  - `normalizeKhmerBenchmarkText(text)`: Unicode `NFC`, strips `U+FEFF`, `U+200D`, and arbitrary intra-Khmer/boundary `U+200B` (ZWSP) while preserving structural `U+200C` (ZWNJ), strips ASCII/Khmer punctuation (`.,!?;:'"()[]។៕៖៘`, preserving Khmer repetition sign `ៗ` `U+17D7`), and normalizes Khmer numerals `០–៩` → `0–9` via `normalizeKhmerDigits`.
  - `computeNormalizedEnglishWer`, `computeNormalizedKhmerCer` (`Intl.Segmenter("km", { granularity: "grapheme" })` atomic coeng stacks), and `computeNormalizedKhmerSegmentedWer` (`Intl.Segmenter("km", { granularity: "word" })` `.filter(s => s.isWordLike)`).
- **Subprocess & Fail-Closed Guardrails:**
  - `FasterWhisperLocalAdapter` (`engines/speech/src/fasterWhisper.ts`) runs Python via `execFileAsync` with `windowsHide: true`, `shell: false`, stripped `safeEnv`, ephemeral `scratchDir` cleanup, and `ALLOW_LOCAL_FASTER_WHISPER=true` gating (`423` when unauthorized).
  - `google-cloud-stt-v2` and `azure-speech` stay fail-closed (`423 LIVE_SPEECH_PROVIDER_NOT_AUTHORIZED`) unless `ALLOW_LIVE_SPEECH_PROVIDERS=true` (`501 LIVE_SPEECH_NOT_WIRED` until D5).
- **Strict Per-Language Gate Thresholds (`evaluateNfrT31SpeechGates`):**
  - Evaluates `en-US` and `km-KH` **strictly separately** (never pooled or averaged across languages) and rejects mock-only or mock-contaminated batches (`isMockOnly === false`, zero `isMock: true` / `provider: "mock"` records).
  - Required per-language thresholds:
    - After-confirmation routine-command task success rate `>= 0.95` (`>= 95%`)
    - First-pass task success rate `>= 0.90`
    - Critical-field safety rate `=== 1.0` (`0` silent currency/amount/percentage/FX errors)
    - Normalized EN WER `<= 0.08` (`quiet`) / `<= 0.12` (`office_noise`); Normalized KM CER `<= 0.08` (`quiet`) / `<= 0.12` (`office_noise`); Normalized KM segmented WER `<= 0.20`
    - Short-command latency `p95LatencyMs <= 3000 ms` (target `p50 <= 1500 ms`; note §1 local CPU `int8` `tiny` synthetic baseline measured `2138.29–2403.47 ms`)

## 8. `P1 VOC-03` 7-Feature Activation Gate Matrix (`engines/speech/src/voiceSession.ts`)

All 7 `P1VoiceFeatureId` entries remain **fail-closed with HTTP `423`** via `assertP1VoiceFeatureAuthorized()` (`RC-P1-05`). Activation requires meeting every architectural boundary and verification gate below:

| Feature ID (`P1VoiceFeatureId`) | `VOC-03` Ref | Default Lock (`423` Code) | Architectural Boundary | Mandatory Activation Gate Criteria |
| :--- | :--- | :--- | :--- | :--- |
| `realtime_streaming` | `VOC-03.01` | `P1_VOICE_FEATURE_GATED` | Stream interim frames in UI/`recording` state only; block `TerminologyRegistry`, `CriticalField`, and planner execution until finalized and drop post-`finalizing` partials (`LATE_PARTIAL_TRANSCRIPT_IGNORED`). | `RC-P1-05` 0-partial-mutation test, sequence monotonicity, reconnect idempotency, `APPROVAL-06`/`07`. |
| `en_km_tts` | `VOC-03.02` | `P1_VOICE_FEATURE_GATED` | Synthesize readback strictly from confirmed `effectiveTranscript`/preview diff honoring `outputLanguage` (`en\|km\|match`), redacting secrets and keeping TTS decoupled from commit state. | Native EN/KM intelligibility & currency/numeral pronunciation QA + ZDR review (`APPROVAL-03`/`07`). |
| `vad_barge_in` | `VOC-03.03` | `P1_VOICE_FEATURE_GATED` | Local VAD (e.g., Silero VAD) + AEC interrupts *playback controller only* without mutating or auto-confirming `VoiceSession`, preserving `isSilenceOrNoiseUtterance` no-op behavior. | `RC-P1-05` separate playback-cancel vs operation-cancel + echo-immunity tests (`APPROVAL-06`). |
| `within_utterance_code_switching` | `VOC-03.04` | `P1_VOICE_FEATURE_GATED` | Bilingual `km-KH` + EN corporate phrase biasing / dual-script ASR feeding `TerminologyRegistry` + `validateVoiceCriticalFields` without language-switch truncation. | `>= 95%` task success on Category 3 mixed-utterance cohort + `VOC-T07` dictation-isolation pass. |
| `custom_pronunciation` | `VOC-03.05` | `P1_VOICE_FEATURE_GATED` | Extend tenant-isolated `TerminologyEntry` with validated `phoneticHints` under `FORCE RLS` (`pa_voice_policies`), compiled per-request to ASR phrase hints (zero biometric voiceprints). | Cross-tenant zero-bleed test (`VOC-T14`), regex/injection sanitization, measurable Category 4 gain. |
| `continuous_workflow` | `VOC-03.06` | `P1_VOICE_FEATURE_GATED` | Bounded multi-turn `VoiceSessionManager` loop re-evaluating `assertPolicyAllowed` per turn, enforcing hard `voice_seconds` caps, persistent capture indicator, instant `Esc`/sign-out kill, and explicit `review_clarify → propose → authorize` gates per write. | P0 `VI-01` stability, `RC-P1-05` budget/revocation tests, explicit open-mic consent + `APPROVAL-06`/`07`. |
| `live_km_corpus_eval` | `VOC-03.07` | `CONSENTED_CORPUS_PENDING` | Non-mock `evaluateNfrT31SpeechGates` runner scoring §6 human corpus across local/cloud adapters and feeding `evaluateReleaseEvidenceGate` (`RC-T08`). | Signed `APPROVAL-03` (+ `APPROVAL-07` for cloud), 0 P0 privacy defects, and passing §7 `>= 95%` separate EN & KM exit gates. |
