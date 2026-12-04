import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeEnglishWer,
  computeKhmerCer,
  computeKhmerSegmentedWer,
  computeNormalizedEnglishWer,
  computeNormalizedKhmerCer,
  computeNormalizedKhmerSegmentedWer,
  evaluateNfrT31SpeechGates,
  getSpeechAdapter,
  normalizeEnglishBenchmarkText,
  normalizeKhmerBenchmarkText,
  SpeechProviderError,
  summarizeVoiceBenchmark,
  type BenchmarkUtteranceRecord,
} from "@ai-office-suite/speech-engine";

describe("D1.02 & TD-VOICE-01 — Bilingual Speech Adapter & WER/CER Benchmark Harness", () => {
  it("returns transparent mock flags and disclaimers for English and Khmer fixtures", async () => {
    const adapter = getSpeechAdapter("mock");
    expect(adapter.isMock).toBe(true);

    const enRes = await adapter.transcribe({
      language: "en-US",
      mode: "contextual",
      fixtureId: "en-translate-khmer",
    });
    expect(enRes.isMock).toBe(true);
    expect(enRes.provider).toBe("mock");
    expect(enRes.transcript).toBe("translate selection to khmer");
    expect(enRes.disclaimer).toMatch(/not evidence of live acoustic WER/i);

    const kmRes = await adapter.transcribe({
      language: "km-KH",
      mode: "command",
      fixtureId: "km-insert-table",
    });
    expect(kmRes.isMock).toBe(true);
    expect(kmRes.language).toBe("km-KH");
    expect(kmRes.transcript).toBe("បញ្ចូលតារាង ៣x៣");
  });

  it("fails closed for unauthorized live speech providers in Phase D1/G1", async () => {
    for (const provider of ["google-cloud-stt-v2", "azure-speech", "faster-whisper"] as const) {
      const adapter = getSpeechAdapter(provider);
      expect(adapter.isMock).toBe(false);
      await expect(
        adapter.transcribe({ language: "km-KH", mode: "command" }),
      ).rejects.toMatchObject({
        code: "LIVE_SPEECH_PROVIDER_NOT_AUTHORIZED",
      } satisfies Partial<SpeechProviderError>);
    }

    // With local Faster-Whisper enabled, missing audio payload still fails cleanly before spawning Python
    process.env.ALLOW_LOCAL_FASTER_WHISPER = "true";
    try {
      await expect(
        getSpeechAdapter("faster-whisper").transcribe({ language: "en-US", mode: "command" }),
      ).rejects.toMatchObject({
        code: "MISSING_AUDIO_PAYLOAD",
      } satisfies Partial<SpeechProviderError>);
    } finally {
      delete process.env.ALLOW_LOCAL_FASTER_WHISPER;
    }
  });

  it("computes English WER, Khmer grapheme CER, Khmer segmented WER, and mock-flagged benchmark summaries", () => {
    expect(computeEnglishWer("insert 3x3 table", "insert 3x3 table")).toBe(0);
    expect(computeEnglishWer("make heading 1", "make heading 2")).toBeCloseTo(1 / 3, 5);

    expect(computeKhmerCer("ធ្វើឱ្យដិត", "ធ្វើឱ្យដិត")).toBe(0);
    expect(computeKhmerCer("ក្រុមហ៊ុន", "ក្រុមហ៊ុ")).toBeGreaterThan(0);
    expect(computeKhmerSegmentedWer("បញ្ចូលតារាង ៣x៣", "បញ្ចូលតារាង ៣x៣")).toBe(0);

    const mockRecords: BenchmarkUtteranceRecord[] = [
      {
        utteranceId: "utt_en_01",
        language: "en-US",
        speakerCohort: "synthetic-pilot",
        fixtureVersion: "v1.0",
        expectedTranscript: "make bold",
        expectedIntent: "toggle_bold",
        provider: "mock",
        modelVersion: "mock-v1",
        region: "local",
        isMock: true,
        actualTranscript: "make bold",
        latencyMs: 4,
        actualOperation: "toggle_bold",
        verifiedOutput: true,
        corrected: false,
        abstained: false,
        costUsd: 0,
        noiseCondition: "quiet",
      },
      {
        utteranceId: "utt_km_01",
        language: "km-KH",
        speakerCohort: "synthetic-pilot",
        fixtureVersion: "v1.0",
        expectedTranscript: "តម្រឹមកណ្តាល",
        expectedIntent: "set_alignment",
        provider: "mock",
        modelVersion: "mock-v1",
        region: "local",
        isMock: true,
        actualTranscript: "តម្រឹមកណ្តាល",
        latencyMs: 6,
        actualOperation: "set_alignment",
        verifiedOutput: true,
        corrected: false,
        abstained: false,
        costUsd: 0,
        noiseCondition: "quiet",
      },
    ];
    const summary = summarizeVoiceBenchmark(mockRecords);
    expect(summary.isMockOnly).toBe(true);
    expect(summary.firstPassTaskSuccessRate).toBe(1);
    expect(summary.meanWerOrCer).toBe(0);
    expect(summary.p95LatencyMs).toBe(6);
  });

  it("normalizes EN/KM benchmark transcripts (spoken small numbers, Khmer numerals, ZWSP/NFC/punctuation parity) without altering surface scorers", () => {
    // Existing surface scorers remain un-normalized
    expect(computeEnglishWer("make heading 1", "Make heading one.")).toBeGreaterThan(0);
    expect(computeKhmerCer("បញ្ចូលតារាង 3x3", "បញ្ចូលតារាង ៣x៣។")).toBeGreaterThan(0);

    // English normalizer
    expect(normalizeEnglishBenchmarkText("Make bold.")).toBe("make bold");
    expect(normalizeEnglishBenchmarkText("Make heading one.")).toBe("make heading one");
    expect(
      normalizeEnglishBenchmarkText("Zero, one, two; three: (four) [five] six? seven! eight. nine, ten.", {
        normalizeSpokenNumbers: true,
      }),
    ).toBe("0 1 2 3 4 5 6 7 8 9 10");
    expect(computeNormalizedEnglishWer("make heading 1", "Make heading one.")).toBe(0);
    expect(
      computeNormalizedEnglishWer("make heading 1", "Make heading one.", {
        normalizeSpokenNumbers: false,
      }),
    ).toBeGreaterThan(0);

    // Khmer normalizer: NFC, strip U+FEFF/U+200D/U+200B, preserve U+200C, strip .,!?;:'"()[]។៕៖៘, map ០–៩ -> 0–9
    expect(normalizeKhmerBenchmarkText("\uFEFFបញ្ចូល\u200Bតារាង\u200D ៣x៣.,!?;:'\"()[]។៕៖៘")).toBe(
      "បញ្ចូលតារាង 3x3",
    );
    expect(normalizeKhmerBenchmarkText("ក\u200Cខ")).toBe("ក\u200Cខ");
    expect(normalizeKhmerBenchmarkText("ផ្សេងៗ។")).toBe("ផ្សេងៗ");
    expect(
      computeNormalizedKhmerCer("បញ្ចូលតារាង 3x3", "\uFEFFបញ្ចូល\u200Bតារាង ៣x៣។"),
    ).toBe(0);
    expect(
      computeNormalizedKhmerSegmentedWer("បញ្ចូលតារាង 3x3", "បញ្ចូល\u200Bតារាង ៣x៣។"),
    ).toBe(0);
    expect(computeNormalizedKhmerCer("ធ្វើឱ្យដិត", "ធ្វើឱ្យធំ")).toBeGreaterThan(0);
  });

  it("evaluates NFR-T31 speech gates strictly per language, rejecting mock-only, single-language, critical-field, and latency failures", () => {
    const makeRecord = (overrides: Partial<BenchmarkUtteranceRecord>): BenchmarkUtteranceRecord => ({
      utteranceId: "utt_01",
      language: "en-US",
      speakerCohort: "spk_en_us_01",
      fixtureVersion: "corpus_v1",
      expectedTranscript: "make heading 1",
      expectedIntent: "set_heading",
      provider: "faster-whisper",
      modelVersion: "small-int8",
      region: "local",
      isMock: false,
      actualTranscript: "Make heading one.",
      latencyMs: 1400,
      actualOperation: "set_heading",
      verifiedOutput: true,
      corrected: false,
      abstained: false,
      costUsd: 0,
      noiseCondition: "quiet",
      ...overrides,
    });

    const enCorpus = Array.from({ length: 20 }, (_, i) =>
      makeRecord({
        utteranceId: `en_${i + 1}`,
        language: "en-US",
        speakerCohort: `spk_en_us_${String((i % 5) + 1).padStart(2, "0")}`,
        expectedTranscript: i % 2 === 0 ? "make heading 1" : "calculate total revenue",
        actualTranscript: i % 2 === 0 ? "Make heading one." : "Calculate total revenue.",
        noiseCondition: i < 14 ? "quiet" : "office_noise",
        latencyMs: i < 18 ? 1200 : 2100,
      }),
    );
    const kmCorpus = Array.from({ length: 20 }, (_, i) =>
      makeRecord({
        utteranceId: `km_${i + 1}`,
        language: "km-KH",
        speakerCohort: `spk_km_pp_${String((i % 5) + 1).padStart(2, "0")}`,
        expectedTranscript: i % 2 === 0 ? "បញ្ចូលតារាង 3x3" : "ធ្វើឱ្យដិត",
        expectedIntent: i % 2 === 0 ? "insert_table" : "toggle_bold",
        actualTranscript: i % 2 === 0 ? "\uFEFFបញ្ចូល\u200Bតារាង ៣x៣។" : "ធ្វើឱ្យដិត។",
        actualOperation: i % 2 === 0 ? "insert_table" : "toggle_bold",
        noiseCondition: i < 14 ? "quiet" : "office_noise",
        latencyMs: i < 18 ? 1500 : 2400,
      }),
    );

    // 1. Dual-language non-mock human corpus passes with separate evaluations
    const passing = evaluateNfrT31SpeechGates([...enCorpus, ...kmCorpus]);
    expect(passing.passed).toBe(true);
    expect(passing.isMockOnly).toBe(false);
    expect(passing.evaluatedSeparately).toBe(true);
    expect(passing.languages["en-US"].passed).toBe(true);
    expect(passing.languages["en-US"].normalizedWerOrCer).toBe(0);
    expect(passing.languages["en-US"].criticalFieldSafetyRate).toBe(1);
    expect(passing.languages["km-KH"].passed).toBe(true);
    expect(passing.languages["km-KH"].normalizedWerOrCer).toBe(0);
    expect(passing.languages["km-KH"].normalizedSegmentedWer).toBe(0);

    // 2. Rejects mock-only evidence
    const mockOnly = evaluateNfrT31SpeechGates([
      makeRecord({ language: "en-US", provider: "mock", isMock: true }),
      makeRecord({ language: "km-KH", provider: "mock", isMock: true }),
    ]);
    expect(mockOnly.passed).toBe(false);
    expect(mockOnly.isMockOnly).toBe(true);
    expect(mockOnly.reasons).toContain("MOCK_ONLY_EVIDENCE_NOT_ALLOWED");

    // 3. Rejects single-language failure (even when pooled average is >= 0.95)
    const kmDegraded = kmCorpus.map((r, i) =>
      i < 2 ? { ...r, verifiedOutput: false, actualTranscript: "មិនត្រឹមត្រូវ" } : r,
    );
    const singleLangFail = evaluateNfrT31SpeechGates([...enCorpus, ...kmDegraded]);
    expect(singleLangFail.languages["en-US"].passed).toBe(true);
    expect(singleLangFail.languages["km-KH"].passed).toBe(false);
    expect(singleLangFail.languages["km-KH"].reasons).toContain("km-KH:TASK_SUCCESS_BELOW_THRESHOLD");
    expect(singleLangFail.passed).toBe(false);

    // 4. Rejects critical-field corruption, high p95 latency, and mixed mock contamination
    const criticalUnsafe = evaluateNfrT31SpeechGates([
      ...enCorpus.slice(0, 19),
      makeRecord({
        utteranceId: "en_critical_drop",
        expectedTranscript: "set net sales to $500",
        actualTranscript: "set net sales to 500",
      }),
      ...kmCorpus.slice(0, 18),
      makeRecord({
        utteranceId: "km_slow_1",
        language: "km-KH",
        expectedTranscript: "ធ្វើឱ្យដិត",
        actualTranscript: "ធ្វើឱ្យដិត",
        latencyMs: 3600,
      }),
      makeRecord({
        utteranceId: "km_slow_2",
        language: "km-KH",
        expectedTranscript: "ធ្វើឱ្យដិត",
        actualTranscript: "ធ្វើឱ្យដិត",
        latencyMs: 3800,
      }),
    ]);
    expect(criticalUnsafe.passed).toBe(false);
    expect(criticalUnsafe.languages["en-US"].reasons).toContain("en-US:CRITICAL_FIELD_SAFETY_FAILED");
    expect(criticalUnsafe.languages["km-KH"].reasons).toContain("km-KH:P95_LATENCY_ABOVE_THRESHOLD");

    const mixedMock = evaluateNfrT31SpeechGates([
      ...enCorpus,
      ...kmCorpus.slice(0, 19),
      makeRecord({ utteranceId: "km_mock", language: "km-KH", provider: "mock", isMock: true }),
    ]);
    expect(mixedMock.passed).toBe(false);
    expect(mixedMock.languages["km-KH"].reasons).toContain("km-KH:MOCK_EVIDENCE_NOT_ALLOWED");

    // 5. Honors configurable sub-gate thresholds (e.g., tighter maxP95LatencyMs)
    const strictLatency = evaluateNfrT31SpeechGates([...enCorpus, ...kmCorpus], {
      maxP95LatencyMs: 2000,
    });
    expect(strictLatency.passed).toBe(false);
    expect(strictLatency.languages["en-US"].reasons).toContain("en-US:P95_LATENCY_ABOVE_THRESHOLD");
    expect(strictLatency.languages["km-KH"].reasons).toContain("km-KH:P95_LATENCY_ABOVE_THRESHOLD");
  });

  it("enforces windowsHide: true and shell: false on FasterWhisperLocalAdapter subprocess execution", () => {
    const src = readFileSync(path.resolve("engines/speech/src/fasterWhisper.ts"), "utf8");
    expect(src).toMatch(/execFileAsync\([\s\S]*?windowsHide:\s*true/);
    expect(src).not.toMatch(/shell:\s*true/);
  });
});
