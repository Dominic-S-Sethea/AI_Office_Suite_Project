import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type {
  SpreadsheetCellRecord,
  SpreadsheetOperationProposal,
  SpreadsheetWorkbook,
  SpreadsheetWorksheet,
  WorkspaceRole,
} from "@ai-office-suite/shared-contracts";
import { formatApiErrorMessage, safeReadJson } from "../lib/apiClient.ts";
import { handleTabListKeyDown, isImeComposing } from "../lib/tabListKeyboard.ts";

export interface SpreadsheetCellSelection {
  sheetName: string;
  address: string;
  row: number;
  col: number;
}

export interface SpreadsheetGridAdapterRenderProps {
  sheet: SpreadsheetWorksheet;
  selectedCell: SpreadsheetCellSelection;
  readOnly: boolean;
  onSelectCell: (selection: SpreadsheetCellSelection) => void;
  onCellChange: (address: string, rawInput: string) => void;
}

export interface SpreadsheetGridAdapter {
  id: string;
  label: string;
  render: (props: SpreadsheetGridAdapterRenderProps) => ReactNode;
}

export interface SpreadsheetStudioProps {
  readOnly: boolean;
  effectiveRole: WorkspaceRole;
  apiHeaders: Record<string, string>;
  gridAdapter?: SpreadsheetGridAdapter;
  onUnauthorized?: () => void;
  onStatusMessage?: (message: string) => void;
}

interface WorkbookSummaryItem {
  workbookId: string;
  title: string;
  revision: number;
  sheetCount: number;
}

function colIndexToLetters(idx: number): string {
  let n = idx;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out || "A";
}

function colLettersToIndex(col: string): number {
  let idx = 0;
  for (const ch of col.toUpperCase()) {
    idx = idx * 26 + (ch.charCodeAt(0) - 64);
  }
  return idx;
}

function parseCellRefSimple(addr: string): { col: number; row: number } | null {
  const m = addr.match(/^([A-Za-z]{1,3})(\d+)$/);
  if (!m) return null;
  return { col: colLettersToIndex(m[1]!), row: Number(m[2]!) };
}

