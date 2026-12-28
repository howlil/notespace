import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight, Highlighter, Plus, Search, Tags } from "lucide-react";
import type { Workspace, WorkspaceSummary } from "../../entities/workspace";
import { useWorkspaceLibrary } from "../../modules/library";
import { NotespaceLogo } from "../../shared/ui/brand/NotespaceLogo";
import {
  Button,
  CardEntityIcon,
  CardKindIcon,
  Input,
  Kbd,
  Skeleton,
  WorkspaceEntityIcon,
} from "../../shared/ui";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import { openAppSettings, openQuickOpen } from "../shell/stores/app-shell-store";
import { openBackgroundTab } from "../shell/stores/browser-nav-store";
import { TabHistoryControls } from "../shell/TabHistoryControls";

type Props = {
  onCreateWorkspace: (title: string) => Promise<Workspace>;
};

const EMPTY_INITIAL_PAGE = {
  items: [] as WorkspaceSummary[],
  offset: 0,
  limit: 50,
  total: 0,
  snapshot: "",
};

function formatEditedDate(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(parsed);
}

function WorkspaceEmptyIllustration() {
  return (
    <svg
      viewBox="0 0 280 168"
      fill="none"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-36 w-56 max-w-full shrink-0"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M44 74V56a8 8 0 0 1 8-8h48l16 16h108a8 8 0 0 1 8 8v64H44Z"
        className="fill-canvas stroke-line"
      />
      <rect x="78" y="42" width="118" height="76" rx="10" className="fill-surface stroke-line" />
      <path d="M98 66h68M98 82h46" className="stroke-line" />
      <rect x="92" y="96" width="84" height="28" rx="7" className="fill-tint stroke-accent/40" />
    </svg>
  );
}

function WorkspacePaperStackCard({
  workspace,
  parentTitle,
}: {
  workspace: WorkspaceSummary;
  parentTitle?: string;
}) {
  const edited = formatEditedDate(workspace.updatedAt);
  const metadata = [parentTitle, edited].filter(Boolean).join(" · ") || "Canvas workspace";

  return (
    <Link
      to="/workspaces/$workspaceId"
      params={{ workspaceId: workspace.id }}
      search={{ noteId: undefined }}
      aria-label={`Open ${workspace.title}`}
      onMouseDown={(event) => {
        if (event.button === 1) {
          event.preventDefault();
        }
      }}
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey) {
          event.preventDefault();
          openBackgroundTab({ kind: "workspace", workspaceId: workspace.id }, workspace.title);
        }
      }}
      onAuxClick={(event) => {
        if (event.button === 1) {
          event.preventDefault();
          openBackgroundTab({ kind: "workspace", workspaceId: workspace.id }, workspace.title);
        }
      }}
      className="group block w-full max-w-[196px] rounded-2xl text-left text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <article className="relative aspect-square overflow-hidden rounded-2xl border border-line bg-tint transition-[transform,border-color] duration-200 group-hover:-translate-y-0.5 group-hover:border-accent/50">
        <span
          aria-hidden="true"
          className="absolute left-[58%] top-[24%] h-[35%] w-[27%] rotate-[7deg] rounded-lg border border-line bg-surface p-1.5 transition-transform duration-200 group-hover:-translate-y-1"
        >
          <span className="block h-1 w-[82%] rounded-full bg-line" />
          <span className="mt-1.5 block h-1 w-[58%] rounded-full bg-line" />
          <span className="mt-4 block h-1 w-[70%] rounded-full bg-line" />
        </span>
        <span
          aria-hidden="true"
          className="absolute left-[42%] top-[19%] h-[40%] w-[34%] rotate-[2deg] rounded-lg border border-line bg-surface p-2 transition-transform duration-200 group-hover:-translate-y-1.5"
        >
          <span className="block h-1 w-[84%] rounded-full bg-line" />
          <span className="mt-1.5 block h-1 w-[62%] rounded-full bg-line" />
          <span className="mt-4 block h-1 w-[74%] rounded-full bg-line" />
        </span>
        <span
          aria-hidden="true"
          className="absolute left-[24%] top-[13%] h-[47%] w-[48%] -rotate-[9deg] rounded-lg border border-line bg-surface p-2.5 transition-transform duration-200 group-hover:-translate-y-2"
        >
          <span className="block h-1 w-[86%] rounded-full bg-line" />
          <span className="mt-1.5 block h-1 w-[64%] rounded-full bg-line" />
          <span className="mt-5 block h-1 w-[76%] rounded-full bg-line" />
          <span className="mt-1.5 block h-1 w-[52%] rounded-full bg-line" />
        </span>

        <div className="absolute inset-x-0 bottom-0 flex h-[60%] flex-col justify-end rounded-t-2xl border-t border-line bg-surface px-3.5 pb-3.5 pt-2">
          <h3 title={workspace.title} className="m-0 line-clamp-2 text-sm font-semibold leading-snug text-ink">
            {workspace.title}
          </h3>
          <p title={metadata} className="m-0 mt-1 truncate text-xs text-muted">{metadata}</p>
        </div>
      </article>
    </Link>
  );
}

