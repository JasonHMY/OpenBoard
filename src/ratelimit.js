// Fixed-window counters kept in memory. The server is one process, so one map is the whole picture.
export class RateLimiter {
  constructor({ limit, windowMs = 60_000, now = () => Date.now() }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.windows = new Map();
  }

  // Returns 0 when the call may go ahead, otherwise the seconds to wait.
  take(key) {
    const t = this.now();
    let w = this.windows.get(key);
    if (!w || t >= w.start + this.windowMs) {
      w = { start: t, count: 0 };
      this.windows.set(key, w);
      if (this.windows.size > 10_000) this.sweep(t);
    }
    if (w.count >= this.limit) return Math.max(1, Math.ceil((w.start + this.windowMs - t) / 1000));
    w.count += 1;
    return 0;
  }

  // The wait in seconds if the key is already over its limit, else 0. Does not count as a call.
  peek(key) {
    const t = this.now();
    const w = this.windows.get(key);
    if (!w || t >= w.start + this.windowMs || w.count < this.limit) return 0;
    return Math.max(1, Math.ceil((w.start + this.windowMs - t) / 1000));
  }

  sweep(t) {
    for (const [key, w] of this.windows) if (t >= w.start + this.windowMs) this.windows.delete(key);
  }
}