function formatCellDisplay(cell: SpreadsheetCellRecord | undefined): string {
  if (!cell) return "";
  if (cell.formula) {
    const ev = cell.evaluatedValue;
    if (ev && typeof ev === "object" && "error" in ev) {
      return ev.error;
    }
    if (typeof ev === "number") {
      if (cell.numberFormat?.includes("%")) {
        return `${(ev * 100).toFixed(2)}%`;
      }
      if (cell.currency === "USD" || cell.numberFormat?.includes("$")) {
        return `$${ev.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      }
      return String(ev);
    }
    return ev === undefined || ev === null ? cell.formula : String(ev);
  }
  if (typeof cell.value === "number") {
    if (cell.numberFormat?.includes("%")) {
      return `${(cell.value * 100).toFixed(2)}%`;
    }
    if (cell.currency === "USD" || cell.numberFormat?.includes("$")) {
      return `$${cell.value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    return String(cell.value);
  }
  return cell.value === null || cell.value === undefined ? "" : String(cell.value);
}

function getRawInputValue(cell: SpreadsheetCellRecord | undefined): string {
  if (!cell) return "";
  if (cell.formula) return cell.formula;
  return cell.value === null || cell.value === undefined ? "" : String(cell.value);
}

function parseUserCellInput(raw: string, existing?: SpreadsheetCellRecord): SpreadsheetCellRecord {
  const trimmed = raw.trim();
  if (trimmed.startsWith("=")) {
    return {
      ...existing,
      value: null,
      formula: trimmed,
    };
  }
  if (trimmed === "") {
    return {
      ...existing,
      value: null,
      formula: undefined,
      evaluatedValue: undefined,
    };
  }
  const preserveLeadingZeroText =
    existing?.numberFormat === "@" || (/^0\d+$/.test(trimmed) && !trimmed.includes("."));
  if (!preserveLeadingZeroText && /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) {
      return {
        ...existing,
        value: n,
        formula: undefined,
        evaluatedValue: undefined,
      };
    }
  }
  if (/^(true|false)$/i.test(trimmed)) {
    return {
      ...existing,
      value: trimmed.toLowerCase() === "true",
      formula: undefined,
      evaluatedValue: undefined,
    };
  }
  return {
    ...existing,
    value: raw,
    formula: undefined,
    evaluatedValue: undefined,
  };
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

function DefaultLedgerGrid({
  sheet,
  selectedCell,
  readOnly,
  onSelectCell,
  onCellChange,
}: SpreadsheetGridAdapterRenderProps) {
  const cellInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const { maxRow, maxCol } = useMemo(() => {
    let rMax = 8;
    let cMax = 6;
    for (const addr of Object.keys(sheet.cells)) {
      const parsed = parseCellRefSimple(addr);
      if (parsed) {
        rMax = Math.max(rMax, parsed.row + 1);
        cMax = Math.max(cMax, parsed.col + 1);
      }
    }
    return { maxRow: Math.min(40, rMax), maxCol: Math.min(20, cMax) };
  }, [sheet.cells]);

  const rows = useMemo(() => Array.from({ length: maxRow }, (_, i) => i + 1), [maxRow]);
  const cols = useMemo(() => Array.from({ length: maxCol }, (_, i) => i + 1), [maxCol]);

  const handleCellKeyDown = (e: KeyboardEvent<HTMLInputElement>, r: number, c: number) => {
    let nextR = r;
    let nextC = c;
    if (e.key === "Enter") {
      if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      if (isImeComposing(e) || e.repeat) return;
      nextR = Math.min(maxRow, r + 1);
    } else if (e.key === "ArrowDown") {
      nextR = Math.min(maxRow, r + 1);
    } else if (e.key === "ArrowUp") {
      nextR = Math.max(1, r - 1);
    } else {
      return;
    }
    if (nextR !== r || nextC !== c) {
      e.preventDefault();
      const addr = `${colIndexToLetters(nextC)}${nextR}`;
      onSelectCell({ sheetName: sheet.name, address: addr, row: nextR, col: nextC });
      cellInputRefs.current[addr]?.focus();
    }
  };

  return (
    <div className="spreadsheet-grid-wrap" role="region" aria-label={`Worksheet grid ${sheet.name}`}>
      <table className="spreadsheet-grid-table">
        <thead>
          <tr>
            <th scope="col" className="spreadsheet-corner-cell" aria-label="Row header" />
            {cols.map((c) => {
              const letter = colIndexToLetters(c);
              return (
                <th
                  key={letter}
                  scope="col"
                  className={`spreadsheet-col-header ${selectedCell.col === c ? "is-active-header" : ""}`}
                >
                  {letter}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r}>
              <th
                scope="row"
                className={`spreadsheet-row-header ${selectedCell.row === r ? "is-active-header" : ""}`}
              >
                {r}
              </th>
              {cols.map((c) => {
                const addr = `${colIndexToLetters(c)}${r}`;
                const cell = sheet.cells[addr];
                const isSelected = selectedCell.sheetName === sheet.name && selectedCell.address === addr;
                const isProtected = Boolean(cell?.protected);
                const isError =
                  Boolean(cell?.evaluatedValue && typeof cell.evaluatedValue === "object" && "error" in cell.evaluatedValue);
                const displayVal = isSelected ? getRawInputValue(cell) : formatCellDisplay(cell);

                return (
                  <td
                    key={addr}
                    className={`spreadsheet-cell-td ${isSelected ? "is-selected" : ""} ${isProtected ? "is-protected" : ""} ${isError ? "is-error" : ""}`}
                  >
                    <input
                      ref={(node) => {
                        cellInputRefs.current[addr] = node;
                      }}
                      type="text"
                      className="spreadsheet-cell-input"
                      aria-label={`Cell ${addr}`}
                      value={displayVal}
                      readOnly={readOnly || isProtected}
                      title={
                        readOnly
                          ? "Read-only role cannot edit spreadsheet cells."
                          : isProtected
                            ? `Protected formula cell (${cell?.formula ?? ""})`
                            : cell?.formula
                              ? `Formula: ${cell.formula}`
                              : addr
                      }
                      onFocus={() => onSelectCell({ sheetName: sheet.name, address: addr, row: r, col: c })}
                      onChange={(e) => onCellChange(addr, e.target.value)}
                      onKeyDown={(e) => handleCellKeyDown(e, r, c)}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const DEFAULT_GRID_ADAPTER: SpreadsheetGridAdapter = {
  id: "audited-ledger-grid",
  label: "Audited Ledger Grid",
  render: (props) => <DefaultLedgerGrid {...props} />,
};

export function SpreadsheetStudio({
  readOnly,
  effectiveRole,
  apiHeaders,
  gridAdapter = DEFAULT_GRID_ADAPTER,
  onUnauthorized,
  onStatusMessage,
}: SpreadsheetStudioProps) {
  const [summaries, setSummaries] = useState<WorkbookSummaryItem[]>([]);
  const [workbook, setWorkbook] = useState<SpreadsheetWorkbook | null>(null);
  const [savedRevision, setSavedRevision] = useState<number>(1);
  const [activeSheetName, setActiveSheetName] = useState<string>("");
  const [selectedCell, setSelectedCell] = useState<SpreadsheetCellSelection>({
    sheetName: "",
    address: "A1",
    row: 1,
    col: 1,
  });

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [isExporting, setIsExporting] = useState<"csv" | "xlsx" | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [newTitle, setNewTitle] = useState("");
  const [showNewForm, setShowNewForm] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  const [aiRange, setAiRange] = useState("B2:B4");
  const [aiCommand, setAiCommand] = useState("");
  const [aiLanguage, setAiLanguage] = useState<"en" | "km">("en");
  const [isPlanningAi, setIsPlanningAi] = useState(false);
  const [isApplyingAi, setIsApplyingAi] = useState(false);
  const [aiProposal, setAiProposal] = useState<SpreadsheetOperationProposal | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const loadWorkbookById = useCallback(
    async (id: string, signal?: AbortSignal) => {
      const res = await fetch(`/api/spreadsheets/${encodeURIComponent(id)}`, {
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
        throw new Error(formatApiErrorMessage(res, data, "Failed to load spreadsheet"));
      }
      const loaded = data.spreadsheet as SpreadsheetWorkbook;
      setWorkbook(loaded);
      setSavedRevision(loaded.revision);
      const firstSheet = loaded.sheets[0]?.name ?? "";
      setActiveSheetName(firstSheet);
      setSelectedCell({ sheetName: firstSheet, address: "A1", row: 1, col: 1 });
      setHasUnsavedChanges(false);
      setConflictMsg(null);
      setAiProposal(null);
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
      const res = await fetch("/api/spreadsheets", {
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
        throw new Error(formatApiErrorMessage(res, data, "Failed to list spreadsheets"));
      }
      const list = (data.spreadsheets ?? []) as WorkbookSummaryItem[];
      setSummaries(list);
      if (list[0]) {
        await loadWorkbookById(list[0].workbookId, controller.signal);
      } else {
        setWorkbook(null);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setErrorMsg(err instanceof Error ? err.message : "Failed to load Spreadsheet Studio.");
    } finally {
      setIsLoading(false);
    }
  }, [apiHeaders, loadWorkbookById, onUnauthorized]);

  useEffect(() => {
    void loadListAndFirst();
    return () => abortRef.current?.abort();
  }, [loadListAndFirst]);

  const activeSheet = useMemo(() => {
    if (!workbook) return null;
    return workbook.sheets.find((s) => s.name === activeSheetName) ?? workbook.sheets[0] ?? null;
  }, [workbook, activeSheetName]);

  const selectedCellRecord = activeSheet?.cells[selectedCell.address];
  const formulaBarValue = getRawInputValue(selectedCellRecord);
  const canExport = !readOnly || effectiveRole === "reviewer";

  const handleCellChange = useCallback(
    (address: string, rawInput: string) => {
      if (readOnly || !workbook || !activeSheet) return;
      const existing = activeSheet.cells[address];
      if (existing?.protected) return;
      const nextCell = parseUserCellInput(rawInput, existing);
      setWorkbook((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          sheets: prev.sheets.map((s) =>
            s.name === activeSheet.name
              ? {
                  ...s,
                  cells: {
                    ...s.cells,
                    [address]: nextCell,
                  },
                }
              : s,
          ),
        };
      });
      setHasUnsavedChanges(true);
    },
    [activeSheet, readOnly, workbook],
  );

  const handleSave = async () => {
    if (readOnly || !workbook || isSaving) return;
    setIsSaving(true);
    setErrorMsg(null);
    setConflictMsg(null);
    try {
      const res = await fetch(`/api/spreadsheets/${encodeURIComponent(workbook.workbookId)}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          expectedRevision: savedRevision,
          title: workbook.title,
          dateSystem: workbook.dateSystem,
          sheets: workbook.sheets,
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (res.status === 409) {
        setConflictMsg(String(data.error ?? "Workbook revision conflict detected. Reload latest revision."));
        return;
      }
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to save spreadsheet"));
        return;
      }
      const updated = data.spreadsheet as SpreadsheetWorkbook;
      setWorkbook(updated);
      setSavedRevision(updated.revision);
      setHasUnsavedChanges(false);
      setSummaries((prev) =>
        prev.map((item) =>
          item.workbookId === updated.workbookId
            ? { ...item, title: updated.title, revision: updated.revision, sheetCount: updated.sheets.length }
            : item,
        ),
      );
      setNoticeMsg(`Saved '${updated.title}' (Rev ${updated.revision}).`);
      onStatusMessage?.(`Saved spreadsheet Rev ${updated.revision}.`);
    } catch {
      setErrorMsg("Network error while saving spreadsheet.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleEvaluate = async () => {
    if (!workbook || isEvaluating) return;
    setIsEvaluating(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/spreadsheets/${encodeURIComponent(workbook.workbookId)}/evaluate`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({ sheets: workbook.sheets }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Formula evaluation failed"));
        return;
      }
      const evaluated = data.spreadsheet as SpreadsheetWorkbook;
      setWorkbook(evaluated);
      const cycles = Array.isArray(data.cyclesDetected) ? data.cyclesDetected.length : 0;
      const unsup = Array.isArray(data.unsupportedCells) ? data.unsupportedCells.length : 0;
      setNoticeMsg(
        cycles > 0 || unsup > 0
          ? `Evaluated with ${cycles} cycle(s) and ${unsup} unsupported formula(s).`
          : "All workbook formulas evaluated deterministically.",
      );
    } catch {
      setErrorMsg("Unable to evaluate formulas.");
    } finally {
      setIsEvaluating(false);
    }
  };

  const handleExportCsv = async () => {
    if (!canExport || !workbook || !activeSheet || isExporting) return;
    setIsExporting("csv");
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/spreadsheets/${encodeURIComponent(workbook.workbookId)}/export/csv`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({ sheetName: activeSheet.name }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      if (!res.ok) {
        const data = await safeReadJson(res);
        setErrorMsg(formatApiErrorMessage(res, data, "CSV export failed"));
        return;
      }
      const neutralizedCount = Number(res.headers.get("X-Neutralized-Formula-Cells") ?? "0");
      const csvText = await res.text();
      triggerBrowserDownload(new Blob([csvText], { type: "text/csv;charset=utf-8" }), `${workbook.workbookId}.csv`);
      setNoticeMsg(
        neutralizedCount > 0
          ? `CSV exported safely (${neutralizedCount} formula-trigger cell(s) neutralized per OWASP defense).`
          : "CSV exported safely.",
      );
    } catch {
      setErrorMsg("CSV export request failed.");
    } finally {
      setIsExporting(null);
    }
  };

  const handleExportXlsx = async () => {
    if (!canExport || !workbook || isExporting) return;
    setIsExporting("xlsx");
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/spreadsheets/${encodeURIComponent(workbook.workbookId)}/export/xlsx`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      if (!res.ok) {
        const data = await safeReadJson(res);
        setErrorMsg(formatApiErrorMessage(res, data, "XLSX export failed"));
        return;
      }
      const buf = await res.arrayBuffer();
      triggerBrowserDownload(
        new Blob([buf], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }),
        `${workbook.workbookId}.xlsx`,
      );
      setNoticeMsg("XLSX workbook exported.");
    } catch {
      setErrorMsg("XLSX export request failed.");
    } finally {
      setIsExporting(null);
    }
  };

  const handleCreateWorkbook = async () => {
    if (readOnly || !newTitle.trim() || isCreating) return;
    setIsCreating(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/spreadsheets", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({ title: newTitle.trim() }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to create spreadsheet"));
        return;
      }
      const created = data.spreadsheet as SpreadsheetWorkbook;
      setSummaries((prev) => [
        {
          workbookId: created.workbookId,
          title: created.title,
          revision: created.revision,
          sheetCount: created.sheets.length,
        },
        ...prev,
      ]);
      setWorkbook(created);
      setSavedRevision(created.revision);
      setActiveSheetName(created.sheets[0]?.name ?? "Sheet1");
      setNewTitle("");
      setShowNewForm(false);
      setHasUnsavedChanges(false);
    } catch {
      setErrorMsg("Unable to create spreadsheet.");
    } finally {
      setIsCreating(false);
    }
  };

  const handleAddSheet = () => {
    if (readOnly || !workbook) return;
    const nextName = `Sheet${workbook.sheets.length + 1}`;
    setWorkbook((prev) =>
      prev
        ? {
            ...prev,
            sheets: [
              ...prev.sheets,
              { sheetId: `sh_${Date.now()}`, name: nextName, cells: {} },
            ],
          }
        : prev,
    );
    setActiveSheetName(nextName);
    setSelectedCell({ sheetName: nextName, address: "A1", row: 1, col: 1 });
    setHasUnsavedChanges(true);
  };

  const handlePlanAi = async () => {
    if (readOnly || !workbook || !activeSheet || !aiCommand.trim() || isPlanningAi) return;
    setIsPlanningAi(true);
    setErrorMsg(null);
    setAiProposal(null);
    try {
      const res = await fetch(`/api/spreadsheets/${encodeURIComponent(workbook.workbookId)}/ai/plan`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          sheetName: activeSheet.name,
          targetRange: aiRange.trim() || selectedCell.address,
          command: aiCommand.trim(),
          inputLanguage: aiLanguage,
          source: "typed_ai",
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Spreadsheet AI plan failed"));
        return;
      }
      setAiProposal(data.proposal as SpreadsheetOperationProposal);
    } catch {
      setErrorMsg("Unable to plan spreadsheet AI command.");
    } finally {
      setIsPlanningAi(false);
    }
  };

  const handleApplyAi = async () => {
    if (readOnly || !workbook || !aiProposal || isApplyingAi) return;
    setIsApplyingAi(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/spreadsheets/${encodeURIComponent(workbook.workbookId)}/ai/apply`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          proposal: aiProposal,
          approved: true,
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (res.status === 409) {
        setConflictMsg(String(data.error ?? "Revision conflict applying AI proposal."));
        return;
      }
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to apply spreadsheet AI proposal"));
        return;
      }
      const updated = data.spreadsheet as SpreadsheetWorkbook;
      setWorkbook(updated);
      setSavedRevision(updated.revision);
      setHasUnsavedChanges(false);
      setAiProposal(null);
      setAiCommand("");
      setNoticeMsg(`Applied AI proposal '${aiProposal.action}' (Rev ${updated.revision}).`);
    } catch {
      setErrorMsg("Unable to apply spreadsheet AI proposal.");
    } finally {
      setIsApplyingAi(false);
    }
  };

  if (isLoading) {
    return (
      <div className="preview-card studio-panel-shell" role="status">
        <strong>Loading Spreadsheet Studio...</strong>
        <span className="muted-text">Fetching tenant workbooks and calculation metadata.</span>
      </div>
    );
  }

  return (
    <section className="studio-workspace-card" aria-label="Spreadsheet Studio">
      <div className="studio-header-bar">
        <div className="row-actions wrap">
          <h2 className="section-heading">Spreadsheet Studio</h2>
          <span className="badge badge-ok">Live API · {gridAdapter.label}</span>
          {readOnly && <span className="badge badge-readonly">Read-Only ({effectiveRole})</span>}
        </div>
        <div className="row-actions wrap">
          <select
            className="select-control"
            aria-label="Select workbook"
            value={workbook?.workbookId ?? ""}
            onChange={(e) => {
              if (e.target.value) void loadWorkbookById(e.target.value);
            }}
          >
            {summaries.map((s) => (
              <option key={s.workbookId} value={s.workbookId}>
                {s.title} (Rev {s.revision})
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-compact"
            disabled={readOnly}
            title={readOnly ? "Read-only roles cannot create workbooks." : "Create a new workbook"}
            onClick={() => setShowNewForm((v) => !v)}
          >
            + New Workbook
          </button>
        </div>
      </div>

      {showNewForm && (
        <div className="preview-card">
          <div className="row-actions wrap">
            <input
              type="text"
              className="input-field input-compact"
              aria-label="New workbook title"
              placeholder="Workbook title (EN / ខ្មែរ)..."
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
            />
            <button
              type="button"
              className="btn primary btn-compact"
              disabled={readOnly || isCreating || !newTitle.trim()}
              onClick={() => void handleCreateWorkbook()}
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
            ? "Cell edits, saves, and AI mutations are disabled. Formula inspection and CSV/XLSX exports remain available."
            : "Cell edits, saves, AI mutations, and file exports are disabled. Formula inspection remains available."}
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
          {workbook && (
            <button
              type="button"
              className="btn primary btn-compact"
              onClick={() => void loadWorkbookById(workbook.workbookId)}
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

      {workbook && activeSheet ? (
        <>
          <div className="doc-meta-bar spreadsheet-meta-bar">
            <input
              type="text"
              className="input-field input-compact"
              aria-label="Spreadsheet title"
              disabled={readOnly}
              value={workbook.title}
              onChange={(e) => {
                const title = e.target.value;
                setWorkbook((prev) => (prev ? { ...prev, title } : prev));
                setHasUnsavedChanges(true);
              }}
            />
            <span className="meta-caption">
              Rev {savedRevision} · {workbook.sheets.length} sheet(s)
            </span>
            <button
              type="button"
              className="btn primary btn-compact"
              disabled={readOnly || isSaving || !hasUnsavedChanges}
              title={readOnly ? "Read-only role cannot save." : "Save workbook"}
              onClick={() => void handleSave()}
            >
              {isSaving ? "Saving..." : `Save${hasUnsavedChanges ? " *" : ""}`}
            </button>
            <button
              type="button"
              className="btn btn-compact"
              disabled={isEvaluating}
              onClick={() => void handleEvaluate()}
            >
              {isEvaluating ? "Evaluating..." : "Evaluate"}
            </button>
            <button
              type="button"
              className="btn btn-compact"
              disabled={!canExport || isExporting !== null}
              title={!canExport ? "Read-only role lacks export permission." : "Export safe CSV"}
              onClick={() => void handleExportCsv()}
            >
              {isExporting === "csv" ? "Exporting..." : "Export CSV"}
            </button>
            <button
              type="button"
              className="btn btn-compact"
              disabled={!canExport || isExporting !== null}
              title={!canExport ? "Read-only role lacks export permission." : "Export XLSX"}
              onClick={() => void handleExportXlsx()}
            >
              {isExporting === "xlsx" ? "Exporting..." : "Export XLSX"}
            </button>
          </div>

          <div className="spreadsheet-formula-bar">
            <span className="badge badge-neutral spreadsheet-addr-pill">{selectedCell.address}</span>
            <span className="meta-caption" aria-hidden="true">
              fx
            </span>
            <input
              type="text"
              className="input-field input-compact spreadsheet-formula-input"
              aria-label="Formula bar"
              placeholder="Enter numeric value, text, or formula (=SUM(B2:B4))"
              readOnly={readOnly || Boolean(selectedCellRecord?.protected)}
              value={formulaBarValue}
              onChange={(e) => handleCellChange(selectedCell.address, e.target.value)}
            />
            {selectedCellRecord?.protected && (
              <span className="badge badge-warn">Protected Cell</span>
            )}
          </div>

          {gridAdapter.render({
            sheet: activeSheet,
            selectedCell,
            readOnly,
            onSelectCell: setSelectedCell,
            onCellChange: handleCellChange,
          })}

          <div
            className="spreadsheet-sheet-tabs"
            role="tablist"
            aria-label="Worksheet tabs"
            onKeyDown={(e) =>
              handleTabListKeyDown(
                e,
                workbook.sheets.map((s) => s.name),
                activeSheet.name,
                (sheetName) => {
                  setActiveSheetName(sheetName);
                  setSelectedCell({ sheetName, address: "A1", row: 1, col: 1 });
                },
              )
            }
          >
            {workbook.sheets.map((s) => (
              <button
                key={s.sheetId}
                type="button"
                role="tab"
                aria-selected={s.name === activeSheet.name}
                tabIndex={s.name === activeSheet.name ? 0 : -1}
                className={`btn btn-compact ${s.name === activeSheet.name ? "active" : ""}`}
                onClick={() => {
                  setActiveSheetName(s.name);
                  setSelectedCell({ sheetName: s.name, address: "A1", row: 1, col: 1 });
                }}
              >
                {s.name}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-compact"
              disabled={readOnly}
              onClick={handleAddSheet}
            >
              + Sheet
            </button>
          </div>

          <div className="preview-card studio-ai-strip" aria-label="Spreadsheet AI Command Planner">
            <div className="panel-header-row">
              <strong>AI Formula &amp; Formatting Assistant (Two-Tier Approval)</strong>
              <span className="badge badge-neutral">Deterministic Engine</span>
            </div>
            <div className="row-actions wrap">
              <input
                type="text"
                className="input-field input-compact spreadsheet-range-input"
                aria-label="AI target range"
                disabled={readOnly}
                value={aiRange}
                onChange={(e) => setAiRange(e.target.value)}
                placeholder="B2:B4"
              />
              <select
                className="select-control"
                aria-label="AI command language"
                disabled={readOnly}
                value={aiLanguage}
                onChange={(e) => setAiLanguage(e.target.value as "en" | "km")}
              >
                <option value="en">English</option>
                <option value="km">ខ្មែរ (Khmer)</option>
              </select>
              <input
                type="text"
                className="input-field input-compact spreadsheet-ai-cmd-input"
                aria-label="AI spreadsheet command"
                disabled={readOnly}
                placeholder='e.g. "Sum B2:B4", "Format USD", or "គណនាផលបូក"'
                value={aiCommand}
                onChange={(e) => setAiCommand(e.target.value)}
              />
              <button
                type="button"
                className="btn primary btn-compact"
                disabled={readOnly || isPlanningAi || !aiCommand.trim()}
                onClick={() => void handlePlanAi()}
              >
                {isPlanningAi ? "Planning..." : "Plan AI"}
              </button>
            </div>

            {aiProposal && (
              <div className="diff-card" role="region" aria-label="AI Spreadsheet Proposal Preview">
                <div className="panel-header-row">
                  <strong>
                    Proposal: {aiProposal.action} ({aiProposal.targetRange})
                  </strong>
                  <span className="meta-caption">Expected Rev {aiProposal.expectedRevision}</span>
                </div>
                {aiProposal.formula && (
                  <div className="proposal-diff-box">
                    <code>{aiProposal.formula}</code>
                  </div>
                )}
                <span>{aiProposal.explanation}</span>
                {aiProposal.blockedReason && (
                  <div className="banner-error">{aiProposal.blockedReason}</div>
                )}
                <div className="row-actions">
                  <button
                    type="button"
                    className="btn primary btn-compact"
                    disabled={readOnly || isApplyingAi || Boolean(aiProposal.blockedReason)}
                    onClick={() => void handleApplyAi()}
                  >
                    {isApplyingAi ? "Applying..." : "Approve & Apply"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-compact"
                    onClick={() => setAiProposal(null)}
                  >
                    Discard
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="preview-card">
          <span>No spreadsheets available. Click + New Workbook to create one.</span>
        </div>
      )}
    </section>
  );
}
