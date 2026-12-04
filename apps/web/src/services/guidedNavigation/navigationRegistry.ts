export const SAFE_STEP_ACTIONS = [
  "click_nav_link",
  "expand_section",
  "open_mobile_menu",
  "scroll_into_view",
  "highlight_only",
] as const;

export type SafeStepAction = (typeof SAFE_STEP_ACTIONS)[number];

export type RequiredPermission =
  | "authenticated"
  | "editor_or_owner"
  | "owner_or_admin"
  | "owner_only";

export type GuidedTourMode =
  | "show_me"
  | "step_by_step"
  | "go_directly"
  | "practice";

export type GuidedStudioId =
  | "documents"
  | "spreadsheets"
  | "presentations"
  | "analytics"
  | "appearance";

export type SidebarGroupName =
  | "Files & Docs"
  | "Page & Style"
  | "Data & Analytics"
  | "Workflows"
  | "Versions & Audit"
  | "Admin & Governance";

export interface GuidedUiContext {
  activeStudio: string;
  activeSubPanel: string | null;
  isMobileViewport: boolean;
  isMobileNavOpen: boolean;
  openGroups: Record<string, boolean>;
}

export interface GuidedStepLocator {
  tourId?: string;
  testId?: string;
  elementId?: string;
  ariaLabel?: string;
}

export interface GuidedStepDefinition {
  id: string;
  action: SafeStepAction;
  locator: GuidedStepLocator;
  viewport?: "mobile" | "desktop" | "any";
  skipIf?: (ctx: GuidedUiContext) => boolean;
  expectedAfter?: {
    studio?: GuidedStudioId;
    subPanel?: string;
    ariaExpanded?: "true" | "false";
  };
  instruction: string;
}

export interface NavigationDestination {
  id: string;
  name: string;
  nameKm?: string;
  category: "Studios" | "Authoring" | "AI & MCP" | "Workflows" | "Governance" | "Appearance";
  route: string;
  studioId?: GuidedStudioId;
  subPanelId?: string;
  modalId?: "new-document" | "feedback-drawer" | "ai-visual-editor";
  sidebarGroup?: SidebarGroupName;
  permission: RequiredPermission;
  keywords: string[];
  synonyms: string[];
  description: string;
  fasterTip?: string;
  steps: GuidedStepDefinition[];
}

const FORBIDDEN_LOCATOR_FRAGMENT =
  /(?:delete|remove|destroy|purge|reset|revoke|approve|reject|deny|submit|save|logout|sign-out)/i;

function isGroupAlreadyOpen(
  group: SidebarGroupName,
  targetStudio?: GuidedStudioId,
) {
  return (ctx: GuidedUiContext): boolean => {
    if (targetStudio && ctx.activeStudio === targetStudio) {
      return true;
    }
    return Boolean(ctx.openGroups[group]);
  };
}

function isAlreadyOnStudio(targetStudio: GuidedStudioId) {
  return (ctx: GuidedUiContext): boolean => ctx.activeStudio === targetStudio;
}

function mobileDrawerStep(targetStudio?: GuidedStudioId): GuidedStepDefinition {
  return {
    id: "open-mobile-drawer",
    action: "open_mobile_menu",
    locator: {
      tourId: "mobile-nav-toggle",
      ariaLabel: "Sections",
    },
    viewport: "mobile",
    skipIf: (ctx) =>
      ctx.isMobileNavOpen ||
      Boolean(targetStudio && ctx.activeStudio === targetStudio),
    instruction: "Open the workspace sections menu",
  };
}

