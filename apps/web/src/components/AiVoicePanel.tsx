import { memo, useEffect, useRef, useState } from "react";
import type {
  DocumentOperationProposal,
  SpeechRecognitionResult,
  StudioDocument,
} from "@ai-office-suite/shared-contracts";
import { formatApiErrorMessage, safeReadJson } from "../lib/apiClient.ts";
import { isImeComposing } from "../lib/tabListKeyboard.ts";
import { useOptionalTheme } from "../theme/ThemeProvider.tsx";
import { ThinkingBlock } from "./thinkingMotion/ThinkingBlock.tsx";
import { ThinkingIndicator } from "./thinkingMotion/ThinkingIndicator.tsx";

interface AiVoicePanelProps {
  documentId: string;
  revision: number;
  readOnly: boolean;
  hasUnsavedChanges?: boolean;
  selectionBlockId?: string;
  selectedText: string;
  selectionGraphemeCount?: number;
  selectionStartOffset?: number;
  selectionEndOffset?: number;
  onDocumentUpdated: (updatedDoc?: StudioDocument) => Promise<void> | void;
  onDocumentApplied?: (updatedDoc?: StudioDocument) => Promise<void> | void;
  onRevisionConflict?: (message: string) => void;
  onUnauthorized?: () => void;
  apiHeaders: Record<string, string>;
  variant?: "panel" | "dock";
  defaultCompact?: boolean;
  themeMode?: "dark" | "light";
  openMcpSignal?: number;
}

interface EmbeddedMcpToolSummary {
  name: string;
  description: string;
  category?: string;
  studio?: string;
  readOnly?: boolean;
  requiresApproval?: boolean;
  requiredScope?: string;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

function isMcpToolReadOnly(tool: EmbeddedMcpToolSummary | undefined): boolean {
  if (!tool) return true;
  if (typeof tool.readOnly === "boolean") return tool.readOnly;
  if (typeof tool.annotations?.readOnlyHint === "boolean") return tool.annotations.readOnlyHint;
  return !tool.name.startsWith("plan_");
}

function doesMcpToolRequireApproval(tool: EmbeddedMcpToolSummary | undefined): boolean {
  if (!tool) return false;
  if (typeof tool.requiresApproval === "boolean") return tool.requiresApproval;
  return !isMcpToolReadOnly(tool);
}

interface EmbeddedMcpTraceStep {
  tool?: string;
  step?: string;
  durationMs?: number;
  outcome?: string;
  status?: string;
}

interface EmbeddedMcpConnectorItem {
  connectorId: string;
  name: string;
  endpointUrl: string;
  transport: string;
  enabled: boolean;
  authMode?: string;
}

const DEFAULT_INSPECT_TOOLS: EmbeddedMcpToolSummary[] = [
  {
    name: "get_document_outline",
    description: "Inspect document headings and block structure (read-only).",
    category: "document_read",
    studio: "documents",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_document",
    description: "Read full structured document metadata and blocks.",
    category: "document_read",
    studio: "documents",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "search_documents_content",
    description: "Search across workspace documents for matching phrases.",
    category: "document_read",
    studio: "documents",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

function AiVoicePanelInner({
  documentId,
  revision,
  readOnly,
  hasUnsavedChanges = false,
  selectionBlockId,
  selectedText,
  selectionGraphemeCount,
  selectionStartOffset,
  selectionEndOffset,
  onDocumentUpdated,
  onDocumentApplied,
  onRevisionConflict,
  onUnauthorized,
  apiHeaders,
  variant = "panel",
  defaultCompact = false,
  themeMode,
  openMcpSignal = 0,
}: AiVoicePanelProps) {
  const themeCtx = useOptionalTheme();
  const effectiveThemeMode: "dark" | "light" =
    themeMode ?? themeCtx?.resolvedThemeMode ?? "dark";
  const [expanded, setExpanded] = useState(!defaultCompact);
  const [inputLanguage, setInputLanguage] = useState<"en" | "km">("en");
  const [outputLanguage, setOutputLanguage] = useState<"match" | "en" | "km">("match");
  const [mode, setMode] = useState<"command" | "dictation" | "contextual">("contextual");
  const [command, setCommand] = useState("");
  const [source, setSource] = useState<"typed_ai" | "voice_command">("typed_ai");
  const [voiceEdited, setVoiceEdited] = useState(false);
  const [recording, setRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isPlanning, setIsPlanning] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [micStatus, setMicStatus] = useState<string | null>(null);
  const [recognitionMeta, setRecognitionMeta] = useState<SpeechRecognitionResult | null>(null);
  const [proposal, setProposal] = useState<DocumentOperationProposal | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [mcpExpanded, setMcpExpanded] = useState(false);
  const [mcpToolsLoading, setMcpToolsLoading] = useState(false);
  const [mcpTools, setMcpTools] = useState<EmbeddedMcpToolSummary[]>(DEFAULT_INSPECT_TOOLS);
  const [mcpExternalEnabled, setMcpExternalEnabled] = useState(false);
  const [mcpSelectedTool, setMcpSelectedTool] = useState("get_document_outline");
  const [mcpQuery, setMcpQuery] = useState("");
  const [mcpPlanCommand, setMcpPlanCommand] = useState("");
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpInspectResult, setMcpInspectResult] = useState<unknown>(null);
  const [mcpTrace, setMcpTrace] = useState<EmbeddedMcpTraceStep[]>([]);
  const [mcpPlanProposal, setMcpPlanProposal] = useState<DocumentOperationProposal | null>(null);
  const [mcpPlanPreview, setMcpPlanPreview] = useState<unknown>(null);
  const [mcpConnectors, setMcpConnectors] = useState<EmbeddedMcpConnectorItem[]>([]);
  const [mcpConnectorName, setMcpConnectorName] = useState("");
  const [mcpConnectorUrl, setMcpConnectorUrl] = useState("");
  const [mcpPolicyBanner, setMcpPolicyBanner] = useState<string | null>(null);
  const [mcpNotice, setMcpNotice] = useState<string | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const requestAbortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const isMountedRef = useRef(true);
  const isRequestingMicRef = useRef(false);
  const micReqSeqRef = useRef(0);

  const busy = isTranscribing || isPlanning || isApplying;

  // Clear stale proposals and cancel in-flight AI/voice requests when document or revision changes (F-17)
  useEffect(() => {
    requestAbortRef.current?.abort();
    requestAbortRef.current = null;
    requestSeqRef.current += 1;
    setIsTranscribing(false);
    setIsPlanning(false);
    setIsApplying(false);
    setProposal(null);
    setErrorMsg(null);
    setMcpPlanProposal(null);
    setMcpPlanPreview(null);
    setMcpPolicyBanner(null);
  }, [documentId, revision]);

  // Stop active microphone capture and cancel pending mic requests when role becomes readOnly or document switches
  useEffect(() => {
    micReqSeqRef.current += 1;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setRecording(false);
      setMicStatus(null);
    }
  }, [documentId]);

  useEffect(() => {
    if (!readOnly) return;
    micReqSeqRef.current += 1;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setRecording(false);
      setMicStatus(null);
    }
  }, [readOnly]);

