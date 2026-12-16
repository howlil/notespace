import { lazy } from "react";

export const LazyCanvasEditor = lazy(() => import("./core/CanvasEditor"));
export type { WorkspaceShortcutTileDetail } from "./objects/shortcut/CanvasWorkspaceShortcutLayer";
