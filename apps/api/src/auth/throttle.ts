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

// Behind a proxy the address is read from X-Forwarded-For, whose leftmost entry
// the client writes, so a per-address limit alone can be dodged by sending a new
// address each time. These count every attempt from anywhere: there is one
// account, so this caps guessing for good. A flood also holds the owner off
// while it lasts, but never longer: the window slides, and refused attempts are
// not counted, so it clears 15 minutes after the guessing stops.
export const signInAccountThrottle = new Throttle(20, 15 * 60 * 1000);
export const setupAccountThrottle = new Throttle(30, 15 * 60 * 1000);
const EVERYONE = "everyone";

/** The per-address limit first, then the limit on all attempts together. */
export function allowSignIn(ip: string): boolean {
  return signInThrottle.allow(ip) && signInAccountThrottle.allow(EVERYONE);
}

export function allowSetup(ip: string): boolean {
  return setupThrottle.allow(ip) && setupAccountThrottle.allow(EVERYONE);
}

export function clearThrottles(): void {
  signInThrottle.clear();
  setupThrottle.clear();
  signInAccountThrottle.clear();
  setupAccountThrottle.clear();
}
