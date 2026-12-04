import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  buildSafeOverrideStylesheet,
  sanitizeCssVarsMap,
  sanitizeCustomCssDeclarations,
  visualEditorApi,
  VisualEditorApiError,
  type ActiveComponentOverride,
  type AnnotationItem,
  type EditableComponentDefinition,
  type EditorInteractionMode,
  type VisualEditProposalRecord,
  type VisualEditRevisionRecord,
} from "../services/aiVisualEditor/visualEditorApi.ts";
import "../components/aiVisualEditor/AIVisualEditor.css";

const OVERRIDE_STYLE_ELEMENT_ID = "aios-visual-editor-overrides";

export interface AIVisualEditorContextValue {
  enabled: boolean;
  canEdit: boolean;
  role: string;
  isOpen: boolean;
  interactionMode: EditorInteractionMode;
  components: EditableComponentDefinition[];
  overrides: Record<string, ActiveComponentOverride>;
  hoveredComponentId: string | null;
  selectedComponentId: string | null;
  selectedDefinition: EditableComponentDefinition | null;
  selectedParentId: string | null;
  annotations: AnnotationItem[];
  activeProposal: VisualEditProposalRecord | null;
  previewMode: "before" | "after";
  revisions: VisualEditRevisionRecord[];
  promptDraft: string;
  loading: boolean;
  applying: boolean;
  error: string | null;
  statusBanner: string | null;
  openEditor: (initialComponentId?: string) => void;
  closeEditor: () => void;
  toggleEditor: () => void;
  setInteractionMode: (mode: EditorInteractionMode) => void;
  setHoveredComponentId: (id: string | null) => void;
  selectComponent: (id: string) => void;
  selectParentComponent: () => void;
  setPromptDraft: (value: string) => void;
  addAnnotation: (item: AnnotationItem) => void;
  undoAnnotation: () => void;
  clearAnnotations: () => void;
  setPreviewMode: (mode: "before" | "after") => void;
  submitPrompt: (overridePrompt?: string) => Promise<void>;
  refineWithPrompt: (followUpPrompt: string) => Promise<void>;
  applyCurrentProposal: () => Promise<void>;
  discardCurrentProposal: () => Promise<void>;
  rollbackToRevision: (revisionId: string) => Promise<void>;
  resetSelectedComponent: () => Promise<void>;
  refreshOverrides: () => Promise<void>;
}

const AIVisualEditorContext = createContext<AIVisualEditorContextValue | null>(null);

export interface AIVisualEditorProviderProps {
  children: ReactNode;
  role?: string | null;
  apiHeaders?: Record<string, string>;
  activeRoute?: string;
  onUnauthorized?: () => void;
}

const EMPTY_HEADERS: Record<string, string> = {};

