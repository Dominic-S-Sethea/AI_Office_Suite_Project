import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ChartSpec,
  PresentationSlide,
  PresentationTheme,
  SlideElement,
  SlideTextElement,
  StudioPresentation,
  WorkspaceRole,
} from "@ai-office-suite/shared-contracts";
import { formatApiErrorMessage, safeReadJson } from "../lib/apiClient.ts";
import { svgToDataUri } from "../lib/svgDataUri.ts";

export interface PresentationStudioProps {
  readOnly: boolean;
  effectiveRole: WorkspaceRole;
  apiHeaders: Record<string, string>;
  onUnauthorized?: () => void;
  onStatusMessage?: (message: string) => void;
}

interface DeckSummaryItem {
  presentationId: string;
  title: string;
  language: StudioPresentation["language"];
  revision: number;
  status: StudioPresentation["status"];
  slideCount: number;
  themeId: string;
}

export const PRESENTATION_THEME_OPTIONS: readonly PresentationTheme[] = [
  {
    themeId: "theme_corporate_navy",
    version: 1,
    name: "Corporate Management Navy V1",
    primaryColor: "#0F172A",
    accentColor: "#2563EB",
    backgroundColor: "#FFFFFF",
    textColor: "#0F172A",
    fontLatin: "Inter",
    fontKhmer: "Noto Sans Khmer",
    slideWidthIn: 13.333,
    slideHeightIn: 7.5,
  },
  {
    themeId: "theme_corporate_slate",
    version: 2,
    name: "Corporate Executive Slate V2",
    primaryColor: "#1E293B",
    accentColor: "#0EA5E9",
    backgroundColor: "#F8FAFC",
    textColor: "#0F172A",
    fontLatin: "Inter",
    fontKhmer: "Kantumruy Pro",
    slideWidthIn: 13.333,
    slideHeightIn: 7.5,
  },
] as const;

const SLIDE_LAYOUT_LABELS: Record<PresentationSlide["layoutId"], string> = {
  title: "Title Cover",
  kpi_summary: "KPI Summary",
  chart_story: "Chart Story",
  table_focus: "Table Focus",
  comparison: "Comparison",
  priorities: "Priorities & Bullets",
};

const SLIDE_CHART_PALETTE = ["#2563EB", "#0EA5E9", "#10B981", "#F59E0B", "#6366F1"] as const;

