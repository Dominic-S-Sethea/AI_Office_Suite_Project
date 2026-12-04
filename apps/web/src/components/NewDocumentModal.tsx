import { useEffect, useRef, useState, type FormEvent } from "react";
import type { DocumentTemplateSummary } from "@ai-office-suite/shared-contracts";
import { trapDialogTabKey } from "../lib/apiClient.ts";

export interface NewDocumentCreatePayload {
  title: string;
  language: "en" | "km" | "bilingual";
  size: "A4" | "Letter";
  orientation: "portrait" | "landscape";
  templateId?: string;
}

export const FALLBACK_DOCUMENT_TEMPLATES: readonly DocumentTemplateSummary[] = [
  {
    templateId: "blank",
    nameEn: "Blank Document",
    nameKm: "ឯកសារទទេ",
    language: "bilingual",
    category: "General",
    descriptionEn: "Clean A4 bilingual canvas ready for English and Khmer authoring.",
    descriptionKm: "ទំព័រទទេស្តង់ដារ A4 សម្រាប់សរសេរជាភាសាខ្មែរ និងអង់គ្លេស។",
  },
  {
    templateId: "monthly-management-report",
    nameEn: "Monthly Management Report",
    nameKm: "របាយការណ៍គ្រប់គ្រងប្រចាំខែ",
    language: "bilingual",
    category: "Reporting",
    descriptionEn: "Executive KPI summary, departmental variance table, and operational priorities.",
    descriptionKm: "របាយការណ៍សង្ខេបប្រចាំខែ តារាងប្រៀបធៀបថវិកា និងផែនការប្រតិបត្តិការ។",
  },
  {
    templateId: "corporate-memo-km",
    nameEn: "Official Administrative Memo (Khmer)",
    nameKm: "លិខិតរដ្ឋបាល",
    language: "km",
    category: "Correspondence",
    descriptionEn: "Formal Cambodian administrative memorandum with reference number, subject, and sign-off.",
    descriptionKm: "ទម្រង់លិខិតរដ្ឋបាលផ្លូវការ មានលេខយោង កម្មវត្ថុ ខ្លឹមសារ និងហត្ថលេខា។",
  },
  {
    templateId: "board-minutes-bilingual",
    nameEn: "Board Meeting Minutes (Bilingual)",
    nameKm: "កំណត់ហេតុប្រជុំ",
    language: "bilingual",
    category: "Governance",
    descriptionEn: "Structured attendance, agenda items, resolutions table, and action owners.",
    descriptionKm: "កំណត់ហេតុប្រជុំក្រុមប្រឹក្សាភិបាល បញ្ជីវត្តមាន និងសេចក្តីសម្រេច។",
  },
  {
    templateId: "quarterly-financial-summary",
    nameEn: "Quarterly Financial Summary",
    nameKm: "របាយការណ៍សង្ខេបហិរញ្ញវត្ថុប្រចាំត្រីមាស",
    language: "bilingual",
    category: "Finance",
    descriptionEn: "Quarterly revenue, operating expense, net margin table, and audit disclosures.",
    descriptionKm: "តារាងសង្ខេបចំណូល ចំណាយ ប្រាក់ចំណេញសុទ្ធ និងកំណត់សម្គាល់សវនកម្ម។",
  },
];

export interface NewDocumentModalProps {
  title: string;
  language: "en" | "km" | "bilingual";
  size: "A4" | "Letter";
  orientation: "portrait" | "landscape";
  templateId?: string;
  isCreating: boolean;
  errorMessage: string | null;
  apiHeaders?: Record<string, string>;
  onTitleChange: (val: string) => void;
  onLanguageChange: (val: "en" | "km" | "bilingual") => void;
  onSizeChange: (val: "A4" | "Letter") => void;
  onOrientationChange: (val: "portrait" | "landscape") => void;
  onTemplateIdChange?: (templateId: string) => void;
  onCreate?: (payload: NewDocumentCreatePayload) => Promise<void> | void;
  onSubmit?: (e: FormEvent, templateId?: string) => Promise<void> | void;
  onClose: () => void;
}

