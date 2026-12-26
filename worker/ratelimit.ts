/**
 * Per-IP fixed-window rate limiting for the agent endpoints.
 *
 * Runs in the Worker BEFORE any Durable Object is touched, so floods of
 * unknown/revoked tokens cannot spin up rooms or burn the free-tier DO
 * request quota. State is per-isolate memory only (best-effort across
 * Cloudflare locations); the goal is abuse damping within the free plan,
 * not exact accounting. Over-limit requests get 429, never a bill.
 */

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
}

interface Window {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private windows = new Map<string, Window>();

  constructor(
    private limit: number,
    private windowMs: number,
    private maxKeys = 10_000,
  ) {}

  check(key: string, now = Date.now()): RateLimitResult {
    let win = this.windows.get(key);
    if (!win || now >= win.resetAt) {
      if (this.windows.size >= this.maxKeys) this.prune(now);
      win = { count: 0, resetAt: now + this.windowMs };
      this.windows.set(key, win);
    }
    win.count++;
    if (win.count > this.limit) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((win.resetAt - now) / 1000)),
      };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  private prune(now: number): void {
    for (const [key, win] of this.windows) {
      if (now >= win.resetAt) this.windows.delete(key);
    }
    // Still full of live windows: drop oldest-inserted entries.
    while (this.windows.size >= this.maxKeys) {
      const first = this.windows.keys().next().value;
      if (first === undefined) break;
      this.windows.delete(first);
    }
  }
}

export function clientIp(request: Request): string {
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}