function escapeSvgXml(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function truncateChartLabel(raw: string, maxLen = 14): string {
  if (raw.length <= maxLen) return raw;
  return `${raw.slice(0, Math.max(1, maxLen - 1))}…`;
}

function buildSlideChartPreviewSvg(spec: ChartSpec): string {
  const w = 440;
  const h = 200;
  const padLeft = 36;
  const padRight = 16;
  const padTop = 38;
  const padBottom = 32;
  const plotW = w - padLeft - padRight;
  const plotH = h - padTop - padBottom;
  const titleText = escapeSvgXml(truncateChartLabel(spec.titleEn || spec.titleKm || "Chart", 42));
  const kindLabel = escapeSvgXml(spec.kind.replace(/_/g, " ").toUpperCase());
  const ariaLabel = escapeSvgXml(spec.altSummaryEn || spec.titleEn || "Slide chart preview");

  const primarySeries = spec.series[0];
  const rawCategories =
    spec.categories.length > 0
      ? spec.categories
      : primarySeries?.values.map((p) => p.category) ?? [];

  if (!primarySeries || rawCategories.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${ariaLabel}"><rect x="0" y="0" width="${w}" height="${h}" rx="10" fill="#F8FAFC" stroke="#CBD5E1" stroke-width="1"/><text x="16" y="24" font-family="'Noto Sans Khmer', 'Kantumruy Pro', Inter, sans-serif" font-size="13" font-weight="700" fill="#0F172A">${titleText}</text><text x="${w - 16}" y="24" text-anchor="end" font-family="Inter, sans-serif" font-size="10" font-weight="600" fill="#475569">${kindLabel}</text><text x="${w / 2}" y="${h / 2 + 8}" text-anchor="middle" font-family="Inter, sans-serif" font-size="12" fill="#475569">No chart data available</text></svg>`;
  }

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${ariaLabel}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" rx="10" fill="#F8FAFC" stroke="#CBD5E1" stroke-width="1"/>`,
    `<text x="16" y="24" font-family="'Noto Sans Khmer', 'Kantumruy Pro', Inter, sans-serif" font-size="13" font-weight="700" fill="#0F172A">${titleText}</text>`,
    `<text x="${w - 16}" y="24" text-anchor="end" font-family="Inter, sans-serif" font-size="10" font-weight="600" fill="#475569">${kindLabel}</text>`,
  ];

  if (spec.kind === "pie" || spec.kind === "donut") {
    const slices = rawCategories.slice(0, 6).map((cat, idx) => {
      const pt = primarySeries.values[idx];
      const val =
        pt && pt.state === "available" && typeof pt.value === "number" && Number.isFinite(pt.value)
          ? Math.max(0, pt.value)
          : 0;
      return {
        category: cat,
        val,
        formatted: pt?.formatted ?? String(val),
        color: SLIDE_CHART_PALETTE[idx % SLIDE_CHART_PALETTE.length]!,
      };
    });
    const total = slices.reduce((acc, s) => acc + s.val, 0);
    const cx = 112;
    const cy = 114;
    const r = 64;
    if (total <= 0) {
      parts.push(
        `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#CBD5E1" stroke-width="16"/>`,
        `<text x="${cx}" y="${cy + 4}" text-anchor="middle" font-family="Inter, sans-serif" font-size="11" fill="#475569">No positive values</text>`,
      );
    } else {
      let angle = -Math.PI / 2;
      for (const s of slices) {
        if (s.val <= 0) continue;
        const sweep = (s.val / total) * Math.PI * 2;
        if (sweep >= Math.PI * 1.999) {
          parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${s.color}"/>`);
        } else {
          const x1 = cx + r * Math.cos(angle);
          const y1 = cy + r * Math.sin(angle);
          const x2 = cx + r * Math.cos(angle + sweep);
          const y2 = cy + r * Math.sin(angle + sweep);
          const largeArc = sweep > Math.PI ? 1 : 0;
          parts.push(
            `<path d="M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${s.color}"/>`,
          );
        }
        angle += sweep;
      }
      if (spec.kind === "donut") {
        parts.push(`<circle cx="${cx}" cy="${cy}" r="34" fill="#F8FAFC"/>`);
      }
    }
    slices.forEach((s, idx) => {
      const ly = 56 + idx * 22;
      parts.push(
        `<rect x="206" y="${ly - 9}" width="10" height="10" rx="2" fill="${s.color}"/>`,
        `<text x="222" y="${ly}" font-family="'Noto Sans Khmer', 'Kantumruy Pro', Inter, sans-serif" font-size="11" fill="#0F172A">${escapeSvgXml(truncateChartLabel(s.category, 16))}: ${escapeSvgXml(truncateChartLabel(s.formatted, 12))}</text>`,
      );
    });
    parts.push("</svg>");
    return parts.join("");
  }

  const maxSeries = spec.series.slice(0, 3);
  const allNums: number[] = [];
  for (const s of maxSeries) {
    for (let i = 0; i < rawCategories.length; i += 1) {
      const pt = s.values[i];
      if (pt && pt.state === "available" && typeof pt.value === "number" && Number.isFinite(pt.value)) {
        allNums.push(pt.value);
      }
    }
  }
  let minVal = allNums.length > 0 ? Math.min(...allNums) : 0;
  let maxVal = allNums.length > 0 ? Math.max(...allNums) : 1;
  if (spec.yAxisStartsAtZero && minVal > 0) minVal = 0;
  if (minVal > 0 && maxVal > 0) minVal = 0;
  if (maxVal < 0) maxVal = 0;
  const span = Math.max(1e-6, maxVal - minVal);
  const toY = (v: number): number => padTop + plotH - ((v - minVal) / span) * plotH;
  const zeroY = toY(0);

  for (let step = 0; step <= 3; step += 1) {
    const gy = padTop + (plotH * step) / 3;
    parts.push(
      `<line x1="${padLeft}" y1="${gy.toFixed(1)}" x2="${w - padRight}" y2="${gy.toFixed(1)}" stroke="#E2E8F0" stroke-width="1"/>`,
    );
  }
  parts.push(
    `<line x1="${padLeft}" y1="${zeroY.toFixed(1)}" x2="${w - padRight}" y2="${zeroY.toFixed(1)}" stroke="#94A3B8" stroke-width="1.2"/>`,
  );

  const catCount = Math.min(rawCategories.length, 10);
  const slotW = plotW / Math.max(1, catCount);

  if (spec.kind === "line" || spec.kind === "area") {
    maxSeries.forEach((s, sIdx) => {
      const color = SLIDE_CHART_PALETTE[sIdx % SLIDE_CHART_PALETTE.length]!;
      const coords: Array<{ x: number; y: number }> = [];
      for (let i = 0; i < catCount; i += 1) {
        const pt = s.values[i];
        if (pt && pt.state === "available" && typeof pt.value === "number" && Number.isFinite(pt.value)) {
          const x = padLeft + slotW * (i + 0.5);
          const y = toY(pt.value);
          coords.push({ x, y });
        }
      }
      if (coords.length > 0) {
        const pointStr = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
        if (spec.kind === "area" && coords.length > 1) {
          const first = coords[0]!;
          const last = coords[coords.length - 1]!;
          parts.push(
            `<polygon fill="${color}" fill-opacity="0.16" points="${first.x.toFixed(1)},${zeroY.toFixed(1)} ${pointStr} ${last.x.toFixed(1)},${zeroY.toFixed(1)}"/>`,
          );
        }
        parts.push(
          `<polyline fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="${pointStr}"/>`,
        );
        for (const p of coords) {
          parts.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="${color}"/>`);
        }
      }
    });
  } else {
    const seriesCount = Math.max(1, maxSeries.length);
    const groupW = Math.max(8, slotW * 0.72);
    const barW = Math.max(4, (groupW - (seriesCount - 1) * 2) / seriesCount);
    for (let i = 0; i < catCount; i += 1) {
      const groupX = padLeft + i * slotW + (slotW - groupW) / 2;
      maxSeries.forEach((s, sIdx) => {
        const pt = s.values[i];
        if (!pt || pt.state !== "available" || typeof pt.value !== "number" || !Number.isFinite(pt.value)) {
          return;
        }
        const valY = toY(pt.value);
        const rectY = Math.min(zeroY, valY);
        const rectH = Math.max(2, Math.abs(zeroY - valY));
        const bx = groupX + sIdx * (barW + 2);
        const color =
          pt.value < 0 && spec.kind === "waterfall"
            ? "#DC2626"
            : SLIDE_CHART_PALETTE[sIdx % SLIDE_CHART_PALETTE.length]!;
        parts.push(
          `<rect x="${bx.toFixed(1)}" y="${rectY.toFixed(1)}" width="${barW.toFixed(1)}" height="${rectH.toFixed(1)}" rx="2" fill="${color}"/>`,
        );
      });
    }
  }

  for (let i = 0; i < catCount; i += 1) {
    const cx = padLeft + slotW * (i + 0.5);
    const label = escapeSvgXml(truncateChartLabel(rawCategories[i]!, catCount > 6 ? 8 : 12));
    parts.push(
      `<text x="${cx.toFixed(1)}" y="${h - 10}" text-anchor="middle" font-family="'Noto Sans Khmer', 'Kantumruy Pro', Inter, sans-serif" font-size="10" fill="#334155">${label}</text>`,
    );
  }

  parts.push("</svg>");
  return parts.join("");
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getEditableBodyText(slide: PresentationSlide): string {
  const editableTexts = slide.elements.filter(
    (el): el is SlideTextElement => el.type === "text" && !el.locked,
  );
  if (editableTexts.length === 0) return "";
  if (editableTexts.length === 1) return editableTexts[0]!.text;
  // Prefer non-heading secondary text element when a heading + body exist
  return editableTexts[editableTexts.length - 1]!.text;
}

function updateEditableBodyText(slide: PresentationSlide, nextBody: string): SlideElement[] {
  const editableIdxs = slide.elements
    .map((el, idx) => (el.type === "text" && !el.locked ? idx : -1))
    .filter((idx) => idx >= 0);

  const nextElements = slide.elements.map((el) => ({ ...el }));
  if (editableIdxs.length === 0) {
    nextElements.push({
      elementId: `el_body_${Date.now()}`,
      type: "text",
      text: nextBody,
      fontSizePt: 15,
      color: "#1E293B",
      bounds: { xIn: 0.8, yIn: 1.7, wIn: 11.7, hIn: 4.5 },
      zIndex: nextElements.length + 1,
      locked: false,
      altText: "Slide body narrative",
    });
    return nextElements;
  }

  const targetIdx = editableIdxs.length === 1 ? editableIdxs[0]! : editableIdxs[editableIdxs.length - 1]!;
  const target = nextElements[targetIdx];
  if (target && target.type === "text") {
    nextElements[targetIdx] = {
      ...target,
      text: nextBody,
    };
  }
  return nextElements;
}

export function PresentationStudio({
  readOnly,
  effectiveRole,
  apiHeaders,
  onUnauthorized,
  onStatusMessage,
}: PresentationStudioProps) {
  const [summaries, setSummaries] = useState<DeckSummaryItem[]>([]);
  const [deck, setDeck] = useState<StudioPresentation | null>(null);
  const [savedRevision, setSavedRevision] = useState<number>(1);
  const [selectedSlideId, setSelectedSlideId] = useState<string>("");

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isExporting, setIsExporting] = useState<"pptx" | "pdf" | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [showNewForm, setShowNewForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [isCreating, setIsCreating] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const loadDeckById = useCallback(
    async (id: string, signal?: AbortSignal) => {
      const res = await fetch(`/api/presentations/${encodeURIComponent(id)}`, {
        credentials: "include",
        headers: { ...apiHeaders },
        signal,
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        throw new Error(formatApiErrorMessage(res, data, "Failed to load presentation"));
      }
      const loaded = data.presentation as StudioPresentation;
      setDeck(loaded);
      setSavedRevision(loaded.revision);
      setSelectedSlideId(loaded.slides[0]?.slideId ?? "");
      setHasUnsavedChanges(false);
      setConflictMsg(null);
    },
    [apiHeaders, onUnauthorized],
  );

  const loadListAndFirst = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/presentations", {
        credentials: "include",
        headers: { ...apiHeaders },
        signal: controller.signal,
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        throw new Error(formatApiErrorMessage(res, data, "Failed to list presentations"));
      }
      const list = (data.presentations ?? []) as DeckSummaryItem[];
      setSummaries(list);
      if (list[0]) {
        await loadDeckById(list[0].presentationId, controller.signal);
      } else {
        setDeck(null);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setErrorMsg(err instanceof Error ? err.message : "Failed to load Presentation Studio.");
    } finally {
      setIsLoading(false);
    }
  }, [apiHeaders, loadDeckById, onUnauthorized]);

  useEffect(() => {
    void loadListAndFirst();
    return () => abortRef.current?.abort();
  }, [loadListAndFirst]);

  const activeSlide = useMemo(() => {
    if (!deck) return null;
    return deck.slides.find((s) => s.slideId === selectedSlideId) ?? deck.slides[0] ?? null;
  }, [deck, selectedSlideId]);

  const canExport = !readOnly || effectiveRole === "reviewer";

  const updateActiveSlide = (updater: (slide: PresentationSlide) => PresentationSlide) => {
    if (readOnly || !deck || !activeSlide) return;
    setDeck((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        slides: prev.slides.map((s) => (s.slideId === activeSlide.slideId ? updater(s) : s)),
      };
    });
    setHasUnsavedChanges(true);
  };

  const handleAddSlide = () => {
    if (readOnly || !deck) return;
    const nextOrder = deck.slides.length + 1;
    const slideId = `slide_${Date.now()}`;
    const newSlide: PresentationSlide = {
      slideId,
      order: nextOrder,
      layoutId: "priorities",
      title: `Slide ${nextOrder} · ទំព័រទី ${nextOrder}`,
      speakerNotes: "",
      readingOrder: [`el_h_${slideId}`, `el_b_${slideId}`],
      sourceRefs: [],
      elements: [
        {
          elementId: `el_h_${slideId}`,
          type: "text",
          text: `Slide ${nextOrder} · Executive Note`,
          fontSizePt: 22,
          bold: true,
          color: deck.theme.primaryColor,
          bounds: { xIn: 0.7, yIn: 0.5, wIn: 11.8, hIn: 0.7 },
          zIndex: 1,
          locked: false,
          altText: "Slide heading",
        },
        {
          elementId: `el_b_${slideId}`,
          type: "text",
          text: "• Key highlight 1\n• Key highlight 2",
          fontSizePt: 15,
          color: deck.theme.textColor,
          bounds: { xIn: 0.8, yIn: 1.6, wIn: 11.7, hIn: 4.5 },
          zIndex: 2,
          locked: false,
          altText: "Slide bullets",
        },
      ],
    };
    setDeck((prev) => (prev ? { ...prev, slides: [...prev.slides, newSlide] } : prev));
    setSelectedSlideId(slideId);
    setHasUnsavedChanges(true);
  };

  const handleMoveSlide = (slideId: string, direction: -1 | 1) => {
    if (readOnly || !deck) return;
    const idx = deck.slides.findIndex((s) => s.slideId === slideId);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= deck.slides.length) return;
    const nextSlides = [...deck.slides];
    const [moved] = nextSlides.splice(idx, 1);
    nextSlides.splice(targetIdx, 0, moved!);
    const reindexed = nextSlides.map((s, i) => ({ ...s, order: i + 1 }));
    setDeck({ ...deck, slides: reindexed });
    setHasUnsavedChanges(true);
  };

  const handleDeleteSlide = (slideId: string) => {
    if (readOnly || !deck || deck.slides.length <= 1) return;
    const filtered = deck.slides
      .filter((s) => s.slideId !== slideId)
      .map((s, i) => ({ ...s, order: i + 1 }));
    setDeck({ ...deck, slides: filtered });
    if (selectedSlideId === slideId) {
      setSelectedSlideId(filtered[0]?.slideId ?? "");
    }
    setHasUnsavedChanges(true);
  };

  const handleSave = async () => {
    if (readOnly || !deck || isSaving) return;
    setIsSaving(true);
    setErrorMsg(null);
    setConflictMsg(null);
    try {
      const res = await fetch(`/api/presentations/${encodeURIComponent(deck.presentationId)}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          expectedRevision: savedRevision,
          title: deck.title,
          language: deck.language,
          scopeLabel: deck.scopeLabel,
          theme: deck.theme,
          slides: deck.slides,
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (res.status === 409) {
        setConflictMsg(String(data.error ?? "Presentation revision conflict. Reload latest revision."));
        return;
      }
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to save presentation"));
        return;
      }
      const updated = data.presentation as StudioPresentation;
      setDeck(updated);
      setSavedRevision(updated.revision);
      setHasUnsavedChanges(false);
      setSummaries((prev) =>
        prev.map((s) =>
          s.presentationId === updated.presentationId
            ? {
                ...s,
                title: updated.title,
                revision: updated.revision,
                slideCount: updated.slides.length,
                themeId: updated.theme.themeId,
              }
            : s,
        ),
      );
      setNoticeMsg(`Saved '${updated.title}' (Rev ${updated.revision}).`);
      onStatusMessage?.(`Saved presentation Rev ${updated.revision}.`);
    } catch {
      setErrorMsg("Network error while saving presentation.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleExport = async (kind: "pptx" | "pdf") => {
    if (!canExport || !deck || isExporting) return;
    setIsExporting(kind);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/presentations/${encodeURIComponent(deck.presentationId)}/export/${kind}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({}),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      if (!res.ok) {
        const data = await safeReadJson(res);
        setErrorMsg(formatApiErrorMessage(res, data, `Failed to export ${kind.toUpperCase()}`));
        return;
      }
      const buf = await res.arrayBuffer();
      const mime =
        kind === "pptx"
          ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
          : "application/pdf";
      triggerBrowserDownload(new Blob([buf], { type: mime }), `${deck.presentationId}.${kind}`);
      setNoticeMsg(`${kind.toUpperCase()} export ready.`);
    } catch {
      setErrorMsg(`${kind.toUpperCase()} export failed.`);
    } finally {
      setIsExporting(null);
    }
  };

  const handleCreateDeck = async () => {
    if (readOnly || !newTitle.trim() || isCreating) return;
    setIsCreating(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/presentations", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({ title: newTitle.trim(), language: "bilingual" }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to create presentation"));
        return;
      }
      const created = data.presentation as StudioPresentation;
      setSummaries((prev) => [
        {
          presentationId: created.presentationId,
          title: created.title,
          language: created.language,
          revision: created.revision,
          status: created.status,
          slideCount: created.slides.length,
          themeId: created.theme.themeId,
        },
        ...prev,
      ]);
      setDeck(created);
      setSavedRevision(created.revision);
      setSelectedSlideId(created.slides[0]?.slideId ?? "");
      setNewTitle("");
      setShowNewForm(false);
      setHasUnsavedChanges(false);
    } catch {
      setErrorMsg("Unable to create presentation.");
    } finally {
      setIsCreating(false);
    }
  };

  if (isLoading) {
    return (
      <div className="preview-card studio-panel-shell" role="status">
        <strong>Loading Presentation Studio...</strong>
        <span className="muted-text">Loading slide decks, corporate themes, and linked metrics.</span>
      </div>
    );
  }

  return (
    <section className="studio-workspace-card" aria-label="Presentation Studio">
      <div className="studio-header-bar">
        <div className="row-actions wrap">
          <h2 className="section-heading">Presentation Studio</h2>
          <span className="badge badge-ok">Live API · Native PPTX</span>
          {readOnly && <span className="badge badge-readonly">Read-Only ({effectiveRole})</span>}
        </div>
        <div className="row-actions wrap">
          <select
            className="select-control"
            aria-label="Select presentation"
            value={deck?.presentationId ?? ""}
            onChange={(e) => {
              if (e.target.value) void loadDeckById(e.target.value);
            }}
          >
            {summaries.map((s) => (
              <option key={s.presentationId} value={s.presentationId}>
                {s.title} ({s.slideCount} slides · Rev {s.revision})
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-compact"
            disabled={readOnly}
            onClick={() => setShowNewForm((v) => !v)}
          >
            + New Deck
          </button>
        </div>
      </div>

      {showNewForm && (
        <div className="preview-card">
          <div className="row-actions wrap">
            <input
              type="text"
              className="input-field input-compact"
              aria-label="New deck title"
              placeholder="Presentation title..."
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
            />
            <button
              type="button"
              className="btn primary btn-compact"
              disabled={readOnly || isCreating || !newTitle.trim()}
              onClick={() => void handleCreateDeck()}
            >
              {isCreating ? "Creating..." : "Create"}
            </button>
          </div>
        </div>
      )}

      {readOnly && (
        <div className="notice-readonly" role="status">
          <strong>Read-Only Role ({effectiveRole}):</strong>{" "}
          {effectiveRole === "reviewer"
            ? "Slide editing, reordering, and saving are disabled. PPTX/PDF export remains enabled."
            : "Slide editing, reordering, saving, and PPTX/PDF export are disabled."}
        </div>
      )}

      {errorMsg && (
        <div className="banner-error" role="alert">
          {errorMsg}
        </div>
      )}

      {conflictMsg && (
        <div className="banner-conflict banner-bar" role="alert">
          <span>
            <strong>Revision Conflict (409):</strong> {conflictMsg}
          </span>
          {deck && (
            <button
              type="button"
              className="btn primary btn-compact"
              onClick={() => void loadDeckById(deck.presentationId)}
            >
              Reload Latest
            </button>
          )}
        </div>
      )}

      {noticeMsg && (
        <div className="preview-card" role="status">
          <span>{noticeMsg}</span>
        </div>
      )}

      {deck && activeSlide ? (
        <>
          <div className="doc-meta-bar presentation-meta-bar">
            <input
              type="text"
              className="input-field input-compact"
              aria-label="Presentation title"
              disabled={readOnly}
              value={deck.title}
              onChange={(e) => {
                const title = e.target.value;
                setDeck((prev) => (prev ? { ...prev, title } : prev));
                setHasUnsavedChanges(true);
              }}
            />
            <select
              className="select-control"
              aria-label="Presentation theme"
              disabled={readOnly}
              value={deck.theme.themeId}
              onChange={(e) => {
                const chosen = PRESENTATION_THEME_OPTIONS.find((t) => t.themeId === e.target.value);
                if (!chosen) return;
                setDeck((prev) => (prev ? { ...prev, theme: { ...chosen } } : prev));
                setHasUnsavedChanges(true);
              }}
            >
              {PRESENTATION_THEME_OPTIONS.map((t) => (
                <option key={t.themeId} value={t.themeId}>
                  {t.name}
                </option>
              ))}
            </select>
            <span className="meta-caption">
              Rev {savedRevision} · {deck.slides.length} slide(s)
            </span>
            <button
              type="button"
              className="btn primary btn-compact"
              disabled={readOnly || isSaving || !hasUnsavedChanges}
              onClick={() => void handleSave()}
            >
              {isSaving ? "Saving..." : `Save${hasUnsavedChanges ? " *" : ""}`}
            </button>
            <button
              type="button"
              className="btn btn-compact"
              disabled={!canExport || isExporting !== null}
              title={canExport ? "Export deck as PPTX" : "Read-only role lacks export permission."}
              onClick={() => void handleExport("pptx")}
            >
              {isExporting === "pptx" ? "Exporting..." : "Export PPTX"}
            </button>
            <button
              type="button"
              className="btn btn-compact"
              disabled={!canExport || isExporting !== null}
              title={canExport ? "Export deck as PDF" : "Read-only role lacks export permission."}
              onClick={() => void handleExport("pdf")}
            >
              {isExporting === "pdf" ? "Exporting..." : "Export PDF"}
            </button>
          </div>

          <div className="presentation-studio-grid">
            <aside className="presentation-filmstrip" aria-label="Slide filmstrip">
              <div className="panel-header-row">
                <strong className="sidebar-title">Slides ({deck.slides.length})</strong>
                <button
                  type="button"
                  className="btn btn-compact"
                  disabled={readOnly}
                  onClick={handleAddSlide}
                >
                  + Slide
                </button>
              </div>
              <div className="presentation-thumb-list">
                {deck.slides.map((slide, idx) => {
                  const isActive = slide.slideId === activeSlide.slideId;
                  return (
                    <div
                      key={slide.slideId}
                      className={`presentation-thumb-card ${isActive ? "is-selected" : ""}`}
                    >
                      <button
                        type="button"
                        className="presentation-thumb-btn"
                        aria-current={isActive ? "true" : undefined}
                        onClick={() => setSelectedSlideId(slide.slideId)}
                      >
                        <span className="meta-caption">
                          #{idx + 1} · {SLIDE_LAYOUT_LABELS[slide.layoutId]}
                        </span>
                        <span className="strong-text">{slide.title || "Untitled Slide"}</span>
                      </button>
                      <div className="row-actions-tight">
                        <button
                          type="button"
                          className="btn btn-compact"
                          aria-label={`Move slide ${idx + 1} up`}
                          disabled={readOnly || idx === 0}
                          onClick={() => handleMoveSlide(slide.slideId, -1)}
                        >
                          Up
                        </button>
                        <button
                          type="button"
                          className="btn btn-compact"
                          aria-label={`Move slide ${idx + 1} down`}
                          disabled={readOnly || idx === deck.slides.length - 1}
                          onClick={() => handleMoveSlide(slide.slideId, 1)}
                        >
                          Down
                        </button>
                        <button
                          type="button"
                          className="btn btn-compact"
                          aria-label={`Delete slide ${idx + 1}`}
                          disabled={readOnly || deck.slides.length <= 1}
                          onClick={() => handleDeleteSlide(slide.slideId)}
                        >
                          Del
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </aside>

            <div className="presentation-slide-editor">
              <div
                className={`presentation-slide-stage ${
                  deck.theme.themeId === "theme_corporate_slate"
                    ? "theme-corporate-slate"
                    : "theme-corporate-navy"
                }`}
              >
                <div className="panel-header-row">
                  <span className="badge badge-neutral">
                    Slide {activeSlide.order} · {SLIDE_LAYOUT_LABELS[activeSlide.layoutId]}
                  </span>
                  <span className="meta-caption">
                    {deck.theme.name} · {deck.scopeLabel}
                  </span>
                </div>
                <h3 className="presentation-stage-title">{activeSlide.title}</h3>
                <div className="presentation-stage-elements">
                  {activeSlide.elements.map((el) => {
                    if (el.type === "text") {
                      return (
                        <p key={el.elementId} className="presentation-stage-text">
                          {el.text}
                        </p>
                      );
                    }
                    if (el.type === "metric") {
                      return (
                        <div key={el.elementId} className="kpi-mini-card">
                          <span className="meta-caption">{el.labelEn}</span>
                          <strong>{el.metricRef.cachedFormattedValue}</strong>
                          <span className="meta-caption">{el.metricRef.reportingPeriod}</span>
                        </div>
                      );
                    }
                    if (el.type === "chart") {
                      return (
                        <div key={el.elementId} className="preview-card">
                          <strong>Chart: {el.chartSpec.titleEn}</strong>
                          <img
                            src={svgToDataUri(buildSlideChartPreviewSvg(el.chartSpec))}
                            alt={el.altText || el.chartSpec.altSummaryEn || el.chartSpec.titleEn}
                            className="presentation-stage-chart-img"
                          />
                          <span className="meta-caption">
                            {el.chartSpec.kind} · Categories: {el.chartSpec.categories.join(", ")}
                          </span>
                        </div>
                      );
                    }
                    if (el.type === "shape") {
                      const hexRegex = /^#[0-9a-fA-F]{3,8}$/;
                      const borderColor =
                        el.borderColor && hexRegex.test(el.borderColor)
                          ? el.borderColor
                          : hexRegex.test(el.fillColor)
                            ? el.fillColor
                            : undefined;
                      return (
                        <div
                          key={el.elementId}
                          className="preview-card presentation-stage-shape"
                          data-shape-kind={el.shapeKind}
                          style={borderColor ? { borderColor } : undefined}
                        >
                          <strong>{el.labelText || el.altText || "Shape"}</strong>
                          <span className="meta-caption">{el.shapeKind}</span>
                        </div>
                      );
                    }
                    if (el.type === "connector") {
                      return (
                        <div
                          key={el.elementId}
                          className="presentation-stage-connector"
                          role="separator"
                          aria-label={el.altText || "Slide connector"}
                        />
                      );
                    }
                    if (el.type === "image") {
                      const isSafeImageUri =
                        /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(
                          el.dataUriBase64,
                        );
                      if (!isSafeImageUri) {
                        return (
                          <div key={el.elementId} className="preview-card">
                            <span className="meta-caption">
                              Image unavailable ({el.altText || "Unsupported image source"})
                            </span>
                          </div>
                        );
                      }
                      return (
                        <figure key={el.elementId} className="preview-card">
                          <img
                            src={el.dataUriBase64}
                            alt={el.altText || "Slide image"}
                            className="presentation-stage-image"
                          />
                          {el.altText ? (
                            <figcaption className="meta-caption">{el.altText}</figcaption>
                          ) : null}
                        </figure>
                      );
                    }
                    if (el.type === "table") {
                      return (
                        <div key={el.elementId} className="bi-table-wrap">
                          <table className="bi-data-table">
                            <thead>
                              <tr>
                                {el.headers.map((h) => (
                                  <th key={h} scope="col">
                                    {h}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {el.rows.map((row, rIdx) => (
                                <tr key={rIdx}>
                                  {row.map((cell, cIdx) => (
                                    <td key={cIdx}>{cell}</td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      );
                    }
                    return null;
                  })}
                </div>
              </div>

              <div className="preview-card presentation-inspector">
                <div className="panel-grid-2">
                  <label className="field-label">
                    Slide Title
                    <input
                      type="text"
                      className="input-field input-compact"
                      disabled={readOnly}
                      value={activeSlide.title}
                      onChange={(e) =>
                        updateActiveSlide((s) => ({ ...s, title: e.target.value }))
                      }
                    />
                  </label>
                  <label className="field-label">
                    Slide Layout
                    <select
                      className="select-control"
                      disabled={readOnly}
                      value={activeSlide.layoutId}
                      onChange={(e) =>
                        updateActiveSlide((s) => ({
                          ...s,
                          layoutId: e.target.value as PresentationSlide["layoutId"],
                        }))
                      }
                    >
                      {(Object.keys(SLIDE_LAYOUT_LABELS) as PresentationSlide["layoutId"][]).map((lid) => (
                        <option key={lid} value={lid}>
                          {SLIDE_LAYOUT_LABELS[lid]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <label className="field-label">
                  Slide Text / Bullets
                  <textarea
                    rows={4}
                    className="input-field command-textarea"
                    disabled={readOnly}
                    value={getEditableBodyText(activeSlide)}
                    onChange={(e) =>
                      updateActiveSlide((s) => ({
                        ...s,
                        elements: updateEditableBodyText(s, e.target.value),
                      }))
                    }
                  />
                </label>

                <label className="field-label">
                  Speaker Notes
                  <textarea
                    rows={2}
                    className="input-field command-textarea"
                    disabled={readOnly}
                    value={activeSlide.speakerNotes}
                    onChange={(e) =>
                      updateActiveSlide((s) => ({ ...s, speakerNotes: e.target.value }))
                    }
                  />
                </label>
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="preview-card">
          <span>No presentations found. Click + New Deck to create one.</span>
        </div>
      )}
    </section>
  );
}
