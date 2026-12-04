import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import * as echarts from "echarts";
import type { ChartSpec } from "@ai-office-suite/shared-contracts";
import { escapeHtml, validateChartSpecSafety } from "@ai-office-suite/validation";
import {
  buildHardenedChromiumArgs,
  buildSanitizedSubprocessEnv,
  cleanupTempDirBestEffort,
  detectChromiumBinary,
  PDF_RENDER_CSP_META,
  PdfExportError,
  resolveLocalFontFacesCss,
} from "@ai-office-suite/file-conversion";

const execFileAsync = promisify(execFile);

export type ChartThemeMode = "light" | "dark";

export interface ChartRenderOptions {
  theme?: ChartThemeMode;
  goalValue?: number;
  paletteId?: string;
  selectedCategory?: string;
}

const CHART_PALETTES: Record<string, readonly string[]> = {
  sovereign: ["#2563EB", "#64748B", "#0EA5E9", "#10B981", "#8B5CF6", "#F59E0B"],
  powerbi_vivid: ["#118DFF", "#12239E", "#E66C37", "#6B007B", "#E044A7", "#744EC2"],
  emerald_ledger: ["#059669", "#0D9488", "#2563EB", "#D97706", "#6366F1", "#64748B"],
  executive_sunset: ["#1D4ED8", "#0284C7", "#D97706", "#DC2626", "#059669", "#7C3AED"],
};

const FONT_STACK = "'Kantumruy Pro', 'Noto Sans Khmer', Inter, sans-serif";

function resolveThemeColors(theme: ChartThemeMode) {
  if (theme === "dark") {
    return {
      backgroundColor: "#0F172A",
      titleColor: "#F8FAFC",
      axisLabelColor: "#CBD5E1",
      axisLineColor: "#334155",
      splitLineColor: "rgba(148, 163, 184, 0.16)",
      legendColor: "#CBD5E1",
      goalColor: "#FBBF24",
      goalLabelColor: "#FDE68A",
      positiveColor: "#10B981",
      negativeColor: "#EF4444",
      totalColor: "#3B82F6",
      heatmapRange: ["#1E293B", "#2563EB", "#38BDF8"],
      heatmapLabelColor: "#F8FAFC",
    };
  }
  return {
    backgroundColor: "#FFFFFF",
    titleColor: "#0F172A",
    axisLabelColor: "#334155",
    axisLineColor: "#CBD5E1",
    splitLineColor: "#E2E8F0",
    legendColor: "#334155",
    goalColor: "#D97706",
    goalLabelColor: "#92400E",
    positiveColor: "#059669",
    negativeColor: "#DC2626",
    totalColor: "#1D4ED8",
    heatmapRange: ["#EFF6FF", "#60A5FA", "#1D4ED8"],
    heatmapLabelColor: "#0F172A",
  };
}

function resolvePalette(paletteId?: string): readonly string[] {
  if (paletteId && CHART_PALETTES[paletteId]) {
    return CHART_PALETTES[paletteId]!;
  }
  return CHART_PALETTES.sovereign!;
}

function isTotalWaterfallCategory(label: string): boolean {
  return /\b(total|net|ending|closing|operating profit|gross profit|balance)\b|សរុប|ចុងក្រោយ|ចំណេញ/i.test(label);
}

function buildGoalMarkLine(
  options: ChartRenderOptions | undefined,
  language: "en" | "km",
  isHorizontal: boolean,
  colors: ReturnType<typeof resolveThemeColors>,
): Record<string, unknown> | undefined {
  if (typeof options?.goalValue !== "number" || !Number.isFinite(options.goalValue)) {
    return undefined;
  }
  return {
    silent: true,
    symbol: ["none", "none"],
    lineStyle: { type: "dashed", width: 1.5, color: colors.goalColor },
    label: {
      formatter: language === "km" ? `គោលដៅ: ${options.goalValue}` : `Goal: ${options.goalValue}`,
      color: colors.goalLabelColor,
      fontFamily: FONT_STACK,
      fontSize: 11,
      position: isHorizontal ? "insideEndTop" : "insideEndTop",
    },
    data: isHorizontal ? [{ xAxis: options.goalValue }] : [{ yAxis: options.goalValue }],
  };
}

function categoryPointOpacity(category: string, selectedCategory?: string): number {
  if (!selectedCategory) return 1;
  return category.toLowerCase() === selectedCategory.toLowerCase() ? 1 : 0.35;
}