export function AIVisualEditorProvider({
  children,
  role = "viewer",
  apiHeaders = EMPTY_HEADERS,
  activeRoute = "/documents",
  onUnauthorized,
}: AIVisualEditorProviderProps) {
  const normalizedRole = (role ?? "viewer").toLowerCase();
  const canEdit = normalizedRole === "owner";
  const apiHeadersRef = useRef(apiHeaders);
  apiHeadersRef.current = apiHeaders;
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;

  const [enabled, setEnabled] = useState(true);
  const [isOpen, setIsOpen] = useState(false);
  const [interactionMode, setInteractionMode] = useState<EditorInteractionMode>("select");
  const [components, setComponents] = useState<EditableComponentDefinition[]>([]);
  const [overrides, setOverrides] = useState<Record<string, ActiveComponentOverride>>({});
  const [hoveredComponentId, setHoveredComponentId] = useState<string | null>(null);
  const [selectedComponentId, setSelectedComponentId] = useState<string | null>(null);
  const [selectedParentId, setSelectedParentId] = useState<string | null>(null);
  const [annotations, setAnnotations] = useState<AnnotationItem[]>([]);
  const [activeProposal, setActiveProposal] = useState<VisualEditProposalRecord | null>(null);
  const [previewMode, setPreviewMode] = useState<"before" | "after">("after");
  const [revisions, setRevisions] = useState<VisualEditRevisionRecord[]>([]);
  const [promptDraft, setPromptDraft] = useState("");
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const componentMap = useMemo(
    () => new Map(components.map((c) => [c.componentId, c])),
    [components],
  );

  const selectedDefinition = useMemo(
    () => (selectedComponentId ? componentMap.get(selectedComponentId) ?? null : null),
    [componentMap, selectedComponentId],
  );

  // Close editor immediately if role drops away from owner
  useEffect(() => {
    if (!canEdit && isOpen) {
      setIsOpen(false);
      setHoveredComponentId(null);
      setActiveProposal(null);
      setAnnotations([]);
    }
  }, [canEdit, isOpen]);

  const refreshOverrides = useCallback(async () => {
    try {
      const data = await visualEditorApi.getComponents(apiHeadersRef.current);
      setEnabled(true);
      setComponents(Array.isArray(data.components) ? data.components : []);
      setOverrides(data.overrides && typeof data.overrides === "object" ? data.overrides : {});
    } catch (err) {
      if (err instanceof VisualEditorApiError) {
        if (err.status === 401) {
          onUnauthorizedRef.current?.();
          return;
        }
        if (err.status === 404) {
          setEnabled(false);
          return;
        }
      }
      // Fallback to read-only /overrides endpoint if /components fails
      try {
        const ov = await visualEditorApi.getOverrides(apiHeadersRef.current);
        setOverrides(ov.overrides && typeof ov.overrides === "object" ? ov.overrides : {});
      } catch {
        // Ignore transient bootstrap fetch failure
      }
    }
  }, []);

  useEffect(() => {
    void refreshOverrides();
  }, [refreshOverrides, normalizedRole]);

  const effectiveOverrides = useMemo(() => {
    const merged: Record<string, ActiveComponentOverride> = { ...overrides };
    if (
      canEdit &&
      isOpen &&
      activeProposal &&
      activeProposal.status === "proposed"
    ) {
      if (previewMode === "after") {
        merged[activeProposal.componentId] = {
          componentId: activeProposal.componentId,
          cssVars: sanitizeCssVarsMap(activeProposal.proposedVars),
          customCss: sanitizeCustomCssDeclarations(activeProposal.proposedCss),
          revisionNumber: merged[activeProposal.componentId]?.revisionNumber ?? 0,
        };
      } else if (previewMode === "before") {
        if (!overrides[activeProposal.componentId]) {
          delete merged[activeProposal.componentId];
        }
      }
    }
    return merged;
  }, [activeProposal, canEdit, isOpen, overrides, previewMode]);

  // Apply strictly sanitized CSS vars & allowlisted CSS rules via textContent (never innerHTML)
  useEffect(() => {
    if (typeof document === "undefined") return;
    const cssText = buildSafeOverrideStylesheet(effectiveOverrides, components);
    let styleEl = document.getElementById(OVERRIDE_STYLE_ELEMENT_ID) as HTMLStyleElement | null;

    if (!cssText) {
      if (styleEl && styleEl.parentNode) {
        styleEl.textContent = "";
      }
      return;
    }

    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = OVERRIDE_STYLE_ELEMENT_ID;
      styleEl.setAttribute("data-ai-visual-editor-style", "true");
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = cssText;
  }, [components, effectiveOverrides]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const active = canEdit && isOpen && interactionMode === "select";
    document.body.classList.toggle("pm-ai-edit-selecting", active);
    return () => document.body.classList.remove("pm-ai-edit-selecting");
  }, [canEdit, interactionMode, isOpen]);

  const revisionsReqSeqRef = useRef(0);
  const refreshRevisions = useCallback(
    async (componentId: string) => {
      if (!canEdit) {
        setRevisions([]);
        return;
      }
      const seq = ++revisionsReqSeqRef.current;
      try {
        const data = await visualEditorApi.listRevisions(componentId, apiHeadersRef.current);
        if (seq === revisionsReqSeqRef.current) {
          setRevisions(Array.isArray(data.revisions) ? data.revisions : []);
        }
      } catch {
        if (seq === revisionsReqSeqRef.current) {
          setRevisions([]);
        }
      }
    },
    [canEdit],
  );

  const selectComponent = useCallback(
    (id: string) => {
      if (!canEdit) return;
      setSelectedComponentId(id);
      setError(null);
      setStatusBanner(null);
      setAnnotations([]);
      setActiveProposal((prev) => (prev && prev.componentId === id ? prev : null));
      if (typeof document !== "undefined") {
        const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id;
        const el = document.querySelector<HTMLElement>(`[data-ai-component-id="${escaped}"]`);
        const parentEl = el?.parentElement?.closest<HTMLElement>("[data-ai-component-id]") ?? null;
        setSelectedParentId(parentEl?.getAttribute("data-ai-component-id") ?? null);
      }
      if (interactionMode === "browse") {
        setInteractionMode("select");
      }
      void refreshRevisions(id);
    },
    [canEdit, interactionMode, refreshRevisions],
  );

  const selectParentComponent = useCallback(() => {
    if (selectedParentId) {
      selectComponent(selectedParentId);
    }
  }, [selectComponent, selectedParentId]);

  const openEditor = useCallback(
    (initialComponentId?: string) => {
      if (!enabled || !canEdit) return;
      setIsOpen(true);
      setInteractionMode("select");
      setError(null);
      if (initialComponentId) {
        selectComponent(initialComponentId);
      }
    },
    [canEdit, enabled, selectComponent],
  );

  const closeEditor = useCallback(() => {
    setIsOpen(false);
    setHoveredComponentId(null);
    setAnnotations([]);
    setError(null);
    setStatusBanner(null);
  }, []);

  const toggleEditor = useCallback(() => {
    if (!canEdit) return;
    if (isOpen) closeEditor();
    else openEditor();
  }, [canEdit, closeEditor, isOpen, openEditor]);

  useEffect(() => {
    if (!canEdit) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && event.key.toLowerCase() === "e") {
        event.preventDefault();
        toggleEditor();
        return;
      }
      if (!isOpen) return;
      if (event.key === "Escape") {
        if (interactionMode === "annotate") {
          setInteractionMode("select");
        } else {
          closeEditor();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canEdit, closeEditor, interactionMode, isOpen, toggleEditor]);

  const submitPrompt = useCallback(
    async (overridePrompt?: string) => {
      if (!canEdit) {
        setError("Only Workspace Owners can propose visual edits.");
        return;
      }
      if (!selectedComponentId) {
        setError("Select a component first.");
        return;
      }
      const text = (overridePrompt ?? promptDraft).trim();
      if (!text) {
        setError("Describe the visual change you want to make.");
        return;
      }

      setLoading(true);
      setError(null);
      setStatusBanner(null);

      try {
        const res = await visualEditorApi.propose(
          {
            componentId: selectedComponentId,
            route: activeRoute,
            prompt: text,
            annotations,
          },
          apiHeadersRef.current,
        );
        setActiveProposal(res.proposal);
        setPreviewMode("after");
        if (interactionMode === "annotate") {
          setInteractionMode("select");
        }
      } catch (err) {
        if (err instanceof VisualEditorApiError && err.status === 401) {
          onUnauthorizedRef.current?.();
          return;
        }
        setError(err instanceof Error ? err.message : "Could not generate visual edit proposal.");
      } finally {
        setLoading(false);
      }
    },
    [
      activeRoute,
      annotations,
      canEdit,
      interactionMode,
      promptDraft,
      selectedComponentId,
    ],
  );

  const refineWithPrompt = useCallback(
    async (followUpPrompt: string) => {
      if (!canEdit || !activeProposal) return;
      const text = followUpPrompt.trim();
      if (!text) return;

      setLoading(true);
      setError(null);
      try {
        const res = await visualEditorApi.refineProposal(
          activeProposal.proposalId,
          { prompt: text, annotations },
          apiHeadersRef.current,
        );
        setActiveProposal(res.proposal);
        setPreviewMode("after");
      } catch (err) {
        if (err instanceof VisualEditorApiError && err.status === 401) {
          onUnauthorizedRef.current?.();
          return;
        }
        setError(err instanceof Error ? err.message : "Failed to refine proposal.");
      } finally {
        setLoading(false);
      }
    },
    [activeProposal, annotations, canEdit],
  );

  const applyCurrentProposal = useCallback(async () => {
    if (!canEdit || !activeProposal) return;
    setApplying(true);
    setError(null);
    try {
      const res = await visualEditorApi.applyProposal(
        activeProposal.proposalId,
        apiHeadersRef.current,
      );
      setOverrides(res.overrides && typeof res.overrides === "object" ? res.overrides : {});
      setActiveProposal(null);
      setAnnotations([]);
      setStatusBanner(`Applied: ${activeProposal.summary}`);
      void refreshRevisions(activeProposal.componentId);
    } catch (err) {
      if (err instanceof VisualEditorApiError && err.status === 401) {
        onUnauthorizedRef.current?.();
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to apply visual edit.");
    } finally {
      setApplying(false);
    }
  }, [activeProposal, canEdit, refreshRevisions]);

  const discardCurrentProposal = useCallback(async () => {
    if (!canEdit || !activeProposal) return;
    setLoading(true);
    setError(null);
    try {
      await visualEditorApi.discardProposal(activeProposal.proposalId, apiHeadersRef.current);
      setActiveProposal(null);
      setStatusBanner("Draft proposal discarded.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to discard proposal.");
    } finally {
      setLoading(false);
    }
  }, [activeProposal, canEdit]);

  const rollbackToRevision = useCallback(
    async (revisionId: string) => {
      if (!canEdit) return;
      setApplying(true);
      setError(null);
      try {
        const res = await visualEditorApi.rollbackRevision(revisionId, apiHeadersRef.current);
        setOverrides(res.overrides && typeof res.overrides === "object" ? res.overrides : {});
        setActiveProposal(null);
        setStatusBanner(res.revision.summary || "Rolled back revision.");
        if (selectedComponentId) {
          void refreshRevisions(selectedComponentId);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to roll back revision.");
      } finally {
        setApplying(false);
      }
    },
    [canEdit, refreshRevisions, selectedComponentId],
  );

  const resetSelectedComponent = useCallback(async () => {
    if (!canEdit || !selectedComponentId) return;
    setApplying(true);
    setError(null);
    try {
      const res = await visualEditorApi.resetComponent(selectedComponentId, apiHeadersRef.current);
      setOverrides(res.overrides && typeof res.overrides === "object" ? res.overrides : {});
      setActiveProposal(null);
      setAnnotations([]);
      setStatusBanner("Restored component to default workspace styling.");
      void refreshRevisions(selectedComponentId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset component.");
    } finally {
      setApplying(false);
    }
  }, [canEdit, refreshRevisions, selectedComponentId]);

  const addAnnotation = useCallback(
    (item: AnnotationItem) => setAnnotations((prev) => [...prev.slice(-23), item]),
    [],
  );
  const undoAnnotation = useCallback(
    () => setAnnotations((prev) => prev.slice(0, -1)),
    [],
  );
  const clearAnnotations = useCallback(() => setAnnotations([]), []);

  const value = useMemo<AIVisualEditorContextValue>(
    () => ({
      enabled,
      canEdit,
      role: normalizedRole,
      isOpen: canEdit ? isOpen : false,
      interactionMode,
      components,
      overrides,
      hoveredComponentId,
      selectedComponentId,
      selectedDefinition,
      selectedParentId,
      annotations,
      activeProposal,
      previewMode,
      revisions,
      promptDraft,
      loading,
      applying,
      error,
      statusBanner,
      openEditor,
      closeEditor,
      toggleEditor,
      setInteractionMode,
      setHoveredComponentId,
      selectComponent,
      selectParentComponent,
      setPromptDraft,
      addAnnotation,
      undoAnnotation,
      clearAnnotations,
      setPreviewMode,
      submitPrompt,
      refineWithPrompt,
      applyCurrentProposal,
      discardCurrentProposal,
      rollbackToRevision,
      resetSelectedComponent,
      refreshOverrides,
    }),
    [
      activeProposal,
      addAnnotation,
      annotations,
      applying,
      applyCurrentProposal,
      canEdit,
      clearAnnotations,
      closeEditor,
      components,
      discardCurrentProposal,
      enabled,
      error,
      hoveredComponentId,
      interactionMode,
      isOpen,
      loading,
      normalizedRole,
      openEditor,
      overrides,
      previewMode,
      promptDraft,
      refineWithPrompt,
      refreshOverrides,
      resetSelectedComponent,
      revisions,
      rollbackToRevision,
      selectComponent,
      selectParentComponent,
      selectedComponentId,
      selectedDefinition,
      selectedParentId,
      statusBanner,
      submitPrompt,
      toggleEditor,
      undoAnnotation,
    ],
  );

  return (
    <AIVisualEditorContext.Provider value={value}>
      {children}
    </AIVisualEditorContext.Provider>
  );
}

export function useAIVisualEditor(): AIVisualEditorContextValue {
  const ctx = useContext(AIVisualEditorContext);
  if (!ctx) {
    throw new Error("useAIVisualEditor must be used within AIVisualEditorProvider");
  }
  return ctx;
}

export function useOptionalAIVisualEditor(): AIVisualEditorContextValue | null {
  return useContext(AIVisualEditorContext);
}
