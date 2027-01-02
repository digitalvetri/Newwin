import { Injectable } from '@nestjs/common';
import { AppError } from './errors';

/**
 * Fixed-window counters for §27.2. The API runs as one process on the office computer, so memory
 * is the right place; Cloudflare adds a second layer in front (§26.1). Counters reset on restart,
 * which only ever makes the limit looser for one window.
 */
@Injectable()
export class RateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  /** Counts one hit; throws 429 with Retry-After when over the limit. */
  hit(key: string, limit: number, windowMs: number, now = Date.now()): void {
    const w = this.windows.get(key);
    if (!w || w.resetAt <= now) {
      this.windows.set(key, { count: 1, resetAt: now + windowMs });
      this.sweep(now);
      return;
    }
    w.count += 1;
    if (w.count > limit) {
      throw new AppError(429, 'rate_limited', { headers: { 'Retry-After': String(Math.ceil((w.resetAt - now) / 1000)) } });
    }
  }

  /** Takes one hit back: a right password is no guess, so an office behind one address is not stopped. */
  giveBack(key: string): void {
    const w = this.windows.get(key);
    if (w && w.count > 0) w.count -= 1;
  }

  reset(key: string): void {
    this.windows.delete(key);
  }

  private sweep(now: number): void {
    if (this.windows.size < 10_000) return;
    for (const [k, w] of this.windows) if (w.resetAt <= now) this.windows.delete(k);
  }
}

export const LIMITS = {
  loginPerAccount: { limit: 5, windowMs: 15 * 60_000 },
  loginPerIp: { limit: 20, windowMs: 15 * 60_000 },
  resetPerIp: { limit: 5, windowMs: 15 * 60_000 },
  /** 300 was the starting value (§27.2). One page with photos is 30 or more calls, so a quick worker met it in a normal minute. */
  perUser: { limit: 1000, windowMs: 60_000 },
} as const;
