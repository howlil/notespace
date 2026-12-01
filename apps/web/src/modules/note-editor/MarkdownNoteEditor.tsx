import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { Annotation, EditorState, Prec, StateEffect, StateField, Transaction, type Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  keymap,
  placeholder,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  NOTE_HIGHLIGHT_TONES,
  NOTE_TEXT_COLOR_TONES,
  normalizeNoteHexColor,
  noteFirstLine,
  type NoteDocument,
  type NoteHighlightTone,
  type NoteTextColorTone,
} from "../../entities/note";
import type { WorkspaceSummary } from "../../entities/workspace";
import { createNote, getNote, listNotes, type NoteSummary } from "../../platform/api/note-api";
import { listTags } from "../../platform/api/tag-api";
import { listWorkspaces } from "../../platform/api/workspace-api";
import { uploadNoteImageAsset } from "../../platform/assets/image-api";
import { storeImageAsset } from "../../platform/assets/image-store";
import {
  continueListOnEnter,
  detectSlashTrigger,
  duplicateLines,
  filterSlashCommands,
  findTextMatches,
  indentListLines,
  insertMarkdownLink,
  moveLines,
  outdentListLines,
  toggleInlineWrap,
  transformBlockType,
  wrapHighlightColor,
  wrapTextColor,
  type BlockTransformKind,
  type SlashCommand,
  type SlashTrigger,
  type TextSelectionResult,
} from "./model/markdown-commands";
import {
  detectMentionTrigger,
  formatNoteMentionLink,
  formatWorkspaceMentionLink,
  type MentionTrigger,
} from "./model/mention-trigger";
import { NoteFindBar } from "./NoteFindBar";
import { NoteMentionPopover, type NoteMentionAnchorRect, type NoteMentionMode } from "./NoteMentionPopover";
import { NoteSelectionToolbar, type SelectionFormatAction } from "./NoteSelectionToolbar";
import { BUILTIN_CARD_TEMPLATES, NoteSlashPopover, type NoteTemplateItem } from "./NoteSlashPopover";
import { getSharedNoteStore } from "./use-note-store";

export type NoteActivationPoint = { clientX: number; clientY: number };

const delimiter = Decoration.replace({});
const syncSource = Annotation.define<boolean>();
const HIGHLIGHT_TONE_SET: ReadonlySet<string> = new Set(NOTE_HIGHLIGHT_TONES);
const TEXT_COLOR_TONE_SET: ReadonlySet<string> = new Set(NOTE_TEXT_COLOR_TONES);
const CALLOUT_LINE_RE = /^\s*>\s*\[!(note|info|tip|warning|danger)\]/i;
const MARK_TAG_RE = /<mark\s+data-tone="([^"<>]{1,32})">([\s\S]*?)<\/mark>/g;
const SPAN_TAG_RE = /<span\s+data-color="([^"<>]{1,32})">([\s\S]*?)<\/span>/g;

const setFindStateEffect = StateEffect.define<{
  matches: Array<{ from: number; to: number }>;
  activeIndex: number;
}>();

const findHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setFindStateEffect)) {
        const { matches, activeIndex } = effect.value;
        if (matches.length === 0) return Decoration.none;
        const ranges: Range<Decoration>[] = matches.map((match, index) =>
          Decoration.mark({
            class: index === activeIndex ? "note-md-find-match note-md-find-active" : "note-md-find-match",
          }).range(match.from, match.to),
        );
        return Decoration.set(ranges, true);
      }
    }
    if (tr.docChanged) {
      return value.map(tr.changes);
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const inlineStyles: Readonly<Record<string, Decoration>> = {
  StrongEmphasis: Decoration.mark({ class: "note-md-strong" }),
  Emphasis: Decoration.mark({ class: "note-md-emphasis" }),
  InlineCode: Decoration.mark({ class: "note-md-code" }),
  Strikethrough: Decoration.mark({ class: "note-md-strike" }),
  Link: Decoration.mark({ class: "note-md-link" }),
};

function livePreview(view: EditorView) {
  const { doc, selection } = view.state;
  const from = doc.lineAt(selection.main.from).from;
  const to = doc.lineAt(selection.main.to).to;
  const selFrom = selection.main.from;
  const selTo = selection.main.to;
  const ranges: Range<Decoration>[] = [];
  const decoratedQuoteLines = new Set<number>();

  for (const viewport of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      ...viewport,
      enter(node) {
        const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name);
        if (heading) {
          ranges.push(Decoration.line({ class: `note-md-heading-${heading[1]}` }).range(doc.lineAt(node.from).from));
        } else if (node.name === "Blockquote") {
          const startLine = doc.lineAt(Math.max(node.from, viewport.from)).number;
          const endLine = doc.lineAt(Math.min(node.to, viewport.to)).number;
          const firstLineText = doc.lineAt(node.from).text;
          const calloutMatch = CALLOUT_LINE_RE.exec(firstLineText);
          const lineClass = calloutMatch
            ? `note-md-callout note-md-callout-${calloutMatch[1].toLowerCase()}`
            : "note-md-blockquote";
          for (let lineNo = startLine; lineNo <= endLine; lineNo += 1) {
            if (decoratedQuoteLines.has(lineNo)) continue;
            decoratedQuoteLines.add(lineNo);
            ranges.push(Decoration.line({ class: lineClass }).range(doc.line(lineNo).from));
          }
        } else if (inlineStyles[node.name]) {
          ranges.push(inlineStyles[node.name].range(node.from, node.to));
          if (node.name === "Link" && (selTo < node.from || selFrom > node.to)) {
            let openBracket: { from: number; to: number } | null = null;
            let closeBracket: { from: number; to: number } | null = null;
            let urlText: string | null = null;
            for (let child = node.node.firstChild; child; child = child.nextSibling) {
              if (child.name === "LinkMark") {
                if (!openBracket) openBracket = { from: child.from, to: child.to };
                else if (!closeBracket) closeBracket = { from: child.from, to: child.to };
              } else if (child.name === "URL") {
                urlText = doc.sliceString(child.from, child.to);
              }
            }
            if (openBracket && closeBracket && urlText && (urlText.startsWith("/cards/") || urlText.startsWith("/workspaces/"))) {
              ranges.push(delimiter.range(openBracket.from, openBracket.to));
              ranges.push(delimiter.range(closeBracket.from, node.to));
            }
          }
        } else if ((node.to <= from || node.from > to) && /^(?:HeaderMark|EmphasisMark|CodeMark|StrikethroughMark)$/.test(node.name)) {
          ranges.push(delimiter.range(node.from, node.to));
        }
      },
    });

    const slice = doc.sliceString(viewport.from, viewport.to);
    MARK_TAG_RE.lastIndex = 0;
    let markMatch: RegExpExecArray | null;
    while ((markMatch = MARK_TAG_RE.exec(slice)) !== null) {
      const matchFrom = viewport.from + markMatch.index;
      const matchTo = matchFrom + markMatch[0].length;
      const openLen = markMatch[0].indexOf(">") + 1;
      const contentFrom = matchFrom + openLen;
      const contentTo = matchTo - 7;
      const rawTone = markMatch[1];
      if (contentFrom < contentTo) {
        if (HIGHLIGHT_TONE_SET.has(rawTone)) {
          ranges.push(Decoration.mark({ class: `notespace-note-hl notespace-note-hl-${rawTone}` }).range(contentFrom, contentTo));
        } else {
          const hex = normalizeNoteHexColor(rawTone);
          if (hex) {
            ranges.push(Decoration.mark({ class: "notespace-note-hl", attributes: { style: `background-color: ${hex}` } }).range(contentFrom, contentTo));
          }
        }
      }
      if (selTo < matchFrom || selFrom > matchTo) {
        ranges.push(delimiter.range(matchFrom, contentFrom));
        ranges.push(delimiter.range(contentTo, matchTo));
      }
    }

    SPAN_TAG_RE.lastIndex = 0;
    let spanMatch: RegExpExecArray | null;
    while ((spanMatch = SPAN_TAG_RE.exec(slice)) !== null) {
      const matchFrom = viewport.from + spanMatch.index;
      const matchTo = matchFrom + spanMatch[0].length;
      const openLen = spanMatch[0].indexOf(">") + 1;
      const contentFrom = matchFrom + openLen;
      const contentTo = matchTo - 7;
      const rawColor = spanMatch[1];
      if (contentFrom < contentTo) {
        if (TEXT_COLOR_TONE_SET.has(rawColor)) {
          ranges.push(Decoration.mark({ class: `notespace-note-tc-${rawColor}` }).range(contentFrom, contentTo));
        } else {
          const hex = normalizeNoteHexColor(rawColor);
          if (hex) {
            ranges.push(Decoration.mark({ attributes: { style: `color: ${hex}` } }).range(contentFrom, contentTo));
          }
        }
      }
      if (selTo < matchFrom || selFrom > matchTo) {
        ranges.push(delimiter.range(matchFrom, contentFrom));
        ranges.push(delimiter.range(contentTo, matchTo));
      }
    }
  }
  return Decoration.set(ranges, true);
}

const preview = ViewPlugin.fromClass(class {
  decorations;
  constructor(view: EditorView) {
    this.decorations = livePreview(view);
  }
  update(update: ViewUpdate) {
    if (update.docChanged || update.selectionSet || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = livePreview(update.view);
    }
  }
}, { decorations: (value) => value.decorations });

function droppedImages(data: DataTransfer | null) {
  return [...(data?.files ?? [])].filter((file) => file.type.startsWith("image/"));
}