export const NAVIGATION_REGISTRY: readonly NavigationDestination[] = [
  {
    id: "documents",
    name: "Document Studio",
    nameKm: "ស្ទូឌីយោឯកសារ",
    category: "Studios",
    route: "/documents",
    studioId: "documents",
    sidebarGroup: "Files & Docs",
    permission: "authenticated",
    keywords: [
      "documents",
      "document",
      "editor",
      "khmer",
      "manuscript",
      "docx",
      "pdf",
      "draft",
      "ឯកសារ",
      "ស្ទូឌីយោឯកសារ",
      "សរសេរ",
    ],
    synonyms: [
      "open documents",
      "document studio",
      "bilingual editor",
      "បើកឯកសារ",
      "កែសម្រួលឯកសារ",
    ],
    description: "Author and review bilingual English and ខ្មែរ corporate documents with immutable revisions.",
    fasterTip: "Press Ctrl+K and choose Documents from any studio.",
    steps: [
      mobileDrawerStep("documents"),
      {
        id: "click-documents-tab",
        action: "click_nav_link",
        locator: {
          tourId: "studio-tab-documents",
          testId: "studio-tab-documents",
          ariaLabel: "Document Studio",
        },
        skipIf: isAlreadyOnStudio("documents"),
        instruction: "Select Document Studio in the top studio bar",
      },
      {
        id: "highlight-documents-stage",
        action: "highlight_only",
        locator: {
          tourId: "document-canvas",
          testId: "document-canvas",
          elementId: "workspace-scroll-stage",
          ariaLabel: "Center Workspace",
        },
        instruction: "Your bilingual English and ខ្មែរ editorial manuscript appears here",
      },
    ],
  },
  {
    id: "spreadsheets",
    name: "Spreadsheet Studio",
    nameKm: "ស្ទូឌីយោសៀវភៅបញ្ជី",
    category: "Studios",
    route: "/spreadsheets",
    studioId: "spreadsheets",
    permission: "authenticated",
    keywords: [
      "spreadsheets",
      "spreadsheet",
      "sheet",
      "excel",
      "xlsx",
      "csv",
      "formula",
      "grid",
      "សៀវភៅបញ្ជី",
      "តារាង",
      "រូបមន្ត",
    ],
    synonyms: [
      "spreadsheet studio",
      "formula bar",
      "financial grid",
      "បើកសៀវភៅបញ្ជី",
    ],
    description: "Work with deterministic formulas, CSV/XLSX export, and AI-proposed spreadsheet edits.",
    fasterTip: "Press Ctrl+K and type Spreadsheets to switch immediately.",
    steps: [
      mobileDrawerStep("spreadsheets"),
      {
        id: "click-spreadsheets-tab",
        action: "click_nav_link",
        locator: {
          tourId: "studio-tab-spreadsheets",
          testId: "studio-tab-spreadsheets",
          ariaLabel: "Spreadsheets",
        },
        skipIf: isAlreadyOnStudio("spreadsheets"),
        instruction: "Select Spreadsheets in the top studio bar",
      },
      {
        id: "highlight-spreadsheets-stage",
        action: "highlight_only",
        locator: {
          tourId: "spreadsheet-studio",
          testId: "spreadsheet-studio",
          ariaLabel: "Center Workspace",
        },
        instruction: "Inspect the deterministic formula grid and AI proposal toolbar here",
      },
    ],
  },
  {
    id: "presentations",
    name: "Presentation Studio",
    nameKm: "ស្ទូឌីយោបទបង្ហាញ",
    category: "Studios",
    route: "/presentations",
    studioId: "presentations",
    permission: "authenticated",
    keywords: [
      "presentations",
      "presentation",
      "slides",
      "slide",
      "deck",
      "pptx",
      "filmstrip",
      "បទបង្ហាញ",
      "ស្លាយ",
    ],
    synonyms: [
      "presentation studio",
      "slide deck",
      "board deck",
      "បើកបទបង្ហាញ",
    ],
    description: "Build executive slide decks with filmstrip navigation, PPTX/PDF export, and BI visuals.",
    steps: [
      mobileDrawerStep("presentations"),
      {
        id: "click-presentations-tab",
        action: "click_nav_link",
        locator: {
          tourId: "studio-tab-presentations",
          testId: "studio-tab-presentations",
          ariaLabel: "Presentations",
        },
        skipIf: isAlreadyOnStudio("presentations"),
        instruction: "Select Presentations in the top studio bar",
      },
      {
        id: "highlight-presentations-stage",
        action: "highlight_only",
        locator: {
          tourId: "presentation-studio",
          testId: "presentation-studio",
          ariaLabel: "Center Workspace",
        },
        instruction: "Edit slides in the stage and filmstrip here",
      },
    ],
  },
  {
    id: "analytics",
    name: "Intelligence BI & Power BI Studio",
    nameKm: "ស្ទូឌីយោវិភាគទិន្នន័យ Power BI",
    category: "Studios",
    route: "/analytics",
    studioId: "analytics",
    permission: "authenticated",
    keywords: [
      "analytics",
      "power bi",
      "powerbi",
      "intelligence bi",
      "bi",
      "dashboard",
      "charts",
      "diagram",
      "diagrams",
      "waterfall",
      "funnel",
      "heatmap",
      "kpi",
      "ផ្ទាំងគ្រប់គ្រង",
      "វិភាគ",
      "ក្រាហ្វ",
      "ដ្យាក្រាម",
    ],
    synonyms: [
      "power bi studio",
      "bi dashboards",
      "interactive charts",
      "មើលក្រាហ្វ",
      "បើកផ្ទាំងគ្រប់គ្រង",
    ],
    description: "Generate or manually author Power BI dashboards, ECharts visuals, and SVG diagrams.",
    fasterTip: "Use Ctrl+K -> Open New Power BI Dashboard to jump straight in.",
    steps: [
      mobileDrawerStep("analytics"),
      {
        id: "click-analytics-tab",
        action: "click_nav_link",
        locator: {
          tourId: "studio-tab-analytics",
          testId: "studio-tab-analytics",
          ariaLabel: "Intelligence BI",
        },
        skipIf: isAlreadyOnStudio("analytics"),
        instruction: "Select Intelligence BI in the top studio bar",
      },
      {
        id: "highlight-analytics-stage",
        action: "highlight_only",
        locator: {
          tourId: "powerbi-canvas",
          testId: "powerbi-canvas",
          ariaLabel: "Center Workspace",
        },
        instruction: "Explore cross-filtered Power BI visuals, slicers, and diagram builders here",
      },
    ],
  },
  {
    id: "appearance",
    name: "Appearance & Theme Studio",
    nameKm: "ការកំណត់រូបរាង និងពណ៌",
    category: "Appearance",
    route: "/appearance",
    studioId: "appearance",
    permission: "authenticated",
    keywords: [
      "appearance",
      "theme",
      "themes",
      "dark glass",
      "porcelain",
      "font",
      "fonts",
      "thinking motion",
      "glass",
      "sound",
      "resolution",
      "រូបរាង",
      "ពណ៌",
      "អក្សរ",
    ],
    synonyms: [
      "change theme",
      "switch theme",
      "24 themes",
      "dark mode",
      "light mode",
      "ប្តូរពណ៌",
      "ផ្លាស់ប្តូររូបរាង",
    ],
    description: "Switch across 24 theme presets, dual accent colors, self-hosted fonts, glass depth, and Thinking Motion V2.",
    fasterTip: "Press Ctrl+K and choose Quick-Switch Dark Glass or Porcelain Light.",
    steps: [
      mobileDrawerStep("appearance"),
      {
        id: "click-appearance-tab",
        action: "click_nav_link",
        locator: {
          tourId: "studio-tab-appearance",
          testId: "studio-tab-appearance",
          ariaLabel: "Appearance",
        },
        skipIf: isAlreadyOnStudio("appearance"),
        instruction: "Select Appearance in the top studio bar",
      },
      {
        id: "highlight-appearance-stage",
        action: "highlight_only",
        locator: {
          tourId: "appearance-studio",
          testId: "appearance-studio",
          ariaLabel: "Center Workspace",
        },
        instruction: "Choose from 24 theme presets, typography scales, and Thinking Motion V2 here",
      },
    ],
  },
  {
    id: "new-document",
    name: "New Document & Bilingual Templates",
    nameKm: "បង្កើតឯកសារថ្មី",
    category: "Authoring",
    route: "/documents?modal=new",
    studioId: "documents",
    modalId: "new-document",
    sidebarGroup: "Files & Docs",
    permission: "editor_or_owner",
    keywords: [
      "new document",
      "create document",
      "template",
      "templates",
      "blank",
      "memo",
      "minutes",
      "ឯកសារថ្មី",
      "បង្កើតឯកសារ",
      "គំរូ",
    ],
    synonyms: [
      "create a document",
      "new doc",
      "start document",
      "បង្កើតឯកសារថ្មី",
    ],
    description: "Open the bilingual English and ខ្មែរ corporate template picker to start a new document.",
    fasterTip: "Press Ctrl+K and select Open New Document.",
    steps: [
      mobileDrawerStep("documents"),
      {
        id: "expand-files-docs",
        action: "expand_section",
        locator: {
          tourId: "nav-group-files",
          ariaLabel: "Files & Docs",
        },
        skipIf: isGroupAlreadyOpen("Files & Docs"),
        instruction: "Expand Files & Docs in the left navigation rail",
      },
      {
        id: "highlight-new-doc-control",
        action: "highlight_only",
        locator: {
          tourId: "new-document-trigger",
          testId: "new-document-trigger",
          ariaLabel: "New Document",
        },
        instruction: "Click New Document to choose a blank sheet or bilingual corporate template",
      },
    ],
  },
  {
    id: "ai-voice",
    name: "AI & Voice Assistant Dock",
    nameKm: "ជំនួយការ AI និងសំឡេង",
    category: "AI & MCP",
    route: "/documents?panel=ai-voice",
    studioId: "documents",
    sidebarGroup: "Files & Docs",
    permission: "authenticated",
    keywords: [
      "ai",
      "voice",
      "ai voice",
      "dictation",
      "assistant",
      "copilot",
      "dock",
      "command",
      "speech",
      "សំឡេង",
      "ជំនួយការ",
    ],
    synonyms: [
      "ai assistant",
      "voice commands",
      "ai dock",
      "និយាយ",
      "ជំនួយការសំឡេង",
    ],
    description: "Draft edits, run Khmer/English dictation (isMock disclosure), and review operation diffs before applying.",
    steps: [
      mobileDrawerStep("documents"),
      {
        id: "scroll-ai-dock",
        action: "scroll_into_view",
        locator: {
          tourId: "ai-voice-dock",
          testId: "ai-voice-dock",
          ariaLabel: "AI & Voice Assistant",
        },
        instruction: "Locate the docked AI & Voice Assistant bar below the workspace stage",
      },
      {
        id: "highlight-ai-dock",
        action: "highlight_only",
        locator: {
          tourId: "ai-voice-dock",
          testId: "ai-voice-dock",
          ariaLabel: "AI & Voice Assistant",
        },
        instruction: "Enter AI instructions or test voice dictation with mandatory diff approval here",
      },
    ],
  },
  {
    id: "embedded-mcp",
    name: "Embedded MCP & External Connector Gates",
    nameKm: "ឧបករណ៍ MCP និងការតភ្ជាប់",
    category: "AI & MCP",
    route: "/documents?panel=embedded-mcp",
    studioId: "documents",
    permission: "authenticated",
    keywords: [
      "embedded mcp",
      "mcp",
      "connectors",
      "connector",
      "tools",
      "agent",
      "423",
      "in-process",
      "ឧបករណ៍",
      "តភ្ជាប់",
    ],
    synonyms: [
      "mcp agent",
      "embedded mcp server",
      "external mcp",
      "toggle mcp",
    ],
    description: "Inspect read-only workspace tools, plan approval-gated proposals, and review HTTP 423 external connector gates.",
    fasterTip: "Press Ctrl+K -> Toggle Embedded MCP.",
    steps: [
      mobileDrawerStep("documents"),
      {
        id: "scroll-embedded-mcp",
        action: "scroll_into_view",
        locator: {
          tourId: "embedded-mcp-panel",
          testId: "embedded-mcp-panel",
          ariaLabel: "Embedded MCP",
        },
        instruction: "Bring the Embedded MCP section of the AI dock into view",
      },
      {
        id: "highlight-embedded-mcp",
        action: "highlight_only",
        locator: {
          tourId: "embedded-mcp-panel",
          testId: "embedded-mcp-panel",
          ariaLabel: "AI & Voice Assistant",
        },
        instruction: "Run read-only MCP inspection tools or stage two-tier approval proposals here",
      },
    ],
  },
  {
    id: "admin-governance",
    name: "Admin, RBAC & Governance Console",
    nameKm: "ការគ្រប់គ្រងសិទ្ធិ និងអភិបាលកិច្ច",
    category: "Governance",
    route: "/governance",
    subPanelId: "admin_rbac",
    sidebarGroup: "Admin & Governance",
    permission: "authenticated",
    keywords: [
      "admin",
      "governance",
      "rbac",
      "roles",
      "role",
      "permissions",
      "policy",
      "quotas",
      "audit",
      "rls",
      "សិទ្ធិ",
      "អភិបាលកិច្ច",
      "សវនកម្ម",
    ],
    synonyms: [
      "role switcher",
      "admin governance",
      "8 role rbac",
      "security policy",
      "គ្រប់គ្រងសិទ្ធិ",
    ],
    description: "Inspect 8-role RBAC permissions, HTTP 423 policy gates, quotas, and PostgreSQL RLS session health.",
    steps: [
      mobileDrawerStep(),
      {
        id: "expand-admin-group",
        action: "expand_section",
        locator: {
          tourId: "nav-group-admin",
          ariaLabel: "Admin & Governance",
        },
        skipIf: isGroupAlreadyOpen("Admin & Governance"),
        instruction: "Expand Admin & Governance in the left navigation rail",
      },
      {
        id: "highlight-admin-panel",
        action: "highlight_only",
        locator: {
          tourId: "workspace-subpanel",
          testId: "workspace-subpanel",
          elementId: "workspace-left-rail",
          ariaLabel: "Workspace Sections",
        },
        instruction: "Inspect Role & RBAC, AI & Voice Policy, and Quotas & Jobs here",
      },
    ],
  },
  {
    id: "ux-telemetry",
    name: "UX Telemetry & Usability Insights",
    nameKm: "ទិន្នន័យបទពិសោធន៍អ្នកប្រើប្រាស់ និងការវិភាគភាពងាយស្រួលប្រើ",
    category: "Governance",
    route: "/governance/ux-telemetry",
    subPanelId: "admin_ux_telemetry",
    sidebarGroup: "Admin & Governance",
    permission: "authenticated",
    keywords: [
      "telemetry",
      "ux telemetry",
      "usability",
      "friction",
      "rage click",
      "dead click",
      "funnel",
      "behavior",
      "adoption",
      "insights",
      "បទពិសោធន៍អ្នកប្រើប្រាស់",
    ],
    synonyms: [
      "ux analytics",
      "user behavior",
      "friction hotspots",
      "usability score",
    ],
    description: "Inspect feature usability scores, rage/dead clicks, workflow drop-offs, and evidence-backed UX recommendations.",
    steps: [
      mobileDrawerStep(),
      {
        id: "expand-admin-group-telemetry",
        action: "expand_section",
        locator: {
          tourId: "nav-group-admin",
          ariaLabel: "Admin & Governance",
        },
        skipIf: isGroupAlreadyOpen("Admin & Governance"),
        instruction: "Expand Admin & Governance in the left navigation rail",
      },
      {
        id: "highlight-telemetry-panel",
        action: "highlight_only",
        locator: {
          tourId: "workspace-subpanel",
          testId: "workspace-subpanel",
          elementId: "workspace-left-rail",
          ariaLabel: "Workspace Sections",
        },
        instruction: "Review feature usability health, friction hotspots, and workflow conversion funnels here",
      },
    ],
  },
  {
    id: "reporting-packages",
    name: "Reporting Packages & Publication Outbox",
    nameKm: "កញ្ចប់របាយការណ៍ និងការចេញផ្សាយ",
    category: "Workflows",
    route: "/workflows/packages",
    subPanelId: "workflow_packages",
    sidebarGroup: "Workflows",
    permission: "authenticated",
    keywords: [
      "reporting packages",
      "packages",
      "workflow",
      "workflows",
      "outbox",
      "linked objects",
      "publish",
      "xi-00",
      "របាយការណ៍",
      "កញ្ចប់របាយការណ៍",
    ],
    synonyms: [
      "reporting package",
      "publication outbox",
      "linked metrics",
      "កញ្ចប់របាយការណ៍ប្រចាំខែ",
    ],
    description: "Assemble cross-studio reporting packages, verify SHA-256 approvals, and track PostgreSQL RLS outbox events.",
    steps: [
      mobileDrawerStep(),
      {
        id: "expand-workflows-group",
        action: "expand_section",
        locator: {
          tourId: "nav-group-workflows",
          ariaLabel: "Workflows",
        },
        skipIf: isGroupAlreadyOpen("Workflows"),
        instruction: "Expand Workflows in the left navigation rail",
      },
      {
        id: "highlight-workflows-panel",
        action: "highlight_only",
        locator: {
          tourId: "workspace-subpanel",
          testId: "workspace-subpanel",
          elementId: "workspace-left-rail",
          ariaLabel: "Workspace Sections",
        },
        instruction: "Review Linked Objects, Reporting Packages, and Publication Outbox here",
      },
    ],
  },
  {
    id: "ai-visual-editor",
    name: "AI Visual Editor (Owner Only)",
    nameKm: "កម្មវិធីកែសម្រួលរូបភាពដោយ AI",
    category: "Appearance",
    route: "/appearance?tool=visual-editor",
    modalId: "ai-visual-editor",
    permission: "owner_only",
    keywords: [
      "ai visual editor",
      "visual editor",
      "edit with ai",
      "css overrides",
      "inspector",
    ],
    synonyms: ["customize ui", "visual overrides", "alt+e"],
    description: "Owner-only live visual inspector for safe CSS variable and surface adjustments.",
    steps: [
      mobileDrawerStep(),
      {
        id: "highlight-visual-editor",
        action: "highlight_only",
        locator: {
          testId: "ai-visual-editor-trigger",
          ariaLabel: "Edit with AI",
        },
        instruction: "Use the Edit with AI trigger (Alt+E) as Workspace Owner to inspect and preview styling",
      },
    ],
  },
];

