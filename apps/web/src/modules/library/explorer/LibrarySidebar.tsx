import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Highlighter, Tags } from "lucide-react";
import { CardsAppIcon, JournalAppIcon, WorkspaceMapAppIcon, cn } from "../../../shared/ui";
import { SidebarNavRow } from "./SidebarNavRow";

type Props = {
  activeRoute?: "home" | "map" | "cards" | "journal" | "highlights" | "tags" | "workspace";
  browserTabs?: ReactNode;
};

export function LibrarySidebar({
  activeRoute = "home",
  browserTabs,
}: Props) {
  return (
    <aside className="flex h-full min-h-0 w-full flex-col gap-2 overflow-hidden bg-sidebar px-1.5 py-1.5 select-none" aria-label="Workspace explorer">
      <nav aria-label="Library navigation" className="grid shrink-0 gap-0.5">
        <SidebarNavRow active={activeRoute === "map"} className="px-0">
          <Link
            to="/map"
            search={{}}
            className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 font-medium focus-visible:outline-2 focus-visible:outline-accent"
            aria-current={activeRoute === "map" ? "page" : undefined}
          >
            <WorkspaceMapAppIcon active={activeRoute === "map"} />
            <span className="truncate">Map</span>
          </Link>
        </SidebarNavRow>

        <SidebarNavRow active={activeRoute === "cards"} className="px-0">
          <Link
            to="/cards"
            className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 font-medium focus-visible:outline-2 focus-visible:outline-accent"
            aria-current={activeRoute === "cards" ? "page" : undefined}
          >
            <CardsAppIcon active={activeRoute === "cards"} />
            <span className="truncate">Cards</span>
          </Link>
        </SidebarNavRow>

        <SidebarNavRow active={activeRoute === "journal"} className="px-0">
          <Link
            to={"/journal" as "/"}
            className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 font-medium focus-visible:outline-2 focus-visible:outline-accent"
            aria-current={activeRoute === "journal" ? "page" : undefined}
          >
            <JournalAppIcon active={activeRoute === "journal"} />
            <span className="truncate">Journal</span>
          </Link>
        </SidebarNavRow>

        <SidebarNavRow active={activeRoute === "highlights"} className="px-0">
          <Link
            to={"/highlights" as "/"}
            className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 font-medium focus-visible:outline-2 focus-visible:outline-accent"
            aria-current={activeRoute === "highlights" ? "page" : undefined}
          >
            <span
              aria-hidden="true"
              className={cn(
                "grid size-[22px] shrink-0 place-items-center rounded-md border",
                activeRoute === "highlights"
                  ? "border-accent/40 bg-tint text-accent"
                  : "border-line bg-surface text-muted",
              )}
            >
              <Highlighter size={13} strokeWidth={1.75} />
            </span>
            <span className="truncate">Highlights</span>
          </Link>
        </SidebarNavRow>
        <SidebarNavRow active={activeRoute === "tags"} className="px-0">
          <Link
            to={"/tags" as "/"}
            className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 font-medium focus-visible:outline-2 focus-visible:outline-accent"
            aria-current={activeRoute === "tags" ? "page" : undefined}
          >
            <span
              aria-hidden="true"
              className={cn(
                "grid size-[22px] shrink-0 place-items-center rounded-md border",
                activeRoute === "tags"
                  ? "border-accent/40 bg-tint text-accent"
                  : "border-line bg-surface text-muted",
              )}
            >
              <Tags size={13} strokeWidth={1.75} />
            </span>
            <span className="truncate">Tags</span>
          </Link>
        </SidebarNavRow>
      </nav>

      {browserTabs}
    </aside>
  );
}
