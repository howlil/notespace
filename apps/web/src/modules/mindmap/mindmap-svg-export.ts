import {
  computeNativeMindmapLayout,
  type ComputedMindmapLayout,
  type MindmapBounds,
  type MindmapNodeLayout,
} from "./model/mindmap-layout.ts";
import {
  MINDMAP_HIGHLIGHT_STRIPE_MAP,
  type MindmapCardPreview,
  type NativeMindmap,
} from "./model/mindmap-types.ts";

export type MindmapSvgExportOptions = {
  resolveCardPreview?: (noteId: string) => MindmapCardPreview | null | undefined;
  padding?: number;
  backgroundColor?: string;
};

export type MindmapSvgExportResult = {
  markup: string;
  svg: string;
  bounds: MindmapBounds;
};

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function wrapTextLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const result: string[] = [];
  const paragraphs = text.split(/\r?\n/);

  for (const rawParagraph of paragraphs) {
    const paragraph = rawParagraph.trim();
    if (!paragraph) continue;

    const words = paragraph.split(/\s+/);
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (candidate.length <= maxCharsPerLine) {
        current = candidate;
      } else {
        if (current) {
          result.push(current);
          if (result.length >= maxLines) break;
        }
        if (word.length > maxCharsPerLine) {
          current = `${word.slice(0, Math.max(1, maxCharsPerLine - 1))}…`;
        } else {
          current = word;
        }
      }
    }
    if (result.length >= maxLines) break;
    if (current) {
      result.push(current);
      if (result.length >= maxLines) break;
    }
  }

  return result.length > 0 ? result.slice(0, maxLines) : ["Topic"];
}

function renderNodeSvg(
  nodeLayout: MindmapNodeLayout,
  layout: ComputedMindmapLayout,
  preview?: MindmapCardPreview | null,
): string {
  const { node, depth, x, y, width, height, palette } = nodeLayout;
  const collapsedCount = layout.collapsedCountById.get(node.id) ?? 0;
  const isLinkedCard = Boolean(node.noteId);
  const highlightTone = node.highlightColor ?? preview?.highlightColor;
  const highlightColors = highlightTone ? MINDMAP_HIGHLIGHT_STRIPE_MAP[highlightTone] : null;

  const rx = depth === 0 ? 12 : depth === 1 ? 8 : 6;
  const fill = isLinkedCard
    ? highlightColors?.fill ?? "#ffffff"
    : depth === 0
      ? palette.fill
      : "#ffffff";
  const stroke = isLinkedCard
    ? highlightColors?.border ?? "#dfdfdf"
    : depth === 0
      ? palette.stroke
      : depth === 1
        ? palette.border
        : "#dfdfdf";
  const strokeWidth = depth === 0 ? 1.75 : 1;

  const parts: string[] = [];
  parts.push(
    `<g data-mindmap-node-id="${escapeXml(node.id)}">`,
    `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(width)}" height="${fmt(height)}" rx="${rx}" fill="${escapeXml(fill)}" stroke="${escapeXml(stroke)}" stroke-width="${strokeWidth}" />`,
  );

  // Branch or highlight accent stripe.
  if (isLinkedCard && highlightColors) {
    parts.push(
      `<rect x="${fmt(x + 1)}" y="${fmt(y + 1)}" width="4" height="${fmt(Math.max(4, height - 2))}" rx="2" fill="${escapeXml(highlightColors.stripe)}" />`,
    );
  } else if (depth === 1) {
    if (layout.layout === "down") {
      parts.push(
        `<rect x="${fmt(x + 8)}" y="${fmt(y + 1)}" width="${fmt(Math.max(8, width - 16))}" height="3" rx="1.5" fill="${escapeXml(palette.stroke)}" />`,
      );
    } else {
      parts.push(
        `<rect x="${fmt(x + 1)}" y="${fmt(y + 6)}" width="3" height="${fmt(Math.max(6, height - 12))}" rx="1.5" fill="${escapeXml(palette.stroke)}" />`,
      );
    }
  }

  if (isLinkedCard) {
    const title = preview?.title?.trim() || node.text.trim() || "Linked Card";
    const maxChars = Math.max(14, Math.floor((width - 28) / 7));
    const titleLines = wrapTextLines(title, maxChars, 2);
    let cursorY = y + 19;
    const textX = x + 14;
    for (const line of titleLines) {
      parts.push(
        `<text x="${fmt(textX)}" y="${fmt(cursorY)}" fill="#1c1c1e" font-family="Open Sans, system-ui, sans-serif" font-size="12.5" font-weight="600">${escapeXml(line)}</text>`,
      );
      cursorY += 16;
    }
    const excerpt = preview?.excerpt?.trim();
    if (excerpt) {
      const excerptLines = wrapTextLines(excerpt, Math.max(16, Math.floor((width - 28) / 6.3)), 2);
      cursorY += 2;
      for (const line of excerptLines) {
        parts.push(
          `<text x="${fmt(textX)}" y="${fmt(cursorY)}" fill="#58585e" font-family="Open Sans, system-ui, sans-serif" font-size="11">${escapeXml(line)}</text>`,
        );
        cursorY += 14;
      }
    }
    if (preview?.sourceLocationLabel) {
      parts.push(
        `<text x="${fmt(textX)}" y="${fmt(y + height - 8)}" fill="#58585e" font-family="Open Sans, system-ui, sans-serif" font-size="10">${escapeXml(preview.sourceLocationLabel)}</text>`,
      );
    }
  } else {
    const label = node.text.trim() || (depth === 0 ? "Central Topic" : "Topic");
    const fontSize = depth === 0 ? 14 : depth === 1 ? 13 : 12;
    const fontWeight = depth === 0 ? 600 : depth === 1 ? 500 : 400;
    const lineHeight = depth === 0 ? 19 : depth === 1 ? 17 : 16;
    const approxCharWidth = depth === 0 ? 8 : 7;
    const maxChars = Math.max(10, Math.floor((width - 24) / approxCharWidth));
    const lines = wrapTextLines(label, maxChars, 6);
    const totalTextH = lines.length * lineHeight;
    const startY = y + (height - totalTextH) / 2 + fontSize * 0.85;
    const textX = depth === 0 ? x + width / 2 : x + 14;
    const anchor = depth === 0 ? "middle" : "start";

    lines.forEach((line, idx) => {
      parts.push(
        `<text x="${fmt(textX)}" y="${fmt(startY + idx * lineHeight)}" text-anchor="${anchor}" fill="#1c1c1e" font-family="Open Sans, system-ui, sans-serif" font-size="${fontSize}" font-weight="${fontWeight}">${escapeXml(line)}</text>`,
      );
    });
  }

  if (collapsedCount > 0) {
    const badgeLabel = `+${collapsedCount}`;
    const badgeW = Math.max(24, badgeLabel.length * 7 + 10);
    const badgeH = 18;
    const bx =
      layout.layout === "down"
        ? x + width / 2 - badgeW / 2
        : nodeLayout.side === "left"
          ? x - badgeW - 6
          : x + width + 6;
    const by =
      layout.layout === "down" ? y + height + 6 : y + height / 2 - badgeH / 2;

    parts.push(
      `<rect x="${fmt(bx)}" y="${fmt(by)}" width="${fmt(badgeW)}" height="${fmt(badgeH)}" rx="9" fill="${escapeXml(palette.fill)}" stroke="${escapeXml(palette.stroke)}" stroke-width="1" />`,
      `<text x="${fmt(bx + badgeW / 2)}" y="${fmt(by + 12.5)}" text-anchor="middle" fill="${escapeXml(palette.stroke)}" font-family="Open Sans, system-ui, sans-serif" font-size="10.5" font-weight="600">${escapeXml(badgeLabel)}</text>`,
    );
  }

  parts.push("</g>");
  return parts.join("");
}