export class ChartAdapterError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "ChartAdapterError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function compileChartSpecToEChartsOption(
  spec: ChartSpec,
  language: "en" | "km" = "en",
  options?: ChartRenderOptions,
): Record<string, unknown> {
  const safety = validateChartSpecSafety(spec);
  if (!safety.safe) {
    throw new ChartAdapterError(400, "UNSAFE_CHART_SPEC", safety.reasons.join(" "));
  }

  const theme: ChartThemeMode = options?.theme ?? "light";
  const colors = resolveThemeColors(theme);
  const palette = resolvePalette(options?.paletteId);
  const title = language === "km" ? spec.titleKm : spec.titleEn;
  const altSummary = language === "km" ? spec.altSummaryKm : spec.altSummaryEn;
  const selectedCat = options?.selectedCategory;

  const baseTitle = {
    text: title,
    left: 16,
    top: 12,
    textStyle: {
      fontFamily: FONT_STACK,
      fontSize: 15,
      fontWeight: 600,
      color: colors.titleColor,
      width: 408,
      overflow: "truncate",
    },
  };

  if (spec.kind === "pie" || spec.kind === "donut") {
    const firstSeries = spec.series[0];
    const isDonut = spec.kind === "donut";
    return {
      backgroundColor: options?.theme ? colors.backgroundColor : undefined,
      animation: false,
      color: [...palette],
      aria: { enabled: true, description: altSummary },
      title: baseTitle,
      tooltip: { trigger: "item", renderMode: "richText" },
      legend: {
        bottom: 8,
        textStyle: { fontFamily: FONT_STACK, color: colors.legendColor },
      },
      series: [
        {
          name: firstSeries ? (language === "km" ? firstSeries.labelKm : firstSeries.labelEn) : title,
          type: "pie",
          radius: isDonut ? ["35%", "51%"] : ["32%", "56%"],
          center: ["50%", "52%"],
          avoidLabelOverlap: true,
          itemStyle: isDonut
            ? { borderRadius: 6, borderColor: colors.backgroundColor, borderWidth: 2 }
            : { borderColor: colors.backgroundColor, borderWidth: 1.5 },
          label: {
            color: colors.axisLabelColor,
            fontFamily: FONT_STACK,
            fontSize: 11,
            width: 118,
            overflow: "truncate",
            formatter: isDonut ? "{b}: {d}%" : "{b}",
          },
          labelLine: {
            length: 8,
            length2: 6,
          },
          data: spec.categories.map((cat, idx) => ({
            name: cat,
            value: firstSeries?.values[idx]?.value ?? 0,
            itemStyle: {
              opacity: categoryPointOpacity(cat, selectedCat),
            },
          })),
        },
      ],
    };
  }

  if (spec.kind === "funnel") {
    const firstSeries = spec.series[0];
    return {
      backgroundColor: options?.theme ? colors.backgroundColor : undefined,
      animation: false,
      color: [...palette],
      aria: { enabled: true, description: altSummary },
      title: baseTitle,
      tooltip: { trigger: "item", renderMode: "richText" },
      legend: {
        bottom: 8,
        textStyle: { fontFamily: FONT_STACK, color: colors.legendColor },
      },
      series: [
        {
          name: firstSeries ? (language === "km" ? firstSeries.labelKm : firstSeries.labelEn) : title,
          type: "funnel",
          left: "12%",
          top: 56,
          bottom: 42,
          width: "76%",
          minSize: "16%",
          maxSize: "100%",
          sort: "descending",
          gap: 3,
          label: {
            show: true,
            position: "inside",
            fontFamily: FONT_STACK,
            fontSize: 12,
            color: "#FFFFFF",
            formatter: "{b}: {c}",
          },
          itemStyle: {
            borderColor: colors.backgroundColor,
            borderWidth: 1.5,
          },
          data: spec.categories.map((cat, idx) => ({
            name: cat,
            value: firstSeries?.values[idx]?.value ?? 0,
            itemStyle: {
              opacity: categoryPointOpacity(cat, selectedCat),
            },
          })),
        },
      ],
    };
  }

  if (spec.kind === "heatmap") {
    const yCategories = spec.series.map((s) => (language === "km" ? s.labelKm : s.labelEn));
    const heatData: Array<{ value: [number, number, number]; itemStyle?: { opacity: number } }> = [];
    let minVal = Number.POSITIVE_INFINITY;
    let maxVal = Number.NEGATIVE_INFINITY;

    spec.series.forEach((ser, sIdx) => {
      spec.categories.forEach((cat, cIdx) => {
        const raw = ser.values[cIdx]?.value;
        const val = typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
        if (val < minVal) minVal = val;
        if (val > maxVal) maxVal = val;
        heatData.push({
          value: [cIdx, sIdx, val],
          itemStyle: selectedCat ? { opacity: categoryPointOpacity(cat, selectedCat) } : undefined,
        });
      });
    });

    if (!Number.isFinite(minVal)) minVal = 0;
    if (!Number.isFinite(maxVal) || maxVal <= minVal) maxVal = minVal + 1;

    return {
      backgroundColor: options?.theme ? colors.backgroundColor : undefined,
      animation: false,
      aria: { enabled: true, description: altSummary },
      title: baseTitle,
      tooltip: { position: "top", renderMode: "richText" },
      grid: { left: 108, right: 28, top: 56, bottom: 64 },
      xAxis: {
        type: "category",
        data: spec.categories,
        splitArea: { show: true },
        axisLabel: { fontFamily: FONT_STACK, color: colors.axisLabelColor },
        axisLine: { lineStyle: { color: colors.axisLineColor } },
      },
      yAxis: {
        type: "category",
        data: yCategories,
        splitArea: { show: true },
        axisLabel: { fontFamily: FONT_STACK, color: colors.axisLabelColor },
        axisLine: { lineStyle: { color: colors.axisLineColor } },
      },
      visualMap: {
        min: minVal,
        max: maxVal,
        calculable: false,
        orient: "horizontal",
        left: "center",
        bottom: 10,
        inRange: { color: colors.heatmapRange },
        textStyle: { fontFamily: FONT_STACK, color: colors.axisLabelColor, fontSize: 11 },
      },
      series: [
        {
          name: title,
          type: "heatmap",
          data: heatData,
          label: {
            show: true,
            fontFamily: FONT_STACK,
            fontSize: 11,
            color: colors.heatmapLabelColor,
          },
          itemStyle: {
            borderColor: colors.backgroundColor,
            borderWidth: 2,
            borderRadius: 4,
          },
        },
      ],
    };
  }

  if (spec.kind === "waterfall") {
    const firstSeries = spec.series[0];
    const baseData: Array<number | "-"> = [];
    const stepData: Array<{
      value: number;
      itemStyle: { color: string; borderRadius: number[]; opacity: number };
      label: { position: "top" | "bottom"; formatter: string };
    }> = [];
    let running = 0;
    const totalCount = spec.categories.length;

    spec.categories.forEach((cat, idx) => {
      const pt = firstSeries?.values[idx];
      const val = typeof pt?.value === "number" && Number.isFinite(pt.value) ? pt.value : 0;
      const isLastTotal = idx === totalCount - 1 && totalCount >= 3 && isTotalWaterfallCategory(cat);
      const isFirstOpening = idx === 0;
      const opacity = categoryPointOpacity(cat, selectedCat);

      if (isFirstOpening) {
        running = val;
        baseData.push(0);
        stepData.push({
          value: Math.abs(val),
          itemStyle: { color: colors.totalColor, borderRadius: [5, 5, 0, 0], opacity },
          label: { position: "top", formatter: pt?.formatted || String(val) },
        });
      } else if (isLastTotal) {
        baseData.push(0);
        stepData.push({
          value: Math.abs(val),
          itemStyle: { color: colors.totalColor, borderRadius: [5, 5, 0, 0], opacity },
          label: { position: "top", formatter: pt?.formatted || String(val) },
        });
      } else {
        const next = running + val;
        const low = Math.min(running, next);
        const magnitude = Math.abs(val);
        baseData.push(Math.max(0, low));
        stepData.push({
          value: magnitude,
          itemStyle: {
            color: val >= 0 ? colors.positiveColor : colors.negativeColor,
            borderRadius: val >= 0 ? [5, 5, 0, 0] : [0, 0, 5, 5],
            opacity,
          },
          label: {
            position: val >= 0 ? "top" : "bottom",
            formatter: pt?.formatted || (val >= 0 ? `+${val}` : String(val)),
          },
        });
        running = next;
      }
    });

    const goalMark = buildGoalMarkLine(options, language, false, colors);

    return {
      backgroundColor: options?.theme ? colors.backgroundColor : undefined,
      animation: false,
      color: [colors.totalColor, colors.positiveColor, colors.negativeColor],
      aria: { enabled: true, description: altSummary },
      title: baseTitle,
      tooltip: { trigger: "axis", renderMode: "richText" },
      grid: { left: 72, right: 28, top: 56, bottom: 44 },
      xAxis: {
        type: "category",
        data: spec.categories,
        axisLabel: { fontFamily: FONT_STACK, color: colors.axisLabelColor },
        axisLine: { lineStyle: { color: colors.axisLineColor } },
      },
      yAxis: {
        type: "value",
        axisLabel: { fontFamily: FONT_STACK, color: colors.axisLabelColor },
        splitLine: { lineStyle: { color: colors.splitLineColor } },
      },
      series: [
        {
          name: "Base",
          type: "bar",
          stack: "waterfall",
          silent: true,
          itemStyle: { borderColor: "transparent", color: "transparent" },
          emphasis: { itemStyle: { borderColor: "transparent", color: "transparent" } },
          data: baseData,
        },
        {
          name: firstSeries ? (language === "km" ? firstSeries.labelKm : firstSeries.labelEn) : title,
          type: "bar",
          stack: "waterfall",
          barMaxWidth: 44,
          label: {
            show: true,
            fontFamily: FONT_STACK,
            fontSize: 11,
            color: colors.axisLabelColor,
          },
          data: stepData,
          ...(goalMark ? { markLine: goalMark } : {}),
        },
      ],
    };
  }

  const allFiniteValues = spec.series
    .flatMap((s) => s.values.map((v) => v.value))
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const hasNegative = allFiniteValues.some((v) => v < 0);
  const isHorizontal = spec.kind === "bar";
  const goalMark = buildGoalMarkLine(options, language, isHorizontal, colors);

  const primaryUnit = spec.series[0]?.unit ?? spec.unit;
  const lastSeries = spec.series[spec.series.length - 1];
  const hasSecondaryAxis =
    spec.kind === "combo" &&
    spec.series.length >= 2 &&
    Boolean(lastSeries?.unit && lastSeries.unit !== primaryUnit);

  const echartsSeries = spec.series.map((ser, sIdx) => {
    const baseColor = palette[sIdx % palette.length]!;
    const isLastComboLine = spec.kind === "combo" && spec.series.length >= 2 && sIdx === spec.series.length - 1;
    const seriesType =
      spec.kind === "line" || spec.kind === "area" || isLastComboLine
        ? "line"
        : spec.kind === "scatter"
          ? "scatter"
          : "bar";
    const isComboBar = spec.kind === "combo" && seriesType === "bar" && !spec.kind.includes("horizontal");

    const data = ser.values.map((v, cIdx) => {
      const cat = spec.categories[cIdx] ?? v.category;
      const opacity = categoryPointOpacity(cat, selectedCat);
      if (seriesType === "scatter") {
        const numericVal = typeof v.value === "number" && Number.isFinite(v.value) ? v.value : 0;
        const size = Math.max(10, Math.min(28, Math.round(10 + Math.sqrt(Math.abs(numericVal)) / 18)));
        return {
          value: v.value,
          symbolSize: size,
          itemStyle: { color: baseColor, opacity },
        };
      }
      if (!selectedCat) {
        return v.value;
      }
      return {
        value: v.value,
        itemStyle: { color: baseColor, opacity },
      };
    });

    const common: Record<string, unknown> = {
      name: language === "km" ? ser.labelKm : ser.labelEn,
      type: seriesType,
      itemStyle: {
        color: baseColor,
        ...(seriesType === "bar"
          ? {
              borderRadius: isHorizontal
                ? [0, 5, 5, 0]
                : spec.kind === "stacked_bar"
                  ? [2, 2, 0, 0]
                  : [5, 5, 0, 0],
            }
          : {}),
      },
      label: {
        show: spec.categories.length <= 6 && seriesType !== "scatter",
        position:
          spec.kind === "stacked_bar"
            ? "inside"
            : isComboBar
              ? "insideTop"
              : isHorizontal
                ? "right"
                : "top",
        distance: isLastComboLine ? 10 : isComboBar ? 6 : 5,
        ...(isLastComboLine
          ? {
              backgroundColor: colors.backgroundColor,
              padding: [1, 4],
              borderRadius: 3,
            }
          : {}),
        fontFamily: FONT_STACK,
        fontSize: 11,
        color:
          spec.kind === "stacked_bar" || isComboBar ? "#ffffff" : colors.axisLabelColor,
      },
      labelLayout: { hideOverlap: true },
      data,
    };

    if (spec.kind === "stacked_bar") {
      common.stack = "total";
    }
    if (seriesType === "line") {
      common.smooth = spec.kind === "area" || spec.kind === "combo" ? 0.3 : false;
      common.symbol = "circle";
      common.symbolSize = 6;
      common.lineStyle = { width: 2.5, color: baseColor };
      if (spec.kind === "area") {
        common.areaStyle = { opacity: 0.24, color: baseColor };
      }
      if (isLastComboLine && hasSecondaryAxis) {
        common.yAxisIndex = 1;
      }
    }
    if (sIdx === 0 && goalMark) {
      common.markLine = goalMark;
    }

    return common;
  });

  const categoryAxis = {
    type: "category",
    data: spec.categories,
    axisLabel: { fontFamily: FONT_STACK, color: colors.axisLabelColor },
    axisLine: { lineStyle: { color: colors.axisLineColor } },
  };
  const primaryValueAxis = {
    type: "value",
    min: spec.yAxisStartsAtZero && !hasNegative ? 0 : undefined,
    axisLabel: { fontFamily: FONT_STACK, color: colors.axisLabelColor },
    splitLine: { lineStyle: { color: colors.splitLineColor } },
  };
  const yAxisValue = hasSecondaryAxis
    ? [
        primaryValueAxis,
        {
          type: "value",
          axisLabel: {
            fontFamily: FONT_STACK,
            color: colors.axisLabelColor,
            formatter: lastSeries?.unit === "percent" ? "{value}%" : "{value}",
          },
          splitLine: { show: false },
        },
      ]
    : primaryValueAxis;

  return {
    backgroundColor: options?.theme ? colors.backgroundColor : undefined,
    animation: false,
    color: [...palette],
    aria: { enabled: true, description: altSummary },
    title: {
      text: title,
      left: 16,
      top: 10,
      textStyle: {
        fontFamily: FONT_STACK,
        fontSize: 15,
        fontWeight: 600,
        color: colors.titleColor,
        width: 560,
        overflow: "truncate",
      },
    },
    tooltip: { trigger: spec.kind === "scatter" ? "item" : "axis", renderMode: "richText" },
    legend: {
      show: spec.series.length > 1,
      top: 34,
      left: 16,
      textStyle: { fontFamily: FONT_STACK, color: colors.legendColor },
    },
    grid: {
      left: 72,
      right: hasSecondaryAxis ? 56 : 28,
      top: spec.series.length > 1 ? 82 : 58,
      bottom: 44,
    },
    xAxis: isHorizontal ? primaryValueAxis : categoryAxis,
    yAxis: isHorizontal ? categoryAxis : yAxisValue,
    series: echartsSeries,
  };
}

