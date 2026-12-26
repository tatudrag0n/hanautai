/**
 * Pure relay bookkeeping for the agent room Durable Object: pending
 * request/response correlation, timeouts and target-tab selection.
 * Kept free of Cloudflare APIs so it is unit-testable in Node.
 */

export interface PendingEntry<T> {
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  socketId: string;
}

export class PendingRequests<T> {
  private pending = new Map<string, PendingEntry<T>>();

  constructor(private maxConcurrent = 4) {}

  get size(): number {
    return this.pending.size;
  }

  /**
   * Register a pending request. `onTimeout` runs when the deadline passes
   * (used to tell the tab to skip the call if it has not started).
   */
  add(
    id: string,
    socketId: string,
    timeoutMs: number,
    onTimeout: () => void,
  ): Promise<T> {
    if (this.pending.size >= this.maxConcurrent) {
      return Promise.reject(
        new Error(
          "Too many concurrent agent tool calls; wait for the current edit to finish.",
        ),
      );
    }
    if (this.pending.has(id)) {
      return Promise.reject(new Error(`Duplicate request id ${id}`));
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          onTimeout();
          reject(
            new Error(
              `Tool call timed out after ${Math.round(timeoutMs / 1000)}s waiting for the HanautAI tab. The edit may still apply; check the UI log (undo is available).`,
            ),
          );
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, socketId });
    });
  }

  /** Resolve a pending request; returns false for unknown/late ids. */
  settle(id: string, value: T): boolean {
    const entry = this.pending.get(id);
    if (!entry) return false;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    entry.resolve(value);
    return true;
  }

  fail(id: string, err: Error): boolean {
    const entry = this.pending.get(id);
    if (!entry) return false;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    entry.reject(err);
    return true;
  }

  /** Reject every request waiting on a socket that just disconnected. */
  failSocket(socketId: string, err: Error): number {
    let count = 0;
    for (const [id, entry] of [...this.pending]) {
      if (entry.socketId === socketId) {
        this.pending.delete(id);
        clearTimeout(entry.timer);
        entry.reject(err);
        count++;
      }
    }
    return count;
  }

  failAll(err: Error): number {
    let count = 0;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      count++;
    }
    this.pending.clear();
    return count;
  }
}

export interface TabInfo {
  socketId: string;
  connectedAt: number;
}

/** The target tab is the most recently connected one. */
export function pickTargetTab(tabs: TabInfo[]): TabInfo | null {
  if (tabs.length === 0) return null;
  return [...tabs].sort((a, b) => b.connectedAt - a.connectedAt)[0];
}

export type RoomState = "unknown" | "enabled" | "disabled" | "revoked";

/**
 * Room state transitions. `revoked` is terminal (token rotation): a revoked
 * token can never be re-enabled, so a leaked old token stays dead.
 */
export function nextRoomState(
  current: RoomState,
  action: "enable" | "disable" | "revoke",
): RoomState {
  if (current === "revoked") return "revoked";
  if (action === "revoke") return "revoked";
  return action === "enable" ? "enabled" : "disabled";
}
