export type ThinkingVariantId =
  | "neural-nexus"
  | "quantum-core"
  | "code-synthesis"
  | "circuit-intelligence"
  | "holographic-cube"
  | "data-vortex"
  | "agent-swarm"
  | "cognitive-wave"
  | "logic-tree"
  | "token-matrix"
  | "neural-mesh"
  | "hex-agent-lattice"
  | "neural-ring-reactor"
  | "synaptic-starburst"
  | "asymmetric-neural-orbit"
  | "circuit-spark-chip"
  | "hex-brainwave"
  | "infinity-circuit"
  | "neural-circuit-crest"
  | "circuit-brain-seal";

export type ThinkingDimension = "2D" | "3D";
export type ThinkingPlacement = "chat" | "floating" | "canvas" | "fullscreen";
export type ThinkingState =
  | "idle"
  | "queued"
  | "thinking"
  | "running"
  | "tool-running"
  | "streaming"
  | "awaiting-approval"
  | "completed"
  | "failed"
  | "cancelled"
  | "stale"
  | "blocked";

export interface ThinkingCatalogItem {
  id: ThinkingVariantId;
  name: string;
  dimension: ThinkingDimension;
  placement: ThinkingPlacement;
  description: string;
  primary: string;
  secondary: string;
  number: number;
  taskCategory: string;
  taskSummary: string;
}

const CATALOG_ROWS: ReadonlyArray<
  readonly [
    ThinkingVariantId,
    string,
    ThinkingDimension,
    ThinkingPlacement,
    string,
    string,
    string,
    string,
    string,
  ]
> = [
  [
    "neural-nexus",
    "Neural Nexus / Synapse Drive",
    "2D",
    "chat",
    "Cyan neural impulses travel along a layered network.",
    "#44e4ff",
    "#9b7dff",
    "General Assistant",
    "Default AI dock & workspace assistant reasoning",
  ],
  [
    "quantum-core",
    "Quantum Core / Flux Gyroscope",
    "3D",
    "fullscreen",
    "Three tilted counter-rotating energy orbits surround a faceted core.",
    "#9fb7ff",
    "#b487ff",
    "Executive Analysis",
    "Deep financial reasoning, variance tradeoffs & root-cause analysis",
  ],
  [
    "code-synthesis",
    "Code Synthesis / Compiler Pulse",
    "2D",
    "chat",
    "Code-shaped strokes assemble and carry data through a terminal frame.",
    "#57edba",
    "#6da5ff",
    "Spreadsheet Formulas",
    "Spreadsheet formula planning, deterministic calculations & cell validation",
  ],
  [
    "circuit-intelligence",
    "Circuit Intelligence / PCB Overdrive",
    "2D",
    "canvas",
    "Fast packets race on orthogonal PCB routes into a spark processor.",
    "#40f0df",
    "#718aff",
    "Diagrams & Architecture",
    "Power BI diagrams, flowcharts, swimlanes & system topologies",
  ],
  [
    "holographic-cube",
    "Holographic Cube / Tesseract Engine",
    "3D",
    "fullscreen",
    "Two perspective cubes rotate around a luminous intelligence core.",
    "#70d6ff",
    "#ab88ff",
    "Presentation & UI Design",
    "Presentation deck styling, theme tokens & AI Visual Editor proposals",
  ],
  [
    "data-vortex",
    "Data Vortex / Singularity Stream",
    "3D",
    "fullscreen",
    "Dense spiral lanes funnel luminous data toward a central hub.",
    "#57dfff",
    "#ff9f65",
    "Power BI & Telemetry",
    "Power BI dashboard generation, certified FIN-POL-V1 queries & DuckDB analytics",
  ],
  [
    "agent-swarm",
    "Agent Swarm / Collective Orbit",
    "3D",
    "canvas",
    "Orbiting satellite agents exchange packets with a central coordinator.",
    "#70ebff",
    "#dc8bff",
    "Multi-Studio Orchestration",
    "Cross-studio delegation linking Documents, Spreadsheets & Decks",
  ],
  [
    "cognitive-wave",
    "Cognitive Wave / Resonance Field",
    "2D",
    "floating",
    "Layered traveling waves converge on a small intelligence spark.",
    "#65ebc9",
    "#6999ff",
    "Document Drafting",
    "Bilingual EN/ខ្មែរ executive document drafting, memos & editorial prose",
  ],
  [
    "logic-tree",
    "Logic Tree / Branch Accelerator",
    "2D",
    "canvas",
    "A deterministic branching decision graph lights along active paths.",
    "#82a7ff",
    "#42e9ff",
    "Reporting Packages",
    "Approval workflows, decision trees, checklists & reporting package plans",
  ],
  [
    "token-matrix",
    "Token Matrix / Tensor Bloom",
    "2D",
    "chat",
    "A staggered matrix of softly energized cells sweeps diagonally.",
    "#64d9ff",
    "#a690ff",
    "Khmer Translation & Tables",
    "Khmer/English translation, grapheme alignment & structured table summaries",
  ],
  [
    "neural-mesh",
    "Neural Mesh / Geodesic Cortex",
    "3D",
    "fullscreen",
    "A rotating spherical neural lattice carries traveling synapse packets.",
    "#4ce9ff",
    "#b284ff",
    "Workspace-Wide Synthesis",
    "Cross-document search, linked metric binding & multi-file context synthesis",
  ],
  [
    "hex-agent-lattice",
    "Hex Agent Lattice / Hive Dispatch",
    "2D",
    "canvas",
    "Hex modules connect to the center and exchange staged signals.",
    "#62f2df",
    "#858dff",
    "Automation & Data Prep",
    "Data preparation pipelines, reporting outbox dispatch & scheduled workflows",
  ],
  [
    "neural-ring-reactor",
    "Neural Ring Reactor / Triple Flux",
    "2D",
    "floating",
    "Three counter-flowing node rings send signals through radial bridges.",
    "#54e4ff",
    "#e18bff",
    "Compliance & RBAC",
    "Compliance verification, 8-role RBAC checks, PG16 RLS & approval gates",
  ],
  [
    "synaptic-starburst",
    "Synaptic Starburst / Axon Surge",
    "2D",
    "chat",
    "Fast staggered signals sweep out along branching neural arms.",
    "#48ddff",
    "#8195ff",
    "Live Dictation & Streaming",
    "Real-time response streaming & voice command transcription",
  ],
  [
    "asymmetric-neural-orbit",
    "Asymmetric Neural Orbit / Cortex Drift",
    "3D",
    "floating",
    "An irregular spatial network rotates under an offset orbital stream.",
    "#5cdeff",
    "#b291ff",
    "Research & Discovery",
    "Guided navigation lookups, document outline inspection & policy discovery",
  ],
  [
    "circuit-spark-chip",
    "Circuit Spark Chip / Microcore",
    "2D",
    "chat",
    "A compact microprocessor and spark emblem route parallel packets.",
    "#40efd9",
    "#8987ff",
    "Embedded MCP Execution",
    "In-process Embedded MCP tool inspection, schemas & connector checks",
  ],
  [
    "hex-brainwave",
    "Hex Brainwave / Cognitive Cell",
    "2D",
    "floating",
    "A brain-wave emblem inside a hex chip links six circuit terminals.",
    "#50e8ff",
    "#9180ff",
    "Floating AI Dock",
    "Contextual AI & Voice drawer across studios",
  ],
  [
    "infinity-circuit",
    "Infinity Circuit / Recursive Loop",
    "2D",
    "chat",
    "A continuous infinity-shaped energy loop meets radial circuit lanes.",
    "#5be2ff",
    "#bb8cff",
    "Refinement & Conflict Recovery",
    "409 revision conflict recovery, iterative diff refinement & retries",
  ],
  [
    "neural-circuit-crest",
    "Neural Circuit Crest / Meridian",
    "2D",
    "canvas",
    "Four angular neural branches feed a rotating segmented ring.",
    "#5ee5ff",
    "#b684ff",
    "Audit & Export Readiness",
    "DOCX/PDF HarfBuzz readiness checks, audit trail & formula verification",
  ],
  [
    "circuit-brain-seal",
    "Circuit Brain Seal / Command Core",
    "2D",
    "fullscreen",
    "A circuit-brain seal coordinates four corner processor hubs.",
    "#4cddff",
    "#aa8cff",
    "Executive Briefings",
    "Board minutes, monthly management reports & release governance summaries",
  ],
];