export function NewDocumentModal({
  title,
  language,
  size,
  orientation,
  templateId,
  isCreating,
  errorMessage,
  apiHeaders,
  onTitleChange,
  onLanguageChange,
  onSizeChange,
  onOrientationChange,
  onTemplateIdChange,
  onCreate,
  onSubmit,
  onClose,
}: NewDocumentModalProps) {
  const dialogRef = useRef<HTMLFormElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const [templates, setTemplates] = useState<readonly DocumentTemplateSummary[]>(FALLBACK_DOCUMENT_TEMPLATES);
  const [internalTemplateId, setInternalTemplateId] = useState<string>(templateId ?? "blank");
  const selectedTemplateId = templateId ?? internalTemplateId;

  useEffect(() => {
    if (typeof fetch !== "function") return;
    const controller = new AbortController();
    let active = true;
    async function loadTemplates() {
      try {
        const res = await fetch("/api/documents/templates", {
          credentials: "include",
          ...(apiHeaders ? { headers: apiHeaders } : {}),
          signal: controller.signal,
        });
        if (!active || !res.ok) return;
        const data = (await res.json()) as { templates?: unknown };
        if (!active || !Array.isArray(data.templates) || data.templates.length === 0) return;
        const valid = data.templates.filter(
          (t): t is DocumentTemplateSummary =>
            Boolean(t) &&
            typeof t === "object" &&
            typeof (t as DocumentTemplateSummary).templateId === "string" &&
            typeof (t as DocumentTemplateSummary).nameEn === "string" &&
            typeof (t as DocumentTemplateSummary).nameKm === "string",
        );
        if (valid.length > 0) {
          setTemplates(valid);
        }
      } catch {
        // Offline or mocked test environments fall back silently to built-in 5 templates
      }
    }
    void loadTemplates();
    return () => {
      active = false;
      controller.abort();
    };
  }, [apiHeaders]);

  useEffect(() => {
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    titleInputRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      trapDialogTabKey(dialogRef.current, e);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (
        previouslyFocused &&
        document.contains(previouslyFocused) &&
        previouslyFocused.tabIndex >= 0 &&
        previouslyFocused.offsetParent !== null &&
        !(previouslyFocused as HTMLButtonElement).disabled
      ) {
        previouslyFocused.focus();
      } else {
        document.querySelector<HTMLElement>(".fixed-header-btn, .topbar-role-pill, main button")?.focus();
      }
    };
  }, [onClose]);

  const handleSelectTemplate = (tpl: DocumentTemplateSummary) => {
    setInternalTemplateId(tpl.templateId);
    onTemplateIdChange?.(tpl.templateId);
    onLanguageChange(tpl.language);
  };

  const handleFormSubmit = async (e: FormEvent) => {
    const effectiveTemplateId = selectedTemplateId || undefined;
    if (onCreate) {
      e.preventDefault();
      await onCreate({
        title: title.trim(),
        language,
        size,
        orientation,
        ...(effectiveTemplateId ? { templateId: effectiveTemplateId } : {}),
      });
      return;
    }
    if (onSubmit) {
      await onSubmit(e, effectiveTemplateId);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-doc-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        ref={dialogRef}
        className="modal-card"
        style={{ width: 560, maxWidth: "100%" }}
        onSubmit={(e) => void handleFormSubmit(e)}
      >
        <h2 id="new-doc-modal-title" className="modal-title">
          Create New Document
        </h2>
        {errorMessage && (
          <div className="banner-error" role="alert">
            {errorMessage}
          </div>
        )}
        <label>
          Title
          <input
            ref={titleInputRef}
            type="text"
            required
            maxLength={200}
            className="input-field"
            value={title}
            onChange={(e) => onTitleChange(e.target.value)}
            placeholder="e.g. របាយការណ៍ហិរញ្ញវត្ថុ Q4 / Q4 Finance Brief"
          />
        </label>

        <div className="template-picker-section">
          <div className="panel-header-row" style={{ marginBottom: 6 }}>
            <span className="strong-text">Template</span>
            <span className="meta-caption">{templates.length} bilingual templates</span>
          </div>
          <div
            className="template-card-grid"
            role="group"
            aria-label="Document templates"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: 8,
              maxHeight: 220,
              overflowY: "auto",
              padding: 2,
            }}
          >
            {templates.map((tpl) => {
              const isSelected = selectedTemplateId === tpl.templateId;
              return (
                <button
                  key={tpl.templateId}
                  type="button"
                  className={`template-card ${isSelected ? "is-selected" : ""}`}
                  aria-pressed={isSelected}
                  onClick={() => handleSelectTemplate(tpl)}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "flex-start",
                    gap: 4,
                    padding: "8px 10px",
                    borderRadius: 8,
                    border: isSelected ? "1px solid var(--primary)" : "1px solid var(--border)",
                    background: isSelected ? "var(--primary-soft)" : "var(--surface-subtle)",
                    color: "var(--text)",
                    textAlign: "left",
                    cursor: "pointer",
                    minHeight: 44,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      gap: 6,
                      width: "100%",
                    }}
                  >
                    <span className="strong-text" style={{ fontSize: 12, lineHeight: 1.35 }}>
                      {tpl.nameEn}
                    </span>
                    <span className="badge badge-neutral template-card-meta">{tpl.category}</span>
                  </div>
                  <span
                    className="template-card-km"
                    lang="km"
                    style={{
                      fontFamily: '"Kantumruy Pro", "Noto Sans Khmer", sans-serif',
                      fontSize: 12,
                      lineHeight: 1.65,
                      letterSpacing: "0em",
                      color: isSelected ? "var(--primary-text)" : "var(--text-secondary)",
                    }}
                  >
                    {tpl.nameKm}
                  </span>
                  <span
                    className="template-card-desc muted-text"
                    style={{ fontSize: 11, lineHeight: 1.5, letterSpacing: "0em" }}
                  >
                    {tpl.descriptionEn}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="modal-grid-3">
          <label>
            Language
            <select
              className="input-field"
              value={language}
              onChange={(e) => onLanguageChange(e.target.value as "en" | "km" | "bilingual")}
            >
              <option value="bilingual">Bilingual</option>
              <option value="en">English</option>
              <option value="km">ខ្មែរ</option>
            </select>
          </label>
          <label>
            Page Size
            <select
              className="input-field"
              value={size}
              onChange={(e) => onSizeChange(e.target.value as "A4" | "Letter")}
            >
              <option value="A4">A4</option>
              <option value="Letter">Letter</option>
            </select>
          </label>
          <label>
            Orientation
            <select
              className="input-field"
              value={orientation}
              onChange={(e) => onOrientationChange(e.target.value as "portrait" | "landscape")}
            >
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </select>
          </label>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={isCreating || !title.trim()}>
            {isCreating ? "Creating..." : "Create Document"}
          </button>
        </div>
      </form>
    </div>
  );
}
