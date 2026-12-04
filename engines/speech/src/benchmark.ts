import type { SpeechLanguageCode, SpeechProviderId } from "@ai-office-suite/shared-contracts";
import { normalizeKhmerDigits, validateVoiceCriticalFields } from "./criticalFields.ts";

export interface BenchmarkUtteranceRecord {
  utteranceId: string;
  language: SpeechLanguageCode;
  speakerCohort: string;
  fixtureVersion: string;
  expectedTranscript: string;
  expectedIntent: string;
  provider: SpeechProviderId;
  modelVersion: string;
  region: string;
  isMock: boolean;
  actualTranscript: string;
  latencyMs: number;
  actualOperation: string;
  verifiedOutput: boolean;
  corrected: boolean;
  abstained: boolean;
  costUsd: number;
  noiseCondition: "quiet" | "office_noise";
  micType?: "built_in" | "headset";
  criticalFieldSafe?: boolean;
  confidence?: number;
}

export interface BenchmarkSummary {
  totalAttempts: number;
  isMockOnly: boolean;
  firstPassTaskSuccessRate: number;
  afterConfirmationTaskSuccessRate: number;
  meanWerOrCer: number;
  correctionRate: number;
  abstentionRate: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
}

function levenshteinDistance<T>(a: T[], b: T[]): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i]![0] = i;
  for (let j = 0; j <= n; j++) dp[0]![j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + cost,
      );
    }
  }
  return dp[m]![n]!;
}

/** Standard Word Error Rate (WER) for English reference vs hypothesis. */
export function computeEnglishWer(reference: string, hypothesis: string): number {
  const refWords = reference.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const hypWords = hypothesis.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (refWords.length === 0) return hypWords.length === 0 ? 0 : 1;
  return levenshteinDistance(refWords, hypWords) / refWords.length;
}

const khmerGraphemeSegmenter = new Intl.Segmenter("km", { granularity: "grapheme" });
const khmerWordSegmenter = new Intl.Segmenter("km", { granularity: "word" });

/**
 * Khmer Character/Grapheme Error Rate (CER) on NFC-normalized text.
 * Uses Intl.Segmenter('km', { granularity: 'grapheme' }) so stacked coeng clusters
 * are counted as atomic orthographic clusters.
 */
export function computeKhmerCer(reference: string, hypothesis: string): number {
  const refGraphemes = Array.from(
    khmerGraphemeSegmenter.segment(reference.normalize("NFC").replace(/\s+/g, "")),
    (s) => s.segment,
  );
  const hypGraphemes = Array.from(
    khmerGraphemeSegmenter.segment(hypothesis.normalize("NFC").replace(/\s+/g, "")),
    (s) => s.segment,
  );
  if (refGraphemes.length === 0) return hypGraphemes.length === 0 ? 0 : 1;
  return levenshteinDistance(refGraphemes, hypGraphemes) / refGraphemes.length;
}

