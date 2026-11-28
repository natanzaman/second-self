// Counters for sign-in throttling, kept in this process. One web process serves
// one user, so nothing shared is needed, and tests can clear it.

export class Throttle {
  private hits = new Map<string, number[]>();

  constructor(
    private limit: number,
    private windowMs: number,
  ) {}

  /** Records an attempt. False once the limit for this key has been reached. */
  allow(key: string): boolean {
    const now = Date.now();
    const recent = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }

  clear(): void {
    this.hits.clear();
  }
}

export const signInThrottle = new Throttle(8, 5 * 60 * 1000);
export const setupThrottle = new Throttle(10, 5 * 60 * 1000);

export function clearThrottles(): void {
  signInThrottle.clear();
  setupThrottle.clear();
}