const REGISTRY_BY_ID = new Map<string, NavigationDestination>(
  NAVIGATION_REGISTRY.map((dest) => [dest.id, dest]),
);

export function getDestinationById(id: string): NavigationDestination | null {
  return REGISTRY_BY_ID.get(id) ?? null;
}

export function canRoleAccessDestination(
  role: string | null | undefined,
  permission: RequiredPermission,
): boolean {
  const normalized = (role ?? "").trim().toLowerCase();
  if (!normalized) return false;
  if (permission === "authenticated") return true;
  if (permission === "editor_or_owner") {
    return (
      normalized === "owner" ||
      normalized === "administrator" ||
      normalized === "workspace_manager" ||
      normalized === "editor"
    );
  }
  if (permission === "owner_or_admin") {
    return normalized === "owner" || normalized === "administrator";
  }
  if (permission === "owner_only") {
    return normalized === "owner";
  }
  return false;
}

export function formatRequiredPermissionLabel(
  permission: RequiredPermission,
): string {
  switch (permission) {
    case "owner_only":
      return "Workspace Owner permissions";
    case "owner_or_admin":
      return "Owner or Administrator permissions";
    case "editor_or_owner":
      return "Editor, Workspace Manager, Administrator, or Owner permissions";
    default:
      return "an authenticated session";
  }
}