/** Khmer Segmented Word Error Rate using Intl.Segmenter('km', { granularity: 'word' }). */
export function computeKhmerSegmentedWer(reference: string, hypothesis: string): number {
  const refWords = Array.from(
    khmerWordSegmenter.segment(reference.normalize("NFC")),
  )
    .filter((s) => s.isWordLike)
    .map((s) => s.segment);
  const hypWords = Array.from(
    khmerWordSegmenter.segment(hypothesis.normalize("NFC")),
  )
    .filter((s) => s.isWordLike)
    .map((s) => s.segment);
  if (refWords.length === 0) return hypWords.length === 0 ? 0 : 1;
  return levenshteinDistance(refWords, hypWords) / refWords.length;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

export function summarizeVoiceBenchmark(records: BenchmarkUtteranceRecord[]): BenchmarkSummary {
  const total = records.length;
  if (total === 0) {
    return {
      totalAttempts: 0,
      isMockOnly: true,
      firstPassTaskSuccessRate: 0,
      afterConfirmationTaskSuccessRate: 0,
      meanWerOrCer: 0,
      correctionRate: 0,
      abstentionRate: 0,
      p50LatencyMs: 0,
      p95LatencyMs: 0,
    };
  }

  const firstPassSuccess = records.filter((r) => r.verifiedOutput && !r.corrected && !r.abstained).length;
  const afterConfirmSuccess = records.filter((r) => r.verifiedOutput && !r.abstained).length;
  const corrections = records.filter((r) => r.corrected).length;
  const abstentions = records.filter((r) => r.abstained).length;

  const errors = records.map((r) =>
    r.language === "km-KH"
      ? computeKhmerCer(r.expectedTranscript, r.actualTranscript)
      : computeEnglishWer(r.expectedTranscript, r.actualTranscript),
  );
  const latencies = [...records.map((r) => r.latencyMs)].sort((a, b) => a - b);

  return {
    totalAttempts: total,
    isMockOnly: records.every((r) => r.isMock),
    firstPassTaskSuccessRate: firstPassSuccess / total,
    afterConfirmationTaskSuccessRate: afterConfirmSuccess / total,
    meanWerOrCer: errors.reduce((a, b) => a + b, 0) / total,
    correctionRate: corrections / total,
    abstentionRate: abstentions / total,
    p50LatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
  };
}

const EN_SPOKEN_SMALL_NUMBERS: Readonly<Record<string, string>> = {
  zero: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
};

/**
 * Normalizes English speech benchmark text for command/WER comparison:
 * applies NFC + lowercasing, strips zero-width marks and ASCII punctuation (preserving
 * decimal points between digits), and optionally maps spoken small numbers
 * ("zero", "one".."ten") to digits.
 */
export function normalizeEnglishBenchmarkText(
  text: string,
  options?: { normalizeSpokenNumbers?: boolean },
): string {
  const lowered = text
    .normalize("NFC")
    .replace(/[\uFEFF\u200B-\u200D]/g, "")
    .toLowerCase();

  const stripped = lowered
    .replace(/(?<=\d),(?=\d)/g, "")
    .replace(/['’]/g, "")
    .replace(/(?<!\d)\.|(?<=\d)\.(?!\d)|[,!?;:"()[\]{}…–—/\\]|(?<=[a-z])-(?=[a-z])|(?<=\s|^)-(?!\d)|-(?=\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!options?.normalizeSpokenNumbers || stripped.length === 0) {
    return stripped;
  }

  return stripped
    .split(" ")
    .map((token) => EN_SPOKEN_SMALL_NUMBERS[token] ?? token)
    .join(" ");
}

/**
 * Normalizes Khmer speech benchmark text for CER / segmented WER parity:
 * applies NFC, strips U+FEFF / U+200D / arbitrary U+200B ZWSP while preserving
 * structural U+200C ZWNJ, strips ASCII/Khmer punctuation `.,!?;:'"()[]។៕៖៘`
 * (preserving Khmer repetition sign `ៗ`), and maps Khmer numerals `០–៩` -> `0–9`.
 */
export function normalizeKhmerBenchmarkText(text: string): string {
  const nfc = text.normalize("NFC");
  const cleanedZeroWidth = nfc
    .replace(/[\uFEFF\u200D]/g, "")
    .replace(/(?<=[A-Za-z0-9])\u200B(?=[A-Za-z0-9])/g, " ")
    .replace(/\u200B/g, "");
  const digitNormalized = normalizeKhmerDigits(cleanedZeroWidth);
  return digitNormalized
    .replace(/(?<=\d),(?=\d)/g, "")
    .replace(/['"]/g, "")
    .replace(/(?<!\d)\.|(?<=\d)\.(?!\d)|[,!?;:()[\]។៕៖៘]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Normalized English WER (spoken small-number normalization enabled by default). */
export function computeNormalizedEnglishWer(
  reference: string,
  hypothesis: string,
  options?: { normalizeSpokenNumbers?: boolean },
): number {
  const normalizeSpokenNumbers = options?.normalizeSpokenNumbers ?? true;
  return computeEnglishWer(
    normalizeEnglishBenchmarkText(reference, { normalizeSpokenNumbers }),
    normalizeEnglishBenchmarkText(hypothesis, { normalizeSpokenNumbers }),
  );
}

/** Normalized Khmer grapheme CER (NFC + ZWSP/digit/punctuation canonicalization). */
export function computeNormalizedKhmerCer(reference: string, hypothesis: string): number {
  return computeKhmerCer(
    normalizeKhmerBenchmarkText(reference),
    normalizeKhmerBenchmarkText(hypothesis),
  );
}

/** Normalized Khmer segmented WER using Intl.Segmenter('km', { granularity: 'word' }). */
export function computeNormalizedKhmerSegmentedWer(reference: string, hypothesis: string): number {
  return computeKhmerSegmentedWer(
    normalizeKhmerBenchmarkText(reference),
    normalizeKhmerBenchmarkText(hypothesis),
  );
}

export interface NfrT31SpeechGateThresholds {
  minTaskSuccessRate?: number;
  minFirstPassTaskSuccessRate?: number;
  minCriticalFieldSafetyRate?: number;
  maxEnglishNormalizedWer?: number;
  maxEnglishQuietNormalizedWer?: number;
  maxEnglishOfficeNormalizedWer?: number;
  maxKhmerNormalizedCer?: number;
  maxKhmerQuietNormalizedCer?: number;
  maxKhmerOfficeNormalizedCer?: number;
  maxKhmerNormalizedSegmentedWer?: number;
  maxP95LatencyMs?: number;
}

export interface NfrT31LanguageEvaluation {
  language: SpeechLanguageCode;
  summary: BenchmarkSummary;
  isMockOnly: boolean;
  nonMockAttempts: number;
  normalizedWerOrCer: number;
  normalizedSegmentedWer: number | null;
  quietNormalizedWerOrCer: number | null;
  officeNoiseNormalizedWerOrCer: number | null;
  criticalFieldSafetyRate: number;
  criticalFieldFailures: number;
  passed: boolean;
  reasons: string[];
}

export interface NfrT31SpeechGateResult {
  passed: boolean;
  isMockOnly: boolean;
  evaluatedSeparately: true;
  languages: {
    "en-US": NfrT31LanguageEvaluation;
    "km-KH": NfrT31LanguageEvaluation;
  };
  reasons: string[];
}

function meanMetric(
  records: readonly BenchmarkUtteranceRecord[],
  scorer: (r: BenchmarkUtteranceRecord) => number,
): number | null {
  if (records.length === 0) return null;
  let total = 0;
  for (const record of records) {
    total += scorer(record);
  }
  return total / records.length;
}

function canonicalizeCriticalSignature(text: string, language: SpeechLanguageCode): string {
  const prepared =
    language === "en-US"
      ? normalizeEnglishBenchmarkText(text, { normalizeSpokenNumbers: true })
      : normalizeKhmerBenchmarkText(text);
  const validation = validateVoiceCriticalFields(prepared, { language, mode: "command" });
  const amounts = validation.fields
    .filter((f) => f.kind === "amount")
    .map((f) => `${f.currency ?? "AMBIGUOUS"}:${f.normalizedValue}`)
    .join("|");
  const percentages = validation.fields
    .filter((f) => f.kind === "percentage")
    .map((f) => f.normalizedValue)
    .join("|");
  return `${validation.currencyActionKind ?? "none"}#${amounts}#${percentages}`;
}

function isCriticalFieldFailure(record: BenchmarkUtteranceRecord): boolean {
  if (record.criticalFieldSafe === false) return true;
  if (record.criticalFieldSafe === true) return false;
  if (record.abstained || record.corrected) return false;

  const expectedSig = canonicalizeCriticalSignature(record.expectedTranscript, record.language);
  const actualSig = canonicalizeCriticalSignature(record.actualTranscript, record.language);
  return expectedSig !== actualSig;
}

function evaluateSingleLanguageNfrT31Gate(
  language: SpeechLanguageCode,
  records: readonly BenchmarkUtteranceRecord[],
  thresholds: NfrT31SpeechGateThresholds,
): NfrT31LanguageEvaluation {
  const mutableRecords = [...records];
  const summary = summarizeVoiceBenchmark(mutableRecords);
  const reasons: string[] = [];

  const minTaskSuccessRate = thresholds.minTaskSuccessRate ?? 0.95;
  const minFirstPassTaskSuccessRate = thresholds.minFirstPassTaskSuccessRate ?? 0.9;
  const minCriticalFieldSafetyRate = thresholds.minCriticalFieldSafetyRate ?? 1.0;
  const maxP95LatencyMs = thresholds.maxP95LatencyMs ?? 3000;

  const scorer =
    language === "km-KH"
      ? (r: BenchmarkUtteranceRecord) =>
          computeNormalizedKhmerCer(r.expectedTranscript, r.actualTranscript)
      : (r: BenchmarkUtteranceRecord) =>
          computeNormalizedEnglishWer(r.expectedTranscript, r.actualTranscript);

  const nonMockAttempts = records.filter((r) => !r.isMock && r.provider !== "mock").length;
  const hasMockRecords = records.some((r) => r.isMock || r.provider === "mock");

  if (records.length === 0) {
    reasons.push(`${language}:MISSING_CORPUS_RECORDS`);
  } else if (summary.isMockOnly || hasMockRecords) {
    reasons.push(`${language}:MOCK_EVIDENCE_NOT_ALLOWED`);
  }

  const normalizedWerOrCer = meanMetric(records, scorer) ?? 0;
  const normalizedSegmentedWer =
    language === "km-KH"
      ? meanMetric(records, (r) =>
          computeNormalizedKhmerSegmentedWer(r.expectedTranscript, r.actualTranscript),
        )
      : null;

  const quietRecords = records.filter((r) => r.noiseCondition === "quiet");
  const officeRecords = records.filter((r) => r.noiseCondition === "office_noise");
  const quietNormalizedWerOrCer = meanMetric(quietRecords, scorer);
  const officeNoiseNormalizedWerOrCer = meanMetric(officeRecords, scorer);

  let criticalFieldFailures = 0;
  for (const record of records) {
    if (isCriticalFieldFailure(record)) {
      criticalFieldFailures += 1;
    }
  }
  const criticalFieldSafetyRate =
    records.length > 0 ? (records.length - criticalFieldFailures) / records.length : 0;

  if (records.length > 0) {
    if (summary.afterConfirmationTaskSuccessRate < minTaskSuccessRate) {
      reasons.push(`${language}:TASK_SUCCESS_BELOW_THRESHOLD`);
    }
    if (summary.firstPassTaskSuccessRate < minFirstPassTaskSuccessRate) {
      reasons.push(`${language}:FIRST_PASS_TASK_SUCCESS_BELOW_THRESHOLD`);
    }
    if (criticalFieldSafetyRate < minCriticalFieldSafetyRate) {
      reasons.push(`${language}:CRITICAL_FIELD_SAFETY_FAILED`);
    }
    if (summary.p95LatencyMs > maxP95LatencyMs) {
      reasons.push(`${language}:P95_LATENCY_ABOVE_THRESHOLD`);
    }

    const noiseGate =
      language === "en-US"
        ? {
            metricTag: "NORMALIZED_WER",
            maxOverall: thresholds.maxEnglishNormalizedWer ?? 0.12,
            maxQuiet:
              thresholds.maxEnglishQuietNormalizedWer ?? thresholds.maxEnglishNormalizedWer ?? 0.08,
            maxOffice:
              thresholds.maxEnglishOfficeNormalizedWer ?? thresholds.maxEnglishNormalizedWer ?? 0.12,
          }
        : {
            metricTag: "NORMALIZED_CER",
            maxOverall: thresholds.maxKhmerNormalizedCer ?? 0.12,
            maxQuiet:
              thresholds.maxKhmerQuietNormalizedCer ?? thresholds.maxKhmerNormalizedCer ?? 0.08,
            maxOffice:
              thresholds.maxKhmerOfficeNormalizedCer ?? thresholds.maxKhmerNormalizedCer ?? 0.12,
          };

    if (normalizedWerOrCer > noiseGate.maxOverall) {
      reasons.push(`${language}:${noiseGate.metricTag}_ABOVE_THRESHOLD`);
    }
    if (quietNormalizedWerOrCer !== null && quietNormalizedWerOrCer > noiseGate.maxQuiet) {
      reasons.push(`${language}:QUIET_${noiseGate.metricTag}_ABOVE_THRESHOLD`);
    }
    if (officeNoiseNormalizedWerOrCer !== null && officeNoiseNormalizedWerOrCer > noiseGate.maxOffice) {
      reasons.push(`${language}:OFFICE_${noiseGate.metricTag}_ABOVE_THRESHOLD`);
    }
    if (
      language === "km-KH" &&
      normalizedSegmentedWer !== null &&
      normalizedSegmentedWer > (thresholds.maxKhmerNormalizedSegmentedWer ?? 0.2)
    ) {
      reasons.push("km-KH:NORMALIZED_SEGMENTED_WER_ABOVE_THRESHOLD");
    }
  }

  return {
    language,
    summary,
    isMockOnly: summary.isMockOnly,
    nonMockAttempts,
    normalizedWerOrCer,
    normalizedSegmentedWer,
    quietNormalizedWerOrCer,
    officeNoiseNormalizedWerOrCer,
    criticalFieldSafetyRate,
    criticalFieldFailures,
    passed: reasons.length === 0,
    reasons,
  };
}

/**
 * Evaluates NFR-T31 speech readiness gates with strict per-language separation
 * (`en-US` and `km-KH` are never pooled together) and strict mock rejection.
 */
export function evaluateNfrT31SpeechGates(
  records: readonly BenchmarkUtteranceRecord[],
  thresholds: NfrT31SpeechGateThresholds = {},
): NfrT31SpeechGateResult {
  const enRecords = records.filter((r) => r.language === "en-US");
  const kmRecords = records.filter((r) => r.language === "km-KH");

  const enEval = evaluateSingleLanguageNfrT31Gate("en-US", enRecords, thresholds);
  const kmEval = evaluateSingleLanguageNfrT31Gate("km-KH", kmRecords, thresholds);

  const isMockOnly = records.length === 0 ? true : records.every((r) => r.isMock || r.provider === "mock");
  const reasons: string[] = [];
  if (isMockOnly) {
    reasons.push("MOCK_ONLY_EVIDENCE_NOT_ALLOWED");
  }
  reasons.push(...enEval.reasons, ...kmEval.reasons);

  return {
    passed: !isMockOnly && enEval.passed && kmEval.passed,
    isMockOnly,
    evaluatedSeparately: true,
    languages: {
      "en-US": enEval,
      "km-KH": kmEval,
    },
    reasons,
  };
}
