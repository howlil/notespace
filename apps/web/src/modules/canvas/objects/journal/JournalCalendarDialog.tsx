import { useState } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  Input,
  SegmentedControl,
} from "../../../../shared/ui";

export const MAX_JOURNAL_CALENDAR_DAYS = 93;
export const UTC_DAY_MS = 86_400_000;

export type JournalCalendarConfig = {
  startDate: string;
  endDate: string;
  layout: "calendar" | "grid";
  columns: number;
  onlyPopulated: boolean;
};

export function parseIsoDateUtc(iso: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return null;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return utcMs;
}

export function formatUtcIsoDate(utcMs: number): string {
  const dt = new Date(utcMs);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function addDaysIso(iso: string, days: number): string {
  const utc = parseIsoDateUtc(iso);
  if (utc === null) return iso;
  return formatUtcIsoDate(utc + days * UTC_DAY_MS);
}

export function JournalCalendarDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (config: JournalCalendarConfig) => void;
}) {
  const today = todayIso();
  const [startDate, setStartDate] = useState(() => addDaysIso(today, -6));
  const [endDate, setEndDate] = useState(today);
  const [layout, setLayout] = useState<"calendar" | "grid">("calendar");
  const [columns, setColumns] = useState(3);
  const [onlyPopulated, setOnlyPopulated] = useState(false);

  const startUtc = parseIsoDateUtc(startDate);
  const endUtc = parseIsoDateUtc(endDate);
  const dayCount =
    startUtc !== null && endUtc !== null && endUtc >= startUtc
      ? Math.round((endUtc - startUtc) / UTC_DAY_MS) + 1
      : null;

  const validationError =
    startUtc === null || endUtc === null
      ? "Enter valid start and end dates."
      : endUtc < startUtc
        ? "End date must be on or after start date."
        : dayCount !== null && dayCount > MAX_JOURNAL_CALENDAR_DAYS
          ? `Range spans ${dayCount} days. Maximum is ${MAX_JOURNAL_CALENDAR_DAYS} days.`
          : null;

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (validationError) return;
    onConfirm({ startDate, endDate, layout, columns, onlyPopulated });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogDescription className="sr-only">
          Batch-place daily journal cards (up to {MAX_JOURNAL_CALENDAR_DAYS} days) onto this Whiteboard.
        </DialogDescription>
        <DialogHeader
          title="Place Journal Calendar"
          subtitle={`Batch-place daily journal cards (up to ${MAX_JOURNAL_CALENDAR_DAYS} days) onto this Whiteboard.`}
        />
        <form onSubmit={handleSubmit} className="mt-3 space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <label className="grid gap-1 text-xs font-medium text-muted">
              <span>Start date</span>
              <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required />
            </label>
            <label className="grid gap-1 text-xs font-medium text-muted">
              <span>End date</span>
              <Input type="date" value={endDate} min={startDate || undefined} onChange={(e) => setEndDate(e.target.value)} required />
            </label>
          </div>

          {validationError ? (
            <p className="text-xs font-medium text-danger" role="alert">
              {validationError}
            </p>
          ) : dayCount !== null ? (
            <p className="text-xs text-muted">
              {dayCount} day{dayCount === 1 ? "" : "s"} selected (max {MAX_JOURNAL_CALENDAR_DAYS}).
            </p>
          ) : null}

          <div className="space-y-1">
            <span className="text-xs font-medium text-muted">Layout</span>
            <SegmentedControl
              aria-label="Calendar layout"
              value={layout}
              onChange={(v) => setLayout(v)}
              options={[
                { value: "calendar", label: "Calendar (Mon–Sun)" },
                { value: "grid", label: "Grid" },
              ]}
            />
          </div>

          {layout === "grid" && (
            <label className="grid gap-1 text-xs font-medium text-muted">
              <span>Columns (2–7)</span>
              <Input
                type="number"
                min={2}
                max={7}
                value={columns}
                onChange={(e) => setColumns(Math.max(2, Math.min(7, Number.parseInt(e.target.value || "3", 10))))}
              />
            </label>
          )}

          <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
            <input
              type="checkbox"
              checked={onlyPopulated}
              onChange={(e) => setOnlyPopulated(e.target.checked)}
            />
            <span>Only include journals with content</span>
          </label>

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" variant="primary" disabled={Boolean(validationError)}>
              Place Calendar
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
