import { createContext, useContext, type ReactNode } from "react";

export type SideCardOpenOptions = {
  blockId?: string;
  page?: number;
  highlightId?: string;
  timestampSeconds?: number;
};

export type NoteSurfaceActions = {
  openInSideCards?: (noteId: string, options?: SideCardOpenOptions) => void;
  onOpenNoteInBackgroundTab?: (noteId: string) => void;
  placeNoteOnCanvas?: (
    noteId: string,
    options?: { clientPoint?: { x: number; y: number }; allowDuplicate?: boolean },
  ) => void;
};

const NoteSurfaceActionsContext = createContext<NoteSurfaceActions>({});

export function NoteSurfaceActionsProvider({
  value,
  children,
}: {
  value: NoteSurfaceActions;
  children: ReactNode;
}) {
  return (
    <NoteSurfaceActionsContext.Provider value={value}>
      {children}
    </NoteSurfaceActionsContext.Provider>
  );
}

export function useNoteSurfaceActions(): NoteSurfaceActions {
  return useContext(NoteSurfaceActionsContext);
}
