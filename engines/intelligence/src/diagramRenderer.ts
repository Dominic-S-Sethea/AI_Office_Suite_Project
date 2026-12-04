import type {
  DashboardDiagramEdge,
  DashboardDiagramKind,
  DashboardDiagramNode,
  DashboardDiagramNodeKind,
  DashboardDiagramNodeStatus,
  DashboardDiagramSpec,
} from "@ai-office-suite/shared-contracts";

export interface DiagramRenderOptions {
  theme?: "dark" | "light";
  language?: "en" | "km";
  widthPx?: number;
  heightPx?: number;
}

interface PositionedNode {
  node: DashboardDiagramNode;
  x: number;
  y: number;
  w: number;
  h: number;
  col: number;
  row: number;
}

const DIAGRAM_FONT_STACK = "'Noto Sans Khmer', 'Kantumruy Pro', Inter, sans-serif";

export function escapeXml(raw: unknown): string {
  const str = String(raw ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeSvgId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, "_");
  return cleaned || "id";
}

function truncateText(raw: string, maxChars: number): string {
  const chars = Array.from(raw.trim());
  if (chars.length <= maxChars) return raw.trim();
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("")}…`;
}

function resolveDiagramPalette(theme: "dark" | "light") {
  if (theme === "dark") {
    return {
      bg: "#0F172A",
      bgSubtle: "#111C33",
      gridDot: "rgba(148, 163, 184, 0.14)",
      title: "#F8FAFC",
      subtitle: "#94A3B8",
      cardBg: "#162238",
      cardBorder: "#334155",
      cardText: "#F1F5F9",
      cardSubtext: "#94A3B8",
      laneBgA: "rgba(30, 41, 59, 0.58)",
      laneBgB: "rgba(15, 23, 42, 0.72)",
      laneBorder: "#29384F",
      laneHeaderBg: "#1E293B",
      laneHeaderText: "#E2E8F0",
      edgeStroke: "#64748B",
      edgeLabelBg: "#1E293B",
      edgeLabelBorder: "#475569",
      edgeLabelText: "#E2E8F0",
      pillBg: "#1E293B",
      pillText: "#93C5FD",
      pillBorder: "#3B82F6",
    };
  }
  return {
    bg: "#FFFFFF",
    bgSubtle: "#F8FAFC",
    gridDot: "rgba(148, 163, 184, 0.25)",
    title: "#0F172A",
    subtitle: "#475569",
    cardBg: "#FFFFFF",
    cardBorder: "#CBD5E1",
    cardText: "#0F172A",
    cardSubtext: "#475569",
    laneBgA: "#F8FAFC",
    laneBgB: "#F1F5F9",
    laneBorder: "#CBD5E1",
    laneHeaderBg: "#E2E8F0",
    laneHeaderText: "#1E293B",
    edgeStroke: "#64748B",
    edgeLabelBg: "#FFFFFF",
    edgeLabelBorder: "#CBD5E1",
    edgeLabelText: "#334155",
    pillBg: "#EFF6FF",
    pillText: "#1D4ED8",
    pillBorder: "#BFDBFE",
  };
}

function resolveKindStyle(
  kind: DashboardDiagramNodeKind | undefined,
  theme: "dark" | "light",
): { stroke: string; badgeBg: string; badgeText: string; badgeLabel: string } {
  const dark = theme === "dark";
  switch (kind) {
    case "source":
      return {
        stroke: dark ? "#38BDF8" : "#0284C7",
        badgeBg: dark ? "rgba(14, 165, 233, 0.18)" : "#E0F2FE",
        badgeText: dark ? "#7DD3FC" : "#0369A1",
        badgeLabel: "SOURCE",
      };
    case "store":
      return {
        stroke: dark ? "#A78BFA" : "#6D28D9",
        badgeBg: dark ? "rgba(139, 92, 246, 0.18)" : "#EDE9FE",
        badgeText: dark ? "#C4B5FD" : "#5B21B6",
        badgeLabel: "STORE",
      };
    case "decision":
      return {
        stroke: dark ? "#FBBF24" : "#D97706",
        badgeBg: dark ? "rgba(245, 158, 11, 0.18)" : "#FEF3C7",
        badgeText: dark ? "#FDE68A" : "#92400E",
        badgeLabel: "GATE",
      };
    case "kpi":
      return {
        stroke: dark ? "#34D399" : "#059669",
        badgeBg: dark ? "rgba(16, 185, 129, 0.18)" : "#D1FAE5",
        badgeText: dark ? "#6EE7B7" : "#065F46",
        badgeLabel: "KPI",
      };
    case "actor":
      return {
        stroke: dark ? "#F472B6" : "#BE185D",
        badgeBg: dark ? "rgba(236, 72, 153, 0.18)" : "#FCE7F3",
        badgeText: dark ? "#F9A8D4" : "#9D174D",
        badgeLabel: "ROLE",
      };
    case "service":
      return {
        stroke: dark ? "#60A5FA" : "#1D4ED8",
        badgeBg: dark ? "rgba(37, 99, 235, 0.22)" : "#DBEAFE",
        badgeText: dark ? "#93C5FD" : "#1E40AF",
        badgeLabel: "SERVICE",
      };
    case "output":
      return {
        stroke: dark ? "#2DD4BF" : "#0F766E",
        badgeBg: dark ? "rgba(20, 184, 166, 0.18)" : "#CCFBF1",
        badgeText: dark ? "#5EEAD4" : "#115E59",
        badgeLabel: "OUTPUT",
      };
    case "process":
    default:
      return {
        stroke: dark ? "#60A5FA" : "#2563EB",
        badgeBg: dark ? "rgba(59, 130, 246, 0.18)" : "#EFF6FF",
        badgeText: dark ? "#93C5FD" : "#1D4ED8",
        badgeLabel: "STEP",
      };
  }
}

function resolveStatusDotColor(status: DashboardDiagramNodeStatus | undefined): string {
  switch (status) {
    case "healthy":
      return "#10B981";
    case "warning":
      return "#F59E0B";
    case "critical":
      return "#EF4444";
    case "neutral":
    default:
      return "#64748B";
  }
}

function computeTopologicalLayers(
  nodes: DashboardDiagramNode[],
  edges: DashboardDiagramEdge[],
): Map<string, number> {
  const layerMap = new Map<string, number>();
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();

  for (const node of nodes) {
    inDegree.set(node.id, 0);
    outgoing.set(node.id, []);
    layerMap.set(node.id, 0);
  }
  for (const edge of edges) {
    if (!inDegree.has(edge.fromId) || !inDegree.has(edge.toId) || edge.fromId === edge.toId) continue;
    outgoing.get(edge.fromId)!.push(edge.toId);
    inDegree.set(edge.toId, (inDegree.get(edge.toId) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const node of nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      queue.push(node.id);
    }
  }
  if (queue.length === 0 && nodes[0]) {
    queue.push(nodes[0].id);
  }

  const visitedCount = new Map<string, number>();
  let cursor = 0;
  while (cursor < queue.length) {
    const curId = queue[cursor++]!;
    const curLayer = layerMap.get(curId) ?? 0;
    for (const nextId of outgoing.get(curId) ?? []) {
      const nextLayer = curLayer + 1;
      if (nextLayer > (layerMap.get(nextId) ?? 0) && nextLayer <= nodes.length) {
        layerMap.set(nextId, nextLayer);
      }
      const hits = (visitedCount.get(nextId) ?? 0) + 1;
      visitedCount.set(nextId, hits);
      const deg = inDegree.get(nextId) ?? 1;
      if (hits <= deg && !queue.slice(cursor).includes(nextId)) {
        queue.push(nextId);
      }
    }
  }
  return layerMap;
}

function layoutDiagramNodes(
  spec: DashboardDiagramSpec,
  direction: "LR" | "TB",
): {
  positioned: Map<string, PositionedNode>;
  lanes: Array<{ name: string; x: number; y: number; w: number; h: number }>;
  contentWidth: number;
  contentHeight: number;
} {
  const nodes = spec.nodes;
  const edges = spec.edges;
  const nodeW = 196;
  const nodeH = 82;
  const gapX = 64;
  const gapY = 44;
  const headerPadTop = 64;
  const padX = 32;
  const padBottom = 32;

  const layers = computeTopologicalLayers(nodes, edges);
  const positioned = new Map<string, PositionedNode>();
  const lanesOut: Array<{ name: string; x: number; y: number; w: number; h: number }> = [];

  if (nodes.length === 0) {
    return { positioned, lanes: lanesOut, contentWidth: 720, contentHeight: 340 };
  }

  const isSwimlane = spec.kind === "swimlane";
  if (isSwimlane) {
    const laneNames: string[] = [];
    for (const n of nodes) {
      const laneName = n.lane?.trim() || "Operations";
      if (!laneNames.includes(laneName)) {
        laneNames.push(laneName);
      }
    }

    const occupied = new Set<string>();
    const laneHeaderW = direction === "LR" ? 136 : 0;
    const laneHeaderH = direction === "TB" ? 36 : 0;

    // Assign column/row inside each lane
    const laneSlotCoords = new Map<string, { depth: number; trackOffset: number }>();
    const laneMaxSubtracks = new Map<string, number>();

    for (const laneName of laneNames) {
      const laneNodes = nodes.filter((n) => (n.lane?.trim() || "Operations") === laneName);
      let maxSub = 1;
      for (const n of laneNodes) {
        let depth =
          direction === "LR"
            ? (typeof n.column === "number" ? n.column : layers.get(n.id) ?? 0)
            : (typeof n.row === "number" ? n.row : layers.get(n.id) ?? 0);
        let sub = 0;
        while (occupied.has(`${laneName}::${depth}::${sub}`)) {
          sub += 1;
        }
        occupied.add(`${laneName}::${depth}::${sub}`);
        laneSlotCoords.set(n.id, { depth, trackOffset: sub });
        if (sub + 1 > maxSub) maxSub = sub + 1;
      }
      laneMaxSubtracks.set(laneName, maxSub);
    }

    const maxDepth = Math.max(
      0,
      ...Array.from(laneSlotCoords.values()).map((c) => c.depth),
    );

    if (direction === "LR") {
      let currentY = headerPadTop;
      const laneWidth = laneHeaderW + 24 + (maxDepth + 1) * (nodeW + gapX) - gapX + 28;
      for (const laneName of laneNames) {
        const subCount = laneMaxSubtracks.get(laneName) ?? 1;
        const laneH = Math.max(122, subCount * (nodeH + 22) + 28);
        lanesOut.push({
          name: laneName,
          x: padX,
          y: currentY,
          w: laneWidth,
          h: laneH,
        });
        const laneNodes = nodes.filter((n) => (n.lane?.trim() || "Operations") === laneName);
        for (const n of laneNodes) {
          const coord = laneSlotCoords.get(n.id)!;
          const x = padX + laneHeaderW + 24 + coord.depth * (nodeW + gapX);
          const y = currentY + 18 + coord.trackOffset * (nodeH + 22);
          positioned.set(n.id, { node: n, x, y, w: nodeW, h: nodeH, col: coord.depth, row: coord.trackOffset });
        }
        currentY += laneH + 12;
      }
      return {
        positioned,
        lanes: lanesOut,
        contentWidth: padX * 2 + laneWidth,
        contentHeight: currentY + padBottom - 12,
      };
    }

    // TB swimlane (vertical lanes)
    let currentX = padX;
    const laneHeight = laneHeaderH + 20 + (maxDepth + 1) * (nodeH + gapY) - gapY + 24;
    for (const laneName of laneNames) {
      const subCount = laneMaxSubtracks.get(laneName) ?? 1;
      const laneW = Math.max(nodeW + 40, subCount * (nodeW + 24) + 24);
      lanesOut.push({
        name: laneName,
        x: currentX,
        y: headerPadTop,
        w: laneW,
        h: laneHeight,
      });
      const laneNodes = nodes.filter((n) => (n.lane?.trim() || "Operations") === laneName);
      for (const n of laneNodes) {
        const coord = laneSlotCoords.get(n.id)!;
        const x = currentX + 16 + coord.trackOffset * (nodeW + 24);
        const y = headerPadTop + laneHeaderH + 18 + coord.depth * (nodeH + gapY);
        positioned.set(n.id, { node: n, x, y, w: nodeW, h: nodeH, col: coord.trackOffset, row: coord.depth });
      }
      currentX += laneW + 12;
    }
    return {
      positioned,
      lanes: lanesOut,
      contentWidth: currentX + padX - 12,
      contentHeight: headerPadTop + laneHeight + padBottom,
    };
  }

  // Non-swimlane layered placement (supports explicit column/row and balanced centering)
  const occupied = new Set<string>();
  const rawGrid = new Map<string, { col: number; row: number }>();
  const layerBuckets = new Map<number, DashboardDiagramNode[]>();

  for (const n of nodes) {
    const depth = layers.get(n.id) ?? 0;
    const list = layerBuckets.get(depth) ?? [];
    list.push(n);
    layerBuckets.set(depth, list);
  }

  for (const [depth, bucket] of Array.from(layerBuckets.entries()).sort((a, b) => a[0] - b[0])) {
    bucket.forEach((n, idx) => {
      let col =
        typeof n.column === "number"
          ? Math.max(0, Math.trunc(n.column))
          : direction === "LR"
            ? depth
            : idx;
      let row =
        typeof n.row === "number"
          ? Math.max(0, Math.trunc(n.row))
          : direction === "LR"
            ? idx
            : depth;
      while (occupied.has(`${col}::${row}`)) {
        if (direction === "LR") {
          row += 1;
        } else {
          col += 1;
        }
      }
      occupied.add(`${col}::${row}`);
      rawGrid.set(n.id, { col, row });
    });
  }

  // Center rows/cols nicely per layer when explicit coords aren't forced
  const maxCol = Math.max(0, ...Array.from(rawGrid.values()).map((c) => c.col));
  const maxRow = Math.max(0, ...Array.from(rawGrid.values()).map((c) => c.row));

  const countsByCol = new Map<number, number>();
  const countsByRow = new Map<number, number>();
  for (const { col, row } of rawGrid.values()) {
    countsByCol.set(col, (countsByCol.get(col) ?? 0) + 1);
    countsByRow.set(row, (countsByRow.get(row) ?? 0) + 1);
  }

  const totalGridW = (maxCol + 1) * nodeW + maxCol * gapX;
  const totalGridH = (maxRow + 1) * nodeH + maxRow * gapY;

  for (const n of nodes) {
    const cell = rawGrid.get(n.id)!;
    let x = padX + cell.col * (nodeW + gapX);
    let y = headerPadTop + cell.row * (nodeH + gapY);

    if (direction === "TB" && typeof n.column !== "number") {
      const rowCount = countsByRow.get(cell.row) ?? 1;
      const rowSpanW = rowCount * nodeW + Math.max(0, rowCount - 1) * gapX;
      const offsetX = Math.max(0, (totalGridW - rowSpanW) / 2);
      x = padX + offsetX + cell.col * (nodeW + gapX);
    } else if (direction === "LR" && typeof n.row !== "number") {
      const colCount = countsByCol.get(cell.col) ?? 1;
      const colSpanH = colCount * nodeH + Math.max(0, colCount - 1) * gapY;
      const offsetY = Math.max(0, (totalGridH - colSpanH) / 2);
      y = headerPadTop + offsetY + cell.row * (nodeH + gapY);
    }

    positioned.set(n.id, { node: n, x, y, w: nodeW, h: nodeH, col: cell.col, row: cell.row });
  }

  return {
    positioned,
    lanes: lanesOut,
    contentWidth: padX * 2 + totalGridW,
    contentHeight: headerPadTop + totalGridH + padBottom,
  };
}

function buildConnectorPath(
  kind: DashboardDiagramKind,
  direction: "LR" | "TB",
  from: PositionedNode,
  to: PositionedNode,
): { d: string; labelX: number; labelY: number } {
  if (direction === "TB") {
    const x1 = from.x + from.w / 2;
    const y1 = from.y + from.h;
    const x2 = to.x + to.w / 2;
    const y2 = to.y;
    const midY = (y1 + y2) / 2;
    if (kind === "org_chart") {
      return {
        d: `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x1.toFixed(1)} ${midY.toFixed(1)} L ${x2.toFixed(1)} ${midY.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`,
        labelX: (x1 + x2) / 2,
        labelY: midY,
      };
    }
    return {
      d: `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${midY.toFixed(1)}, ${x2.toFixed(1)} ${midY.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`,
      labelX: (x1 + x2) / 2,
      labelY: midY,
    };
  }

  // LR (or back-edge fallback)
  const forward = to.x >= from.x;
  if (forward) {
    const x1 = from.x + from.w;
    const y1 = from.y + from.h / 2;
    const x2 = to.x;
    const y2 = to.y + to.h / 2;
    const midX = (x1 + x2) / 2;
    if (kind === "org_chart") {
      return {
        d: `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${midX.toFixed(1)} ${y1.toFixed(1)} L ${midX.toFixed(1)} ${y2.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`,
        labelX: midX,
        labelY: (y1 + y2) / 2,
      };
    }
    return {
      d: `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${midX.toFixed(1)} ${y1.toFixed(1)}, ${midX.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`,
      labelX: midX,
      labelY: (y1 + y2) / 2,
    };
  }

  // Back-edge loop arc over the top
  const x1 = from.x + from.w / 2;
  const y1 = from.y;
  const x2 = to.x + to.w / 2;
  const y2 = to.y;
  const arcY = Math.min(y1, y2) - 34;
  return {
    d: `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${arcY.toFixed(1)}, ${x2.toFixed(1)} ${arcY.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`,
    labelX: (x1 + x2) / 2,
    labelY: arcY + 12,
  };
}

export function renderDiagramSpecToSvg(
  spec: DashboardDiagramSpec,
  options?: DiagramRenderOptions,
): string {
  const theme = options?.theme ?? "light";
  const language = options?.language ?? "en";
  const pal = resolveDiagramPalette(theme);

  const defaultDirection: "LR" | "TB" =
    spec.kind === "org_chart" || spec.kind === "decision_tree" ? "TB" : "LR";
  const direction: "LR" | "TB" = spec.direction ?? defaultDirection;

  const { positioned, lanes, contentWidth, contentHeight } = layoutDiagramNodes(spec, direction);
  const width = Math.max(options?.widthPx ?? 820, contentWidth, 420);
  const height = Math.max(options?.heightPx ?? 380, contentHeight, 240);

  const safeDiagramId = safeSvgId(spec.diagramId);
  const markerId = `arrow_${safeDiagramId}`;
  const gridPatternId = `grid_${safeDiagramId}`;
  const shadowId = `shadow_${safeDiagramId}`;

  const title = language === "km" ? spec.titleKm || spec.titleEn : spec.titleEn || spec.titleKm;
  const kindBadge = spec.kind.replace(/_/g, " ").toUpperCase();

  const laneSvgs = lanes.map((lane, idx) => {
    const laneFill = idx % 2 === 0 ? pal.laneBgA : pal.laneBgB;
    const isHorizontalLane = direction === "LR";
    const headerW = isHorizontalLane ? 136 : lane.w;
    const headerH = isHorizontalLane ? lane.h : 34;
    const textX = isHorizontalLane ? lane.x + 14 : lane.x + lane.w / 2;
    const textY = isHorizontalLane ? lane.y + lane.h / 2 + 4 : lane.y + 22;
    const textAnchor = isHorizontalLane ? "start" : "middle";
    return `<g data-lane="${escapeXml(lane.name)}">
      <rect x="${lane.x}" y="${lane.y}" width="${lane.w}" height="${lane.h}" rx="10" fill="${laneFill}" stroke="${pal.laneBorder}" stroke-width="1"/>
      <rect x="${lane.x}" y="${lane.y}" width="${headerW}" height="${headerH}" rx="10" fill="${pal.laneHeaderBg}" stroke="${pal.laneBorder}" stroke-width="1"/>
      <text x="${textX}" y="${textY}" text-anchor="${textAnchor}" font-family="${DIAGRAM_FONT_STACK}" font-size="12" font-weight="700" letter-spacing="0" fill="${pal.laneHeaderText}">${escapeXml(truncateText(lane.name, 18))}</text>
    </g>`;
  });

  const edgeSvgs = spec.edges.map((edge) => {
    const fromPos = positioned.get(edge.fromId);
    const toPos = positioned.get(edge.toId);
    if (!fromPos || !toPos) return "";
    const { d, labelX, labelY } = buildConnectorPath(spec.kind, direction, fromPos, toPos);
    const dashAttr = edge.style === "dashed" ? ` stroke-dasharray="6 4"` : "";
    const labelText = edge.label?.trim();
    let labelSvg = "";
    if (labelText) {
      const clipped = truncateText(labelText, 24);
      const pillW = Math.max(46, Math.min(168, clipped.length * 6.8 + 18));
      labelSvg = `<g>
        <rect x="${(labelX - pillW / 2).toFixed(1)}" y="${(labelY - 11).toFixed(1)}" width="${pillW.toFixed(1)}" height="22" rx="11" fill="${pal.edgeLabelBg}" stroke="${pal.edgeLabelBorder}" stroke-width="1"/>
        <text x="${labelX.toFixed(1)}" y="${(labelY + 4).toFixed(1)}" text-anchor="middle" font-family="${DIAGRAM_FONT_STACK}" font-size="10.5" font-weight="600" letter-spacing="0" fill="${pal.edgeLabelText}">${escapeXml(clipped)}</text>
      </g>`;
    }
    return `<g data-edge-id="${escapeXml(edge.id)}">
      <path d="${d}" fill="none" stroke="${pal.edgeStroke}" stroke-width="1.8"${dashAttr} marker-end="url(#${markerId})"/>
      ${labelSvg}
    </g>`;
  });

  const nodeSvgs = Array.from(positioned.values()).map(({ node, x, y, w, h }) => {
    const ks = resolveKindStyle(node.kind, theme);
    const statusDot = resolveStatusDotColor(node.status);
    const labelStr = truncateText(node.label, 24);
    const subStr = node.subtitle ? truncateText(node.subtitle, 28) : "";
    const metricStr = node.metricText ? truncateText(node.metricText, 18) : "";
    const isDecision = node.kind === "decision";

    const badgeWidth = Math.max(46, ks.badgeLabel.length * 6.6 + 14);
    const metricWidth = metricStr ? Math.max(52, Math.min(118, metricStr.length * 6.6 + 16)) : 0;

    return `<g data-node-id="${escapeXml(node.id)}" filter="url(#${shadowId})">
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${isDecision ? 14 : 10}" fill="${pal.cardBg}" stroke="${ks.stroke}" stroke-width="${isDecision ? 2 : 1.5}"/>
      <rect x="${x + 10}" y="${y + 8}" width="${badgeWidth}" height="18" rx="9" fill="${ks.badgeBg}"/>
      <text x="${x + 10 + badgeWidth / 2}" y="${y + 20.5}" text-anchor="middle" font-family="${DIAGRAM_FONT_STACK}" font-size="9.5" font-weight="700" letter-spacing="0" fill="${ks.badgeText}">${escapeXml(ks.badgeLabel)}</text>
      <circle cx="${x + w - 14}" cy="${y + 17}" r="4.5" fill="${statusDot}"/>
      <text x="${x + 12}" y="${y + 44}" font-family="${DIAGRAM_FONT_STACK}" font-size="13" font-weight="700" letter-spacing="0" fill="${pal.cardText}">${escapeXml(labelStr)}</text>
      ${subStr ? `<text x="${x + 12}" y="${y + 62}" font-family="${DIAGRAM_FONT_STACK}" font-size="11" font-weight="400" letter-spacing="0" fill="${pal.cardSubtext}">${escapeXml(subStr)}</text>` : ""}
      ${
        metricStr
          ? `<rect x="${x + w - metricWidth - 10}" y="${y + h - 24}" width="${metricWidth}" height="18" rx="6" fill="${pal.pillBg}" stroke="${pal.pillBorder}" stroke-width="0.8"/>
             <text x="${x + w - metricWidth / 2 - 10}" y="${y + h - 11.5}" text-anchor="middle" font-family="${DIAGRAM_FONT_STACK}" font-size="10" font-weight="700" letter-spacing="0" fill="${pal.pillText}">${escapeXml(metricStr)}</text>`
          : ""
      }
    </g>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">
  <defs>
    <pattern id="${gridPatternId}" width="20" height="20" patternUnits="userSpaceOnUse">
      <circle cx="2" cy="2" r="1" fill="${pal.gridDot}"/>
    </pattern>
    <marker id="${markerId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="${pal.edgeStroke}"/>
    </marker>
    <filter id="${shadowId}" x="-6%" y="-6%" width="112%" height="118%">
      <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="#0F172A" flood-opacity="${theme === "dark" ? "0.35" : "0.08"}"/>
    </filter>
  </defs>
  <rect x="0" y="0" width="${width}" height="${height}" rx="12" fill="${pal.bg}"/>
  <rect x="0" y="0" width="${width}" height="${height}" rx="12" fill="url(#${gridPatternId})"/>
  <rect x="0.75" y="0.75" width="${width - 1.5}" height="${height - 1.5}" rx="12" fill="none" stroke="${pal.cardBorder}" stroke-width="1"/>
  <text x="24" y="34" font-family="${DIAGRAM_FONT_STACK}" font-size="16" font-weight="700" letter-spacing="0" fill="${pal.title}">${escapeXml(title)}</text>
  <rect x="${width - 154}" y="16" width="130" height="24" rx="12" fill="${pal.pillBg}" stroke="${pal.pillBorder}" stroke-width="1"/>
  <text x="${width - 89}" y="32" text-anchor="middle" font-family="${DIAGRAM_FONT_STACK}" font-size="10.5" font-weight="700" letter-spacing="0" fill="${pal.pillText}">${escapeXml(kindBadge)}</text>
  ${laneSvgs.join("\n  ")}
  ${edgeSvgs.join("\n  ")}
  ${nodeSvgs.join("\n  ")}
</svg>`;
}
