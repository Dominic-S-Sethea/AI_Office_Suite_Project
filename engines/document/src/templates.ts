import type {
  DocumentBlock,
  DocumentTemplateSummary,
  PageLayoutConfig,
  StudioDocument,
} from "@ai-office-suite/shared-contracts";
import { DocumentEngineError } from "./errors.ts";
import { normalizeDocumentText } from "./khmer.ts";

function safeUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function makeBlockId(prefix = "blk"): string {
  return `${prefix}_${safeUuid().slice(0, 8)}`;
}

export const CORPORATE_DOCUMENT_TEMPLATES: readonly DocumentTemplateSummary[] = [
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
] as const;

const TEMPLATE_BY_ID = new Map<string, DocumentTemplateSummary>(
  CORPORATE_DOCUMENT_TEMPLATES.map((t) => [t.templateId, t]),
);

export function getDocumentTemplateSummary(templateId: string): DocumentTemplateSummary | undefined {
  return TEMPLATE_BY_ID.get(templateId);
}

const DEFAULT_TEMPLATE_LAYOUT: PageLayoutConfig = {
  size: "A4",
  orientation: "portrait",
  marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
  headerText: "AI Office Suite · Corporate Workspace",
  footerText: "Confidential · Draft",
  showPageNumbers: true,
};

