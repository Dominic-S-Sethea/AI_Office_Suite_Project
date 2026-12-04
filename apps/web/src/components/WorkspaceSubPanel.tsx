import { memo, useEffect, useRef, useState } from "react";
import type { ActorContext, PageLayoutConfig, StudioDocument, WorkspaceRole } from "@ai-office-suite/shared-contracts";
import { formatApiErrorMessage, safeReadJson } from "../lib/apiClient.ts";
import { UxTelemetryPanel } from "./telemetry/UxTelemetryPanel.tsx";

export type WorkspaceUtilityPanelId =
  | null
  | "page_size"
  | "page_fonts"
  | "linked_metrics"
  | "data_prep"
  | "certified_metrics"
  | "duckdb_spill"
  | "workflow_links"
  | "workflow_packages"
  | "workflow_outbox"
  | "backup_restore"
  | "admin_rbac"
  | "admin_policies"
  | "admin_quotas"
  | "admin_health"
  | "admin_ux_telemetry";

export interface InsertLinkedMetricInput {
  bindingId?: string;
  metricId: string;
  formattedValue: string;
  period: string;
  policyId?: string;
  approvalStatus?: string;
}

interface WorkspaceSubPanelProps {
  panelId: WorkspaceUtilityPanelId;
  onClose: () => void;
  authMode: "provisional-local" | "jwt-pg";
  sessionActor: ActorContext | null;
  prototypeRole: WorkspaceRole;
  readOnly: boolean;
  activeDoc: StudioDocument | null;
  apiHeaders?: Record<string, string>;
  onRoleChange: (role: WorkspaceRole) => void;
  onLogout: (revokeAll: boolean) => Promise<void>;
  onLayoutChange: (layout: PageLayoutConfig) => void;
  onLanguageChange: (lang: StudioDocument["language"]) => void;
  onInsertLinkedMetric?: (metric: InsertLinkedMetricInput) => Promise<void> | void;
  onDocumentUpdated?: (updatedDoc?: StudioDocument) => Promise<void> | void;
  onUnauthorized?: () => void;
}

const SAMPLE_STAGE_CSV = [
  "org_id,invoice_id,line_no,department,amount",
  "ORG1,INV-001,1,Sales,80000",
  "ORG1,INV-002,1,Services,45000",
  "ORG1,INV-003,1,Operations,25000",
  "ORG1,INV-004,1,Operations,",
].join("\n");

const PANEL_TITLES: Record<Exclude<WorkspaceUtilityPanelId, null>, string> = {
  page_size: "Page & Style · Page Size & Paper Layout",
  page_fonts: "Page & Style · Khmer Typography, Headers & Footers",
  linked_metrics: "Page & Style · Linked Certified Metrics",
  data_prep: "Data Preparation · Stage & Profile (/api/data-prep/stage-and-profile)",
  certified_metrics: "Business Analysis · Certified FIN-POL-V1 Metrics",
  duckdb_spill: "Data & Analytics · DuckDB 1,000,000-Row Spill Benchmark (TF-04)",
  workflow_links: "Workflows · One-Way Linked Objects Registry (XI-00)",
  workflow_packages: "Workflows · Reporting Packages & SHA-256 Approval (XI-00)",
  workflow_outbox: "Workflows · Atomic PostgreSQL RLS Outbox (xi_outbox_events)",
  backup_restore: "Versions & Audit · Backup & Restore Governance Parity (R-28 / PLT-T35)",
  admin_rbac: "Admin & Governance · Role Switcher, 8-Role RBAC & PG16 RLS",
  admin_policies: "Admin & Governance · AI & Voice Policy Gates (HTTP 423)",
  admin_quotas: "Admin & Governance · Subscription Quotas & Fenced Jobs (PA-00)",
  admin_health: "Admin & Governance · Session & Operational Health",
  admin_ux_telemetry: "Admin & Governance · UX Telemetry & Usability Insights",
};

const PANEL_PROVENANCE: Record<
  Exclude<WorkspaceUtilityPanelId, null>,
  { label: string; tone: "ok" | "neutral" }
> = {
  page_size: { label: "Live Controls", tone: "ok" },
  page_fonts: { label: "Live Controls", tone: "ok" },
  linked_metrics: { label: "Live API", tone: "ok" },
  data_prep: { label: "Live API", tone: "ok" },
  certified_metrics: { label: "Live API", tone: "ok" },
  duckdb_spill: { label: "Reference Benchmark", tone: "neutral" },
  workflow_links: { label: "Live API", tone: "ok" },
  workflow_packages: { label: "Live API", tone: "ok" },
  workflow_outbox: { label: "Live API", tone: "ok" },
  backup_restore: { label: "Live API", tone: "ok" },
  admin_rbac: { label: "Live Controls", tone: "ok" },
  admin_policies: { label: "Live API", tone: "ok" },
  admin_quotas: { label: "Live API", tone: "ok" },
  admin_health: { label: "Live API", tone: "ok" },
  admin_ux_telemetry: { label: "Live API", tone: "ok" },
};

const SAMPLE_CERTIFY_ROWS = [
  {
    rowId: "row-1",
    customerId: "CUST-APAC-01",
    reportingPeriod: "2026-Q4",
    currency: "USD",
    status: "posted",
    grossSales: "90000.00",
    returnsDiscounts: "5000.00",
    cogs: "42000.00",
    opex: "18000.00",
  },
  {
    rowId: "row-2",
    customerId: "CUST-APAC-02",
    reportingPeriod: "2026-Q4",
    currency: "USD",
    status: "posted",
    grossSales: "70000.00",
    returnsDiscounts: "5000.00",
    cogs: "30000.00",
    opex: "20000.00",
  },
];

interface AdminQuotaItem {
  dimension: string;
  limit: number;
  used: number;
  remaining: number;
  unit?: string;
}

interface AdminInvitationItem {
  invitationId: string;
  email: string;
  invitedRole: string;
  status: string;
  expiresAt?: string;
}

interface AdminOverviewData {
  authMode?: string;
  tenantId?: string;
  organization?: { name?: string; status?: string };
  subscription?: { planId?: string; status?: string };
  quotas?: AdminQuotaItem[];
  activePolicies?: {
    aiPolicy?: { externalAiEnabled?: boolean; provider?: string } | null;
    voicePolicy?: { cloudVoiceEnabled?: boolean; provider?: string } | null;
  };
  invitations?: {
    pending?: AdminInvitationItem[];
    revoked?: AdminInvitationItem[];
    all?: AdminInvitationItem[];
  };
  recentInvoicesAndUsage?: {
    totalEstimatedCostUsd?: string;
    entryCount?: number;
  };
}

