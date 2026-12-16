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
      <DialogContent size="sm" padded={false}>
        <DialogDescription className="sr-only">
          Place daily journal cards onto this whiteboard (up to {MAX_JOURNAL_CALENDAR_DAYS} days).
        </DialogDescription>
        <DialogHeader
          title="Place Journal Calendar"
          subtitle={`Up to ${MAX_JOURNAL_CALENDAR_DAYS} daily journal cards on this whiteboard.`}
          closeLabel="Close dialog"
          onClose={() => onOpenChange(false)}
        />
        <form onSubmit={handleSubmit}>
          <div className="space-y-4 p-4">
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1.5 text-xs font-medium text-muted">
                  <span>Start date</span>
                  <Input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="h-8 text-xs tabular-nums"
                    required
                  />
                </label>
                <label className="flex flex-col gap-1.5 text-xs font-medium text-muted">
                  <span>End date</span>
                  <Input
                    type="date"
                    value={endDate}
                    min={startDate || undefined}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="h-8 text-xs tabular-nums"
                    required
                  />
                </label>
              </div>
              {validationError ? (
                <p className="m-0 text-xs font-medium text-danger" role="alert">
                  {validationError}
                </p>
              ) : dayCount !== null ? (
                <p className="m-0 text-xs text-muted tabular-nums">
                  {dayCount} day{dayCount === 1 ? "" : "s"} selected · max {MAX_JOURNAL_CALENDAR_DAYS}
                </p>
              ) : null}
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted">Layout</span>
              <SegmentedControl
                aria-label="Calendar layout"
                value={layout}
                onChange={(v) => setLayout(v)}
                className="w-full"
                options={[
                  { value: "calendar", label: "Calendar (Mon–Sun)" },
                  { value: "grid", label: "Grid" },
                ]}
              />
            </div>

            {layout === "grid" && (
              <label className="flex flex-col gap-1.5 text-xs font-medium text-muted">
                <span>Columns (2–7)</span>
                <Input
                  type="number"
                  min={2}
                  max={7}
                  value={columns}
                  className="h-8 w-24 text-xs tabular-nums"
                  onChange={(e) => setColumns(Math.max(2, Math.min(7, Number.parseInt(e.target.value || "3", 10))))}
                />
              </label>
            )}

            <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
              <input
                type="checkbox"
                checked={onlyPopulated}
                onChange={(e) => setOnlyPopulated(e.target.checked)}
                className="size-3.5 cursor-pointer accent-accent"
              />
              <span>Only include journals with content</span>
            </label>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-line bg-canvas/40 px-4 py-3">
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
