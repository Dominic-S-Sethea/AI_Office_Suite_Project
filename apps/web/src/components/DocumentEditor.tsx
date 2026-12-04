import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ChangeEvent } from "react";
import { Extension, Mark, mergeAttributes, Node as TiptapCustomNode } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import Highlight from "@tiptap/extension-highlight";
import { Color, FontFamily, TextStyle } from "@tiptap/extension-text-style";
import Placeholder from "@tiptap/extension-placeholder";
import type { DocumentBlock, LinkedMetricReference, StudioDocument, WorkspaceRole } from "@ai-office-suite/shared-contracts";
import {
  findKhmerGraphemeMatches,
  MAX_DOCUMENT_IMAGE_BYTES,
  normalizeDocumentText,
  sanitizeDocumentHref,
  validateSafeRasterImageDataUri,
} from "@ai-office-suite/document-engine/tiptap-codec";
import { arrayBufferToBase64 } from "../lib/apiClient.ts";
import type { PaperSurfaceMode, ResolvedTheme } from "../lib/theme.ts";

export const SafeLinkMark = Mark.create({
  name: "link",
  priority: 1000,
  inclusive: false,
  exitable: true,
  addAttributes() {
    return {
      href: { default: null },
      target: { default: "_blank" },
      rel: { default: "noopener noreferrer" },
    };
  },
  parseHTML() {
    return [
      {
        tag: "a[href]",
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          const safeHref = sanitizeDocumentHref(el.getAttribute("href"));
          return safeHref ? { href: safeHref } : false;
        },
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    const safeHref = sanitizeDocumentHref(HTMLAttributes.href);
    if (!safeHref) {
      return ["span", { class: "doc-unsafe-link-stripped" }, 0];
    }
    return [
      "a",
      mergeAttributes(HTMLAttributes, {
        href: safeHref,
        target: "_blank",
        rel: "noopener noreferrer",
        class: "doc-safe-link",
      }),
      0,
    ];
  },
});

export const SafeImageNode = TiptapCustomNode.create({
  name: "image",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      blockId: { default: null },
      src: { default: null },
      alt: { default: "" },
      widthPx: { default: null },
      caption: { default: null },
      alignment: { default: "left" },
    };
  },
  parseHTML() {
    return [
      {
        tag: 'figure[data-type="safe-image"]',
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          const img = el.querySelector("img");
          const safe = validateSafeRasterImageDataUri(img?.getAttribute("src") ?? "");
          if (!safe.ok) return false;
          const caption = el.querySelector("figcaption")?.textContent?.trim() || null;
          return {
            blockId: el.getAttribute("data-block-id") || null,
            src: safe.src,
            alt: img?.getAttribute("alt") ?? "",
            caption,
          };
        },
      },
      {
        tag: "img[src]",
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          const safe = validateSafeRasterImageDataUri(el.getAttribute("src") ?? "");
          if (!safe.ok) return false;
          const rawWidth = Number.parseInt(el.getAttribute("width") ?? "", 10);
          const widthPx =
            Number.isInteger(rawWidth) && rawWidth >= 32 && rawWidth <= 1600 ? rawWidth : null;
          return {
            src: safe.src,
            alt: el.getAttribute("alt") ?? "",
            widthPx,
          };
        },
      },
    ];
  },
  renderHTML({ node }) {
    const safe = validateSafeRasterImageDataUri(node.attrs.src);
    if (!safe.ok) {
      return [
        "div",
        {
          "data-type": "safe-image-blocked",
          class: "editor-image-blocked",
          contenteditable: "false",
        },
        "Blocked unsafe image",
      ];
    }
    const align =
      node.attrs.alignment === "center" || node.attrs.alignment === "right"
        ? String(node.attrs.alignment)
        : "left";
    const rawWidth = Number(node.attrs.widthPx);
    const widthPx =
      Number.isInteger(rawWidth) && rawWidth >= 32 && rawWidth <= 1600 ? rawWidth : null;
    const imgNode = [
      "img",
      {
        src: safe.src,
        alt: String(node.attrs.alt ?? ""),
        class: "editor-image-img",
        style: widthPx
          ? `max-width:100%;width:${widthPx}px;height:auto;`
          : "max-width:100%;height:auto;",
      },
    ];
    const caption =
      typeof node.attrs.caption === "string" && node.attrs.caption.trim()
        ? node.attrs.caption.trim()
        : null;
    const children = caption
      ? [imgNode, ["figcaption", { class: "editor-image-caption" }, caption]]
      : [imgNode];
    return [
      "figure",
      {
        "data-type": "safe-image",
        ...(node.attrs.blockId ? { "data-block-id": String(node.attrs.blockId) } : {}),
        class: `editor-image-figure align-${align}`,
        contenteditable: "false",
        style: `text-align:${align};`,
      },
      ...children,
    ];
  },
});

interface ProseMirrorMatch {
  from: number;
  to: number;
  matchText: string;
}

