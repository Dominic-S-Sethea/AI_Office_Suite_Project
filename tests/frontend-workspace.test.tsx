// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { StudioDocument } from "@ai-office-suite/shared-contracts";
import { fromTiptapJson, toTiptapJson, type TiptapNode } from "@ai-office-suite/document-engine/tiptap-codec";
import { DocumentEditor } from "../apps/web/src/components/DocumentEditor.tsx";
import { VersionAuditDrawer } from "../apps/web/src/components/VersionAuditDrawer.tsx";
import { AiVoicePanel } from "../apps/web/src/components/AiVoicePanel.tsx";
import { ErrorBoundary } from "../apps/web/src/components/ErrorBoundary.tsx";
import { NewDocumentModal } from "../apps/web/src/components/NewDocumentModal.tsx";
import { LeftNavRail } from "../apps/web/src/components/LeftNavRail.tsx";
import { isImeComposing } from "../apps/web/src/lib/tabListKeyboard.ts";
import { App } from "../apps/web/src/App.tsx";

const sampleBilingualDoc: StudioDocument = {
  documentId: "11111111-1111-4111-8111-111111111111",
  tenantId: "22222222-2222-4222-8222-222222222222",
  workspaceId: "33333333-3333-4333-8333-333333333333",
  title: "របាយការណ៍ប្រចាំខែ · Monthly Report",
  language: "bilingual",
  revision: 2,
  status: "draft",
  layout: {
    size: "A4",
    orientation: "portrait",
    marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
    headerText: "AI Office Suite",
    footerText: "Confidential",
    showPageNumbers: true,
  },
  blocks: [
    {
      id: "blk_h1",
      type: "heading",
      level: 1,
      alignment: "left",
      runs: [{ text: "របាយការណ៍គ្រប់គ្រង", marks: { bold: true, fontFamily: "Kantumruy Pro", fontSizePt: 18 } }],
    },
    {
      id: "blk_para_en",
      type: "paragraph",
      alignment: "left",
      runs: [{ text: "Operational summary for Phnom Penh branch." }],
    },
    {
      id: "blk_para_km",
      type: "paragraph",
      alignment: "left",
      runs: [{ text: "នាយកដ្ឋានហិរញ្ញវត្ថុបានបញ្ចប់ការផ្ទៀងផ្ទាត់។", marks: { fontFamily: "Noto Sans Khmer" } }],
    },
    {
      id: "blk_metric_1",
      type: "linked_metric_placeholder",
      metric: {
        datasetId: "ds_fin",
        datasetVersion: "v1",
        metricId: "net_profit",
        metricVersion: "v1",
        reportingPeriod: "2026-11",
        filterContext: { region: "All" },
        unit: "USD",
        currency: "USD",
        approvalStatus: "certified",
        freshnessTimestamp: "2026-11-25T00:00:00.000Z",
        mode: "published_snapshot",
        displayLabel: "Net Profit",
        cachedFormattedValue: "$38,500.00",
      },
    },
    {
      id: "blk_tbl_1",
      type: "table",
      hasHeaderRow: true,
      rows: [
        [
          { runs: [{ text: "Dept" }], colspan: 2 },
          { runs: [{ text: "Actual" }] },
        ],
        [
          { runs: [{ text: "Finance" }] },
          { runs: [{ text: "HQ" }] },
          { runs: [{ text: "$10,000.00" }] },
        ],
      ],
    },
  ],
  createdBy: "44444444-4444-4444-8444-444444444444",
  createdAt: "2026-11-25T00:00:00.000Z",
  updatedAt: "2026-11-25T00:00:00.000Z",
};

