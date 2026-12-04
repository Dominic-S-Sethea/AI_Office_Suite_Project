import {
  DEFAULT_PLACEMENT_VARIANTS,
  isValidThinkingVariantId,
  type ThinkingPlacement,
  type ThinkingState,
  type ThinkingVariantId,
} from "./catalog.ts";
import type { ThinkingMotionPreferences } from "./preferences.ts";

export interface ThinkingVariantResolution {
  variant: ThinkingVariantId;
  reason: string;
}

function resolveFromToolName(toolName: string): ThinkingVariantResolution {
  const lower = toolName.trim().toLowerCase();
  if (/(auth|oauth|passkey|rbac|rls|permission|security|audit|approval|compliance|policy|secret)/.test(lower)) {
    return { variant: "neural-ring-reactor", reason: `Compliance & security tool (${toolName})` };
  }
  if (/(spreadsheet|formula|calc|xlsx|plan_spreadsheet|patch|git|code|diff|sql|compile)/.test(lower)) {
    return { variant: "code-synthesis", reason: `Formula & structured edit tool (${toolName})` };
  }
  if (/(diagram|flowchart|org_chart|architecture|swimlane|canvas|wire|topology|circuit|graph)/.test(lower)) {
    return { variant: "circuit-intelligence", reason: `Diagram & architecture tool (${toolName})` };
  }
  if (/(powerbi|bi_query|dashboard|chart|metric|telemetry|analytics|duckdb|polars|search|query|export|import)/.test(lower)) {
    return { variant: "data-vortex", reason: `Power BI & analytics tool (${toolName})` };
  }
  if (/(khmer|translat|bilingual|table|summary|outline)/.test(lower)) {
    return { variant: "token-matrix", reason: `Bilingual translation & summary tool (${toolName})` };
  }
  if (/(document|draft|memo|minutes|plan_document)/.test(lower)) {
    return { variant: "cognitive-wave", reason: `Document drafting tool (${toolName})` };
  }
  if (/(swarm|subagent|agent|delegate)/.test(lower)) {
    return { variant: "agent-swarm", reason: `Multi-studio delegation tool (${toolName})` };
  }
  if (/(workflow|package|outbox|automation|trigger|pipeline|cron|schedule)/.test(lower)) {
    return { variant: "hex-agent-lattice", reason: `Reporting workflow tool (${toolName})` };
  }
  if (/(test|qa|blocker|verify|diagnostic|probe|health|export_readiness)/.test(lower)) {
    return { variant: "neural-circuit-crest", reason: `Verification & readiness tool (${toolName})` };
  }
  return { variant: "circuit-spark-chip", reason: `Embedded MCP tool (${toolName})` };
}