function buildTemplateBlocks(templateId: string, effectiveTitle: string): DocumentBlock[] {
  const title = normalizeDocumentText(effectiveTitle);
  switch (templateId) {
    case "blank":
      return [
        {
          id: makeBlockId("blk"),
          type: "heading",
          level: 1,
          alignment: "left",
          runs: [{ text: title, marks: { bold: true, fontFamily: "Kantumruy Pro" } }],
        },
        {
          id: makeBlockId("blk"),
          type: "paragraph",
          alignment: "left",
          runs: [{ text: "" }],
        },
      ];

    case "monthly-management-report":
      return [
        {
          id: makeBlockId("blk"),
          type: "heading",
          level: 1,
          alignment: "left",
          runs: [
            {
              text: normalizeDocumentText(`${title} · របាយការណ៍គ្រប់គ្រងប្រចាំខែ`),
              marks: { bold: true, fontFamily: "Kantumruy Pro" },
            },
          ],
        },
        {
          id: makeBlockId("blk"),
          type: "heading",
          level: 2,
          alignment: "left",
          runs: [{ text: "1. Executive Summary · សេចក្តីសង្ខេបប្រតិបត្តិ", marks: { bold: true, fontFamily: "Kantumruy Pro" } }],
        },
        {
          id: makeBlockId("blk"),
          type: "paragraph",
          alignment: "left",
          runs: [
            {
              text: normalizeDocumentText(
                "Operations and finance teams completed monthly closing and variance reconciliation across headquarters and regional branches.",
              ),
            },
          ],
        },
        {
          id: makeBlockId("blk"),
          type: "paragraph",
          alignment: "left",
          runs: [
            {
              text: normalizeDocumentText(
                "នាយកដ្ឋានប្រតិបត្តិការ និងហិរញ្ញវត្ថុបានបញ្ចប់ការត្រួតពិនិត្យផ្ទៀងផ្ទាត់លទ្ធផលប្រចាំខែដោយតម្លាភាព និងសុក្រឹតភាព។",
              ),
              marks: { fontFamily: "Noto Sans Khmer" },
            },
          ],
        },
        {
          id: makeBlockId("blk"),
          type: "heading",
          level: 2,
          alignment: "left",
          runs: [{ text: "2. Departmental Performance · លទ្ធផលតាមនាយកដ្ឋាន", marks: { bold: true, fontFamily: "Kantumruy Pro" } }],
        },
        {
          id: makeBlockId("tbl"),
          type: "table",
          hasHeaderRow: true,
          rows: [
            [
              { runs: [{ text: normalizeDocumentText("Department / នាយកដ្ឋាន"), marks: { bold: true } }] },
              { runs: [{ text: "Budget (USD)", marks: { bold: true } }] },
              { runs: [{ text: "Actual (USD)", marks: { bold: true } }] },
              { runs: [{ text: "Status", marks: { bold: true } }] },
            ],
            [
              { runs: [{ text: normalizeDocumentText("Finance & Accounting / ហិរញ្ញវត្ថុ") }] },
              { runs: [{ text: "$25,000.00" }] },
              { runs: [{ text: "$24,150.00" }] },
              { runs: [{ text: "On Plan" }] },
            ],
            [
              { runs: [{ text: normalizeDocumentText("Commercial Operations / ពាណិជ្ជកម្ម") }] },
              { runs: [{ text: "$60,000.00" }] },
              { runs: [{ text: "$63,400.00" }] },
              { runs: [{ text: "Exceeding" }] },
            ],
          ],
        },
        {
          id: makeBlockId("blk"),
          type: "heading",
          level: 2,
          alignment: "left",
          runs: [{ text: "3. Next Month Priorities · អាទិភាពខែបន្ទាប់", marks: { bold: true, fontFamily: "Kantumruy Pro" } }],
        },
        {
          id: makeBlockId("blk"),
          type: "bullet_list",
          items: [
            [{ text: normalizeDocumentText("Finalize regional branch audit sign-off / បញ្ចប់ការត្រួតពិនិត្យសាខា") }],
            [{ text: normalizeDocumentText("Publish certified revenue forecast / ផ្សព្វផ្សាយការព្យាករណ៍ចំណូល") }],
          ],
        },
      ];

    case "corporate-memo-km":
      return [
        {
          id: makeBlockId("blk"),
          type: "heading",
          level: 1,
          alignment: "center",
          runs: [
            {
              text: normalizeDocumentText("ព្រះរាជាណាចក្រកម្ពុជា · លិខិតរដ្ឋបាល"),
              marks: { bold: true, fontFamily: "Kantumruy Pro" },
            },
          ],
        },
        {
          id: makeBlockId("blk"),
          type: "paragraph",
          alignment: "left",
          runs: [
            { text: normalizeDocumentText("លេខយោង៖ ល.រ.ប/២០២៦/០០១"), marks: { bold: true, fontFamily: "Noto Sans Khmer" } },
          ],
        },
        {
          id: makeBlockId("blk"),
          type: "paragraph",
          alignment: "left",
          runs: [
            { text: normalizeDocumentText(`កម្មវត្ថុ៖ ${title}`), marks: { bold: true, fontFamily: "Noto Sans Khmer" } },
          ],
        },
        {
          id: makeBlockId("blk"),
          type: "paragraph",
          alignment: "justify",
          runs: [
            {
              text: normalizeDocumentText(
                "សេចក្តីដូចមានចែងក្នុងកម្មវត្ថុខាងលើ សូមគោរពជម្រាបជូនថ្នាក់ដឹកនាំ និងបុគ្គលិកទាំងអស់ជ្រាបថា ក្រុមការងាររដ្ឋបាលបានរៀបចំនីតិវិធីប្រតិបត្តិស្តង់ដារសម្រាប់ការគ្រប់គ្រងឯកសារ និងការអនុម័តប្រចាំខែរួចរាល់ហើយ។",
              ),
              marks: { fontFamily: "Noto Sans Khmer" },
            },
          ],
        },
        {
          id: makeBlockId("blk"),
          type: "paragraph",
          alignment: "justify",
          runs: [
            {
              text: normalizeDocumentText(
                "អាស្រ័យហេតុនេះ សូមគ្រប់នាយកដ្ឋានអនុវត្តតាមសេចក្តីណែនាំនេះដោយការទទួលខុសត្រូវខ្ពស់ និងរាយការណ៍លទ្ធផលជូនគណៈគ្រប់គ្រងតាមកាលកំណត់។",
              ),
              marks: { fontFamily: "Noto Sans Khmer" },
            },
          ],
        },
        {
          id: makeBlockId("blk"),
          type: "paragraph",
          alignment: "right",
          runs: [
            {
              text: normalizeDocumentText("រាជធានីភ្នំពេញ · នាយកដ្ឋានរដ្ឋបាល"),
              marks: { bold: true, fontFamily: "Kantumruy Pro" },
            },
          ],
        },
      ];

    case "board-minutes-bilingual":
      return [
        {
          id: makeBlockId("blk"),
          type: "heading",
          level: 1,
          alignment: "left",
          runs: [
            {
              text: normalizeDocumentText(`${title} · កំណត់ហេតុប្រជុំ`),
              marks: { bold: true, fontFamily: "Kantumruy Pro" },
            },
          ],
        },
        {
          id: makeBlockId("blk"),
          type: "paragraph",
          alignment: "left",
          runs: [
            {
              text: normalizeDocumentText("Date / កាលបរិច្ឆេទ៖ 2026-12-01 | Location / ទីតាំង៖ Phnom Penh HQ"),
              marks: { fontFamily: "Noto Sans Khmer" },
            },
          ],
        },
        {
          id: makeBlockId("blk"),
          type: "heading",
          level: 2,
          alignment: "left",
          runs: [{ text: "1. Agenda & Attendance · របៀបវារៈ និងវត្តមាន", marks: { bold: true, fontFamily: "Kantumruy Pro" } }],
        },
        {
          id: makeBlockId("blk"),
          type: "ordered_list",
          items: [
            [{ text: normalizeDocumentText("Review Q4 operating budget · ពិនិត្យថវិកាប្រតិបត្តិការត្រីមាសទី៤") }],
            [{ text: normalizeDocumentText("Approve compliance & audit policy · អនុម័តគោលការណ៍សវនកម្ម") }],
          ],
        },
        {
          id: makeBlockId("blk"),
          type: "heading",
          level: 2,
          alignment: "left",
          runs: [{ text: "2. Resolutions & Action Owners · សេចក្តីសម្រេច", marks: { bold: true, fontFamily: "Kantumruy Pro" } }],
        },
        {
          id: makeBlockId("tbl"),
          type: "table",
          hasHeaderRow: true,
          rows: [
            [
              { runs: [{ text: "Resolution / សេចក្តីសម្រេច", marks: { bold: true } }] },
              { runs: [{ text: "Owner / អ្នកទទួលខុសត្រូវ", marks: { bold: true } }] },
              { runs: [{ text: "Due Date", marks: { bold: true } }] },
            ],
            [
              { runs: [{ text: normalizeDocumentText("Adopt FIN-POL-V1 precision controls") }] },
              { runs: [{ text: "CFO Office" }] },
              { runs: [{ text: "2026-12-15" }] },
            ],
            [
              { runs: [{ text: normalizeDocumentText("បង្កើនការបណ្តុះបណ្តាលប្រព័ន្ធឌីជីថល") }] },
              { runs: [{ text: "HR & Operations" }] },
              { runs: [{ text: "2026-12-20" }] },
            ],
          ],
        },
      ];

    case "quarterly-financial-summary":
      return [
        {
          id: makeBlockId("blk"),
          type: "heading",
          level: 1,
          alignment: "left",
          runs: [
            {
              text: normalizeDocumentText(`${title} · របាយការណ៍សង្ខេបហិរញ្ញវត្ថុប្រចាំត្រីមាស`),
              marks: { bold: true, fontFamily: "Kantumruy Pro" },
            },
          ],
        },
        {
          id: makeBlockId("blk"),
          type: "paragraph",
          alignment: "left",
          runs: [
            {
              text: normalizeDocumentText(
                "All monetary totals are stated in USD with exact minor-unit reconciliation under FIN-POL-V1 governance.",
              ),
            },
          ],
        },
        {
          id: makeBlockId("tbl"),
          type: "table",
          hasHeaderRow: true,
          rows: [
            [
              { runs: [{ text: normalizeDocumentText("Line Item / ប្រភេទគណនី"), marks: { bold: true } }] },
              { runs: [{ text: "Current Quarter (USD)", marks: { bold: true } }] },
              { runs: [{ text: "Prior Quarter (USD)", marks: { bold: true } }] },
              { runs: [{ text: "Variance", marks: { bold: true } }] },
            ],
            [
              { runs: [{ text: normalizeDocumentText("Gross Revenue / ចំណូលសរុប") }] },
              { runs: [{ text: "$150,000.00" }] },
              { runs: [{ text: "$136,500.00" }] },
              { runs: [{ text: "+9.89%" }] },
            ],
            [
              { runs: [{ text: normalizeDocumentText("Operating Expenses / ចំណាយប្រតិបត្តិការ") }] },
              { runs: [{ text: "$110,000.00" }] },
              { runs: [{ text: "$104,000.00" }] },
              { runs: [{ text: "+5.77%" }] },
            ],
            [
              { runs: [{ text: normalizeDocumentText("Operating Profit / ប្រាក់ចំណេញប្រតិបត្តិការ"), marks: { bold: true } }] },
              { runs: [{ text: "$40,000.00", marks: { bold: true } }] },
              { runs: [{ text: "$32,500.00", marks: { bold: true } }] },
              { runs: [{ text: "+23.08%", marks: { bold: true } }] },
            ],
          ],
        },
        {
          id: makeBlockId("blk"),
          type: "paragraph",
          alignment: "left",
          runs: [
            {
              text: normalizeDocumentText(
                "កំណត់សម្គាល់៖ រាល់តួលេខត្រូវបានផ្ទៀងផ្ទាត់ជាមួយបញ្ជីគណនេយ្យ និងគោលការណ៍សវនកម្មផ្ទៃក្នុង។",
              ),
              marks: { fontFamily: "Noto Sans Khmer" },
            },
          ],
        },
      ];

    default:
      throw new DocumentEngineError(400, "UNKNOWN_TEMPLATE_ID", `Unknown document template '${templateId}'.`);
  }
}