export interface RegistryValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateNavigationRegistry(
  registry: readonly NavigationDestination[] = NAVIGATION_REGISTRY,
): RegistryValidationResult {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  const allowedActions = new Set<string>(SAFE_STEP_ACTIONS);

  for (const dest of registry) {
    if (seenIds.has(dest.id)) {
      errors.push(`Duplicate destination id: ${dest.id}`);
    }
    seenIds.add(dest.id);

    if (!dest.route.startsWith("/")) {
      errors.push(`Destination ${dest.id} route must start with '/': ${dest.route}`);
    }
    if (dest.steps.length === 0) {
      errors.push(`Destination ${dest.id} has zero steps`);
      continue;
    }

    const lastStep = dest.steps[dest.steps.length - 1];
    if (!lastStep || lastStep.action !== "highlight_only") {
      errors.push(
        `Destination ${dest.id} final step must be 'highlight_only' (got '${lastStep?.action ?? "none"}')`,
      );
    }

    for (const step of dest.steps) {
      if (!allowedActions.has(step.action)) {
        errors.push(`Destination ${dest.id} step ${step.id} uses disallowed action: ${step.action}`);
      }
      const locValues = [
        step.locator.tourId,
        step.locator.testId,
        step.locator.elementId,
        step.locator.ariaLabel,
      ].filter((v): v is string => typeof v === "string" && v.length > 0);

      if (locValues.length === 0) {
        errors.push(`Destination ${dest.id} step ${step.id} has an empty locator`);
      }

      if (step.action !== "highlight_only") {
        for (const val of locValues) {
          if (FORBIDDEN_LOCATOR_FRAGMENT.test(val)) {
            errors.push(
              `Destination ${dest.id} step ${step.id} targets forbidden mutating/destructive locator '${val}'`,
            );
          }
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}