function resolveFromPrompt(prompt: string): ThinkingVariantResolution | null {
  const trimmed = prompt.trim();
  const lower = trimmed.toLowerCase();
  if (!lower) return null;

  if (
    /(?:\b(?:compliance|security|auth|oauth|rbac|rls|permission|audit|token|secret|423|policy|governance)\b|អនុលោមភាព|សវនកម្ម|សុវត្ថិភាព)/.test(
      lower,
    )
  ) {
    return { variant: "neural-ring-reactor", reason: "Compliance & governance verification" };
  }
  if (
    /(?:\b(?:qa|test|testing|blocked|blocker|verify|verification|regression|triage|failure|bug|readiness)\b|ផ្ទៀងផ្ទាត់)/.test(
      lower,
    )
  ) {
    return { variant: "neural-circuit-crest", reason: "Verification & readiness audit" };
  }
  if (/\b(refactor|retry|recheck|iterate|loop|conflict|clean\s*up|polish)\b/.test(lower)) {
    return { variant: "infinity-circuit", reason: "Iterative refinement & conflict recovery" };
  }
  if (
    /(?:\b(?:spreadsheet|formula|formulas|excel|xlsx|sheet|cell|reconcil|sumifs|xlookup|code|patch|typescript|sql|api|route|debug)\b|សៀវភៅបញ្ជី|រូបមន្ត|គណនា)/.test(
      lower,
    )
  ) {
    return { variant: "code-synthesis", reason: "Spreadsheet formula & deterministic calculation" };
  }
  if (
    /\b(ui|ux|design|theme|layout|css|glass|3d|deck|slide|slides|presentation|pptx|color|font|animation|motion)\b/.test(
      lower,
    )
  ) {
    return { variant: "holographic-cube", reason: "Presentation & workspace UI styling" };
  }
  if (/\b(swarm|multi-agent|subagent|delegate|coordinator|agents|team)\b/.test(lower)) {
    return { variant: "agent-swarm", reason: "Multi-studio coordination" };
  }
  if (/\b(automation|workflow|pipeline|package|outbox|trigger|cron|schedule|webhook)\b/.test(lower)) {
    return { variant: "hex-agent-lattice", reason: "Reporting package & pipeline workflow" };
  }
  if (
    /(?:\b(?:diagram|flowchart|org\s*chart|swimlane|value\s*stream|decision\s*tree|architecture|canvas|topology|dependency|node|edge)\b|ដ្យាក្រាម)/.test(
      lower,
    )
  ) {
    return { variant: "circuit-intelligence", reason: "Diagram & architecture topology" };
  }
  if (
    /(?:\b(?:power\s*bi|powerbi|dashboard|waterfall|funnel|heatmap|scatter|donut|combo|data|metric|metrics|analytics|telemetry|latency|chart|kpi|fin-pol)\b|ផ្ទាំងគ្រប់គ្រង|ក្រាហ្វ)/.test(
      lower,
    )
  ) {
    return { variant: "data-vortex", reason: "Power BI dashboard & analytics generation" };
  }
  if (
    /(?:\b(?:khmer|translate|translation|summarize|summary|table|matrix|extract|csv|json|import|export)\b|ខ្មែរ|បកប្រែ|ភាសាខ្មែរ)/.test(
      lower,
    )
  ) {
    return { variant: "token-matrix", reason: "Khmer translation & structured summary" };
  }
  if (/\b(plan|roadmap|milestone|sprint|backlog|task|tasks|checklist|due)\b/.test(lower)) {
    return { variant: "logic-tree", reason: "Planning & structured decision tree" };
  }
  if (/\b(all\s+projects|across\s+projects|cross[- ]studio|workspace-wide|every\s+document)\b/.test(lower)) {
    return { variant: "neural-mesh", reason: "Workspace-wide context synthesis" };
  }
  if (/\b(priorities|priority|risk|release|briefing|status\s+report|executive|board\s+minutes)\b/.test(lower)) {
    return { variant: "circuit-brain-seal", reason: "Executive briefing & governance summary" };
  }
  if (/\b(research|discover|discovery|explore|compare|docs|documentation|investigate|outline)\b/.test(lower)) {
    return { variant: "asymmetric-neural-orbit", reason: "Document discovery & outline lookup" };
  }
  if (
    /(?:\b(?:write|copy|draft|memo|document|bilingual|report|prose|rename|explain)\b|សេចក្តីព្រាង|ឯកសារ|របាយការណ៍)/.test(
      lower,
    )
  ) {
    return { variant: "cognitive-wave", reason: "Document drafting & bilingual prose" };
  }
  if (/\b(why|deep|complex|analyze|analysis|tradeoff|evaluate|reason)\b/.test(lower)) {
    return { variant: "quantum-core", reason: "Deep reasoning & variance analysis" };
  }
  if (/\b(mcp|tool|bridge|connector|gemini|chatgpt|claude)\b/.test(lower)) {
    return { variant: "circuit-spark-chip", reason: "Embedded MCP & connector execution" };
  }

  return null;
}

export function resolveThinkingVariantForContext(input: {
  placement: ThinkingPlacement;
  state: ThinkingState;
  prompt?: string;
  toolName?: string;
  isRetry?: boolean;
  preferences: ThinkingMotionPreferences;
  variantOverride?: ThinkingVariantId;
}): ThinkingVariantResolution {
  if (isValidThinkingVariantId(input.variantOverride)) {
    return { variant: input.variantOverride, reason: "Preview selection" };
  }

  if (input.preferences.mode === "manual-global") {
    return { variant: input.preferences.globalVariant, reason: "Pinned globally" };
  }

  if (input.preferences.mode === "manual-per-placement") {
    return {
      variant: input.preferences.placementVariants[input.placement],
      reason: `Pinned for ${input.placement}`,
    };
  }

  if (input.isRetry) {
    return { variant: "infinity-circuit", reason: "Retrying previous turn" };
  }

  if (input.toolName?.trim()) {
    return resolveFromToolName(input.toolName);
  }
  if (input.state === "tool-running") {
    return { variant: "circuit-spark-chip", reason: "Executing workspace tool" };
  }

  if (input.prompt?.trim()) {
    const matched = resolveFromPrompt(input.prompt);
    if (matched) return matched;
  }

  if (input.state === "streaming") {
    return { variant: "synaptic-starburst", reason: "Streaming response" };
  }

  return {
    variant: DEFAULT_PLACEMENT_VARIANTS[input.placement],
    reason: `Default for ${input.placement}`,
  };
}