function dispatchTextSelection(view: EditorView, next: TextSelectionResult) {
  const current = view.state.doc.toString();
  let prefix = 0;
  const maxPrefix = Math.min(current.length, next.text.length);
  while (prefix < maxPrefix && current[prefix] === next.text[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < current.length - prefix &&
    suffix < next.text.length - prefix &&
    current[current.length - 1 - suffix] === next.text[next.text.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  view.dispatch({
    changes: {
      from: prefix,
      to: current.length - suffix,
      insert: next.text.slice(prefix, next.text.length - suffix),
    },
    selection: { anchor: next.from, head: next.to },
  });
}

function applyFormatToView(view: EditorView, action: SelectionFormatAction): boolean {
  const doc = view.state.doc.toString();
  const { from, to } = view.state.selection.main;
  let result: TextSelectionResult;
  switch (action) {
    case "bold":
      result = toggleInlineWrap(doc, from, to, "**");
      break;
    case "italic":
      result = toggleInlineWrap(doc, from, to, "*");
      break;
    case "underline":
      result = toggleInlineWrap(doc, from, to, "<u>", "</u>");
      break;
    case "strike":
      result = toggleInlineWrap(doc, from, to, "~~");
      break;
    case "code":
      result = toggleInlineWrap(doc, from, to, "`");
      break;
    case "link":
      result = insertMarkdownLink(doc, from, to);
      break;
  }
  dispatchTextSelection(view, result);
  return true;
}

/** Stores each image as a workspace or note asset and writes its Markdown image at `at`. */
async function insertImages(
  view: EditorView,
  noteId: string,
  workspaceId: string,
  files: File[],
  at: number,
  onError: (message: string) => void,
) {
  let position = at;
  for (const file of files) {
    try {
      const assetId = crypto.randomUUID();
      const alt = file.name.replace(/[[\]\\\r\n]/g, " ");
      let src: string;
      if (workspaceId.trim() !== "") {
        await storeImageAsset(workspaceId, assetId, file);
        src = `/api/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(assetId)}`;
      } else {
        const uploaded = await uploadNoteImageAsset(noteId, assetId, file);
        src = uploaded.src;
      }
      const markup = `![${alt}](${src})\n`;
      position = Math.min(position, view.state.doc.length);
      view.dispatch({ changes: { from: position, insert: markup }, selection: { anchor: position + markup.length } });
      position += markup.length;
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not add this image to the Note.");
    }
  }
}

export function MarkdownNoteEditor(props: {
  noteId: string;
  workspaceId: string;
  document: NoteDocument;
  minHeight?: number;
  fillContainer?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  activationPoint?: NoteActivationPoint | null;
  bodyMaxHeight?: number;
  onDocumentChange: (document: NoteDocument) => void;
  readDocument: (noteId: string) => NoteDocument | undefined;
  onResize: (height: number) => void;
  onError: (message: string) => void;
  onEscape: () => void;
}) {
  const {
    document,
    noteId,
    bodyMaxHeight,
    fillContainer = false,
    autoFocus = true,
    placeholder: placeholderText = "Write in Markdown…",
    minHeight: requestedMinHeight,
  } = props;
  const latest = useRef(props);
  latest.current = props;
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const [mention, setMention] = useState<{ trigger: MentionTrigger; anchorRect: NoteMentionAnchorRect } | null>(null);
  const [mentionNotes, setMentionNotes] = useState<NoteSummary[]>([]);
  const [mentionWorkspaces, setMentionWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionMode, setMentionMode] = useState<NoteMentionMode>("link");
  const [creatingMentionNote, setCreatingMentionNote] = useState(false);

  const [slash, setSlash] = useState<{ trigger: SlashTrigger; anchorRect: NoteMentionAnchorRect } | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashMode, setSlashMode] = useState<"commands" | "templates">("commands");
  const [templateItems, setTemplateItems] = useState<NoteTemplateItem[]>([...BUILTIN_CARD_TEMPLATES]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [selectionToolbarRect, setSelectionToolbarRect] = useState<NoteMentionAnchorRect | null>(null);
  const [lastHighlightTone, setLastHighlightTone] = useState<NoteHighlightTone>("yellow");
  const [extractingToCard, setExtractingToCard] = useState(false);

  const [findOpen, setFindOpen] = useState(false);
  const [findShowReplace, setFindShowReplace] = useState(false);
  const [findFocusSignal, setFindFocusSignal] = useState(0);
  const [findQuery, setFindQuery] = useState("");
  const [findReplaceQuery, setFindReplaceQuery] = useState("");
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findActiveIndex, setFindActiveIndex] = useState(0);
  const [docSnapshot, setDocSnapshot] = useState(() => document.text);

  const slashQuery = slash?.trigger.query ?? "";
  const slashCommands = useMemo(() => filterSlashCommands(slashQuery), [slashQuery]);
  const findMatches = useMemo(
    () => (findOpen && findQuery ? findTextMatches(docSnapshot, findQuery, { caseSensitive: findCaseSensitive }) : []),
    [docSnapshot, findCaseSensitive, findOpen, findQuery],
  );

  const mentionRef = useRef(mention);
  mentionRef.current = mention;
  const mentionNotesRef = useRef(mentionNotes);
  mentionNotesRef.current = mentionNotes;
  const mentionWorkspacesRef = useRef(mentionWorkspaces);
  mentionWorkspacesRef.current = mentionWorkspaces;
  const mentionIndexRef = useRef(mentionIndex);
  mentionIndexRef.current = mentionIndex;
  const mentionModeRef = useRef(mentionMode);
  mentionModeRef.current = mentionMode;
  const dismissedFromRef = useRef<number | null>(null);

  const slashRef = useRef(slash);
  slashRef.current = slash;
  const slashCommandsRef = useRef(slashCommands);
  slashCommandsRef.current = slashCommands;
  const slashIndexRef = useRef(slashIndex);
  slashIndexRef.current = slashIndex;
  const slashModeRef = useRef(slashMode);
  slashModeRef.current = slashMode;
  const templateItemsRef = useRef(templateItems);
  templateItemsRef.current = templateItems;
  const slashDismissedFromRef = useRef<number | null>(null);
  const lastHighlightToneRef = useRef(lastHighlightTone);
  lastHighlightToneRef.current = lastHighlightTone;

  const insertMentionText = useCallback((insertText: string) => {
    const view = editor.current;
    const active = mentionRef.current;
    if (!view || !active) return;
    const { from, to } = active.trigger;
    if (from > view.state.doc.length || to > view.state.doc.length) return;
    view.dispatch({
      changes: { from, to, insert: insertText },
      selection: { anchor: from + insertText.length },
    });
    dismissedFromRef.current = null;
    setMention(null);
    view.focus();
  }, []);

  const applyMentionSelection = useCallback((note: NoteSummary, forceEmbed = false) => {
    const insertText = formatNoteMentionLink(note.label, note.id, {
      embed: forceEmbed || mentionModeRef.current === "embed",
    });
    insertMentionText(insertText);
  }, [insertMentionText]);

  const applyWorkspaceMentionSelection = useCallback((ws: WorkspaceSummary) => {
    const insertText = formatWorkspaceMentionLink(ws.title, ws.id);
    insertMentionText(insertText);
  }, [insertMentionText]);

  const handleCreateMentionNote = useCallback((rawTitle: string) => {
    const title = rawTitle.trim();
    if (!title || creatingMentionNote) return;
    setCreatingMentionNote(true);
    void createNote({ type: "markdown", text: `# ${title}` })
      .then((created) => {
        const insertText = formatNoteMentionLink(title, created.id, {
          embed: mentionModeRef.current === "embed",
        });
        insertMentionText(insertText);
      })
      .catch((error) => {
        latest.current.onError(error instanceof Error ? error.message : "Could not create card.");
      })
      .finally(() => {
        setCreatingMentionNote(false);
      });
  }, [creatingMentionNote, insertMentionText]);

  const insertAtSlashRange = useCallback((insert: string, cursorOffset?: number) => {
    const view = editor.current;
    const active = slashRef.current;
    if (!view || !active) return;
    const { from, to } = active.trigger;
    if (from > view.state.doc.length || to > view.state.doc.length) return;
    const cursorPos = from + (cursorOffset ?? insert.length);
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: cursorPos },
    });
    slashDismissedFromRef.current = null;
    setSlash(null);
    setSlashMode("commands");
    view.focus();
  }, []);

  const loadUserTemplates = useCallback(() => {
    setTemplatesLoading(true);
    void listTags()
      .then(async (tags) => {
        const templateTag = tags.find((tag) => tag.name.trim().toLowerCase() === "template");
        if (!templateTag) {
          setTemplateItems([...BUILTIN_CARD_TEMPLATES]);
          return;
        }
        const notes = await listNotes({ tagIds: [templateTag.id], limit: 20 });
        const cardTemplates: NoteTemplateItem[] = notes
          .filter((item) => item.id !== noteId)
          .map((item) => ({
            id: item.id,
            label: item.label.trim() || "Untitled template",
            description: item.excerpt.trim() || undefined,
            source: "card",
          }));
        setTemplateItems([...BUILTIN_CARD_TEMPLATES, ...cardTemplates]);
      })
      .catch(() => {
        setTemplateItems([...BUILTIN_CARD_TEMPLATES]);
      })
      .finally(() => {
        setTemplatesLoading(false);
      });
  }, [noteId]);

  const applySlashSelection = useCallback((command: SlashCommand) => {
    if (command.id === "template") {
      setSlashMode("templates");
      setSlashIndex(0);
      loadUserTemplates();
      return;
    }
    insertAtSlashRange(command.insert, command.cursorOffset);
  }, [insertAtSlashRange, loadUserTemplates]);

  const applyTemplateSelection = useCallback((template: NoteTemplateItem) => {
    if (template.source === "builtin") {
      insertAtSlashRange(template.content ?? "");
      return;
    }
    void getNote(template.id)
      .then((note) => {
        insertAtSlashRange(note.document.text);
      })
      .catch((error) => {
        latest.current.onError(error instanceof Error ? error.message : "Could not load template card.");
      });
  }, [insertAtSlashRange]);

  const applySelectionFormat = useCallback((action: SelectionFormatAction) => {
    const view = editor.current;
    if (!view) return;
    applyFormatToView(view, action);
    view.focus();
  }, []);

  const applyHighlightTone = useCallback((tone: NoteHighlightTone | null) => {
    const view = editor.current;
    if (!view) return;
    if (tone !== null) setLastHighlightTone(tone);
    const doc = view.state.doc.toString();
    const { from, to } = view.state.selection.main;
    dispatchTextSelection(view, wrapHighlightColor(doc, from, to, tone));
    view.focus();
  }, []);

  const applyTextColorTone = useCallback((tone: NoteTextColorTone | null) => {
    const view = editor.current;
    if (!view) return;
    const doc = view.state.doc.toString();
    const { from, to } = view.state.selection.main;
    dispatchTextSelection(view, wrapTextColor(doc, from, to, tone));
    view.focus();
  }, []);

  const handleExtractToCard = useCallback(() => {
    const view = editor.current;
    if (!view || extractingToCard) return;
    const { from, to } = view.state.selection.main;
    if (from === to) return;
    const extractedText = view.state.doc.sliceString(from, to);
    if (!extractedText.trim()) return;
    setExtractingToCard(true);
    void createNote({ type: "markdown", text: extractedText })
      .then((created) => {
        getSharedNoteStore().seed(created);
        const title = noteFirstLine(created.document).trim() || "Untitled card";
        const linkText = formatNoteMentionLink(title, created.id);
        view.dispatch({
          changes: { from, to, insert: linkText },
          selection: { anchor: from + linkText.length },
        });
        view.focus();
      })
      .catch((error) => {
        latest.current.onError(error instanceof Error ? error.message : "Could not extract selection to card.");
      })
      .finally(() => {
        setExtractingToCard(false);
      });
  }, [extractingToCard]);

  const canCreateMention = Boolean(
    mention &&
    mention.trigger.query.trim().length > 0 &&
    !mentionNotes.some(
      (item) => item.label.trim().toLowerCase() === mention.trigger.query.trim().toLowerCase(),
    ),
  );

  const applyMentionRef = useRef(applyMentionSelection);
  applyMentionRef.current = applyMentionSelection;
  const applyWorkspaceMentionRef = useRef(applyWorkspaceMentionSelection);
  applyWorkspaceMentionRef.current = applyWorkspaceMentionSelection;
  const createMentionNoteRef = useRef(handleCreateMentionNote);
  createMentionNoteRef.current = handleCreateMentionNote;
  const canCreateMentionRef = useRef(canCreateMention);
  canCreateMentionRef.current = canCreateMention;
  const applySlashRef = useRef(applySlashSelection);
  applySlashRef.current = applySlashSelection;
  const applyTemplateRef = useRef(applyTemplateSelection);
  applyTemplateRef.current = applyTemplateSelection;

  const mentionOpen = Boolean(mention);
  const mentionQuery = mention?.trigger.query ?? "";

  useEffect(() => {
    if (!mentionOpen) {
      setMentionNotes([]);
      setMentionWorkspaces([]);
      setMentionLoading(false);
      return undefined;
    }
    let active = true;
    const query = mentionQuery.trim();
    const normalizedQuery = query.toLowerCase();
    setMentionLoading(true);
    const timer = window.setTimeout(() => {
      void Promise.all([
        listNotes({ q: query || undefined, limit: 8 }).catch(() => [] as NoteSummary[]),
        listWorkspaces({ query: query || undefined, limit: 20 })
          .then((page) => page.items)
          .catch(() => [] as WorkspaceSummary[]),
      ]).then(([noteResults, workspaceResults]) => {
        if (!active) return;
        const filteredNotes = noteResults.filter((item) => item.id !== noteId);
        const filteredWorkspaces = (normalizedQuery
          ? workspaceResults.filter((ws) => ws.title.toLowerCase().includes(normalizedQuery))
          : workspaceResults
        ).slice(0, 5);
        setMentionNotes(filteredNotes);
        setMentionWorkspaces(filteredWorkspaces);
        setMentionIndex(0);
        setMentionLoading(false);
      });
    }, query ? 90 : 0);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [mentionOpen, mentionQuery, noteId]);

  useEffect(() => {
    setFindActiveIndex((prev) => {
      if (findMatches.length === 0) return 0;
      return Math.min(prev, findMatches.length - 1);
    });
  }, [findMatches.length]);

  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    if (!findOpen) {
      view.dispatch({ effects: setFindStateEffect.of({ matches: [], activeIndex: -1 }) });
      return;
    }
    const activeMatch = findMatches[findActiveIndex];
    view.dispatch({
      effects: [
        setFindStateEffect.of({ matches: findMatches, activeIndex: findActiveIndex }),
        ...(activeMatch ? [EditorView.scrollIntoView(activeMatch.from, { y: "nearest" })] : []),
      ],
    });
  }, [findOpen, findMatches, findActiveIndex]);

  const handleFindNext = useCallback(() => {
    if (findMatches.length === 0) return;
    setFindActiveIndex((prev) => (prev + 1) % findMatches.length);
  }, [findMatches.length]);

  const handleFindPrev = useCallback(() => {
    if (findMatches.length === 0) return;
    setFindActiveIndex((prev) => (prev - 1 + findMatches.length) % findMatches.length);
  }, [findMatches.length]);

  const handleReplaceCurrent = useCallback(() => {
    const view = editor.current;
    const match = findMatches[findActiveIndex];
    if (!view || !match) return;
    view.dispatch({
      changes: { from: match.from, to: match.to, insert: findReplaceQuery },
      selection: { anchor: match.from + findReplaceQuery.length },
    });
  }, [findActiveIndex, findMatches, findReplaceQuery]);

  const handleReplaceAll = useCallback(() => {
    const view = editor.current;
    if (!view || findMatches.length === 0) return;
    view.dispatch({
      changes: findMatches.map((match) => ({
        from: match.from,
        to: match.to,
        insert: findReplaceQuery,
      })),
    });
  }, [findMatches, findReplaceQuery]);

  const handleCloseFind = useCallback(() => {
    setFindOpen(false);
    editor.current?.focus();
  }, []);

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const { activationPoint, document } = latest.current;
    const applied = latest.current.readDocument(noteId);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: applied?.type === "markdown" ? applied.text : document.text,
        extensions: [
          markdown(), preview, findHighlightField, history(), EditorView.lineWrapping, placeholder(placeholderText),
          ...(fillContainer
            ? [
              EditorView.theme({
                "&": {
                  minHeight: `${requestedMinHeight ?? 360}px`,
                  height: "100%",
                  cursor: "text",
                },
                ".cm-scroller": {
                  minHeight: "100%",
                  height: "100%",
                },
                ".cm-content": {
                  minHeight: "100%",
                },
              }),
            ]
            : []),
          EditorView.contentAttributes.of({ "aria-label": "Note Markdown editor" }),
          EditorView.domEventHandlers({
            paste(event, editor) {
              const files = droppedImages(event.clipboardData);
              if (!files.length) return false;
              event.preventDefault();
              void insertImages(editor, latest.current.noteId, latest.current.workspaceId, files, editor.state.selection.main.head, latest.current.onError);
              return true;
            },
            drop(event, editor) {
              const files = droppedImages(event.dataTransfer);
              if (!files.length) return false;
              event.preventDefault();
              const at = editor.posAtCoords({ x: event.clientX, y: event.clientY }) ?? editor.state.selection.main.head;
              void insertImages(editor, latest.current.noteId, latest.current.workspaceId, files, at, latest.current.onError);
              return true;
            },
            compositionstart() {
              setSelectionToolbarRect(null);
              return false;
            },
          }),
          Prec.highest(keymap.of([
            {
              key: "ArrowDown",
              run: () => {
                if (mentionRef.current) {
                  const total =
                    mentionNotesRef.current.length +
                    mentionWorkspacesRef.current.length +
                    (canCreateMentionRef.current ? 1 : 0);
                  if (total === 0) return false;
                  setMentionIndex((prev) => (prev + 1) % total);
                  return true;
                }
                if (slashRef.current) {
                  const total = slashModeRef.current === "templates"
                    ? templateItemsRef.current.length
                    : slashCommandsRef.current.length;
                  if (total === 0) return false;
                  setSlashIndex((prev) => (prev + 1) % total);
                  return true;
                }
                return false;
              },
            },
            {
              key: "ArrowUp",
              run: () => {
                if (mentionRef.current) {
                  const total =
                    mentionNotesRef.current.length +
                    mentionWorkspacesRef.current.length +
                    (canCreateMentionRef.current ? 1 : 0);
                  if (total === 0) return false;
                  setMentionIndex((prev) => (prev - 1 + total) % total);
                  return true;
                }
                if (slashRef.current) {
                  const total = slashModeRef.current === "templates"
                    ? templateItemsRef.current.length
                    : slashCommandsRef.current.length;
                  if (total === 0) return false;
                  setSlashIndex((prev) => (prev - 1 + total) % total);
                  return true;
                }
                return false;
              },
            },
            {
              key: "Shift-Enter",
              run: () => {
                if (!mentionRef.current) return false;
                const idx = mentionIndexRef.current;
                if (idx < mentionNotesRef.current.length) {
                  const chosen = mentionNotesRef.current[idx];
                  if (!chosen) return false;
                  applyMentionRef.current(chosen, true);
                  return true;
                }
                return false;
              },
            },
            {
              key: "Enter",
              run: (editorView) => {
                if (mentionRef.current) {
                  const idx = mentionIndexRef.current;
                  const noteCount = mentionNotesRef.current.length;
                  const wsCount = mentionWorkspacesRef.current.length;
                  if (idx < noteCount) {
                    const chosen = mentionNotesRef.current[idx];
                    if (!chosen) return false;
                    applyMentionRef.current(chosen);
                    return true;
                  }
                  if (idx < noteCount + wsCount) {
                    const chosenWs = mentionWorkspacesRef.current[idx - noteCount];
                    if (!chosenWs) return false;
                    applyWorkspaceMentionRef.current(chosenWs);
                    return true;
                  }
                  if (idx === noteCount + wsCount && canCreateMentionRef.current) {
                    createMentionNoteRef.current(mentionRef.current.trigger.query);
                    return true;
                  }
                  return false;
                }
                if (slashRef.current) {
                  if (slashModeRef.current === "templates") {
                    const chosenTemplate = templateItemsRef.current[slashIndexRef.current];
                    if (!chosenTemplate) return false;
                    applyTemplateRef.current(chosenTemplate);
                    return true;
                  }
                  const chosen = slashCommandsRef.current[slashIndexRef.current];
                  if (!chosen) return false;
                  applySlashRef.current(chosen);
                  return true;
                }
                if (editorView.composing) return false;
                const sel = editorView.state.selection.main;
                if (!sel.empty) return false;
                const line = editorView.state.doc.lineAt(sel.head);
                if (sel.head !== line.to) return false;
                const continuation = continueListOnEnter(line.text);
                if (!continuation) return false;
                if (continuation.action === "exit") {
                  editorView.dispatch({
                    changes: { from: line.from, to: line.to, insert: "" },
                    selection: { anchor: line.from },
                  });
                  return true;
                }
                editorView.dispatch({
                  changes: { from: sel.head, to: sel.head, insert: continuation.insert },
                  selection: { anchor: sel.head + continuation.insert.length },
                });
                return true;
              },
            },
            {
              key: "Tab",
              run: (editorView) => {
                if (mentionRef.current || slashRef.current) return false;
                const sel = editorView.state.selection.main;
                const next = indentListLines(editorView.state.doc.toString(), sel.from, sel.to);
                if (!next) return false;
                dispatchTextSelection(editorView, next);
                return true;
              },
            },
            {
              key: "Shift-Tab",
              run: (editorView) => {
                if (mentionRef.current || slashRef.current) return false;
                const sel = editorView.state.selection.main;
                const next = outdentListLines(editorView.state.doc.toString(), sel.from, sel.to);
                if (!next) return false;
                dispatchTextSelection(editorView, next);
                return true;
              },
            },
            {
              key: "Mod-b",
              run: (editorView) => applyFormatToView(editorView, "bold"),
            },
            {
              key: "Mod-i",
              run: (editorView) => applyFormatToView(editorView, "italic"),
            },
            {
              key: "Mod-e",
              run: (editorView) => applyFormatToView(editorView, "code"),
            },
            {
              key: "Mod-Shift-s",
              run: (editorView) => applyFormatToView(editorView, "strike"),
            },
            {
              key: "Mod-k",
              run: (editorView) => applyFormatToView(editorView, "link"),
            },
            {
              key: "Mod-Shift-h",
              run: (editorView) => {
                const doc = editorView.state.doc.toString();
                const { from, to } = editorView.state.selection.main;
                const before = doc.slice(0, from);
                const after = doc.slice(to);
                const selected = doc.slice(from, to);
                const alreadyMarked = (/<mark\s+data-tone="[^"]*">$/.test(before) && after.startsWith("</mark>"))
                  || /^<mark\s+data-tone="[^"]*">[\s\S]*<\/mark>$/.test(selected);
                const next = wrapHighlightColor(doc, from, to, alreadyMarked ? null : lastHighlightToneRef.current);
                dispatchTextSelection(editorView, next);
                return true;
              },
            },
            {
              key: "Mod-Shift-ArrowUp",
              run: (editorView) => {
                const { from, to } = editorView.state.selection.main;
                const next = moveLines(editorView.state.doc.toString(), from, to, "up");
                if (!next) return true;
                dispatchTextSelection(editorView, next);
                return true;
              },
            },
            {
              key: "Mod-Shift-ArrowDown",
              run: (editorView) => {
                const { from, to } = editorView.state.selection.main;
                const next = moveLines(editorView.state.doc.toString(), from, to, "down");
                if (!next) return true;
                dispatchTextSelection(editorView, next);
                return true;
              },
            },
            {
              key: "Mod-d",
              run: (editorView) => {
                const { from, to } = editorView.state.selection.main;
                dispatchTextSelection(editorView, duplicateLines(editorView.state.doc.toString(), from, to));
                return true;
              },
            },
            ...([
              ["Mod-Alt-0", "text"],
              ["Mod-Alt-1", "h1"],
              ["Mod-Alt-2", "h2"],
              ["Mod-Alt-3", "h3"],
              ["Mod-Alt-4", "task"],
              ["Mod-Alt-5", "bullet"],
            ] as readonly [string, BlockTransformKind][]).map(([key, kind]) => ({
              key,
              run: (editorView: EditorView) => {
                const { from, to } = editorView.state.selection.main;
                dispatchTextSelection(editorView, transformBlockType(editorView.state.doc.toString(), from, to, kind));
                return true;
              },
            })),
            {
              key: "Mod-Shift-c",
              run: (editorView) => {
                const { from, to } = editorView.state.selection.main;
                if (from === to) return false;
                const selected = editorView.state.doc.sliceString(from, to);
                void navigator.clipboard?.writeText(selected).catch(() => {});
                return true;
              },
            },
            {
              key: "Mod-f",
              run: (editorView) => {
                const sel = editorView.state.selection.main;
                if (!sel.empty) {
                  const selected = editorView.state.doc.sliceString(sel.from, sel.to);
                  if (!selected.includes("\n")) setFindQuery(selected);
                }
                setFindShowReplace(false);
                setFindOpen(true);
                setFindFocusSignal((prev) => prev + 1);
                return true;
              },
            },
            {
              key: "Mod-Alt-f",
              run: (editorView) => {
                const sel = editorView.state.selection.main;
                if (!sel.empty) {
                  const selected = editorView.state.doc.sliceString(sel.from, sel.to);
                  if (!selected.includes("\n")) setFindQuery(selected);
                }
                setFindShowReplace(true);
                setFindOpen(true);
                setFindFocusSignal((prev) => prev + 1);
                return true;
              },
            },
            {
              key: "Escape",
              run: (editorView) => {
                if (editorView.composing) return false;
                if (mentionRef.current) {
                  dismissedFromRef.current = mentionRef.current.trigger.from;
                  setMention(null);
                  return true;
                }
                if (slashRef.current) {
                  if (slashModeRef.current === "templates") {
                    setSlashMode("commands");
                    setSlashIndex(0);
                    return true;
                  }
                  slashDismissedFromRef.current = slashRef.current.trigger.from;
                  setSlash(null);
                  return true;
                }
                latest.current.onEscape();
                return true;
              },
              stopPropagation: true,
            },
          ])),
          keymap.of([
            ...historyKeymap, ...defaultKeymap,
          ]),
          EditorView.updateListener.of((event) => {
            if (event.docChanged) {
              setDocSnapshot(event.state.doc.toString());
            }
            if (event.transactions.some((tr) => tr.docChanged && !tr.annotation(syncSource))) {
              latest.current.onDocumentChange({ type: "markdown", text: event.state.doc.toString() });
            }
            if (event.docChanged || event.selectionSet) {
              const sel = event.state.selection.main;
              const docText = event.state.doc.toString();
              const trigger = sel.empty
                ? detectMentionTrigger(docText, sel.head)
                : null;
              if (!trigger) {
                dismissedFromRef.current = null;
                setMention(null);
              } else if (dismissedFromRef.current !== trigger.from) {
                dismissedFromRef.current = null;
                const coords = event.view.coordsAtPos(trigger.from) ?? event.view.coordsAtPos(sel.head);
                if (coords) {
                  setMention({
                    trigger,
                    anchorRect: { top: coords.top, left: coords.left, bottom: coords.bottom },
                  });
                }
              }

              const slashTrigger = sel.empty && !trigger
                ? detectSlashTrigger(docText, sel.head)
                : null;
              if (!slashTrigger) {
                slashDismissedFromRef.current = null;
                setSlash(null);
                setSlashMode("commands");
              } else if (slashDismissedFromRef.current !== slashTrigger.from) {
                slashDismissedFromRef.current = null;
                const coords = event.view.coordsAtPos(slashTrigger.from) ?? event.view.coordsAtPos(sel.head);
                if (coords) {
                  setSlash({
                    trigger: slashTrigger,
                    anchorRect: { top: coords.top, left: coords.left, bottom: coords.bottom },
                  });
                  setSlashMode("commands");
                  setSlashIndex(0);
                }
              }

              if (!sel.empty && !event.view.composing && !trigger && !slashTrigger) {
                const fromCoords = event.view.coordsAtPos(sel.from);
                const toCoords = event.view.coordsAtPos(sel.to);
                if (fromCoords && toCoords) {
                  setSelectionToolbarRect({
                    top: Math.min(fromCoords.top, toCoords.top),
                    left: Math.min(fromCoords.left, toCoords.left),
                    bottom: Math.max(fromCoords.bottom, toCoords.bottom),
                  });
                } else {
                  setSelectionToolbarRect(null);
                }
              } else {
                setSelectionToolbarRect(null);
              }
            }
          }),
        ],
      }),
    });
    editor.current = view;
    const frame = requestAnimationFrame(() => {
      if (!autoFocus && !activationPoint) return;
      const position = activationPoint ? view.posAtCoords({ x: activationPoint.clientX, y: activationPoint.clientY }) : null;
      view.dispatch({ selection: { anchor: position ?? view.state.doc.length } });
      view.focus();
    });
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => {
      const minHeight = latest.current.minHeight ?? 180;
      latest.current.onResize(Math.max(minHeight, Math.ceil(view.contentDOM.scrollHeight + 24)));
    }) : null;
    resize?.observe(view.contentDOM);
    return () => {
      cancelAnimationFrame(frame);
      resize?.disconnect();
      editor.current = null;
      view.destroy();
    };
  }, [autoFocus, fillContainer, noteId, placeholderText, requestedMinHeight]);

  useEffect(() => {
    const view = editor.current;
    const applied = latest.current.readDocument(noteId);
    const text = applied?.type === "markdown" ? applied.text : document.text;
    if (!view || view.state.doc.toString() === text) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      annotations: [syncSource.of(true), Transaction.addToHistory.of(false)],
    });
  }, [noteId, document.text]);

  return (
    <div className={fillContainer ? "relative flex flex-1 min-h-full flex-col" : "relative"}>
      <div
        className={fillContainer
          ? "notespace-note-content notespace-note-markdown flex-1 min-h-full cursor-text overflow-y-auto overscroll-contain"
          : "notespace-note-content notespace-note-markdown overflow-y-auto overscroll-contain"}
        data-flush={fillContainer ? "true" : undefined}
        data-note-scroll=""
        data-note-markdown-editor=""
        style={bodyMaxHeight ? { maxHeight: bodyMaxHeight } : undefined}
        onMouseDown={(event) => {
          if (!fillContainer) return;
          const view = editor.current;
          if (!view) return;
          const target = event.target as HTMLElement | null;
          if (target === host.current || target === view.scrollDOM || target?.classList.contains("cm-editor")) {
            event.preventDefault();
            view.focus();
            view.dispatch({ selection: { anchor: view.state.doc.length } });
          }
        }}
        onKeyDown={(event) => event.stopPropagation()}
        ref={host}
      />
      <NoteFindBar
        open={findOpen}
        showReplace={findShowReplace}
        focusSignal={findFocusSignal}
        query={findQuery}
        replaceQuery={findReplaceQuery}
        caseSensitive={findCaseSensitive}
        matchCount={findMatches.length}
        activeIndex={findActiveIndex}
        onQueryChange={setFindQuery}
        onReplaceQueryChange={setFindReplaceQuery}
        onToggleCaseSensitive={() => setFindCaseSensitive((prev) => !prev)}
        onToggleReplace={() => setFindShowReplace((prev) => !prev)}
        onNext={handleFindNext}
        onPrev={handleFindPrev}
        onReplace={handleReplaceCurrent}
        onReplaceAll={handleReplaceAll}
        onClose={handleCloseFind}
      />
      <NoteMentionPopover
        open={Boolean(mention)}
        anchorRect={mention?.anchorRect ?? null}
        query={mention?.trigger.query ?? ""}
        notes={mentionNotes}
        workspaces={mentionWorkspaces}
        loading={mentionLoading}
        selectedIndex={mentionIndex}
        onSelectedIndexChange={setMentionIndex}
        onSelectNote={(note) => applyMentionSelection(note)}
        onSelectWorkspace={applyWorkspaceMentionSelection}
        mode={mentionMode}
        onModeChange={setMentionMode}
        onCreateNote={handleCreateMentionNote}
        creating={creatingMentionNote}
      />
      <NoteSlashPopover
        open={Boolean(slash)}
        anchorRect={slash?.anchorRect ?? null}
        query={slashQuery}
        commands={slashCommands}
        selectedIndex={slashIndex}
        onSelectedIndexChange={setSlashIndex}
        onSelectCommand={applySlashSelection}
        mode={slashMode}
        templates={templateItems}
        templatesLoading={templatesLoading}
        onSelectTemplate={applyTemplateSelection}
        onBackFromTemplates={() => {
          setSlashMode("commands");
          setSlashIndex(0);
          editor.current?.focus();
        }}
      />
      <NoteSelectionToolbar
        open={Boolean(selectionToolbarRect) && !mention && !slash}
        anchorRect={selectionToolbarRect}
        onFormat={applySelectionFormat}
        onHighlightTone={applyHighlightTone}
        onTextColorTone={applyTextColorTone}
        onExtractToCard={handleExtractToCard}
        extracting={extractingToCard}
      />
    </div>
  );
}