describe("Wave 1 Frontend & Tiptap Codec Verification (C8 & C9)", () => {
  afterEach(() => {
    cleanup();
    try {
      window.localStorage?.clear();
      window.history.replaceState(null, "", "/");
    } catch {
      // ignore storage unavailability in restricted test environments
    }
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.pmTheme;
    delete document.documentElement.dataset.pmPolarity;
    document.documentElement.style.colorScheme = "";
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("C8: preserves blockId, atomic linkedMetricPlaceholder, fontSizePt, and colspan even when a new paragraph is inserted above a metric", () => {
    const tiptap = toTiptapJson(sampleBilingualDoc);
    // Verify linked_metric_placeholder uses dedicated atomic node type (not plain paragraph)
    expect(tiptap.content?.[3]?.type).toBe("linkedMetricPlaceholder");
    expect(tiptap.content?.[3]?.attrs?.blockId).toBe("blk_metric_1");

    // Simulate user pressing Enter above blk_para_km, shifting blk_para_km into index 3 (old index of blk_metric_1!)
    const mutatedTiptap: TiptapNode = {
      type: "doc",
      content: [
        tiptap.content![0]!,
        tiptap.content![1]!,
        { type: "paragraph", attrs: { textAlign: "left" }, content: [{ type: "text", text: "Inserted line above Khmer" }] },
        tiptap.content![2]!, // blk_para_km is now at index 3!
        tiptap.content![3]!, // blk_metric_1 is now at index 4!
        tiptap.content![4]!, // blk_tbl_1 is now at index 5!
      ],
    };

    const roundTripped = fromTiptapJson(mutatedTiptap, sampleBilingualDoc.blocks);
    expect(roundTripped).toHaveLength(6);

    // Critically: index 3 must remain the user's Khmer paragraph (NOT overwritten by linked_metric_placeholder!)
    expect(roundTripped[3]?.type).toBe("paragraph");
    expect(roundTripped[3]?.id).toBe("blk_para_km");
    if (roundTripped[3]?.type === "paragraph") {
      expect(roundTripped[3].runs[0]?.text).toContain("នាយកដ្ឋានហិរញ្ញវត្ថុ");
    }

    // Index 4 must preserve the atomic linked_metric_placeholder intact
    expect(roundTripped[4]?.type).toBe("linked_metric_placeholder");
    expect(roundTripped[4]?.id).toBe("blk_metric_1");
    if (roundTripped[4]?.type === "linked_metric_placeholder") {
      expect(roundTripped[4].metric.cachedFormattedValue).toBe("$38,500.00");
    }

    // Heading fontSizePt & table colspan preserved
    if (roundTripped[0]?.type === "heading") {
      expect(roundTripped[0].runs[0]?.marks?.fontSizePt).toBe(18);
    }
    if (roundTripped[5]?.type === "table") {
      expect(roundTripped[5].rows[0]?.[0]?.colspan).toBe(2);
    }
  });

  it("C8 & C9: mounts DocumentEditor with real Tiptap/ProseMirror, renders atomic metric pill & formatting toolbar", async () => {
    const onDocChange = vi.fn();
    const onSelectionChange = vi.fn();
    const tiptapContent = toTiptapJson(sampleBilingualDoc) as unknown as Record<string, unknown>;

    const { container } = render(
      <DocumentEditor
        document={sampleBilingualDoc}
        tiptapContent={tiptapContent}
        readOnly={false}
        onDocChange={onDocChange}
        onSelectionChange={onSelectionChange}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("toolbar", { name: "Document formatting toolbar" })).toBeTruthy();
    });
    // Atomic linkedMetricPlaceholder renders non-editable metric pill node with preserved data-block-id
    const metricEl = container.querySelector('[data-type="linked-metric-placeholder"]');
    expect(metricEl).toBeTruthy();
    expect(metricEl?.getAttribute("data-block-id")).toBe("blk_metric_1");
    expect(metricEl?.textContent).toContain("Net Profit");
    expect(metricEl?.textContent).toContain("$38,500.00");
  });

  it("C9: renders VersionAuditDrawer with diff trigger and Escape dismissal, plus AiVoicePanel mock disclosure & read-only guard", async () => {
    const onClose = vi.fn();
    const onRestore = vi.fn(async () => {});
    const onCompare = vi.fn(async () => ({
      documentId: sampleBilingualDoc.documentId,
      fromRevision: 1,
      toRevision: 2,
      metadataChanged: { titleChanged: false, languageChanged: false, layoutChanged: false },
      summary: { added: 1, removed: 0, modified: 0, unchanged: 4 },
      blocks: [{ blockId: "blk_new", blockType: "paragraph", changeType: "added" as const, afterText: "Added line" }],
    }));

    render(
      <VersionAuditDrawer
        versions={[
          {
            versionId: "v1",
            documentId: sampleBilingualDoc.documentId,
            revision: 1,
            snapshot: sampleBilingualDoc,
            summary: "Initial",
            source: "manual",
            actorId: "u1",
            createdAt: "2026-11-25T00:00:00.000Z",
          },
          {
            versionId: "v2",
            documentId: sampleBilingualDoc.documentId,
            revision: 2,
            snapshot: sampleBilingualDoc,
            summary: "Second",
            source: "manual",
            actorId: "u1",
            createdAt: "2026-11-25T01:00:00.000Z",
          },
        ]}
        auditEvents={[]}
        currentRevision={2}
        readOnly={false}
        onRestore={onRestore}
        onCompareRevision={onCompare}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Diff" }));
    await waitFor(() => {
      expect(screen.getByText(/Diff: Rev 1 → Rev 2/)).toBeTruthy();
    });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    cleanup();

    render(
      <AiVoicePanel
        documentId={sampleBilingualDoc.documentId}
        revision={2}
        readOnly={true}
        selectedText="Test"
        onDocumentUpdated={async () => {}}
        apiHeaders={{}}
      />,
    );
    expect(screen.getByText(/Explicit Mock Disclosure \(isMock: true\)/)).toBeTruthy();
    expect(screen.getByText(/Read-only role active/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Plan Operation" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("C9: App detects jwt-pg auth mode, renders sign-in form, and handles unauthenticated boot cleanly", async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/health")) {
        return new Response(JSON.stringify({ status: "ok", authMode: "jwt-pg" }), { status: 200 });
      }
      if (url.includes("/api/auth/me")) {
        return new Response(JSON.stringify({ error: "Missing token" }), { status: 401 });
      }
      return new Response(JSON.stringify({ documents: [], total: 0 }), { status: 200 });
    });
    vi.stubGlobal("fetch", mockFetch);

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText(/Sign In \(PostgreSQL RLS Session\)/)).toBeTruthy();
    });
    expect(screen.getByPlaceholderText("editor@company.example")).toBeTruthy();
  });

  it("Wave 5B (H25, H26, M14, M15, M16): verifies ErrorBoundary, NewDocumentModal Escape/inline error, aria-pressed, offline retry, pagination, and voice provenance/offsets", async () => {
    // H25: ErrorBoundary catches render crashes cleanly and provides recovery controls
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    function Boom(): never {
      throw new Error("Simulated Tiptap render crash");
    }
    render(
      <ErrorBoundary scopeLabel="Document Editor">
        <Boom />
      </ErrorBoundary>,
    );
    expect(screen.getByRole("alert").textContent).toContain("Document Editor encountered an error");
    expect(screen.getByText(/Simulated Tiptap render crash/)).toBeTruthy();
    consoleErr.mockRestore();
    cleanup();

    // H26 & M14: NewDocumentModal closes on Escape and shows inline error message
    const onModalClose = vi.fn();
    render(
      <NewDocumentModal
        title="Q4 Report"
        language="bilingual"
        size="A4"
        orientation="portrait"
        isCreating={false}
        errorMessage="Title already exists"
        onTitleChange={() => {}}
        onLanguageChange={() => {}}
        onSizeChange={() => {}}
        onOrientationChange={() => {}}
        onSubmit={async () => {}}
        onClose={onModalClose}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("Title already exists");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onModalClose).toHaveBeenCalledTimes(1);
    cleanup();

    // H26 & M15: DocumentEditor exposes aria-pressed on formatting buttons and honest scroll-view footer
    render(
      <DocumentEditor
        document={sampleBilingualDoc}
        tiptapContent={toTiptapJson(sampleBilingualDoc) as unknown as Record<string, unknown>}
        readOnly={false}
        onSelectionChange={() => {}}
      />,
    );
    await waitFor(() => {
      const boldBtn = screen.getByRole("button", { name: "Bold" });
      expect(boldBtn.getAttribute("aria-pressed")).toMatch(/^(true|false)$/);
    });
    expect(screen.getByText(/Scroll View \(Paginated on PDF Export\)/)).toBeTruthy();
    cleanup();

    // M16: AiVoicePanel forwards NFC startOffset/endOffset and preserves voice_command provenance on transcript edit
    let capturedPlanBody: Record<string, unknown> | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/speech/transcribe")) {
          return new Response(
            JSON.stringify({
              recognition: {
                provider: "mock",
                isMock: true,
                language: "en-US",
                transcript: "make bold",
                confidence: 0.99,
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes("/api/documents/") && url.includes("/ai/plan")) {
          capturedPlanBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return new Response(JSON.stringify({ error: "Rate limit exceeded" }), {
            status: 429,
            headers: { "Retry-After": "12" },
          });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    render(
      <AiVoicePanel
        documentId={sampleBilingualDoc.documentId}
        revision={2}
        readOnly={false}
        selectionBlockId="blk_para_en"
        selectedText="Operational"
        selectionGraphemeCount={11}
        selectionStartOffset={0}
        selectionEndOffset={11}
        onDocumentUpdated={async () => {}}
        apiHeaders={{}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Mock EN Voice" }));
    await waitFor(() => {
      expect(screen.getByText(/^Voice$/)).toBeTruthy();
    });
    // Edit transcript -> provenance MUST stay voice_command (not silently reset to typed_ai)
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "make bold please" } });
    expect(screen.getByText(/Voice \(edited\)/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Plan Operation" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("wait 12s");
    });
    const planBody = capturedPlanBody as Record<string, unknown> | null;
    expect(planBody?.source).toBe("voice_command");
    expect((planBody?.selection as Record<string, unknown>)?.startOffset).toBe(0);
    expect((planBody?.selection as Record<string, unknown>)?.endOffset).toBe(11);
    cleanup();

    // M14 & M15 & H26: App renders offline retry screen on API failure, then recovers on Retry + shows pagination & aria-current
    let healthAttempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/health")) {
          healthAttempt++;
          if (healthAttempt === 1) {
            throw new Error("ECONNREFUSED");
          }
          return new Response(JSON.stringify({ status: "ok", authMode: "provisional-local" }), { status: 200 });
        }
        if (url.includes("/api/documents")) {
          return new Response(JSON.stringify({ documents: [sampleBilingualDoc], total: 65 }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText(/Workspace API Unreachable/)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry Connection" }));
    await waitFor(() => {
      expect(screen.getByText("AI Office Suite")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("menuitem", { name: /Files & Docs/i }));
    fireEvent.click(await waitFor(() => screen.getByRole("menuitem", { name: /All Documents/i })));
    await waitFor(() => {
      expect(screen.getByRole("navigation", { name: "Document pagination" })).toBeTruthy();
    });
    const activeDocBtn = screen.getByRole("button", { name: /Monthly Report/ });
    expect(activeDocBtn.getAttribute("aria-current")).toBe("true");
    expect(screen.getByLabelText("Import DOCX file")).toBeTruthy();
  });

  it("TF-11: covers apiClient.ts utilities (safeReadJson, formatApiErrorMessage 429/503/fallback, arrayBufferToBase64, focus trap)", async () => {
    const apiClient = await import("../apps/web/src/lib/apiClient.ts");

    expect(apiClient.MAX_DOCX_UPLOAD_BYTES).toBe(10 * 1024 * 1024);

    // safeReadJson valid & malformed JSON fallback
    const okJson = await apiClient.safeReadJson(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    expect(okJson.ok).toBe(true);
    const badJson = await apiClient.safeReadJson(new Response("<html>502 Bad Gateway</html>", { status: 502 }));
    expect(badJson.error).toBe("Request failed with HTTP 502");

    // formatApiErrorMessage: 429 with header, 429 without valid header, 503 SERVICE_BUSY, generic fallback
    expect(
      apiClient.formatApiErrorMessage(
        new Response("", { status: 429, headers: { "Retry-After": "15" } }),
        {},
        "Fallback",
      ),
    ).toContain("wait 15s");
    expect(
      apiClient.formatApiErrorMessage(new Response("", { status: 429 }), {}, "Fallback"),
    ).toContain("wait a moment");
    expect(
      apiClient.formatApiErrorMessage(
        new Response("", { status: 503, headers: { "Retry-After": "7" } }),
        { code: "SERVICE_BUSY" },
        "Fallback",
      ),
    ).toContain("retry in 7s");
    expect(
      apiClient.formatApiErrorMessage(new Response("", { status: 400 }), { error: "Custom error" }, "Fallback"),
    ).toBe("Custom error");
    expect(
      apiClient.formatApiErrorMessage(new Response("", { status: 500 }), {}, "Fallback message"),
    ).toBe("Fallback message");

    // arrayBufferToBase64 multi-byte roundtrip
    const bytes = new Uint8Array([72, 101, 108, 108, 111]);
    expect(apiClient.arrayBufferToBase64(bytes.buffer)).toBe("SGVsbG8=");

    // Focus trap utility (Tab forward & Shift+Tab backward wrapping inside modal container)
    const modal = document.createElement("div");
    const btn1 = document.createElement("button");
    btn1.textContent = "First";
    const btn2 = document.createElement("button");
    btn2.textContent = "Last";
    modal.appendChild(btn1);
    modal.appendChild(btn2);
    document.body.appendChild(modal);
    Object.defineProperty(btn1, "offsetParent", { value: modal, configurable: true });
    Object.defineProperty(btn2, "offsetParent", { value: modal, configurable: true });

    expect(apiClient.getFocusableElements(modal)).toHaveLength(2);
    btn2.focus();
    const tabForward = new KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    apiClient.trapDialogTabKey(modal, tabForward);
    expect(tabForward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(btn1);

    btn1.focus();
    const tabBack = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, cancelable: true });
    apiClient.trapDialogTabKey(modal, tabBack);
    expect(tabBack.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(btn2);

    // Non-Tab key or null container is a safe no-op
    const escEv = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    apiClient.trapDialogTabKey(modal, escEv);
    expect(escEv.defaultPrevented).toBe(false);
    document.body.removeChild(modal);
  });

  it("TF-11 / VOC-T27 / VOC-T28: exercises AiVoicePanel keyboard Ctrl+Enter, dictation mode, PTT mic lifecycle & unmount cleanup, approve/reject, undo, 401 & 409", async () => {
    const onDocumentUpdated = vi.fn(async () => {});
    const onRevisionConflict = vi.fn();
    const onUnauthorized = vi.fn();
    const stopTrackSpy = vi.fn();

    // 1. Mock getUserMedia -> start PTT -> unmount cleans up active microphone stream immediately (VOC-T27)
    const originalMediaDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => ({
          getTracks: () => [{ stop: stopTrackSpy }],
        })),
      },
    });

    const mockProposal = {
      operationId: "op-ui-1",
      documentId: sampleBilingualDoc.documentId,
      expectedRevision: 2,
      action: "insert_text",
      params: { text: "Quarterly update" },
      requestedBy: "u1",
      riskLevel: "low",
      requiresApproval: true,
      source: "typed_ai",
      inputLanguage: "en",
      outputLanguage: "en",
      originalCommand: 'insert "Quarterly update"',
      explanation: "Insert dictated text into paragraph.",
      previewDiff: {
        targetBlockId: "blk_para_en",
        beforeText: "Operational summary",
        afterText: "Operational summary Quarterly update",
      },
      createdAt: "2026-11-26T00:00:00.000Z",
    };

    let applyStatus = 200;
    let planStatus = 200;
    let transcribeStatus = 200;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/speech/transcribe")) {
          if (transcribeStatus === 401) return new Response(JSON.stringify({ error: "Expired" }), { status: 401 });
          return new Response(
            JSON.stringify({
              recognition: {
                provider: "mock",
                isMock: true,
                language: "km-KH",
                transcript: "បញ្ចូលតារាង ៣x៣",
                confidence: 0.99,
                disclaimer: "Mock adapter",
              },
            }),
            { status: transcribeStatus },
          );
        }
        if (url.includes("/api/documents/") && url.includes("/ai/plan")) {
          if (planStatus === 401) return new Response(JSON.stringify({ error: "Expired" }), { status: 401 });
          if (planStatus === 409) return new Response(JSON.stringify({ error: "Stale rev" }), { status: 409 });
          return new Response(JSON.stringify({ proposal: mockProposal }), { status: 200 });
        }
        if (url.includes("/ai/apply")) {
          if (applyStatus === 401) return new Response(JSON.stringify({ error: "Expired" }), { status: 401 });
          if (applyStatus === 409) return new Response(JSON.stringify({ error: "Conflict on apply" }), { status: 409 });
          return new Response(JSON.stringify({ document: sampleBilingualDoc }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    const { unmount } = render(
      <AiVoicePanel
        documentId={sampleBilingualDoc.documentId}
        revision={2}
        readOnly={false}
        selectionBlockId="blk_para_en"
        selectedText="Operational"
        onDocumentUpdated={onDocumentUpdated}
        onRevisionConflict={onRevisionConflict}
        onUnauthorized={onUnauthorized}
        apiHeaders={{ "x-test": "1" }}
      />,
    );

    // Start PTT mic -> verify active status -> unmount stops track (VOC-T27)
    fireEvent.click(screen.getByRole("button", { name: "Mic Test (Mock STT)" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Stop & Run Mock STT/ })).toBeTruthy();
    });
    unmount();
    expect(stopTrackSpy).toHaveBeenCalledTimes(1);

    // 2. Full interactive & keyboard flow (VOC-T28): language/mode selectors, Ctrl+Enter plan, Reject, Approve & Apply, Undo
    render(
      <AiVoicePanel
        documentId={sampleBilingualDoc.documentId}
        revision={2}
        readOnly={false}
        selectionBlockId="blk_para_en"
        selectedText="Operational"
        onDocumentUpdated={onDocumentUpdated}
        onRevisionConflict={onRevisionConflict}
        onUnauthorized={onUnauthorized}
        apiHeaders={{}}
      />,
    );

    // Switch input language to km, output to en, mode to dictation
    const selects = screen.getAllByRole("combobox");
    fireEvent.change(selects[0]!, { target: { value: "km" } });
    fireEvent.change(selects[1]!, { target: { value: "en" } });
    fireEvent.change(selects[2]!, { target: { value: "dictation" } });

    // Start & Stop PTT runs Mock STT cleanly
    fireEvent.click(screen.getByRole("button", { name: "Mic Test (Mock STT)" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Stop & Run Mock STT/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Stop & Run Mock STT/ }));
    await waitFor(() => expect(screen.getByText(/SIMULATED \(isMock: true\)/)).toBeTruthy());

    // Type text and trigger Ctrl+Enter keyboard shortcut (VOC-T28)
    const textbox = screen.getByRole("textbox");
    fireEvent.change(textbox, { target: { value: "" } });
    fireEvent.change(textbox, { target: { value: "Quarterly update" } });
    fireEvent.keyDown(textbox, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(screen.getByText(/Proposed Action: insert_text/)).toBeTruthy());

    // Reject clears proposal cleanly
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(screen.queryByText(/Proposed Action: insert_text/)).toBeNull();

    // Plan again & Approve & Apply
    fireEvent.click(screen.getByRole("button", { name: "Plan Operation" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Approve & Apply" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Approve & Apply" }));
    await waitFor(() => expect(onDocumentUpdated).toHaveBeenCalledTimes(1));

    // Apply 409 conflict & 401 unauthorized paths
    fireEvent.click(screen.getByRole("button", { name: "Undo Last Change" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Approve & Apply" })).toBeTruthy());
    applyStatus = 409;
    fireEvent.click(screen.getByRole("button", { name: "Approve & Apply" }));
    await waitFor(() => expect(onRevisionConflict).toHaveBeenCalled());

    planStatus = 401;
    fireEvent.click(screen.getByRole("button", { name: "Plan Operation" }));
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalled());

    transcribeStatus = 401;
    fireEvent.click(screen.getByRole("button", { name: "Mock KM Voice" }));
    await waitFor(() => expect(onUnauthorized.mock.calls.length).toBeGreaterThanOrEqual(2));

    // Denied microphone permission shows safe status and preserves text controls (VOC-T01)
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => {
          throw new Error("PermissionDeniedError");
        }),
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mic Test (Mock STT)" }));
    await waitFor(() => {
      expect(screen.getByText(/Microphone permission denied or unavailable/)).toBeTruthy();
    });

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: originalMediaDevices,
    });
  });

  it("3-Zone UI/UX Rework: preserves Top Master Studio Headers, opens Left Fixed-Header animated vertical Sub-Header accordions with Escape dismissal, runs Data Prep subpanel, and renders Center Workspace AI Dock", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/health")) {
          return new Response(JSON.stringify({ status: "ok", authMode: "provisional-local" }), { status: 200 });
        }
        if (url.includes("/api/documents")) {
          return new Response(JSON.stringify({ documents: [sampleBilingualDoc], total: 1 }), { status: 200 });
        }
        if (url.includes("/api/data-prep/stage-and-profile")) {
          const parsedBody = JSON.parse(String(init?.body ?? "{}"));
          if (!parsedBody.filename || !parsedBody.csvText || parsedBody.profileScope !== "full") {
            return new Response(JSON.stringify({ error: "Invalid data-prep staging payload", code: "VALIDATION_ERROR" }), { status: 400 });
          }
          return new Response(
            JSON.stringify({ profile: { datasetId: "ds_workspace_preview", scope: "full", totalRows: 4 } }),
            { status: 200 },
          );
        }
        if (url.includes("/versions")) {
          return new Response(
            JSON.stringify({
              versions: [
                {
                  versionId: "ver_1",
                  documentId: sampleBilingualDoc.documentId,
                  revision: 1,
                  source: "seed",
                  summary: "Seeded bilingual fixture",
                  actorId: "user_editor",
                  createdAt: "2026-11-26T02:16:43Z",
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/audit")) {
          return new Response(
            JSON.stringify({
              events: [
                {
                  auditId: "aud_1",
                  action: "document.seed_bilingual",
                  outcome: "success",
                  summary: "Seeded fixture",
                  actorId: "user_editor",
                  actorRole: "editor",
                  source: "manual",
                  createdAt: "2026-11-26T02:16:43Z",
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("navigation", { name: "Workspace Studios" })).toBeTruthy();
      expect(screen.getByRole("navigation", { name: "Workspace Sections" })).toBeTruthy();
    });

    // 1. All 4 Master Studio Headers remain in the top bar
    expect(screen.getByRole("button", { name: "Document Studio" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Spreadsheets" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Presentations" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Intelligence BI" })).toBeTruthy();

    // 2. Clicking a Left Fixed-Header opens its vertical downward accordion; switching collapses previous; Escape closes it
    const filesHeader = screen.getByRole("menuitem", { name: /Files & Docs/ });
    const dataHeader = screen.getByRole("menuitem", { name: /Data & Analytics/ });
    expect(filesHeader.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu", { name: "Files & Docs sub-headers" })).toBeNull();

    fireEvent.click(filesHeader);
    expect(filesHeader.getAttribute("aria-expanded")).toBe("true");
    const filesMenu = screen.getByRole("menu", { name: "Files & Docs sub-headers" });
    expect(filesMenu.className).toContain("vertical-dropdown-wrap");
    expect(filesMenu.className).toContain("is-open");
    expect(screen.getByRole("menuitem", { name: "+ New Blank" })).toBeTruthy();

    // Clicking another Fixed-Header collapses Files & Docs smoothly and opens Data & Analytics vertically
    fireEvent.click(dataHeader);
    expect(filesHeader.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu", { name: "Files & Docs sub-headers" })).toBeNull();
    expect(dataHeader.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("menu", { name: "Data & Analytics sub-headers" })).toBeTruthy();

    // Escape closes the open vertical accordion when no modal is open
    fireEvent.keyDown(window, { key: "Escape" });
    expect(dataHeader.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu", { name: "Data & Analytics sub-headers" })).toBeNull();

    // 3. Exclusive sub-header active states: Certified Metrics does not mark DuckDB 1M Spill active
    fireEvent.click(dataHeader);
    const certBtn = screen.getByRole("menuitem", { name: /Certified Metrics/ });
    const duckBtn = screen.getByRole("menuitem", { name: /DuckDB 1M Spill/ });
    fireEvent.click(certBtn);
    expect(certBtn.className).toContain("is-active");
    expect(duckBtn.className).not.toContain("is-active");

    // Open Stage & Profile -> keeps section open & runs live profile endpoint inside Center Workspace
    fireEvent.click(screen.getByRole("menuitem", { name: /Stage & Profile/ }));
    expect(dataHeader.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Run Stage & Profile" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Run Stage & Profile" }));
    await waitFor(() => {
      expect(screen.getByText(/ds_workspace_preview/)).toBeTruthy();
    });

    // 4. Versions & Audit -> Audit Trail opens cleanly, Escape closes drawer first without sticking or collapsing sidebar
    const versionsHeader = screen.getByRole("menuitem", { name: /Versions & Audit/ });
    fireEvent.click(versionsHeader);
    const auditBtn = screen.getByRole("menuitem", { name: /Audit Trail/ }) as HTMLButtonElement;
    await waitFor(
      () => {
        expect(auditBtn.disabled).toBe(false);
      },
      { timeout: 5000 },
    );
    fireEvent.click(auditBtn);
    await waitFor(
      () => {
        expect(screen.getByRole("dialog", { name: "Version & Audit History" })).toBeTruthy();
      },
      { timeout: 5000 },
    );
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Version & Audit History" })).toBeNull();
    });
    // Left accordion stays open after Escape dismissed only the modal
    expect(versionsHeader.getAttribute("aria-expanded")).toBe("true");

    // 5. Center Workspace contains the integrated AI & Voice Assistant Dock (starts compact, expands on click)
    const workspaceMain = screen.getByRole("main", { name: "Center Workspace" });
    await waitFor(() => {
      expect(workspaceMain.querySelector('[aria-label="AI and Voice Assistant"]')).toBeTruthy();
    });
    const expandBtn = screen.getByRole("button", { name: "Expand AI Controls" });
    fireEvent.click(expandBtn);
    expect(screen.getByRole("button", { name: "Compact Dock" })).toBeTruthy();
    expect(screen.getByText(/Explicit Mock Disclosure \(isMock: true\)/)).toBeTruthy();
  });

  it("Impeccable UI Remediation: enforces 2-step restore guardrail, RBAC read-only explainability, bilingual lang, ARIA tabpanel, and LeftNavRail arrow keys", async () => {
    const onClose = vi.fn();
    const onRestore = vi.fn(async () => {});

    // 1. VersionAuditDrawer 2-step restore confirmation (clean + dirty) & WAI-ARIA tabpanel/ArrowRight
    render(
      <VersionAuditDrawer
        versions={[
          {
            versionId: "v1",
            documentId: sampleBilingualDoc.documentId,
            revision: 1,
            snapshot: sampleBilingualDoc,
            summary: "Initial",
            source: "manual",
            actorId: "u1",
            createdAt: "2026-11-25T00:00:00.000Z",
          },
          {
            versionId: "v2",
            documentId: sampleBilingualDoc.documentId,
            revision: 2,
            snapshot: sampleBilingualDoc,
            summary: "Second",
            source: "manual",
            actorId: "u1",
            createdAt: "2026-11-25T01:00:00.000Z",
          },
        ]}
        auditEvents={[]}
        currentRevision={2}
        readOnly={false}
        hasUnsavedChanges={true}
        effectiveRole="editor"
        onRestore={onRestore}
        onClose={onClose}
      />,
    );

    const allTab = screen.getByRole("tab", { name: "All" });
    expect(allTab.getAttribute("aria-controls")).toBe("history-tabpanel");
    expect(screen.getByRole("tabpanel")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Versions" }).getAttribute("aria-selected")).toBe("true");

    // Clicking Restore opens inline confirmation instead of mutating immediately
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(onRestore).not.toHaveBeenCalled();
    expect(screen.getByText(/Unsaved edits on the current document will be discarded/)).toBeTruthy();

    // First Escape dismisses only the restore confirmation, keeping the drawer open
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Confirm Restore" })).toBeNull();

    // Confirm Restore executes onRestore once
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm Restore" }));
    await waitFor(() => {
      expect(onRestore).toHaveBeenCalledWith(1);
    });
    cleanup();

    // 2. VersionAuditDrawer read-only Viewer banner & aria-describedby
    render(
      <VersionAuditDrawer
        versions={[
          {
            versionId: "v1",
            documentId: sampleBilingualDoc.documentId,
            revision: 1,
            snapshot: sampleBilingualDoc,
            summary: "Initial",
            source: "manual",
            actorId: "u1",
            createdAt: "2026-11-25T00:00:00.000Z",
          },
          {
            versionId: "v2",
            documentId: sampleBilingualDoc.documentId,
            revision: 2,
            snapshot: sampleBilingualDoc,
            summary: "Current",
            source: "manual",
            actorId: "u1",
            createdAt: "2026-11-25T01:00:00.000Z",
          },
        ]}
        auditEvents={[]}
        currentRevision={2}
        readOnly={true}
        canReadAudit={false}
        effectiveRole="viewer"
        onRestore={onRestore}
        onClose={onClose}
      />,
    );
    expect(
      screen.getByText(/Read-only role \(Viewer\): Restoring revisions, exporting, and reading the audit log \(audit:read\) are disabled/),
    ).toBeTruthy();
    expect(screen.getByText(/Audit log inspection requires Reviewer, Editor, Auditor, or Owner permission/)).toBeTruthy();
    const disabledRestore = screen.getByRole("button", { name: "Restore" }) as HTMLButtonElement;
    expect(disabledRestore.disabled).toBe(true);
    expect(disabledRestore.getAttribute("aria-describedby")).toBe("drawer-readonly-notice");
    cleanup();

    // 3. DocumentEditor read-only Reviewer banner + bilingual lang scoping (en with data-doc-language="bilingual")
    const { container } = render(
      <DocumentEditor
        document={sampleBilingualDoc}
        tiptapContent={toTiptapJson(sampleBilingualDoc) as unknown as Record<string, unknown>}
        readOnly={true}
        effectiveRole="reviewer"
        onSelectionChange={() => {}}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText(/Read-Only Mode \(reviewer\):/)).toBeTruthy();
    });
    const boldBtn = screen.getByRole("button", { name: "Bold" }) as HTMLButtonElement;
    expect(boldBtn.disabled).toBe(true);
    expect(boldBtn.getAttribute("aria-describedby")).toBe("editor-readonly-notice");
    expect(boldBtn.getAttribute("title")).toContain("Reviewer");
    const sheet = container.querySelector(".page-sheet");
    expect(sheet?.getAttribute("lang")).toBe("en");
    expect(sheet?.getAttribute("data-doc-language")).toBe("bilingual");
    expect(sheet?.getAttribute("data-authoring-clarity")).toBe("true");
    expect(sheet?.getAttribute("data-cursor-ignore")).toBe("true");
    cleanup();

    // 4. App LeftNavRail ArrowDown/ArrowRight/ArrowLeft + Viewer Save tooltip & Read-Only badge + Viewer Version History
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/health")) {
          return new Response(JSON.stringify({ status: "ok", authMode: "provisional-local" }), { status: 200 });
        }
        if (url.includes("/api/documents") && url.includes("/versions")) {
          return new Response(
            JSON.stringify({
              versions: [
                {
                  versionId: "v1",
                  documentId: sampleBilingualDoc.documentId,
                  revision: 1,
                  snapshot: sampleBilingualDoc,
                  summary: "Initial revision",
                  source: "manual",
                  actorId: "u1",
                  createdAt: "2026-11-25T00:00:00.000Z",
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/api/documents") && url.includes("/audit")) {
          return new Response(JSON.stringify({ error: "Role viewer is not authorized for audit:read." }), {
            status: 403,
          });
        }
        if (url.includes("/api/documents")) {
          return new Response(JSON.stringify({ documents: [sampleBilingualDoc], total: 1 }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("menuitem", { name: /Files & Docs/ })).toBeTruthy();
      expect(screen.getByLabelText("Document title")).toBeTruthy();
    });

    const filesHeader = screen.getByRole("menuitem", { name: /Files & Docs/ });
    const layoutHeader = screen.getByRole("menuitem", { name: /Page & Style/ });
    filesHeader.focus();
    fireEvent.keyDown(filesHeader, { key: "ArrowDown" });
    expect(document.activeElement).toBe(layoutHeader);

    fireEvent.keyDown(layoutHeader, { key: "ArrowRight" });
    expect(layoutHeader.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => {
      const pageSizeItem = screen.getByRole("menuitem", { name: /Page Size/ });
      expect(document.activeElement).toBe(pageSizeItem);
    });
    const pageSizeItem = screen.getByRole("menuitem", { name: /Page Size/ });
    fireEvent.keyDown(pageSizeItem, { key: "ArrowLeft" });
    expect(layoutHeader.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(layoutHeader);

    // Switch role to Viewer and verify Save tooltip does not advertise Ctrl+S while disabled
    fireEvent.click(screen.getByRole("button", { name: /Role: editor/ }));
    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "Workspace role selector" })).toBeTruthy();
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Workspace role selector" }), {
      target: { value: "viewer" },
    });
    await waitFor(() => {
      expect(screen.getByText("Read-Only (viewer)")).toBeTruthy();
    });
    const saveBtn = screen.getByRole("button", { name: /^Save/ }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(saveBtn.getAttribute("title")).toContain("Viewer");
    expect(saveBtn.getAttribute("title")).not.toContain("Ctrl+S");

    // Viewer can open Version History without 403 failure, while Audit Trail explains audit:read restriction
    fireEvent.click(screen.getByRole("menuitem", { name: /Versions & Audit/ }));
    const auditBtn = screen.getByRole("menuitem", { name: /Audit Trail/ }) as HTMLButtonElement;
    expect(auditBtn.disabled).toBe(true);
    expect(auditBtn.getAttribute("title")).toContain("audit:read");

    fireEvent.click(screen.getByRole("menuitem", { name: /Version History/ }));
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "Version & Audit History" })).toBeTruthy();
      expect(screen.getByText(/Initial revision/)).toBeTruthy();
    });
  });

  it("Theme Switcher & Paper Surface: defaults to Dark on first visit, persists Light/System preferences, and toggles Dark vs White Paper sheet even while read-only", async () => {
    let prefersDark = false;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: query.includes("prefers-color-scheme: dark") ? prefersDark : false,
        media: query,
        onchange: null,
        addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => listeners.add(cb),
        removeEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => listeners.delete(cb),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/health")) {
          return new Response(JSON.stringify({ status: "ok", authMode: "provisional-local" }), { status: 200 });
        }
        if (url.includes("/api/documents")) {
          return new Response(JSON.stringify({ documents: [sampleBilingualDoc], total: 1 }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    const { container } = render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("group", { name: "Color theme" })).toBeTruthy();
      expect(screen.getByLabelText("Document title")).toBeTruthy();
    });

    // 1. Default first-visit theme is Dark
    const darkBtn = screen.getByRole("button", { name: "Dark" });
    const lightBtn = screen.getByRole("button", { name: "Light" });
    const systemBtn = screen.getByRole("button", { name: "System" });
    expect(darkBtn.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(window.localStorage.getItem("aios.theme.preference")).toBe("dark");

    // 2. Dark manuscript sheet is active by default and toggles to Print White without disabling in Viewer role
    const sheet = container.querySelector(".page-sheet");
    expect(sheet?.getAttribute("data-paper-surface")).toBe("theme");
    expect(sheet?.classList.contains("paper-print")).toBe(false);

    const paperToggle = screen.getByRole("button", { name: "Paper: Dark" }) as HTMLButtonElement;
    fireEvent.click(paperToggle);
    expect(sheet?.getAttribute("data-paper-surface")).toBe("print");
    expect(sheet?.classList.contains("paper-print")).toBe(true);
    expect(window.localStorage.getItem("aios.paper.surface")).toBe("print");

    // Switch role to read-only Viewer and confirm Paper toggle stays interactive
    fireEvent.click(screen.getByRole("button", { name: /Role: editor/ }));
    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "Workspace role selector" })).toBeTruthy();
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Workspace role selector" }), {
      target: { value: "viewer" },
    });
    const whitePaperBtn = screen.getByRole("button", { name: "Paper: White" }) as HTMLButtonElement;
    expect(whitePaperBtn.disabled).toBe(false);
    fireEvent.click(whitePaperBtn);
    expect(sheet?.classList.contains("paper-print")).toBe(false);

    // 3. Switching to Light updates root dataset & localStorage and hides Dark-only Paper toggle
    fireEvent.click(lightBtn);
    expect(lightBtn.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(window.localStorage.getItem("aios.theme.preference")).toBe("light");
    expect(screen.queryByRole("button", { name: /^Paper:/ })).toBeNull();

    // 4. Switching to System tracks prefers-color-scheme live changes
    fireEvent.click(systemBtn);
    expect(systemBtn.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.theme).toBe("light");
    prefersDark = true;
    for (const cb of listeners) {
      cb({ matches: true } as MediaQueryListEvent);
    }
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("dark");
    });
  });

  it("Wave 2 M1/M2/M3/M4/M5/M6: covers template creation, DocumentEditor Find & Link guards, Embedded MCP drawer, live sub-panels, and live Spreadsheet/Presentation/BI tabs", async () => {
    const fetchCalls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    let currentDoc: StudioDocument = { ...sampleBilingualDoc };
    const currentWorkbook = {
      workbookId: "wb-1",
      tenantId: sampleBilingualDoc.tenantId,
      workspaceId: sampleBilingualDoc.workspaceId,
      title: "Corporate P&L Ledger",
      revision: 1,
      dateSystem: "1900",
      sheets: [
        {
          sheetId: "sheet-1",
          name: "Ledger",
          rowCount: 12,
          colCount: 6,
          cells: {
            A1: { value: "Revenue" },
            B1: { value: 150000, currency: "USD" },
            B2: { value: null, formula: "=SUM(B1:B1)", evaluatedValue: 150000, protected: true, currency: "USD" },
          },
        },
      ],
      createdBy: "user-1",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const currentDeck = {
      presentationId: "deck-1",
      tenantId: sampleBilingualDoc.tenantId,
      workspaceId: sampleBilingualDoc.workspaceId,
      title: "Q4 Executive Briefing",
      language: "bilingual",
      revision: 1,
      status: "draft",
      theme: {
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
      slides: [
        {
          slideId: "slide-1",
          order: 0,
          layoutId: "title_and_body",
          hidden: false,
          title: "Executive Revenue Summary",
          elements: [
            {
              elementId: "el-1",
              type: "text",
              xIn: 0.6,
              yIn: 1.5,
              widthIn: 11,
              heightIn: 3,
              text: "Net Sales reached $150,000.00 under FIN-POL-V1.",
            },
          ],
          speakerNotes: "Highlight Phnom Penh Q4 growth.",
        },
      ],
      createdBy: "user-1",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    let currentPackages = [
      {
        packageId: "pkg-1",
        packageVersion: 1,
        title: "Q4 Board Reporting Pack",
        lifecycleStatus: "staged",
        manifestDigestSha256: "a".repeat(64),
      },
    ];
    let certifiedMetrics = [
      {
        metricId: "FIN-NET-SALES",
        displayNameEn: "Net Sales",
        displayValue: "$150,000.00",
        reportingPeriod: "2026-Q4",
        datasetId: "finance_sales_lines",
        datasetVersion: 1,
        policyId: "FIN-POL-V1",
        approvalStatus: "certified",
      },
    ];
    let currentLinks: Array<Record<string, unknown>> = [];

    const svgPayload = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="220"><rect width="400" height="220" fill="#ffffff"/><text x="16" y="36">Net Sales $150,000.00</text></svg>';

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        let parsedBody: Record<string, unknown> | undefined;
        if (typeof init?.body === "string") {
          try {
            parsedBody = JSON.parse(init.body) as Record<string, unknown>;
          } catch {
            parsedBody = undefined;
          }
        }
        fetchCalls.push({ url, method, ...(parsedBody ? { body: parsedBody } : {}) });

        if (url.includes("/api/health")) {
          return new Response(JSON.stringify({ status: "ok", authMode: "provisional-local" }), { status: 200 });
        }
        if (url.includes("/api/documents/templates")) {
          return new Response(JSON.stringify({ templates: [] }), { status: 200 });
        }
        if (url.includes(`/api/documents/${currentDoc.documentId}`) && method === "PUT") {
          currentDoc = {
            ...currentDoc,
            revision: currentDoc.revision + 1,
            blocks: (parsedBody?.blocks as StudioDocument["blocks"]) ?? currentDoc.blocks,
          };
          return new Response(JSON.stringify({ document: currentDoc }), { status: 200 });
        }
        if (url.endsWith("/api/documents") || url.includes("/api/documents?")) {
          if (method === "POST") {
            const created: StudioDocument = {
              ...currentDoc,
              documentId: "44444444-4444-4444-8444-444444444444",
              title: String(parsedBody?.title ?? "Templated Doc"),
              revision: 1,
            };
            currentDoc = created;
            return new Response(JSON.stringify({ document: created }), { status: 201 });
          }
          return new Response(JSON.stringify({ documents: [currentDoc], total: 1 }), { status: 200 });
        }

        if (url.includes("/api/ai/agent/tools")) {
          return new Response(
            JSON.stringify({
              enabled: true,
              externalConnectorsEnabled: false,
              tools: [
                {
                  name: "get_document_outline",
                  description: "Inspect outline",
                  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                },
                {
                  name: "search_documents_content",
                  description: "Search docs",
                  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                },
                {
                  name: "plan_document_edit",
                  description: "Plan document edit",
                  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/api/ai/agent/connectors/") && url.endsWith("/test")) {
          return new Response(
            JSON.stringify({ error: "External MCP connectors disabled fail-closed.", code: "EXTERNAL_MCP_DISABLED" }),
            { status: 423 },
          );
        }
        if (url.includes("/api/ai/agent/connectors")) {
          if (method === "POST") {
            return new Response(
              JSON.stringify({
                externalConnectorsEnabled: false,
                connector: {
                  connectorId: "mcp_ext_1",
                  name: "Partner ERP",
                  endpointUrl: "https://erp.example.com/mcp",
                  transport: "streamable_http",
                  enabled: false,
                },
              }),
              { status: 201 },
            );
          }
          return new Response(
            JSON.stringify({
              externalConnectorsEnabled: false,
              connectors: [
                {
                  connectorId: "mcp_ext_1",
                  name: "Partner ERP",
                  endpointUrl: "https://erp.example.com/mcp",
                  transport: "streamable_http",
                  enabled: false,
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/api/ai/agent/inspect")) {
          return new Response(
            JSON.stringify({
              mode: "read_only_inspect",
              mutatedPersistentState: false,
              result: { outline: [{ heading: "Executive Summary" }] },
              trace: [{ tool: "get_document_outline", durationMs: 4, outcome: "ok" }],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/api/ai/agent/plan")) {
          return new Response(
            JSON.stringify({
              mode: "two_tier_proposal",
              requiresApproval: true,
              proposalType: "document_operation_proposal",
              proposal: {
                proposalId: "prop-mcp-1",
                documentId: currentDoc.documentId,
                expectedRevision: currentDoc.revision,
                operations: [],
              },
              trace: [{ tool: "plan_document_edit", durationMs: 8, outcome: "proposed" }],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/api/ai/agent/apply")) {
          currentDoc = { ...currentDoc, revision: currentDoc.revision + 1 };
          return new Response(JSON.stringify({ document: currentDoc }), { status: 200 });
        }

        if (url.includes("/api/admin/overview")) {
          return new Response(
            JSON.stringify({
              subscription: { planId: "enterprise_km", status: "active" },
              quotas: [{ dimension: "ai_calls", limit: 1000, used: 42, remaining: 958 }],
              invitations: { all: [{ invitationId: "inv-1", email: "analyst@co.kh", invitedRole: "editor", status: "pending" }] },
            }),
            { status: 200 },
          );
        }
        if (url.includes("/api/admin/usage")) {
          return new Response(JSON.stringify({ summary: { totalEstimatedCostUsd: "$1.25" } }), { status: 200 });
        }
        if (url.includes("/api/admin/invitations") && method === "POST") {
          return new Response(
            JSON.stringify({
              invitation: { invitationId: "inv-2", email: "cfo@co.kh", invitedRole: "reviewer", status: "pending" },
              inviteToken: "inv_tok_once_secret_123",
            }),
            { status: 201 },
          );
        }
        if (url.includes("/api/analytics/metrics")) {
          return new Response(JSON.stringify({ metrics: certifiedMetrics }), { status: 200 });
        }
        if (url.includes("/api/analytics/certify-dataset")) {
          return new Response(JSON.stringify({ datasetVersion: 2, metrics: certifiedMetrics }), { status: 200 });
        }
        if (url.includes("/api/integration/links")) {
          if (method === "POST") {
            currentDoc = { ...currentDoc, revision: currentDoc.revision + 1 };
            const linkView = {
              bindingId: "lnk-1",
              mode: parsedBody?.mode ?? "auto_sync",
              sourceMetricId: parsedBody?.metricId ?? "FIN-NET-SALES",
              sourceDatasetId: "finance_sales_lines",
              targetDocumentId: currentDoc.documentId,
              targetBlockId: "blk_metric_1",
              targetDocumentRevision: currentDoc.revision,
              boundValue: { displayValue: "$150,000.00" },
            };
            currentLinks = [linkView];
            return new Response(
              JSON.stringify({
                binding: linkView,
                linkedMetricReference: { metricId: linkView.sourceMetricId, cachedFormattedValue: "$150,000.00" },
                documentRevision: currentDoc.revision,
              }),
              { status: 201 },
            );
          }
          return new Response(JSON.stringify({ links: currentLinks, total: currentLinks.length }), { status: 200 });
        }
        if (url.includes("/api/workflow/packages/") && url.endsWith("/approve")) {
          currentPackages = currentPackages.map((p) =>
            url.includes(`/${encodeURIComponent(p.packageId)}/`) || url.includes(`/${p.packageId}/`)
              ? { ...p, lifecycleStatus: "approved" }
              : p,
          );
          const approvedPkg = currentPackages.find((p) => p.lifecycleStatus === "approved") ?? currentPackages[0];
          return new Response(JSON.stringify({ package: approvedPkg }), { status: 200 });
        }
        if (url.includes("/api/workflow/packages/") && url.endsWith("/publish")) {
          if (parsedBody?.externalTarget) {
            return new Response(
              JSON.stringify({ error: "External P1 targets blocked fail-closed.", code: "EXTERNAL_TARGET_LOCKED" }),
              { status: 423 },
            );
          }
          currentPackages = currentPackages.map((p) => ({ ...p, lifecycleStatus: "published" }));
          return new Response(JSON.stringify({ package: currentPackages[0] }), { status: 200 });
        }
        if (url.includes("/api/workflow/packages")) {
          if (method === "POST") {
            const createdPkg = {
              packageId: `pkg-${currentPackages.length + 1}`,
              packageVersion: 1,
              title: String(parsedBody?.title ?? "Staged Package"),
              lifecycleStatus: "staged",
              manifestDigestSha256: "b".repeat(64),
            };
            currentPackages = [createdPkg, ...currentPackages];
            return new Response(JSON.stringify({ package: createdPkg }), { status: 201 });
          }
          return new Response(JSON.stringify({ packages: currentPackages }), { status: 200 });
        }

        if (url.endsWith("/api/spreadsheets")) {
          return new Response(
            JSON.stringify({
              spreadsheets: [{ workbookId: "wb-1", title: currentWorkbook.title, revision: currentWorkbook.revision, sheetCount: 1 }],
            }),
            { status: 200 },
          );
        }
        if (url.endsWith("/api/spreadsheets/wb-1")) {
          return new Response(JSON.stringify({ spreadsheet: currentWorkbook }), { status: 200 });
        }
        if (url.endsWith("/api/presentations")) {
          return new Response(
            JSON.stringify({
              presentations: [
                {
                  presentationId: "deck-1",
                  title: currentDeck.title,
                  language: "bilingual",
                  revision: currentDeck.revision,
                  status: "draft",
                  slideCount: 1,
                  themeId: "theme_corporate_navy",
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.endsWith("/api/presentations/deck-1")) {
          return new Response(JSON.stringify({ presentation: currentDeck }), { status: 200 });
        }
        if (url.endsWith("/api/bi/reports")) {
          return new Response(
            JSON.stringify({
              reports: [
                {
                  reportId: "rep-1",
                  title: "Q4 Financial BI Dashboard",
                  revision: 1,
                  status: "certified",
                  datasetManifestId: "ds-1",
                  datasetVersion: 1,
                  visualCount: 1,
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/api/bi/reports/rep-1/query")) {
          return new Response(
            JSON.stringify({
              report: { reportId: "rep-1", title: "Q4 Financial BI Dashboard", revision: 1, lastComputedAt: "2026-12-01T00:00:00Z" },
              policyScope: "dept:all",
              effectiveDepartments: ["Sales"],
              periodStart: "2026-10-01",
              periodEndExclusive: "2027-01-01",
              appliedFilters: {
                departments: ["Sales", "Services", "Retail"],
                region: "All Regions",
                currency: "USD",
                language: "en",
              },
              kpis: {
                netSales: "$150,000.00",
                revenueGrowth: "+20.00%",
                operatingProfit: "$40,000.00",
                operatingMargin: "26.67%",
                totalCosts: "$110,000.00",
              },
              primarySvg: svgPayload,
              visuals: {
                vis_rev: {
                  visualId: "vis-rev",
                  kind: "bar",
                  titleEn: "Revenue by Department",
                  titleKm: "ចំណូលតាមផ្នែក",
                  state: "rendered",
                  svg: svgPayload,
                  columns: ["Department", "Net Sales"],
                  rows: [["Sales", "$150,000.00"]],
                },
              },
              table: {
                columns: ["Department", "Net Sales"],
                rows: [["Sales", "$150,000.00"]],
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    // 1. DocumentEditor Find & Replace + unsafe Link block verification
    const editorHost = render(
      <DocumentEditor
        document={sampleBilingualDoc}
        tiptapContent={toTiptapJson(sampleBilingualDoc) as unknown as Record<string, unknown>}
        readOnly={false}
        effectiveRole="editor"
        syncVersion={0}
        onSelectionChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Find & Replace" }));
    fireEvent.change(screen.getByLabelText("Find text"), { target: { value: "Phnom Penh" } });
    await waitFor(() => {
      expect(screen.getByText("1 of 1")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    fireEvent.change(screen.getByLabelText("Link URL"), { target: { value: "javascript:alert(1)" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply Link" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toMatch(/https:|mailto:/i);
    });
    editorHost.unmount();

    // 2. Full App integration: Templates -> Embedded MCP -> Admin/Analytics/Packages SubPanels -> Live Studios
    render(<App />);
    await waitFor(() => {
      expect(screen.getByLabelText("Document title")).toBeTruthy();
    });

    // Template creation via NewDocumentModal
    fireEvent.click(screen.getByRole("menuitem", { name: /Files & Docs/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /\+ New Blank/i }));
    await waitFor(() => {
      expect(screen.getByRole("group", { name: "Document templates" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: /Monthly Management Report/i }));
    const titleInput = screen.getByPlaceholderText(/Q4 Finance Brief/i);
    fireEvent.change(titleInput, { target: { value: "December Board Report" } });
    fireEvent.click(screen.getByRole("button", { name: "Create Document" }));
    await waitFor(() => {
      const postCall = fetchCalls.find((c) => c.method === "POST" && c.url === "/api/documents");
      expect(postCall?.body?.templateId).toBe("monthly-management-report");
    });

    // Embedded MCP Drawer inside AiVoicePanel
    fireEvent.click(screen.getByRole("button", { name: "Embedded MCP Tools & Trace" }));
    await waitFor(() => {
      const toolSelect = screen.getByLabelText("Embedded MCP Tool") as HTMLSelectElement;
      const optionLabels = Array.from(toolSelect.options).map((o) => o.textContent ?? "");
      expect(optionLabels).toContain("get_document_outline (read-only)");
      expect(optionLabels).toContain("search_documents_content (read-only)");
      expect(optionLabels.some((label) => label.includes("plan_document_edit"))).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: "Inspect via MCP" }));
    await waitFor(() => {
      expect(screen.getByLabelText("Embedded MCP Execution Trace")).toBeTruthy();
      const inspectCall = fetchCalls.find((c) => c.url === "/api/ai/agent/inspect" && c.method === "POST");
      expect(inspectCall?.body).toEqual({
        tool: "get_document_outline",
        args: { documentId: "44444444-4444-4444-8444-444444444444" },
      });
    });
    fireEvent.change(screen.getByLabelText("MCP Proposal Command"), { target: { value: "Summarize revenue" } });
    fireEvent.click(screen.getByRole("button", { name: "Plan via Embedded MCP" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Approve & Apply MCP Plan" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve & Apply MCP Plan" }));
    await waitFor(() => {
      expect(fetchCalls.some((c) => c.url === "/api/ai/agent/apply" && c.method === "POST")).toBe(true);
    });
    fireEvent.click(screen.getByRole("button", { name: "Test Connection" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("423");
    });

    // Live WorkspaceSubPanel: Admin Quotas + One-Time Invite Token
    fireEvent.click(screen.getByRole("menuitem", { name: /Admin & Governance/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Quotas & Jobs/i }));
    await waitFor(() => {
      expect(screen.getByText(/enterprise_km/i)).toBeTruthy();
    });
    fireEvent.change(screen.getByLabelText("Invite Colleague Email"), { target: { value: "cfo@co.kh" } });
    fireEvent.click(screen.getByRole("button", { name: "Send Invitation" }));
    await waitFor(() => {
      expect(screen.getByText(/inv_tok_once_secret_123/)).toBeTruthy();
    });

    // Live WorkspaceSubPanel: Certified Metrics + Insert into Document
    fireEvent.click(screen.getByRole("menuitem", { name: /Data & Analytics/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Certified Metrics/i }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Insert into Document" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Insert into Document" }));
    await waitFor(() => {
      const putDoc = fetchCalls.find((c) => c.method === "PUT" && c.url.includes("/api/documents/"));
      expect(putDoc).toBeTruthy();
    });

    // Live WorkspaceSubPanel: Workflow Links (POST /api/integration/links without document reloads activeDoc)
    fireEvent.click(screen.getByRole("menuitem", { name: /Workflows/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Linked Objects/i }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Link Metric to Active Doc" })).toBeTruthy();
    });
    const docGetsBeforeLink = fetchCalls.filter((c) => c.method === "GET" && c.url.startsWith("/api/documents?")).length;
    fireEvent.click(screen.getByRole("button", { name: "Link Metric to Active Doc" }));
    await waitFor(() => {
      const linkPost = fetchCalls.find((c) => c.method === "POST" && c.url === "/api/integration/links");
      expect(linkPost?.body?.metricId).toBe("FIN-NET-SALES");
      const docGetsAfterLink = fetchCalls.filter((c) => c.method === "GET" && c.url.startsWith("/api/documents?")).length;
      expect(docGetsAfterLink).toBeGreaterThan(docGetsBeforeLink);
    });

    // Live WorkspaceSubPanel: Workflow Reporting Packages + lifecycleStatus + 423 External Gate
    fireEvent.click(screen.getByRole("menuitem", { name: /Reporting Packages/i }));
    await waitFor(() => {
      expect(screen.getByText("Q4 Board Reporting Pack")).toBeTruthy();
      expect(screen.getByText("staged")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Reporting Package" }));
    await waitFor(() => {
      const pkgPost = fetchCalls.find((c) => c.method === "POST" && c.url === "/api/workflow/packages");
      expect(pkgPost?.body?.artifactIds).toBeUndefined();
    });
    const approveButtons = screen.getAllByRole("button", { name: "Approve" }) as HTMLButtonElement[];
    fireEvent.click(approveButtons[0]!);
    await waitFor(() => {
      expect(screen.getByText("approved")).toBeTruthy();
      expect((screen.getAllByRole("button", { name: "Approve" })[0] as HTMLButtonElement).disabled).toBe(true);
    });
    const testExternalBtns = screen.getAllByRole("button", { name: "Test External Target (423)" });
    fireEvent.click(testExternalBtns[0]!);
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("423");
    });

    // Switch live top tabs: Spreadsheets -> Presentations -> Intelligence BI
    fireEvent.click(screen.getByRole("button", { name: "Spreadsheets" }));
    await waitFor(
      () => {
        expect((screen.getByLabelText("Cell A1") as HTMLInputElement).value).toBe("Revenue");
        expect((screen.getByLabelText("Cell B1") as HTMLInputElement).value).toBe("$150,000.00");
        expect((screen.getByLabelText("Cell B2") as HTMLInputElement).readOnly).toBe(true);
      },
      { timeout: 10_000 },
    );

    fireEvent.click(screen.getByRole("button", { name: "Presentations" }));
    await waitFor(
      () => {
        expect((screen.getByLabelText("Slide Title") as HTMLInputElement).value).toBe("Executive Revenue Summary");
      },
      { timeout: 10_000 },
    );

    fireEvent.click(screen.getByRole("button", { name: "Intelligence BI" }));
    await waitFor(
      () => {
        const img = screen.getByRole("img", { name: /Revenue by Department/i }) as HTMLImageElement;
        expect(img.src.startsWith("data:image/svg+xml;base64,")).toBe(true);
        expect(screen.getByRole("table")).toBeTruthy();
      },
      { timeout: 10_000 },
    );
  });

  it("Wave B Integration: Power BI Dashboard & Diagrams, Appearance 24-theme & Thinking Motion slot, Ctrl+K Command Palette, Feedback Drawer, Owner-only AI Visual Editor & AiVoicePanel Thinking Motion V2", async () => {
    const fetchCalls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    const planGate: { resolve: (() => void) | null } = { resolve: null };
    const sampleDashDoc = {
      dashboardId: "dash-exec-1",
      tenantId: sampleBilingualDoc.tenantId,
      workspaceId: sampleBilingualDoc.workspaceId,
      title: "Executive Commercial Dashboard",
      titleKm: "ផ្ទាំងគ្រប់គ្រងប្រតិបត្តិ",
      revision: 1,
      themeMode: "dark" as const,
      activeFilters: {
        departments: ["Sales", "Services", "Retail"],
        region: "All Regions",
        currency: "USD" as const,
        language: "en" as const,
      },
      tiles: [
        {
          tileId: "tile_wf_1",
          visualType: "diagram" as const,
          title: "Governance Approval Flow",
          titleKm: "លំហូរអនុម័ត",
          colSpan: 6 as const,
          rowHeight: "md" as const,
          diagramSpec: {
            diagramId: "diag-1",
            kind: "flowchart" as const,
            titleEn: "Governance Approval Flow",
            titleKm: "លំហូរអនុម័ត",
            direction: "LR" as const,
            nodes: [
              { id: "n1", label: "Draft", kind: "source" as const, status: "healthy" as const },
              { id: "n2", label: "Approve", kind: "output" as const, status: "healthy" as const },
            ],
            edges: [{ id: "e1", fromId: "n1", toId: "n2", label: "Sign" }],
          },
        },
      ],
      createdBy: "usr_editor",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };

    const sampleSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60"/></svg>';

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const body =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : undefined;
        fetchCalls.push({ url, method, body });

        if (url.includes("/api/health")) {
          return new Response(JSON.stringify({ status: "ok", authMode: "provisional-local" }), { status: 200 });
        }
        if (url.includes("/api/documents?") || url === "/api/documents") {
          return new Response(JSON.stringify({ documents: [sampleBilingualDoc], total: 1 }), { status: 200 });
        }
        if (url.includes("/api/documents/") && url.includes("/ai/plan")) {
          await new Promise<void>((resolve) => {
            planGate.resolve = resolve;
          });
          return new Response(
            JSON.stringify({
              proposal: {
                proposalId: "prop-1",
                expectedRevision: sampleBilingualDoc.revision,
                action: "replace_text",
                explanation: "Replace selected operational phrase",
                riskLevel: "low",
                source: "typed_ai",
                previewDiff: {
                  blockId: "blk_para_en",
                  beforeText: "Operational summary",
                  afterText: "Executive summary",
                },
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes("/api/presentations")) {
          return new Response(JSON.stringify({ presentations: [], total: 0 }), { status: 200 });
        }
        if (url.includes("/api/bi/reports") && method === "GET") {
          return new Response(JSON.stringify({ reports: [], total: 0 }), { status: 200 });
        }
        if (url === "/api/bi/dashboards" && method === "GET") {
          return new Response(
            JSON.stringify({
              dashboards: [sampleDashDoc],
              templates: [
                {
                  templateId: "executive-overview",
                  title: "Executive Overview",
                  titleKm: "ទិដ្ឋភាពទូទៅ",
                  description: "Executive KPI and diagram template",
                  category: "Executive",
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url === "/api/bi/dashboards/dash-exec-1" && method === "GET") {
          return new Response(JSON.stringify({ dashboard: sampleDashDoc }), { status: 200 });
        }
        if (url === "/api/bi/dashboards/dash-exec-1/render" && method === "POST") {
          return new Response(
            JSON.stringify({
              dashboard: sampleDashDoc,
              theme: "dark",
              appliedFilters: sampleDashDoc.activeFilters,
              baseKpis: {
                netSales: "$180,000",
                operatingProfit: "$42,000",
                operatingMargin: "23.3%",
                revenueGrowth: "+14.2%",
                totalCosts: "$138,000",
              },
              insights: [
                {
                  insightId: "ins_1",
                  severity: "positive",
                  title: "Margin Expansion",
                  summary: "Operating margin rose +2.1% QoQ.",
                  metricRef: "OP_MARGIN",
                },
              ],
              evaluatedTiles: [
                {
                  tileId: "tile_wf_1",
                  title: "Governance Approval Flow",
                  titleKm: "លំហូរអនុម័ត",
                  visualType: "diagram",
                  colSpan: 6,
                  svg: sampleSvg,
                  categories: [],
                  diagramKind: "flowchart",
                  nodeCount: 2,
                  edgeCount: 1,
                },
              ],
              compositeSvg: sampleSvg,
            }),
            { status: 200 },
          );
        }
        if (url === "/api/bi/dashboards/dash-exec-1/ai/plan" && method === "POST") {
          return new Response(
            JSON.stringify({
              proposal: {
                proposalId: "pbi-prop-1",
                actionSummary: "Add waterfall profitability visual",
                narrativeSummary: "Adds Revenue-to-EBITDA bridge tile.",
                requiresApproval: true,
              },
            }),
            { status: 200 },
          );
        }
        if (url === "/api/bi/dashboards/dash-exec-1/ai/apply" && method === "POST") {
          return new Response(JSON.stringify({ dashboard: { ...sampleDashDoc, revision: 2 } }), { status: 200 });
        }
        if (url.startsWith("/api/v1/feedback") && method === "GET") {
          return new Response(
            JSON.stringify({
              items: [],
              counts: { total: 0, pending: 0, reviewed: 0, resolved: 0, dismissed: 0 },
              total: 0,
              canTriage: false,
            }),
            { status: 200 },
          );
        }
        if (url === "/api/v1/feedback" && method === "POST") {
          return new Response(
            JSON.stringify({
              item: {
                feedback_id: "fb-1",
                category: "ui_polish",
                title: "Theme feedback",
                description: "Liquid glass topbar contrast looks sharp.",
                view_id: "appearance",
                priority: "normal",
                status: "pending",
                triage_note: null,
                created_at: "2026-12-01T00:00:00.000Z",
              },
            }),
            { status: 201 },
          );
        }
        if (url.startsWith("/api/v1/ai-visual-editor/components")) {
          return new Response(
            JSON.stringify({ components: [], overrides: {}, canEdit: false }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    const { container } = render(<App />);
    await waitFor(() => {
      expect(screen.getByLabelText("Document title")).toBeTruthy();
    });

    // 1. Default Dark Glass (generative-ui) + Adaptive Authoring Clarity on Document canvas
    expect(document.documentElement.dataset.pmTheme).toBe("generative-ui");
    expect(screen.getByTestId("document-canvas").getAttribute("data-authoring-clarity")).toBe("true");
    expect(screen.getByTestId("document-canvas").getAttribute("data-cursor-ignore")).toBe("true");

    // 2. Editor role does NOT expose Owner-only AI Visual Editor trigger
    expect(screen.queryByTestId("ai-visual-editor-trigger")).toBeNull();

    // 3. Thinking Motion V2 in AiVoicePanel shows active indicator + ThinkingBlock during AI Plan
    expect(screen.getByTestId("ai-dock-thinking-indicator")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Expand AI Controls" }));
    fireEvent.change(screen.getByLabelText(/Editable Transcript \/ Typed Instruction/i), {
      target: { value: "make bold" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Plan Operation" }));
    await waitFor(() => {
      expect(screen.getByText(/Planning deterministic document edit preview/i)).toBeTruthy();
    });
    planGate.resolve?.();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Approve & Apply" })).toBeTruthy();
    });

    // 4. Ctrl+K opens Command Palette -> switch straight to Power BI Dashboard & Diagrams
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: /Command palette/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("option", { name: /New Power BI Dashboard/i }));

    await waitFor(
      () => {
        expect(screen.getByRole("tab", { name: "Power BI Dashboard & Diagrams" }).getAttribute("aria-selected")).toBe("true");
        const promptInput = screen.getByLabelText("AI dashboard prompt") as HTMLInputElement;
        expect(promptInput.disabled).toBe(false);
      },
      { timeout: 10_000 },
    );

    // Exercise Power BI AI Copilot Plan & Apply + Manual Add Visual Diagram Builder
    fireEvent.change(screen.getByLabelText("AI dashboard prompt"), {
      target: { value: "Add a P&L waterfall bridge" },
    });
    await waitFor(() => {
      const btn = screen.getByRole("button", { name: "Generate Visual / Diagram" }) as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate Visual / Diagram" }));
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "AI Dashboard Proposal Preview" })).toBeTruthy();
    });
    const pbiProposalRegion = screen.getByRole("region", { name: "AI Dashboard Proposal Preview" });
    fireEvent.click(within(pbiProposalRegion).getByRole("button", { name: "Approve & Apply" }));
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "AI Dashboard Proposal Preview" })).toBeNull();
    });

    fireEvent.change(screen.getByLabelText("Select visual type to add"), {
      target: { value: "diagram" },
    });
    fireEvent.click(screen.getByRole("button", { name: "+ Add Visual" }));
    await waitFor(
      () => {
        expect(screen.getByLabelText("Diagram kind")).toBeTruthy();
      },
      { timeout: 10_000 },
    );
    fireEvent.change(screen.getByLabelText("New node label"), {
      target: { value: "CFO Sign-Off" },
    });
    fireEvent.click(screen.getByRole("button", { name: "+ Add Node" }));
    expect(screen.getAllByText("CFO Sign-Off").length).toBeGreaterThanOrEqual(1);

    // 5. Switch to Appearance Studio tab (all 24 themes + ThinkingMotionStudio slot + Light/Dark sync)
    fireEvent.click(screen.getByTestId("studio-tab-appearance"));
    await waitFor(
      () => {
        expect(screen.getByRole("heading", { name: /Appearance & Design Studio/i })).toBeTruthy();
        expect(screen.getByRole("heading", { name: /AI Thinking Motion Studio/i })).toBeTruthy();
      },
      { timeout: 10_000 },
    );
    const porcelainCard = container.querySelector('[data-theme-preset="porcelain"]') as HTMLElement;
    fireEvent.click(porcelainCard);
    expect(document.documentElement.dataset.pmTheme).toBe("porcelain");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");

    const topbar = container.querySelector('[data-ai-component-id="topbar"]') as HTMLElement;
    fireEvent.click(within(topbar).getByRole("button", { name: "Dark" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    // 6. Open Feedback Drawer and submit feedback item
    fireEvent.click(screen.getByTestId("feedback-drawer-trigger"));
    await waitFor(
      () => {
        expect(screen.getByRole("dialog", { name: /Feedback/i })).toBeTruthy();
      },
      { timeout: 10_000 },
    );
    fireEvent.change(screen.getByLabelText(/Description|Feedback Details/i), {
      target: { value: "Liquid glass topbar contrast looks sharp." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Submit Feedback/i }));
    await waitFor(
      () => {
        expect(fetchCalls.some((c) => c.url === "/api/v1/feedback" && c.method === "POST")).toBe(true);
      },
      { timeout: 10_000 },
    );
    fireEvent.keyDown(window, { key: "Escape" });

    // 7. Promote Role -> owner and confirm AI Visual Editor trigger becomes visible
    fireEvent.click(screen.getByRole("button", { name: /Role: editor/ }));
    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "Workspace role selector" })).toBeTruthy();
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Workspace role selector" }), {
      target: { value: "owner" },
    });
    await waitFor(() => {
      expect(screen.getByTestId("ai-visual-editor-trigger")).toBeTruthy();
    });
  });

  it("Phase 2 UI/UX regressions: IME composition guards, hidden file inputs tabIndex=-1, Studio tab ArrowRight, LeftNavRail mobile Escape, and Link bar Escape focus restore", async () => {
    // 1. isImeComposing guards active IME composition (isComposing and legacy keyCode 229)
    expect(isImeComposing({ nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeComposing({ isComposing: true })).toBe(true);
    expect(isImeComposing({ keyCode: 229 })).toBe(true);
    expect(isImeComposing({ nativeEvent: { isComposing: false }, isComposing: false, keyCode: 13 })).toBe(false);

    // 2. LeftNavRail mobileOpen renders backdrop, close button, and Escape calls onCloseMobile
    const onCloseMobile = vi.fn();
    const { container: railContainer } = render(
      <LeftNavRail
        groups={[
          {
            id: "files",
            label: "Files & Docs",
            shortTag: "DOC",
            subHeaders: [{ id: "all_docs", label: "All Documents", onSelect: () => {} }],
          },
        ]}
        openHeaderId="files"
        onToggleHeader={() => {}}
        mobileOpen={true}
        onCloseMobile={onCloseMobile}
      />,
    );
    expect(railContainer.querySelector(".left-rail-mobile-backdrop")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close sections menu" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCloseMobile).toHaveBeenCalledTimes(1);
    cleanup();

    // 3. DocumentEditor Link popover Escape restores focus to Link button and image file input is hidden tabIndex=-1
    const { container: editorContainer } = render(
      <DocumentEditor
        document={sampleBilingualDoc}
        tiptapContent={toTiptapJson(sampleBilingualDoc) as unknown as Record<string, unknown>}
        readOnly={false}
        onSelectionChange={() => {}}
      />,
    );
    const editorFileInputs = Array.from(editorContainer.querySelectorAll<HTMLInputElement>('input[type="file"]'));
    expect(editorFileInputs.length).toBeGreaterThanOrEqual(1);
    for (const fileInput of editorFileInputs) {
      expect(fileInput.hidden).toBe(true);
      expect(fileInput.tabIndex).toBe(-1);
    }
    const linkBtn = screen.getByRole("button", { name: "Link" });
    fireEvent.click(linkBtn);
    const linkRegion = await screen.findByRole("region", { name: "Hyperlink editor" });
    fireEvent.keyDown(linkRegion, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "Hyperlink editor" })).toBeNull();
    });
    expect(document.activeElement).toBe(linkBtn);
    cleanup();

    // 4. App nav.studio-tabs ArrowRight moves focus and switches studio tab; Import DOCX file input is hidden tabIndex=-1
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/health")) {
          return new Response(JSON.stringify({ status: "ok", authMode: "provisional-local" }), { status: 200 });
        }
        if (url.includes("/api/documents")) {
          return new Response(JSON.stringify({ documents: [sampleBilingualDoc], total: 1 }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );
    try {
      render(<App />);
      await waitFor(() => {
        expect(screen.getByText("AI Office Suite")).toBeTruthy();
      });
      const docxInput = screen.getByLabelText("Import DOCX file") as HTMLInputElement;
      expect(docxInput.hidden).toBe(true);
      expect(docxInput.tabIndex).toBe(-1);

      const docsTab = screen.getByTestId("studio-tab-documents");
      const sheetTab = screen.getByTestId("studio-tab-spreadsheets");
      docsTab.focus();
      fireEvent.keyDown(docsTab, { key: "ArrowRight" });
      await waitFor(() => {
        expect(sheetTab.getAttribute("aria-current")).toBe("page");
        expect(document.activeElement).toBe(sheetTab);
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