  // Ctrl+K / Cmd+K focuses the integrated Workspace AI Dock when Command Palette is not active
  useEffect(() => {
    if (variant !== "dock") return;
    function onGlobalKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        if (
          e.defaultPrevented ||
          document.querySelector('[aria-modal="true"]') ||
          document.querySelector('[data-command-palette-active="true"]')
        ) {
          return;
        }
        e.preventDefault();
        setExpanded(true);
        textareaRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, [variant]);

  // Always stop active microphone stream and abort pending fetches on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      micReqSeqRef.current += 1;
      requestAbortRef.current?.abort();
      requestSeqRef.current += 1;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, []);

  async function startPushToTalk() {
    if (readOnly || busy || isRequestingMicRef.current || recording) return;
    isRequestingMicRef.current = true;
    const micSeq = ++micReqSeqRef.current;
    setErrorMsg(null);
    setMicStatus("Requesting browser microphone permission (hardware check only — mock STT active)...");
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        setMicStatus("Browser microphone unavailable; use Mock EN/KM Voice or type a command.");
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!isMountedRef.current || micSeq !== micReqSeqRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
      streamRef.current = stream;
      setRecording(true);
      setMicStatus(
        `Mic active (${inputLanguage === "km" ? "ខ្មែរ km-KH" : "English en-US"}) — hardware capture check only. Click Stop to run deterministic MockSpeechAdapter (isMock: true).`,
      );
    } catch {
      if (isMountedRef.current && micSeq === micReqSeqRef.current) {
        setMicStatus("Microphone permission denied or unavailable. Text controls remain active.");
      }
    } finally {
      isRequestingMicRef.current = false;
    }
  }

  async function stopPushToTalk(fixtureId?: string) {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setRecording(false);
    setMicStatus(null);
    await simulateVoiceFixture(fixtureId ?? (inputLanguage === "km" ? "km-bold-selection" : "en-bold-selection"));
  }

  async function simulateVoiceFixture(fixtureId: string) {
    if (busy) return;
    requestAbortRef.current?.abort();
    const controller = new AbortController();
    requestAbortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setErrorMsg(null);
    setIsTranscribing(true);
    const lang = fixtureId.startsWith("km-") ? "km-KH" : "en-US";
    try {
      const res = await fetch("/api/speech/transcribe", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        signal: controller.signal,
        body: JSON.stringify({
          provider: "mock",
          language: lang,
          mode,
          fixtureId,
        }),
      });
      if (seq !== requestSeqRef.current) return;
      const data = await safeReadJson(res);
      if (seq !== requestSeqRef.current) return;
      if (res.status === 401) {
        onUnauthorized?.();
        setErrorMsg("Session expired. Please sign in again.");
        return;
      }
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Speech transcription failed"));
        return;
      }
      const rec = data.recognition as SpeechRecognitionResult;
      setRecognitionMeta(rec);
      setInputLanguage(lang === "km-KH" ? "km" : "en");
      setSource("voice_command");
      setVoiceEdited(false);
      setCommand(rec.transcript);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq === requestSeqRef.current) {
        setErrorMsg("Network error contacting speech transcription API.");
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setIsTranscribing(false);
      }
    }
  }

  async function handlePlan() {
    if (readOnly || busy || !command.trim()) return;
    requestAbortRef.current?.abort();
    const controller = new AbortController();
    requestAbortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setErrorMsg(null);
    setProposal(null);
    setIsPlanning(true);
    try {
      // Honor interaction mode cleanly (M16):
      // - contextual: attach blockId + NFC selectedText + NFC startOffset/endOffset
      // - dictation: convert plain dictated text into explicit insert_text command when not already a command
      // - command: send document-level command with blockId target (no accidental partial range overwrite)
      const normalizedCmd = command.normalize("NFC").trim();
      const effectiveCommand =
        mode === "dictation"
          ? `insert "${normalizedCmd.replace(/"/g, "'").slice(0, 1990)}"`
          : normalizedCmd;

      const selectionPayload =
        mode === "contextual" && selectionBlockId
          ? {
              blockId: selectionBlockId,
              ...(selectedText ? { selectedText: selectedText.normalize("NFC") } : {}),
              ...(typeof selectionStartOffset === "number" &&
              typeof selectionEndOffset === "number" &&
              selectionEndOffset > selectionStartOffset
                ? { startOffset: selectionStartOffset, endOffset: selectionEndOffset }
                : {}),
            }
          : selectionBlockId
            ? { blockId: selectionBlockId }
            : undefined;

      const res = await fetch(`/api/documents/${encodeURIComponent(documentId)}/ai/plan`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        signal: controller.signal,
        body: JSON.stringify({
          command: effectiveCommand,
          expectedRevision: revision,
          inputLanguage,
          outputLanguage,
          source,
          selection: selectionPayload,
        }),
      });
      if (seq !== requestSeqRef.current) return;
      const data = await safeReadJson(res);
      if (seq !== requestSeqRef.current) return;
      if (res.status === 401) {
        onUnauthorized?.();
        setErrorMsg("Session expired. Please sign in again.");
        return;
      }
      if (res.status === 409) {
        const msg = String(data.error ?? "Revision conflict — reloading latest document.");
        setErrorMsg(msg);
        onRevisionConflict?.(msg);
        return;
      }
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to plan AI operation"));
        return;
      }
      setProposal(data.proposal as DocumentOperationProposal);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq === requestSeqRef.current) {
        setErrorMsg("Network error planning AI operation.");
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setIsPlanning(false);
      }
    }
  }

  async function handleApply() {
    if (!proposal || readOnly || busy) return;
    if (
      hasUnsavedChanges &&
      typeof window.confirm === "function" &&
      !window.confirm(
        "You have unsaved manual changes on this document. Applying the AI proposal will reload from the server and discard unsaved local edits. Continue?",
      )
    ) {
      return;
    }
    requestAbortRef.current?.abort();
    const controller = new AbortController();
    requestAbortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setErrorMsg(null);
    setIsApplying(true);
    try {
      const res = await fetch(`/api/documents/${encodeURIComponent(documentId)}/ai/apply`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        signal: controller.signal,
        body: JSON.stringify({ proposal, approved: true }),
      });
      if (seq !== requestSeqRef.current) return;
      const data = await safeReadJson(res);
      if (seq !== requestSeqRef.current) return;
      if (res.status === 401) {
        onUnauthorized?.();
        setErrorMsg("Session expired. Please sign in again.");
        return;
      }
      if (res.status === 409) {
        const msg = String(data.error ?? "Document changed before approval — reload and re-plan.");
        setProposal(null);
        setErrorMsg(msg);
        onRevisionConflict?.(msg);
        return;
      }
      if (!res.ok) {
        setErrorMsg(formatApiErrorMessage(res, data, "Failed to apply AI operation"));
        return;
      }
      setProposal(null);
      await onDocumentUpdated(data.document as StudioDocument | undefined);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq === requestSeqRef.current) {
        setErrorMsg("Network error applying AI operation.");
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setIsApplying(false);
      }
    }
  }

  async function handleUndoLast() {
    if (readOnly || busy || revision <= 1) return;
    requestAbortRef.current?.abort();
    const controller = new AbortController();
    requestAbortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setErrorMsg(null);
    setIsPlanning(true);
    try {
      const planRes = await fetch(`/api/documents/${encodeURIComponent(documentId)}/ai/plan`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        signal: controller.signal,
        body: JSON.stringify({
          command: inputLanguage === "km" ? "មិនធ្វើវិញ" : "undo",
          expectedRevision: revision,
          inputLanguage,
          outputLanguage,
          source: "typed_ai",
        }),
      });
      if (seq !== requestSeqRef.current) return;
      const planData = await safeReadJson(planRes);
      if (seq !== requestSeqRef.current) return;
      if (planRes.status === 401) {
        onUnauthorized?.();
        setErrorMsg("Session expired. Please sign in again.");
        return;
      }
      if (planRes.status === 409) {
        const msg = String(planData.error ?? "Revision changed — reload before undoing.");
        setErrorMsg(msg);
        onRevisionConflict?.(msg);
        return;
      }
      if (!planRes.ok) {
        setErrorMsg(formatApiErrorMessage(planRes, planData, "Undo failed"));
        return;
      }
      setProposal(planData.proposal as DocumentOperationProposal);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq === requestSeqRef.current) {
        setErrorMsg("Network error planning undo operation.");
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setIsPlanning(false);
      }
    }
  }

  const selectedMcpToolMeta = mcpTools.find((t) => t.name === mcpSelectedTool) ?? mcpTools[0];

  function extractMcpTrace(payload: Record<string, unknown>): EmbeddedMcpTraceStep[] {
    if (!Array.isArray(payload.trace)) return [];
    return payload.trace.filter((item): item is EmbeddedMcpTraceStep => Boolean(item && typeof item === "object"));
  }

  async function loadEmbeddedMcpCatalog() {
    setMcpToolsLoading(true);
    setMcpNotice(null);
    setMcpPolicyBanner(null);
    try {
      const [toolsRes, connectorsRes] = await Promise.all([
        fetch("/api/ai/agent/tools", {
          credentials: "include",
          headers: { ...apiHeaders },
        }),
        fetch("/api/ai/agent/connectors", {
          credentials: "include",
          headers: { ...apiHeaders },
        }),
      ]);
      if (toolsRes.status === 401 || connectorsRes.status === 401) {
        onUnauthorized?.();
        return;
      }
      if (toolsRes.ok) {
        const toolsData = await safeReadJson(toolsRes);
        if (typeof toolsData.externalConnectorsEnabled === "boolean") {
          setMcpExternalEnabled(toolsData.externalConnectorsEnabled);
        }
        if (Array.isArray(toolsData.tools) && toolsData.tools.length > 0) {
          const validTools = toolsData.tools.filter(
            (t): t is EmbeddedMcpToolSummary =>
              Boolean(t && typeof t === "object" && typeof (t as { name?: unknown }).name === "string"),
          );
          if (validTools.length > 0) {
            setMcpTools(validTools);
            const readOnlyOnly = validTools.filter((t) => isMcpToolReadOnly(t));
            if (readOnlyOnly.length > 0 && !readOnlyOnly.some((t) => t.name === mcpSelectedTool)) {
              const firstReadTool = readOnlyOnly[0];
              if (firstReadTool) setMcpSelectedTool(firstReadTool.name);
            }
          }
        }
      } else {
        const errData = await safeReadJson(toolsRes);
        setMcpNotice(formatApiErrorMessage(toolsRes, errData, "Embedded MCP tool catalog unavailable"));
      }

      if (connectorsRes.ok) {
        const connData = await safeReadJson(connectorsRes);
        if (typeof connData.externalConnectorsEnabled === "boolean") {
          setMcpExternalEnabled(connData.externalConnectorsEnabled);
        }
        if (Array.isArray(connData.connectors)) {
          setMcpConnectors(
            connData.connectors.filter(
              (c): c is EmbeddedMcpConnectorItem =>
                Boolean(c && typeof c === "object" && typeof (c as { connectorId?: unknown }).connectorId === "string"),
            ),
          );
        }
      }
    } catch {
      setMcpNotice("Embedded MCP endpoints unavailable in current mock/offline mode.");
    } finally {
      setMcpToolsLoading(false);
    }
  }

  function buildInspectPayload(toolName: string): Record<string, unknown> {
    const trimmedQuery = mcpQuery.trim();
    switch (toolName) {
      case "get_document":
      case "get_document_outline":
      case "list_document_versions":
      case "check_document_export_readiness":
        return { tool: toolName, args: { documentId } };
      case "diff_document_versions":
        return {
          tool: toolName,
          args: { documentId, fromRevision: 1, toRevision: Math.max(1, revision) },
        };
      case "search_documents_content":
        return { tool: toolName, args: { query: trimmedQuery || "report" } };
      case "list_documents":
        return { tool: toolName, args: trimmedQuery ? { q: trimmedQuery } : {} };
      case "get_spreadsheet_summary":
        return trimmedQuery
          ? { tool: toolName, args: { workbookId: trimmedQuery } }
          : { documentId };
      default:
        return { tool: toolName, args: {} };
    }
  }

  async function handleMcpInspect() {
    if (mcpBusy || !documentId || !isMcpToolReadOnly(selectedMcpToolMeta)) return;
    setMcpBusy(true);
    setMcpNotice(null);
    setMcpPolicyBanner(null);
    try {
      const payload = buildInspectPayload(mcpSelectedTool);
      const res = await fetch("/api/ai/agent/inspect", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (res.status === 423) {
        setMcpPolicyBanner(formatApiErrorMessage(res, data, "Policy blocked MCP inspect"));
        return;
      }
      if (!res.ok) {
        setMcpNotice(formatApiErrorMessage(res, data, "MCP inspect failed"));
        return;
      }
      setMcpInspectResult(data.result ?? data);
      setMcpTrace(extractMcpTrace(data));
      setMcpNotice(`Inspected via ${mcpSelectedTool} (read-only, no persistent mutation).`);
    } catch {
      setMcpNotice("Network error executing MCP inspect.");
    } finally {
      setMcpBusy(false);
    }
  }

  async function handleMcpPlan() {
    if (readOnly || mcpBusy || !mcpPlanCommand.trim()) return;
    setMcpBusy(true);
    setMcpNotice(null);
    setMcpPolicyBanner(null);
    try {
      const res = await fetch("/api/ai/agent/plan", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          tool: "plan_document_edit",
          documentId,
          command: mcpPlanCommand.trim(),
          expectedRevision: revision,
          inputLanguage,
          outputLanguage,
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (res.status === 409) {
        const msg = String(data.error ?? "Revision changed — reload before planning via MCP.");
        setMcpNotice(msg);
        onRevisionConflict?.(msg);
        return;
      }
      if (res.status === 423) {
        setMcpPolicyBanner(formatApiErrorMessage(res, data, "Policy blocked MCP plan"));
        return;
      }
      if (!res.ok) {
        setMcpNotice(formatApiErrorMessage(res, data, "MCP plan failed"));
        return;
      }
      const nextTrace = extractMcpTrace(data);
      if (nextTrace.length > 0) setMcpTrace(nextTrace);
      setMcpPlanPreview(data.proposal ?? data);
      if (
        data.proposal &&
        typeof data.proposal === "object" &&
        typeof (data.proposal as { documentId?: unknown }).documentId === "string"
      ) {
        setMcpPlanProposal(data.proposal as DocumentOperationProposal);
      } else {
        setMcpPlanProposal(null);
      }
      setMcpNotice("MCP proposal planned (explicit human approval required before applying).");
    } catch {
      setMcpNotice("Network error planning via Embedded MCP.");
    } finally {
      setMcpBusy(false);
    }
  }

  async function handleMcpApply() {
    if (readOnly || mcpBusy || !mcpPlanProposal) return;
    setMcpBusy(true);
    setMcpNotice(null);
    setMcpPolicyBanner(null);
    try {
      const res = await fetch("/api/ai/agent/apply", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          documentId,
          proposal: mcpPlanProposal,
          approved: true,
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (res.status === 409) {
        const msg = String(data.error ?? "Revision conflict while applying MCP proposal.");
        setMcpNotice(msg);
        onRevisionConflict?.(msg);
        return;
      }
      if (res.status === 423) {
        setMcpPolicyBanner(formatApiErrorMessage(res, data, "Policy blocked MCP apply"));
        return;
      }
      if (!res.ok) {
        setMcpNotice(formatApiErrorMessage(res, data, "MCP apply failed"));
        return;
      }
      const updatedDoc = data.document as StudioDocument | undefined;
      setMcpPlanProposal(null);
      setMcpPlanPreview(null);
      setMcpPlanCommand("");
      setMcpNotice("Approved & applied MCP proposal to document.");
      await (onDocumentApplied ?? onDocumentUpdated)(updatedDoc);
    } catch {
      setMcpNotice("Network error applying MCP proposal.");
    } finally {
      setMcpBusy(false);
    }
  }

  async function handleRegisterConnector() {
    if (readOnly || mcpBusy || !mcpConnectorName.trim() || !mcpConnectorUrl.trim()) return;
    setMcpBusy(true);
    setMcpNotice(null);
    setMcpPolicyBanner(null);
    try {
      const res = await fetch("/api/ai/agent/connectors", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({
          name: mcpConnectorName.trim(),
          endpointUrl: mcpConnectorUrl.trim(),
          transport: "streamable_http",
          enabled: false,
          authMode: "oauth2_pkce",
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (!res.ok) {
        setMcpNotice(formatApiErrorMessage(res, data, "Failed to register connector"));
        return;
      }
      setMcpConnectorName("");
      setMcpConnectorUrl("");
      setMcpNotice("Registered external MCP connector metadata (disabled fail-closed by default).");
      await loadEmbeddedMcpCatalog();
    } catch {
      setMcpNotice("Network error registering external connector.");
    } finally {
      setMcpBusy(false);
    }
  }

  async function handleTestConnector(connectorId: string) {
    if (readOnly || mcpBusy) return;
    setMcpBusy(true);
    setMcpPolicyBanner(null);
    try {
      const res = await fetch(`/api/ai/agent/connectors/${encodeURIComponent(connectorId)}/test`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        body: JSON.stringify({}),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await safeReadJson(res);
      if (res.status === 423) {
        setMcpPolicyBanner(
          `Policy Locked (423 ${String(data.code ?? "EXTERNAL_MCP_DISABLED")}): ${String(
            data.error ?? "External MCP connectors are disabled fail-closed until MCP_EXTERNAL_CONNECTORS_ENABLED=true.",
          )}`,
        );
        return;
      }
      if (!res.ok) {
        setMcpNotice(formatApiErrorMessage(res, data, "Connector test failed"));
        return;
      }
      setMcpNotice(String(data.notice ?? "External endpoint validated."));
    } catch {
      setMcpNotice("Network error testing external connector.");
    } finally {
      setMcpBusy(false);
    }
  }

  useEffect(() => {
    if (openMcpSignal <= 0) return;
    setExpanded(true);
    setMcpExpanded(true);
    void loadEmbeddedMcpCatalog();
  }, [openMcpSignal]);

  const isDock = variant === "dock";
  const readOnlyTooltip = "Read-only role active: AI & voice document mutations are disabled.";
  const aiActive = isPlanning || isApplying || isTranscribing || mcpBusy || mcpToolsLoading;
  const thinkingState = isTranscribing
    ? "streaming"
    : mcpBusy
      ? "tool-running"
      : isPlanning || isApplying
        ? "thinking"
        : mcpToolsLoading
          ? "queued"
          : proposal || mcpPlanProposal
            ? "awaiting-approval"
            : "idle";
  const activePrompt = mcpPlanCommand || command;
  const thinkingSummary = isPlanning
    ? "Planning deterministic document edit preview..."
    : isApplying
      ? "Applying approved operation under optimistic revision lock..."
      : mcpBusy
        ? `Executing Embedded MCP tool (${mcpSelectedTool})...`
        : mcpToolsLoading
          ? "Loading Embedded MCP catalog and external gate posture..."
          : "";

  return (
    <section
      className={isDock ? `ai-workspace-dock ${expanded ? "is-expanded" : "is-compact"}` : "ai-panel"}
      aria-label="AI and Voice Assistant"
      data-ai-component-id="ai-voice-dock"
      data-tour-id="ai-voice-dock"
      data-testid="ai-voice-dock"
    >
      <div className="panel-header-row">
        <div className="row-actions wrap">
          <ThinkingIndicator
            placement={isDock ? "floating" : "chat"}
            state={thinkingState}
            size={20}
            theme={effectiveThemeMode}
            workspaceMotionSpeed={themeCtx?.motionSpeed}
            accentPrimary={themeCtx?.accent}
            accentSecondary={themeCtx?.presetMeta.secondaryAccent}
            prompt={activePrompt}
            toolName={mcpExpanded ? mcpSelectedTool : undefined}
            decorative={!aiActive}
            showLabel={aiActive}
            data-testid="ai-dock-thinking-indicator"
          />
          <strong>AI &amp; Voice Assistant</strong>
          <span className="badge badge-warn">Mock Speech · Local Planner</span>
          <span className="meta-caption">
            Target: <code>{selectionBlockId ?? "auto"}</code>
            {typeof selectionGraphemeCount === "number" && selectionGraphemeCount > 0
              ? ` · ${selectionGraphemeCount} graphemes`
              : ""}
            {mode === "contextual" &&
            typeof selectionStartOffset === "number" &&
            typeof selectionEndOffset === "number" &&
            selectionEndOffset > selectionStartOffset
              ? ` · [${selectionStartOffset}..${selectionEndOffset}]`
              : ""}
          </span>
        </div>
        {isDock && (
          <button
            type="button"
            className="btn btn-compact"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? "Compact Dock" : "Expand AI Controls"}
          </button>
        )}
      </div>

      {thinkingSummary && (
        <ThinkingBlock
          text={thinkingSummary}
          active={aiActive}
          prompt={activePrompt}
          toolName={mcpExpanded ? mcpSelectedTool : undefined}
          theme={effectiveThemeMode}
        />
      )}

      {proposal && (
        <div className="preview-card dock-proposal-card">
          <div className="panel-header-row">
            <strong>Proposed Action: {proposal.action}</strong>
            <span className="badge">Risk: {proposal.riskLevel}</span>
          </div>
          <div>{proposal.explanation}</div>
          <div className="meta-caption">
            Rev {proposal.expectedRevision} · Source: {proposal.source}
          </div>
          <div className="proposal-diff-box">
            <div className="diff-before">Before: {proposal.previewDiff.beforeText}</div>
            <div className="diff-after">After: {proposal.previewDiff.afterText}</div>
          </div>
          <div className="row-actions">
            <button
              type="button"
              className="btn primary"
              disabled={busy || readOnly}
              title={readOnly ? readOnlyTooltip : "Approve and apply the planned edit to the document"}
              onClick={() => void handleApply()}
            >
              {isApplying ? "Applying..." : "Approve & Apply"}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => setProposal(null)}>
              Reject
            </button>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="banner-error" role="alert">
          {errorMsg}
        </div>
      )}

      {readOnly && (
        <div id="ai-dock-readonly-notice" className="notice-readonly" role="status">
          Read-only role active: AI &amp; voice document mutations are disabled server-side and client-side.
        </div>
      )}

      {expanded && (
        <>
          <div className="notice-mock" role="note">
            <strong>Explicit Mock Disclosure (isMock: true):</strong> Voice buttons invoke the deterministic{" "}
            <code>MockSpeechAdapter</code>; external cloud STT/LLM adapters fail closed (HTTP 423) until authorized.
            Every mutation still enforces live backend RBAC, revision locks (409), and explicit preview approval.
          </div>

          <div className={isDock ? "dock-controls-grid" : "panel-grid-2"}>
            <label className="field-label">
              Input Language
              <select
                className="select-control full-width-control"
                value={inputLanguage}
                onChange={(e) => setInputLanguage(e.target.value as "en" | "km")}
              >
                <option value="en">English (en-US)</option>
                <option value="km">ខ្មែរ (km-KH)</option>
              </select>
            </label>
            <label className="field-label">
              Output Language
              <select
                className="select-control full-width-control"
                value={outputLanguage}
                onChange={(e) => setOutputLanguage(e.target.value as "match" | "en" | "km")}
              >
                <option value="match">Match Input</option>
                <option value="en">English</option>
                <option value="km">ខ្មែរ (Khmer)</option>
              </select>
            </label>
            <label className="field-label">
              Interaction Mode
              <select
                className="select-control full-width-control"
                value={mode}
                onChange={(e) => setMode(e.target.value as "command" | "dictation" | "contextual")}
              >
                <option value="contextual">Contextual (Selected Range / Block)</option>
                <option value="command">Command Mode (Block / Document)</option>
                <option value="dictation">Dictation Mode (Insert Text)</option>
              </select>
            </label>
          </div>

          <div className="preview-card">
            <div className="strong-text">Active Selection Target</div>
            <div className="selection-excerpt">
              {selectedText ? `"${selectedText}"` : "(Whole target block if no range highlighted)"}
            </div>
          </div>
        </>
      )}

      <div className="dock-command-row">
        <label className="field-label dock-input-wrap">
          <span>
            Editable Transcript / Typed Instruction{" "}
            {source === "voice_command" && (
              <span className="badge badge-ok">{voiceEdited ? "Voice (edited)" : "Voice"}</span>
            )}
          </span>
          <textarea
            ref={textareaRef}
            rows={expanded ? 3 : 2}
            maxLength={2000}
            className="input-field command-textarea"
            disabled={readOnly || busy}
            aria-describedby={readOnly ? "ai-dock-readonly-notice" : undefined}
            title={readOnly ? readOnlyTooltip : undefined}
            placeholder="e.g. make bold | insert 3x3 table | ធ្វើឱ្យដិត | បញ្ចូលតារាង ៣x៣ | Ctrl+Enter to plan"
            value={command}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                if (isImeComposing(e) || e.repeat) return;
                void handlePlan();
              }
            }}
            onChange={(e) => {
              const nextVal = e.target.value;
              setCommand(nextVal);
              // Preserve voice_command provenance when correcting a transcript; only reset when cleared (M16)
              if (!nextVal.trim()) {
                setSource("typed_ai");
                setVoiceEdited(false);
              } else if (source === "voice_command") {
                setVoiceEdited(true);
              }
            }}
          />
        </label>

        <div className="dock-action-stack">
          <div className="row-actions wrap">
            {!recording ? (
              <button
                type="button"
                className="btn"
                disabled={readOnly || busy}
                aria-describedby={readOnly ? "ai-dock-readonly-notice" : undefined}
                title={
                  readOnly
                    ? readOnlyTooltip
                    : "Tests browser microphone permission and runs MockSpeechAdapter (isMock: true) on stop"
                }
                onClick={() => void startPushToTalk()}
              >
                Mic Test (Mock STT)
              </button>
            ) : (
              <button type="button" className="btn primary" disabled={readOnly || busy} onClick={() => void stopPushToTalk()}>
                Stop &amp; Run Mock STT
              </button>
            )}
            <button
              type="button"
              className="btn"
              disabled={readOnly || busy}
              aria-describedby={readOnly ? "ai-dock-readonly-notice" : undefined}
              title={readOnly ? readOnlyTooltip : "Simulate English voice command using MockSpeechAdapter"}
              onClick={() => void simulateVoiceFixture("en-translate-khmer")}
            >
              {isTranscribing ? "Transcribing..." : "Mock EN Voice"}
            </button>
            <button
              type="button"
              className="btn"
              disabled={readOnly || busy}
              aria-describedby={readOnly ? "ai-dock-readonly-notice" : undefined}
              title={readOnly ? readOnlyTooltip : "Simulate Khmer voice command using MockSpeechAdapter"}
              onClick={() => void simulateVoiceFixture("km-insert-table")}
            >
              {isTranscribing ? "Transcribing..." : "Mock KM Voice"}
            </button>
          </div>
          <div className="row-actions">
            <button
              type="button"
              className="btn primary"
              disabled={readOnly || busy || !command.trim()}
              aria-describedby={readOnly ? "ai-dock-readonly-notice" : undefined}
              title={
                readOnly
                  ? readOnlyTooltip
                  : !command.trim()
                    ? "Enter or transcribe an instruction first (Ctrl+Enter to plan)."
                    : "Preview deterministic AI plan before applying (Ctrl+Enter)"
              }
              onClick={() => void handlePlan()}
            >
              {isPlanning ? "Planning..." : "Plan Operation"}
            </button>
            <button
              type="button"
              className="btn"
              disabled={readOnly || busy || revision <= 1}
              aria-describedby={readOnly ? "ai-dock-readonly-notice" : undefined}
              title={
                readOnly
                  ? readOnlyTooltip
                  : revision <= 1
                    ? "No earlier revision to undo on revision 1."
                    : "Plan a non-destructive undo of the last change"
              }
              onClick={() => void handleUndoLast()}
            >
              Undo Last Change
            </button>
          </div>
        </div>
      </div>

      {micStatus && (
        <div className="mic-status-text" role="status">
          {micStatus}
        </div>
      )}

      {recognitionMeta && (
        <div className="recognition-meta-box">
          Provider: <strong>{recognitionMeta.provider}</strong> ·{" "}
          <strong>{recognitionMeta.isMock ? "SIMULATED (isMock: true)" : "LIVE"}</strong>
          {recognitionMeta.disclaimer ? ` · ${recognitionMeta.disclaimer}` : ""}
        </div>
      )}

      <div
        className="mcp-drawer-section"
        data-tour-id="embedded-mcp-panel"
        data-testid="embedded-mcp-panel"
      >
        <div className="mcp-drawer-header">
          <button
            type="button"
            className="secondary-btn small-btn mcp-drawer-toggle"
            aria-expanded={mcpExpanded}
            onClick={() => {
              const next = !mcpExpanded;
              setMcpExpanded(next);
              if (next) {
                void loadEmbeddedMcpCatalog();
              }
            }}
          >
            Embedded MCP Tools &amp; Trace
          </button>
          <span className="mcp-mode-chip">
            {mcpExternalEnabled ? "External MCP Enabled" : "External MCP Fail-Closed (423)"}
          </span>
        </div>

        {mcpExpanded && (
          <div className="mcp-drawer-body">
            {mcpToolsLoading && (
              <div className="panel-note" role="status">
                Loading embedded MCP tools and connectors...
              </div>
            )}
            {mcpNotice && (
              <div className="panel-note" role="status">
                {mcpNotice}
              </div>
            )}
            {mcpPolicyBanner && (
              <div className="mcp-policy-banner" role="alert">
                {mcpPolicyBanner}
              </div>
            )}

            <div className="mcp-controls-grid">
              <label className="mcp-field-label">
                <span>MCP Tool</span>
                <select
                  aria-label="Embedded MCP Tool"
                  className="select-field"
                  value={mcpSelectedTool}
                  onChange={(e) => setMcpSelectedTool(e.target.value)}
                >
                  {mcpTools
                    .filter((tool) => isMcpToolReadOnly(tool))
                    .map((tool) => (
                      <option key={tool.name} value={tool.name}>
                        {tool.name} (read-only)
                      </option>
                    ))}
                </select>
              </label>

              <label className="mcp-field-label">
                <span>Inspect Query / Target ID (optional)</span>
                <input
                  type="text"
                  className="input-field"
                  aria-label="Embedded MCP Inspect Query"
                  placeholder="Search term or workbookId..."
                  value={mcpQuery}
                  onChange={(e) => setMcpQuery(e.target.value)}
                />
              </label>
            </div>

            {selectedMcpToolMeta && (
              <div className="mcp-badge-row">
                <span className={`mcp-risk-badge ${isMcpToolReadOnly(selectedMcpToolMeta) ? "risk-read" : "risk-proposal"}`}>
                  {isMcpToolReadOnly(selectedMcpToolMeta) ? "Read-Only Inspect" : "Two-Tier Proposal"}
                </span>
                <span className="mcp-risk-badge">
                  {doesMcpToolRequireApproval(selectedMcpToolMeta) ? "Requires Explicit Approval" : "No Mutation"}
                </span>
                {selectedMcpToolMeta.studio && (
                  <span className="mcp-risk-badge">Studio: {selectedMcpToolMeta.studio}</span>
                )}
                <span className="panel-note">{selectedMcpToolMeta.description}</span>
              </div>
            )}

            <div className="button-row">
              <button
                type="button"
                className="secondary-btn small-btn"
                disabled={mcpBusy || !documentId || !isMcpToolReadOnly(selectedMcpToolMeta)}
                onClick={() => void handleMcpInspect()}
              >
                Inspect via MCP
              </button>
              <button
                type="button"
                className="secondary-btn small-btn"
                disabled={mcpToolsLoading}
                onClick={() => void loadEmbeddedMcpCatalog()}
              >
                Refresh MCP Tools
              </button>
            </div>

            <div className="mcp-plan-box">
              <label className="mcp-field-label">
                <span>MCP Proposal Command</span>
                <input
                  type="text"
                  className="input-field"
                  aria-label="MCP Proposal Command"
                  placeholder="e.g. Summarize Q2 revenue highlights in formal Khmer"
                  value={mcpPlanCommand}
                  disabled={readOnly || mcpBusy}
                  onChange={(e) => setMcpPlanCommand(e.target.value)}
                />
              </label>
              <div className="button-row">
                <button
                  type="button"
                  className="primary-btn small-btn"
                  disabled={readOnly || mcpBusy || !mcpPlanCommand.trim()}
                  onClick={() => void handleMcpPlan()}
                >
                  Plan via Embedded MCP
                </button>
                {mcpPlanProposal && (
                  <button
                    type="button"
                    className="primary-btn small-btn"
                    disabled={readOnly || mcpBusy}
                    onClick={() => void handleMcpApply()}
                  >
                    Approve &amp; Apply MCP Plan
                  </button>
                )}
              </div>
            </div>

            {mcpPlanPreview !== null && (
              <div className="preview-card mcp-result-box">
                <div className="panel-header-row">
                  <strong>MCP Proposal Ready</strong>
                  <span className="mcp-risk-badge risk-proposal">Approval Required</span>
                </div>
                <pre className="mcp-json-pre">{JSON.stringify(mcpPlanPreview, null, 2)}</pre>
              </div>
            )}

            {mcpInspectResult !== null && (
              <div className="mcp-result-box">
                <div className="mcp-result-title">Read-Only Inspect Result</div>
                <pre className="mcp-json-pre">{JSON.stringify(mcpInspectResult, null, 2)}</pre>
              </div>
            )}

            {mcpTrace.length > 0 && (
              <div className="mcp-trace-list" aria-label="Embedded MCP Execution Trace">
                <div className="mcp-result-title">Execution Trace ({mcpTrace.length})</div>
                {mcpTrace.map((step, idx) => (
                  <div key={`${step.tool ?? step.step ?? "step"}-${idx}`} className="mcp-trace-item">
                    <span>{step.tool ?? step.step ?? `Step ${idx + 1}`}</span>
                    <span>
                      {step.outcome ?? step.status ?? "ok"}
                      {typeof step.durationMs === "number" ? ` · ${step.durationMs}ms` : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="mcp-connectors-box">
              <div className="mcp-result-title">External MCP Connectors</div>
              <div className="mcp-controls-grid">
                <input
                  type="text"
                  className="input-field"
                  aria-label="Connector Name"
                  placeholder="Connector name"
                  value={mcpConnectorName}
                  onChange={(e) => setMcpConnectorName(e.target.value)}
                />
                <input
                  type="text"
                  className="input-field"
                  aria-label="Connector Endpoint URL"
                  placeholder="https://mcp.partner.example/stream"
                  value={mcpConnectorUrl}
                  onChange={(e) => setMcpConnectorUrl(e.target.value)}
                />
              </div>
              <div className="button-row">
                <button
                  type="button"
                  className="secondary-btn small-btn"
                  disabled={mcpBusy || readOnly || !mcpConnectorName.trim() || !mcpConnectorUrl.trim()}
                  onClick={() => void handleRegisterConnector()}
                >
                  Register Connector
                </button>
              </div>
              {mcpConnectors.length > 0 && (
                <div className="mcp-connectors-list">
                  {mcpConnectors.map((conn) => (
                    <div key={conn.connectorId} className="mcp-connector-row">
                      <div>
                        <strong>{conn.name}</strong>
                        <div className="panel-note">
                          {conn.endpointUrl} · {conn.transport} · {conn.enabled ? "Enabled" : "Disabled"}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="secondary-btn small-btn"
                        disabled={mcpBusy || readOnly}
                        onClick={() => void handleTestConnector(conn.connectorId)}
                      >
                        Test Connection
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export const AiVoicePanel = memo(AiVoicePanelInner);
