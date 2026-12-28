export type CodeLanguageOption = {
  readonly value: string;
  readonly label: string;
  readonly highlightName?: string;
  readonly aliases?: readonly string[];
};

export const NOTE_CODE_LANGUAGES: readonly CodeLanguageOption[] = [
  { value: "", label: "Plain text", aliases: ["plain", "plaintext", "text", "txt"] },
  { value: "typescript", label: "TypeScript", aliases: ["ts", "tsx"] },
  { value: "javascript", label: "JavaScript", aliases: ["js", "jsx", "mjs", "cjs"] },
  { value: "python", label: "Python", aliases: ["py"] },
  { value: "go", label: "Go", aliases: ["golang"] },
  { value: "rust", label: "Rust", aliases: ["rs"] },
  { value: "java", label: "Java" },
  { value: "c", label: "C" },
  { value: "cpp", label: "C++", aliases: ["c++", "cc", "cxx", "hpp"] },
  { value: "csharp", label: "C#", aliases: ["cs", "c#"] },
  { value: "sql", label: "SQL" },
  { value: "json", label: "JSON", aliases: ["jsonc"] },
  { value: "html", label: "HTML", highlightName: "xml", aliases: ["htm"] },
  { value: "xml", label: "XML", aliases: ["svg"] },
  { value: "css", label: "CSS", aliases: ["scss", "sass"] },
  { value: "bash", label: "Bash", aliases: ["sh", "shell", "zsh"] },
  { value: "yaml", label: "YAML", aliases: ["yml"] },
  { value: "markdown", label: "Markdown", aliases: ["md"] },
  { value: "graphql", label: "GraphQL", aliases: ["gql"] },
  { value: "php", label: "PHP" },
  { value: "ruby", label: "Ruby", aliases: ["rb"] },
  { value: "swift", label: "Swift" },
  { value: "kotlin", label: "Kotlin", aliases: ["kt"] },
  { value: "diff", label: "Diff", aliases: ["patch"] },
  { value: "ini", label: "INI / TOML", aliases: ["toml", "cfg", "conf"] },
];

const OPTION_BY_KEY = new Map<string, CodeLanguageOption>();
for (const option of NOTE_CODE_LANGUAGES) {
  if (option.value) {
    OPTION_BY_KEY.set(option.value, option);
  }
  for (const alias of option.aliases ?? []) {
    OPTION_BY_KEY.set(alias, option);
  }
}

export function normalizeCodeLanguage(raw: string | undefined | null): string {
  const cleaned = (raw ?? "").trim().toLowerCase();
  if (!cleaned) return "";
  const match = OPTION_BY_KEY.get(cleaned);
  return match ? match.value : cleaned;
}

export function resolveCodeLanguageLabel(raw: string | undefined | null): string {
  const cleaned = (raw ?? "").trim().toLowerCase();
  if (!cleaned) return "Plain text";
  const match = OPTION_BY_KEY.get(cleaned);
  if (match) return match.label;
  return cleaned;
}

export function resolveCodeHighlightName(raw: string | undefined | null): string {
  const cleaned = (raw ?? "").trim().toLowerCase();
  if (!cleaned) return "";
  const match = OPTION_BY_KEY.get(cleaned);
  if (match) return match.highlightName ?? match.value;
  return cleaned;
}

export function filterCodeLanguages(query: string): readonly CodeLanguageOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return NOTE_CODE_LANGUAGES;
  return NOTE_CODE_LANGUAGES.filter((opt) => (
    opt.label.toLowerCase().includes(q)
    || opt.value.includes(q)
    || (opt.aliases?.some((alias) => alias.includes(q)) ?? false)
  ));
}