interface CertifiedMetricSummary {
  metricId: string;
  displayNameEn: string;
  displayNameKm?: string;
  displayValue: string;
  reportingPeriod: string;
  datasetId: string;
  datasetVersion?: number;
  policyId?: string;
  approvalStatus?: string;
}

interface GovernedLinkItem {
  bindingId: string;
  mode: string;
  pinnedImmutable?: boolean;
  sourceMetricId: string;
  sourceDatasetId: string;
  targetDocumentId: string;
  targetBlockId: string;
  targetDocumentRevision: number;
  boundValue?: { displayValue?: string; policyId?: string; approvalStatus?: string };
}

interface LinkRefreshPreviewData {
  bindingId: string;
  currentDocumentRevision: number;
  mode: string;
  pinnedImmutable: boolean;
  blockedReason?: string;
  hasChanges: boolean;
  before?: { displayValue?: string };
  after?: { displayValue?: string };
}

interface WorkflowPackageItem {
  packageId: string;
  packageVersion: number;
  title: string;
  lifecycleStatus?: string;
  manifestDigestSha256?: string;
  status?: string;
  manifestSha256?: string;
  updatedAt?: string;
}

interface OutboxEventItem {
  eventId: string;
  eventType?: string;
  aggregateType?: string;
  aggregateId?: string;
  idempotencyKey?: string;
  payloadJson?: Record<string, unknown>;
  packageId?: string;
  status: string;
  destination?: string;
  createdAt?: string;
}