export const THINKING_CATALOG: readonly ThinkingCatalogItem[] = Object.freeze(
  CATALOG_ROWS.map(
    (
      [id, name, dimension, placement, description, primary, secondary, taskCategory, taskSummary],
      idx,
    ) =>
      Object.freeze({
        id,
        name,
        dimension,
        placement,
        description,
        primary,
        secondary,
        number: idx + 1,
        taskCategory,
        taskSummary,
      }),
  ),
);

export const THINKING_PLACEMENTS: Readonly<Record<ThinkingPlacement, number>> = Object.freeze({
  chat: 32,
  floating: 64,
  canvas: 96,
  fullscreen: 280,
});

export const DEFAULT_PLACEMENT_VARIANTS: Readonly<Record<ThinkingPlacement, ThinkingVariantId>> =
  Object.freeze({
    chat: "neural-nexus",
    floating: "hex-brainwave",
    canvas: "circuit-intelligence",
    fullscreen: "holographic-cube",
  });

export const ACTIVE_THINKING_STATES: ReadonlySet<ThinkingState> = new Set<ThinkingState>([
  "thinking",
  "running",
  "tool-running",
  "streaming",
]);

export const THINKING_STATE_LABELS: Readonly<Record<ThinkingState, string>> = Object.freeze({
  idle: "Ready",
  queued: "Queued",
  thinking: "Working on your request",
  running: "Task running",
  "tool-running": "Tool running",
  streaming: "Receiving response",
  "awaiting-approval": "Awaiting approval",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  stale: "Connection stale",
  blocked: "Blocked",
});

const VARIANT_ID_SET: ReadonlySet<string> = new Set(THINKING_CATALOG.map((item) => item.id));

export function isValidThinkingVariantId(value: unknown): value is ThinkingVariantId {
  return typeof value === "string" && VARIANT_ID_SET.has(value);
}

export function getThinkingCatalogItem(id: ThinkingVariantId): ThinkingCatalogItem {
  return THINKING_CATALOG.find((item) => item.id === id) ?? THINKING_CATALOG[0]!;
}