function collectProseMirrorFindMatches(
  pmDoc: EditorState["doc"],
  findText: string,
  options: { matchCase: boolean; wholeBlock: boolean },
): ProseMirrorMatch[] {
  const query = normalizeDocumentText(findText);
  if (!query) return [];

  const results: ProseMirrorMatch[] = [];
  pmDoc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const pieces: Array<{ textStart: number; textEnd: number; pmStart: number }> = [];
    let rawBlockText = "";
    node.forEach((child, offsetInBlock) => {
      if (child.isText && child.text) {
        const textStart = rawBlockText.length;
        rawBlockText += child.text;
        pieces.push({
          textStart,
          textEnd: rawBlockText.length,
          pmStart: pos + 1 + offsetInBlock,
        });
      } else if (child.type.name === "hardBreak") {
        const textStart = rawBlockText.length;
        rawBlockText += "\n";
        pieces.push({
          textStart,
          textEnd: rawBlockText.length,
          pmStart: pos + 1 + offsetInBlock,
        });
      }
    });
    if (!rawBlockText) return false;

    const toPmPos = (utf16Offset: number): number | null => {
      for (const piece of pieces) {
        if (utf16Offset >= piece.textStart && utf16Offset <= piece.textEnd) {
          return piece.pmStart + (utf16Offset - piece.textStart);
        }
      }
      return null;
    };

    const normalizedRaw = normalizeDocumentText(rawBlockText);
    if (normalizedRaw === rawBlockText) {
      const matches = findKhmerGraphemeMatches(rawBlockText, query, options);
      for (const m of matches) {
        const from = toPmPos(m.start);
        const to = toPmPos(m.end);
        if (from !== null && to !== null && to >= from) {
          results.push({ from, to, matchText: m.matchText });
        }
      }
    } else {
      // Fallback for rare NFD inline text: map cluster boundaries proportionally if lengths differ
      const matches = findKhmerGraphemeMatches(normalizedRaw, query, options);
      for (const m of matches) {
        const idx = rawBlockText.indexOf(m.matchText);
        if (idx >= 0) {
          const from = toPmPos(idx);
          const to = toPmPos(idx + m.matchText.length);
          if (from !== null && to !== null && to >= from) {
            results.push({ from, to, matchText: m.matchText });
          }
        }
      }
    }
    return false;
  });

  return results;
}

const BlockIdAndFontSizeExtension = Extension.create({
  name: "blockIdAndFontSize",
  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading", "bulletList", "orderedList", "table", "horizontalRule"],
        attributes: {
          blockId: {
            default: null,
            parseHTML: (element) => element.getAttribute("data-block-id"),
            renderHTML: (attributes) => {
              if (!attributes.blockId) return {};
              return { "data-block-id": String(attributes.blockId) };
            },
          },
        },
      },
      {
        types: ["textStyle"],
        attributes: {
          fontSize: {
            default: null,
            parseHTML: (element) => element.style.fontSize || null,
            renderHTML: (attributes) => {
              if (!attributes.fontSize) return {};
              return { style: `font-size: ${String(attributes.fontSize)}` };
            },
          },
        },
      },
    ];
  },
});

const LinkedMetricPlaceholderNode = TiptapCustomNode.create({
  name: "linkedMetricPlaceholder",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      blockId: { default: null },
      metric: { default: null },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="linked-metric-placeholder"]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const metric = node.attrs.metric as LinkedMetricReference | null;
    const label = metric
      ? `[Linked Metric · ${metric.displayLabel}: ${metric.cachedFormattedValue} (${metric.mode})]`
      : "[Linked Metric Placeholder]";
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "linked-metric-placeholder",
        "data-block-id": node.attrs.blockId ?? "",
        contenteditable: "false",
        class: "metric-pill-node",
      }),
      label,
    ];
  },
});

export interface EditorSelectionState {
  blockId?: string;
  selectedText: string;
  graphemeCount?: number;
  startOffset?: number;
  endOffset?: number;
}

export interface DocumentEditorHandle {
  getCurrentTiptapJson: () => Record<string, unknown> | null;
}

interface DocumentEditorProps {
  document: StudioDocument;
  tiptapContent: Record<string, unknown>;
  readOnly: boolean;
  effectiveRole?: WorkspaceRole;
  syncVersion?: number;
  resolvedTheme?: ResolvedTheme;
  paperSurface?: PaperSurfaceMode;
  onTogglePaperSurface?: () => void;
  onDocChange?: (tiptapJson: Record<string, unknown>) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onEditMutation?: () => void;
  onSelectionChange: (sel: EditorSelectionState) => void;
}

const khmerGraphemeSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("km", { granularity: "grapheme" })
    : null;

function countGraphemes(text: string): number {
  const normalized = text.normalize("NFC");
  if (!normalized) return 0;
  if (!khmerGraphemeSegmenter) return Array.from(normalized).length;
  let count = 0;
  for (const _seg of khmerGraphemeSegmenter.segment(normalized)) {
    count++;
  }
  return count;
}

