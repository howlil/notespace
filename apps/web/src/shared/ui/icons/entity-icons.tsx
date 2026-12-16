import { BookOpen, CalendarDays, Highlighter, Tags } from "lucide-react";
import { cn } from "../class-names";

type IconProps = {
  className?: string;
  size?: number;
};

export type CardKindGlyph = "note" | "journal" | "source" | "highlight";

/**
 * Consistent folded-map glyph representing a Workspace / Whiteboard entity
 * across tabs, recent items, chips, and map navigation.
 */
export function WorkspaceEntityIcon({ className, size = 14 }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={cn("shrink-0", className)}
      aria-hidden="true"
    >
      <path
        d="M5.75 2.5L10.25 4.1V13.5L5.75 11.9V2.5Z"
        fill="currentColor"
        fillOpacity="0.1"
      />
      <path
        d="M2 3.9L5.75 2.5L10.25 4.1L14 2.7V12.1L10.25 13.5L5.75 11.9L2 13.3V3.9Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M5.75 2.5V11.9M10.25 4.1V13.5"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Consistent note-card glyph representing an atomic Markdown Card / Note entity
 * across tabs, recent items, backlinks, and Card Library views.
 */
export function CardEntityIcon({ className, size = 14 }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={cn("shrink-0", className)}
      aria-hidden="true"
    >
      <rect
        x="2.75"
        y="1.75"
        width="10.5"
        height="12.5"
        rx="2.1"
        fill="currentColor"
        fillOpacity="0.06"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <path
        d="M5.25 5.25H10.75"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <path
        d="M5.25 8.1H10.1"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeOpacity="0.72"
      />
      <path
        d="M5.25 10.75H8.25"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeOpacity="0.72"
      />
    </svg>
  );
}

function CardLibraryLayersGlyph({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className="shrink-0"
      aria-hidden="true"
    >
      <path
        d="M8 2.25L13.75 5.35L8 8.45L2.25 5.35L8 2.25Z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path
        d="M2.25 8.1L8 11.2L13.75 8.1"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2.25 10.75L8 13.85L13.75 10.75"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const navAppIconBaseClass =
  "relative grid size-[22px] shrink-0 place-items-center overflow-hidden rounded-md border transition-colors";

function navAppIconClass(active: boolean, className?: string) {
  return cn(
    navAppIconBaseClass,
    active ? "border-accent/40 bg-tint text-accent" : "border-line bg-surface text-muted",
    className,
  );
}

/** Calm neutral squircle emblem for top-level Map navigation. */
export function WorkspaceMapAppIcon({ className, active = false }: { className?: string; active?: boolean }) {
  return (
    <span className={navAppIconClass(active, className)} aria-hidden="true">
      <WorkspaceEntityIcon size={13} />
    </span>
  );
}

/** Calm neutral squircle emblem for top-level Cards navigation. */
export function CardsAppIcon({ className, active = false }: { className?: string; active?: boolean }) {
  return (
    <span className={navAppIconClass(active, className)} aria-hidden="true">
      <CardLibraryLayersGlyph size={13} />
    </span>
  );
}

/** Calm neutral squircle emblem for top-level Journal navigation. */
export function JournalAppIcon({ className, active = false }: { className?: string; active?: boolean }) {
  return (
    <span className={navAppIconClass(active, className)} aria-hidden="true">
      <CalendarDays size={13} />
    </span>
  );
}

/** Calm neutral squircle emblem for top-level Highlights navigation. */
export function HighlightsAppIcon({ className, active = false }: { className?: string; active?: boolean }) {
  return (
    <span className={navAppIconClass(active, className)} aria-hidden="true">
      <Highlighter size={13} strokeWidth={1.75} />
    </span>
  );
}

/** Calm neutral squircle emblem for top-level Tags navigation. */
export function TagsAppIcon({ className, active = false }: { className?: string; active?: boolean }) {
  return (
    <span className={navAppIconClass(active, className)} aria-hidden="true">
      <Tags size={13} strokeWidth={1.75} />
    </span>
  );
}

/** Calm kind-specific glyph for atomic Cards (`note`, `journal`, `source`, `highlight`). */
export function CardKindIcon({ kind, size = 14, className }: { kind?: CardKindGlyph; size?: number; className?: string }) {
  switch (kind) {
    case "journal":
      return <CalendarDays size={size} className={cn("shrink-0", className)} aria-hidden="true" />;
    case "source":
      return <BookOpen size={size} className={cn("shrink-0", className)} aria-hidden="true" />;
    case "highlight":
      return <Highlighter size={size} className={cn("shrink-0", className)} aria-hidden="true" />;
    case "note":
    default:
      return <CardEntityIcon size={size} className={className} />;
  }
}
