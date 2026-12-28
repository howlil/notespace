import { Check, ExternalLink, Link2, Unlink, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { isSafeNoteLink } from "../../../entities/note";
import { Button, FloatingRectPortal, IconButton, Input, cn, type FloatingAnchorRect } from "../../../shared/ui";

export type NoteLinkPopoverProps = {
  anchor: FloatingAnchorRect | null;
  initialHref: string;
  initialText?: string;
  showTextInput?: boolean;
  onApply: (href: string, text?: string) => void;
  onRemove?: () => void;
  onClose: () => void;
};

type LinkValidationResult = {
  normalized: string | null;
  error: string | null;
  autoPrefixed: boolean;
};

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const BARE_DOMAIN_RE = /^(?:localhost(?::\d{1,5})?|(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}(?::\d{1,5})?)(?:[/?#][^\s]*)?$/;

/** Validates and normalizes user link input against Notespace's `isSafeNoteLink` policy. */
export function normalizeSafeLinkInput(raw: string): LinkValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { normalized: null, error: "Enter a URL to link.", autoPrefixed: false };
  }
  if (/[\r\n\s]/.test(trimmed)) {
    return { normalized: null, error: "URL cannot contain spaces.", autoPrefixed: false };
  }
  if (trimmed.startsWith("//")) {
    return { normalized: null, error: "Use https:// or http:// instead of protocol-relative URLs.", autoPrefixed: false };
  }
  if (trimmed.startsWith("/")) {
    if (isSafeNoteLink(trimmed)) {
      return { normalized: trimmed, error: null, autoPrefixed: false };
    }
    return {
      normalized: null,
      error: "Internal links must start with /cards/ or /workspaces/.",
      autoPrefixed: false,
    };
  }
  if (SCHEME_RE.test(trimmed)) {
    if (isSafeNoteLink(trimmed)) {
      return { normalized: trimmed, error: null, autoPrefixed: false };
    }
    return {
      normalized: null,
      error: "Unsafe or unsupported URL scheme. Use https://, http://, or mailto:.",
      autoPrefixed: false,
    };
  }
  if (BARE_DOMAIN_RE.test(trimmed)) {
    const candidate = `https://${trimmed}`;
    if (isSafeNoteLink(candidate)) {
      return { normalized: candidate, error: null, autoPrefixed: true };
    }
  }
  return {
    normalized: null,
    error: "Enter a valid http://, https://, mailto:, or internal link.",
    autoPrefixed: false,
  };
}

function isHttpUrl(url: string | null): url is string {
  if (!url) return false;
  return /^https?:\/\//i.test(url);
}

export function NoteLinkPopover({
  anchor,
  initialHref,
  initialText = "",
  showTextInput = false,
  onApply,
  onRemove,
  onClose,
}: NoteLinkPopoverProps) {
  const [hrefDraft, setHrefDraft] = useState(initialHref);
  const [textDraft, setTextDraft] = useState(initialText);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!anchor) return;
    setHrefDraft(initialHref);
    setTextDraft(initialText);
    setSubmitAttempted(false);
    const frame = requestAnimationFrame(() => {
      urlInputRef.current?.focus();
      urlInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [anchor, initialHref, initialText]);

  useEffect(() => {
    if (!anchor) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && containerRef.current?.contains(target)) return;
      onClose();
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [anchor, onClose]);

  const validation = useMemo(() => normalizeSafeLinkInput(hrefDraft), [hrefDraft]);

  if (!anchor) return null;

  const trimmedDraft = hrefDraft.trim();
  const hasExplicitUnsafeScheme = Boolean(trimmedDraft && SCHEME_RE.test(trimmedDraft) && !validation.normalized);
  const visibleError = (submitAttempted || hasExplicitUnsafeScheme) ? validation.error : null;
  const openableHref = isHttpUrl(validation.normalized)
    ? validation.normalized
    : isHttpUrl(initialHref.trim()) && isSafeNoteLink(initialHref.trim())
      ? initialHref.trim()
      : null;
  const canRemove = Boolean(onRemove && initialHref.trim().length > 0);

  const handleSubmit = (event?: FormEvent) => {
    event?.preventDefault();
    setSubmitAttempted(true);
    if (!validation.normalized) return;
    onApply(validation.normalized, showTextInput ? textDraft : undefined);
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Enter") {
      event.preventDefault();
      handleSubmit();
    }
  };

  const estimatedHeight = 84
    + (showTextInput ? 34 : 0)
    + (visibleError || validation.autoPrefixed ? 22 : 0);

  return (
    <FloatingRectPortal
      rect={anchor}
      width={320}
      height={estimatedHeight}
      placement="below"
      gap={6}
      role="dialog"
      ariaLabel="Edit link"
      dataAttr={{ "data-note-link-popover": "" }}
      onMouseDown={(event) => event.stopPropagation()}
      className="w-[320px] p-2"
    >
      <div
        ref={containerRef}
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <form className="space-y-1.5" onSubmit={handleSubmit}>
          <div className="flex items-center gap-1">
            <div className="relative flex min-w-0 flex-1 items-center">
              <Link2
                size={12}
                className="pointer-events-none absolute left-2 text-muted"
                aria-hidden="true"
              />
              <Input
                ref={urlInputRef}
                type="text"
                inputSize="sm"
                value={hrefDraft}
                placeholder="https://example.com"
                aria-label="Link URL"
                aria-invalid={Boolean(visibleError) || undefined}
                onChange={(event) => {
                  setHrefDraft(event.target.value);
                  if (submitAttempted) setSubmitAttempted(false);
                }}
                onKeyDown={handleInputKeyDown}
                className={cn(
                  "h-7 bg-canvas pl-6 pr-2 text-xs",
                  visibleError && "border-danger focus:border-danger",
                )}
              />
            </div>

            {openableHref && (
              <a
                href={openableHref}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Open link in new tab"
                title="Open link"
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
              >
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            )}

            {canRemove && (
              <IconButton
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Remove link"
                title="Remove link"
                onClick={() => onRemove?.()}
                className="shrink-0 text-muted hover:text-danger"
              >
                <Unlink size={13} aria-hidden="true" />
              </IconButton>
            )}

            <IconButton
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Close link editor"
              title="Close (Escape)"
              onClick={onClose}
              className="shrink-0"
            >
              <X size={13} aria-hidden="true" />
            </IconButton>
          </div>

          {showTextInput && (
            <Input
              type="text"
              inputSize="sm"
              value={textDraft}
              placeholder="Link text (optional)"
              aria-label="Link text"
              onChange={(event) => setTextDraft(event.target.value)}
              onKeyDown={handleInputKeyDown}
              className="h-7 bg-canvas px-2 text-xs"
            />
          )}

          {visibleError ? (
            <p role="alert" className="m-0 px-0.5 text-2xs leading-snug text-danger">
              {visibleError}
            </p>
          ) : validation.autoPrefixed && validation.normalized ? (
            <p className="m-0 truncate px-0.5 text-2xs text-muted">
              Will link to <span className="font-mono text-ink">{validation.normalized}</span>
            </p>
          ) : null}

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="text-2xs text-muted">Enter to apply · Esc to cancel</span>
            <Button
              type="submit"
              size="xs"
              variant="primary"
              disabled={!validation.normalized}
            >
              <Check size={12} aria-hidden="true" />
              <span>Apply</span>
            </Button>
          </div>
        </form>
      </div>
    </FloatingRectPortal>
  );
}