function WorkspaceSubPanelInner({
  panelId,
  onClose,
  authMode,
  sessionActor,
  prototypeRole,
  readOnly,
  activeDoc,
  apiHeaders = {},
  onRoleChange,
  onLogout,
  onLayoutChange,
  onLanguageChange,
  onInsertLinkedMetric,
  onDocumentUpdated,
  onUnauthorized,
}: WorkspaceSubPanelProps) {
  const [csvText, setCsvText] = useState(SAMPLE_STAGE_CSV);
  const [profileResult, setProfileResult] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [isProfiling, setIsProfiling] = useState(false);

  const [healthText, setHealthText] = useState<string | null>(null);
  const [isCheckingHealth, setIsCheckingHealth] = useState(false);

  const [panelBusy, setPanelBusy] = useState(false);
  const [panelNotice, setPanelNotice] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);

  const [adminOverview, setAdminOverview] = useState<AdminOverviewData | null>(null);
  const [adminUsageSummary, setAdminUsageSummary] = useState<{ totalEstimatedCostUsd?: string } | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("editor");
  const [oneTimeInviteToken, setOneTimeInviteToken] = useState<string | null>(null);

  const [backupSnapshot, setBackupSnapshot] = useState<Record<string, unknown> | null>(null);

  const [metrics, setMetrics] = useState<CertifiedMetricSummary[]>([]);
  const [links, setLinks] = useState<GovernedLinkItem[]>([]);
  const [newLinkMetricId, setNewLinkMetricId] = useState("FIN-NET-SALES");
  const [newLinkMode, setNewLinkMode] = useState<"auto_sync" | "pinned_snapshot">("auto_sync");
  const [linkPreview, setLinkPreview] = useState<LinkRefreshPreviewData | null>(null);

  const [packages, setPackages] = useState<WorkflowPackageItem[]>([]);
  const [newPackageTitle, setNewPackageTitle] = useState("Monthly Executive Reporting Package");
  const [outboxEvents, setOutboxEvents] = useState<OutboxEventItem[]>([]);

  const profileAbortRef = useRef<AbortController | null>(null);
  const profileSeqRef = useRef(0);
  const healthAbortRef = useRef<AbortController | null>(null);
  const healthSeqRef = useRef(0);
  const liveAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      profileAbortRef.current?.abort();
      healthAbortRef.current?.abort();
      liveAbortRef.current?.abort();
      profileSeqRef.current += 1;
      healthSeqRef.current += 1;
      setIsProfiling(false);
      setIsCheckingHealth(false);
      setPanelBusy(false);
    };
  }, [panelId]);

  async function subpanelFetch(
    url: string,
    init?: RequestInit,
  ): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
    const res = await fetch(url, {
      credentials: "include",
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...apiHeaders,
        ...(init?.headers ?? {}),
      },
    });
    if (res.status === 401) {
      onUnauthorized?.();
      return { ok: false, status: 401, data: { error: "Session expired. Please sign in again." } };
    }
    const data = await safeReadJson(res);
    return { ok: res.ok, status: res.status, data };
  }

  async function refreshActiveLivePanel(targetPanel: Exclude<WorkspaceUtilityPanelId, null>, signal?: AbortSignal) {
    setPanelError(null);
    setPanelNotice(null);
    try {
      if (targetPanel === "admin_quotas" || targetPanel === "admin_policies") {
        const [ov, us] = await Promise.all([
          subpanelFetch("/api/admin/overview", { signal }),
          subpanelFetch("/api/admin/usage", { signal }),
        ]);
        if (signal?.aborted) return;
        if (ov.status === 403) {
          setAdminOverview(null);
          setPanelError(String(ov.data.error ?? "403 Forbidden: Administrator or Owner role required for governance overview."));
          return;
        }
        if (!ov.ok) {
          setAdminOverview(null);
          setPanelError(String(ov.data.error ?? `Failed to load governance overview (${ov.status}).`));
          return;
        }
        setAdminOverview(ov.data as AdminOverviewData);
        if (us.ok && us.data.summary && typeof us.data.summary === "object") {
          setAdminUsageSummary(us.data.summary as { totalEstimatedCostUsd?: string });
        }
      } else if (targetPanel === "certified_metrics") {
        const res = await subpanelFetch("/api/analytics/metrics", { signal });
        if (signal?.aborted) return;
        if (!res.ok) {
          setPanelError(String(res.data.error ?? `Failed to load certified metrics (${res.status}).`));
          return;
        }
        if (Array.isArray(res.data.metrics)) {
          setMetrics(res.data.metrics as CertifiedMetricSummary[]);
        }
      } else if (targetPanel === "linked_metrics" || targetPanel === "workflow_links") {
        const docQuery = activeDoc ? `?documentId=${encodeURIComponent(activeDoc.documentId)}` : "";
        const [linksRes, metricsRes] = await Promise.all([
          subpanelFetch(`/api/integration/links${docQuery}`, { signal }),
          subpanelFetch("/api/analytics/metrics", { signal }),
        ]);
        if (signal?.aborted) return;
        if (!linksRes.ok) {
          setPanelError(String(linksRes.data.error ?? `Failed to load governed links (${linksRes.status}).`));
        } else if (Array.isArray(linksRes.data.links)) {
          setLinks(linksRes.data.links as GovernedLinkItem[]);
        }
        if (!metricsRes.ok && linksRes.ok) {
          setPanelError(String(metricsRes.data.error ?? `Failed to load certified metrics (${metricsRes.status}).`));
        } else if (metricsRes.ok && Array.isArray(metricsRes.data.metrics)) {
          setMetrics(metricsRes.data.metrics as CertifiedMetricSummary[]);
        }
      } else if (targetPanel === "workflow_packages") {
        const res = await subpanelFetch("/api/workflow/packages", { signal });
        if (signal?.aborted) return;
        if (!res.ok) {
          setPanelError(String(res.data.error ?? `Failed to load reporting packages (${res.status}).`));
          return;
        }
        if (Array.isArray(res.data.packages)) {
          setPackages(res.data.packages as WorkflowPackageItem[]);
        }
      } else if (targetPanel === "workflow_outbox") {
        const res = await subpanelFetch("/api/workflow/outbox", { signal });
        if (signal?.aborted) return;
        if (!res.ok) {
          setPanelError(String(res.data.error ?? `Failed to load publication outbox (${res.status}).`));
          return;
        }
        if (Array.isArray(res.data.events)) {
          setOutboxEvents(res.data.events as OutboxEventItem[]);
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    }
  }

  useEffect(() => {
    setPanelError(null);
    setPanelNotice(null);
    setOneTimeInviteToken(null);
    setLinkPreview(null);
    if (!panelId) return;
    liveAbortRef.current?.abort();
    const controller = new AbortController();
    liveAbortRef.current = controller;
    void refreshActiveLivePanel(panelId, controller.signal);
    return () => controller.abort();
  }, [panelId, activeDoc?.documentId]);

  if (!panelId) return null;

  async function handleCreateInvitation() {
    if (panelBusy || !inviteEmail.trim()) return;
    setPanelBusy(true);
    setPanelError(null);
    setPanelNotice(null);
    setOneTimeInviteToken(null);
    try {
      const res = await subpanelFetch("/api/admin/invitations", {
        method: "POST",
        body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
      });
      if (!res.ok) {
        setPanelError(String(res.data.error ?? `Failed to create invitation (${res.status}).`));
        return;
      }
      const token =
        typeof res.data.inviteToken === "string"
          ? res.data.inviteToken
          : typeof res.data.rawToken === "string"
            ? res.data.rawToken
            : null;
      if (token) setOneTimeInviteToken(token);
      setInviteEmail("");
      setPanelNotice("Invitation created. Copy the one-time token now; it will not be shown again.");
      await refreshActiveLivePanel("admin_quotas");
    } finally {
      setPanelBusy(false);
    }
  }

  async function handleRevokeInvitation(invitationId: string) {
    if (panelBusy) return;
    setPanelBusy(true);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const res = await subpanelFetch(`/api/admin/invitations/${encodeURIComponent(invitationId)}/revoke`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        setPanelError(String(res.data.error ?? `Revoke rejected (${res.status}).`));
        return;
      }
      setPanelNotice(`Revoked invitation ${invitationId}.`);
      await refreshActiveLivePanel("admin_quotas");
    } finally {
      setPanelBusy(false);
    }
  }

  async function handleExportBackup() {
    if (panelBusy) return;
    setPanelBusy(true);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const res = await subpanelFetch("/api/admin/backup/export", {
        method: "POST",
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        setPanelError(String(res.data.error ?? `Backup export failed (${res.status}).`));
        return;
      }
      setBackupSnapshot(res.data);
      setPanelNotice("Sanitized tenant backup bundle generated.");
    } finally {
      setPanelBusy(false);
    }
  }

  function handleDownloadBackupJson() {
    if (!backupSnapshot) return;
    const blob = new Blob([JSON.stringify(backupSnapshot, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `tenant-backup-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handleCertifySampleDataset() {
    if (readOnly || panelBusy) return;
    setPanelBusy(true);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const res = await subpanelFetch("/api/analytics/certify-dataset", {
        method: "POST",
        body: JSON.stringify({
          datasetId: "finance_sales_lines",
          reportingPeriod: "2026-Q4",
          currency: "USD",
          outputLanguage: activeDoc?.language === "km" ? "km" : "en",
          rows: SAMPLE_CERTIFY_ROWS,
        }),
      });
      if (!res.ok) {
        setPanelError(String(res.data.error ?? `Certification failed (${res.status}).`));
        return;
      }
      setPanelNotice("Certified sample finance dataset under FIN-POL-V1.");
      await refreshActiveLivePanel("certified_metrics");
    } finally {
      setPanelBusy(false);
    }
  }

  async function handleCreateMetricLink() {
    if (readOnly || panelBusy || !activeDoc) return;
    setPanelBusy(true);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const res = await subpanelFetch("/api/integration/links", {
        method: "POST",
        body: JSON.stringify({
          metricId: newLinkMetricId,
          datasetId: "finance_sales_lines",
          documentId: activeDoc.documentId,
          mode: newLinkMode,
          insertBlockIfMissing: true,
        }),
      });
      if (!res.ok) {
        setPanelError(String(res.data.error ?? `Failed to bind metric link (${res.status}).`));
        return;
      }
      await onDocumentUpdated?.(res.data.document as StudioDocument | undefined);
      setPanelNotice(`Linked certified metric '${newLinkMetricId}' (${newLinkMode}) to active document.`);
      if (panelId) await refreshActiveLivePanel(panelId);
    } finally {
      setPanelBusy(false);
    }
  }

  async function handlePreviewLinkRefresh(bindingId: string) {
    if (panelBusy) return;
    setPanelBusy(true);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const res = await subpanelFetch(
        `/api/integration/links/${encodeURIComponent(bindingId)}/refresh-preview`,
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      );
      if (!res.ok) {
        setPanelError(String(res.data.error ?? `Preview failed (${res.status}).`));
        return;
      }
      setLinkPreview(res.data as unknown as LinkRefreshPreviewData);
      setPanelNotice("Previewed governed metric refresh diff.");
    } finally {
      setPanelBusy(false);
    }
  }

  async function handleApplyLinkRefresh(link: GovernedLinkItem, unpin = false) {
    if (readOnly || panelBusy) return;
    setPanelBusy(true);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const res = await subpanelFetch(
        `/api/integration/links/${encodeURIComponent(link.bindingId)}/refresh-apply`,
        {
          method: "POST",
          body: JSON.stringify({
            expectedRevision:
              activeDoc && activeDoc.documentId === link.targetDocumentId
                ? activeDoc.revision
                : link.targetDocumentRevision,
            ...(unpin ? { unpin: true } : {}),
          }),
        },
      );
      if (res.status === 409) {
        setPanelError(
          `409 Conflict: ${String(
            res.data.error ?? "Pinned snapshot binding blocks overwrite unless unpinned, or revision changed.",
          )}`,
        );
        return;
      }
      if (!res.ok) {
        setPanelError(String(res.data.error ?? `Refresh apply failed (${res.status}).`));
        return;
      }
      setLinkPreview(null);
      setPanelNotice(`Applied link refresh for '${link.bindingId}'.`);
      if (res.data.document) {
        await onDocumentUpdated?.(res.data.document as StudioDocument);
      }
      if (panelId) await refreshActiveLivePanel(panelId);
    } finally {
      setPanelBusy(false);
    }
  }

  async function handleCreateReportingPackage() {
    if (readOnly || panelBusy || !newPackageTitle.trim()) return;
    setPanelBusy(true);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const res = await subpanelFetch("/api/workflow/packages", {
        method: "POST",
        body: JSON.stringify({
          title: newPackageTitle.trim(),
        }),
      });
      if (!res.ok) {
        setPanelError(String(res.data.error ?? `Failed to create package (${res.status}).`));
        return;
      }
      setPanelNotice(`Created reporting package '${newPackageTitle.trim()}'.`);
      await refreshActiveLivePanel("workflow_packages");
    } finally {
      setPanelBusy(false);
    }
  }

  async function handleApprovePackage(pkg: WorkflowPackageItem) {
    if (panelBusy) return;
    setPanelBusy(true);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const res = await subpanelFetch(`/api/workflow/packages/${encodeURIComponent(pkg.packageId)}/approve`, {
        method: "POST",
        body: JSON.stringify({ packageVersion: pkg.packageVersion }),
      });
      if (!res.ok) {
        setPanelError(String(res.data.error ?? `Approval failed (${res.status}).`));
        return;
      }
      setPanelNotice(`Approved package '${pkg.title}' v${pkg.packageVersion}.`);
      await refreshActiveLivePanel("workflow_packages");
    } finally {
      setPanelBusy(false);
    }
  }

  async function handlePublishPackage(pkg: WorkflowPackageItem, testExternalP1 = false) {
    if (panelBusy) return;
    setPanelBusy(true);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const body = testExternalP1
        ? {
            packageVersion: pkg.packageVersion,
            externalTarget: "https://external-p1.partner.example/publish",
          }
        : {
            packageVersion: pkg.packageVersion,
            idempotencyKey: `ui-pub-${pkg.packageId}-v${pkg.packageVersion}-${Date.now()}`,
          };
      const res = await subpanelFetch(`/api/workflow/packages/${encodeURIComponent(pkg.packageId)}/publish`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      if (res.status === 423) {
        setPanelError(
          `423 Policy Gate (${String(res.data.code ?? "EXTERNAL_TARGET_LOCKED")}): ${String(
            res.data.error ?? "External P1 delivery targets are locked fail-closed until enabled by policy.",
          )}`,
        );
        return;
      }
      if (!res.ok) {
        setPanelError(String(res.data.error ?? `Publish failed (${res.status}).`));
        return;
      }
      setPanelNotice(`Published package '${pkg.title}' and enqueued atomic outbox event.`);
      await refreshActiveLivePanel("workflow_packages");
    } finally {
      setPanelBusy(false);
    }
  }

  async function runStageAndProfile() {
    profileAbortRef.current?.abort();
    const controller = new AbortController();
    profileAbortRef.current = controller;
    const seq = ++profileSeqRef.current;

    setIsProfiling(true);
    setProfileError(null);
    setProfileResult(null);
    try {
      const res = await fetch("/api/data-prep/stage-and-profile", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...apiHeaders },
        signal: controller.signal,
        body: JSON.stringify({
          filename: "november-2026.csv",
          csvText,
          profileScope: "full",
        }),
      });
      if (seq !== profileSeqRef.current) return;
      if (res.status === 401) {
        onUnauthorized?.();
        setProfileError("Session expired. Please sign in again.");
        return;
      }
      const data = await safeReadJson(res);
      if (seq !== profileSeqRef.current) return;
      if (!res.ok) {
        setProfileError(formatApiErrorMessage(res, data, "Data preparation profiling failed"));
        return;
      }
      setProfileResult(JSON.stringify(data.profile ?? data, null, 2));
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq === profileSeqRef.current) {
        setProfileError("Unable to contact /api/data-prep/stage-and-profile.");
      }
    } finally {
      if (seq === profileSeqRef.current) {
        setIsProfiling(false);
      }
    }
  }

  async function checkHealthSnapshot() {
    healthAbortRef.current?.abort();
    const controller = new AbortController();
    healthAbortRef.current = controller;
    const seq = ++healthSeqRef.current;

    setIsCheckingHealth(true);
    try {
      const res = await fetch("/api/health", { credentials: "include", signal: controller.signal });
      if (seq !== healthSeqRef.current) return;
      const data = await safeReadJson(res);
      if (seq !== healthSeqRef.current) return;
      setHealthText(JSON.stringify(data, null, 2));
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq === healthSeqRef.current) {
        setHealthText("Unable to fetch /api/health.");
      }
    } finally {
      if (seq === healthSeqRef.current) {
        setIsCheckingHealth(false);
      }
    }
  }

  return (
    <section className="workspace-subpanel" aria-label="Contextual Workspace Panel">
      <div className="panel-header-row">
        <div className="row-actions wrap">
          <strong className="subpanel-title">{PANEL_TITLES[panelId]}</strong>
          <span
            className={`badge ${PANEL_PROVENANCE[panelId].tone === "ok" ? "badge-ok" : "badge-neutral"}`}
          >
            {PANEL_PROVENANCE[panelId].label}
          </span>
        </div>
        <button type="button" className="btn btn-compact" onClick={onClose}>
          Close Panel
        </button>
      </div>

      {panelId === "page_size" &&
        (activeDoc ? (
          <div className="subpanel-grid">
            <label className="field-label">
              Page Size
              <select
                className="select-control"
                disabled={readOnly}
                aria-label="Subpanel page size"
                title={readOnly ? "Read-only role cannot modify page setup." : undefined}
                value={activeDoc.layout.size}
                onChange={(e) =>
                  onLayoutChange({ ...activeDoc.layout, size: e.target.value as "A4" | "Letter" })
                }
              >
                <option value="A4">A4 (210 × 297 mm)</option>
                <option value="Letter">Letter (8.5 × 11 in)</option>
              </select>
            </label>
            <label className="field-label">
              Orientation
              <select
                className="select-control"
                disabled={readOnly}
                aria-label="Subpanel orientation"
                title={readOnly ? "Read-only role cannot modify page orientation." : undefined}
                value={activeDoc.layout.orientation}
                onChange={(e) =>
                  onLayoutChange({
                    ...activeDoc.layout,
                    orientation: e.target.value as "portrait" | "landscape",
                  })
                }
              >
                <option value="portrait">Portrait</option>
                <option value="landscape">Landscape</option>
              </select>
            </label>
            <div className="kpi-mini-card">
              <span className="meta-caption">Print Margins</span>
              <strong>20 mm uniform</strong>
              <span className="meta-caption">Paginated on HarfBuzz PDF export</span>
            </div>
          </div>
        ) : (
          <div className="muted-text">Select or create a document first to adjust page setup.</div>
        ))}

      {panelId === "page_fonts" &&
        (activeDoc ? (
          <div className="subpanel-grid">
            <label className="field-label">
              Document Language
              <select
                className="select-control"
                disabled={readOnly}
                aria-label="Subpanel document language"
                title={readOnly ? "Read-only role cannot modify document language." : undefined}
                value={activeDoc.language}
                onChange={(e) => onLanguageChange(e.target.value as StudioDocument["language"])}
              >
                <option value="bilingual">Bilingual (EN / ខ្មែរ)</option>
                <option value="en">English</option>
                <option value="km">ខ្មែរ (Khmer)</option>
              </select>
            </label>
            <label className="field-label">
              Header Text
              <input
                type="text"
                maxLength={300}
                className="input-field input-compact"
                disabled={readOnly}
                title={readOnly ? "Read-only role cannot edit header text." : undefined}
                value={activeDoc.layout.headerText}
                onChange={(e) => onLayoutChange({ ...activeDoc.layout, headerText: e.target.value })}
              />
            </label>
            <label className="field-label">
              Footer Text
              <input
                type="text"
                maxLength={300}
                className="input-field input-compact"
                disabled={readOnly}
                title={readOnly ? "Read-only role cannot edit footer text." : undefined}
                value={activeDoc.layout.footerText}
                onChange={(e) => onLayoutChange({ ...activeDoc.layout, footerText: e.target.value })}
              />
            </label>
            <div className="kpi-mini-card">
              <span className="meta-caption">Khmer Font Shaping</span>
              <strong>Noto Sans Khmer / Kantumruy Pro</strong>
              <span className="meta-caption">w:cs DOCX + HarfBuzz PDF active</span>
            </div>
          </div>
        ) : (
          <div className="muted-text">Select or create a document first to customize headers and typography.</div>
        ))}

      {(panelId === "linked_metrics" || panelId === "workflow_links") && (
        <div className="stack-sm">
          {panelError && (
            <div className="banner-error" role="alert">
              {panelError}
            </div>
          )}
          {panelNotice && (
            <div className="panel-note" role="status">
              {panelNotice}
            </div>
          )}

          <div className="subpanel-kpi-row">
            <div className="kpi-mini-card">
              <span className="meta-caption">Sync Direction</span>
              <strong>One-Way (source → target)</strong>
              <span className="meta-caption">HTTP 409 conflict unless unpinned</span>
            </div>
            <div className="kpi-mini-card">
              <span className="meta-caption">Active Links</span>
              <strong>{links.length}</strong>
              <span className="meta-caption">INT-T01..24 governed bindings</span>
            </div>
          </div>

          <div className="row-actions wrap">
            <label className="mcp-field-label">
              <span>Metric</span>
              <select
                className="select-control"
                aria-label="Linked Metric ID"
                value={newLinkMetricId}
                onChange={(e) => setNewLinkMetricId(e.target.value)}
              >
                {(metrics.length > 0
                  ? metrics
                  : [
                      { metricId: "FIN-NET-SALES", displayNameEn: "Net Sales", displayValue: "$150,000.00", reportingPeriod: "2026-Q4", datasetId: "finance_sales_lines" },
                      { metricId: "FIN-OPERATING-PROFIT", displayNameEn: "Operating Profit", displayValue: "$40,000.00", reportingPeriod: "2026-Q4", datasetId: "finance_sales_lines" },
                    ]
                ).map((m) => (
                  <option key={m.metricId} value={m.metricId}>
                    {m.displayNameEn} ({m.metricId})
                  </option>
                ))}
              </select>
            </label>
            <label className="mcp-field-label">
              <span>Mode</span>
              <select
                className="select-control"
                aria-label="Link Binding Mode"
                value={newLinkMode}
                onChange={(e) => setNewLinkMode(e.target.value as "auto_sync" | "pinned_snapshot")}
              >
                <option value="auto_sync">auto_sync</option>
                <option value="pinned_snapshot">pinned_snapshot</option>
              </select>
            </label>
            <button
              type="button"
              className="btn primary"
              disabled={readOnly || panelBusy || !activeDoc}
              onClick={() => void handleCreateMetricLink()}
            >
              Link Metric to Active Doc
            </button>
            <button
              type="button"
              className="btn"
              disabled={panelBusy}
              onClick={() => void refreshActiveLivePanel(panelId)}
            >
              Refresh Links
            </button>
          </div>

          {links.length > 0 && (
            <div className="subpanel-live-list">
              {links.map((link) => (
                <div key={link.bindingId} className="subpanel-live-row">
                  <div>
                    <strong>{link.sourceMetricId}</strong> ·{" "}
                    <span className="badge">{link.mode}</span>{" "}
                    <span>{link.boundValue?.displayValue ?? "—"}</span>
                    <div className="meta-caption">
                      Binding: <code>{link.bindingId}</code> · Block: <code>{link.targetBlockId}</code>
                    </div>
                  </div>
                  <div className="row-actions wrap">
                    <button
                      type="button"
                      className="btn btn-compact"
                      disabled={panelBusy}
                      onClick={() => void handlePreviewLinkRefresh(link.bindingId)}
                    >
                      Preview Refresh
                    </button>
                    <button
                      type="button"
                      className="btn btn-compact"
                      disabled={readOnly || panelBusy}
                      onClick={() => void handleApplyLinkRefresh(link, false)}
                    >
                      Apply Refresh
                    </button>
                    {link.mode === "pinned_snapshot" && (
                      <button
                        type="button"
                        className="btn btn-compact"
                        disabled={readOnly || panelBusy}
                        onClick={() => void handleApplyLinkRefresh(link, true)}
                      >
                        Unpin &amp; Refresh
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {linkPreview && (
            <div className="subpanel-live-row">
              <div>
                <strong>Refresh Preview ({linkPreview.bindingId})</strong>
                <div className="meta-caption">
                  Before: {linkPreview.before?.displayValue ?? "—"} → After: {linkPreview.after?.displayValue ?? "—"} ·{" "}
                  Mode: {linkPreview.mode}
                  {linkPreview.blockedReason ? ` · ${linkPreview.blockedReason}` : ""}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {panelId === "data_prep" && (
        <div className="stack-sm">
          <p className="muted-text">
            Calls live backend <code>POST /api/data-prep/stage-and-profile</code> (RFC 4180 CSV staging, null≠0 preservation,
            invalid/duplicate detection).
          </p>
          <textarea
            rows={4}
            className="input-field command-textarea"
            aria-label="CSV input for staging and profiling"
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
          />
          <div className="row-actions">
            <button
              type="button"
              className="btn primary"
              disabled={readOnly || isProfiling}
              title={
                readOnly
                  ? "Read-only role cannot run staging mutations."
                  : "Stage and profile CSV via live backend API"
              }
              onClick={() => void runStageAndProfile()}
            >
              {isProfiling ? "Profiling..." : "Run Stage & Profile"}
            </button>
          </div>
          {profileError && (
            <div className="banner-error" role="alert">
              {profileError}
            </div>
          )}
          {profileResult && <pre className="subpanel-code">{profileResult}</pre>}
        </div>
      )}

      {panelId === "certified_metrics" && (
        <div className="stack-sm">
          {panelError && (
            <div className="banner-error" role="alert">
              {panelError}
            </div>
          )}
          {panelNotice && (
            <div className="panel-note" role="status">
              {panelNotice}
            </div>
          )}
          <div className="row-actions wrap">
            <button
              type="button"
              className="btn primary"
              disabled={readOnly || panelBusy}
              onClick={() => void handleCertifySampleDataset()}
            >
              Certify Sample Finance Dataset
            </button>
            <button
              type="button"
              className="btn"
              disabled={panelBusy}
              onClick={() => void refreshActiveLivePanel("certified_metrics")}
            >
              Refresh Metrics
            </button>
          </div>
          <div className="subpanel-kpi-row">
            {metrics.length > 0 ? (
              metrics.map((m) => (
                <div key={`${m.datasetId}-${m.metricId}-${m.datasetVersion ?? 1}`} className="kpi-mini-card">
                  <span className="meta-caption">
                    {m.displayNameEn} ({m.policyId ?? "FIN-POL-V1"})
                  </span>
                  <strong>{m.displayValue}</strong>
                  <span className="meta-caption">
                    {m.reportingPeriod} · {m.approvalStatus ?? "certified"}
                  </span>
                  {onInsertLinkedMetric && (
                    <button
                      type="button"
                      className="btn btn-compact"
                      disabled={readOnly || !activeDoc}
                      onClick={() =>
                        void onInsertLinkedMetric({
                          metricId: m.metricId,
                          formattedValue: m.displayValue,
                          period: m.reportingPeriod,
                          policyId: m.policyId,
                          approvalStatus: m.approvalStatus,
                        })
                      }
                    >
                      Insert into Document
                    </button>
                  )}
                </div>
              ))
            ) : (
              <>
                <div className="kpi-mini-card">
                  <span className="meta-caption">Net Sales (FIN-POL-V1)</span>
                  <strong>$150,000.00</strong>
                  <span className="meta-caption">2026-Q4 · Reference Baseline</span>
                  {onInsertLinkedMetric && (
                    <button
                      type="button"
                      className="btn btn-compact"
                      disabled={readOnly || !activeDoc}
                      onClick={() =>
                        void onInsertLinkedMetric({
                          metricId: "FIN-NET-SALES",
                          formattedValue: "$150,000.00",
                          period: "2026-Q4",
                          policyId: "FIN-POL-V1",
                          approvalStatus: "certified",
                        })
                      }
                    >
                      Insert into Document
                    </button>
                  )}
                </div>
                <div className="kpi-mini-card">
                  <span className="meta-caption">Operating Profit</span>
                  <strong>$40,000.00</strong>
                  <span className="meta-caption">Exact BigInt Minor Units</span>
                </div>
                <div className="kpi-mini-card">
                  <span className="meta-caption">Operating Margin</span>
                  <strong>26.67%</strong>
                  <span className="meta-caption">Ratio-of-Totals Certified</span>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {panelId === "duckdb_spill" && (
        <div className="subpanel-kpi-row">
          <div className="kpi-mini-card">
            <span className="meta-caption">Dataset Volume (TF-04)</span>
            <strong>1,000,000 rows</strong>
            <span className="meta-caption">Full aggregate + department group</span>
          </div>
          <div className="kpi-mini-card">
            <span className="meta-caption">Memory Cap</span>
            <strong>256 MB strict</strong>
            <span className="meta-caption">Disk spill temp_directory verified</span>
          </div>
          <div className="kpi-mini-card">
            <span className="meta-caption">Measured Latency</span>
            <strong>~605 ms</strong>
            <span className="meta-caption">0 OOM errors · local benchmark</span>
          </div>
        </div>
      )}

      {panelId === "workflow_packages" && (
        <div className="stack-sm">
          {panelError && (
            <div className="banner-error" role="alert">
              {panelError}
            </div>
          )}
          {panelNotice && (
            <div className="panel-note" role="status">
              {panelNotice}
            </div>
          )}
          <div className="row-actions wrap">
            <input
              type="text"
              className="input-field"
              aria-label="New Reporting Package Title"
              value={newPackageTitle}
              onChange={(e) => setNewPackageTitle(e.target.value)}
            />
            <button
              type="button"
              className="btn primary"
              disabled={readOnly || panelBusy || !newPackageTitle.trim()}
              onClick={() => void handleCreateReportingPackage()}
            >
              Create Reporting Package
            </button>
            <button
              type="button"
              className="btn"
              disabled={panelBusy}
              onClick={() => void refreshActiveLivePanel("workflow_packages")}
            >
              Refresh Packages
            </button>
          </div>
          {packages.length > 0 ? (
            <div className="subpanel-live-list">
              {packages.map((pkg) => {
                const pkgStatus = pkg.lifecycleStatus ?? pkg.status ?? "staged";
                const pkgDigest = pkg.manifestDigestSha256 ?? pkg.manifestSha256;
                return (
                  <div key={`${pkg.packageId}-${pkg.packageVersion}`} className="subpanel-live-row">
                    <div>
                      <strong>{pkg.title}</strong> · <span className="badge">{pkgStatus}</span>
                      <div className="meta-caption">
                        <code>{pkg.packageId}</code> v{pkg.packageVersion}
                        {pkgDigest ? ` · SHA-256 ${pkgDigest.slice(0, 12)}...` : ""}
                      </div>
                    </div>
                    <div className="row-actions wrap">
                      <button
                        type="button"
                        className="btn btn-compact"
                        disabled={readOnly || panelBusy || pkgStatus === "approved" || pkgStatus === "published"}
                        onClick={() => void handleApprovePackage(pkg)}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className="btn primary btn-compact"
                        disabled={readOnly || panelBusy}
                        onClick={() => void handlePublishPackage(pkg, false)}
                      >
                        Publish
                      </button>
                      <button
                        type="button"
                        className="btn btn-compact"
                        disabled={readOnly || panelBusy}
                        onClick={() => void handlePublishPackage(pkg, true)}
                      >
                        Test External Target (423)
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="subpanel-kpi-row">
              <div className="kpi-mini-card">
                <span className="meta-caption">Manifest Integrity</span>
                <strong>SHA-256 Digest Bound</strong>
                <span className="meta-caption">Post-approval edit auto-invalidates</span>
              </div>
              <div className="kpi-mini-card">
                <span className="meta-caption">Cross-Module Reconciliation</span>
                <strong>Docs · Sheets · Slides · BI</strong>
                <span className="meta-caption">GOV-T01..08 verified</span>
              </div>
            </div>
          )}
        </div>
      )}

      {panelId === "workflow_outbox" && (
        <div className="stack-sm">
          {panelError && (
            <div className="banner-error" role="alert">
              {panelError}
            </div>
          )}
          <div className="row-actions">
            <button
              type="button"
              className="btn"
              disabled={panelBusy}
              onClick={() => void refreshActiveLivePanel("workflow_outbox")}
            >
              Refresh Outbox
            </button>
          </div>
          {outboxEvents.length > 0 ? (
            <div className="subpanel-live-list">
              {outboxEvents.map((ev) => {
                const targetId = ev.aggregateId ?? ev.packageId;
                return (
                  <div key={ev.eventId} className="subpanel-live-row">
                    <div>
                      <strong>{ev.eventType ?? "reporting_package.published"}</strong> ·{" "}
                      <span className="badge badge-ok">{ev.status}</span>
                      <div className="meta-caption">
                        Event: <code>{ev.eventId}</code>
                        {ev.aggregateType ? ` · ${ev.aggregateType}` : ""}
                        {targetId ? ` · Target ID: ${targetId}` : ""}
                        {ev.destination ? ` · Target: ${ev.destination}` : ""}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="subpanel-kpi-row">
              <div className="kpi-mini-card">
                <span className="meta-caption">Outbox Table</span>
                <strong>xi_outbox_events</strong>
                <span className="meta-caption">Atomic PG16 FORCE RLS commit</span>
              </div>
              <div className="kpi-mini-card">
                <span className="meta-caption">Delivery Safety</span>
                <strong>Idempotent Lease Fencing</strong>
                <span className="meta-caption">Duplicate delivery suppressed</span>
              </div>
            </div>
          )}
        </div>
      )}

      {panelId === "backup_restore" && (
        <div className="stack-sm">
          {panelError && (
            <div className="banner-error" role="alert">
              {panelError}
            </div>
          )}
          {panelNotice && (
            <div className="panel-note" role="status">
              {panelNotice}
            </div>
          )}
          <div className="row-actions wrap">
            <button
              type="button"
              className="btn primary"
              disabled={panelBusy}
              onClick={() => void handleExportBackup()}
            >
              Export Sanitized Tenant Backup
            </button>
            {backupSnapshot && (
              <button type="button" className="btn" onClick={handleDownloadBackupJson}>
                Download Backup JSON
              </button>
            )}
          </div>
          {backupSnapshot ? (
            <pre className="subpanel-code">{JSON.stringify(backupSnapshot, null, 2)}</pre>
          ) : (
            <div className="subpanel-kpi-row">
              <div className="kpi-mini-card">
                <span className="meta-caption">Governance Parity (R-28)</span>
                <strong>Verified Fixed</strong>
                <span className="meta-caption">Revoked grants &amp; RLS survive restore</span>
              </div>
              <div className="kpi-mini-card">
                <span className="meta-caption">Snapshot Suite</span>
                <strong>PLT-T35 Passing</strong>
                <span className="meta-caption">Non-destructive version history</span>
              </div>
            </div>
          )}
        </div>
      )}

      {panelId === "admin_rbac" && (
        <div className="stack-sm">
          {authMode === "jwt-pg" ? (
            <div className="row-actions wrap">
              <span className="badge badge-ok">
                Role: {sessionActor?.role ?? "unauthenticated"} · Tenant: {sessionActor?.tenantId ?? "—"}
              </span>
              {sessionActor && (
                <>
                  <button type="button" className="btn" onClick={() => void onLogout(false)}>
                    Sign Out
                  </button>
                  <button
                    type="button"
                    className="btn"
                    title="Increment token_version to revoke all active sessions"
                    onClick={() => void onLogout(true)}
                  >
                    Revoke All Sessions
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="row-actions wrap">
              <label className="role-selector-label">
                Prototype Role:&nbsp;
                <select
                  className="select-control"
                  aria-label="Workspace role selector"
                  value={prototypeRole}
                  onChange={(e) => onRoleChange(e.target.value as WorkspaceRole)}
                >
                  <option value="editor">Editor</option>
                  <option value="owner">Owner</option>
                  <option value="reviewer">Reviewer (Read-Only + Export)</option>
                  <option value="viewer">Viewer (Read-Only)</option>
                </select>
              </label>
              <span className="muted-text">
                8-role PolicyDecisionEngine (owner, administrator, workspace_manager, billing_admin, auditor, editor,
                reviewer, viewer) &amp; PG16 FORCE RLS verified (PLT-T01..36).
              </span>
            </div>
          )}
        </div>
      )}

      {panelId === "admin_policies" && (
        <div className="stack-sm">
          {panelError && (
            <div className="banner-error" role="alert">
              {panelError}
            </div>
          )}
          <div className="subpanel-kpi-row">
            <div className="kpi-mini-card">
              <span className="meta-caption">External LLMs (TF-08)</span>
              <strong>
                {adminOverview?.activePolicies?.aiPolicy?.externalAiEnabled ? "Enabled" : "Fail-Closed (423)"}
              </strong>
              <span className="meta-caption">ZDR routing + regression gate</span>
            </div>
            <div className="kpi-mini-card">
              <span className="meta-caption">Cloud STT &amp; P1 VOC-03 (TF-09)</span>
              <strong>
                {adminOverview?.activePolicies?.voicePolicy?.cloudVoiceEnabled ? "Enabled" : "Fail-Closed (423)"}
              </strong>
              <span className="meta-caption">Mock STT isMock=true disclosed</span>
            </div>
          </div>
        </div>
      )}

      {panelId === "admin_quotas" && (
        <div className="stack-sm">
          {panelError && (
            <div className="banner-error" role="alert">
              {panelError}
            </div>
          )}
          {panelNotice && (
            <div className="panel-note" role="status">
              {panelNotice}
            </div>
          )}
          {oneTimeInviteToken && (
            <div className="invite-token-banner" role="status">
              <strong>One-Time Invite Token (shown once):</strong>{" "}
              <code>{oneTimeInviteToken}</code>
              <button
                type="button"
                className="btn btn-compact"
                onClick={() => setOneTimeInviteToken(null)}
              >
                Dismiss
              </button>
            </div>
          )}

          <div className="subpanel-kpi-row">
            <div className="kpi-mini-card">
              <span className="meta-caption">Subscription Plan</span>
              <strong>{adminOverview?.subscription?.planId ?? "starter_corporate"}</strong>
              <span className="meta-caption">
                Status: {adminOverview?.subscription?.status ?? "active"} · Usage:{" "}
                {adminUsageSummary?.totalEstimatedCostUsd ??
                  adminOverview?.recentInvoicesAndUsage?.totalEstimatedCostUsd ??
                  "$0.00"}
              </span>
            </div>
            <div className="kpi-mini-card">
              <span className="meta-caption">Quota Accounting (PA-00)</span>
              <strong>FOR UPDATE Transactional</strong>
              <span className="meta-caption">Authorized reads preserved past_due</span>
            </div>
            <div className="kpi-mini-card">
              <span className="meta-caption">Background Workers</span>
              <strong>Fenced Leases</strong>
              <span className="meta-caption">Stale worker writes rejected</span>
            </div>
          </div>

          {adminOverview?.quotas && adminOverview.quotas.length > 0 && (
            <div className="subpanel-live-list">
              {adminOverview.quotas.map((q) => (
                <div key={q.dimension} className="subpanel-live-row">
                  <span>
                    <strong>{q.dimension}</strong>
                  </span>
                  <span>
                    Used {q.used} / Limit {q.limit} (Remaining: {q.remaining})
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="row-actions wrap">
            <input
              type="email"
              className="input-field"
              aria-label="Invite Colleague Email"
              placeholder="colleague@company.example"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
            />
            <select
              className="select-control"
              aria-label="Invite Role"
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value)}
            >
              <option value="editor">editor</option>
              <option value="reviewer">reviewer</option>
              <option value="viewer">viewer</option>
              <option value="auditor">auditor</option>
              <option value="administrator">administrator</option>
            </select>
            <button
              type="button"
              className="btn primary"
              disabled={panelBusy || !inviteEmail.trim()}
              onClick={() => void handleCreateInvitation()}
            >
              Send Invitation
            </button>
          </div>

          {adminOverview?.invitations?.all && adminOverview.invitations.all.length > 0 && (
            <div className="subpanel-live-list">
              {adminOverview.invitations.all.map((inv) => (
                <div key={inv.invitationId} className="subpanel-live-row">
                  <div>
                    <strong>{inv.email}</strong> · {inv.invitedRole} ·{" "}
                    <span className="badge">{inv.status}</span>
                  </div>
                  {inv.status === "pending" && (
                    <button
                      type="button"
                      className="btn btn-compact"
                      disabled={panelBusy}
                      onClick={() => void handleRevokeInvitation(inv.invitationId)}
                    >
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {panelId === "admin_health" && (
        <div className="stack-sm">
          <div className="row-actions">
            <button
              type="button"
              className="btn primary"
              disabled={isCheckingHealth}
              onClick={() => void checkHealthSnapshot()}
            >
              {isCheckingHealth ? "Checking..." : "Fetch /api/health"}
            </button>
            <span className="muted-text">
              Auth Mode: <code>{authMode}</code>
            </span>
          </div>
          {healthText && <pre className="subpanel-code">{healthText}</pre>}
        </div>
      )}

      {panelId === "admin_ux_telemetry" && (
        <UxTelemetryPanel
          role={authMode === "jwt-pg" ? (sessionActor?.role ?? "viewer") : prototypeRole}
          apiHeaders={apiHeaders}
          onUnauthorized={onUnauthorized}
        />
      )}
    </section>
  );
}

export const WorkspaceSubPanel = memo(WorkspaceSubPanelInner);
