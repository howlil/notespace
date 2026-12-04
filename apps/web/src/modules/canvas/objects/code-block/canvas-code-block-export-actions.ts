import { convertToExcalidrawElements, exportToSvg, getCommonBounds, newElementWith } from "@excalidraw/excalidraw";
import type { ExcalidrawElementSkeleton } from "@excalidraw/excalidraw/element/transform";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { ExcalidrawFrameLikeElement, NonDeleted, NonDeletedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { readCanvasNoteReference, type NoteDocument } from "../../../../entities/note.ts";
import { readCanvasWorkspaceShortcut } from "../../../../entities/workspace-shortcut.ts";
import {
  renderMindmapsToSvgMarkup,
  type MindmapCardPreview,
  type NativeMindmap,
} from "../../../mindmap";
import { computeArrowMidpoint, readConnectionLabel } from "../connection/model/connection-model.ts";
import { isFrameElement, readCanvasFrameStyle } from "../frame/canvas-frame-style.ts";
import { appendCanvasNotesToSvg } from "../note-card/note-export.ts";
import { appendCanvasCodeBlocksToSvg, type CodeBlockExportViews } from "./canvas-code-block-export.ts";
import { readCanvasCodeBlock } from "./model/canvas-code-block.ts";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

type CanvasImageFormat = "png" | "svg";
export type CanvasImageExportSource = {
  elements: readonly NonDeletedExcalidrawElement[];
  appState: AppState;
  codeBlockViews?: CodeBlockExportViews;
  noteDocuments?: Readonly<Record<string, NoteDocument>>;
  workspaceTitles?: ReadonlyMap<string, string>;
  exportingFrame?: NonDeleted<ExcalidrawFrameLikeElement> | null;
  mindmaps?: readonly NativeMindmap[];
  resolveCardPreview?: (noteId: string) => MindmapCardPreview | null | undefined;
};

export function hasCustomCanvasExportElements(
  elements: readonly NonDeletedExcalidrawElement[],
  mindmaps?: readonly NativeMindmap[],
): boolean {
  if (mindmaps && mindmaps.length > 0) return true;
  return elements.some(
    (element) =>
      !element.isDeleted &&
      Boolean(
        readCanvasCodeBlock(element) ||
          readCanvasNoteReference(element) ||
          readConnectionLabel(element).length > 0 ||
          readCanvasWorkspaceShortcut(element) ||
          readCanvasFrameStyle(element),
      ),
  );
}

function prepareCanvasExportElements(
  elements: readonly NonDeletedExcalidrawElement[],
  darkMode: boolean,
  options?: {
    workspaceTitles?: ReadonlyMap<string, string>;
    exportingFrame?: NonDeleted<ExcalidrawFrameLikeElement> | null;
  },
): NonDeletedExcalidrawElement[] {
  const inkColor = darkMode ? "#e6e2da" : "#1e1e1e";
  const pillBg = darkMode ? "#1f2228" : "#ffffff";
  const pillBorder = darkMode ? "#3f4450" : "#d4d4d8";
  const shortcutBg = darkMode ? "#25282d" : "#ffffff";
  const shortcutBorder = darkMode ? "#68707a" : "#b8bec7";

  const frameUnderlays: NonDeletedExcalidrawElement[] = [];
  const mainElements: NonDeletedExcalidrawElement[] = [];
  const overlays: NonDeletedExcalidrawElement[] = [];

  const convertSkeleton = (skeleton: ExcalidrawElementSkeleton) =>
    convertToExcalidrawElements([skeleton]) as NonDeletedExcalidrawElement[];

  for (const el of elements) {
    if (el.isDeleted) continue;

    if (isFrameElement(el)) {
      const frameStyle = readCanvasFrameStyle(el);
      if (frameStyle) {
        const frameName = "name" in el && typeof el.name === "string" && el.name.trim()
          ? el.name.trim()
          : "Section";
        const isExportingThisFrame = options?.exportingFrame?.id === el.id;
        mainElements.push(newElementWith(el, { name: null } as never) as NonDeletedExcalidrawElement);
        frameUnderlays.push(
          ...convertSkeleton({
            type: "rectangle",
            x: el.x,
            y: el.y,
            width: el.width,
            height: el.height,
            backgroundColor: frameStyle.backgroundColor ?? "transparent",
            fillStyle: frameStyle.backgroundColor ? "solid" : undefined,
            opacity: frameStyle.backgroundColor ? 25 : 100,
            strokeColor: frameStyle.strokeColor ?? "transparent",
            strokeWidth: frameStyle.strokeColor ? 2 : 1,
            roughness: 0,
            roundness: { type: 3 },
            ...(isExportingThisFrame ? { frameId: el.id } : {}),
          }),
        );
        overlays.push(
          ...convertSkeleton({
            type: "text",
            x: el.x + (isExportingThisFrame ? 10 : 4),
            y: isExportingThisFrame ? el.y + 8 : el.y - 22,
            text: frameName,
            fontSize: 13,
            textAlign: "left",
            verticalAlign: "top",
            strokeColor: frameStyle.strokeColor ?? inkColor,
            ...(isExportingThisFrame ? { frameId: el.id } : {}),
          }),
        );
        continue;
      }
      mainElements.push(el);
      continue;
    }

    const shortcut = readCanvasWorkspaceShortcut(el);
    if (shortcut) {
      const title = options?.workspaceTitles?.get(shortcut.targetWorkspaceId)?.trim() || "Workspace";
      mainElements.push(
        newElementWith(el, {
          opacity: 100,
          backgroundColor: shortcutBg,
          strokeColor: shortcutBorder,
          fillStyle: "solid",
        }) as NonDeletedExcalidrawElement,
      );
      overlays.push(
        ...convertSkeleton({
          type: "text",
          x: el.x + el.width / 2,
          y: el.y + el.height / 2,
          text: title,
          fontSize: 13,
          textAlign: "center",
          verticalAlign: "middle",
          strokeColor: inkColor,
          angle: el.angle,
          ...(el.frameId ? { frameId: el.frameId } : {}),
        }),
      );
      continue;
    }

    mainElements.push(el);

    if (el.type === "arrow") {
      const label = readConnectionLabel(el);
      if (label) {
        const mid = computeArrowMidpoint(el);
        const textConverted = convertSkeleton({
          type: "text",
          x: mid.x,
          y: mid.y,
          text: label,
          fontSize: 12,
          textAlign: "center",
          verticalAlign: "middle",
          strokeColor: inkColor,
          ...(el.frameId ? { frameId: el.frameId } : {}),
        });
        const textEl = textConverted[0];
        if (textEl) {
          const pillW = Math.max(28, textEl.width + 14);
          const pillH = Math.max(20, textEl.height + 8);
          overlays.push(
            ...convertSkeleton({
              type: "rectangle",
              x: mid.x - pillW / 2,
              y: mid.y - pillH / 2,
              width: pillW,
              height: pillH,
              backgroundColor: pillBg,
              strokeColor: pillBorder,
              fillStyle: "solid",
              strokeWidth: 1,
              roughness: 0,
              roundness: { type: 3 },
              ...(el.frameId ? { frameId: el.frameId } : {}),
            }),
            textEl,
          );
        }
      }
    }
  }

  return [...frameUnderlays, ...mainElements, ...overlays];
}

function exportDarkMode(appState: AppState, fallback: boolean) {
  return appState.exportWithDarkMode || appState.theme === "dark" || fallback;
}

function compositeMindmapsIntoSvg(
  svg: SVGSVGElement,
  mindmaps: readonly NativeMindmap[],
  options: {
    resolveCardPreview?: (noteId: string) => MindmapCardPreview | null | undefined;
    offset: { x: number; y: number };
    exportBackground: boolean;
    expandViewBox: boolean;
  },
) {
  if (mindmaps.length === 0) return;
  const rendered = renderMindmapsToSvgMarkup(mindmaps, {
    resolveCardPreview: options.resolveCardPreview,
    padding: 10,
  });
  const { x: offsetX, y: offsetY } = options.offset;
  const wrappedMarkup = `<g transform="translate(${offsetX} ${offsetY})">${rendered.markup}</g>`;
  const parsed = new DOMParser().parseFromString(
    `<svg xmlns="${SVG_NAMESPACE}">${wrappedMarkup}</svg>`,
    "image/svg+xml",
  );
  for (const child of Array.from(parsed.documentElement.children)) {
    svg.append(document.importNode(child, true));
  }

  if (!options.expandViewBox) return;

  const viewBoxParts = (svg.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const hasValidViewBox = viewBoxParts.length === 4 && viewBoxParts.every(Number.isFinite);
  const currentX = hasValidViewBox ? viewBoxParts[0]! : 0;
  const currentY = hasValidViewBox ? viewBoxParts[1]! : 0;
  const currentW = hasValidViewBox ? viewBoxParts[2]! : Number.parseFloat(svg.getAttribute("width") ?? "0") || 0;
  const currentH = hasValidViewBox ? viewBoxParts[3]! : Number.parseFloat(svg.getAttribute("height") ?? "0") || 0;

  const mmMinX = rendered.bounds.minX + offsetX;
  const mmMinY = rendered.bounds.minY + offsetY;
  const mmMaxX = rendered.bounds.maxX + offsetX;
  const mmMaxY = rendered.bounds.maxY + offsetY;

  const unionMinX = Math.min(currentX, Math.floor(mmMinX));
  const unionMinY = Math.min(currentY, Math.floor(mmMinY));
  const unionMaxX = Math.max(currentX + currentW, Math.ceil(mmMaxX));
  const unionMaxY = Math.max(currentY + currentH, Math.ceil(mmMaxY));
  const unionW = Math.max(1, unionMaxX - unionMinX);
  const unionH = Math.max(1, unionMaxY - unionMinY);

  if (
    unionMinX !== currentX
    || unionMinY !== currentY
    || unionW !== currentW
    || unionH !== currentH
  ) {
    svg.setAttribute("viewBox", `${unionMinX} ${unionMinY} ${unionW} ${unionH}`);
    svg.setAttribute("width", String(unionW));
    svg.setAttribute("height", String(unionH));
    if (options.exportBackground) {
      const bgRect = Array.from(svg.children).find((node) => node.tagName.toLowerCase() === "rect");
      if (bgRect) {
        bgRect.setAttribute("x", String(unionMinX));
        bgRect.setAttribute("y", String(unionMinY));
        bgRect.setAttribute("width", String(unionW));
        bgRect.setAttribute("height", String(unionH));
      }
    }
  }
}

async function rasterizeSvgBlobToPng(
  svgBlob: Blob,
  fallbackWidth: number,
  fallbackHeight: number,
): Promise<Blob> {
  const objectUrl = URL.createObjectURL(svgBlob);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    const canvas = document.createElement("canvas");
    const scale = 2;
    canvas.width = Math.max(1, Math.ceil((fallbackWidth || image.naturalWidth) * scale));
    canvas.height = Math.max(1, Math.ceil((fallbackHeight || image.naturalHeight) * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas image export is unavailable in this browser.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not encode the Canvas image."))), "image/png");
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function createCanvasImageBlob(
  api: ExcalidrawImperativeAPI,
  appDark: boolean,
  format: CanvasImageFormat,
  source?: CanvasImageExportSource,
) {
  const appState = source?.appState ?? api.getAppState();
  const elements = source?.elements ?? api.getSceneElements();
  const mindmaps = source?.mindmaps ?? [];
  const exportBackground = appState.exportBackground ?? true;
  const darkMode = exportDarkMode(appState, appDark);
  const preparedElements = prepareCanvasExportElements(elements, darkMode, {
    workspaceTitles: source?.workspaceTitles,
    exportingFrame: source?.exportingFrame,
  });
  const livePreparedElements = preparedElements.filter((element) => !element.isDeleted);

  if (livePreparedElements.length === 0 && mindmaps.length > 0) {
    const backgroundColor = exportBackground
      ? (appState.viewBackgroundColor || (darkMode ? "#1b1b1f" : "#ffffff"))
      : undefined;
    const rendered = renderMindmapsToSvgMarkup(mindmaps, {
      resolveCardPreview: source?.resolveCardPreview,
      padding: 24,
      ...(backgroundColor ? { backgroundColor } : {}),
    });
    const svgBlob = new Blob([rendered.svg], { type: "image/svg+xml;charset=utf-8" });
    if (format === "svg") return svgBlob;
    return rasterizeSvgBlobToPng(svgBlob, rendered.bounds.width, rendered.bounds.height);
  }

  const exportingFrame = source?.exportingFrame
    ? ((preparedElements.find(
        (el) => el.id === source.exportingFrame?.id && isFrameElement(el),
      ) as NonDeleted<ExcalidrawFrameLikeElement> | undefined) ?? source.exportingFrame)
    : source?.exportingFrame;
  const svg = await exportToSvg({
    data: {
      elements: preparedElements,
      appState: {
        exportBackground,
        exportWithDarkMode: appState.exportWithDarkMode,
        exportEmbedScene: appState.exportEmbedScene,
        exportScale: appState.exportScale,
        viewBackgroundColor: appState.viewBackgroundColor,
        frameRendering: appState.frameRendering,
      },
      files: api.getFiles(),
    },
    config: {
      canvasBackgroundColor: exportBackground ? appState.viewBackgroundColor : false,
      padding: 10,
      renderEmbeddables: true,
      theme: darkMode ? "dark" : "light",
      exportingFrame,
    },
  });
  appendCanvasCodeBlocksToSvg(svg, elements, darkMode, source?.codeBlockViews);
  const boundsElements = exportingFrame
    ? [exportingFrame]
    : livePreparedElements;
  const exportPadding = exportingFrame ? 0 : 10;
  let noteOffset: { x: number; y: number } | undefined;
  if (boundsElements.length > 0) {
    const [minX, minY] = getCommonBounds(boundsElements);
    if (Number.isFinite(minX) && Number.isFinite(minY)) {
      noteOffset = { x: -minX + exportPadding, y: -minY + exportPadding };
    }
  }
  appendCanvasNotesToSvg(svg, elements, darkMode, source?.noteDocuments, noteOffset ? { offset: noteOffset } : undefined);
  if (mindmaps.length > 0) {
    compositeMindmapsIntoSvg(svg, mindmaps, {
      resolveCardPreview: source?.resolveCardPreview,
      offset: noteOffset ?? { x: exportPadding, y: exportPadding },
      exportBackground,
      expandViewBox: !exportingFrame,
    });
  }
  const svgBlob = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml;charset=utf-8" });
  if (format === "svg") return svgBlob;
  return rasterizeSvgBlobToPng(svgBlob, svg.viewBox.baseVal.width, svg.viewBox.baseVal.height);
}

export async function copyCanvasImage(
  api: ExcalidrawImperativeAPI,
  appDark: boolean,
  format: CanvasImageFormat,
  source?: CanvasImageExportSource,
) {
  const blob = await createCanvasImageBlob(api, appDark, format, source);
  if (!navigator.clipboard) throw new Error("Clipboard access is unavailable in this browser.");
  if (format === "svg" && typeof ClipboardItem !== "undefined") {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/svg+xml": blob })]);
      return;
    } catch {
      await navigator.clipboard.writeText(await blob.text());
      return;
    }
  }
  if (format === "png" && typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    return;
  }
  if (format === "svg") {
    await navigator.clipboard.writeText(await blob.text());
    return;
  }
  throw new Error("PNG clipboard export is unavailable in this browser.");
}

export async function downloadCanvasImage(
  api: ExcalidrawImperativeAPI,
  appDark: boolean,
  format: CanvasImageFormat,
  source?: CanvasImageExportSource,
  name = "notespace-canvas",
) {
  const blob = await createCanvasImageBlob(api, appDark, format, source);
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  const safeName = Array.from(name, (character) => {
    const code = character.charCodeAt(0);
    return "\\/:*?\"<>|".includes(character) || code < 32 ? "-" : character;
  }).join("").trim() || "notespace-canvas";
  link.download = `${safeName}.${format}`;
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
}