function renderMindmapGroup(
  mindmap: NativeMindmap,
  options?: MindmapSvgExportOptions,
): { group: string; bounds: MindmapBounds } {
  const layout = computeNativeMindmapLayout(mindmap, {
    resolveCardPreview: options?.resolveCardPreview,
  });

  const edgeMarkup = layout.edges
    .map(
      (edge) =>
        `<path d="${escapeXml(edge.path)}" fill="none" stroke="${escapeXml(edge.color)}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />`,
    )
    .join("");

  const nodeMarkup = layout.nodes
    .map((n) => {
      const preview = n.node.noteId ? options?.resolveCardPreview?.(n.node.noteId) : undefined;
      return renderNodeSvg(n, layout, preview);
    })
    .join("");

  const group = `<g data-mindmap-id="${escapeXml(mindmap.id)}"><g data-mindmap-edges="true">${edgeMarkup}</g><g data-mindmap-nodes="true">${nodeMarkup}</g></g>`;
  return { group, bounds: layout.bounds };
}

export function renderMindmapsToSvgMarkup(
  mindmaps: readonly NativeMindmap[],
  options?: MindmapSvgExportOptions,
): MindmapSvgExportResult {
  const padding = options?.padding ?? 24;
  if (mindmaps.length === 0) {
    const emptyBounds: MindmapBounds = { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
    const markup = `<g data-notespace-mindmaps="true"></g>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 0" width="0" height="0">${markup}</svg>`;
    return { markup, svg, bounds: emptyBounds };
  }

  const rendered = mindmaps.map((mm) => renderMindmapGroup(mm, options));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const item of rendered) {
    minX = Math.min(minX, item.bounds.minX);
    minY = Math.min(minY, item.bounds.minY);
    maxX = Math.max(maxX, item.bounds.maxX);
    maxY = Math.max(maxY, item.bounds.maxY);
  }

  const paddedMinX = Math.floor(minX - padding);
  const paddedMinY = Math.floor(minY - padding);
  const paddedMaxX = Math.ceil(maxX + padding);
  const paddedMaxY = Math.ceil(maxY + padding);
  const width = Math.max(1, paddedMaxX - paddedMinX);
  const height = Math.max(1, paddedMaxY - paddedMinY);

  const bounds: MindmapBounds = {
    minX: paddedMinX,
    minY: paddedMinY,
    maxX: paddedMaxX,
    maxY: paddedMaxY,
    width,
    height,
  };

  const markup = `<g data-notespace-mindmaps="true">${rendered.map((r) => r.group).join("")}</g>`;
  const bgRect = options?.backgroundColor
    ? `<rect x="${fmt(paddedMinX)}" y="${fmt(paddedMinY)}" width="${fmt(width)}" height="${fmt(height)}" fill="${escapeXml(options.backgroundColor)}" />`
    : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${fmt(paddedMinX)} ${fmt(paddedMinY)} ${fmt(width)} ${fmt(height)}" width="${fmt(width)}" height="${fmt(height)}">${bgRect}${markup}</svg>`;

  return { markup, svg, bounds };
}

export function renderSingleMindmapSvg(
  mindmap: NativeMindmap,
  options?: MindmapSvgExportOptions,
): string {
  return renderMindmapsToSvgMarkup([mindmap], options).svg;
}