function findCurrentBlockId(
  blocks: DocumentBlock[],
  selectedText: string,
  anchorIndex: number,
  nodeAttrBlockId?: string | null,
): string | undefined {
  if (typeof nodeAttrBlockId === "string" && nodeAttrBlockId.trim()) {
    return nodeAttrBlockId.trim();
  }
  const trimmed = selectedText.normalize("NFC").trim();
  if (trimmed) {
    const matched = blocks.find((b) => {
      if (b.type === "paragraph" || b.type === "heading") {
        return b.runs
          .map((r) => r.text)
          .join("")
          .normalize("NFC")
          .includes(trimmed);
      }
      return false;
    });
    if (matched) return matched.id;
  }
  const candidate = blocks[Math.max(0, Math.min(anchorIndex, blocks.length - 1))];
  return candidate?.id ?? blocks[0]?.id;
}

const DocumentEditorInner = forwardRef<DocumentEditorHandle, DocumentEditorProps>(function DocumentEditorInner(
  {
    document,
    tiptapContent,
    readOnly,
    effectiveRole,
    syncVersion = 0,
    resolvedTheme = "light",
    paperSurface = "theme",
    onTogglePaperSurface,
    onDocChange,
    onDirtyChange,
    onEditMutation,
    onSelectionChange,
  },
  ref,
) {
  const blocksRef = useRef<DocumentBlock[]>(document.blocks);
  const onDocChangeRef = useRef(onDocChange);
  const onDirtyChangeRef = useRef(onDirtyChange);
  const onEditMutationRef = useRef(onEditMutation);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const isDirtyRef = useRef(false);
  const lastSyncedKeyRef = useRef<string>(`${document.documentId}:${document.revision}:${syncVersion}`);
  const lastSyncVersionRef = useRef<number>(syncVersion);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const linkBtnRef = useRef<HTMLButtonElement | null>(null);
  const linkInputRef = useRef<HTMLInputElement | null>(null);

  const [toolbarError, setToolbarError] = useState<string | null>(null);
  const [linkBarOpen, setLinkBarOpen] = useState(false);
  const [linkUrlInput, setLinkUrlInput] = useState("");
  const [findBarOpen, setFindBarOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceValue, setReplaceValue] = useState("");
  const [findMatchCase, setFindMatchCase] = useState(false);
  const [findWholeBlock, setFindWholeBlock] = useState(false);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [docContentTick, setDocContentTick] = useState(0);

  useEffect(() => {
    blocksRef.current = document.blocks;
  }, [document.blocks]);

  useEffect(() => {
    onDocChangeRef.current = onDocChange;
  }, [onDocChange]);

  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange;
  }, [onDirtyChange]);

  useEffect(() => {
    onEditMutationRef.current = onEditMutation;
  }, [onEditMutation]);

  useEffect(() => {
    onSelectionChangeRef.current = onSelectionChange;
  }, [onSelectionChange]);

  const editor = useEditor({
    editable: !readOnly,
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": "Document editor",
        "aria-readonly": String(readOnly),
      },
    },
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        blockquote: false,
        codeBlock: false,
        strike: false,
        code: false,
        link: false,
      }),
      BlockIdAndFontSizeExtension,
      LinkedMetricPlaceholderNode,
      SafeLinkMark,
      SafeImageNode,
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      Highlight.configure({ multicolor: true }),
      TextStyle,
      FontFamily,
      Color,
      Placeholder.configure({
        placeholder: "Start typing in English or ភាសាខ្មែរ...",
      }),
    ],
    content: tiptapContent,
    onUpdate({ editor: ed }) {
      // Notify parent once on clean -> dirty transition to avoid per-keystroke tree serialization (H24)
      if (!isDirtyRef.current) {
        isDirtyRef.current = true;
        onDirtyChangeRef.current?.(true);
      }
      setDocContentTick((t) => t + 1);
      onEditMutationRef.current?.();
      if (onDocChangeRef.current) {
        onDocChangeRef.current(ed.getJSON() as Record<string, unknown>);
      }
    },
    onSelectionUpdate({ editor: ed }) {
      const { from, to } = ed.state.selection;
      const selectedText = ed.state.doc.textBetween(from, to, " ").normalize("NFC");
      const resolvedFrom = ed.state.doc.resolve(from);
      const topIndex = resolvedFrom.index(0);
      const topNode = topIndex >= 0 && topIndex < ed.state.doc.childCount ? ed.state.doc.child(topIndex) : null;
      const attrBlockId = typeof topNode?.attrs?.blockId === "string" ? topNode.attrs.blockId : null;

      let startOffset: number | undefined;
      let endOffset: number | undefined;
      const supportsInlineOffsets =
        topNode?.type.name === "paragraph" || topNode?.type.name === "heading";
      if (to > from && resolvedFrom.depth >= 1 && supportsInlineOffsets) {
        const blockStartPos = resolvedFrom.start(1);
        const blockEndPos = resolvedFrom.end(1);
        if (to <= blockEndPos) {
          startOffset = ed.state.doc.textBetween(blockStartPos, from, "\n", "\n").normalize("NFC").length;
          endOffset = ed.state.doc.textBetween(blockStartPos, to, "\n", "\n").normalize("NFC").length;
        }
      }

      onSelectionChangeRef.current({
        blockId: findCurrentBlockId(blocksRef.current, selectedText, topIndex, attrBlockId),
        selectedText,
        graphemeCount: countGraphemes(selectedText),
        ...(startOffset !== undefined && endOffset !== undefined ? { startOffset, endOffset } : {}),
      });
    },
  });

  useImperativeHandle(
    ref,
    () => ({
      getCurrentTiptapJson: () => (editor ? (editor.getJSON() as Record<string, unknown>) : null),
    }),
    [editor],
  );

  useEffect(() => {
    if (readOnly) {
      setLinkBarOpen(false);
    }
  }, [readOnly]);

  useEffect(() => {
    setToolbarError(null);
    setLinkBarOpen(false);
    setActiveMatchIndex(0);
    setDocContentTick((t) => t + 1);
  }, [document.documentId]);

  useEffect(() => {
    if (!editor) return;
    if (editor.isEditable !== !readOnly) {
      editor.setEditable(!readOnly, false);
    }
    const attrs = {
      role: "textbox",
      "aria-multiline": "true",
      "aria-label": "Document editor",
      "aria-readonly": String(readOnly),
    };
    editor.setOptions({ editorProps: { attributes: attrs } });
    try {
      if (editor.view?.dom) {
        editor.view.dom.setAttribute("role", "textbox");
        editor.view.dom.setAttribute("aria-multiline", "true");
        editor.view.dom.setAttribute("aria-label", "Document editor");
        editor.view.dom.setAttribute("aria-readonly", String(readOnly));
      }
    } catch {
      // View DOM unavailable during SSR or unmounted teardown
    }
  }, [editor, readOnly]);

  useEffect(() => {
    if (readOnly) {
      setLinkBarOpen(false);
    }
  }, [readOnly]);

  useEffect(() => {
    setToolbarError(null);
    setLinkBarOpen(false);
    setActiveMatchIndex(0);
    setDocContentTick((t) => t + 1);
  }, [document.documentId]);

  useEffect(() => {
    if (!editor) return;
    const nextKey = `${document.documentId}:${document.revision}:${syncVersion}`;
    if (lastSyncedKeyRef.current !== nextKey) {
      const syncForced = lastSyncVersionRef.current !== syncVersion;
      if (isDirtyRef.current && !syncForced) {
        lastSyncedKeyRef.current = nextKey;
        return;
      }
      let replacedWithCleanHistory = false;
      try {
        if (editor.view && !editor.isDestroyed) {
          const nextDoc = editor.schema.nodeFromJSON(tiptapContent);
          const nextState = EditorState.create({
            doc: nextDoc,
            plugins: editor.state.plugins,
          });
          editor.view.updateState(nextState);
          editor.emit("transaction", {
            editor,
            transaction: nextState.tr,
            appendedTransactions: [],
          });
          replacedWithCleanHistory = true;
        }
      } catch {
        replacedWithCleanHistory = false;
      }
      if (!replacedWithCleanHistory) {
        editor.commands.setContent(tiptapContent, { emitUpdate: false });
      }
      lastSyncedKeyRef.current = nextKey;
      lastSyncVersionRef.current = syncVersion;
      isDirtyRef.current = false;
      setDocContentTick((t) => t + 1);
    }
  }, [editor, document.revision, document.documentId, syncVersion, tiptapContent]);

  const toolbarState =
    useEditorState({
      editor,
      selector: (ctx) => {
        const ed = ctx.editor;
        if (!ed) {
          return {
            canUndo: false,
            canRedo: false,
            activeFont: "",
            isParagraph: false,
            isH1: false,
            isH2: false,
            isH3: false,
            isBold: false,
            isItalic: false,
            isUnderline: false,
            isAlignLeft: false,
            isAlignCenter: false,
            isAlignRight: false,
            isAlignJustify: false,
            isBulletList: false,
            isOrderedList: false,
            isInTable: false,
            isLinkActive: false,
            activeLinkHref: "",
          };
        }
        return {
          canUndo: ed.can().undo(),
          canRedo: ed.can().redo(),
          activeFont: (ed.getAttributes("textStyle")?.fontFamily as string | undefined) ?? "",
          isParagraph: ed.isActive("paragraph"),
          isH1: ed.isActive("heading", { level: 1 }),
          isH2: ed.isActive("heading", { level: 2 }),
          isH3: ed.isActive("heading", { level: 3 }),
          isBold: ed.isActive("bold"),
          isItalic: ed.isActive("italic"),
          isUnderline: ed.isActive("underline"),
          isAlignLeft: ed.isActive({ textAlign: "left" }),
          isAlignCenter: ed.isActive({ textAlign: "center" }),
          isAlignRight: ed.isActive({ textAlign: "right" }),
          isAlignJustify: ed.isActive({ textAlign: "justify" }),
          isBulletList: ed.isActive("bulletList"),
          isOrderedList: ed.isActive("orderedList"),
          isInTable: ed.isActive("table"),
          isLinkActive: ed.isActive("link"),
          activeLinkHref: (ed.getAttributes("link")?.href as string | undefined) ?? "",
        };
      },
    }) ?? {
      canUndo: false,
      canRedo: false,
      activeFont: "",
      isParagraph: false,
      isH1: false,
      isH2: false,
      isH3: false,
      isBold: false,
      isItalic: false,
      isUnderline: false,
      isAlignLeft: false,
      isAlignCenter: false,
      isAlignRight: false,
      isAlignJustify: false,
      isBulletList: false,
      isOrderedList: false,
      isInTable: false,
      isLinkActive: false,
      activeLinkHref: "",
    };

  const {
    canUndo,
    canRedo,
    activeFont,
    isParagraph,
    isH1,
    isH2,
    isH3,
    isBold,
    isItalic,
    isUnderline,
    isAlignLeft,
    isAlignCenter,
    isAlignRight,
    isAlignJustify,
    isBulletList,
    isOrderedList,
    isInTable,
    isLinkActive,
    activeLinkHref,
  } = toolbarState;

  const findMatches = useMemo(() => {
    if (!editor || !findBarOpen || !findQuery.trim()) return [];
    void docContentTick;
    return collectProseMirrorFindMatches(editor.state.doc, findQuery, {
      matchCase: findMatchCase,
      wholeBlock: findWholeBlock,
    });
  }, [editor, findBarOpen, findQuery, findMatchCase, findWholeBlock, docContentTick]);

  const clampedMatchIndex =
    findMatches.length > 0 ? ((activeMatchIndex % findMatches.length) + findMatches.length) % findMatches.length : 0;

  useEffect(() => {
    if (!linkBarOpen) return;
    window.requestAnimationFrame(() => {
      linkInputRef.current?.focus();
    });
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setToolbarError(null);
      setLinkBarOpen(false);
      linkBtnRef.current?.focus();
    };
    window.addEventListener("keydown", handleEsc);
    return () => {
      window.removeEventListener("keydown", handleEsc);
    };
  }, [linkBarOpen]);

  const handleToggleLinkBar = useCallback(() => {
    setToolbarError(null);
    setLinkBarOpen((prev) => {
      const next = !prev;
      if (next) {
        setLinkUrlInput(activeLinkHref || "https://");
      }
      return next;
    });
  }, [activeLinkHref]);

  const handleApplyLink = useCallback(() => {
    if (!editor || readOnly) return;
    const safeHref = sanitizeDocumentHref(linkUrlInput);
    if (!safeHref) {
      setToolbarError("Invalid link URL. Only https:// or mailto: URLs (max 2048 chars) are allowed.");
      return;
    }
    setToolbarError(null);
    const { from, to } = editor.state.selection;
    if (from === to && !editor.isActive("link")) {
      editor
        .chain()
        .focus()
        .insertContent({
          type: "text",
          text: safeHref,
          marks: [{ type: "link", attrs: { href: safeHref, target: "_blank", rel: "noopener noreferrer" } }],
        })
        .run();
    } else {
      editor
        .chain()
        .focus()
        .extendMarkRange("link")
        .setMark("link", { href: safeHref, target: "_blank", rel: "noopener noreferrer" })
        .run();
    }
    setLinkBarOpen(false);
  }, [editor, readOnly, linkUrlInput]);

  const handleRemoveLink = useCallback(() => {
    if (!editor || readOnly) return;
    setToolbarError(null);
    editor.chain().focus().extendMarkRange("link").unsetMark("link").run();
    setLinkBarOpen(false);
  }, [editor, readOnly]);

  const handleImageFileSelected = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file || !editor || readOnly) return;

      const allowedMime =
        file.type === "image/png" || file.type === "image/jpeg" || file.type === "image/webp"
          ? file.type
          : null;
      if (!allowedMime) {
        setToolbarError("Only PNG, JPEG, and WebP images are supported (SVG and other formats are blocked).");
        return;
      }
      if (file.size <= 0 || file.size > MAX_DOCUMENT_IMAGE_BYTES) {
        setToolbarError("Image exceeds the 2 MB maximum size limit.");
        return;
      }
      try {
        const buffer = await file.arrayBuffer();
        const base64 = arrayBufferToBase64(buffer);
        const dataUri = `data:${allowedMime};base64,${base64}`;
        const validated = validateSafeRasterImageDataUri(dataUri);
        if (!validated.ok) {
          setToolbarError(validated.message);
          return;
        }
        setToolbarError(null);
        const alt = file.name.replace(/\.[^.]+$/, "").slice(0, 200) || "Embedded image";
        editor
          .chain()
          .focus()
          .insertContent({
            type: "image",
            attrs: {
              src: validated.src,
              alt,
              alignment: "left",
            },
          })
          .run();
      } catch {
        setToolbarError("Unable to read selected image file.");
      }
    },
    [editor, readOnly],
  );

  const handleFindNext = useCallback(() => {
    if (!editor || findMatches.length === 0) return;
    const nextIdx = (clampedMatchIndex + 1) % findMatches.length;
    const target = findMatches[nextIdx];
    if (!target) return;
    setActiveMatchIndex(nextIdx);
    editor.chain().focus().setTextSelection({ from: target.from, to: target.to }).run();
  }, [editor, findMatches, clampedMatchIndex]);

  const handleReplaceCurrent = useCallback(() => {
    if (!editor || readOnly || findMatches.length === 0) return;
    const target = findMatches[clampedMatchIndex];
    if (!target) return;
    const normReplace = normalizeDocumentText(replaceValue);
    const tr = editor.state.tr;
    if (normReplace.length === 0) {
      tr.delete(target.from, target.to);
    } else {
      tr.insertText(normReplace, target.from, target.to);
    }
    editor.view.dispatch(tr);
    setDocContentTick((t) => t + 1);
  }, [editor, readOnly, findMatches, clampedMatchIndex, replaceValue]);

  const handleReplaceAll = useCallback(() => {
    if (!editor || readOnly || findMatches.length === 0) return;
    const normReplace = normalizeDocumentText(replaceValue);
    const tr = editor.state.tr;
    for (let i = findMatches.length - 1; i >= 0; i--) {
      const m = findMatches[i]!;
      if (normReplace.length === 0) {
        tr.delete(m.from, m.to);
      } else {
        tr.insertText(normReplace, m.from, m.to);
      }
    }
    editor.view.dispatch(tr);
    setActiveMatchIndex(0);
    setDocContentTick((t) => t + 1);
  }, [editor, readOnly, findMatches, replaceValue]);

  const effectivePaperSurface: PaperSurfaceMode =
    resolvedTheme === "dark" ? paperSurface : "print";
  const sheetClasses = [
    "page-sheet",
    document.layout.size === "Letter" ? "letter" : "",
    document.layout.orientation === "landscape" ? "landscape" : "",
    resolvedTheme === "dark" && paperSurface === "print" ? "paper-print" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const readOnlyDetail =
    effectiveRole === "reviewer"
      ? "Editing, formatting, and saving are disabled. You may inspect history, compare diffs, and export DOCX/PDF."
      : effectiveRole === "viewer"
        ? "Editing, formatting, saving, and exporting are disabled for this role."
        : "Editing, formatting, and saving are disabled for your current role.";
  const roleLabel =
    effectiveRole === "reviewer"
      ? "Reviewer"
      : effectiveRole === "viewer"
        ? "Viewer"
        : (effectiveRole ?? "restricted");
  const readOnlyReason = `Read-only role (${roleLabel}): ${readOnlyDetail}`;
  const toolbarDescribedBy = readOnly ? "editor-readonly-notice" : undefined;

  return (
    <div className="editor-container">
      {readOnly && (
        <div id="editor-readonly-notice" className="notice-readonly editor-readonly-banner" role="status">
          <strong>Read-Only Mode ({effectiveRole ?? "restricted"}):</strong> {readOnlyDetail}
        </div>
      )}

      {editor && (
        <div
          className="toolbar editor-formatting-toolbar"
          role="toolbar"
          aria-label="Document formatting toolbar"
        >
          <button
            type="button"
            className="btn"
            disabled={readOnly || !canUndo}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Undo last edit (Ctrl+Z)"}
            onClick={() => editor.chain().focus().undo().run()}
          >
            Undo
          </button>
          <button
            type="button"
            className="btn"
            disabled={readOnly || !canRedo}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Redo edit (Ctrl+Y)"}
            onClick={() => editor.chain().focus().redo().run()}
          >
            Redo
          </button>
          <button
            type="button"
            className={`btn ${isParagraph ? "active" : ""}`}
            aria-pressed={isParagraph}
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Normal paragraph"}
            onClick={() => editor.chain().focus().setParagraph().run()}
          >
            Normal
          </button>
          <button
            type="button"
            className={`btn ${isH1 ? "active" : ""}`}
            aria-pressed={isH1}
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Heading 1"}
            onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          >
            H1
          </button>
          <button
            type="button"
            className={`btn ${isH2 ? "active" : ""}`}
            aria-pressed={isH2}
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Heading 2"}
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          >
            H2
          </button>
          <button
            type="button"
            className={`btn ${isH3 ? "active" : ""}`}
            aria-pressed={isH3}
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Heading 3"}
            onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          >
            H3
          </button>
          <button
            type="button"
            className={`btn ${isBold ? "active" : ""}`}
            aria-pressed={isBold}
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Bold"}
            onClick={() => editor.chain().focus().toggleBold().run()}
          >
            Bold
          </button>
          <button
            type="button"
            className={`btn ${isItalic ? "active" : ""}`}
            aria-pressed={isItalic}
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Italic"}
            onClick={() => editor.chain().focus().toggleItalic().run()}
          >
            Italic
          </button>
          <button
            type="button"
            className={`btn ${isUnderline ? "active" : ""}`}
            aria-pressed={isUnderline}
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Underline"}
            onClick={() => editor.chain().focus().toggleUnderline().run()}
          >
            Underline
          </button>
          <button
            type="button"
            className={`btn ${isAlignLeft ? "active" : ""}`}
            aria-pressed={isAlignLeft}
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Align left"}
            onClick={() => editor.chain().focus().setTextAlign("left").run()}
          >
            Left
          </button>
          <button
            type="button"
            className={`btn ${isAlignCenter ? "active" : ""}`}
            aria-pressed={isAlignCenter}
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Align center"}
            onClick={() => editor.chain().focus().setTextAlign("center").run()}
          >
            Center
          </button>
          <button
            type="button"
            className={`btn ${isAlignRight ? "active" : ""}`}
            aria-pressed={isAlignRight}
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Align right"}
            onClick={() => editor.chain().focus().setTextAlign("right").run()}
          >
            Right
          </button>
          <button
            type="button"
            className={`btn ${isAlignJustify ? "active" : ""}`}
            aria-pressed={isAlignJustify}
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Justify text"}
            onClick={() => editor.chain().focus().setTextAlign("justify").run()}
          >
            Justify
          </button>
          <button
            type="button"
            className={`btn ${isBulletList ? "active" : ""}`}
            aria-pressed={isBulletList}
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Bulleted list"}
            onClick={() => editor.chain().focus().toggleBulletList().run()}
          >
            Bullets
          </button>
          <button
            type="button"
            className={`btn ${isOrderedList ? "active" : ""}`}
            aria-pressed={isOrderedList}
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Numbered list"}
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
          >
            Numbered
          </button>
          <button
            type="button"
            className="btn"
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Insert 3x3 table"}
            onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
          >
            + Table 3×3
          </button>
          {isInTable && (
            <>
              <button
                type="button"
                className="btn btn-compact"
                disabled={readOnly}
                aria-describedby={toolbarDescribedBy}
                title={readOnly ? readOnlyReason : "Add row below"}
                onClick={() => editor.chain().focus().addRowAfter().run()}
              >
                + Row
              </button>
              <button
                type="button"
                className="btn btn-compact"
                disabled={readOnly}
                aria-describedby={toolbarDescribedBy}
                title={readOnly ? readOnlyReason : "Delete current row"}
                onClick={() => editor.chain().focus().deleteRow().run()}
              >
                - Row
              </button>
              <button
                type="button"
                className="btn btn-compact"
                disabled={readOnly}
                aria-describedby={toolbarDescribedBy}
                title={readOnly ? readOnlyReason : "Add column after"}
                onClick={() => editor.chain().focus().addColumnAfter().run()}
              >
                + Col
              </button>
              <button
                type="button"
                className="btn btn-compact"
                disabled={readOnly}
                aria-describedby={toolbarDescribedBy}
                title={readOnly ? readOnlyReason : "Delete current column"}
                onClick={() => editor.chain().focus().deleteColumn().run()}
              >
                - Col
              </button>
              <button
                type="button"
                className="btn btn-compact btn-danger"
                disabled={readOnly}
                aria-describedby={toolbarDescribedBy}
                title={readOnly ? readOnlyReason : "Delete table"}
                onClick={() => editor.chain().focus().deleteTable().run()}
              >
                Del Table
              </button>
            </>
          )}
          <button
            ref={linkBtnRef}
            type="button"
            className={`btn ${isLinkActive || linkBarOpen ? "active" : ""}`}
            aria-pressed={isLinkActive || linkBarOpen}
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Insert or edit safe https:// or mailto: link"}
            onClick={handleToggleLinkBar}
          >
            Link
          </button>
          <button
            type="button"
            className="btn"
            disabled={readOnly}
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Insert raster image (PNG, JPEG, WebP <= 2 MB)"}
            onClick={() => {
              setToolbarError(null);
              imageInputRef.current?.click();
            }}
          >
            Image
          </button>
          <input
            ref={imageInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            tabIndex={-1}
            aria-label="Upload raster image"
            onChange={(e) => void handleImageFileSelected(e)}
          />
          <button
            type="button"
            className={`btn ${findBarOpen ? "active" : ""}`}
            aria-pressed={findBarOpen}
            title="Toggle Find & Replace (Khmer-grapheme safe)"
            onClick={() => {
              setToolbarError(null);
              setFindBarOpen((prev) => !prev);
            }}
          >
            Find &amp; Replace
          </button>
          <select
            className="select-control toolbar-select"
            disabled={readOnly}
            aria-label="Font family"
            aria-describedby={toolbarDescribedBy}
            title={readOnly ? readOnlyReason : "Font family for selected text"}
            value={activeFont}
            onChange={(e) => {
              if (e.target.value) {
                editor.chain().focus().setFontFamily(e.target.value).run();
              } else {
                editor.chain().focus().unsetFontFamily().run();
              }
            }}
          >
            <option value="">Font (EN/KM Default)</option>
            <option value="Kantumruy Pro">Kantumruy Pro</option>
            <option value="Noto Sans Khmer">Noto Sans Khmer</option>
            <option value="Georgia, serif">Georgia (Serif)</option>
          </select>
          {resolvedTheme === "dark" && onTogglePaperSurface && (
            <button
              type="button"
              className={`btn ${paperSurface === "print" ? "active" : ""}`}
              aria-pressed={paperSurface === "print"}
              title={
                paperSurface === "print"
                  ? "Switch editing sheet back to dark slate mode (DOCX/PDF export stays print-white)"
                  : "Preview print-white paper while keeping dark workspace chrome"
              }
              onClick={onTogglePaperSurface}
            >
              {paperSurface === "print" ? "Paper: White" : "Paper: Dark"}
            </button>
          )}
        </div>
      )}

      {toolbarError && (
        <div className="banner-error editor-toolbar-error" role="alert" style={{ width: 794, maxWidth: "100%" }}>
          <span>{toolbarError}</span>
        </div>
      )}

      {editor && linkBarOpen && !readOnly && (
        <div
          className="toolbar editor-subbar editor-link-bar"
          role="region"
          aria-label="Hyperlink editor"
          style={{
            width: 794,
            maxWidth: "100%",
            borderRadius: 8,
            border: "1px solid var(--border)",
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setToolbarError(null);
              setLinkBarOpen(false);
              linkBtnRef.current?.focus();
            }
          }}
        >
          <input
            ref={linkInputRef}
            type="url"
            className="input-field input-compact"
            aria-label="Link URL"
            placeholder="https://example.com or mailto:team@company.example"
            maxLength={2048}
            value={linkUrlInput}
            onChange={(e) => setLinkUrlInput(e.target.value)}
            style={{ flex: 1, minWidth: 220 }}
          />
          <button type="button" className="btn primary btn-compact" onClick={handleApplyLink}>
            Apply Link
          </button>
          {isLinkActive && (
            <button type="button" className="btn btn-compact btn-danger" onClick={handleRemoveLink}>
              Remove Link
            </button>
          )}
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => {
              setToolbarError(null);
              setLinkBarOpen(false);
            }}
          >
            Cancel
          </button>
        </div>
      )}

      {editor && findBarOpen && (
        <div
          className="toolbar editor-subbar editor-find-bar"
          role="search"
          aria-label="Find and Replace"
          style={{
            width: 794,
            maxWidth: "100%",
            borderRadius: 8,
            border: "1px solid var(--border)",
          }}
        >
          <input
            type="text"
            className="input-field input-compact"
            aria-label="Find text"
            placeholder="Find EN or ខ្មែរ..."
            value={findQuery}
            onChange={(e) => {
              setFindQuery(e.target.value);
              setActiveMatchIndex(0);
            }}
            style={{ minWidth: 160, flex: "1 1 160px" }}
          />
          <input
            type="text"
            className="input-field input-compact"
            aria-label="Replace with"
            placeholder="Replace with..."
            disabled={readOnly}
            value={replaceValue}
            onChange={(e) => setReplaceValue(e.target.value)}
            style={{ minWidth: 150, flex: "1 1 150px" }}
          />
          <button
            type="button"
            className={`btn btn-compact ${findMatchCase ? "active" : ""}`}
            aria-pressed={findMatchCase}
            onClick={() => {
              setFindMatchCase((v) => !v);
              setActiveMatchIndex(0);
            }}
          >
            Case
          </button>
          <button
            type="button"
            className={`btn btn-compact ${findWholeBlock ? "active" : ""}`}
            aria-pressed={findWholeBlock}
            onClick={() => {
              setFindWholeBlock((v) => !v);
              setActiveMatchIndex(0);
            }}
          >
            Whole Block
          </button>
          <span className="meta-caption editor-find-count" role="status">
            {findMatches.length === 0 ? "0 matches" : `${clampedMatchIndex + 1} of ${findMatches.length}`}
          </span>
          <button
            type="button"
            className="btn btn-compact"
            disabled={findMatches.length === 0}
            onClick={handleFindNext}
          >
            Next
          </button>
          <button
            type="button"
            className="btn btn-compact"
            disabled={readOnly || findMatches.length === 0}
            onClick={handleReplaceCurrent}
          >
            Replace
          </button>
          <button
            type="button"
            className="btn primary btn-compact"
            disabled={readOnly || findMatches.length === 0}
            onClick={handleReplaceAll}
          >
            Replace All
          </button>
          <button type="button" className="btn btn-compact" onClick={() => setFindBarOpen(false)}>
            Close
          </button>
        </div>
      )}

      <div
        className={sheetClasses}
        lang={document.language === "km" ? "km" : "en"}
        data-doc-language={document.language}
        data-paper-surface={effectivePaperSurface}
        data-authoring-clarity="true"
        data-cursor-ignore="true"
      >
        <div className="page-header-footer top">
          <span>{document.layout.headerText}</span>
          <span>
            {document.layout.size} · {document.layout.orientation}
          </span>
        </div>
        <EditorContent editor={editor} />
        <div className="page-header-footer bottom">
          <span>{document.layout.footerText}</span>
          <span>
            Rev {document.revision}
            {document.layout.showPageNumbers ? " · Scroll View (Paginated on PDF Export)" : ""}
          </span>
        </div>
      </div>
    </div>
  );
});

export const DocumentEditor = memo(DocumentEditorInner);
