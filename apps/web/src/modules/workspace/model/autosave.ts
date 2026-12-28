// Domain-specific save errors can opt into blocking automatic retries without
// making the generic autosave queue know about a particular workspace error.
export class BlockingAutosaveError extends Error {}

export type SaveStatus = { message?: string } & (
  | { state: "saved" }
  | { state: "pending" }
  | { state: "saving" }
  | { state: "error"; message: string }
  | { state: "conflict"; message: string }
);

type SaveEvent =
  | { type: "snapshot_scheduled" }
  | { type: "save_started" }
  | { type: "save_succeeded" }
  | { type: "save_failed"; message: string; blocking: boolean };

/**
 * Pure status contract for the serialized save queue. The queue owns when an
 * event is legal; this reducer owns the observable typestate it produces.
 */
export function transitionSaveStatus(status: SaveStatus, event: SaveEvent): SaveStatus {
  if (status.state === "conflict") return status;

  switch (event.type) {
    case "snapshot_scheduled":
      return { state: "pending" };
    case "save_started":
      return { state: "saving" };
    case "save_succeeded":
      return { state: "saved" };
    case "save_failed":
      return event.blocking
        ? { state: "conflict", message: event.message }
        : { state: "error", message: event.message };
  }
}

/**
 * One in-flight write per Autosave instance/resource. Quiet edits debounce normally, while
 * continuous edits are checkpointed at maxWait so drag-heavy canvas work
 * cannot starve persistence indefinitely. Pending edits always coalesce to the
 * newest snapshot.
 */
export class Autosave<T> {
  private pending: T | undefined;
  private active: Promise<void> | undefined;
  private activeMode: "checkpoint" | "flush" | undefined;
  private quietTimer: ReturnType<typeof setTimeout> | undefined;
  private maxTimer: ReturnType<typeof setTimeout> | undefined;
  private checkpointAfterActive = false;
  private version: number;
  private status: SaveStatus = { state: "saved" };
  private listeners = new Set<(status: SaveStatus) => void>();
  private persist: (value: T, version: number) => Promise<{ version: number }>;
  private delay: number;
  private maxWait: number;
  private resolveTiming?: (value: T) => { delay: number; maxWait: number };
  private blockedByConflict = false;
  private conflictError: Error | undefined;

  constructor(
    version: number,
    persist: (value: T, version: number) => Promise<{ version: number }>,
    delay = 300,
    maxWait = 1_000,
    resolveTiming?: (value: T) => { delay: number; maxWait: number },
  ) {
    this.version = version;
    this.persist = persist;
    this.delay = delay;
    this.maxWait = Math.max(delay, maxWait);
    this.resolveTiming = resolveTiming;
  }

  get dirty() {
    return this.pending !== undefined || this.active !== undefined || this.blockedByConflict;
  }

  rebase(version: number) {
    if (this.dirty) return false;
    return this.recover(version);
  }

  recover(version: number, value?: T) {
    if (this.active) return false;
    this.clearTimers();
    this.version = Math.max(1, version);
    this.pending = value;
    this.checkpointAfterActive = false;
    this.blockedByConflict = false;
    this.conflictError = undefined;
    this.status = value === undefined ? { state: "saved" } : { state: "pending" };
    this.listeners.forEach((listener) => listener(this.status));
    return true;
  }

  subscribe(listener: (status: SaveStatus) => void) {
    this.listeners.add(listener);
    listener(this.status);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private dispatch(event: SaveEvent) {
    this.status = transitionSaveStatus(this.status, event);
    this.listeners.forEach((listener) => listener(this.status));
  }

  private clearTimers() {
    clearTimeout(this.quietTimer);
    clearTimeout(this.maxTimer);
    this.quietTimer = undefined;
    this.maxTimer = undefined;
  }

  private scheduleTimers() {
    const resolved = this.pending !== undefined && this.resolveTiming
      ? this.resolveTiming(this.pending)
      : null;
    const delay = resolved ? Math.max(50, resolved.delay) : this.delay;
    const maxWait = resolved ? Math.max(delay, resolved.maxWait) : this.maxWait;

    clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => {
      this.quietTimer = undefined;
      void this.checkpoint().catch(() => {});
    }, delay);

    if (!this.maxTimer) {
      this.maxTimer = setTimeout(() => {
        this.maxTimer = undefined;
        void this.checkpoint().catch(() => {});
      }, maxWait);
    }
  }

  schedule(value: T) {
    this.pending = value;
    if (this.blockedByConflict) {
      this.dispatch({
        type: "save_failed",
        message: this.conflictError?.message ?? "Workspace conflict",
        blocking: true,
      });
      return;
    }
    this.dispatch({ type: "snapshot_scheduled" });
    this.scheduleTimers();
  }

  replacePending(value: T) {
    if (this.pending !== undefined) this.pending = value;
  }

  acknowledgeExternalVersion(version: number, value?: T) {
    this.version = Math.max(1, this.version, version);
    if (value !== undefined && this.pending !== undefined) {
      this.pending = value;
    }
  }

  private async persistSnapshot(snapshot: T) {
    this.dispatch({ type: "save_started" });
    try {
      const saved = await this.persist(snapshot, this.version);
      this.version = Math.max(this.version, saved.version);
    } catch (error) {
      if (this.pending === undefined) this.pending = snapshot;
      const normalized = error instanceof Error ? error : new Error("Save failed. Please retry.");
      const blocking = normalized instanceof BlockingAutosaveError;
      if (blocking) {
        this.blockedByConflict = true;
        this.conflictError = normalized;
      }
      this.dispatch({ type: "save_failed", message: normalized.message, blocking });
      throw normalized;
    }
  }

  private checkpoint(): Promise<void> {
    this.clearTimers();
    if (this.blockedByConflict) return Promise.reject(this.conflictError ?? new Error("Workspace conflict"));
    if (this.active) {
      if (this.activeMode === "checkpoint") this.checkpointAfterActive = true;
      return this.active;
    }
    if (this.pending === undefined) return Promise.resolve();

    const snapshot = this.pending;
    this.pending = undefined;
    this.activeMode = "checkpoint";
    let succeeded = false;
    const run = this.persistSnapshot(snapshot).then(() => {
      succeeded = true;
    });
    this.active = run.finally(() => {
      this.active = undefined;
      this.activeMode = undefined;
      if (!succeeded || this.blockedByConflict) {
        this.checkpointAfterActive = false;
        return;
      }
      if (this.pending === undefined) {
        this.checkpointAfterActive = false;
        this.dispatch({ type: "save_succeeded" });
        return;
      }
      if (this.checkpointAfterActive) {
        this.checkpointAfterActive = false;
        void this.checkpoint().catch(() => {});
        return;
      }
      this.dispatch({ type: "snapshot_scheduled" });
      this.scheduleTimers();
    });
    return this.active;
  }

  flush(): Promise<void> {
    this.clearTimers();
    if (this.blockedByConflict) return Promise.reject(this.conflictError ?? new Error("Workspace conflict"));
    if (this.active) {
      if (this.activeMode === "flush") return this.active;
      return this.active.then(() => this.flush());
    }
    if (this.pending === undefined) return Promise.resolve();

    this.checkpointAfterActive = false;
    this.activeMode = "flush";
    this.active = this.drain().finally(() => {
      this.active = undefined;
      this.activeMode = undefined;
    });
    return this.active;
  }

  private async drain() {
    while (this.pending !== undefined) {
      const snapshot = this.pending;
      this.pending = undefined;
      await this.persistSnapshot(snapshot);
    }
    this.clearTimers();
    this.dispatch({ type: "save_succeeded" });
  }
}
