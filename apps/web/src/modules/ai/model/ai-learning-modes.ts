import type { AILearningMode } from "../../../platform/api/ai-api";

export type AILearningModeOption = {
  id: AILearningMode;
  label: string;
  shortLabel: string;
  slash: string;
  aliases: readonly string[];
  description: string;
};

export const AI_LEARNING_MODES: readonly AILearningModeOption[] = [
  {
    id: "direct",
    label: "Direct",
    shortLabel: "Direct",
    slash: "/direct",
    aliases: ["direct", "fast", "answer"],
    description: "Clear, concise answer",
  },
  {
    id: "mentor",
    label: "Mentor",
    shortLabel: "Mentor",
    slash: "/mentor",
    aliases: ["mentor", "coach", "guide", "socratic"],
    description: "Step-by-step Socratic guidance",
  },
  {
    id: "simple",
    label: "Simple",
    shortLabel: "Simple",
    slash: "/simple",
    aliases: ["simple", "eli5", "easy", "explain"],
    description: "Plain language & analogies",
  },
  {
    id: "quiz",
    label: "Quiz",
    shortLabel: "Quiz",
    slash: "/quiz",
    aliases: ["quiz", "practice", "drill", "test"],
    description: "Active-recall questions & checks",
  },
  {
    id: "synthesize",
    label: "Synthesize",
    shortLabel: "Synthesize",
    slash: "/synthesize",
    aliases: ["synthesize", "summary", "summarize", "notes"],
    description: "Structured summary ready for Cards",
  },
  {
    id: "path",
    label: "Study path",
    shortLabel: "Study path",
    slash: "/path",
    aliases: ["path", "roadmap", "orient", "start", "guide"],
    description: "Orient board & recommend learning order",
  },
  {
    id: "check",
    label: "Check me",
    shortLabel: "Check me",
    slash: "/check",
    aliases: ["check", "feynman", "verify", "review"],
    description: "Compare your explanation against notes",
  },
] as const;

export type LearningStarter = {
  id: string;
  title: string;
  hint: string;
  mode: AILearningMode;
  prompt: string;
};

export function getContextualStarters(workspaceTitle?: string): readonly LearningStarter[] {
  if (workspaceTitle && workspaceTitle.trim()) {
    const label = workspaceTitle.trim();
    return [
      {
        id: "orient-board",
        title: "Orient & study path",
        hint: `Where to start in ${label}`,
        mode: "path",
        prompt: `Explain the big picture of "${label}" and guide me on which Card or Section I should start learning from first.`,
      },
      {
        id: "summarize-board",
        title: "Summarize this whiteboard",
        hint: label,
        mode: "synthesize",
        prompt: `Summarize the key concepts and relationships in "${label}" into structured notes.`,
      },
      {
        id: "quiz-board",
        title: "Quiz me on these notes",
        hint: "3 active-recall questions",
        mode: "quiz",
        prompt: `Quiz me with 3 short active-recall questions based on "${label}".`,
      },
      {
        id: "check-understanding",
        title: "Check my understanding",
        hint: "Feynman misconception check",
        mode: "check",
        prompt: `Here is how I understand "${label}" in my own words — check what I got right, any misconceptions, and what I missed: `,
      },
    ];
  }

  return [
    {
      id: "orient-map",
      title: "Explore my Knowledge Map",
      hint: "Workspaces & next study path",
      mode: "path",
      prompt: "Explain the big picture of my workspaces and guide me on which whiteboard to explore next.",
    },
    {
      id: "mentor-learn",
      title: "Learn step by step",
      hint: "Socratic mentoring",
      mode: "mentor",
      prompt: "Guide me step by step to deeply understand ",
    },
    {
      id: "quiz-me",
      title: "Quiz my understanding",
      hint: "Active recall drill",
      mode: "quiz",
      prompt: "Quiz me with 3 short questions on ",
    },
    {
      id: "check-feynman",
      title: "Check my explanation",
      hint: "Feynman misconception check",
      mode: "check",
      prompt: "Check my explanation against my notes and point out any gaps or misconceptions: ",
    },
  ];
}

export type LearningFollowupChip = {
  id: string;
  label: string;
  mode: AILearningMode;
  prompt: string;
};

export const LEARNING_FOLLOWUP_CHIPS: readonly LearningFollowupChip[] = [
  {
    id: "simpler",
    label: "Simpler",
    mode: "simple",
    prompt: "Explain that more simply with a concrete everyday analogy.",
  },
  {
    id: "example",
    label: "Give example",
    mode: "mentor",
    prompt: "Give a concrete step-by-step example of that.",
  },
  {
    id: "quiz",
    label: "Quiz me",
    mode: "quiz",
    prompt: "Quiz me with 2 short questions to check my understanding.",
  },
  {
    id: "deeper",
    label: "Go deeper",
    mode: "direct",
    prompt: "Go deeper into the underlying details, trade-offs, and edge cases.",
  },
] as const;

export function getLearningModeOption(mode: AILearningMode): AILearningModeOption {
  return AI_LEARNING_MODES.find((opt) => opt.id === mode) ?? AI_LEARNING_MODES[0];
}

export function isAILearningMode(value: unknown): value is AILearningMode {
  return (
    value === "direct"
    || value === "mentor"
    || value === "simple"
    || value === "quiz"
    || value === "synthesize"
    || value === "path"
    || value === "check"
  );
}

export function parseSlashLearningMode(
  draft: string,
): { mode: AILearningMode; remainder: string } | null {
  const match = /^\s*\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/i.exec(draft);
  if (!match) return null;
  const token = match[1].toLowerCase();
  const found = AI_LEARNING_MODES.find((opt) => opt.aliases.includes(token));
  if (!found) return null;
  return { mode: found.id, remainder: (match[2] ?? "").trim() };
}

export function matchingSlashLearningModes(draft: string): AILearningModeOption[] {
  const match = /^\s*\/([a-z0-9-]*)$/i.exec(draft);
  if (!match) return [];
  const query = match[1].toLowerCase();
  if (!query) return [...AI_LEARNING_MODES];
  return AI_LEARNING_MODES.filter(
    (opt) =>
      opt.id.startsWith(query)
      || opt.label.toLowerCase().startsWith(query)
      || opt.aliases.some((alias) => alias.startsWith(query)),
  );
}
