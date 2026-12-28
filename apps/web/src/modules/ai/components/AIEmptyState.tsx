import { History } from "lucide-react";
import type { AIConversation, AILearningMode } from "../../../platform/api/ai-api";
import { getContextualStarters } from "../model/ai-learning-modes";

type Props = {
  activeWorkspaceTitle?: string;
  recentConversations: AIConversation[];
  hasAvailableProvider: boolean;
  providerIdsLabel: string;
  onSelectStarter: (mode: AILearningMode, prompt: string, autoSend: boolean) => void;
  onSelectConversation: (id: string) => void;
};

export function AIEmptyState({
  activeWorkspaceTitle,
  recentConversations,
  hasAvailableProvider,
  providerIdsLabel,
  onSelectStarter,
  onSelectConversation,
}: Props) {
  const starters = getContextualStarters(activeWorkspaceTitle);
  const recent = recentConversations.slice(0, 3);

  return (
    <div className="flex flex-col gap-4 py-3">
      <div className="flex flex-col gap-1">
        <p className="text-nav font-medium text-ink">
          {activeWorkspaceTitle ? `Learn with "${activeWorkspaceTitle}"` : "What would you like to learn?"}
        </p>
        <p className="text-xs leading-relaxed text-muted">
          Type <code className="rounded bg-tint px-1 font-mono text-ink">/</code> for learning modes or{" "}
          <code className="rounded bg-tint px-1 font-mono text-ink">@</code> to add cards & whiteboards as context.
        </p>
      </div>

      {!hasAvailableProvider && (
        <div className="rounded-lg border border-line bg-tint p-2.5 text-xs text-muted">
          No supported local CLI ({providerIdsLabel}) detected yet. Install and sign in to a local CLI, then click the engine switcher above to refresh.
        </div>
      )}

      {/* 2x2 Contextual Learning Starters */}
      <div className="grid grid-cols-2 gap-2">
        {starters.map((starter) => (
          <button
            key={starter.id}
            type="button"
            onClick={() => onSelectStarter(starter.mode, starter.prompt, Boolean(activeWorkspaceTitle))}
            className="flex flex-col items-start rounded-lg border border-line bg-surface px-2.5 py-2 text-left transition-colors duration-100 hover:border-accent/40 hover:bg-tint focus-visible:outline-2 focus-visible:outline-accent"
          >
            <span className="text-xs font-medium text-ink">{starter.title}</span>
            <span className="mt-0.5 line-clamp-1 text-xs text-muted">{starter.hint}</span>
          </button>
        ))}
      </div>

      {/* Recent 3 threads */}
      {recent.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted">Recent</span>
          <div className="flex flex-col gap-1">
            {recent.map((conv) => (
              <button
                key={conv.id}
                type="button"
                onClick={() => onSelectConversation(conv.id)}
                className="flex items-center gap-2 rounded-md border border-line/70 bg-surface px-2.5 py-1.5 text-left text-xs text-ink transition-colors duration-100 hover:bg-tint focus-visible:outline-2 focus-visible:outline-accent"
              >
                <History size={12} className="shrink-0 text-muted" />
                <span className="min-w-0 flex-1 truncate">{conv.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