export function HomePage({ onCreateWorkspace }: Props) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const library = useWorkspaceLibrary({
    initialView: "roots",
    initialPage: EMPTY_INITIAL_PAGE,
    initialError: null,
    initialAllWorkspaces: [],
  });
  const refreshLibraryRef = useRef(library.refreshLibrary);
  refreshLibraryRef.current = library.refreshLibrary;

  const [loadStarted, setLoadStarted] = useState(false);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setLoadStarted(true);
    refreshLibraryRef.current();
  }, []);

  const allWorkspaces = useMemo(() => {
    const byId = new Map<string, WorkspaceSummary>();
    for (const item of library.allWorkspaces) byId.set(item.id, item);
    for (const item of library.items) if (!byId.has(item.id)) byId.set(item.id, item);
    return Array.from(byId.values()).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }, [library.allWorkspaces, library.items]);

  const titleById = useMemo(
    () => new Map(allWorkspaces.map((ws) => [ws.id, ws.title])),
    [allWorkspaces],
  );

  const recentWorkspaces = useMemo(() => allWorkspaces.slice(0, 8), [allWorkspaces]);
  const latestWorkspace = recentWorkspaces[0] ?? null;
  const libraryLoading = !loadStarted || library.pageLoading;
  const isGenuinelyEmpty = !libraryLoading && !library.loadError && allWorkspaces.length === 0;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || loading) return;
    setLoading(true);
    try {
      const workspace = await onCreateWorkspace(trimmed);
      setTitle("");
      setCreating(false);
      await navigate({
        to: "/workspaces/$workspaceId",
        params: { workspaceId: workspace.id },
        search: { noteId: undefined },
      });
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Could not create workspace.",
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-full w-full flex-col bg-surface">
      <header
        className="sticky top-0 z-[var(--z-sticky)] flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line/70 bg-surface px-3 max-[760px]:pl-11"
        style={{
          paddingLeft: "calc(12px + var(--desktop-top-left-inset, 0px))",
          paddingRight: "calc(12px + var(--desktop-top-right-inset, 0px))",
        }}
      >
        <div className="flex min-w-0 items-center gap-1 text-sm text-muted">
          <TabHistoryControls />
          <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
          <h1 className="m-0 px-1 text-sm font-medium text-ink">Home</h1>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col justify-center px-6 py-8 max-[560px]:px-4">
        {isGenuinelyEmpty ? (
          <section className="mx-auto flex w-full max-w-md flex-col items-center gap-4 text-center" aria-label="Empty library">
            <WorkspaceEmptyIllustration />
            <div className="space-y-1.5">
              <h2 className="m-0 text-title font-semibold tracking-tight text-ink">No workspaces yet</h2>
              <p className="m-0 text-sm leading-relaxed text-muted">
                Create your first spatial canvas workspace or restore an existing backup.
              </p>
            </div>
            {!creating ? (
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setCreating(true);
                    setTitle("");
                  }}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>Create Workspace</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => openAppSettings("data")}
                >
                  Restore backup
                </Button>
              </div>
            ) : (
              <form className="grid w-full max-w-sm gap-2" onSubmit={(event) => void handleSubmit(event)}>
                <Input
                  autoFocus
                  aria-label="Workspace name"
                  placeholder="Workspace name"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  disabled={loading}
                />
                <div className="flex items-center justify-center gap-2">
                  <Button size="sm" type="submit" disabled={!title.trim() || loading}>
                    {loading ? "Creating…" : "Create"}
                  </Button>
                  <Button
                    size="sm"
                    type="button"
                    variant="secondary"
                    disabled={loading}
                    onClick={() => {
                      setCreating(false);
                      setTitle("");
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            )}
          </section>
        ) : (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-7">
            <section className="flex flex-col items-center gap-4 text-center" aria-label="Welcome to Notespace">
              <div className="flex flex-col items-center gap-2">
                <div className="grid size-11 place-items-center rounded-xl border border-line bg-surface">
                  <NotespaceLogo size="md" showWordmark={false} />
                </div>
                <h2 className="m-0 text-title font-semibold tracking-tight text-ink">
                  Welcome to Notespace
                </h2>
                <p className="m-0 max-w-md text-sm leading-relaxed text-muted">
                  Search your workspaces and cards, resume recent work, or start a new canvas.
                </p>
              </div>

              {!creating ? (
                <div className="flex w-full max-w-lg flex-col items-center gap-3">
                  <button
                    type="button"
                    onClick={() => openQuickOpen()}
                    className="flex h-10 w-full items-center gap-2.5 rounded-lg border border-line bg-surface px-3.5 text-left text-sm text-muted transition-colors hover:border-accent/45 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    <Search size={14} className="shrink-0 opacity-75" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">Search workspaces or cards…</span>
                    <Kbd tone="surface">⌘K</Kbd>
                  </button>

                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {latestWorkspace && (
                      <Button asChild size="sm">
                        <Link
                          to="/workspaces/$workspaceId"
                          params={{ workspaceId: latestWorkspace.id }}
                          search={{ noteId: undefined }}
                          onMouseDown={(event) => {
                            if (event.button === 1) {
                              event.preventDefault();
                            }
                          }}
                          onClick={(event) => {
                            if (event.ctrlKey || event.metaKey) {
                              event.preventDefault();
                              openBackgroundTab(
                                { kind: "workspace", workspaceId: latestWorkspace.id },
                                latestWorkspace.title,
                              );
                            }
                          }}
                          onAuxClick={(event) => {
                            if (event.button === 1) {
                              event.preventDefault();
                              openBackgroundTab(
                                { kind: "workspace", workspaceId: latestWorkspace.id },
                                latestWorkspace.title,
                              );
                            }
                          }}
                        >
                          <span title={latestWorkspace.title} className="max-w-[240px] truncate">Resume {latestWorkspace.title}</span>
                          <ArrowRight size={13} aria-hidden="true" />
                        </Link>
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant={latestWorkspace ? "secondary" : "primary"}
                      onClick={() => {
                        setCreating(true);
                        setTitle("");
                      }}
                    >
                      <Plus size={14} aria-hidden="true" />
                      <span>Create Workspace</span>
                    </Button>
                    <Button asChild variant="secondary" size="sm">
                      <Link to="/map" search={{}}>
                        <WorkspaceEntityIcon size={14} className="text-muted" />
                        <span>Map</span>
                      </Link>
                    </Button>
                    <Button asChild variant="secondary" size="sm">
                      <Link to="/cards">
                        <CardEntityIcon size={14} className="text-muted" />
                        <span>Cards</span>
                      </Link>
                    </Button>
                    <Button asChild variant="secondary" size="sm">
                      <Link to={"/journal" as "/"}>
                        <CardKindIcon kind="journal" size={14} className="text-muted" />
                        <span>Journal</span>
                      </Link>
                    </Button>
                    <Button asChild variant="secondary" size="sm">
                      <Link to={"/tags" as "/"}>
                        <Tags size={14} className="text-muted" aria-hidden="true" />
                        <span>Tags</span>
                      </Link>
                    </Button>
                    <Button asChild variant="secondary" size="sm">
                      <Link to={"/highlights" as "/"}>
                        <Highlighter size={14} className="text-muted" aria-hidden="true" />
                        <span>Highlights</span>
                      </Link>
                    </Button>
                  </div>
                </div>
              ) : (
                <form className="grid w-full max-w-sm gap-2" onSubmit={(event) => void handleSubmit(event)}>
                  <Input
                    autoFocus
                    aria-label="Workspace name"
                    placeholder="Workspace name"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    disabled={loading}
                  />
                  <div className="flex items-center justify-center gap-2">
                    <Button size="sm" type="submit" disabled={!title.trim() || loading}>
                      {loading ? "Creating…" : "Create"}
                    </Button>
                    <Button
                      size="sm"
                      type="button"
                      variant="secondary"
                      disabled={loading}
                      onClick={() => {
                        setCreating(false);
                        setTitle("");
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              )}
            </section>

            {libraryLoading && recentWorkspaces.length === 0 ? (
              <section aria-label="Loading recent workspaces" className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted">Recent workspaces</span>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Skeleton className="aspect-square max-w-[196px] rounded-2xl" />
                  <Skeleton className="aspect-square max-w-[196px] rounded-2xl" />
                  <Skeleton className="aspect-square max-w-[196px] rounded-2xl" />
                  <Skeleton className="aspect-square max-w-[196px] rounded-2xl" />
                </div>
              </section>
            ) : library.loadError && recentWorkspaces.length === 0 ? (
              <section className="flex flex-col items-center gap-2 rounded-lg border border-line bg-canvas p-4 text-center">
                <p className="m-0 text-xs text-danger">{library.loadError}</p>
                <Button type="button" size="xs" variant="secondary" onClick={() => library.refreshLibrary()}>
                  Retry
                </Button>
              </section>
            ) : recentWorkspaces.length > 0 ? (
              <section aria-label="Recent workspaces" className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="m-0 text-xs font-semibold uppercase tracking-wide text-muted">
                    Recent workspaces
                  </h3>
                  <Link
                    to="/map"
                    search={{}}
                    className="text-xs font-medium text-muted transition-colors hover:text-ink"
                  >
                    View all in Map
                  </Link>
                </div>
                <div className="grid grid-cols-2 justify-items-center gap-3 sm:grid-cols-4">
                  {recentWorkspaces.map((ws) => (
                    <WorkspacePaperStackCard
                      key={ws.id}
                      workspace={ws}
                      parentTitle={ws.parentId ? titleById.get(ws.parentId) : undefined}
                    />
                  ))}
                </div>
              </section>
            ) : null}

            <div className="flex justify-center pt-1 text-xs text-muted">
              <button
                type="button"
                onClick={() => openAppSettings("data")}
                className="rounded-md px-2 py-1 transition-colors hover:bg-tint hover:text-ink"
              >
                Restore backup
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
