import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { NoteDocument } from "../../../entities/note";
import type { ToastInput } from "../../../shared/ui/feedback/toast-provider";
import type { MindmapCardPreview, NativeMindmap } from "../../mindmap";
import {
  interceptNativeImageExportActions,
  interceptNativeImageExportCallback,
  type NativeImageExportAction,
} from "./excalidraw-bridge/CanvasNativeActions";
import type { CodeBlockViewOptions } from "../objects/code-block/CanvasCodeBlockLayer";
import {
  copyCanvasImage,
  downloadCanvasImage,
  hasCustomCanvasExportElements,
} from "../objects/code-block/canvas-code-block-export-actions";

export function useCanvasExportBridge({
  canvasApi,
  apiRef,
  dark,
  codeBlockViews,
  readNoteDocuments,
  workspaceTitles,
  mindmapsRef,
  resolveCardPreview,
  showToast,
}: {
  canvasApi: ExcalidrawImperativeAPI | null;
  apiRef: RefObject<ExcalidrawImperativeAPI | null>;
  dark: boolean;
  codeBlockViews: Record<string, CodeBlockViewOptions>;
  readNoteDocuments: () => Record<string, NoteDocument>;
  workspaceTitles?: ReadonlyMap<string, string>;
  mindmapsRef?: RefObject<readonly NativeMindmap[]>;
  resolveCardPreview?: (noteId: string) => MindmapCardPreview | null | undefined;
  showToast: (input: ToastInput) => string;
}) {
  const nativeImageExportRef = useRef<(name: NativeImageExportAction) => boolean>(() => false);
  nativeImageExportRef.current = (name) => {
    const currentApi = apiRef.current;
    const mindmaps = mindmapsRef?.current ?? [];
    if (!currentApi) return false;
    const scene = currentApi.getSceneElements();
    if (!hasCustomCanvasExportElements(scene, mindmaps)) return false;
    const appState = currentApi.getAppState();
    if (name === "imageExport") {
      if (scene.length === 0 && mindmaps.length > 0) {
        const exportDark = appState.exportWithDarkMode || appState.theme === "dark" || dark;
        const fileName = currentApi.app.getName() || "notespace-canvas";
        void downloadCanvasImage(
          currentApi,
          exportDark,
          "svg",
          {
            elements: scene,
            appState,
            codeBlockViews,
            noteDocuments: readNoteDocuments(),
            workspaceTitles,
            mindmaps,
            resolveCardPreview,
          },
          fileName,
        ).then(() => {
          showToast({ kind: "success", message: "SVG exported." });
        }).catch((error: unknown) => {
          showToast({ kind: "error", message: error instanceof Error ? error.message : "Could not export the Canvas image." });
        });
        return true;
      }
      currentApi.app.setOpenDialog({ name: "imageExport" });
      return true;
    }
    const format = name === "copyAsPng" ? "png" : "svg";
    const selected = scene.filter((element) => appState.selectedElementIds[element.id]);
    const source = {
      elements: selected.length ? selected : scene,
      appState,
      codeBlockViews,
      noteDocuments: readNoteDocuments(),
      workspaceTitles,
      mindmaps: selected.length ? [] : mindmaps,
      resolveCardPreview,
    };
    void copyCanvasImage(currentApi, dark, format, source).then(() => {
      showToast({ kind: "success", message: `${format.toUpperCase()} copied.` });
    }).catch((error: unknown) => {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Could not copy the Canvas image." });
    });
    return true;
  };

  useEffect(() => {
    if (!canvasApi) return;
    return interceptNativeImageExportActions(canvasApi, (name) => nativeImageExportRef.current(name));
  }, [canvasApi]);

  useEffect(() => {
    if (!canvasApi) return;
    return interceptNativeImageExportCallback(canvasApi, async (type, elements, options) => {
      const mindmaps = mindmapsRef?.current ?? [];
      const allLiveSceneElements = canvasApi.getSceneElements();
      const exportingPartialSelection =
        !options.exportingFrame
        && elements.length > 0
        && elements.length < allLiveSceneElements.length;
      const exportMindmaps = exportingPartialSelection ? [] : mindmaps;
      if (!hasCustomCanvasExportElements(elements, exportMindmaps)) return false;
      const appState = canvasApi.getAppState();
      const source = {
        elements,
        appState,
        exportingFrame: options.exportingFrame,
        codeBlockViews,
        noteDocuments: readNoteDocuments(),
        workspaceTitles,
        mindmaps: exportMindmaps,
        resolveCardPreview,
      };
      const exportDark = appState.exportWithDarkMode || appState.theme === "dark";
      const name = canvasApi.app.getName() || "notespace-canvas";
      try {
        if (type === "svg") await downloadCanvasImage(canvasApi, exportDark, "svg", source, name);
        else if (type === "png") await downloadCanvasImage(canvasApi, exportDark, "png", source, name);
        else await copyCanvasImage(canvasApi, exportDark, "png", source);
        showToast({ kind: "success", message: type === "clipboard" ? "PNG copied." : `${String(type).toUpperCase()} exported.` });
      } catch (error) {
        showToast({ kind: "error", message: error instanceof Error ? error.message : "Could not export the Canvas image." });
      }
      return true;
    });
  }, [canvasApi, codeBlockViews, mindmapsRef, readNoteDocuments, resolveCardPreview, showToast, workspaceTitles]);

  const runImageExportAction = useCallback(
    (name: NativeImageExportAction) => nativeImageExportRef.current(name),
    [],
  );

  return { runImageExportAction };
}