export function renderChartSpecToAccessibleTable(spec: ChartSpec, language: "en" | "km" = "en"): string {
  const title = language === "km" ? spec.titleKm : spec.titleEn;
  const headers = [
    language === "km" ? "ប្រភេទ" : "Category",
    ...spec.series.map((s) => (language === "km" ? s.labelKm : s.labelEn)),
  ];
  const rows = spec.categories.map((cat, ci) => {
    const cells = spec.series.map((s) => {
      const pt = s.values[ci];
      return `<td>${escapeHtml(pt?.formatted ?? String(pt?.value ?? "N/A"))}</td>`;
    });
    return `<tr><th scope="row">${escapeHtml(cat)}</th>${cells.join("")}</tr>`;
  });
  return `<table aria-label="${escapeHtml(title)}"><thead><tr>${headers.map((h) => `<th scope="col">${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

export function renderChartSpecToSvg(
  spec: ChartSpec,
  width = 680,
  height = 360,
  language: "en" | "km" = "en",
  options?: ChartRenderOptions,
): { svg: string; accessibleTableHtml: string } {
  const safeW = Math.max(100, Math.min(4096, Math.trunc(Number.isFinite(width) ? width : 680)));
  const safeH = Math.max(100, Math.min(4096, Math.trunc(Number.isFinite(height) ? height : 360)));
  const option = compileChartSpecToEChartsOption(spec, language, options);
  const chart = echarts.init(null, undefined, {
    renderer: "svg",
    ssr: true,
    width: safeW,
    height: safeH,
  });
  try {
    chart.setOption(option);
    const svg = chart.renderToSVGString();
    return {
      svg,
      accessibleTableHtml: renderChartSpecToAccessibleTable(spec, language),
    };
  } finally {
    chart.dispose();
  }
}

/**
 * Constrained declarative Vega-Lite JSON compiler sharing the exact same ChartSpec
 * (benchmark comparison alternative without installing a second runtime).
 */
export function compileChartSpecToVegaLiteJson(
  spec: ChartSpec,
  language: "en" | "km" = "en",
): Record<string, unknown> {
  const safety = validateChartSpecSafety(spec);
  if (!safety.safe) {
    throw new ChartAdapterError(400, "UNSAFE_CHART_SPEC", safety.reasons.join(" "));
  }
  const values: Array<{ category: string; series: string; value: number | null; state: string }> = [];
  spec.categories.forEach((cat, ci) => {
    spec.series.forEach((s) => {
      const pt = s.values[ci];
      values.push({
        category: cat,
        series: language === "km" ? s.labelKm : s.labelEn,
        value: pt?.value ?? null,
        state: pt?.state ?? "missing",
      });
    });
  });

  const mark =
    spec.kind === "line" || spec.kind === "combo"
      ? "line"
      : spec.kind === "area"
        ? "area"
        : spec.kind === "pie" || spec.kind === "donut"
          ? "arc"
          : spec.kind === "scatter"
            ? "point"
            : spec.kind === "heatmap"
              ? "rect"
              : "bar";
  return {
    $schema: "https://vega.github.io/schema/vega-lite/v5.json",
    title: language === "km" ? spec.titleKm : spec.titleEn,
    description: language === "km" ? spec.altSummaryKm : spec.altSummaryEn,
    params: [{ name: "category_select", select: { type: "point", fields: ["category"] } }],
    data: { values },
    mark,
    encoding: {
      x: { field: "category", type: "nominal", title: null },
      y: {
        field: "value",
        type: "quantitative",
        scale: { zero: spec.yAxisStartsAtZero },
        title: spec.currency ?? spec.unit,
      },
      color: { field: "series", type: "nominal" },
      xOffset: spec.series.length > 1 && mark === "bar" ? { field: "series" } : undefined,
      opacity: {
        condition: { param: "category_select", value: 1 },
        value: 0.35,
      },
    },
  };
}

export async function renderChartSpecPngViaEdge(
  spec: ChartSpec,
  outputPngPath: string,
  width = 760,
  height = 420,
  language: "en" | "km" = "en",
): Promise<{ pngPath: string; byteLength: number }> {
  const browserPath = detectChromiumBinary();
  if (!browserPath) {
    throw new PdfExportError(503, "PDF_RENDERER_UNAVAILABLE", "No Chromium/Edge binary detected.");
  }
  const safeW = Number.isFinite(width) ? Math.min(4096, Math.max(100, Math.round(width))) : 760;
  const safeH = Number.isFinite(height) ? Math.min(4096, Math.max(100, Math.round(height))) : 420;
  const { svg } = renderChartSpecToSvg(spec, safeW, safeH, language);
  const fontCss = resolveLocalFontFacesCss();
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ai-office-bi-chart-"));
  const userDataDir = path.join(tmpDir, "profile");
  const htmlPath = path.join(tmpDir, "chart.html");
  try {
    writeFileSync(
      htmlPath,
      `<!DOCTYPE html><html lang="km"><head><meta charset="UTF-8"/>${PDF_RENDER_CSP_META}<style>${fontCss} body{margin:16px;background:#fff;font-family:'Inter','Noto Sans Khmer',sans-serif;}</style></head><body>${svg}</body></html>`,
      "utf8",
    );
    await execFileAsync(
      browserPath,
      [
        ...buildHardenedChromiumArgs(),
        `--user-data-dir=${userDataDir}`,
        `--window-size=${safeW + 40},${safeH + 40}`,
        `--screenshot=${path.resolve(outputPngPath)}`,
        pathToFileURL(htmlPath).href,
      ],
      { timeout: 25_000, windowsHide: true, shell: false, env: buildSanitizedSubprocessEnv(tmpDir) },
    );
    return { pngPath: outputPngPath, byteLength: readFileSync(outputPngPath).byteLength };
  } catch (err) {
    if (err instanceof PdfExportError) throw err;
    throw new PdfExportError(
      500,
      "CHART_PNG_RENDER_FAILED",
      err instanceof Error ? err.message : String(err),
    );
  } finally {
    cleanupTempDirBestEffort(tmpDir);
  }
}