export function buildDocumentFromTemplate(
  templateId: string,
  params: {
    documentId?: string;
    tenantId: string;
    workspaceId: string;
    title?: string;
    language?: "en" | "km" | "bilingual";
    layout?: PageLayoutConfig;
    createdBy: string;
  },
): StudioDocument {
  const summary = getDocumentTemplateSummary(templateId);
  if (!summary) {
    throw new DocumentEngineError(400, "UNKNOWN_TEMPLATE_ID", `Unknown document template '${templateId}'.`);
  }
  const now = new Date().toISOString();
  const effectiveTitle = normalizeDocumentText(
    params.title?.trim() || (summary.language === "km" ? summary.nameKm : summary.nameEn),
  );
  const layout: PageLayoutConfig = params.layout
    ? {
        ...params.layout,
        marginsMm: { ...params.layout.marginsMm },
      }
    : {
        ...DEFAULT_TEMPLATE_LAYOUT,
        marginsMm: { ...DEFAULT_TEMPLATE_LAYOUT.marginsMm },
        headerText:
          summary.templateId === "corporate-memo-km"
            ? normalizeDocumentText("ព្រះរាជាណាចក្រកម្ពុជា · លិខិតរដ្ឋបាល")
            : DEFAULT_TEMPLATE_LAYOUT.headerText,
      };

  return {
    documentId: params.documentId ?? `doc_${safeUuid()}`,
    tenantId: params.tenantId,
    workspaceId: params.workspaceId,
    title: effectiveTitle,
    language: params.language ?? summary.language,
    revision: 1,
    status: "draft",
    layout,
    blocks: buildTemplateBlocks(templateId, effectiveTitle),
    createdBy: params.createdBy,
    createdAt: now,
    updatedAt: now,
  };
}
