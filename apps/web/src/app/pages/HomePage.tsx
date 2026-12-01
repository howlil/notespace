import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Plus, Search } from "lucide-react";
import type { Workspace } from "../../entities/workspace";
import { NotespaceLogo } from "../../shared/ui/brand/NotespaceLogo";
import { Button, CardEntityIcon, CardKindIcon, Input, Kbd, WorkspaceEntityIcon } from "../../shared/ui";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import { openAppSettings, openQuickOpen } from "../shell/app-shell-store";

type Props = {
  onCreateWorkspace: (title: string) => Promise<Workspace>;
};

export function HomePage({ onCreateWorkspace }: Props) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(false);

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
    <div className="mx-auto flex min-h-full w-full max-w-lg flex-col items-center justify-center px-6 py-12 text-center">
      <section className="flex w-full flex-col items-center gap-5" aria-label="Welcome to Notespace">
        <div className="flex flex-col items-center gap-2.5">
          <div className="grid size-11 place-items-center rounded-xl border border-line bg-surface">
            <NotespaceLogo size="md" showWordmark={false} />
          </div>
          <h1 className="m-0 text-title font-semibold tracking-tight text-ink">
            Welcome to Notespace
          </h1>
          <p className="m-0 max-w-sm text-sm leading-relaxed text-muted">
            Search your workspaces and cards, or start a new canvas.
          </p>
        </div>

        {!creating ? (
          <div className="flex w-full max-w-md flex-col items-center gap-3">
            <button
              type="button"
              onClick={openQuickOpen}
              className="flex h-10 w-full items-center gap-2.5 rounded-lg border border-line bg-surface px-3.5 text-left text-sm text-muted transition-colors hover:border-accent/45 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <Search size={14} className="shrink-0 opacity-75" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">Search workspaces or cards…</span>
              <Kbd tone="surface">⌘K</Kbd>
            </button>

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

        <div className="pt-1 text-xs text-muted">
          <button
            type="button"
            onClick={() => openAppSettings("data")}
            className="rounded-md px-2 py-1 transition-colors hover:bg-tint hover:text-ink"
          >
            Restore backup
          </button>
        </div>
      </section>
    </div>
  );
}
